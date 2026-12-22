import assert from "node:assert/strict";
import { shipmentAction } from "../shared/foreign-purchases";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Client, Pool } from "pg";
import * as core from "../drizzle/schema";
import * as matrix from "../drizzle/cost-matrix-schema";
import * as notes from "../drizzle/financial-notes-schema";
import * as returns from "../drizzle/supplier-note-returns-schema";
import * as retention from "../drizzle/retention-documents-schema";
import * as billing from "../drizzle/purchase-order-billing-schema";
import * as inventory from "../drizzle/inventory-cutoff-schema";

async function exercise(client: Client) {
  const { generateMigration, generateDrizzleJson } = createRequire(
    import.meta.url
  )("drizzle-kit/api") as typeof import("drizzle-kit/api");
  const schema = {
    ...core,
    ...matrix,
    ...notes,
    ...returns,
    ...retention,
    ...billing,
    ...inventory,
  };
  for (const sql of await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson(schema)
  ))
    await client.query(sql);
  for (const name of [
    "20261210000400_foreign_purchases.sql",
    "20261210000700_foreign_consumption_allocations.sql",
    "20261217000100_foreign_shipment_invoices.sql",
    "20261217000300_retire_virtual_invoice_review.sql",
    "20261221000100_foreign_cost_tag_creators.sql",
  ]) {
    const migration = await readFile(
      new URL("../drizzle/" + name, import.meta.url),
      "utf8"
    );
    await client.query(migration);
    await client.query(migration);
  }
  await client.query(`
    INSERT INTO users(id,"openId",name) SELECT id,'actor-'||id,'Actor '||id FROM generate_series(1,5) id;
    UPDATE users SET "buildreqRole"='administrador_proyecto' WHERE id IN (1,4);
    INSERT INTO warehouses(id,code,name,"displayName","isSharedWarehouse") VALUES(1,'V','Virtual','Virtual',true),(2,'N','Normal','Normal',false);
    INSERT INTO projects(id,code,name,"warehouseId","useSecondaryFinancialGroup") VALUES
      (1,'A','Obra A',1,false),(2,'B','Obra B',2,false),(3,'C','Obra C',2,false),(4,'D','Cuenta secundaria',1,true);
    INSERT INTO "sapCatalog"("itemCode",description,"tipoArticulo") VALUES('W','Llanta',1),('B','Batería',1),('S','Servicio',2);
    INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","purchaseType",currency,"exchangeRate","exchangeRateDate",status,"createdById")
      VALUES(1,'OC-1',1,'extranjera','USD',27.0405,'2026-12-10','emitida',1),(2,'OC-2',1,'extranjera','USD',27.0405,'2026-12-10','emitida',1),
        (3,'OC-3',1,'local','HNL',NULL,NULL,'emitida',1),(4,'OC-4',1,'extranjera','HNL',NULL,NULL,'emitida',1);
    INSERT INTO "purchaseOrderItems"(id,"purchaseOrderId","currentSapItemCode","itemName",quantity,"unitPrice") VALUES(1,1,'W','Llanta',100,100),
      (2,2,'B','Batería',100,200),(3,3,'S','Servicios',1,10.01),(4,4,'W','Mercancía ordinaria',1,5);
  `);
  const ops = await import("../server/foreignPurchases");
  const preparer = {
    id: 1,
    role: "user",
    buildreqRole: "administrador_proyecto",
    assignedProjectIds: [1, 2],
  };
  const central = {
    id: 2,
    role: "user",
    buildreqRole: "administracion_central",
  };
  const accounting = { id: 3, role: "user", buildreqRole: "contable" };
  const restricted = {
    id: 4,
    role: "user",
    buildreqRole: "administrador_proyecto",
    assignedProjectIds: [1],
  };
  const superuser = { id: 5, role: "admin", buildreqRole: null };
  const { foreignPurchasesRouter } = await import(
    "../server/routers/foreignPurchases"
  );
  const caller = (user: Parameters<typeof ops.getCapabilities>[0] | null) =>
    foreignPurchasesRouter.createCaller({
      user,
    } as import("../server/_core/context").TrpcContext);
  const newTag = {
    name: "Seguro",
    account: "TRANS",
    sapCode: "",
    active: true,
  };
  const forbidden = { code: "FORBIDDEN" };
  const beforeGrant = await caller(preparer).capabilities();
  assert.equal(beforeGrant.createTags, false);
  assert.equal(beforeGrant.manageTags, false);
  await assert.rejects(caller(null).saveTag(newTag), { code: "UNAUTHORIZED" });
  await assert.rejects(caller(preparer).saveTag(newTag), forbidden);
  await client.query(
    "INSERT INTO private.foreign_cost_tag_creators(user_id) VALUES (1)"
  );
  for (const role of ["anon", "authenticated"]) {
    if (
      !(await client.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [role]))
        .rowCount
    )
      continue;
    await client.query("BEGIN");
    try {
      await client.query(`SET LOCAL ROLE ${role}`);
      await assert.rejects(
        client.query("SELECT * FROM private.foreign_cost_tag_creators"),
        { code: "42501" }
      );
    } finally {
      await client.query("ROLLBACK");
    }
  }
  assert.deepEqual(await caller(preparer).capabilities(), {
    ...beforeGrant,
    createTags: true,
  });
  assert.equal((await caller(restricted).capabilities()).createTags, false);
  const spoofed = { ...newTag, userId: 1, createTags: true, manageTags: true };
  await assert.rejects(caller(restricted).saveTag(spoofed), forbidden);
  const created = await caller(preparer).saveTag(newTag);
  const edit = { ...newTag, id: created.id, active: false };
  await assert.rejects(caller(preparer).saveTag(edit), forbidden);
  await assert.rejects(caller(preparer).saveTag({ ...edit, id: 0 }), {
    code: "BAD_REQUEST",
  });
  assert.equal(
    (await ops.getTags(preparer)).find(t => t.id === created.id)?.active,
    true
  );
  for (const actor of [superuser, central, accounting]) {
    const caps = await ops.getCapabilities(actor);
    assert(caps.manageTags && caps.createTags);
    await ops.saveTag(actor, edit);
  }
  for (const buildreqRole of [
    "gerente",
    "superintendente_aprobador",
    "financiero",
  ]) {
    const actor = { ...preparer, buildreqRole };
    assert.equal((await ops.getCapabilities(actor)).createTags, false);
    await assert.rejects(ops.saveTag(actor, newTag), forbidden);
  }
  await client.query('UPDATE users SET "isActive"=false WHERE id=1');
  await assert.rejects(caller(preparer).saveTag(newTag), forbidden);
  await client.query('UPDATE users SET "isActive"=true WHERE id=1');
  await client.query(
    "DELETE FROM private.foreign_cost_tag_creators WHERE user_id=1"
  );
  await assert.rejects(
    caller(preparer).saveTag({ ...newTag, name: "Tras revocar" }),
    forbidden
  );
  assert.deepEqual(await caller(preparer).capabilities(), beforeGrant);
  const fractions = (id: number, a: string, b: string) => [
    { orderItemId: id, projectId: 1, value: a },
    { orderItemId: id, projectId: 2, value: b },
  ];
  assert.deepEqual(
    (await ops.getOrder(central, 1)).projects.map(project => project.id),
    [1, 2, 3]
  );
  assert.deepEqual(
    (await ops.getOrder(preparer, 1)).projects.map(project => project.id),
    [1, 2]
  );
  const secondaryAllocations = [
    { orderItemId: 1, projectId: 1, value: "50" },
    { orderItemId: 1, projectId: 4, value: "50" },
  ];
  await assert.rejects(
    ops.saveAllocations(central, {
      orderId: 1,
      warehouseId: 1,
      allocations: secondaryAllocations,
    }),
    /grupo financiero secundario/
  );
  await assert.rejects(
    ops.saveAllocations(restricted, {
      orderId: 1,
      warehouseId: 1,
      allocations: fractions(1, "50", "50"),
    }),
    /acceso/
  );
  await assert.rejects(
    ops.saveAllocations(preparer, {
      orderId: 1,
      warehouseId: 1,
      allocations: fractions(1, "99.995", "0.005"),
    }),
    /precisión/
  );
  await assert.rejects(
    ops.saveAllocations(preparer, {
      orderId: 1,
      warehouseId: 2,
      allocations: fractions(1, "50", "50"),
    }),
    /bodega compartida/
  );
  for (const id of [1, 2]) {
    await ops.saveAllocations(preparer, {
      orderId: id,
      warehouseId: 1,
      allocations: fractions(id, "50", "50"),
    });
    await ops.saveTransit(preparer, {
      orderId: id,
      reference: "INV-" + id,
      exchangeRate: "27.0405",
      documentDate: "2026-12-10",
    });
  }
  assert.deepEqual(
    (await ops.getOrder(preparer, 1)).allocations.map(a => a.projectName),
    ["Obra A", "Obra B"]
  );
  await ops.saveAllocations(preparer, {
    orderId: 3,
    allocations: fractions(3, "50", "50"),
  });
  await assert.rejects(ops.getOrder(restricted, 1), /acceso/);
  await client.query(`
    INSERT INTO receipts(id,"receiptNumber","sourceType","sourceId","projectId",currency,"exchangeRate","exchangeRateDate","receivedById",status)
      SELECT o.id,'R-'||o.id,'purchase_order',o.id,1,o.currency,o."exchangeRate",o."exchangeRateDate",1,'completa' FROM "purchaseOrders" o;
    INSERT INTO "receiptItems"(id,"receiptId","sourceItemId","sapItemCode","itemName","quantityExpected","quantityReceived","unitPrice",subtotal,"warehouseId")
      SELECT id,id,id,"currentSapItemCode","itemName",quantity,quantity,"unitPrice",quantity*"unitPrice",CASE WHEN id=3 THEN NULL WHEN id=4 THEN 2 ELSE 1 END FROM "purchaseOrderItems";
    INSERT INTO "foreignReceiptAllocations"("receiptItemId","projectId",quantity) VALUES(1,1,50),(1,2,50),(2,1,50),(2,2,50);
    INSERT INTO invoices(id,"invoiceDocumentNumber","receiptId","purchaseOrderId","projectId","postingDate","receiptDate","emissionDeadline",subtotal,"taxAmount",total,"netPayable")
      SELECT id,'F-'||id,id,id,1,'2026-12-10','2026-12-10','2027-12-31',subtotal,0,subtotal,subtotal FROM "receiptItems";
    INSERT INTO "invoiceItems"(id,"invoiceId","receiptItemId","itemName",quantity,subtotal,total) VALUES(3,3,3,'Servicio',1,10.01,10.01);
  `);
  assert.deepEqual(
    (await ops.getOrder(preparer, 3)).serviceAllocations.map(x => x.subtotal),
    ["5.01", "5.00"]
  );
  await client.query(
    `UPDATE invoices SET status='pendiente_contabilizar' WHERE id=3`
  );
  await assert.rejects(
    client.query(
      `UPDATE invoices SET status='pendiente_contabilizar' WHERE id=1`
    ),
    /Costos/
  );
  assert.deepEqual(
    (await ops.eligibleReceipts(preparer)).map(r => r.id),
    [2, 1]
  );
  const usdSuggestion = (await ops.eligibleReceipts(preparer)).find(
    r => r.id === 1
  )!;
  assert.equal(usdSuggestion.currency, "USD");
  assert.equal(usdSuggestion.suggestedReference, "INV-1");
  assert.equal(usdSuggestion.suggestedDocumentDate, "2026-12-10");
  assert.equal(usdSuggestion.suggestedExchangeRate, "27.04050000");
  await assert.rejects(
    ops.saveAllocations(preparer, {
      orderId: 1,
      warehouseId: 1,
      allocations: [],
    }),
    /recepción/
  );
  const agent = await ops.saveTag(central, {
    name: "Agente",
    account: "TRANS",
    sapCode: "",
    active: true,
  });
  const freight = await ops.saveTag(central, {
    name: "Flete",
    account: "TRANS",
    sapCode: "",
    active: true,
  });
  const draft = {
    reference: "EM-01",
    invoices: [
      {
        receiptId: 1,
        reference: "FACT-1",
        documentDate: "2026-12-11",
        exchangeRate: "26.5",
      },
      {
        receiptId: 2,
        reference: "FACT-2",
        documentDate: "2026-12-12",
        exchangeRate: "27.1",
      },
    ],
    receiptIds: [1, 2],
    charges: [
      {
        tagId: agent.id,
        document: "A",
        amount: "57500",
        recoverableTax: "7500",
      },
      {
        tagId: freight.id,
        document: "F",
        amount: "15000",
        recoverableTax: "0",
      },
    ],
  };
  await assert.rejects(
    ops.saveShipment(preparer, {
      ...draft,
      receiptIds: [4],
      invoices: [{ ...draft.invoices[0], receiptId: 4 }],
    }),
    /bodega virtual/
  );
  await client.query(`
    INSERT INTO receipts(id,"receiptNumber","sourceType","sourceId","projectId","receivedById",status)
      VALUES(5,'R-5','purchase_order',1,1,1,'completa');
    INSERT INTO "receiptItems"(id,"receiptId","sourceItemId","sapItemCode","itemName","quantityExpected","quantityReceived","unitPrice",subtotal,"warehouseId")
      VALUES(5,5,1,'W','Fuera de bodega virtual',1,1,20,20,2);
    INSERT INTO invoices(id,"invoiceDocumentNumber","receiptId","purchaseOrderId","projectId","postingDate","receiptDate","emissionDeadline",subtotal,"taxAmount",total,"netPayable")
      VALUES(5,'F-5',5,1,1,'2026-12-10','2026-12-10','2027-12-31',20,0,20,20);
  `);
  await assert.rejects(
    ops.saveShipment(preparer, {
      ...draft,
      receiptIds: [1, 5],
      invoices: [draft.invoices[0], { ...draft.invoices[1], receiptId: 5 }],
    }),
    /bodega virtual/
  );
  for (const invoices of [
    draft.invoices.slice(0, 1),
    [draft.invoices[0], draft.invoices[0]],
    [...draft.invoices, { ...draft.invoices[0], receiptId: 5 }],
  ]) {
    await assert.rejects(ops.saveShipment(preparer, { ...draft, invoices }), {
      message:
        "Cada recepción del embarque debe tener una sola factura del proveedor.",
    });
  }
  for (const patch of [
    { reference: " " },
    { documentDate: "2026-02-30" },
    { exchangeRate: "0" },
  ])
    await assert.rejects(
      ops.saveShipment(preparer, {
        ...draft,
        invoices: [{ ...draft.invoices[0], ...patch }, draft.invoices[1]],
      }),
      {
        message:
          "Registre la factura del proveedor de cada recepción: número, fecha y tasa.",
      }
    );
  const { id } = await ops.saveShipment(preparer, draft);
  await assert.rejects(ops.getShipment(restricted, id), /otro proyecto/);
  assert.equal((await ops.listShipments(restricted)).length, 0);
  assert.equal((await ops.listShipments(central)).length, 1);
  const adminCaller = caller(superuser);
  const accountingCaller = caller(accounting);
  await assert.rejects(caller(null).pendingAccounting(), {
    code: "UNAUTHORIZED",
  });
  await assert.rejects(caller(central).pendingAccounting(), forbidden);
  await assert.rejects(caller(restricted).pendingAccounting(), forbidden);
  assert.equal((await accountingCaller.pendingAccounting()).total, 0);
  const saved = await ops.getShipment(preparer, id);
  assert.deepEqual(saved.totals, {
    baseHnl: "807000.00",
    chargesHnl: "65000.00",
    totalHnl: "872000.00",
  });
  assert.deepEqual(
    saved.rates.map(r => r.exchangeRate),
    ["26.50000000", "27.10000000"]
  );
  await assert.rejects(
    ops.saveShipment(preparer, { ...draft, reference: "DUPLICATE" }),
    /otro embarque/
  );
  assert.deepEqual(
    saved.lines.map(l => l.baseHnl),
    ["265000.00", "542000.00"]
  );
  assert.equal(saved.invoices.totals.totalHnl, saved.totals.totalHnl);
  assert.equal("rateSource" in saved, false);
  assert.equal("availableProjects" in saved, false);
  assert.equal(
    (
      await client.query(
        'SELECT "rateSource" FROM "foreignShipments" WHERE id=$1',
        [id]
      )
    ).rows[0].rateSource,
    null
  );
  assert.equal(
    shipmentAction.safeParse({ id, revision: 1, action: "approve", note: "" })
      .success,
    false
  );
  for (const actor of [
    accounting,
    { id: 4, role: "user", buildreqRole: "jefe_bodega_central" },
  ])
    await assert.rejects(
      ops.transition(actor, { id, revision: 1, action: "submit", note: "" }),
      /permiso/
    );
  await client.query("UPDATE projects SET status='inactivo' WHERE id=2");
  await assert.rejects(
    ops.transition(preparer, { id, revision: 1, action: "submit", note: "" }),
    /activos/
  );
  await client.query("UPDATE projects SET status='activo' WHERE id=2");
  await client.query("UPDATE \"foreignCostTags\" SET account='' WHERE id=$1", [
    agent.id,
  ]);
  await assert.rejects(
    ops.transition(preparer, { id, revision: 1, action: "submit", note: "" }),
    /cuenta transitoria/
  );
  await client.query(
    "UPDATE \"foreignCostTags\" SET account='TRANS' WHERE id=$1",
    [agent.id]
  );
  await client.query("UPDATE invoices SET status='anulada' WHERE id=2");
  await assert.rejects(
    ops.transition(preparer, { id, revision: 1, action: "submit", note: "" }),
    /anulada/
  );
  await client.query("UPDATE invoices SET status='borrador' WHERE id=2");
  await ops.transition(preparer, {
    id,
    revision: 1,
    action: "submit",
    note: "",
  });
  await assert.rejects(
    ops.transition(preparer, {
      id,
      revision: 2,
      action: "return",
      note: "Corregir",
    }),
    /permiso/
  );
  assert.equal((await ops.getShipment(accounting, id)).status, "approved");
  const queue = await accountingCaller.pendingAccounting({
    search: " em-0 ",
    page: 2,
    pageSize: 1,
  });
  assert.equal(queue.total, 1);
  assert.equal(queue.page, 1);
  assert.equal(queue.totalPages, 1);
  assert.equal(queue.items.length, 1);
  const [entry] = queue.items;
  assert.equal(entry.id, id);
  assert.equal(entry.reference, draft.reference);
  assert.equal(entry.totalHnl, saved.totals.totalHnl);
  assert.equal(entry.receiptCount, 2);
  assert.equal(new Date(entry.updatedAt).toISOString(), entry.updatedAt);
  assert.deepEqual((await adminCaller.pendingAccounting()).items, queue.items);
  const noMatches = await adminCaller.pendingAccounting({ search: "EM-02" });
  assert.equal(noMatches.total, 0);
  assert.equal(noMatches.totalAll, 1);
  assert.deepEqual(noMatches.items, []);
  await ops.transition(accounting, {
    id,
    revision: 2,
    action: "return",
    note: "Revisar cargos",
  });
  assert.equal((await adminCaller.pendingAccounting()).total, 0);
  await ops.transition(preparer, {
    id,
    revision: 3,
    action: "submit",
    note: "",
  });
  await client.query(
    `UPDATE invoices SET status='pendiente_contabilizar' WHERE id=1`
  );
  await assert.rejects(
    client.query(`UPDATE receipts SET status='anulada' WHERE id=1`),
    /nacionalización/
  );
  for (const actor of [
    central,
    preparer,
    { ...superuser, buildreqRole: "gerente" },
    { ...superuser, buildreqRole: "superintendente_aprobador" },
  ])
    await assert.rejects(
      ops.transition(actor, {
        id,
        revision: 4,
        action: "post",
        note: "",
        confirmAmounts: true,
      }),
      forbidden
    );
  assert.equal((await adminCaller.shipment({ id })).capabilities.post, true);
  for (const actor of [accounting, superuser])
    await assert.rejects(
      ops.transition(actor, { id, revision: 4, action: "post", note: "" }),
      /confirmar/
    );
  await assert.rejects(
    client.query(`UPDATE invoices SET status='registrada' WHERE id=1`),
    /confirmar los importes/
  );
  await assert.rejects(
    client.query(`UPDATE "receiptItems" SET "quantityReceived"=90 WHERE id=1`),
    /nacionalización/
  );
  await assert.rejects(
    ops.transition(accounting, {
      id,
      revision: 4,
      action: "return",
      note: "Cambio de cargo",
    }),
    /primero a revisión/
  );
  await client.query(`UPDATE invoices SET status='revisada' WHERE id=1`);
  await adminCaller.transition({
    id,
    revision: 4,
    action: "return",
    note: "Revisar valoración",
  });
  const returned = await adminCaller.shipment({ id });
  assert.equal(returned.status, "draft");
  assert.equal(returned.events.at(-1)?.actorId, superuser.id);
  await ops.transition(preparer, {
    id,
    revision: 5,
    action: "submit",
    note: "",
  });
  const stock = () =>
    client
      .query(
        'SELECT "projectId","warehouseId","sapItemCode","currentStock" FROM "inventoryItems" ORDER BY id'
      )
      .then(result => result.rows);
  await client.query(`
    INSERT INTO "inventoryItems" ("projectId","warehouseId","sapItemCode",name,"currentStock")
    SELECT a."projectId",ri."warehouseId",ri."sapItemCode",ri."itemName",a.quantity
    FROM "foreignReceiptAllocations" a JOIN "receiptItems" ri ON ri.id=a."receiptItemId"
  `);
  const physicalStock = await stock();
  const approved = await ops.getShipment(accounting, id);
  assert.equal(approved.status, "approved");
  assert.equal(approved.legacyInvoices, false);
  assert.deepEqual(approved.totals, saved.totals);
  assert.equal(approved.invoices.totals.totalHnl, approved.totals.totalHnl);
  assert.deepEqual(approved.lines[0].allocations, [
    { projectId: 1, quantity: "50.0000", totalHnl: "143172.25" },
    { projectId: 2, quantity: "50.0000", totalHnl: "143172.24" },
  ]);
  // A snapshot freezes invoice rates, even if order/transit rates later change.
  await client.query(
    'UPDATE "foreignTransitDocuments" SET "exchangeRate"=30 WHERE "orderId"=1'
  );
  assert.deepEqual(
    (await ops.getShipment(accounting, id)).invoices,
    approved.invoices
  );
  assert.deepEqual(await stock(), physicalStock);
  // Legacy approved shipments have a frozen snapshot without supplier invoices.
  await client.query(
    `UPDATE "foreignShipments" SET snapshot = snapshot - 'invoices' WHERE id=$1`,
    [id]
  );
  await client.query(
    'DELETE FROM "foreignShipmentInvoices" WHERE "shipmentId"=$1',
    [id]
  );
  const legacyApproved = await ops.getShipment(accounting, id);
  assert.equal(legacyApproved.status, "approved");
  assert.equal(
    (await accountingCaller.pendingAccounting()).items[0].totalHnl,
    saved.totals.totalHnl
  );
  assert.equal(legacyApproved.legacyInvoices, true);
  assert.equal(legacyApproved.invoiceRegistrationRequired, false);
  assert.deepEqual(legacyApproved.invoices.supplier, []);
  assert.deepEqual(legacyApproved.invoices.charges, approved.invoices.charges);
  assert.deepEqual(legacyApproved.invoices.totals, approved.invoices.totals);
  assert.equal(
    legacyApproved.invoices.totals.totalHnl,
    legacyApproved.totals.totalHnl
  );
  assert.deepEqual(legacyApproved.rates, approved.rates);
  assert.deepEqual(legacyApproved.lines, approved.lines);
  assert.deepEqual(legacyApproved.totals, approved.totals);
  // El costo de artículo corresponde a la línea completa, aunque se haya
  // repartido entre proyectos y no haya invoiceItems de material en la semilla.
  const definitiveCosts = async () =>
    (
      await client.query(`
        SELECT h."receiptItemId", c."itemCode", h.currency, h.quantity,
          h."exchangeRate", h."baseAmountHnl", h."chargesAmountHnl", h."unitCostHnl",
          h."effectiveDate" = r."receiptDate" AS "receiptDateMatches",
          EXISTS (
            SELECT 1 FROM "foreignLandedCosts" f
            WHERE f."receiptItemId" = h."receiptItemId"
              AND date_trunc('milliseconds', f."postedAt" AT TIME ZONE 'UTC')
                = date_trunc('milliseconds', h."confirmedAt")
          ) AS "postingDateMatches"
        FROM "articleCostHistory" h
        LEFT JOIN "sapCatalog" c ON c.id = h."articleId"
        LEFT JOIN receipts r ON r.id = h."receiptId"
        WHERE h.status = 'definitivo'
        ORDER BY h."receiptItemId"
      `)
    ).rows;
  assert.deepEqual(await definitiveCosts(), []);
  const confirmation = {
    id,
    revision: approved.revision,
    action: "post" as const,
    note: "Verificado",
    confirmAmounts: true,
  };
  const posted = await Promise.all([
    ops.transition(accounting, confirmation),
    ops.transition(accounting, confirmation),
  ]);
  assert(posted.every(r => r.status === "posted"));
  assert.equal((await accountingCaller.pendingAccounting()).total, 0);
  const legacyPosted = await ops.getShipment(accounting, id);
  assert.equal(legacyPosted.status, "posted");
  assert.equal(legacyPosted.legacyInvoices, true);
  assert.deepEqual(legacyPosted.invoices, legacyApproved.invoices);
  assert.deepEqual(legacyPosted.lines, legacyApproved.lines);
  const usdCosts = [
    {
      receiptItemId: 1,
      itemCode: "W",
      currency: "USD",
      quantity: "100.00",
      exchangeRate: "26.50000000",
      baseAmountHnl: "265000.0000",
      chargesAmountHnl: "21344.4900",
      unitCostHnl: "2863.44490000",
      receiptDateMatches: true,
      postingDateMatches: true,
    },
    {
      receiptItemId: 2,
      itemCode: "B",
      currency: "USD",
      quantity: "100.00",
      exchangeRate: "27.10000000",
      baseAmountHnl: "542000.0000",
      chargesAmountHnl: "43655.5100",
      unitCostHnl: "5856.55510000",
      receiptDateMatches: true,
      postingDateMatches: true,
    },
  ];
  assert.deepEqual(await definitiveCosts(), usdCosts);
  await client.query(`
    INSERT INTO "treasuryPaymentBatches"(id,"batchNumber","projectId",currency,"requestedPaymentDate","createdById") VALUES(1,'TRANSFER-1',1,'HNL','2026-12-10',1);
    INSERT INTO "treasuryPaymentItems"(id,"batchId","invoiceId","supplierCode","supplierName","invoiceDocumentNumber",currency,"invoiceNetPayable","requestedAmount")
      VALUES(1,1,1,'PROV','Proveedor','F-1','HNL',100,100);
  `);
  const database = (await (await import("../server/db")).getDb())!;
  const { isForeignPurchasePilot } = await import(
    "../server/erpSync/foreignPilot"
  );
  // La factura 3 es un servicio de una orden local repartido por porcentaje. Desde el 16 de
  // diciembre su costo por proyecto puede cambiar en el cierre de mes, así que queda dentro
  // del piloto y no se envía sola a SAP (encargo 03).
  assert.equal(await isForeignPurchasePilot(database, "invoice", 3), true);
  const { captureAccountedInvoice, captureAccountedPayment } = await import(
    "../server/erpSync/capture"
  );
  // This fixture has no tracking queue. Any attempted enqueue would fail.
  await database.transaction(async tx => {
    await captureAccountedInvoice(tx, 1, { ERP_SYNC_ENABLED: "true" });
    await captureAccountedPayment(tx, 1, { ERP_SYNC_ENABLED: "true" });
  });
  const build = (
    await import("../server/erpSync/loaders")
  ).createBuildPayload();
  for (const kind of [
    "invoice.create",
    "retention.create",
    "payment.create",
  ] as const) {
    const result = await build({
      id: 1,
      entityId: "1",
      entityType: kind === "payment.create" ? "payment" : "invoice",
      kind,
      status: "pending",
      attempts: 0,
      remoteId: null,
      sendStartedAt: null,
      acceptedAt: null,
      createdAt: new Date(),
    });
    assert.equal(result.kind, "invalid");
    if (result.kind === "invalid")
      assert.match(result.errors.join(" "), /Precios de entrega/);
  }

  await client.query(`UPDATE invoices SET status=\'registrada\' WHERE id=1`);
  const costsAfter = await client.query(
    `SELECT "projectId",sum("totalHnl")::text AS cost FROM "foreignLandedCosts" GROUP BY "projectId" ORDER BY "projectId"`
  );
  assert.deepEqual(costsAfter.rows, [
    { projectId: 1, cost: "436000.01" },
    { projectId: 2, cost: "435999.99" },
  ]);
  const detail = await ops.getShipment(accounting, id);
  assert.deepEqual(detail.lines[0].allocations, approved.lines[0].allocations);
  assert.deepEqual(await stock(), physicalStock);
  const roles = await client.query(
    "SELECT rolname FROM pg_roles WHERE rolname IN ('authenticated','anon')"
  );
  for (const { rolname } of roles.rows) {
    for (const table of [
      "foreignShipmentInvoices",
      "foreignConsumptionAllocations",
    ]) {
      await client.query("BEGIN");
      try {
        await client.query(
          rolname === "anon"
            ? "SET LOCAL ROLE anon"
            : "SET LOCAL ROLE authenticated"
        );
        await assert.rejects(client.query(`SELECT * FROM "${table}"`), {
          code: "42501",
        });
      } finally {
        await client.query("ROLLBACK");
      }
    }
  }
  await assert.rejects(
    client.query(
      `INSERT INTO "foreignShipmentEvents"("shipmentId",revision,action,"actorId",note) VALUES($1,9001,'redistribute',5,'Sin detalle')`,
      [id]
    ),
    { code: "23514" }
  );
  await assert.rejects(
    client.query(
      `INSERT INTO "foreignConsumptionAllocations"("shipmentId","receiptItemId","projectId",mode,value,"sourceHash")
     VALUES($1,5,1,'quantity',1,repeat('a',64))`,
      [id]
    ),
    { code: "23503" }
  );
  assert.equal(detail.events.filter(e => e.action === "post").length, 1);
  assert.equal(
    (
      await client.query(
        `SELECT relrowsecurity FROM pg_class WHERE oid='public."foreignShipmentInvoices"'::regclass`
      )
    ).rows[0].relrowsecurity,
    true
  );
  // HNL is always one; editing replaces invoices and removing a link cascades.
  await client.query(`
    INSERT INTO "foreignOrderPlans"("orderId","warehouseId","updatedById") VALUES(4,1,1);
    UPDATE "receiptItems" SET "warehouseId"=1 WHERE id=4;
    INSERT INTO "foreignReceiptAllocations"("receiptItemId","projectId",quantity) VALUES(4,1,1);
    INSERT INTO receipts(id,"receiptNumber","sourceType","sourceId","projectId",currency,"receivedById",status,"invoiceNumber","documentDate")
      VALUES(6,'R-6','purchase_order',4,1,'HNL',1,'completa','HNL-6','2026-12-15');
    INSERT INTO "receiptItems"(id,"receiptId","sourceItemId","sapItemCode","itemName","quantityExpected","quantityReceived","unitPrice",subtotal,"warehouseId")
      VALUES(6,6,4,'W','Material HNL',1,1,5,5,1);
    INSERT INTO "foreignReceiptAllocations"("receiptItemId","projectId",quantity) VALUES(6,1,1);
    INSERT INTO invoices(id,"invoiceDocumentNumber","receiptId","purchaseOrderId","projectId","postingDate","receiptDate","emissionDeadline",subtotal,"taxAmount",total,"netPayable")
      VALUES(6,'F-6',6,4,1,'2026-12-15','2026-12-15','2027-12-31',5,0,5,5);
  `);
  const hnlSuggestion = (await ops.eligibleReceipts(preparer)).find(
    r => r.id === 6
  )!;
  assert.equal(hnlSuggestion.suggestedReference, "HNL-6");
  assert.equal(hnlSuggestion.suggestedDocumentDate, "2026-12-15");
  assert.equal(hnlSuggestion.suggestedExchangeRate, "1");
  const hnlInput = {
    reference: "EM-HNL",
    receiptIds: [4, 6],
    charges: [],
    invoices: [4, 6].map(receiptId => ({
      receiptId,
      reference: "HNL-" + receiptId,
      documentDate: "2026-12-15",
      exchangeRate: "99",
    })),
  };
  const hnl = await ops.saveShipment(preparer, hnlInput);
  assert.deepEqual(
    (await ops.getShipment(preparer, hnl.id)).receiptInvoices.map(
      i => i.exchangeRate
    ),
    ["1", "1"]
  );
  assert.deepEqual(
    (
      await client.query(
        'SELECT "exchangeRate"::text FROM "foreignShipmentInvoices" WHERE "shipmentId"=$1',
        [hnl.id]
      )
    ).rows,
    [{ exchangeRate: "1.00000000" }, { exchangeRate: "1.00000000" }]
  );
  await ops.saveShipment(preparer, {
    ...hnlInput,
    id: hnl.id,
    revision: 1,
    receiptIds: [4],
    invoices: [{ ...hnlInput.invoices[0], reference: "HNL-CORREGIDA" }],
  });
  assert.deepEqual(
    (
      await client.query(
        'SELECT "receiptId",reference FROM "foreignShipmentInvoices" WHERE "shipmentId"=$1',
        [hnl.id]
      )
    ).rows,
    [{ receiptId: 4, reference: "HNL-CORREGIDA" }]
  );
  await assert.rejects(
    ops.saveShipment(preparer, { ...hnlInput, id: hnl.id, revision: 1 }),
    /ha cambiado/
  );

  // Old consumption overrides no longer change either costs or visibility.
  await client.query(
    `INSERT INTO "foreignConsumptionAllocations"("shipmentId","receiptItemId","projectId",mode,value,"sourceHash") VALUES($1,4,3,'quantity',1,repeat('a',64))`,
    [hnl.id]
  );
  assert.deepEqual(
    (await ops.getShipment(preparer, hnl.id)).lines[0].allocations,
    [{ projectId: 1, quantity: "1.0000", totalHnl: "5.00" }]
  );
  const historicalChange = [
    {
      lineId: 4,
      itemName: "Material HNL",
      before: {
        mode: "quantity",
        allocations: [{ projectId: 1, value: "1.0000", totalHnl: "5.00" }],
      },
      after: {
        mode: "quantity",
        allocations: [{ projectId: 2, value: "1.0000", totalHnl: "5.00" }],
      },
    },
  ];
  await client.query(
    `INSERT INTO "foreignShipmentEvents"("shipmentId",revision,action,"actorId",note,"distributionChange") VALUES($1,3,'redistribute',5,'Ajuste anterior',$2::jsonb)`,
    [hnl.id, JSON.stringify(historicalChange)]
  );
  await client.query(
    `UPDATE "foreignShipments" SET status='review',revision=3 WHERE id=$1`,
    [hnl.id]
  );
  await client.query(
    'DELETE FROM "foreignShipmentInvoices" WHERE "shipmentId"=$1',
    [hnl.id]
  );
  const legacy = await ops.getShipment(preparer, hnl.id);
  assert.equal(legacy.invoiceRegistrationRequired, true);
  assert.equal(
    legacy.events.some(e => e.action === "redistribute"),
    true
  );
  await assert.rejects(
    ops.transition(
      { id: 4, role: "user", buildreqRole: "jefe_bodega_central" },
      { id: hnl.id, revision: 3, action: "return", note: "Corregir" }
    ),
    /permiso/
  );
  await ops.transition(preparer, {
    id: hnl.id,
    revision: 3,
    action: "return",
    note: "Completar facturas",
  });
  await assert.rejects(
    ops.transition(preparer, {
      id: hnl.id,
      revision: 4,
      action: "submit",
      note: "",
    }),
    {
      message:
        "Registre la factura del proveedor de cada recepción: número, fecha y tasa.",
    }
  );
  await client.query(
    `UPDATE "foreignShipments" SET status='review' WHERE id=$1`,
    [hnl.id]
  );
  await ops.transition(accounting, {
    id: hnl.id,
    revision: 4,
    action: "return",
    note: "Completar facturas",
  });
  await ops.saveShipment(preparer, { ...hnlInput, id: hnl.id, revision: 5 });
  const corrected = await ops.getShipment(preparer, hnl.id);
  assert.equal(corrected.invoiceRegistrationRequired, false);
  await ops.transition(preparer, {
    id: hnl.id,
    revision: corrected.revision,
    action: "submit",
    note: "",
  });
  const pending = await adminCaller.shipment({ id: hnl.id });
  assert.deepEqual(await definitiveCosts(), usdCosts);
  await adminCaller.transition({
    id: hnl.id,
    revision: pending.revision,
    action: "post",
    confirmAmounts: true,
    note: "Importes verificados",
  });
  const postedByAdmin = await ops.getShipment(accounting, hnl.id);
  assert.equal(postedByAdmin.status, "posted");
  assert.equal(postedByAdmin.events.at(-1)?.actorId, superuser.id);
  const expectedCosts = [
    ...usdCosts,
    ...[4, 6].map(receiptItemId => ({
      receiptItemId,
      itemCode: "W",
      currency: "HNL",
      quantity: "1.00",
      exchangeRate: "1.00000000",
      baseAmountHnl: "5.0000",
      chargesAmountHnl: "0.0000",
      unitCostHnl: "5.00000000",
      receiptDateMatches: true,
      postingDateMatches: true,
    })),
  ];
  assert.deepEqual(await definitiveCosts(), expectedCosts);
  const { backfillArticleCostHistory } = await import(
    "../server/articleCostHistory"
  );
  await client.query('DELETE FROM "articleCostHistory"');
  await backfillArticleCostHistory(database, { apply: true });
  assert.deepEqual(await definitiveCosts(), expectedCosts);
  await backfillArticleCostHistory(database, { apply: true });
  assert.deepEqual(await definitiveCosts(), expectedCosts);
  assert.deepEqual(await stock(), physicalStock);
  const { exerciseServiceInvoicesWithoutReview } = await import(
    "./test-virtual-invoice-consumption-db"
  );
  await exerciseServiceInvoicesWithoutReview(client);
}
async function main() {
  const source = process.env.FOREIGN_TEST_ADMIN_URL;
  if (
    !source ||
    !["localhost", "127.0.0.1", "[::1]"].includes(new URL(source).hostname)
  )
    throw Error(
      "Defina FOREIGN_TEST_ADMIN_URL para un servidor de pruebas local."
    );
  const name = "br_foreign_" + randomBytes(8).toString("hex");
  const admin = new Client({ connectionString: source });
  await admin.connect();
  try {
    await admin.query('CREATE DATABASE "' + name + '"');
    try {
      const url = new URL(source);
      url.pathname = "/" + name;
      process.env.DATABASE_URL = url.toString();
      const client = new Client({ connectionString: url.toString() });
      await client.connect();
      try {
        await exercise(client);
      } finally {
        const { getDb } = await import("../server/db");
        const pool = (await getDb())?.$client;
        if (pool instanceof Pool) await pool.end();
        await client.end();
      }
    } finally {
      await admin.query('DROP DATABASE "' + name + '" WITH (FORCE)');
    }
  } finally {
    await admin.end();
  }
  console.log(
    "Verificados embarques con dos órdenes de origen, reparto local de servicios, tasas, cierre a centavos y contabilización concurrente por Contabilidad, facturas del proveedor, auditoría y stock físico intacto."
  );
}
main().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
