import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Client } from "pg";
import {
  applyInvoiceReview,
  availability,
  invoiceDetail,
  listInvoices,
} from "../server/virtualInvoiceConsumption";

async function makeInvoice(
  client: Client,
  id: number,
  options: {
    service?: boolean;
    shared?: boolean;
    divided?: boolean;
    closed?: boolean;
  } = {}
) {
  const code = options.service ? "S" : "W";
  const warehouse = options.shared ? 1 : 2;
  const currency = options.service ? "USD" : "HNL";
  const rate = currency === "USD" ? 27 : null;
  const rateDate = rate ? "2026-12-10" : null;
  await client.query(
    `INSERT INTO "purchaseOrders" (id,"orderNumber","purchaseType","projectId",currency,status,"createdById","exchangeRate","exchangeRateDate")
    VALUES ($1,'OC-VIRTUAL-'||$1::int,'local',1,$2,'emitida',1,$3,$4)`,
    [id, currency, rate, rateDate]
  );
  await client.query(
    `INSERT INTO "purchaseOrderItems" (id,"purchaseOrderId","currentSapItemCode","itemName",quantity,"unitPrice")
    VALUES ($1,$1,$2,'Renglón de prueba',2,5.005)`,
    [id, code]
  );
  if (options.divided) {
    await client.query(
      `INSERT INTO "foreignOrderAllocations" ("orderItemId","projectId",value) VALUES ($1,1,60),($1,2,40)`,
      [id]
    );
  }
  await client.query(
    `INSERT INTO receipts (id,"receiptNumber","sourceType","sourceId","projectId",currency,"receivedById",status,"exchangeRate","exchangeRateDate")
    VALUES ($1,'R-VIRTUAL-'||$1::int,'purchase_order',$1,1,$2,1,'completa',$3,$4)`,
    [id, currency, rate, rateDate]
  );
  await client.query(
    `INSERT INTO "receiptItems" (id,"receiptId","sourceItemId","sapItemCode","itemName","quantityExpected","quantityReceived","unitPrice",subtotal,total,"warehouseId")
    VALUES ($1,$1,$1,$2,'Renglón de prueba',2,2,5.005,10.01,10.01,$3)`,
    [id, code, options.service ? null : warehouse]
  );
  await client.query(
    `INSERT INTO invoices(id,"invoiceDocumentNumber","receiptId","purchaseOrderId","projectId",currency,"postingDate","receiptDate","emissionDeadline",subtotal,total,"netPayable",status,"exchangeRate","exchangeRateDate")
    VALUES($1,'FT-VIRTUAL-'||$1::int,$1,$1,1,$2,now(),now(),now(),10.01,10.01,10.01,$3,$4,$5)`,
    [id, currency, options.closed ? "registrada" : "borrador", rate, rateDate]
  );
  await client.query(
    `INSERT INTO "invoiceItems"(id,"invoiceId","purchaseOrderItemId","receiptItemId","currentSapItemCode","itemName",quantity,"unitPrice",subtotal,total)
    VALUES($1,$1,$1,$1,$2,'Renglón de prueba',2,5.005,10.01,10.01)`,
    [id, code]
  );
}

