import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Client } from "pg";

async function makeInvoice(
  client: Client,
  id: number,
  options: {
    service?: boolean;
    shared?: boolean;
    divided?: boolean;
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
    [id, currency, "borrador", rate, rateDate]
  );
  await client.query(
    `INSERT INTO "invoiceItems"(id,"invoiceId","purchaseOrderItemId","receiptItemId","currentSapItemCode","itemName",quantity,"unitPrice",subtotal,total)
    VALUES($1,$1,$1,$1,$2,'Renglón de prueba',2,5.005,10.01,10.01)`,
    [id, code]
  );
}

/** Uses the disposable PostgreSQL database and base catalog from test-foreign-purchases-db. */
export async function exerciseServiceInvoicesWithoutReview(client: Client) {
  const migrate = async (name: string) =>
    client.query(
      await readFile(new URL("../drizzle/" + name, import.meta.url), "utf8")
    );
  // Recreate the previous installation to verify retirement and preservation of history.
  await migrate("20261210000800_virtual_invoice_consumption.sql");
  const historyId = 504;
  await makeInvoice(client, historyId, { shared: true });
  await client.query(
    `INSERT INTO "virtualCostReviews" ("invoiceId",status,revision,"includeLocalMaterials") VALUES ($1,'review',1,true)`,
    [historyId]
  );
  const history = (await client.query('SELECT * FROM "virtualCostReviews"'))
    .rows;
  await migrate("20261217000300_retire_virtual_invoice_review.sql");
  await migrate("20261217000300_retire_virtual_invoice_review.sql");
  assert.deepEqual(
    (await client.query('SELECT * FROM "virtualCostReviews"')).rows,
    history
  );

  const retiredTriggers = await client.query(
    `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal
     AND tgrelid IN ('public.invoices'::regclass, 'public."invoiceItems"'::regclass)
     AND tgname IN ('buildreq_virtual_cost_invoice_gate', 'buildreq_virtual_cost_header_changed', 'buildreq_virtual_cost_line_changed')`
  );
  assert.deepEqual(retiredTriggers.rows, []);
  const retiredFunctions = await client.query(
    `SELECT proname FROM pg_proc WHERE pronamespace='public'::regnamespace
     AND proname IN ('buildreq_virtual_cost_invoice_gate', 'buildreq_virtual_cost_header_changed', 'buildreq_virtual_cost_line_changed', 'buildreq_virtual_cost_basis_changed')`
  );
  assert.deepEqual(retiredFunctions.rows, []);

  const serviceId = 501,
    localId = 502,
    ordinaryId = 503;
  await makeInvoice(client, serviceId, { service: true, divided: true });
  await makeInvoice(client, localId, { shared: true });
  await makeInvoice(client, ordinaryId);
  const distribution = async () =>
    (
      await client.query(
        'SELECT "projectId",percentage,subtotal FROM "foreignServiceAllocations" WHERE "invoiceItemId"=$1 ORDER BY "projectId"',
        [serviceId]
      )
    ).rows;
  const expected = [
    { projectId: 1, percentage: "60.0000", subtotal: "6.01" },
    { projectId: 2, percentage: "40.0000", subtotal: "4.00" },
  ];
  assert.deepEqual(await distribution(), expected);
  const noReviews = async () => {
    assert.equal(
      (
        await client.query(
          'SELECT count(*)::int AS n FROM "virtualCostReviews" WHERE "invoiceId"=ANY($1::int[])',
          [[serviceId, localId, ordinaryId]]
        )
      ).rows[0].n,
      0
    );
  };
  await noReviews();
  for (const status of ["pendiente_contabilizar", "registrada"]) {
    for (const id of [serviceId, localId, ordinaryId, historyId]) {
      const result = await client.query(
        "UPDATE invoices SET status=$1 WHERE id=$2 RETURNING status",
        [status, id]
      );
      assert.equal(result.rows[0].status, status);
    }
    await noReviews();
    assert.deepEqual(await distribution(), expected);
  }
  assert.deepEqual(
    (await client.query('SELECT * FROM "virtualCostReviews"')).rows,
    history
  );

  const { getDb } = await import("../server/db");
  const { isForeignPurchasePilot } = await import(
    "../server/erpSync/foreignPilot"
  );
  const db = await getDb();
  assert.ok(db);
  assert.equal(await isForeignPurchasePilot(db, "invoice", serviceId), true);
  assert.equal(await isForeignPurchasePilot(db, "invoice", historyId), true);
  assert.equal(await isForeignPurchasePilot(db, "invoice", localId), false);
  assert.equal(await isForeignPurchasePilot(db, "invoice", ordinaryId), false);
  console.log(
    "✓ Servicios 60/40 y material local contabilizados sin revisión; historial y piloto conservados; triggers retirados."
  );
}
