import { describe, expect, it, vi } from "vitest";
import type { ErpSyncClient } from "./client";
import { CircuitBreaker, type ErpSyncDecision, type ErpSyncOperation } from "./policy";
import { processOperation, type BuildResult, type ErpSyncWorkerDeps } from "./worker";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const UUID = "3f2b8c1e-5a6d-4e7f-9a0b-1c2d3e4f5a6b";
const REMOTE = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";

const op = (overrides: Partial<ErpSyncOperation> = {}): ErpSyncOperation => ({
  id: 7,
  kind: "invoice.create",
  entityType: "invoice",
  entityId: "30",
  status: "pending",
  attempts: 0,
  remoteId: null,
  sendStartedAt: null,
  acceptedAt: null,
  createdAt: new Date("2026-12-01T11:00:00.000Z"),
  ...overrides,
});

function fakeClient(overrides: Partial<Record<keyof ErpSyncClient, unknown>> = {}) {
  const handler: ProxyHandler<Record<string, ReturnType<typeof vi.fn>>> = {
    get(target, prop: string) {
      if (!target[prop]) {
        const value = overrides[prop as keyof ErpSyncClient];
        target[prop] = vi.fn(async () => {
          if (value === undefined) throw new Error(`Llamada no esperada a ${prop}`);
          return typeof value === "function" ? (value as () => unknown)() : value;
        });
      }
      return target[prop];
    },
  };
  return new Proxy({}, handler) as unknown as ErpSyncClient & Record<string, ReturnType<typeof vi.fn>>;
}

function makeDeps(
  client: ErpSyncClient,
  build: BuildResult | (() => BuildResult),
  overrides: Partial<ErpSyncWorkerDeps> = {}
) {
  const order: string[] = [];
  const saved: ErpSyncDecision[] = [];
  const deps: ErpSyncWorkerDeps = {
    client,
    buildPayload: vi.fn(async () => (typeof build === "function" ? build() : build)),
    markSendStarted: vi.fn(async () => {
      order.push("markSendStarted");
      return true;
    }),
    saveDecision: vi.fn(async (_id: number, d: ErpSyncDecision) => {
      saved.push(d);
      return true;
    }),
    saveLink: vi.fn(async () => undefined),
    enqueue: vi.fn(async () => undefined),
    now: () => NOW,
    random: () => 0.5,
    breaker: new CircuitBreaker(),
    ...overrides,
  };
  return { deps, order, saved };
}

const readyInvoice: BuildResult = { kind: "ready", body: { code: "FT-30" }, lookupCode: "FT-30" };

