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
import { migrateSecondaryFinancialGroups } from "./migrate-secondary-financial-groups";
import { exerciseSecondaryGroupCatalog } from "./test-secondary-group-catalog";
import { createTreasuryPaymentCostLevelResolver } from "../shared/treasury-payment-cost-levels";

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
  // Recreate the pre-upgrade shape, with an issued order and an unchanged catalog FK.
  await db.query(`
    ALTER TABLE "financialGroups" DROP COLUMN "level4Code", DROP COLUMN "secondaryFinancialGroupCode";
    ALTER TABLE projects DROP COLUMN "useSecondaryFinancialGroup";
    ALTER TABLE "purchaseOrderItems" DROP COLUMN "financialClassification";
    ALTER TABLE "receiptItems" DROP COLUMN "financialClassification";
    ALTER TABLE "invoiceItems" DROP COLUMN "financialClassification";
    INSERT INTO projects(id,code,name) VALUES(1,'OBRA','Obra'),(2,'CENTRAL','Central');
    INSERT INTO "financialGroups"("financialGroupCode","codN2","nivel2","financialGroupDescription","sapAccountCode")
      VALUES ('11030101','0103','Servicios','Seguridad','SAP-A'),('03009999','0300','Servicios','Otro grupo','SAP-C');
    INSERT INTO "sapCatalog"("itemCode",description,"financialGroupCode")
      VALUES('DIESEL','Diésel','11030101'),('OTRO','Otro','03009999');
    INSERT INTO "costMatrixEntries"("matrixCode","jobCode","jobName",n1,nivel1,n2,nivel2,n3,nivel3,n4,nivel4,"majorGroup","flowId","flowActivity")
      SELECT '001-01-' || code || '-000000-11030101','001','Central','01','Costos',code,'Nivel dos','000000','Nivel tres','11030101',descr,'Grupo','1','Actividad'
      FROM (VALUES ('0103','Seguridad'),('1103','Combustible')) AS variants(code,descr);
    INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","createdById",status)
      VALUES(1,'OC-PREVIA',2,1,'emitida'),(2,'OC-OBRA',1,1,'borrador'),(3,'OC-CENTRAL',2,1,'borrador'),(4,'OC-SIN-SEC',2,1,'borrador');
    INSERT INTO "purchaseOrderItems"(id,"purchaseOrderId","itemName","currentSapItemCode",quantity)
      VALUES(11,1,'Diésel','DIESEL',1),(21,2,'Diésel','DIESEL',1),(31,3,'Diésel','DIESEL',1),(41,4,'Otro','OTRO',1);
    INSERT INTO receipts(id,"receiptNumber","sourceType","sourceId","projectId","receivedById",status)
      VALUES(90,'REC-PREVIA','purchase_order',1,2,1,'completa');
    INSERT INTO "receiptItems"(id,"receiptId","sourceItemId","sapItemCode","itemName","quantityExpected","quantityReceived")
      VALUES(90,90,11,'OTRO','Sustitución anterior',1,1);
    INSERT INTO invoices(id,"invoiceDocumentNumber","receiptId","purchaseOrderId","projectId","postingDate","receiptDate","emissionDeadline")
      VALUES(90,'FT-PREVIA',90,1,2,now(),now(),now());
    INSERT INTO "invoiceItems"(id,"invoiceId","receiptItemId","purchaseOrderItemId","itemName","currentSapItemCode",quantity)
      VALUES(90,90,90,11,'Sustitución anterior','OTRO',1);
    INSERT INTO "financialGroups"("financialGroupCode","codN2","nivel2","financialGroupDescription")
      VALUES ('11051001','1105','Anterior','Olimpiadas');
    INSERT INTO "sapCatalog"("itemCode",description,"financialGroupCode")
      VALUES ('OLIMPIADAS','Olimpiadas','11051001'),('SIN-GRUPO','Artículo sustituto',NULL);
    INSERT INTO "costMatrixEntries"("matrixCode","jobCode","jobName",n1,nivel1,n2,nivel2,n3,nivel3,n4,nivel4,"majorGroup","flowId","flowActivity")
      VALUES ('001-01-0105-010500-11051001','001','Central','01','Costos','0105','Servicios generales',
        '010500','Actividades','11051001','Olimpiadas','Grupo','1','Actividad');
    INSERT INTO "receiptItems"(id,"receiptId","sapItemCode","itemName","quantityExpected","quantityReceived")
      VALUES (91,90,'OLIMPIADAS','Sólo artículo original',1,1),(92,90,'SIN-GRUPO','Sustituto sin grupo',1,1);
    INSERT INTO "invoiceItems"(id,"invoiceId","receiptItemId","purchaseOrderItemId","itemName","currentSapItemCode","originalSapItemCode",quantity)
      VALUES (91,90,91,NULL,'Sólo artículo original',NULL,'OLIMPIADAS',1),
             (92,90,92,NULL,'Sustituto sin grupo','SIN-GRUPO','OLIMPIADAS',1);
  `);
  await migrateSecondaryFinancialGroups(db);
  const matrix = await db.query(`SELECT n1,nivel1,n2,nivel2,n3,nivel3,n4,nivel4
    FROM "costMatrixEntries" WHERE "isActive" AND n4='11051001'`);
  const resolveLevels = createTreasuryPaymentCostLevelResolver(matrix.rows);
  const beforeCutover = resolveLevels("11051001", "1105");
  assert.equal(beforeCutover.level2, "0105 · Servicios generales");
  const oldLines = await db.query(
    `SELECT "financialClassification" AS f FROM "invoiceItems" WHERE id IN (91,92) ORDER BY id`
  );
  assert.deepEqual(
    oldLines.rows.map(({ f }) => f.articleCode),
    ["OLIMPIADAS", "SIN-GRUPO"]
  );
  for (const { f } of oldLines.rows) {
    assert.equal(f.appliedGroupCode, "11051001");
    assert.equal(f.level2Code, "0105");
    assert.deepEqual(
      resolveLevels(f.level4Code, f.level2Code, true),
      beforeCutover
    );
  }
  assert.equal(
    (
      await db.query(
        'SELECT bool_or("useSecondaryFinancialGroup") AS enabled FROM projects'
      )
    ).rows[0].enabled,
    false
  );
  await db.query(`
    UPDATE projects SET "useSecondaryFinancialGroup"=true WHERE id=2;
    INSERT INTO "financialGroups"("financialGroupCode","level4Code","codN2","nivel2","financialGroupDescription","sapAccountCode")
      VALUES('variant-fixture','11030101','1103','Activos','Inventario de combustibles','SAP-B');
    UPDATE "financialGroups" SET "secondaryFinancialGroupCode"='variant-fixture' WHERE "financialGroupCode"='11030101';
  `);
  await assert.rejects(
    db.query(
      `UPDATE "financialGroups" SET "secondaryFinancialGroupCode"='11030101' WHERE "financialGroupCode"='11030101'`
    ),
    /check|CHECK/
  );
  await db.query(
    `UPDATE "purchaseOrders" SET status='aprobada' WHERE id IN(2,3,4)`
  );
  const snapshot = async (id: number) =>
    (
      await db.query(
        'SELECT "financialClassification" AS snapshot FROM "purchaseOrderItems" WHERE id=$1',
        [id]
      )
    ).rows[0].snapshot;
  const legacy = await snapshot(11);
  const direct = await snapshot(21);
  const central = await snapshot(31);
  assert.equal(legacy.source, "legacy");
  assert.equal(legacy.appliedGroupCode, "11030101");
  assert.equal(direct.source, "principal");
  assert.equal(direct.hasSecondaryMapping, true);
  assert.equal(legacy.hasSecondaryMapping, false);
  assert.equal(direct.level2Code, "0103");
  assert.equal(central.level2Code, "1103");
  assert.equal(central.level4Code, direct.level4Code);
  assert.equal(central.source, "secondary");
  assert.equal(central.sapAccountCode, "SAP-B");
  assert.equal((await snapshot(41)).appliedGroupCode, "03009999");

  await db.query(`
    UPDATE "financialGroups" SET "secondaryFinancialGroupCode"=NULL WHERE "financialGroupCode"='11030101';
    UPDATE "financialGroups" SET "sapAccountCode"='NUEVA' WHERE "financialGroupCode"='variant-fixture';
    INSERT INTO receipts(id,"receiptNumber","sourceType","sourceId","projectId","receivedById")
      VALUES(101,'REC-1','purchase_order',1,2,1),(103,'REC-3','purchase_order',3,2,1);
    INSERT INTO "receiptItems"(id,"receiptId","sourceItemId","sapItemCode","itemName","quantityExpected","quantityReceived")
      VALUES(111,101,11,'DIESEL','Diésel',1,1),(131,103,31,'OTRO','Sustitución autorizada',1,1);
    INSERT INTO invoices(id,"invoiceDocumentNumber","receiptId","purchaseOrderId","projectId","postingDate","receiptDate","emissionDeadline")
      VALUES(201,'FT-1',101,1,2,now(),now(),now()),(203,'FT-3',103,3,2,now(),now(),now());
    INSERT INTO "invoiceItems"(id,"invoiceId","receiptItemId","purchaseOrderItemId","itemName","currentSapItemCode",quantity)
      VALUES(211,201,111,11,'Diésel','DIESEL',1),(231,203,131,31,'Otro','OTRO',1);
  `);
  const { readInvoiceClassificationPreview } = await import(
    "../server/erpSync/loaders"
  );
  const preview = await readInvoiceClassificationPreview(203, invoice =>
    assert.equal(invoice.projectId, 2)
  );
  assert.equal(preview?.pilot, true);
  assert.equal(preview.groups[0].sapAccountCode, "SAP-B");
  assert.equal(preview.groups[0].level2Code, "1103");
  assert.equal(preview.groups[0].level4Code, "11030101");
  const { listSystemReportPurchaseOrderLines, listDmcReportSourceInvoices } =
    await import("../server/db");
  const orderReport = await listSystemReportPurchaseOrderLines({
    search: "OC-CENTRAL",
  });
  assert.equal(orderReport[0].financialLevel2Code, "1103");
  assert.equal(orderReport[0].financialCode, "11030101");
  const [invoiceReport] = await listDmcReportSourceInvoices({
    invoiceIds: [203],
  });
  const [reportedLine] = invoiceReport.items;
  assert.equal(reportedLine.financialGroupLevel2Code, "1103");
  assert.equal(reportedLine.financialGroupCode, "11030101");
  const historicalInvoice = (
    await db.query(
      'SELECT "financialClassification" AS snapshot FROM "invoiceItems" WHERE id=90'
    )
  ).rows[0].snapshot;
  assert.deepEqual(
    [historicalInvoice.source, historicalInvoice.appliedGroupCode],
    ["legacy", "03009999"]
  );
  await db.query(`
    UPDATE "invoiceItems" SET "unitPrice"=100, subtotal=100, total=100 WHERE id=231;
    UPDATE invoices SET subtotal=100, total=100, "netPayable"=100 WHERE id=203;
    INSERT INTO users(id,"openId",name) VALUES(300,'secondary-treasury-test','Tesorería de prueba');
    INSERT INTO "treasuryPaymentBatches"(id,"batchNumber","projectId",currency,"requestedPaymentDate","createdById")
      VALUES(1,'LOTE-1',2,'HNL',current_date,300);
    INSERT INTO "treasuryPaymentItems"("batchId","invoiceId","supplierCode","supplierName","invoiceDocumentNumber",currency,"invoiceNetPayable","requestedAmount","bankPaidAmount")
      VALUES(1,203,'PROV','Proveedor de prueba','FT-3','HNL',100,100,100);
  `);
  const { getTreasuryPaymentsReport } = await import("../server/treasury");
  const paymentsReport = await getTreasuryPaymentsReport([1]);
  const payment = paymentsReport.payments.find(
    row => row.financialCode === "11030101"
  );
  assert.ok(payment, "El pago debe mantener el código N4 aprobado.");
  assert.match(payment.level2, /^1103\b/);
  assert.match(payment.level4, /^11030101\b/);
  const classifiedInvoices = await db.query(
    'SELECT "financialClassification" AS snapshot FROM "invoiceItems" WHERE id IN (211,231) ORDER BY id'
  );
  assert.deepEqual(
    classifiedInvoices.rows.map(row => row.snapshot),
    [legacy, central]
  );
  assert.deepEqual(
    (
      await db.query(
        'SELECT "financialClassification" AS snapshot FROM "receiptItems" WHERE id=131'
      )
    ).rows[0].snapshot,
    central
  );

  await db.query(`
    UPDATE "financialGroups" SET "codN2"='INVALID' WHERE "financialGroupCode"='11030101';
    INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","createdById") VALUES(5,'OC-AMBIGUA',1,1);
    INSERT INTO "purchaseOrderItems"("purchaseOrderId","itemName","currentSapItemCode",quantity) VALUES(5,'Diésel','DIESEL',1);
  `);
  await assert.rejects(
    db.query(`UPDATE "purchaseOrders" SET status='aprobada' WHERE id=5`),
    /Diésel/
  );
  assert.equal(
    (await db.query(`SELECT status FROM "purchaseOrders" WHERE id=5`)).rows[0]
      .status,
    "borrador"
  );
  await migrateSecondaryFinancialGroups(db);
  assert.deepEqual(await snapshot(31), central);
  assert.deepEqual(await snapshot(11), legacy);
  await exerciseOrderSources(db);
  await exerciseSecondaryGroupCatalog(db);
}

