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
  await db.query(`
    ALTER TABLE "sapCatalog" DROP COLUMN "appliesIsvRetention15";
    ALTER TABLE "invoiceItems" DROP COLUMN "appliesIsvRetention15";
    INSERT INTO users(id,"openId",name) VALUES(1,'test','QA');
    INSERT INTO projects(id,code,name) VALUES(1,'DEMO','Demo');
    INSERT INTO suppliers(id,"supplierCode",name,rtn,"allowsTaxWithholding")
      VALUES(1,'PR','Proveedor','08010000000001',false);
    INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","createdById") VALUES(1,'OC-1',1,1);
    INSERT INTO "sapCatalog"("itemCode",description,"allowsTaxWithholding")
      VALUES('ALQ','Alquiler',false),('CEM','Cemento',true);
    INSERT INTO invoices(id,"invoiceDocumentNumber","receiptId","purchaseOrderId","projectId","supplierId",
        "postingDate","receiptDate","emissionDeadline","documentDate",subtotal,"taxAmount",total,"netPayable")
      SELECT id,'FT-'||id,id,1,1,1,'2026-12-10','2026-12-10','2027-12-31','2026-12-10',1050,157.5,1207.5,1207.5
      FROM generate_series(1,3) id;
    UPDATE invoices SET status='revisada' WHERE id=2;
    INSERT INTO "invoiceItems"(id,"invoiceId","receiptItemId","itemName","currentSapItemCode",quantity,"taxCode",subtotal,"taxAmount",total)
      VALUES(1,1,1,'Alquiler','ALQ',1,'isv_15',1000,150,1150),
            (2,1,2,'Cemento','CEM',1,'isv_15',50,7.5,57.5),
            (3,2,3,'Alquiler','ALQ',1,'isv_15',1000,150,1150),
            (4,3,4,'Alquiler','ALQ',1,'exe',1000,0,1000);
    INSERT INTO "taxRetentions"(id,"taxCode",description,"ratePercent") VALUES(1,'RT15','Retención 15%',15),(2,'RT01','Renta 1%',1);
  `);
  const migration = await readFile(
    new URL(
      "../drizzle/20261210000300_article_isv_retention.sql",
      import.meta.url
    ),
    "utf8"
  );
  await db.query(migration);
  await db.query(migration);
  assert.deepEqual(
    (
      await db.query(
        'SELECT DISTINCT "appliesIsvRetention15" AS mark FROM "sapCatalog"'
      )
    ).rows,
    [{ mark: false }]
  );
  await db.query(
    `UPDATE "sapCatalog" SET "appliesIsvRetention15"=true WHERE "itemCode"='ALQ'`
  );
  const api = await import("../server/db");
  const fiscal = {
    retentionCai: "338827-15203E-A419E0-63BE03-0909A6-53",
    retentionDocumentRangeStart: "001-001-01-00000001",
    retentionDocumentRangeEnd: "001-001-01-99999999",
    retentionDocumentDate: new Date("2026-12-10"),
    retentionEmissionDeadline: new Date("2027-12-31"),
  };
  const rent = { invoiceItemId: 1, retentionCatalogId: 1, baseAmount: 1000 };
  const cement = { invoiceItemId: 2, retentionCatalogId: 2, baseAmount: 50 };
  const save = (lines: Parameters<typeof api.replaceInvoiceRetentions>[1]) =>
    api.replaceInvoiceRetentions(1, lines, "001-001-01-00000001", fiscal, 1);

  await assert.rejects(api.reviewInvoice(1, 1), /ALQ/);
  await assert.rejects(save([]), /ALQ/);
  await assert.rejects(save([{ ...rent, baseAmount: 150 }]), /base de RT15/);
  await assert.rejects(save([{ ...rent, invoiceItemId: 2 }]), /CEM/);
  await assert.rejects(save([{ ...rent, invoiceItemId: null }]), /línea/);
  await assert.rejects(save([rent, rent]), /repetir/);
  await assert.rejects(
    api.replaceInvoiceRetentions(
      3,
      [{ ...rent, invoiceItemId: 4 }],
      "001-001-01-00000002",
      fiscal,
      1
    ),
    /no admite RT15/
  );
  const saved = await save([rent]); // Also works while the supplier disallows income withholding.
  assert.equal(saved.retentionTotal, "150.0000");
  assert.equal(saved.netPayable, "1057.5000");
  await assert.rejects(save([rent, cement]), /retenciones de renta/);
  await db.query(`UPDATE suppliers SET "allowsTaxWithholding"=true WHERE id=1`);
  const combined = await save([rent, cement]);
  assert.equal(combined.retentionTotal, "150.5000");
  await db.query(`
    INSERT INTO attachments(id,"entityType","entityId","fileName","fileKey","fileUrl","uploadedById") VALUES(1,'supplier',1,'CPC','cpc','cpc',1);
    INSERT INTO "supplierDocumentTypes"(id,code,name) VALUES(1,'constancia_pagos_a_cuenta','CPC');
    INSERT INTO "supplierDocuments"("supplierId","documentTypeId","attachmentId","documentDate","expirationDate","createdById")
      VALUES(1,1,1,'2026-01-01','2026-12-31',1);
  `);
  await assert.rejects(save([rent, cement]), /constancia/);
  await save([rent]);

  // A change between saving and reviewing must abort the transition atomically.
  await db.query(
    `UPDATE "sapCatalog" SET "appliesIsvRetention15"=true WHERE "itemCode"='CEM'`
  );
  await assert.rejects(api.reviewInvoice(1, 1), /CEM/);
  assert.equal(
    (await db.query("SELECT status FROM invoices WHERE id=1")).rows[0].status,
    "borrador"
  );
  await db.query(
    `UPDATE "sapCatalog" SET "appliesIsvRetention15"=false WHERE "itemCode"='CEM'`
  );
  await api.reviewInvoice(1, 1);
  await db.query(
    `UPDATE "sapCatalog" SET "appliesIsvRetention15"=false WHERE "itemCode"='ALQ'`
  );
  assert.deepEqual(
    (
      await db.query(
        'SELECT "appliesIsvRetention15" AS mark FROM "invoiceItems" WHERE "invoiceId"=1 ORDER BY id'
      )
    ).rows,
    [{ mark: true }, { mark: false }]
  );
  await assert.rejects(save([]), /borrador o rechazadas/);
  await db.query(
    'UPDATE "invoiceRetentions" SET amount=22.5 WHERE "invoiceId"=1'
  );
  await assert.rejects(
    api.submitInvoiceForAccounting({ id: 1, submittedById: 1 }),
    /monto de RT15/
  );
  await db.query(
    'UPDATE "invoiceRetentions" SET amount=150 WHERE "invoiceId"=1'
  );
  await api.submitInvoiceForAccounting({ id: 1, submittedById: 1 });
  await api.accountInvoice({ id: 1, accountedById: 1 });
  const voucher = (
    await db.query(
      'SELECT total,snapshot FROM "retentionDocuments" WHERE "invoiceId"=1'
    )
  ).rows[0];
  assert.equal(Number(voucher.total), 150);
  assert.deepEqual(
    voucher.snapshot.lines.map(
      (line: { invoiceItemId: number; amount: string }) => [
        line.invoiceItemId,
        Number(line.amount),
      ]
    ),
    [[1, 150]]
  );
  await api.submitInvoiceForAccounting({ id: 2, submittedById: 1 });
  assert.equal(
    (
      await db.query(
        'SELECT "appliesIsvRetention15" AS mark FROM "invoiceItems" WHERE id=3'
      )
    ).rows[0].mark,
    null
  );
}

async function main() {
  const source = process.env.RT15_TEST_ADMIN_URL;
  if (
    !source ||
    !["localhost", "127.0.0.1", "[::1]"].includes(new URL(source).hostname)
  )
    throw new Error(
      "Defina RT15_TEST_ADMIN_URL para un PostgreSQL local descartable."
    );
  const name = "buildreq_rt15_" + randomBytes(8).toString("hex");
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
    "Verificados RT15 por artículo, base completa, CPC, revisión, contabilidad, comprobante e histórico."
  );
}
main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
