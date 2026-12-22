import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { Client, Pool } from "pg";
import * as core from "../drizzle/schema";
import * as matrixSchema from "../drizzle/cost-matrix-schema";
import * as notes from "../drizzle/financial-notes-schema";
import * as supplierReturns from "../drizzle/supplier-note-returns-schema";
import * as retention from "../drizzle/retention-documents-schema";
import * as billing from "../drizzle/purchase-order-billing-schema";
import * as inventory from "../drizzle/inventory-cutoff-schema";
import { readFile } from "node:fs/promises";

const { generateDrizzleJson, generateMigration } = createRequire(
  import.meta.url
)("drizzle-kit/api") as typeof import("drizzle-kit/api");

async function exercise(db: Client) {
  const schema = {
    ...core,
    ...matrixSchema,
    ...notes,
    ...supplierReturns,
    ...retention,
    ...billing,
    ...inventory,
  };
  for (const statement of await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson(schema)
  )) {
    await db.query(statement);
  }

  // Existing reviewed records have no article rule, even after applying the migration twice.

  for (const filename of [
    "20261210000400_foreign_purchases.sql",
    "20261210000500_foreign_transfer_costs.sql",
    "20261210000600_foreign_return_allocations.sql",
    "20261210000700_foreign_consumption_allocations.sql",
    "20261217000100_foreign_shipment_invoices.sql",
    "20261217000300_retire_virtual_invoice_review.sql",
  ]) {
    const migration = await readFile(
      new URL("../drizzle/" + filename, import.meta.url),
      "utf8"
    );
    await db.query(migration);
    await db.query(migration);
  }
  await db.query(`
    INSERT INTO users(id,"openId",name) VALUES (1,'test','Bodega');
    INSERT INTO warehouses(id,code,name,"displayName","isSharedWarehouse")
      VALUES(1,'VIR','Virtual','Virtual',true),(2,'FIS','Física','Física',false);
    INSERT INTO projects(id,code,name,"warehouseId") VALUES(1,'P1','Obra A',1),(2,'P2','Obra B',NULL);
    INSERT INTO "projectWarehouseAssignments"("projectId","warehouseId") VALUES(1,1),(1,2);
    INSERT INTO suppliers(id,"supplierCode",name,rtn) VALUES(1,'P','Exterior','08010000000001');
    INSERT INTO "sapCatalog"("itemCode",description,"tipoArticulo") VALUES('LLANTA','Llanta',1);
    INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","createdById","supplierId","purchaseType",status)
      VALUES(1,'OC-DEMO',1,1,1,'extranjera','emitida');
    INSERT INTO "purchaseOrderItems"(id,"purchaseOrderId","itemName","currentSapItemCode",quantity,"unitPrice",subtotal)
      VALUES(11,1,'Llanta','LLANTA',10,100,1000);
    INSERT INTO "foreignOrderPlans" ("orderId","warehouseId","updatedById") VALUES(1,1,1);
    INSERT INTO "foreignOrderAllocations" ("orderItemId","projectId",value) VALUES(11,1,6),(11,2,4);
  `);
  const app = await import("../server/db");
  const header = {
    sourceType: "purchase_order" as const,
    sourceId: 1,
    projectId: 1,
    receivedById: 1,
    invoiceNumber: "EXT-A1",
    isFiscalDocument: false,
    receiptDate: new Date(),
    postingDate: new Date(),
  };
  const line = {
    sourceItemId: 11,
    sapItemCode: "LLANTA",
    itemName: "Llanta",
    warehouseId: 1,
    quantityExpected: "10",
    quantityReceived: "5",
    unitPrice: "100",
    subtotal: "500",
    foreignAllocations: [
      { projectId: 1, quantity: "2" },
      { projectId: 2, quantity: "3" },
    ],
  };
  const draft = await app.saveReceiptDraft(header, [line]);
  const detail = await app.getReceiptById(draft.id);
  assert.deepEqual(
    detail?.items[0].foreignAllocations.map(p => [
      p.projectName,
      Number(p.quantity),
    ]),
    [
      ["Obra A", 2],
      ["Obra B", 3],
    ]
  );
  const saved = await app.registerReceipt(header, [line]);
  assert.equal(saved.id, draft.id);
  assert.ok(saved.invoiceId);
  const stock = async () =>
    (
      await db.query(
        'SELECT "projectId","warehouseId","currentStock"::text AS stock FROM "inventoryItems" ORDER BY "projectId","warehouseId"'
      )
    ).rows;
  assert.deepEqual(await stock(), [
    { projectId: 1, warehouseId: 1, stock: "2.00" },
    { projectId: 2, warehouseId: 1, stock: "3.00" },
  ]);
  await assert.rejects(
    app.registerReceipt(header, [
      {
        ...line,
        quantityReceived: "2",
        foreignAllocations: [{ projectId: 2, quantity: "2" }],
      },
    ]),
    /pendientes/
  );
  assert.equal(
    (await db.query("SELECT count(*) FROM receipts")).rows[0].count,
    "1"
  );
  await assert.rejects(
    app.registerReceipt(header, [
      { ...line, quantityReceived: "1", foreignAllocations: [] },
    ]),
    /sumar/
  );
  const corrected = await app.correctInvoiceReceiptFromInvoice({
    invoiceId: saved.invoiceId!,
    correctedById: 1,
    reason: "Verificar cantidades por proyecto",
  });
  const checked = await app.getReceiptById(corrected.replacementReceipt.id);
  assert.deepEqual(
    checked?.items[0].foreignAllocations.map(p => Number(p.quantity)),
    [2, 3]
  );
  assert.ok((await stock()).every(row => Number(row.stock) === 0));
  const replacement = await app.registerReceipt(header, [line]);
  assert.equal(replacement.id, corrected.replacementReceipt.id);
  assert.deepEqual(await stock(), [
    { projectId: 1, warehouseId: 1, stock: "2.00" },
    { projectId: 2, warehouseId: 1, stock: "3.00" },
  ]);
  await db.query(`
    INSERT INTO "transferRequests"(id,"requestNumber","projectId","destinationType","destinationProjectId","destinationWarehouseId","createdById")
      VALUES(1,'TR-1',2,'proyecto',1,2,1);
    INSERT INTO "transferRequestItems"(id,"transferRequestId","sourceProjectId","sourceWarehouseId","itemName","sapItemCode",quantity)
      VALUES(1,1,2,1,'Llanta','LLANTA',2);
  `);
  await assert.rejects(
    app.createTransferFromRequest(1, 1),
    (error: unknown) =>
      error instanceof Error &&
      /pendiente de contabilizar/.test(String(error.cause))
  );
  const ids = (
    await db.query('SELECT id FROM "receiptItems" WHERE "receiptId"=$1', [
      replacement.id,
    ])
  ).rows;
  await db.query(`
    INSERT INTO "foreignShipments"(id,reference,status,snapshot,"createdById")
      VALUES(1,'EMB','posted','{}',1);
  `);
  await db.query(
    'INSERT INTO "foreignLandedCosts"("shipmentId","receiptItemId","projectId","warehouseId","sapItemCode",quantity,"totalHnl","unitCostHnl") VALUES(1,$1,2,1,\'LLANTA\',3,8762.15,2920.7167)',
    [ids[0].id]
  );
  const confirmedTransfer = await app.createTransferFromRequest(1, 1);
  const transfer = (
    await db.query(
      'SELECT "unitCostHnl","totalHnl" FROM "foreignTransferCosts"'
    )
  ).rows;
  assert.deepEqual(transfer, [
    { unitCostHnl: "2920.71670000", totalHnl: "5841.43" },
  ]);
  const transferReceipt = await app.registerReceipt(
    { ...header, sourceType: "transfer", sourceId: confirmedTransfer.id },
    [
      {
        ...line,
        sourceItemId: 1,
        warehouseId: 2,
        quantityExpected: "2",
        quantityReceived: "2",
        subtotal: "200",
        foreignAllocations: undefined,
      },
    ]
  );
  assert.equal(transferReceipt.status, "completa");
  assert.deepEqual(await stock(), [
    { projectId: 1, warehouseId: 1, stock: "2.00" },
    { projectId: 1, warehouseId: 2, stock: "2.00" },
    { projectId: 2, warehouseId: 1, stock: "1.00" },
  ]);
}
async function main() {
  const source = process.env.FOREIGN_STOCK_TEST_ADMIN_URL;
  if (
    !source ||
    !["localhost", "127.0.0.1", "[::1]"].includes(new URL(source).hostname)
  )
    throw new Error(
      "Defina FOREIGN_STOCK_TEST_ADMIN_URL para un PostgreSQL local descartable."
    );
  const name = "buildreq_foreign_stock_" + randomBytes(8).toString("hex");
  const admin = new Client({ connectionString: source });
  await admin.connect();
  try {
    await admin.query('CREATE DATABASE "' + name + '"');
    try {
      const url = new URL(source);
      url.pathname = "/" + name;
      process.env.DATABASE_URL = url.toString();
      const db = new Client({ connectionString: url.toString() });
      await db.connect();
      try {
        await exercise(db);
      } finally {
        const { getDb } = await import("../server/db");
        const pool = (await getDb())?.$client;
        if (pool instanceof Pool) await pool.end();
        await db.end();
      }
    } finally {
      await admin.query('DROP DATABASE "' + name + '" WITH (FORCE)');
    }
  } finally {
    await admin.end();
  }
  console.log(
    "Verificados borrador, recepción parcial, existencias por proyecto y costo del traslado con PostgreSQL."
  );
}
main().catch((error: Error) => {
  console.error(error);
  process.exitCode = 1;
});
