import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Client, Pool } from "pg";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as closeSchema from "../drizzle/virtual-warehouse-close-schema";
import * as core from "../drizzle/schema";
import * as matrix from "../drizzle/cost-matrix-schema";
import * as notes from "../drizzle/financial-notes-schema";
import * as returns from "../drizzle/supplier-note-returns-schema";
import * as retention from "../drizzle/retention-documents-schema";
import * as billing from "../drizzle/purchase-order-billing-schema";
import * as inventory from "../drizzle/inventory-cutoff-schema";
import { decimalUnits } from "../shared/foreign-purchases";

let passed = 0;
async function test(name: string, run: () => Promise<void>) {
  await run();
  passed++;
  console.log("✓ " + name);
}
async function exercise(client: Client) {
  const { generateMigration, generateDrizzleJson } = createRequire(
    import.meta.url
  )("drizzle-kit/api") as typeof import("drizzle-kit/api");
  for (const sql of await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson({
      ...core,
      ...matrix,
      ...notes,
      ...returns,
      ...retention,
      ...billing,
      ...inventory,
    })
  ))
    await client.query(sql);
  const migrations = [
    "20261210000400_foreign_purchases.sql",
    "20261210000500_foreign_transfer_costs.sql",
    "20261210000600_foreign_return_allocations.sql",
    "20261210000700_foreign_consumption_allocations.sql",
    "20261210000800_virtual_invoice_consumption.sql",
    "20261217000100_foreign_shipment_invoices.sql",
    "20261217000200_virtual_warehouse_close.sql",
    "20261217000300_retire_virtual_invoice_review.sql",
  ];
  await test("Migraciones idempotentes y RLS", async () => {
    for (let pass = 0; pass < 2; pass++)
      for (const name of migrations)
        await client.query(
          await readFile(new URL("../drizzle/" + name, import.meta.url), "utf8")
        );
    const tables = await client.query(
      `SELECT relname,relrowsecurity FROM pg_class WHERE relname IN ('virtualWarehouseCloses','virtualWarehouseCloseLines','virtualWarehouseCloseEvents')`
    );
    assert.equal(tables.rows.length, 3);
    assert.ok(tables.rows.every(r => r.relrowsecurity));
    for (const table of Object.values(closeSchema)) {
      const config = getTableConfig(table);
      const columns = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position",
        [config.name]
      );
      assert.deepEqual(
        columns.rows.map(c => c.column_name),
        config.columns.map(c => c.name)
      );
    }
  });
  await client.query(`
    INSERT INTO users(id,"openId",name) VALUES(1,'close-admin','Costos'),(2,'close-accountant','Contabilidad'),(3,'close-other','Compras');
    INSERT INTO warehouses(id,code,name,"displayName","isSharedWarehouse") VALUES(1,'V','Virtual','Virtual',true),(2,'N','Normal','Normal',false);
    INSERT INTO projects(id,code,name,"warehouseId") VALUES(1,'A','Obra A',1),(2,'B','Obra B',1),(3,'C','Obra C',2);
    UPDATE projects SET status='inactivo' WHERE id=3;
    INSERT INTO "sapCatalog"("itemCode",description,"tipoArticulo") VALUES('W','Llanta',1),('C','Cable',1),('S','Servicio',2),('T','Tipo 3',3),('AFT01','Activo por código',1);
    INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","purchaseType",currency,"exchangeRate","exchangeRateDate",status,"createdById")
      SELECT id,'OC-'||id,1,CASE WHEN id IN (1,3,5) THEN 'extranjera'::purchase_type ELSE 'local'::purchase_type END,
        CASE WHEN id IN (2,3) THEN 'USD' ELSE 'HNL' END,
        CASE WHEN id IN (2,3) THEN 27 END,CASE WHEN id IN (2,3) THEN '2026-12-10'::date END,'emitida',1 FROM generate_series(1,6) id;
    INSERT INTO "purchaseOrderItems"(id,"purchaseOrderId","currentSapItemCode","itemName",quantity,"unitPrice")
      SELECT id,id,CASE WHEN id IN (3,4) THEN 'S' WHEN id=2 THEN 'C' ELSE 'W' END,CASE WHEN id IN (3,4) THEN 'Servicio de inspección' WHEN id=2 THEN 'Cable' ELSE 'Llanta' END,4,10.005 FROM generate_series(1,6) id;
    INSERT INTO "foreignOrderPlans"("orderId","warehouseId","updatedById") VALUES(1,1,1),(3,1,1),(4,NULL,1),(5,1,1);
    INSERT INTO "foreignOrderAllocations"("orderItemId","projectId",value) VALUES(3,1,60),(3,2,40),(4,1,60),(4,2,40);
    INSERT INTO receipts(id,"receiptNumber","sourceType","sourceId","projectId",currency,"exchangeRate","exchangeRateDate","receivedById",status,"receiptDate")
      SELECT id,'REC-'||id,'purchase_order',id,1,currency,"exchangeRate","exchangeRateDate",1,CASE WHEN id=6 THEN 'anulada'::receipt_status ELSE 'completa'::receipt_status END,'2026-12-10T12:00:00' FROM "purchaseOrders";
    INSERT INTO "receiptItems"(id,"receiptId","sourceItemId","sapItemCode","itemName","quantityExpected","quantityReceived","unitPrice",subtotal,"warehouseId")
      SELECT id,id,id,"currentSapItemCode","itemName",4,4,10.005,40.02,CASE WHEN id=4 THEN NULL ELSE 1 END FROM "purchaseOrderItems";
    INSERT INTO invoices(id,"invoiceDocumentNumber","receiptId","purchaseOrderId","projectId",currency,"exchangeRate","exchangeRateDate","postingDate","receiptDate","emissionDeadline",subtotal,total,"netPayable",status)
      SELECT id,'FC-'||id,id,id,1,currency,"exchangeRate","exchangeRateDate",'2026-12-10','2026-12-10','2027-12-31',40.02,40.02,40.02,'registrada' FROM receipts WHERE id IN (3,4);
    INSERT INTO "invoiceItems"(id,"invoiceId","receiptItemId","itemName","currentSapItemCode",quantity,subtotal,total)
      SELECT id,id,id,'Servicio de inspección','S',1,40.02,40.02 FROM invoices;
    INSERT INTO "foreignShipments"(id,reference,status,snapshot,"createdById") VALUES(1,'EMB-012','posted','{}',1),(2,'EMB-011','posted','{}',1);
    INSERT INTO "foreignLandedCosts"("shipmentId","receiptItemId","projectId","warehouseId","sapItemCode",quantity,"totalHnl","unitCostHnl","postedAt")
      VALUES(1,1,1,1,'W',3,975,325,'2026-12-10T12:00:00Z'),(1,1,2,1,'W',1,325,325,'2026-12-10T12:00:00Z'),(2,5,1,1,'W',4,1300,325,'2026-12-01T05:59:59Z');
    INSERT INTO "receiptItems"(id,"receiptId","sapItemCode","itemName","quantityExpected","quantityReceived",subtotal,"warehouseId","isFixedAsset")
      VALUES(7,2,'AFT01','Activo por código',1,1,100,1,false),(8,2,'C','Activo fijo',1,1,100,1,true),(9,2,'S','Servicio sin reparto',1,1,100,1,false),(10,2,'T','Tipo 3',1,1,100,1,false);
    INSERT INTO "inventoryItems"("projectId","warehouseId","sapItemCode",name,"currentStock") VALUES(1,1,'W','Llanta',4);
  `);
  const ops = await import("../server/virtualWarehouseClose");
  const admin = { id: 1, role: "admin" };
  const accounting = { id: 2, role: "user", buildreqRole: "contable" };
  const other = { id: 3, role: "user", buildreqRole: "administracion_central" };
  const key = { period: "2026-12", warehouseId: 1 };
  const edit = {
    sourceType: "shipment_line" as const,
    sourceId: 1,
    mode: "quantity" as const,
    allocations: [
      { projectId: 1, value: "2" },
      { projectId: 2, value: "2" },
    ],
  };
  const input = {
    ...key,
    revision: 0,
    note: "Reporte de consumo de diciembre",
    lines: [edit],
  };
  const stock = async () =>
    (await client.query('SELECT * FROM "inventoryItems" ORDER BY id')).rows;
  const beforeStock = await stock();
  await test("Orígenes, filtros y límites del mes hondureño", async () => {
    assert.deepEqual((await ops.options(accounting)).warehouses, [
      { id: 1, name: "Virtual" },
    ]);
    const d = await ops.detail(accounting, key);
    assert.equal(d.status, "open");
    assert.equal(d.revision, 0);
    assert.equal(d.canEdit, false);
    assert.deepEqual(d.lines.map(l => l.sourceType).sort(), [
      "local_receipt_line",
      "service_invoice_line",
      "shipment_line",
    ]);
    assert.ok(d.lines.every(l => !l.edited));
    for (const l of d.lines) assert.deepEqual(l.consumption, l.planned);
    assert.equal(
      d.lines.find(l => l.sourceType === "shipment_line")?.label,
      "Llanta · EMB-012 · REC-1"
    );
    assert.equal(
      d.lines.find(l => l.sourceType === "local_receipt_line")?.costHnl,
      "1080.54"
    );
    assert.equal(
      d.lines.find(l => l.sourceType === "service_invoice_line")?.costHnl,
      "1080.54"
    );
    assert.deepEqual(
      d.lines
        .find(l => l.sourceType === "service_invoice_line")
        ?.planned.allocations.map(a => a.value),
      ["60.0000", "40.0000"]
    );
    const noWarehouse = await ops.detail(admin, { ...key, warehouseId: null });
    assert.deepEqual(
      noWarehouse.lines.map(l => l.sourceId),
      [4]
    );
    assert.equal(noWarehouse.lines[0].costHnl, "40.02");
    assert.deepEqual(
      (await ops.detail(admin, { ...key, period: "2026-11" })).lines.map(
        l => l.sourceId
      ),
      [5]
    );
  });
  await test("Permisos de lectura y escritura", async () => {
    await assert.rejects(ops.options(other), { code: "FORBIDDEN" });
    await assert.rejects(ops.detail(other, key), { code: "FORBIDDEN" });
    for (const run of [
      () => ops.save(accounting, input),
      () => ops.approve(accounting, { ...key, revision: 0, note: "" }),
      () => ops.reopen(accounting, { ...key, revision: 1, note: "Revisar" }),
    ])
      await assert.rejects(run(), {
        code: "FORBIDDEN",
        message: "Su usuario no tiene permiso para esta operación de Costos.",
      });
  });
  await test("Validación de destinos, modo y sumas; rollback", async () => {
    await assert.rejects(
      ops.save(admin, {
        ...input,
        lines: [
          {
            ...edit,
            allocations: [
              { projectId: 1, value: "2.001" },
              { projectId: 2, value: "1.999" },
            ],
          },
        ],
      }),
      /dos decimales/
    );
    await assert.rejects(
      ops.save(admin, {
        ...input,
        lines: [{ ...edit, allocations: [{ projectId: 1, value: "3" }] }],
      }),
      {
        code: "BAD_REQUEST",
        message:
          "El reparto por consumo debe sumar la cantidad recibida de la línea.",
      }
    );
    await assert.rejects(
      ops.save(admin, { ...input, lines: [{ ...edit, sourceId: 5 }] }),
      /La línea no pertenece/
    );
    await assert.rejects(
      ops.save(admin, {
        ...input,
        lines: [{ ...edit, allocations: [{ projectId: 3, value: "4" }] }],
      }),
      /El reparto incluye un proyecto inactivo/
    );
    await assert.rejects(
      ops.save(admin, {
        ...input,
        lines: [{ ...edit, sourceType: "service_invoice_line", sourceId: 3 }],
      }),
      /Los servicios se reparten por porcentaje/
    );
    await assert.rejects(
      ops.save(admin, {
        ...input,
        lines: [
          {
            ...edit,
            mode: "percentage",
            allocations: [{ projectId: 1, value: "99" }],
          },
        ],
      }),
      { message: "Los porcentajes del consumo deben sumar 100 % por línea." }
    );
    await assert.rejects(
      ops.save(admin, { ...input, lines: [edit, edit] }),
      /Una línea se repite/
    );
    assert.equal((await ops.detail(admin, key)).revision, 0);
  });
  await test("Guardado concurrente inicial, revisión y auditoría", async () => {
    const attempts = await Promise.allSettled([
      ops.save(admin, input),
      ops.save(admin, input),
    ]);
    assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
    const failure = attempts.find(
      r => r.status === "rejected"
    ) as PromiseRejectedResult;
    assert.equal(failure.reason.code, "CONFLICT");
    const d = await ops.detail(admin, key);
    assert.equal(d.status, "draft");
    assert.equal(d.revision, 1);
    assert.equal(d.events[0].action, "redistribute");
    assert.equal(
      d.events[0].changes?.[0].before.allocations[0].totalHnl,
      "975.00"
    );
    assert.equal(
      d.events[0].changes?.[0].after.allocations[0].totalHnl,
      "650.00"
    );
    assert.equal(
      d.lines.find(l => l.sourceType === "shipment_line")?.edited,
      true
    );
    await assert.rejects(ops.save(admin, input), {
      code: "CONFLICT",
      message: "El cierre cambió. Actualice la pantalla antes de continuar.",
    });
  });
  await test("Aprobación y conservación exacta del costo", async () => {
    assert.deepEqual(
      await ops.approve(admin, { ...key, revision: 1, note: "Verificado" }),
      { revision: 2 }
    );
    const d = await ops.detail(admin, key);
    assert.equal(d.status, "approved");
    assert.equal(d.events[0].action, "approve");
    const sum = d.totals.byProject.reduce(
      (s, p) => s + decimalUnits(p.consumptionHnl, 2),
      BigInt(0)
    );
    assert.equal(
      sum,
      d.lines.reduce((s, l) => s + decimalUnits(l.costHnl, 2), BigInt(0))
    );
    const snapshot = (
      await client.query(
        'SELECT "approvedSnapshot" FROM "virtualWarehouseCloses" WHERE period=$1 AND "warehouseId"=1',
        [key.period]
      )
    ).rows[0].approvedSnapshot;
    assert.deepEqual(d, snapshot);
    const readOnly = await ops.detail(accounting, key);
    assert.equal(readOnly.canEdit, false);
    assert.deepEqual(readOnly.lines, d.lines);
    await assert.rejects(ops.save(admin, { ...input, revision: 2 }), {
      code: "CONFLICT",
      message: "El cierre está aprobado. Reábralo para ajustarlo.",
    });
    assert.deepEqual(await stock(), beforeStock);
  });
  await test("Snapshot inmutable y reapertura con motivo", async () => {
    const approved = await ops.detail(admin, key);
    await client.query('UPDATE "receiptItems" SET subtotal=50 WHERE id=2');
    assert.deepEqual(await ops.detail(admin, key), approved);
    await assert.rejects(
      ops.reopen(admin, { ...key, revision: 2, note: " " }),
      /Indique el motivo para reabrir el cierre/
    );
    await assert.rejects(
      ops.reopen(admin, { ...key, revision: 1, note: "Revisar" }),
      { code: "CONFLICT" }
    );
    assert.deepEqual(
      await ops.reopen(admin, {
        ...key,
        revision: 2,
        note: "Reporte corregido",
      }),
      { revision: 3 }
    );
    const d = await ops.detail(admin, key);
    assert.equal(d.status, "draft");
    assert.equal(d.events[0].action, "reopen");
    assert.equal(
      d.lines.find(l => l.sourceType === "local_receipt_line")?.costHnl,
      "1350.00"
    );
    const cleared = (
      await client.query(
        'SELECT "approvedSnapshot","approvedById","approvedAt" FROM "virtualWarehouseCloses" WHERE "warehouseId"=1'
      )
    ).rows[0];
    assert.deepEqual(cleared, {
      approvedSnapshot: null,
      approvedById: null,
      approvedAt: null,
    });
  });
  await test("Líneas nuevas y líneas guardadas fuera del mes", async () => {
    await ops.save(admin, {
      ...key,
      revision: 3,
      note: "Consumo local",
      lines: [
        {
          sourceType: "local_receipt_line",
          sourceId: 2,
          mode: "quantity",
          allocations: [{ projectId: 2, value: "4" }],
        },
      ],
    });
    await client.query(`UPDATE receipts SET "receiptDate"='2026-11-15' WHERE id=2;
      INSERT INTO "receiptItems"(id,"receiptId","sapItemCode","itemName","quantityExpected","quantityReceived",subtotal,"warehouseId") VALUES(11,4,'C','Nuevo material local',1,1,10,1)`);
    const d = await ops.detail(admin, key);
    assert.ok(
      !d.lines.some(
        l => l.sourceType === "local_receipt_line" && l.sourceId === 2
      )
    );
    const added = d.lines.find(
      l => l.sourceType === "local_receipt_line" && l.sourceId === 11
    )!;
    assert.ok(added);
    assert.equal(added.edited, false);
    assert.deepEqual(added.planned, added.consumption);
    assert.equal(
      d.lines.find(l => l.sourceType === "shipment_line")?.consumption
        .allocations[0].totalHnl,
      "650.00"
    );
    assert.deepEqual(await stock(), beforeStock);
  });
  await test("Aprobar desde abierto y clave sin bodega", async () => {
    const noWarehouse = { ...key, warehouseId: null };
    await ops.approve(admin, { ...noWarehouse, revision: 0, note: "" });
    assert.equal((await ops.detail(admin, noWarehouse)).status, "approved");
    await ops.reopen(admin, {
      ...noWarehouse,
      revision: 1,
      note: "Revisar servicio",
    });
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        ops.approve(admin, { ...noWarehouse, revision: 2, note: "" })
      )
    );
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(results.filter(r => r.status === "rejected").length, 1);
  });
  await test("Mes futuro y cierre vacío", async () => {
    await assert.rejects(
      ops.save(admin, { ...input, period: "9999-12" }),
      /No se puede cerrar un mes que no ha comenzado/
    );
    await assert.rejects(
      ops.approve(admin, { ...key, period: "9999-12", revision: 0, note: "" }),
      /No se puede cerrar un mes que no ha comenzado/
    );
    await assert.rejects(
      ops.approve(admin, { ...key, period: "2026-01", revision: 0, note: "" }),
      /No hay movimientos de bodega virtual en este mes/
    );
    assert.deepEqual(await stock(), beforeStock);
  });
  await test("Script registrado en package.json", async () => {
    const pkg = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8")
    );
    assert.equal(
      pkg.scripts["test:virtual-warehouse-close:db"],
      "tsx scripts/test-virtual-warehouse-close-db.ts"
    );
  });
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
  const name = "br_virtual_close_" + randomBytes(8).toString("hex");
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
  console.log(`${passed} pruebas de integración pasan; 0 fallan.`);
}
main().catch(error => {
  console.error(error);
  console.error(`${passed} pruebas pasan; 1 falla.`);
  process.exitCode = 1;
});