describe("camino documento", () => {
  it("marca el inicio antes de crear, guarda el vínculo y la decisión aceptada", async () => {
    const client = fakeClient({ createInvoice: { kind: "ok", status: 201, data: { id: REMOTE } } });
    const { deps, saved } = makeDeps(client, readyInvoice);
    const order: string[] = [];
    (deps.markSendStarted as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      order.push("mark");
      return true;
    });
    (client.createInvoice as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      order.push("create");
      return { kind: "ok", status: 201, data: { id: REMOTE } };
    });
    const d = await processOperation(op(), deps);
    expect(order).toEqual(["mark", "create"]);
    expect(deps.markSendStarted).toHaveBeenCalledWith(7, NOW);
    expect(client.createInvoice).toHaveBeenCalledWith({ code: "FT-30" });
    expect(deps.saveLink).toHaveBeenCalledWith("invoice", "30", REMOTE);
    expect(d).toMatchObject({ status: "accepted", remoteId: REMOTE, nextRunAt: at(15_000) });
    expect(saved).toEqual([d]);
  });

  it("usa el método de creación de cada tipo", async () => {
    const cases: Array<[ErpSyncOperation["kind"], keyof ErpSyncClient]> = [
      ["retention.create", "createRetention"],
      ["credit_note.create", "createCreditNote"],
      ["payment.create", "createPayment"],
      ["reconciliation.create", "createReconciliation"],
    ];
    for (const [kind, method] of cases) {
      const client = fakeClient({ [method]: { kind: "ok", status: 201, data: { id: REMOTE } } });
      const { deps } = makeDeps(client, readyInvoice);
      await processOperation(op({ kind }), deps);
      expect(client[method]).toHaveBeenCalledTimes(1);
    }
  });

  it("si se pierde la reserva antes del POST, no llama a ERP Sync", async () => {
    const client = fakeClient();
    const { deps, saved } = makeDeps(client, readyInvoice, { markSendStarted: vi.fn(async () => false) });
    expect(await processOperation(op(), deps)).toBeNull();
    expect(saved).toEqual([]);
  });

  it("datos inválidos bloquean sin llamar al cliente", async () => {
    const client = fakeClient();
    const { deps } = makeDeps(client, { kind: "invalid", errors: ["Falta A.", "Falta B."] });
    const d = await processOperation(op(), deps);
    expect(d).toMatchObject({ status: "blocked", nextRunAt: null, lastError: "Falta A. Falta B." });
    expect(deps.markSendStarted).not.toHaveBeenCalled();
  });

  it("dependencias faltantes se encolan y la operación espera", async () => {
    const client = fakeClient();
    const { deps } = makeDeps(client, {
      kind: "waiting",
      message: "El proveedor todavía no está registrado en ERP Sync.",
      dependencies: [{ kind: "supplier.upsert", entityType: "supplier", entityId: "15" }],
    });
    const d = await processOperation(op(), deps);
    expect(deps.enqueue).toHaveBeenCalledWith("supplier.upsert", "supplier", "15");
    expect(d).toMatchObject({
      status: "waiting_dependency",
      nextRunAt: at(60_000),
      lastError: "El proveedor todavía no está registrado en ERP Sync.",
    });
  });

  it("con el circuito abierto no hace nada", async () => {
    const client = fakeClient();
    const breaker = new CircuitBreaker({ threshold: 1, openMs: 60_000 });
    breaker.recordFailure(NOW);
    const { deps, saved } = makeDeps(client, readyInvoice, { breaker });
    expect(await processOperation(op(), deps)).toBeNull();
    expect(deps.buildPayload).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it("un POST incierto cuenta como fallo técnico del circuito", async () => {
    const client = fakeClient({ createInvoice: { kind: "uncertain", status: 504, message: "timeout" } });
    const breaker = new CircuitBreaker({ threshold: 1, openMs: 60_000 });
    const { deps } = makeDeps(client, readyInvoice, { breaker });
    const d = await processOperation(op(), deps);
    expect(d).toMatchObject({ status: "uncertain", attempts: 1 });
    expect(breaker.canSend(NOW)).toBe(false);
    expect(deps.saveLink).not.toHaveBeenCalled();
  });

  it("si saveDecision pierde la reserva, devuelve null", async () => {
    const client = fakeClient({ createInvoice: { kind: "rejected", status: 400, message: "x" } });
    const { deps } = makeDeps(client, readyInvoice, { saveDecision: vi.fn(async () => false) });
    expect(await processOperation(op(), deps)).toBeNull();
  });
});

describe("camino verificación", () => {
  it("una incierta se busca por código y nunca se vuelve a crear", async () => {
    const client = fakeClient({ getInvoiceByCode: { kind: "ok", status: 200, data: { id: REMOTE, code: "FT-30" } } });
    const { deps } = makeDeps(client, readyInvoice);
    const d = await processOperation(op({ status: "uncertain", attempts: 1 }), deps);
    expect(client.getInvoiceByCode).toHaveBeenCalledWith("FT-30");
    expect(deps.markSendStarted).not.toHaveBeenCalled();
    expect(deps.saveLink).toHaveBeenCalledWith("invoice", "30", REMOTE);
    expect(d).toMatchObject({ status: "accepted", remoteId: REMOTE });
  });

  it("no encontrada vuelve a pendiente sin crear en este ciclo", async () => {
    const client = fakeClient({ getPaymentByCode: { kind: "not_found", status: 404, message: "" } });
    const { deps } = makeDeps(client, readyInvoice);
    const d = await processOperation(op({ kind: "payment.create", entityType: "payment", status: "uncertain", attempts: 1 }), deps);
    expect(d).toMatchObject({ status: "pending", attempts: 2 });
  });

  it("una conciliación se busca por referencia y una respuesta sin id es transitoria", async () => {
    const client = fakeClient({ getReconciliationByReference: { kind: "ok", status: 200, data: { foo: 1 } } });
    const { deps } = makeDeps(client, { kind: "ready", body: {}, lookupCode: "ANT-7" });
    const d = await processOperation(op({ kind: "reconciliation.create", status: "uncertain" }), deps);
    expect(client.getReconciliationByReference).toHaveBeenCalledWith("ANT-7");
    expect(d).toMatchObject({ status: "uncertain", lastError: "No se pudo verificar el documento en ERP Sync: Respuesta sin id." });
  });

  it("un maestro incierto encontrado queda sincronizado", async () => {
    const client = fakeClient({ getSupplier: { kind: "ok", status: 200, data: { id: REMOTE } } });
    const { deps } = makeDeps(client, { kind: "ready", body: {}, lookupCode: "PROV-1" });
    const d = await processOperation(op({ kind: "supplier.upsert", entityType: "supplier", entityId: "15", status: "uncertain" }), deps);
    expect(d).toMatchObject({ status: "synced", remoteId: REMOTE, nextRunAt: null });
  });
});

