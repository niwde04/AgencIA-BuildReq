import type {
  CreditInput,
  DocumentFinancials,
  InvoiceDetail,
  InvoicePage,
  InvoiceStatus,
  ItemUpdate,
  ItemView,
  NewInvoice,
  NewItem,
  NewSupplier,
  PaymentInput,
  ReconciliationInput,
  RetentionInput,
  RetentionView,
  SenderLogPage,
  SupplierUpdate,
  SupplierView,
} from "./types";

export type ErpSyncConfig = {
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
  writesEnabled: boolean;
  requireApproval?: boolean;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
};

export function readErpSyncConfig(
  env: Record<string, string | undefined> = process.env,
): ErpSyncConfig {
  const enabled = env.ERP_SYNC_ENABLED === "true";
  const timeout = Number(env.ERP_SYNC_TIMEOUT_MS);
  return {
    baseUrl: (env.ERP_SYNC_BASE_URL ?? "http://192.168.10.82:3030")
      .trim().replace(/\/+$/, ""),
    apiKey: (env.ERP_SYNC_API_KEY ?? env.sap_api_key ?? "")
      .replace(/^[\s'"]+|[\s'"]+$/g, ""),
    enabled,
    writesEnabled: enabled && env.ERP_SYNC_WRITES_ENABLED === "true",
    requireApproval: env.ERP_SYNC_REQUIRE_APPROVAL !== "false",
    timeoutMs: Number.isInteger(timeout) && timeout > 0 ? timeout : 30000,
  };
}

export type ErpSyncResult<T> =
  | { kind: "ok"; status: number; data: T }
  | { kind: "not_found"; status: 404; message: string }
  | { kind: "rejected"; status: number; message: string }
  | { kind: "conflict"; status: 409; message: string }
  | { kind: "unauthorized"; status: number | null; message: string }
  | { kind: "rate_limited"; status: 429; retryAfterSeconds: number | null; message: string }
  | { kind: "transient"; status: number | null; message: string }
  | { kind: "uncertain"; status: number | null; message: string }
  | { kind: "disabled"; message: string };

export type CreatedRef = { id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function extractCreatedId(
  location: string | null,
  body: string,
  baseUrl: string,
  resourcePath: string,
): string | null {
  if (location) {
    try {
      const url = new URL(location, baseUrl);
      const id = url.pathname.split("/").at(-1) ?? "";
      if (url.origin === new URL(baseUrl).origin &&
          url.pathname.startsWith(`${resourcePath}/`) && UUID.test(id)) {
        return id.toLowerCase();
      }
    } catch {
      // Una ubicación inválida permite aún recuperar el UUID del cuerpo.
    }
  }
  const id = body.trim();
  return UUID.test(id) ? id.toLowerCase() : null;
}

export type ErpSyncClient = {
  getSupplier(code: string): Promise<ErpSyncResult<SupplierView>>;
  createSupplier(input: NewSupplier): Promise<ErpSyncResult<CreatedRef>>;
  updateSupplier(code: string, input: SupplierUpdate): Promise<ErpSyncResult<null>>;
  getItem(code: string): Promise<ErpSyncResult<ItemView>>;
  createItem(input: NewItem): Promise<ErpSyncResult<CreatedRef>>;
  updateItem(code: string, input: ItemUpdate): Promise<ErpSyncResult<null>>;
  createInvoice(input: NewInvoice): Promise<ErpSyncResult<CreatedRef>>;
  getInvoiceByCode(code: string): Promise<ErpSyncResult<InvoiceDetail>>;
  getInvoiceStatus(id: string): Promise<ErpSyncResult<InvoiceStatus>>;
  listInvoices(page: number, syncStatus?: string): Promise<ErpSyncResult<InvoicePage>>;
  createRetention(input: RetentionInput): Promise<ErpSyncResult<CreatedRef>>;
  getRetention(id: string): Promise<ErpSyncResult<RetentionView>>;
  getRetentionByCode(code: string): Promise<ErpSyncResult<RetentionView>>;
  createCreditNote(input: CreditInput): Promise<ErpSyncResult<CreatedRef>>;
  getCreditNoteByCode(code: string): Promise<ErpSyncResult<unknown>>;
  createPayment(input: PaymentInput): Promise<ErpSyncResult<CreatedRef>>;
  getPaymentByCode(code: string): Promise<ErpSyncResult<unknown>>;
  createReconciliation(input: ReconciliationInput): Promise<ErpSyncResult<CreatedRef>>;
  getReconciliationByReference(ref: string): Promise<ErpSyncResult<unknown>>;
  getFinancials(
    documentType: "invoice" | "payment" | "credit_note" | "retention",
    id: string,
  ): Promise<ErpSyncResult<DocumentFinancials>>;
  listLogs(filters: {
    page: number;
    objectType?: string;
    objectId?: string;
    eventType?: string;
  }): Promise<ErpSyncResult<SenderLogPage>>;
};

function validatePage(page: number): void {
  if (!Number.isInteger(page) || page < 1) {
    throw new RangeError("La página debe ser un entero mayor o igual a 1.");
  }
}

export function createErpSyncClient(config: ErpSyncConfig): ErpSyncClient {
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;
  const root = "/api/v1";
  const segment = encodeURIComponent;
  const byKey = (resource: string, value: string, key = "code") =>
    `${root}/${resource}/by-key?${new URLSearchParams({ key, value })}`;
  const message = (text: string, status: number | null): string => {
    let cleaned = text.trim() || `HTTP ${status}`;
    if (config.apiKey) cleaned = cleaned.split(config.apiKey).join("***");
    return cleaned.slice(0, 500);
  };

  async function request<T>(
    method: "GET" | "POST" | "PUT",
    path: string,
    input?: unknown,
  ): Promise<ErpSyncResult<T>> {
    const write = method !== "GET";
    if (write && (!config.enabled || !config.writesEnabled)) {
      return { kind: "disabled", message: message(
        "Las escrituras a ERP Sync están desactivadas (ERP_SYNC_WRITES_ENABLED).", null,
      ) };
    }
    if (config.apiKey === "") {
      return { kind: "unauthorized", status: null,
        message: "Falta la clave de ERP Sync (ERP_SYNC_API_KEY)." };
    }
    let status: number | null = null;
    try {
      const response = await fetchImpl(`${config.baseUrl}${path}`, {
        method,
        headers: {
          "X-Auth-Key": config.apiKey,
          Accept: write ? "application/json, text/plain" : "application/json",
          ...(write ? { "Content-Type": "application/json" } : {}),
        },
        ...(write ? { body: JSON.stringify(input) } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(config.timeoutMs),
      });
      status = response.status;
      const body = await response.text();
      if (!write && status === 200) {
        try {
          return { kind: "ok", status, data: JSON.parse(body) as T };
        } catch {
          return { kind: "transient", status,
            message: message("Respuesta ilegible de ERP Sync.", status) };
        }
      }
      // El contrato de cada método determina T; la clasificación HTTP es común.
      if (write && status === 204) {
        return { kind: "ok", status, data: null as T };
      }
      if (write && status === 201) {
        const resourcePath = method === "PUT" ? path.slice(0, path.lastIndexOf("/")) : path;
        const id = extractCreatedId(response.headers.get("Location"), body, config.baseUrl, resourcePath);
        return id
          ? { kind: "ok", status, data: { id } as T }
          : { kind: "uncertain", status,
              message: message("ERP Sync aceptó el envío pero no devolvió su identificador.", status) };
      }
      const errorMessage = message(body, status);
      switch (status) {
        case 401:
        case 403: return { kind: "unauthorized", status, message: errorMessage };
        case 404: return { kind: "not_found", status, message: errorMessage };
        case 409: return { kind: "conflict", status, message: errorMessage };
        case 429: {
          const header = response.headers.get("Retry-After");
          const seconds = header?.trim() ? Number(header) : NaN;
          return { kind: "rate_limited", status, message: errorMessage,
            retryAfterSeconds: Number.isInteger(seconds) && seconds >= 0 ? seconds : null };
        }
      }
      if (status >= 400 && status < 500) {
        return { kind: "rejected", status, message: errorMessage };
      }
      return {
        kind: write ? "uncertain" : "transient",
        status,
        message: status >= 300 && status < 400
          ? message("ERP Sync respondió con una redirección; no se sigue.", status)
          : errorMessage,
      };
    } catch (error) {
      return {
        kind: write ? "uncertain" : "transient",
        status,
        message: message(`No se pudo conectar con ERP Sync: ${
          error instanceof Error ? error.message : String(error)
        }`, status),
      };
    }
  }

  function get<T>(path: string): Promise<ErpSyncResult<T>> {
    return request<T>("GET", path);
  }

  function create(resource: string, input: unknown): Promise<ErpSyncResult<CreatedRef>> {
    return request<CreatedRef>("POST", `${root}/${resource}`, input);
  }

  function update(path: string, input: unknown): Promise<ErpSyncResult<null>> {
    return request<null>("PUT", path, input);
  }

  return {
    getSupplier: async code => get<SupplierView>(`${root}/suppliers/${segment(code)}`),
    createSupplier: async input => create("suppliers", input),
    updateSupplier: async (code, input) => update(`${root}/suppliers/${segment(code)}`, input),
    getItem: async code => get<ItemView>(`${root}/items/${segment(code)}`),
    createItem: async input => create("items", input),
    updateItem: async (code, input) => update(`${root}/items/${segment(code)}`, input),
    createInvoice: async input => create("invoices", input),
    getInvoiceByCode: async code => get<InvoiceDetail>(byKey("invoices", code)),
    getInvoiceStatus: async id => get<InvoiceStatus>(`${root}/invoices/${segment(id)}/status`),
    listInvoices: async (page, syncStatus) => {
      validatePage(page);
      const query = new URLSearchParams({ page: String(page) });
      if (syncStatus !== undefined) query.set("sync_status", syncStatus);
      return get<InvoicePage>(`${root}/invoices?${query}`);
    },
    createRetention: async input => create("retentions", input),
    getRetention: async id => get<RetentionView>(`${root}/retentions/${segment(id)}`),
    getRetentionByCode: async code => get<RetentionView>(byKey("retentions", code)),
    createCreditNote: async input => create("credit-notes", input),
    getCreditNoteByCode: async code => get<unknown>(byKey("credit-notes", code)),
    createPayment: async input => create("payments", input),
    getPaymentByCode: async code => get<unknown>(byKey("payments", code)),
    createReconciliation: async input => create("reconciliations", input),
    getReconciliationByReference: async ref =>
      get<unknown>(byKey("reconciliations", ref, "external_reference")),
    getFinancials: async (documentType, id) =>
      get<DocumentFinancials>(`${root}/financials/${segment(documentType)}/${segment(id)}`),
    listLogs: async filters => {
      validatePage(filters.page);
      const query = new URLSearchParams({ page: String(filters.page) });
      if (filters.objectType !== undefined) query.set("object_type", filters.objectType);
      if (filters.objectId !== undefined) query.set("object_id", filters.objectId);
      if (filters.eventType !== undefined) query.set("event_type", filters.eventType);
      return get<SenderLogPage>(`${root}/logs?${query}`);
    },
  };
}
