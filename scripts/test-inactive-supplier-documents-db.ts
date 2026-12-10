import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import * as core from "../drizzle/schema";

const { generateDrizzleJson, generateMigration } = createRequire(
  import.meta.url
)("drizzle-kit/api") as typeof import("drizzle-kit/api");

const migration = new URL(
  "../drizzle/20261210000900_inactive_supplier_documents.sql",
  import.meta.url
);

const blocked = {
  code: "23514",
  constraint: "buildreq_document_supplier_active",
  message: "El proveedor está deshabilitado. Seleccione un proveedor activo.",
};

async function exercise(db: Client, second: Client) {
  for (const statement of await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson(core)
  )) {
    await db.query(statement);
  }
  await db.query(`
    INSERT INTO users(id,"openId") VALUES (1,'fixture');
    INSERT INTO projects(id,code,name) VALUES (1,'OBRA','Obra de prueba');
    INSERT INTO suppliers(id,"supplierCode",name,"isActive") VALUES
      (1,'P1','Proveedor de la orden original',false),(2,'P2','Proveedor activo',true);
    INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","supplierId","createdById",status)
      VALUES (1,'OC-HISTORICA',1,1,1,'emitida'), (14,'OC-BORRADOR',1,1,1,'borrador'),
        (15,'OC-PENDIENTE',1,1,1,'pendiente_aprobacion'), (16,'OC-APROBADA',1,1,1,'aprobada'),
        (17,'OC-RECHAZADA',1,1,1,'rechazada'), (18,'OC-ENVIADA',1,1,1,'enviada');
    INSERT INTO "supplyFlowRecords"(id,"requestId","flowType","supplierId")
      VALUES (10,1,'compra_directa',1);
  `);

  const sql = await readFile(migration, "utf8");
  for (let attempt = 0; attempt < 2; attempt++) {
    await db.query("BEGIN");
    await db.query(sql);
    await db.query("COMMIT");
  }
  const orderSql = `INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","supplierId","createdById")
    VALUES ($1,'OC-'||$1::int,1,$2,1)`;
  const flowSql = `INSERT INTO "supplyFlowRecords"("requestId","flowType","supplierId")
    VALUES (1,'compra_directa',$1)`;
  const advanceSql = `INSERT INTO "purchaseOrderAdvances"("advanceNumber","purchaseOrderId","projectId",
    "supplierId",currency,"requestedAmount","requestedPaymentDate","createdById")
    SELECT 'ANT-'||id,id,"projectId","supplierId",currency,100,current_date,1
    FROM "purchaseOrders" WHERE id=$1`;

  await assert.rejects(db.query(orderSql, [11, 1]), blocked);
  await assert.rejects(db.query(flowSql, [1]), blocked);
  // A payment against an issued order retains that order's supplier.
  await db.query(advanceSql, [1]);
  await db.query(advanceSql, [18]);
  await assert.rejects(db.query(advanceSql, [14]), blocked);
  await assert.rejects(db.query(orderSql, [11, 999]), {
    ...blocked,
    message: "El proveedor seleccionado no existe.",
  });
  await db.query(orderSql, [12, 2]);
  await db.query(flowSql, [2]);
  await db.query(advanceSql, [12]);
  await db.query(orderSql, [13, null]);
  await assert.rejects(
    db.query(
      'UPDATE "purchaseOrderAdvances" SET "purchaseOrderId"=12 WHERE "purchaseOrderId"=1'
    ),
    blocked
  );
  const transition = (id: number, status: string) =>
    db.query('UPDATE "purchaseOrders" SET status=$2 WHERE id=$1', [id, status]);
  await assert.rejects(transition(14, "pendiente_aprobacion"), blocked);
  await assert.rejects(transition(14, "emitida"), blocked);
  await assert.rejects(transition(15, "aprobada"), blocked);
  await assert.rejects(transition(16, "emitida"), blocked);
  await transition(15, "anulada");
  await transition(17, "borrador");
  await transition(1, "enviada");
  await assert.rejects(
    db.query('UPDATE "purchaseOrders" SET "supplierId"=1 WHERE id=13'),
    blocked
  );
  await db.query(`
    UPDATE "supplyFlowRecords" SET "supplierId"=1,notes='Observación' WHERE id=10;
    UPDATE "purchaseOrders" SET status='parcialmente_recibida',"supplierId"=1 WHERE id=1;
    INSERT INTO invoices("invoiceDocumentNumber","receiptId","purchaseOrderId","projectId",
      "supplierId","postingDate","receiptDate","emissionDeadline")
      VALUES ('FACT-HISTORICA',101,1,1,1,now(),now(),now());
  `);
  assert.equal(
    (
      await db.query(
        'SELECT count(*)::int AS n FROM invoices WHERE "supplierId"=1'
      )
    ).rows[0].n,
    1
  );

  // Deactivation is already in progress when another client tries to use an open form.
  const pid = (await second.query("SELECT pg_backend_pid() AS id")).rows[0].id;
  await db.query("BEGIN");
  let selection: Promise<unknown>;
  try {
    await db.query('UPDATE suppliers SET "isActive"=false WHERE id=2');
    selection = second.query(orderSql, [20, 2]).then(
      () => null,
      error => error
    );
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      waiting = (
        await db.query(
          "SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS waiting",
          [pid]
        )
      ).rows[0].waiting;
      if (!waiting) await delay(20);
    }
    assert.ok(
      waiting,
      "La selección debe esperar hasta que termine la deshabilitación"
    );
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
  assert.match(String(await selection), /proveedor está deshabilitado/);
  await db.query('UPDATE suppliers SET "isActive"=true WHERE id=1');
  await db.query(orderSql, [21, 1]);
  await db.query(flowSql, [1]);
  await transition(14, "pendiente_aprobacion");
}

async function main() {
  const source = process.env.SUPPLIER_TEST_ADMIN_URL;
  if (
    !source ||
    !["localhost", "127.0.0.1", "[::1]"].includes(new URL(source).hostname)
  ) {
    throw new Error(
      "Defina SUPPLIER_TEST_ADMIN_URL para un PostgreSQL local desechable."
    );
  }
  const name = "buildreq_supplier_" + randomBytes(8).toString("hex");
  const admin = new Client({ connectionString: source });
  await admin.connect();
  try {
    await admin.query('CREATE DATABASE "' + name + '"');
    try {
      const url = new URL(source);
      url.pathname = "/" + name;
      process.env.DATABASE_URL = url.toString();
      const db = new Client({ connectionString: url.toString() });
      const second = new Client({ connectionString: url.toString() });
      try {
        await Promise.all([db.connect(), second.connect()]);
        await exercise(db, second);
        const { exerciseSupplierStatusWorkflow } = await import(
          "./test-supplier-status-workflow"
        );
        await exerciseSupplierStatusWorkflow();
      } finally {
        await Promise.all([db.end(), second.end()]);
      }
    } finally {
      await admin.query('DROP DATABASE "' + name + '" WITH (FORCE)');
    }
  } finally {
    await admin.end();
  }
  console.log(
    "Verificados bloqueo, reasignación, reactivación, historial y selección concurrente."
  );
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
