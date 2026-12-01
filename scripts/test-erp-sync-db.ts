/**
 * Prueba de la integración ERP Sync contra un PostgreSQL LOCAL desechable y un ERP Sync SIMULADO.
 * Nunca usa la base de BuildReq ni el ERP Sync reales.
 *
 * Uso: ERP_SYNC_TEST_ADMIN_URL=postgres://postgres:clave@127.0.0.1:54329/postgres npx tsx scripts/test-erp-sync-db.ts
 */
import { Client } from "pg";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import * as mainSchema from "../drizzle/schema";
import * as financialNotesSchema from "../drizzle/financial-notes-schema";
import * as retentionDocumentsSchema from "../drizzle/retention-documents-schema";
import * as costMatrixSchema from "../drizzle/cost-matrix-schema";
import * as purchaseOrderBillingSchema from "../drizzle/purchase-order-billing-schema";
import * as inventoryCutoffSchema from "../drizzle/inventory-cutoff-schema";

const { generateDrizzleJson, generateMigration } = createRequire(import.meta.url)(
  "drizzle-kit/api"
) as typeof import("drizzle-kit/api");

// ---------------------------------------------------------------- utilidades de verificación
const results: Array<{ ok: boolean; name: string; detail?: string }> = [];
function check(name: string, ok: boolean, detail?: unknown) {
  results.push({ ok, name, detail: ok ? undefined : JSON.stringify(detail) });
  console.log(`${ok ? "OK  " : "FALLA"} ${name}${ok ? "" : ` -> ${JSON.stringify(detail)}`}`);
}

// ---------------------------------------------------------------- ERP Sync simulado
type Stored = { id: string; body: Record<string, unknown> };
function startFakeErpSync(apiKey: string) {
  const store: Record<string, Map<string, Stored>> = {
    suppliers: new Map(), items: new Map(), invoices: new Map(), retentions: new Map(), payments: new Map(),
  };
  const creates: Record<string, number> = { suppliers: 0, items: 0, invoices: 0, retentions: 0, payments: 0 };
  const control = { requests: 0, dropNextInvoiceResponse: false };
  const byId = (resource: string, id: string) =>
    Array.from(store[resource].values()).find(entry => entry.id === id);

  const server = http.createServer((req, res) => {
    control.requests++;
    const url = new URL(req.url ?? "/", "http://fake");
    const send = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "Content-Type": typeof body === "string" ? "text/plain" : "application/json", ...headers });
      res.end(body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body));
    };
    if (req.headers["x-auth-key"] !== apiKey) return send(401, "invalid key");
    let raw = "";
    req.on("data", chunk => (raw += chunk));
    req.on("end", () => {
      const parts = url.pathname.split("/").filter(Boolean); // api, v1, resource, ...
      const resource = parts[2];
      if (req.method === "GET" && resource === "financials") {
        const [, , , type, id] = parts;
        const map = type === "invoice" ? "invoices" : type === "retention" ? "retentions" : "payments";
        const doc = byId(map, id);
        if (!doc) return send(404, "");
        let total = "0.00";
        if (type === "invoice") {
          const lines = doc.body.lines as Array<{ gross_total: string }>;
          total = lines.reduce((sum, line) => sum + Number(line.gross_total), 0).toFixed(2);
        }
        if (type === "retention") {
          // Simula la duda abierta: ERP Sync aplica el porcentaje sobre el TOTAL de la factura (con ISV).
          const invoice = byId("invoices", String(doc.body.invoice_id));
          const invoiceTotal = (invoice?.body.lines as Array<{ gross_total: string }>).reduce((s, l) => s + Number(l.gross_total), 0);
          const pct = (doc.body.lines as Array<{ percentage: string }>).reduce((s, l) => s + Number(l.percentage), 0);
          total = ((invoiceTotal * pct) / 100).toFixed(2);
        }
        return send(200, { requested_total: total, booked_total: total, rounding_difference: "0.00", confirmed_at: new Date().toISOString() });
      }
      if (!store[resource]) return send(404, "");
      const map = store[resource];
      if (req.method === "GET" && parts[3] === "by-key") {
        const doc = map.get(url.searchParams.get("value") ?? "");
        return doc ? send(200, { id: doc.id, ...doc.body }) : send(404, "");
      }
      if (req.method === "GET" && parts[3]) {
        const doc = map.get(decodeURIComponent(parts[3]));
        return doc ? send(200, { id: doc.id, created_at: new Date().toISOString(), sap_card_code: null, ...doc.body }) : send(404, "");
      }
      if (req.method === "POST" && parts.length === 3) {
        const body = JSON.parse(raw || "{}");
        const code = String(body.code ?? body.external_reference ?? "");
        if (map.has(code)) return send(409, `${resource} ${code} ya existe`);
        const id = randomUUID();
        map.set(code, { id, body });
        creates[resource]++;
        if (resource === "invoices" && control.dropNextInvoiceResponse) {
          control.dropNextInvoiceResponse = false;
          req.socket.destroy(); // se creó, pero la respuesta se pierde
          return;
        }
        return send(201, "created", { Location: `/api/v1/${resource}/${id}` });
      }
      if (req.method === "PUT" && parts[3]) {
        const doc = map.get(decodeURIComponent(parts[3]));
        if (!doc) return send(404, "");
        Object.assign(doc.body, JSON.parse(raw || "{}"));
        return send(204);
      }
      send(405, "método no permitido");
    });
  });
  return { server, store, creates, control };
}

