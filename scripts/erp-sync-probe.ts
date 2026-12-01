/**
 * Prueba de SOLO LECTURA contra ERP Sync (middleware BuildReq -> SAP Business One).
 *
 * - Solo ejecuta GET. No crea, actualiza, importa ni reintenta nada en ERP Sync o SAP.
 * - Nunca imprime la clave. No sigue redirecciones (la clave no sale del origen configurado).
 * - El reporte --out puede contener datos de negocio (proveedores, montos): no lo subas al repositorio.
 *
 * Uso:
 *   node --env-file=.env scripts/erp-sync-probe.ts
 *   node --env-file=.env scripts/erp-sync-probe.ts --supplier PROV-000108 --item 02010101 --invoice-code FT-023-00000030
 *   node --env-file=.env scripts/erp-sync-probe.ts --out output/erp-sync-probe.json
 *
 * Variables:
 *   ERP_SYNC_BASE_URL  origen de ERP Sync (por defecto http://192.168.10.82:3030)
 *   ERP_SYNC_API_KEY   clave X-Auth-Key entregada por el responsable de ERP Sync
 *                      (si no está, se usa sap_api_key, el nombre que ya tiene el .env de BuildReq)
 *
 * Notas del 1 dic 2026: la paginación empieza en 1 (page=0 devuelve 400) y GET /items/{code}
 * y GET /suppliers/{code} devuelven 404 con cuerpo vacío cuando el código no existe.
 *
 * Códigos de salida: 0 todo leído, 1 error inesperado, 2 sin clave o clave rechazada.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const SNAPSHOT_PATH = "docs/erp-sync/openapi-2026-12-01.json";
const TIMEOUT_MS = 15_000;

type Check = {
  name: string;
  path: string;
  status: number | "error";
  ms: number;
  summary: string;
  body?: unknown;
};

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Falta valor para ${name}.`);
  }
  return value;
}

const baseUrl = (process.env.ERP_SYNC_BASE_URL ?? "http://192.168.10.82:3030")
  .trim()
  .replace(/\/+$/, "");
// sap_api_key es el nombre que ya se usa en el .env de BuildReq.
const apiKey = (process.env.ERP_SYNC_API_KEY ?? process.env.sap_api_key ?? "")
  .trim()
  .replace(/^["']|["']$/g, "");
const checks: Check[] = [];

async function get(name: string, path: string, withKey: boolean) {
  const started = performance.now();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (withKey) headers["X-Auth-Key"] = apiKey;
  try {
    const response = await fetch(baseUrl + path, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      // Respuesta en texto plano: se conserva tal cual.
    }
    const check: Check = {
      name,
      path,
      status: response.status,
      ms: Math.round(performance.now() - started),
      summary: "",
      body,
    };
    checks.push(check);
    return check;
  } catch (error) {
    const check: Check = {
      name,
      path,
      status: "error",
      ms: Math.round(performance.now() - started),
      summary: error instanceof Error ? error.message : String(error),
    };
    checks.push(check);
    return check;
  }
}

type Page = { entries?: unknown[]; page?: number; page_size?: number; total?: number };

function asPage(body: unknown): Page | null {
  if (body && typeof body === "object" && Array.isArray((body as Page).entries)) {
    return body as Page;
  }
  return null;
}

function distinct(values: unknown[]) {
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = value === undefined || value === null ? "(vacío)" : String(value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([k, n]) => `${k}×${n}`).join(", ") || "-";
}

function field(entry: unknown, path: string): unknown {
  let current: unknown = entry;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function describePage(check: Check, vocabulary: string[]) {
  const page = asPage(check.body);
  if (check.status !== 200 || !page) {
    check.summary = describeFailure(check);
    return;
  }
  const entries = page.entries ?? [];
  const parts = [
    `page=${page.page} page_size=${page.page_size} total=${page.total} filas=${entries.length}`,
  ];
  for (const name of vocabulary) {
    parts.push(`${name}: ${distinct(entries.map(entry => field(entry, name)))}`);
  }
  check.summary = parts.join(" | ");
}

function describeFailure(check: Check) {
  if (check.status === "error") return check.summary;
  const text = typeof check.body === "string" ? check.body.slice(0, 160) : "";
  return `HTTP ${check.status}${text ? `: ${text}` : ""}`;
}

function print(check: Check) {
  const status = String(check.status).padEnd(5);
  console.log(`${status} ${check.name.padEnd(34)} ${check.summary} (${check.ms} ms)`);
}

async function main() {
  console.log(`ERP Sync: ${baseUrl}  (solo GET; la clave no se imprime)\n`);

  // 1. Contrato publicado: ¿cambió respecto de la copia guardada en el repositorio?
  const spec = await get("Contrato OpenAPI", "/docs/private/api.json", false);
  if (spec.status === 200 && spec.body && typeof spec.body === "object") {
    const raw = JSON.stringify(spec.body);
    const live = spec.body as { paths?: Record<string, Record<string, unknown>> };
    const operations = Object.values(live.paths ?? {}).reduce(
      (sum, ops) =>
        sum + Object.keys(ops).filter(m => ["get", "post", "put", "patch", "delete"].includes(m)).length,
      0
    );
    let comparison = "sin copia local para comparar";
    const snapshotFile = resolve(SNAPSHOT_PATH);
    if (existsSync(snapshotFile)) {
      const saved = JSON.stringify(JSON.parse(readFileSync(snapshotFile, "utf8")));
      comparison =
        createHash("sha256").update(saved).digest("hex") ===
        createHash("sha256").update(raw).digest("hex")
          ? "igual a la copia del 1 dic 2026"
          : "CAMBIÓ respecto de la copia del 1 dic 2026: revisar antes de integrar";
    }
    spec.summary = `${Object.keys(live.paths ?? {}).length} rutas, ${operations} operaciones; ${comparison}`;
    spec.body = undefined;
  } else {
    spec.summary = describeFailure(spec);
  }
  print(spec);

  // 2. Autenticación.
  if (!apiKey) {
    console.log("\nFalta ERP_SYNC_API_KEY: solo se revisó la documentación pública.");
    finish(2);
    return;
  }
  const auth = await get("Autenticación (GET /logs)", "/api/v1/logs?page=1", true);
  if (auth.status !== 200) {
    auth.summary =
      auth.status === 401 || auth.status === 403
        ? `HTTP ${auth.status}: la clave fue rechazada. Pide a ERP Sync una clave válida (idealmente de pruebas).`
        : describeFailure(auth);
    print(auth);
    finish(2);
    return;
  }
  describePage(auth, ["status", "event_type", "object.type", "result.category"]);
  print(auth);

  // 3. Paginación: la primera página es 1 (page=0 devuelve 400). ¿Se respetan los parámetros como query string?
  const page1 = await get("Facturas página 1", "/api/v1/invoices?page=1", true);
  describePage(page1, ["sync_status", "document_currency", "project"]);
  print(page1);
  const page2 = await get("Facturas página 2", "/api/v1/invoices?page=2", true);
  describePage(page2, ["sync_status"]);
  print(page2);
  const first1 = field(asPage(page1.body)?.entries?.[0], "code");
  const first2 = field(asPage(page2.body)?.entries?.[0], "code");
  if (first1 !== undefined || first2 !== undefined) {
    console.log(
      `      -> primera factura en page=1: ${first1 ?? "-"}; en page=2: ${first2 ?? "-"}` +
        (first1 !== undefined && first1 === first2 ? " (iguales: la API ignora el parámetro page)" : "")
    );
  }

  // 4. Listados y vocabulario real de estados.
  const lists: Array<[string, string, string[]]> = [
    ["Pagos", "/api/v1/payments?page=1", ["sync_status", "currency"]],
    ["Notas de crédito", "/api/v1/credit-notes?page=1", ["sync_status", "currency"]],
    ["Conciliaciones", "/api/v1/reconciliations?page=1", ["sync_status", "project"]],
    ["Retenciones", "/api/v1/retentions?page=1", ["sync_status", "currency"]],
  ];
  for (const [name, path, vocabulary] of lists) {
    const check = await get(name, path, true);
    describePage(check, vocabulary);
    print(check);
  }

  const payable = await get("Facturas con saldo por pagar", "/api/v1/payments/invoices", true);
  if (payable.status === 200 && Array.isArray(payable.body)) {
    const rows = payable.body as unknown[];
    payable.summary = `filas=${rows.length} | moneda: ${distinct(rows.map(r => field(r, "currency")))}`;
  } else {
    payable.summary = describeFailure(payable);
  }
  print(payable);

  // 5. Consultas puntuales opcionales.
  const supplier = option("--supplier");
  if (supplier) {
    const check = await get(`Proveedor ${supplier}`, `/api/v1/suppliers/${encodeURIComponent(supplier)}`, true);
    check.summary =
      check.status === 200
        ? ["id", "name", "is_local", "is_active", "sap_card_code"]
            .map(k => `${k}=${String(field(check.body, k))}`)
            .join(" ")
        : describeFailure(check);
    print(check);
  }
  const item = option("--item");
  if (item) {
    const check = await get(`Ítem ${item}`, `/api/v1/items/${encodeURIComponent(item)}`, true);
    check.summary =
      check.status === 200
        ? ["id", "description", "sap_account_code", "invoice_eligible", "credit_note_eligible", "is_active"]
            .map(k => `${k}=${String(field(check.body, k))}`)
            .join(" ")
        : describeFailure(check);
    print(check);
  }
  const invoiceCode = option("--invoice-code");
  if (invoiceCode) {
    const check = await get(
      `Factura ${invoiceCode}`,
      `/api/v1/invoices/by-key?key=code&value=${encodeURIComponent(invoiceCode)}`,
      true
    );
    check.summary =
      check.status === 200
        ? ["id", "supplier_code", "project", "document_currency", "sap_doc_num"]
            .map(k => `${k}=${String(field(check.body, k))}`)
            .join(" ")
        : describeFailure(check);
    print(check);
  }

  finish(checks.some(c => c.status === "error") ? 1 : 0);
}

function finish(code: number) {
  const out = option("--out");
  if (out) {
    const target = resolve(out);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(
      target,
      JSON.stringify({ baseUrl, ranAt: new Date().toISOString(), checks }, null, 2)
    );
    console.log(`\nReporte guardado en ${target} (contiene datos de negocio; no subir al repositorio).`);
  }
  process.exitCode = code;
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