describe("camino confirmación", () => {
  const accepted = op({ status: "accepted", remoteId: REMOTE, acceptedAt: at(-20_000) });

  it("una factura confirmada por SAP queda sincronizada", async () => {
    const client = fakeClient({
      getFinancials: { kind: "ok", status: 200, data: { requested_total: "1150.00", booked_total: "1150.00", rounding_difference: "0.00", confirmed_at: "x" } },
    });
    const { deps } = makeDeps(client, readyInvoice);
    const d = await processOperation(accepted, deps);
    expect(client.getFinancials).toHaveBeenCalledWith("invoice", REMOTE);
    expect(d).toMatchObject({ status: "synced", nextRunAt: null, lastError: null });
  });

  it("sin confirmación sigue aceptada y consulta según el calendario", async () => {
    const client = fakeClient({ getFinancials: { kind: "not_found", status: 404, message: "" } });
    const { deps } = makeDeps(client, readyInvoice);
    const d = await processOperation(accepted, deps);
    expect(d).toMatchObject({ status: "accepted", nextRunAt: at(60_000) });
  });

  it("a las 24 horas pasa a revisión", async () => {
    const client = fakeClient({ getFinancials: { kind: "not_found", status: 404, message: "" } });
    const { deps } = makeDeps(client, readyInvoice);
    const d = await processOperation({ ...accepted, acceptedAt: at(-24 * 3_600_000) }, deps);
    expect(d).toMatchObject({ status: "review", nextRunAt: null, lastError: "SAP no confirmó el documento en 24 horas." });
  });

  it("una retención con monto distinto al de BR pasa a revisión", async () => {
    const client = fakeClient({
      getFinancials: { kind: "ok", status: 200, data: { requested_total: "184.00", booked_total: "184.00", rounding_difference: "0.00", confirmed_at: "x" } },
    });
    const { deps } = makeDeps(client, { kind: "ready", body: {}, lookupCode: "RT-1", expectedTotal: "160.00" });
    const d = await processOperation({ ...accepted, kind: "retention.create", entityType: "retention" }, deps);
    expect(client.getFinancials).toHaveBeenCalledWith("retention", REMOTE);
    expect(d).toMatchObject({
      status: "review",
      lastError: "SAP registró 184.00 y BuildReq calculó 160.00 (diferencia 24.00).",
    });
  });

  it("una conciliación aceptada se da por sincronizada", async () => {
    const client = fakeClient();
    const { deps } = makeDeps(client, readyInvoice);
    const d = await processOperation({ ...accepted, kind: "reconciliation.create" }, deps);
    expect(d).toMatchObject({ status: "synced", nextRunAt: null });
  });
});