async function exerciseOrderSources(db: Client) {
  await db.query(`
    UPDATE "financialGroups" SET "codN2"='0103', "secondaryFinancialGroupCode"='variant-fixture'
      WHERE "financialGroupCode"='11030101';
    INSERT INTO "materialRequests"(id,"requestNumber","projectId","requestedById") VALUES
      (80,'REQ-OBRA',1,1),(81,'REQ-CENTRAL',2,1);
    INSERT INTO "requestItems"(id,"requestId","itemName",quantity) VALUES
      (80,80,'Diésel',1),(81,81,'Diésel',1);
    INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","createdById") VALUES (80,'OC-MIXTA',1,1);
    INSERT INTO "purchaseOrderItems"(id,"purchaseOrderId","materialRequestItemId","itemName","currentSapItemCode",quantity) VALUES
      (80,80,80,'Diésel proyecto','DIESEL',1),(81,80,81,'Diésel central','DIESEL',1);
    UPDATE "purchaseOrders" SET status='emitida' WHERE id=80;
    INSERT INTO "receiptItems"(id,"receiptId","sapItemCode","itemName","quantityExpected","quantityReceived") VALUES
      (181,101,'DIESEL','Extra de OC anterior',1,1),(182,103,'DIESEL','Extra de OC nueva',1,1);
    INSERT INTO receipts(id,"receiptNumber","sourceType","sourceId","projectId","receivedById","correctsReceiptId")
      VALUES (183,'REC-CORREGIDA','purchase_order',1,2,1,90);
    INSERT INTO "receiptItems"(id,"receiptId","sourceItemId","sapItemCode","itemName","quantityExpected","quantityReceived")
      VALUES(183,183,11,'OTRO','Sustitución anterior',1,1);
  `);
  const lineage = await db.query(
    `SELECT "financialClassification" AS f FROM "purchaseOrderItems" WHERE "purchaseOrderId"=80 ORDER BY id`
  );
  assert.deepEqual(
    lineage.rows.map(({ f }) => [f.projectId, f.source]),
    [
      [1, "principal"],
      [2, "secondary"],
    ]
  );
  const extra = await db.query(
    `SELECT "financialClassification" AS f FROM "receiptItems" WHERE id IN (181,182) ORDER BY id`
  );
  assert.deepEqual(
    extra.rows.map(({ f }) => [f.level2Code, f.source]),
    [
      ["0103", "legacy"],
      ["1103", "secondary"],
    ]
  );
  const correction = await db.query(
    `SELECT "financialClassification" AS f FROM "receiptItems" WHERE id IN (90,183) ORDER BY id`
  );
  assert.deepEqual(correction.rows[0].f, correction.rows[1].f);
  await db.query(`
    UPDATE "financialGroups" SET "codN2"='INVALID' WHERE "financialGroupCode"='11030101';
    INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","createdById") VALUES (81,'OC-PRINCIPAL-AMBIGUA',2,1);
    INSERT INTO "purchaseOrderItems"("purchaseOrderId","itemName","currentSapItemCode",quantity)
      VALUES (81,'Diésel central','DIESEL',1),(81,'Otro','OTRO',1);
  `);
  await assert.rejects(
    db.query(`UPDATE "purchaseOrders" SET status='emitida' WHERE id=81`),
    /Diésel central.*grupo principal/
  );
  const blocked =
    await db.query(`SELECT max(o.status::text) AS status, count(i."financialClassification")::integer AS frozen
    FROM "purchaseOrders" o JOIN "purchaseOrderItems" i ON i."purchaseOrderId"=o.id WHERE o.id=81`);
  assert.deepEqual(blocked.rows[0], { status: "borrador", frozen: 0 });
}

async function main() {
  const source = process.env.SECONDARY_GROUPS_TEST_ADMIN_URL;
  if (
    !source ||
    !["localhost", "127.0.0.1", "[::1]"].includes(new URL(source).hostname)
  )
    throw new Error(
      "Defina SECONDARY_GROUPS_TEST_ADMIN_URL para un PostgreSQL local descartable."
    );
  const name = "buildreq_secondary_" + randomBytes(8).toString("hex");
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
    "Verificados corte histórico, activación por proyecto, aprobación, recepción, factura y repetición de la migración."
  );
}
main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