// ---------------------------------------------------------------- base desechable
async function main() {
  const adminUrl = process.env.ERP_SYNC_TEST_ADMIN_URL;
  if (!adminUrl) throw new Error("Falta ERP_SYNC_TEST_ADMIN_URL (PostgreSQL local desechable).");
  const url = new URL(adminUrl);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Esta prueba solo corre contra un PostgreSQL local desechable.");
  }
  const name = `erp_sync_test_${randomBytes(6).toString("hex")}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  url.pathname = `/${name}`;
  const testUrl = url.toString();
  if (process.env.KEEP_DB) console.log(`Base de prueba (se conserva): ${name}`);
  const fake = startFakeErpSync("clave-de-prueba");
  await new Promise<void>(resolve => fake.server.listen(0, "127.0.0.1", resolve));
  const fakeUrl = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  const db = new Client({ connectionString: testUrl });
  await db.connect();
  try {
    // 1. Esquema de BR y migración de ERP Sync (dos veces).
    const schema = {
      ...mainSchema, ...financialNotesSchema, ...retentionDocumentsSchema,
      ...costMatrixSchema, ...purchaseOrderBillingSchema, ...inventoryCutoffSchema,
    };
    await db.query("CREATE SCHEMA IF NOT EXISTS private");
    const statements = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
    let skipped = 0;
    for (const statement of statements) {
      try {
        await db.query(statement);
      } catch (error) {
        skipped++;
        if (process.env.VERBOSE) console.warn("Sentencia omitida:", (error as Error).message);
      }
    }
    console.log(`Esquema de BR: ${statements.length - skipped} sentencias aplicadas, ${skipped} omitidas (restricciones de otros módulos).`);
    const migration = readFileSync(new URL("../drizzle/20261201000000_erp_sync.sql", import.meta.url), "utf8");
    let migrationError: unknown = null;
    try {
      await db.query(migration);
      await db.query(migration);
    } catch (error) {
      migrationError = (error as Error).message;
    }
    check("la migración se aplica dos veces sin error", migrationError === null, migrationError);
    const tables = await db.query(`select table_name from information_schema.tables where table_schema='private' and table_name like 'erp_sync_%' order by 1`);
    check("existen las 4 tablas private.erp_sync_*", tables.rows.length === 4, tables.rows);
    const cols = await db.query(`select table_name, column_name from information_schema.columns where (table_name='suppliers' and column_name='isLocal') or (table_name='financialGroups' and column_name='sapAccountCode')`);
    check("existen suppliers.isLocal y financialGroups.sapAccountCode", cols.rows.length === 2, cols.rows);

    // 2. Datos de prueba (sin llaves foráneas: solo lo que lee la integración).
    await db.query("SET session_replication_role = replica");
    const insertRow = async (table: string, values: Record<string, unknown>) => {
      const meta = await db.query(
        `select column_name, data_type, udt_name, column_default, is_nullable
           from information_schema.columns where table_schema='public' and table_name=$1`,
        [table]
      );
      const row: Record<string, unknown> = { ...values };
      for (const col of meta.rows) {
        if (col.column_name in row || col.is_nullable === "YES" || col.column_default !== null) continue;
        if (col.data_type === "USER-DEFINED") {
          const label = await db.query(`select enumlabel from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname=$1 order by enumsortorder limit 1`, [col.udt_name]);
          row[col.column_name] = label.rows[0]?.enumlabel;
        } else if (/int|serial/.test(col.data_type)) row[col.column_name] = 1;
        else if (col.data_type === "numeric") row[col.column_name] = "0";
        else if (col.data_type === "boolean") row[col.column_name] = false;
        else if (/timestamp|date/.test(col.data_type)) row[col.column_name] = "2026-12-01 12:00:00";
        else if (/json/.test(col.data_type)) row[col.column_name] = "{}";
        else if (col.data_type === "uuid") row[col.column_name] = randomUUID();
        else if (col.data_type === "ARRAY") row[col.column_name] = "{}";
        else row[col.column_name] = "x";
      }
      const keys = Object.keys(row);
      await db.query(
        `insert into "${table}" (${keys.map(k => `"${k}"`).join(",")}) values (${keys.map((_, i) => `$${i + 1}`).join(",")})`,
        keys.map(k => row[k])
      );
    }
    await insertRow("users", { id: 1, name: "Contadora Prueba", email: "contable@test.local", role: "user", buildreqRole: "contable" });
    await insertRow("projects", { id: 1, code: "PRY-1", name: "Proyecto prueba", sapProjectCode: "P-001" });
    await insertRow("suppliers", { id: 15, supplierCode: "PROV-15", name: "Ferretería Central", rtn: "08011999000001", isActive: true, isLocal: true });
    for (const [code, description, account] of [
      ["02030105", "02030105-Materiales e insumos-Asfalto", "5101-01"],
      ["02020601", "02020601-Maquinaria-Alquiler de Vehículos", "5102-01"],
      ["07010201", "07010201-Impuestos corrientes-Retención ISR 1%", "2105-01"],
    ]) {
      await insertRow("financialGroups", { financialGroupCode: code, financialGroupDescription: description, codN2: code.slice(0, 4), nivel2: "x", isActive: true, sapAccountCode: account });
    }
    for (const [item, group] of [["A1", "02030105"], ["A2", "02030105"], ["A3", "02020601"]]) {
      await insertRow("sapCatalog", { itemCode: item, description: `Artículo ${item}`, financialGroupCode: group });
    }
    await insertRow("salesTaxes", { id: 1, taxCode: "isv_15", description: "ISV 15%", shortLabel: "15%", ratePercent: "15.0000", erpCode: "ISV15" });
    await insertRow("salesTaxes", { id: 2, taxCode: "exe", description: "Exento", shortLabel: "Exe", ratePercent: "0.0000", erpCode: "EXE" });
    await insertRow("taxRetentions", { id: 2, taxCode: "RT01", description: "RETENCION DEL 1%", ratePercent: "1.0000", isActive: true, erpCode: "R01" });
    await insertRow("financialNoteConcepts", { type: "credit", code: "NC-RT01", description: "Retención 1%", applicability: "", retentionCatalogId: 2, isActive: true, financialGroupCode: "07010201" });
    await insertRow("invoices", {
      id: 30, invoiceDocumentNumber: "FT-023-00000030", receiptId: 1, purchaseOrderId: 1, projectId: 1, supplierId: 15,
      currency: "HNL", status: "registrada", isFiscalDocument: true, cai: "CAI-TEST-0001", invoiceNumber: "000-001-01-00001234",
      documentRangeStart: "000-001-01-00001000", documentRangeEnd: "000-001-01-00002000",
      postingDate: "2026-12-01 12:00:00", documentDueDate: "2026-12-31 12:00:00",
      emissionDeadline: "2027-01-31 12:00:00", receiptDate: "2026-12-01 12:00:00",
      subtotal: "16150.0000", total: "18400.0000",
    });
    for (const [id, item, tax, subtotal, total] of [
      [301, "A1", "isv_15", "10000.0000", "11500.0000"],
      [302, "A2", "isv_15", "5000.0000", "5750.0000"],
      [303, "A3", "exe", "1150.0000", "1150.0000"],
    ] as const) {
      await insertRow("invoiceItems", { id, invoiceId: 30, receiptItemId: id, itemName: `Artículo ${item}`, currentSapItemCode: item, quantity: "1", taxCode: tax, subtotal, total });
      await insertRow("invoiceRetentions", { invoiceId: 30, invoiceItemId: id, retentionCatalogId: 2, retentionCode: "RT01", description: "RETENCION DEL 1%", baseAmount: subtotal, percentage: "1.0000", amount: (Number(subtotal) / 100).toFixed(4) });
    }
    await insertRow("retentionDocuments", { invoiceId: 30, projectId: 1, supplierId: 15, status: "registrada", documentNumber: "RT-000123", currency: "HNL", total: "161.5000", documentDate: "2026-12-02 12:00:00" });
    await insertRow("treasuryPaymentItems", { id: 42, invoiceId: 30, status: "contabilizada", requestedAmount: "18238.5000", invoiceNetPayable: "18238.5000", currency: "HNL", sourceType: "invoice", bankPaidAmount: "18238.5000", bankPaidDate: "2026-12-03 12:00:00", bankReference: "TRX-1", accountedAt: "2026-12-03 12:00:00" });
    await db.query("SET session_replication_role = origin");
    console.log("Datos de prueba sembrados.");

    // 3. Módulos del servidor apuntando SOLO a la base desechable.
    process.env.DATABASE_URL = testUrl;
    const { getDb } = await import("../server/db");
    const { captureAccountedInvoice, captureAccountedPayment } = await import("../server/erpSync/capture");
    const { createErpSyncStore } = await import("../server/erpSync/store");
    const { createBuildPayload } = await import("../server/erpSync/loaders");
    const { runErpSyncCycle } = await import("../server/erpSync/runner");
    const { createErpSyncClient } = await import("../server/erpSync/client");
    const { CircuitBreaker } = await import("../server/erpSync/policy");
    const adminApi = await import("../server/erpSync/admin");
    const drizzleDb = (await getDb())!;
    const ON = { ERP_SYNC_ENABLED: "true" };
    const ops = async () => (await db.query(`select id, kind, entity_type, entity_id, status, attempts, remote_id, last_error, approved_hash, prepared_hash from private.erp_sync_operations order by id`)).rows;
    const opOf = async (kind: string, entityId?: string) => (await ops()).find(o => o.kind === kind && (entityId === undefined || o.entity_id === entityId));

    // 3a. Captura dentro de la transacción.
    await drizzleDb.transaction(async tx => captureAccountedInvoice(tx, 30, {}));
    check("con la integración apagada no se encola nada", (await ops()).length === 0, await ops());
    try {
      await drizzleDb.transaction(async tx => {
        await captureAccountedInvoice(tx, 30, ON);
        throw new Error("falla de la contabilización");
      });
    } catch { /* esperado */ }
    check("si la contabilización se revierte, no queda nada encolado", (await ops()).length === 0, await ops());
    await drizzleDb.transaction(async tx => captureAccountedInvoice(tx, 30, ON));
    await drizzleDb.transaction(async tx => captureAccountedInvoice(tx, 30, ON));
    await drizzleDb.transaction(async tx => captureAccountedPayment(tx, 42, ON));
    const captured = (await ops()).map(o => o.kind).sort();
    check("contabilizar encola factura, retención y pago una sola vez", JSON.stringify(captured) === JSON.stringify(["invoice.create", "payment.create", "retention.create"]), captured);

    // 3b. Dos workers no toman la misma operación.
    const storeA = createErpSyncStore();
    const storeB = createErpSyncStore();
    const [claimA, claimB] = await Promise.all([storeA.claimDue(2, 120_000, new Date()), storeB.claimDue(2, 120_000, new Date())]);
    const idsA = claimA.map(c => c.op.id);
    const idsB = claimB.map(c => c.op.id);
    check("dos reclamos simultáneos no se repiten operaciones", idsA.every(id => !idsB.includes(id)) && idsA.length + idsB.length === 3, { idsA, idsB });
    const stale = await storeA.saveDecision(idsA[0], "00000000-0000-0000-0000-000000000000", {
      status: "synced", attempts: 0, nextRunAt: null, remoteId: null, lastError: null, acceptedAt: null, pauseConnection: false,
    });
    check("un worker sin la reserva no puede guardar decisiones", stale === false, stale);
    await db.query(`update private.erp_sync_operations set lease_token=null, lease_expires_at=null`);

    // 4. Recorrido completo contra el ERP Sync simulado.
    const client = createErpSyncClient({ baseUrl: fakeUrl, apiKey: "clave-de-prueba", enabled: true, writesEnabled: true, timeoutMs: 5000, requireApproval: true });
    const store = createErpSyncStore();
    const buildPayload = createBuildPayload();
    const cycle = async () => {
      await db.query(`update private.erp_sync_operations set next_run_at = now() - interval '1 second' where status in ('pending','waiting_dependency','uncertain','accepted')`);
      return runErpSyncCycle({ store, client, buildPayload, breaker: new CircuitBreaker(), now: () => new Date(), random: () => 0.5, batchSize: 50, requireApproval: true });
    };
    await cycle();
    const payment = await opOf("payment.create");
    check("el pago queda bloqueado porque BR no tiene la cuenta de origen", payment?.status === "blocked" && /cuenta bancaria de origen/.test(payment?.last_error ?? ""), payment);
    const invoiceWaiting = await opOf("invoice.create");
    check("la factura espera al proveedor y a los grupos", invoiceWaiting?.status === "waiting_dependency", invoiceWaiting);
    await cycle();
    const masters = (await ops()).filter(o => o.kind === "supplier.upsert" || o.kind === "item.upsert");
    check("se encolaron el proveedor y los 3 grupos", masters.length === 4, masters);
    check("los maestros quedan por aprobar", masters.every(o => o.status === "awaiting_approval"), masters.map(o => o.status));
    check("sin aprobación no salió nada hacia ERP Sync", fake.control.requests === 0, fake.control.requests);

    const approveMasters = await adminApi.approveErpSyncOperations(masters.map(o => Number(o.id)), 1);
    check("se aprueban los 4 maestros en lote", approveMasters.approved.length === 4, approveMasters);
    await cycle();
    check("ERP Sync recibió 1 proveedor y 3 grupos", fake.creates.suppliers === 1 && fake.creates.items === 3, fake.creates);
    const mastersAfter = (await ops()).filter(o => o.kind === "supplier.upsert" || o.kind === "item.upsert");
    check("los maestros quedan sincronizados con su id remoto", mastersAfter.every(o => o.status === "synced" && o.remote_id), mastersAfter);

    await cycle();
    const invoiceReady = await opOf("invoice.create");
    check("la factura queda por aprobar con su copia preparada", invoiceReady?.status === "awaiting_approval" && invoiceReady?.prepared_hash, invoiceReady);
    const detail = await adminApi.getErpSyncOperationDetail(Number(invoiceReady!.id));
    const prepared = detail?.operation.preparedPayload as { lines: Array<{ item_code: string; tax_code: string; gross_total: string }> } | null;
    const lines = prepared?.lines.map(l => `${l.item_code}/${l.tax_code}/${l.gross_total}`);
    check("el último chequeo muestra las líneas sumarizadas por grupo e impuesto", JSON.stringify(lines) === JSON.stringify(["02030105/ISV15/17250.00", "02020601/EXE/1150.00"]), lines);
    check("la fecha de contabilización es la que BR guarda (mediodía de Honduras)", (detail?.operation.preparedPayload as { posting_date?: string } | null)?.posting_date === "2026-12-01", detail?.operation.preparedPayload);
    check("el último chequeo compara totales con BR", detail?.operation.preparedReview?.brTotal === "18400.00" && detail?.operation.preparedReview?.sendTotal === "18400.00", detail?.operation.preparedReview);

    // Cambio después de aprobar.
    await adminApi.approveErpSyncOperations([Number(invoiceReady!.id)], 1);
    await db.query(`update "invoiceItems" set total='11600.0000' where id=301`);
    await cycle();
    const changed = await opOf("invoice.create");
    check("si la factura cambia después de aprobarla, vuelve a por aprobar sin enviarse", changed?.status === "awaiting_approval" && /cambió en BuildReq/.test(changed?.last_error ?? "") && fake.creates.invoices === 0, { changed, creates: fake.creates });
    // Se corrige la factura en BR. La vista previa quedó vieja: aprobarla no debe enviar nada.
    await db.query(`update "invoiceItems" set total='11500.0000' where id=301`);
    await adminApi.approveErpSyncOperations([Number(changed!.id)], 1);
    await cycle();
    const stalePreview = await opOf("invoice.create");
    check(
      "aprobar una vista previa vieja no envía: vuelve a por aprobar",
      stalePreview?.status === "awaiting_approval" && fake.creates.invoices === 0,
      { stalePreview, creates: fake.creates }
    );
    // «Volver a armar» refresca la vista previa con los datos actuales.
    await adminApi.revalidateErpSyncOperation(Number(stalePreview!.id));
    await cycle();
    const refreshed = await adminApi.getErpSyncOperationDetail(Number(stalePreview!.id));
    check(
      "«Volver a armar» refresca la vista previa",
      refreshed?.operation.status === "awaiting_approval" && refreshed?.operation.preparedReview?.sendTotal === "18400.00",
      refreshed?.operation.preparedReview
    );

    // Envío con respuesta perdida: no debe duplicarse.
    const again = await opOf("invoice.create");
    await adminApi.approveErpSyncOperations([Number(again!.id)], 1);
    fake.control.dropNextInvoiceResponse = true;
    await cycle();
    const lost = await opOf("invoice.create");
    check("si se pierde la respuesta del envío, la factura queda por verificar", lost?.status === "uncertain", lost);
    await cycle();
    const recovered = await opOf("invoice.create");
    check("al verificar por código, se recupera sin reenviar", recovered?.status === "accepted" && recovered?.remote_id && fake.creates.invoices === 1, { recovered, creates: fake.creates });
    await cycle();
    check("SAP confirma la factura", (await opOf("invoice.create"))?.status === "synced", await opOf("invoice.create"));

    // Retención.
    await cycle();
    const retention = await opOf("retention.create");
    check("la retención queda por aprobar con su advertencia", retention?.status === "awaiting_approval", retention);
    await adminApi.approveErpSyncOperations([Number(retention!.id)], 1);
    await cycle();
    await cycle();
    const retentionDone = await opOf("retention.create");
    check(
      "si SAP calcula otra retención (1 % sobre el total con ISV), queda en revisión con la diferencia",
      retentionDone?.status === "review" && /SAP registró 184.00 y BuildReq calculó 161.50/.test(retentionDone?.last_error ?? ""),
      retentionDone
    );

    // 5. Acciones del monitor.
    const pay = await opOf("payment.create");
    await adminApi.cancelErpSyncOperation(Number(pay!.id), "Falta la cuenta bancaria", 1);
    check("se puede anular un documento que no llegó a SAP", (await opOf("payment.create"))?.status === "cancelled", await opOf("payment.create"));
    await adminApi.restoreErpSyncOperation(Number(pay!.id), 1);
    check("una anulada se puede restaurar", (await opOf("payment.create"))?.status === "pending", await opOf("payment.create"));
    let cancelError = "";
    try {
      await adminApi.cancelErpSyncOperation(Number(recovered!.id), "Intento de anular lo enviado", 1);
    } catch (error) {
      cancelError = (error as Error).message;
    }
    check("no se puede anular lo que ya llegó a SAP", /Corregir en SAP/.test(cancelError), cancelError);
    await adminApi.markErpSyncFixInSap(Number(retentionDone!.id), "Base de la retención distinta; revisar con Fabricio", 1);
    check("lo que ya está en SAP se marca «Corregir en SAP»", (await opOf("retention.create"))?.status === "fix_in_sap", await opOf("retention.create"));
    await adminApi.resolveErpSyncFixInSap(Number(retentionDone!.id), "Corregido en SAP", 1);
    check("y se resuelve cuando se corrige", (await opOf("retention.create"))?.status === "synced", await opOf("retention.create"));
    const history = await adminApi.getErpSyncOperationDetail(Number(retentionDone!.id));
    check("el historial registra quién y la nota", Boolean(history?.history.some(h => h.actorName === "Contadora Prueba" && /Corregir en SAP/.test(h.note ?? ""))), history?.history.slice(0, 4));
    const status = await adminApi.getErpSyncStatus();
    check("el resumen cuenta los 11 estados", Object.keys(status.counts).length === 11, status.counts);
    const problems = await adminApi.listErpSyncOperations({ statuses: ["synced"], page: 1, pageSize: 25 });
    check("el listado filtra por varios estados", problems.total >= 5, problems.total);

    // 6. Pausa.
    await store.pause("Cierre de mes");
    const paused = await cycle();
    check("con la conexión pausada no se procesa nada", paused.paused === true && paused.processed === 0, paused);
    await store.resume();
  } finally {
    await db.end().catch(() => {});
    const { getDb } = await import("../server/db").catch(() => ({ getDb: null as never }));
    if (getDb) await ((await getDb()) as unknown as { $client?: { end(): Promise<void> } })?.$client?.end().catch(() => {});
    fake.server.close();
    if (!process.env.KEEP_DB) await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => {});
    await admin.end();
  }
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length} de ${results.length} verificaciones correctas.`);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
});