describe("camino maestro", () => {
  const supplierBody = { code: "PROV-1", name: "Ferretería", is_active: true, is_local: true, federal_tax_id: "0801" };
  const supplierOp = op({ kind: "supplier.upsert", entityType: "supplier", entityId: "15" });

  it("crea el proveedor si no existe", async () => {
    const client = fakeClient({
      getSupplier: { kind: "not_found", status: 404, message: "" },
      createSupplier: { kind: "ok", status: 201, data: { id: REMOTE } },
    });
    const { deps } = makeDeps(client, { kind: "ready", body: supplierBody, lookupCode: "PROV-1" });
    const d = await processOperation(supplierOp, deps);
    expect(deps.markSendStarted).toHaveBeenCalled();
    expect(client.createSupplier).toHaveBeenCalledWith(supplierBody);
    expect(deps.saveLink).toHaveBeenCalledWith("supplier", "15", REMOTE);
    expect(d).toMatchObject({ status: "synced", remoteId: REMOTE, nextRunAt: null });
  });

  it("un proveedor existente igual se vincula sin actualizar", async () => {
    const client = fakeClient({ getSupplier: { kind: "ok", status: 200, data: { ...supplierBody, id: REMOTE, created_at: "x" } } });
    const { deps } = makeDeps(client, { kind: "ready", body: supplierBody, lookupCode: "PROV-1" });
    const d = await processOperation(supplierOp, deps);
    expect(d).toMatchObject({ status: "synced", remoteId: REMOTE });
    expect(deps.saveLink).toHaveBeenCalledWith("supplier", "15", REMOTE);
  });

  it("un proveedor con diferencias pasa a revisión y no se actualiza", async () => {
    const client = fakeClient({
      getSupplier: { kind: "ok", status: 200, data: { ...supplierBody, name: "Otro", is_local: false, id: REMOTE, created_at: "x" } },
    });
    const { deps } = makeDeps(client, { kind: "ready", body: supplierBody, lookupCode: "PROV-1" });
    const d = await processOperation(supplierOp, deps);
    expect(d).toMatchObject({ status: "review", remoteId: REMOTE, lastError: "Diferencias con ERP Sync: name, is_local." });
    expect(deps.markSendStarted).not.toHaveBeenCalled();
  });

  it("un ítem con diferencias se actualiza", async () => {
    const itemBody = { code: "07010201", description: "Retención ISR 1%", is_active: true, sap_account_code: "2105-01", invoice_eligible: true, credit_note_eligible: true };
    const client = fakeClient({
      getItem: { kind: "ok", status: 200, data: { ...itemBody, sap_account_code: "2105-99", id: REMOTE, created_at: "x" } },
      updateItem: { kind: "ok", status: 204, data: null },
    });
    const { deps } = makeDeps(client, { kind: "ready", body: itemBody, lookupCode: "07010201" });
    const d = await processOperation(op({ kind: "item.upsert", entityType: "financial_group", entityId: "07010201" }), deps);
    expect(client.updateItem).toHaveBeenCalledWith("07010201", {
      description: "Retención ISR 1%",
      is_active: true,
      sap_account_code: "2105-01",
    });
    expect(d).toMatchObject({ status: "synced", remoteId: REMOTE });
  });

  it("un ítem igual no se actualiza", async () => {
    const itemBody = { code: "01", description: "X", is_active: true, sap_account_code: "1", invoice_eligible: true, credit_note_eligible: true };
    const client = fakeClient({ getItem: { kind: "ok", status: 200, data: { ...itemBody, id: REMOTE, created_at: "x" } } });
    const { deps } = makeDeps(client, { kind: "ready", body: itemBody, lookupCode: "01" });
    const d = await processOperation(op({ kind: "item.upsert", entityType: "financial_group", entityId: "01" }), deps);
    expect(d).toMatchObject({ status: "synced" });
  });

  it("una falla temporal al buscar el maestro reintenta con espera", async () => {
    const client = fakeClient({ getSupplier: { kind: "transient", status: 503, message: "busy" } });
    const { deps } = makeDeps(client, { kind: "ready", body: supplierBody, lookupCode: "PROV-1" });
    const d = await processOperation(supplierOp, deps);
    expect(d).toMatchObject({ status: "pending", attempts: 1, nextRunAt: at(15_000), lastError: "busy" });
  });

  it("un maestro inválido se bloquea", async () => {
    const client = fakeClient();
    const { deps } = makeDeps(client, { kind: "invalid", errors: ["Falta indicar si el proveedor PROV-1 es local o extranjero."] });
    const d = await processOperation(supplierOp, deps);
    expect(d).toMatchObject({ status: "blocked", lastError: "Falta indicar si el proveedor PROV-1 es local o extranjero." });
  });
});

void UUID;