/** Uses the disposable PostgreSQL database and base catalog from test-foreign-purchases-db. */
export async function exerciseVirtualInvoiceConsumption(client: Client) {
  const superadmin = { id: 5, role: "admin", buildreqRole: null };
  const central = {
    id: 2,
    role: "user",
    buildreqRole: "administracion_central",
  };
  const accounting = { id: 3, role: "user", buildreqRole: "contable" };
  const serviceId = 501,
    localId = 502,
    ordinaryId = 503,
    historyId = 504;
  await makeInvoice(client, historyId, {
    service: true,
    divided: true,
    closed: true,
  });
  const migration = await readFile(
    new URL(
      "../drizzle/20261210000800_virtual_invoice_consumption.sql",
      import.meta.url
    ),
    "utf8"
  );
  const shipmentInvoicesMigration = await readFile(
    new URL(
      "../drizzle/20261217000100_foreign_shipment_invoices.sql",
      import.meta.url
    ),
    "utf8"
  );
  await client.query(shipmentInvoicesMigration);
  await client.query(shipmentInvoicesMigration);
  await client.query(migration);
  await client.query(migration);
  await makeInvoice(client, serviceId, { service: true, divided: true });
  await makeInvoice(client, localId, { shared: true });
  await makeInvoice(client, ordinaryId);
  const post = (id: number) =>
    client.query("UPDATE invoices SET status='registrada' WHERE id=$1", [id]);
  const stock = async () =>
    (
      await client.query(
        `SELECT id,"projectId","warehouseId","currentStock" FROM "inventoryItems" ORDER BY id`
      )
    ).rows;
  const oldStock = await stock();
  const physicalDistribution = async () =>
    (
      await client.query(
        `
    SELECT * FROM "foreignServiceAllocations" WHERE "invoiceItemId"=$1 ORDER BY "projectId"`,
        [serviceId]
      )
    ).rows;
  const originalService = await physicalDistribution();
  assert.equal(originalService.length, 2);
  const historical = await client.query(
    "SELECT status FROM invoices WHERE id=$1",
    [historyId]
  );
  assert.equal(historical.rows[0].status, "registrada");
  assert.equal(
    (
      await client.query(
        'SELECT count(*)::int AS n FROM "virtualCostReviews" WHERE "invoiceId"=$1',
        [historyId]
      )
    ).rows[0].n,
    0
  );
  await assert.rejects(
    applyInvoiceReview(superadmin, {
      id: historyId,
      revision: 0,
      action: "start",
      note: "Documento histórico",
    })
  );
  await assert.rejects(
    applyInvoiceReview(superadmin, {
      id: ordinaryId,
      revision: 0,
      action: "start",
      note: "Documento sin bodega virtual",
    })
  );
  await post(ordinaryId);

  const candidate = await invoiceDetail(superadmin, localId);
  const search = "FT-VIRTUAL-";
  const proposed = await listInvoices(superadmin, { search, candidates: true });
  const waiting = await listInvoices(superadmin, { search });
  assert.deepEqual(
    proposed.items.map(i => i.id),
    [localId]
  );
  assert.deepEqual(
    waiting.items.map(i => i.id),
    [serviceId]
  );
  assert.equal(candidate.reviewStatus, "available");
  const start = {
    id: localId,
    revision: 0,
    action: "start" as const,
    note: "Combustible compartido, revisar según reportes",
  };
  await assert.rejects(applyInvoiceReview(accounting, start));
  await applyInvoiceReview(central, start);
  assert.equal((await invoiceDetail(superadmin, localId)).revision, 1);
  await assert.rejects(post(localId), /aprobar el consumo/);
  await applyInvoiceReview(superadmin, {
    id: localId,
    revision: 1,
    action: "save",
    note: "Dos obras reportaron una unidad cada una",
    lines: [
      {
        lineId: localId,
        mode: "quantity",
        allocations: [
          { projectId: 3, value: "1" },
          { projectId: 2, value: "1" },
        ],
      },
    ],
  });
  const local = await invoiceDetail(accounting, localId);
  assert.equal(local.currency, "HNL");
  assert.deepEqual(
    local.lines[0].allocations.map(a => [a.projectId, Number(a.amount)]),
    [
      [2, 5.01],
      [3, 5],
    ]
  );
  const oneProject = {
    id: 1,
    role: "user",
    buildreqRole: "administrador_proyecto",
    assignedProjectIds: [1, 2],
  };
  await assert.rejects(invoiceDetail(oneProject, localId), /No se encontró/);
  assert.equal(
    (await listInvoices(oneProject, { search: "FT-VIRTUAL-502" })).items.length,
    0
  );
  await applyInvoiceReview(superadmin, {
    id: localId,
    revision: 2,
    action: "approve",
  });
  await applyInvoiceReview(superadmin, {
    id: localId,
    revision: 3,
    action: "reopen",
    note: "Llegó el reporte final",
  });
  await assert.rejects(post(localId), /aprobar el consumo/);
  await applyInvoiceReview(superadmin, {
    id: localId,
    revision: 4,
    action: "approve",
  });
  await post(localId);
  const unenrolled = 505;
  await makeInvoice(client, unenrolled, { shared: true });
  await post(unenrolled);
  assert.equal(
    (
      await client.query(
        'SELECT count(*)::integer AS n FROM "virtualCostReviews" WHERE "invoiceId"=$1',
        [unenrolled]
      )
    ).rows[0].n,
    0
  );
  const service = await invoiceDetail(superadmin, serviceId);
  assert.equal(service.reviewStatus, "review");
  assert.equal(service.revision, 0);
  assert.equal(service.currency, "USD");
  assert.equal(service.lines[0].lineId, serviceId);
  assert.equal(Number(service.lines[0].amount), 10.01);
  await assert.rejects(post(serviceId), /aprobar el consumo/);
  const split = (left: string, right: string) => [
    {
      lineId: serviceId,
      mode: "percentage" as const,
      allocations: [
        { projectId: 1, value: left },
        { projectId: 3, value: right },
      ],
    },
  ];
  const adjust = {
    id: serviceId,
    revision: 0,
    action: "save" as const,
    note: "Informe de horas remitido por las obras",
    lines: split("50", "50"),
  };
  await assert.rejects(applyInvoiceReview(central, adjust));
  await assert.rejects(
    applyInvoiceReview(superadmin, { ...adjust, lines: split("50", "40") })
  );
  await assert.rejects(
    applyInvoiceReview(superadmin, {
      ...adjust,
      lines: [{ ...adjust.lines[0], lineId: localId }],
    })
  );
  const race = await Promise.allSettled([
    applyInvoiceReview(superadmin, adjust),
    applyInvoiceReview(superadmin, {
      ...adjust,
      note: "Otro editor",
      lines: split("25", "75"),
    }),
  ]);
  assert.equal(race.filter(x => x.status === "fulfilled").length, 1);
  let reviewed = await invoiceDetail(superadmin, serviceId);
  if (race[0].status !== "fulfilled") {
    await applyInvoiceReview(superadmin, {
      ...adjust,
      revision: reviewed.revision,
    });
    reviewed = await invoiceDetail(superadmin, serviceId);
  }
  const allocated = reviewed.lines.find(l => l.lineId === serviceId)!;
  assert.deepEqual(
    allocated.allocations.map(a => [a.projectId, Number(a.amount)]),
    [
      [1, 5.01],
      [3, 5],
    ]
  );
  const approve = {
    id: serviceId,
    revision: reviewed.revision,
    action: "approve" as const,
    note: "Reportes mensuales conciliados",
  };
  await assert.rejects(applyInvoiceReview(accounting, approve));
  await applyInvoiceReview(superadmin, approve);
  const approved = await invoiceDetail(accounting, serviceId);
  assert.equal(approved.reviewStatus, "approved");
  assert.deepEqual(approved.lines[0].allocations, allocated.allocations);
  assert.ok(
    approved.history.some(e => e.action === "save" && e.note === adjust.note)
  );
  await client.query(
    'UPDATE "invoiceItems" SET subtotal=20.01,total=20.01 WHERE id=$1',
    [serviceId]
  );
  const corrected = await invoiceDetail(superadmin, serviceId);
  assert.equal(corrected.reviewStatus, "review");
  assert.ok(corrected.revision > approved.revision);
  assert.ok(corrected.history.some(e => e.action === "source_changed"));
  await assert.rejects(post(serviceId), /aprobar el consumo/);
  await assert.rejects(
    applyInvoiceReview(superadmin, { ...approve, revision: approved.revision })
  );
  await applyInvoiceReview(superadmin, {
    ...approve,
    revision: corrected.revision,
  });
  await post(serviceId);
  const registered = await invoiceDetail(superadmin, serviceId);
  await assert.rejects(
    applyInvoiceReview(superadmin, {
      id: serviceId,
      revision: registered.revision,
      action: "reopen",
      note: "Factura ya registrada",
    })
  );
  await assert.rejects(
    client.query('UPDATE "invoiceItems" SET subtotal=50 WHERE id=$1', [
      serviceId,
    ]),
    /cerrada/
  );
  assert.deepEqual(await stock(), oldStock);
  // A review can redistribute accounting cost while the source service remains at its original percentages.
  assert.deepEqual(
    (await physicalDistribution()).map(p => [p.projectId, p.percentage]),
    originalService.map(p => [p.projectId, p.percentage])
  );

  const mixedInvoice = 506,
    material = 507;
  await makeInvoice(client, mixedInvoice, { service: true, divided: true });
  await client.query(
    `INSERT INTO "purchaseOrderItems"(id,"purchaseOrderId","currentSapItemCode","itemName",quantity,"unitPrice")
    VALUES($1,$2,'W','Material de bodega compartida',1,50)`,
    [material, mixedInvoice]
  );
  await client.query(
    `INSERT INTO "receiptItems"(id,"receiptId","sourceItemId","sapItemCode","itemName","quantityExpected","quantityReceived","unitPrice",subtotal,total,"warehouseId")
    VALUES($1,$2,$1,'W','Material de bodega compartida',1,1,50,50,50,1)`,
    [material, mixedInvoice]
  );
  await client.query(
    `INSERT INTO "invoiceItems"(id,"invoiceId","purchaseOrderItemId","receiptItemId","currentSapItemCode","itemName",quantity,"unitPrice",subtotal,total)
    VALUES($1,$2,$1,$1,'W','Material de bodega compartida',1,50,50,50)`,
    [material, mixedInvoice]
  );
  await client.query(
    `UPDATE invoices SET subtotal=60.01,total=60.01,"netPayable"=60.01 WHERE id=$1`,
    [mixedInvoice]
  );
  const mixedDraft = await invoiceDetail(superadmin, mixedInvoice);
  assert.deepEqual(
    mixedDraft.lines.map(l => l.lineId),
    [mixedInvoice]
  );
  assert.equal(mixedDraft.canStart, true);
  const byProject = (lineId: number) => ({
    lineId,
    mode: "percentage" as const,
    allocations: [
      { projectId: 2, value: "25" },
      { projectId: 3, value: "75" },
    ],
  });
  await assert.rejects(
    applyInvoiceReview(superadmin, {
      id: mixedInvoice,
      revision: 0,
      action: "save",
      note: "Material sin inscribir",
      lines: [byProject(material)],
    }),
    /pertenece/
  );
  await applyInvoiceReview(superadmin, {
    id: mixedInvoice,
    revision: 0,
    action: "save",
    note: "Horas confirmadas",
    lines: [byProject(mixedInvoice)],
  });
  const mixedService = (await invoiceDetail(superadmin, mixedInvoice)).lines[0];
  assert.deepEqual(
    mixedService.allocations.map(a => [a.projectId, Number(a.amount)]),
    [
      [2, 2.5],
      [3, 7.51],
    ]
  );
  await assert.rejects(
    invoiceDetail(oneProject, mixedInvoice),
    /No se encontró/
  );
  await applyInvoiceReview(central, {
    id: mixedInvoice,
    revision: 1,
    action: "start",
    note: "Sumar el material de la bodega virtual",
  });
  const enrolled = await invoiceDetail(superadmin, mixedInvoice);
  assert.equal(enrolled.canStart, false);
  assert.deepEqual(
    enrolled.lines.map(l => l.lineId),
    [mixedInvoice, material]
  );
  assert.deepEqual(enrolled.lines[0], mixedService);
  assert.deepEqual(
    enrolled.lines[1].allocations.map(a => [a.projectId, Number(a.amount)]),
    [[1, 50]]
  );
  await applyInvoiceReview(superadmin, {
    id: mixedInvoice,
    revision: 2,
    action: "approve",
  });
  const mixedFinal = await invoiceDetail(accounting, mixedInvoice);
  assert.deepEqual(mixedFinal.lines[0], mixedService);
  const { getOrder } = await import("../server/foreignPurchases");
  const order = await getOrder(accounting, mixedInvoice);
  assert.deepEqual(
    order.serviceAllocations.map(p => [
      p.invoiceNumber,
      p.currency,
      p.projectId,
      Number(p.percentage),
    ]),
    [
      ["FT-VIRTUAL-506", "USD", 1, 60],
      ["FT-VIRTUAL-506", "USD", 2, 40],
    ]
  );
  await post(mixedInvoice);
  assert.deepEqual(await stock(), oldStock);
  const warehouse = { id: 4, role: "user", buildreqRole: "jefe_bodega_central" };
  assert.equal((await availability(warehouse, mixedInvoice)).available, false);
  await assert.rejects(listInvoices(warehouse, {}), /permiso/);
  const { getDb } = await import("../server/db");
  const { isForeignPurchasePilot } = await import("../server/erpSync/foreignPilot");
  const db = await getDb();
  assert.ok(db);
  assert.equal(await isForeignPurchasePilot(db, "invoice", mixedInvoice), true);
  assert.equal(await isForeignPurchasePilot(db, "invoice", ordinaryId), false);
}
