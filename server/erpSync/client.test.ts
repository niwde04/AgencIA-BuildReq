import { describe, expect, it } from "vitest";
import {
  createErpSyncClient,
  extractCreatedId,
  readErpSyncConfig,
  type ErpSyncConfig,
} from "./client";

const BASE = "http://erp.test:3030";
const KEY = "clave-super-secreta-123";
const UUID = "3f2b8c1e-5a6d-4e7f-9a0b-1c2d3e4f5a6b";

type Call = { url: string; init: RequestInit };

function fakeFetch(
  responder: (call: Call) => Response | Promise<Response>
): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return responder(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function config(overrides: Partial<ErpSyncConfig> = {}): ErpSyncConfig {
  return {
    baseUrl: BASE,
    apiKey: KEY,
    enabled: true,
    writesEnabled: true,
    timeoutMs: 1000,
    ...overrides,
  };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
const text = (status: number, body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain", ...headers } });
const header = (init: RequestInit, name: string) =>
  new Headers(init.headers as HeadersInit).get(name);

const invoice = {
  code: "FT-023-00000030",
  supplier_id: UUID,
  project: "P-001",
  posting_date: "2026-12-01",
  due_date: "2026-12-31",
  lines: [
    {
      item_code: "02030105",
      item_description: "Asfalto",
      quantity: "1",
      tax_code: "ISV15",
      gross_total: "1150.00",
    },
  ],
};

describe("readErpSyncConfig", () => {
  it("usa valores por defecto y deja todo apagado", () => {
    const c = readErpSyncConfig({});
    expect(c.baseUrl).toBe("http://192.168.10.82:3030");
    expect(c.apiKey).toBe("");
    expect(c.enabled).toBe(false);
    expect(c.writesEnabled).toBe(false);
    expect(c.timeoutMs).toBe(30000);
  });

  it("toma sap_api_key si falta ERP_SYNC_API_KEY y limpia comillas, espacios y barras", () => {
    const c = readErpSyncConfig({
      ERP_SYNC_BASE_URL: " http://otro:3030/// ",
      sap_api_key: ' "abc123" ',
    });
    expect(c.baseUrl).toBe("http://otro:3030");
    expect(c.apiKey).toBe("abc123");
  });

  it("prefiere ERP_SYNC_API_KEY sobre sap_api_key", () => {
    expect(readErpSyncConfig({ ERP_SYNC_API_KEY: "nueva", sap_api_key: "vieja" }).apiKey).toBe("nueva");
  });

  it("solo habilita escrituras si también está habilitada la integración", () => {
    expect(readErpSyncConfig({ ERP_SYNC_WRITES_ENABLED: "true" }).writesEnabled).toBe(false);
    const on = readErpSyncConfig({ ERP_SYNC_ENABLED: "true", ERP_SYNC_WRITES_ENABLED: "true" });
    expect(on.enabled).toBe(true);
    expect(on.writesEnabled).toBe(true);
    expect(readErpSyncConfig({ ERP_SYNC_ENABLED: "true" }).writesEnabled).toBe(false);
  });

  it("acepta un timeout entero positivo y descarta valores inválidos", () => {
    expect(readErpSyncConfig({ ERP_SYNC_TIMEOUT_MS: "5000" }).timeoutMs).toBe(5000);
    expect(readErpSyncConfig({ ERP_SYNC_TIMEOUT_MS: "-1" }).timeoutMs).toBe(30000);
    expect(readErpSyncConfig({ ERP_SYNC_TIMEOUT_MS: "abc" }).timeoutMs).toBe(30000);
  });
});

describe("lecturas", () => {
  it("getSupplier hace GET con la clave, sin seguir redirecciones y con timeout", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(200, { id: UUID, code: "PROV-1" }));
    const r = await createErpSyncClient(config({ fetchImpl })).getSupplier("PROV-1");
    expect(r).toEqual({ kind: "ok", status: 200, data: { id: UUID, code: "PROV-1" } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/api/v1/suppliers/PROV-1`);
    expect(calls[0].init.method ?? "GET").toBe("GET");
    expect(header(calls[0].init, "X-Auth-Key")).toBe(KEY);
    expect(header(calls[0].init, "Accept")).toBe("application/json");
    expect(calls[0].init.redirect).toBe("manual");
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("codifica los segmentos de ruta", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(200, {}));
    await createErpSyncClient(config({ fetchImpl })).getItem("A/B 1");
    expect(calls[0].url).toBe(`${BASE}/api/v1/items/A%2FB%201`);
  });

  it("404 es not_found", async () => {
    const { fetchImpl } = fakeFetch(() => text(404, ""));
    const r = await createErpSyncClient(config({ fetchImpl })).getItem("07010201");
    expect(r).toEqual({ kind: "not_found", status: 404, message: "HTTP 404" });
  });

  it("401 y 403 son unauthorized", async () => {
    for (const status of [401, 403]) {
      const { fetchImpl } = fakeFetch(() => text(status, "invalid key"));
      const r = await createErpSyncClient(config({ fetchImpl })).getSupplier("X");
      expect(r).toMatchObject({ kind: "unauthorized", status, message: "invalid key" });
    }
  });

  it("error de red y 5xx en GET son transient", async () => {
    const down = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    const r1 = await createErpSyncClient(config({ fetchImpl: down.fetchImpl })).getSupplier("X");
    expect(r1).toEqual({
      kind: "transient",
      status: null,
      message: "No se pudo conectar con ERP Sync: fetch failed",
    });
    const busy = fakeFetch(() => text(503, "busy"));
    const r2 = await createErpSyncClient(config({ fetchImpl: busy.fetchImpl })).getSupplier("X");
    expect(r2).toEqual({ kind: "transient", status: 503, message: "busy" });
  });

  it("200 con JSON ilegible es transient", async () => {
    const { fetchImpl } = fakeFetch(() => text(200, "<html>"));
    const r = await createErpSyncClient(config({ fetchImpl })).getSupplier("X");
    expect(r).toEqual({ kind: "transient", status: 200, message: "Respuesta ilegible de ERP Sync." });
  });

  it("una redirección en GET no se sigue y es transient", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      text(302, "", { Location: "http://evil.test/steal" })
    );
    const r = await createErpSyncClient(config({ fetchImpl })).getSupplier("X");
    expect(calls).toHaveLength(1);
    expect(r).toEqual({
      kind: "transient",
      status: 302,
      message: "ERP Sync respondió con una redirección; no se sigue.",
    });
  });

  it("getInvoiceByCode usa by-key con query string", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(200, { id: UUID }));
    await createErpSyncClient(config({ fetchImpl })).getInvoiceByCode("FT 1/2&x");
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe(`${BASE}/api/v1/invoices/by-key`);
    expect(url.searchParams.get("key")).toBe("code");
    expect(url.searchParams.get("value")).toBe("FT 1/2&x");
  });

  it("getReconciliationByReference busca por external_reference", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(200, {}));
    await createErpSyncClient(config({ fetchImpl })).getReconciliationByReference("CONC-9");
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe("/api/v1/reconciliations/by-key");
    expect(url.searchParams.get("key")).toBe("external_reference");
    expect(url.searchParams.get("value")).toBe("CONC-9");
  });

  it("listInvoices pagina desde 1 y agrega sync_status", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      json(200, { entries: [], page: 2, page_size: 50, total: 0 })
    );
    const client = createErpSyncClient(config({ fetchImpl }));
    await client.listInvoices(2, "pending");
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe("/api/v1/invoices");
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.get("sync_status")).toBe("pending");
    await expect(client.listInvoices(0)).rejects.toThrow(RangeError);
    await expect(client.listInvoices(1.5)).rejects.toThrow(
      "La página debe ser un entero mayor o igual a 1."
    );
    expect(calls).toHaveLength(1);
  });

  it("listLogs arma los filtros", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      json(200, { entries: [], page: 1, page_size: 50, total: 0 })
    );
    await createErpSyncClient(config({ fetchImpl })).listLogs({
      page: 1,
      objectType: "invoice",
      objectId: UUID,
    });
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe("/api/v1/logs");
    expect(url.searchParams.get("page")).toBe("1");
    expect(url.searchParams.get("object_type")).toBe("invoice");
    expect(url.searchParams.get("object_id")).toBe(UUID);
    expect(url.searchParams.has("event_type")).toBe(false);
  });

  it("getFinancials arma la ruta", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      json(200, { requested_total: "1", booked_total: "1", rounding_difference: "0", confirmed_at: "x" })
    );
    await createErpSyncClient(config({ fetchImpl })).getFinancials("retention", UUID);
    expect(calls[0].url).toBe(`${BASE}/api/v1/financials/retention/${UUID}`);
  });

  it("sin clave no llama a fetch", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(200, {}));
    const r = await createErpSyncClient(config({ apiKey: "", fetchImpl })).getSupplier("X");
    expect(calls).toHaveLength(0);
    expect(r).toEqual({
      kind: "unauthorized",
      status: null,
      message: "Falta la clave de ERP Sync (ERP_SYNC_API_KEY).",
    });
  });
});

describe("escrituras", () => {
  it("con escrituras deshabilitadas no llama a fetch", async () => {
    const { fetchImpl, calls } = fakeFetch(() => text(201, UUID));
    const client = createErpSyncClient(config({ writesEnabled: false, fetchImpl }));
    const expected = {
      kind: "disabled",
      message: "Las escrituras a ERP Sync están desactivadas (ERP_SYNC_WRITES_ENABLED).",
    };
    expect(await client.createInvoice(invoice)).toEqual(expected);
    expect(await client.updateSupplier("PROV-1", { name: "X", is_active: true, is_local: true })).toEqual(expected);
    expect(await client.createSupplier({ code: "P", name: "X", is_active: true, is_local: true })).toEqual(expected);
    expect(calls).toHaveLength(0);
  });

  it("las escrituras deshabilitadas se revisan antes que la clave", async () => {
    const { fetchImpl } = fakeFetch(() => text(201, UUID));
    const r = await createErpSyncClient(
      config({ writesEnabled: false, apiKey: "", fetchImpl })
    ).createInvoice(invoice);
    expect(r.kind).toBe("disabled");
  });

  it("201 con Location absoluta del mismo origen devuelve el UUID", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      text(201, "created", { Location: `${BASE}/api/v1/invoices/${UUID.toUpperCase()}` })
    );
    const r = await createErpSyncClient(config({ fetchImpl })).createInvoice(invoice);
    expect(r).toEqual({ kind: "ok", status: 201, data: { id: UUID } });
    expect(calls[0].url).toBe(`${BASE}/api/v1/invoices`);
    expect(calls[0].init.method).toBe("POST");
    expect(header(calls[0].init, "Content-Type")).toBe("application/json");
    expect(header(calls[0].init, "Accept")).toBe("application/json, text/plain");
    expect(header(calls[0].init, "X-Auth-Key")).toBe(KEY);
    expect(calls[0].init.redirect).toBe("manual");
    expect(JSON.parse(String(calls[0].init.body))).toEqual(invoice);
  });

  it("201 con Location relativa también sirve", async () => {
    const { fetchImpl } = fakeFetch(() =>
      text(201, "", { Location: `/api/v1/retentions/${UUID}` })
    );
    const r = await createErpSyncClient(config({ fetchImpl })).createRetention({
      code: "RT-1",
      invoice_id: UUID,
      posting_date: "2026-12-01",
      due_date: "2026-12-01",
      project: "P-001",
      lines: [{ item_code: "07010201", item_description: "Retención ISR 1%", percentage: "1" }],
    });
    expect(r).toEqual({ kind: "ok", status: 201, data: { id: UUID } });
  });

  it("201 sin Location usable pero con UUID en el cuerpo devuelve el UUID", async () => {
    const { fetchImpl } = fakeFetch(() => text(201, ` ${UUID}\n`));
    const r = await createErpSyncClient(config({ fetchImpl })).createInvoice(invoice);
    expect(r).toEqual({ kind: "ok", status: 201, data: { id: UUID } });
  });

  it("201 sin identificador es uncertain", async () => {
    const { fetchImpl } = fakeFetch(() =>
      text(201, "ok", { Location: `http://evil.test/api/v1/invoices/${UUID}` })
    );
    const r = await createErpSyncClient(config({ fetchImpl })).createInvoice(invoice);
    expect(r).toEqual({
      kind: "uncertain",
      status: 201,
      message: "ERP Sync aceptó el envío pero no devolvió su identificador.",
    });
  });

  it("400, 404 y 409 se clasifican con el texto del servidor", async () => {
    const cases: Array<[number, string]> = [
      [400, "rejected"],
      [422, "rejected"],
      [404, "not_found"],
      [409, "conflict"],
    ];
    for (const [status, kind] of cases) {
      const { fetchImpl } = fakeFetch(() => text(status, `  error ${status}  `));
      const r = await createErpSyncClient(config({ fetchImpl })).createInvoice(invoice);
      expect(r).toEqual({ kind, status, message: `error ${status}` });
    }
  });

  it("5xx, error de red y redirección en POST son uncertain", async () => {
    for (const status of [500, 502, 504]) {
      const { fetchImpl } = fakeFetch(() => text(status, "boom"));
      const r = await createErpSyncClient(config({ fetchImpl })).createInvoice(invoice);
      expect(r).toEqual({ kind: "uncertain", status, message: "boom" });
    }
    const timeout = fakeFetch(() => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    const r1 = await createErpSyncClient(config({ fetchImpl: timeout.fetchImpl })).createInvoice(invoice);
    expect(r1).toEqual({
      kind: "uncertain",
      status: null,
      message: "No se pudo conectar con ERP Sync: The operation was aborted due to timeout",
    });
    const redirect = fakeFetch(() => text(307, "", { Location: `${BASE}/x` }));
    const r2 = await createErpSyncClient(config({ fetchImpl: redirect.fetchImpl })).createInvoice(invoice);
    expect(r2).toEqual({
      kind: "uncertain",
      status: 307,
      message: "ERP Sync respondió con una redirección; no se sigue.",
    });
  });

  it("429 es rate_limited con Retry-After", async () => {
    const { fetchImpl } = fakeFetch(() => text(429, "slow down", { "Retry-After": "30" }));
    const r = await createErpSyncClient(config({ fetchImpl })).createInvoice(invoice);
    expect(r).toEqual({ kind: "rate_limited", status: 429, retryAfterSeconds: 30, message: "slow down" });
    const noHeader = fakeFetch(() => text(429, ""));
    const r2 = await createErpSyncClient(config({ fetchImpl: noHeader.fetchImpl })).getSupplier("X");
    expect(r2).toEqual({ kind: "rate_limited", status: 429, retryAfterSeconds: null, message: "HTTP 429" });
  });

  it("PUT 204 devuelve ok con data null", async () => {
    const { fetchImpl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
    const body = { name: "Proveedor", is_active: true, is_local: false, federal_tax_id: "0801" };
    const r = await createErpSyncClient(config({ fetchImpl })).updateSupplier("PROV-1", body);
    expect(r).toEqual({ kind: "ok", status: 204, data: null });
    expect(calls[0].init.method).toBe("PUT");
    expect(calls[0].url).toBe(`${BASE}/api/v1/suppliers/PROV-1`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual(body);
  });

  it("el mensaje nunca contiene la clave", async () => {
    const { fetchImpl } = fakeFetch(() => text(400, `clave inválida: ${KEY} (${KEY})`));
    const r = await createErpSyncClient(config({ fetchImpl })).createInvoice(invoice);
    expect(r).toEqual({ kind: "rejected", status: 400, message: "clave inválida: *** (***)" });
  });

  it("trunca mensajes largos a 500 caracteres", async () => {
    const { fetchImpl } = fakeFetch(() => text(400, "x".repeat(900)));
    const r = await createErpSyncClient(config({ fetchImpl })).createInvoice(invoice);
    expect(r.kind === "rejected" && r.message.length).toBe(500);
  });
});

describe("extractCreatedId", () => {
  const path = "/api/v1/invoices";
  it("acepta Location del mismo origen y recurso", () => {
    expect(extractCreatedId(`${BASE}${path}/${UUID}`, "", BASE, path)).toBe(UUID);
    expect(extractCreatedId(`${path}/${UUID}`, "", BASE, path)).toBe(UUID);
  });
  it("rechaza otro origen, otro recurso o algo que no es UUID", () => {
    expect(extractCreatedId(`http://evil.test${path}/${UUID}`, "", BASE, path)).toBeNull();
    expect(extractCreatedId(`${BASE}/api/v1/payments/${UUID}`, "", BASE, path)).toBeNull();
    expect(extractCreatedId(`${BASE}${path}/123`, "", BASE, path)).toBeNull();
  });
  it("usa el cuerpo si es un UUID", () => {
    expect(extractCreatedId(null, UUID.toUpperCase(), BASE, path)).toBe(UUID);
    expect(extractCreatedId(null, "creado", BASE, path)).toBeNull();
  });
});
