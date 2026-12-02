import { describe, expect, it, vi } from "vitest";
import type { ErpSyncClient } from "./client";
import { readErpSyncConfig } from "./client";
import { canonicalJson, payloadHash } from "./hash";
import { CircuitBreaker, type ErpSyncDecision, type ErpSyncOperation } from "./policy";
import { processOperation, type BuildResult, type ErpSyncWorkerDeps } from "./worker";
import { assembleInvoiceBuild, assemblePaymentBuild, assembleRetentionBuild, assembleSupplierBuild } from "./assemble";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const REMOTE = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const SUP = "3f2b8c1e-5a6d-4e7f-9a0b-1c2d3e4f5a6b";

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
  createdAt: NOW,
  ...overrides,
});

function client(): ErpSyncClient & Record<string, ReturnType<typeof vi.fn>> {
  const fns: Record<string, ReturnType<typeof vi.fn>> = {};
  return new Proxy(fns, {
    get(target, prop: string) {
      target[prop] ??= vi.fn(async () => {
        if (prop === "createInvoice" || prop === "createSupplier") return { kind: "ok", status: 201, data: { id: REMOTE } };
        if (prop === "getSupplier") return { kind: "not_found", status: 404, message: "" };
        if (prop === "getInvoiceByCode") return { kind: "ok", status: 200, data: { id: REMOTE } };
        if (prop === "getFinancials") return { kind: "not_found", status: 404, message: "" };
        throw new Error(`no esperado: ${prop}`);
      });
      return target[prop];
    },
  }) as unknown as ErpSyncClient & Record<string, ReturnType<typeof vi.fn>>;
}

function deps(c: ErpSyncClient, build: BuildResult, requireApproval = true) {
  const saved: ErpSyncDecision[] = [];
  const d: ErpSyncWorkerDeps = {
    client: c,
    buildPayload: vi.fn(async () => build),
    markSendStarted: vi.fn(async () => true),
    saveDecision: vi.fn(async (_id, decision) => {
      saved.push(decision);
      return true;
    }),
    saveLink: vi.fn(async () => undefined),
    enqueue: vi.fn(async () => undefined),
    now: () => NOW,
    random: () => 0.5,
    breaker: new CircuitBreaker(),
    requireApproval,
  };
  return { d, saved };
}

const body = { code: "FT-30", lines: [{ item_code: "01", gross_total: "100.00" }] };
const ready: BuildResult = {
  kind: "ready",
  body,
  lookupCode: "FT-30",
  review: { brTotal: "100.00", sendTotal: "100.00", warnings: [] },
};

describe("huella del contenido", () => {
  it("no depende del orden de las claves y omite undefined", () => {
    expect(canonicalJson({ b: 2, a: { d: [1, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[1,{"y":2,"z":1}]},"b":2}');
    expect(payloadHash({ a: 1, b: 2 })).toBe(payloadHash({ b: 2, a: 1 }));
    expect(payloadHash({ a: 1 })).not.toBe(payloadHash({ a: 2 }));
    expect(payloadHash({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("configuración", () => {
  it("la aprobación está encendida por defecto", () => {
    expect(readErpSyncConfig({}).requireApproval).toBe(true);
    expect(readErpSyncConfig({ ERP_SYNC_REQUIRE_APPROVAL: "false" }).requireApproval).toBe(false);
  });
});

describe("parada de aprobación", () => {
  it("sin aprobación, deja el documento por aprobar con la copia exacta y no llama a ERP Sync", async () => {
    const c = client();
    const { d } = deps(c, ready);
    const decision = await processOperation(op(), d);
    expect(decision).toMatchObject({
      status: "awaiting_approval",
      nextRunAt: null,
      lastError: null,
      clearApproval: false,
      prepared: { body, hash: payloadHash(body), review: { brTotal: "100.00", sendTotal: "100.00", warnings: [] } },
    });
    expect(d.markSendStarted).not.toHaveBeenCalled();
    expect(c.createInvoice).not.toHaveBeenCalled();
  });

  it("con la aprobación del mismo contenido, envía", async () => {
    const c = client();
    const { d } = deps(c, ready);
    const decision = await processOperation(op({ approvedHash: payloadHash(body) }), d);
    expect(c.createInvoice).toHaveBeenCalledWith(body);
    expect(decision).toMatchObject({ status: "accepted", remoteId: REMOTE });
  });

  it("si el documento cambió después de aprobarlo, vuelve a por aprobar y borra la aprobación", async () => {
    const c = client();
    const { d } = deps(c, ready);
    const decision = await processOperation(op({ approvedHash: payloadHash({ otro: true }) }), d);
    expect(decision).toMatchObject({
      status: "awaiting_approval",
      clearApproval: true,
      lastError: "El documento cambió en BuildReq después de aprobarlo; revíselo de nuevo.",
    });
    expect(c.createInvoice).not.toHaveBeenCalled();
  });

  it("también detiene a los maestros antes de buscarlos en ERP Sync", async () => {
    const c = client();
    const supplier: BuildResult = { kind: "ready", body: { code: "PROV-1" }, lookupCode: "PROV-1" };
    const { d } = deps(c, supplier);
    const decision = await processOperation(op({ kind: "supplier.upsert", entityType: "supplier", entityId: "15" }), d);
    expect(decision).toMatchObject({ status: "awaiting_approval", prepared: { review: { warnings: [] } } });
    expect(c.getSupplier).not.toHaveBeenCalled();
  });

  it("no afecta la verificación de inciertos ni la confirmación", async () => {
    const c = client();
    const { d } = deps(c, ready);
    expect(await processOperation(op({ status: "uncertain" }), d)).toMatchObject({ status: "accepted" });
    expect(await processOperation(op({ status: "accepted", remoteId: REMOTE, acceptedAt: NOW }), d)).toMatchObject({ status: "accepted" });
  });

  it("los datos inválidos y las esperas siguen igual", async () => {
    const c = client();
    expect(await processOperation(op(), deps(c, { kind: "invalid", errors: ["Falta A."] }).d)).toMatchObject({ status: "blocked" });
  });

  it("sin requireApproval el comportamiento no cambia", async () => {
    const c = client();
    const { d } = deps(c, ready, false);
    expect(await processOperation(op(), d)).toMatchObject({ status: "accepted" });
  });
});

describe("datos para el último chequeo", () => {
  const supplier = { id: 15, supplierCode: "PROV-15", name: "Ferretería", rtn: "0801", isActive: true, isLocal: true };
  const links = (t: string, id: string) =>
    ({ "supplier:15": SUP, "financial_group:01": REMOTE, "invoice:30": REMOTE, "financial_group:07010201": REMOTE })[`${t}:${id}`] ?? null;
  const invoice = {
    id: 30, code: "FT-30", currency: "HNL", cancelled: false, supplier, projectCode: "P", total: "115.0000",
    postingDate: NOW, dueDate: NOW, isFiscalDocument: false,
    fiscal: { fiscalNumber: null, authorizationCode: null, rangeStart: null, rangeEnd: null, issuanceDeadline: null },
    lines: [
      { itemCode: "A", financialGroupCode: "01", financialGroupDescription: "X", taxCode: "isv_15", total: "57.5000" },
      { itemCode: "B", financialGroupCode: "01", financialGroupDescription: "X", taxCode: "isv_15", total: "57.5000" },
    ],
    taxErpCodes: { isv_15: "ISV15" },
  };

  it("la factura compara el total enviado con el de BR", () => {
    expect(assembleInvoiceBuild(invoice, links)).toMatchObject({
      kind: "ready",
      review: { brTotal: "115.00", sendTotal: "115.00", warnings: [] },
    });
    expect(assembleInvoiceBuild({ ...invoice, total: "120.0000" }, links)).toMatchObject({
      review: {
        brTotal: "120.00",
        sendTotal: "115.00",
        warnings: ["El total que se envía (L 115.00) no coincide con el total de la factura en BuildReq (L 120.00)."],
      },
    });
  });

  it("la retención advierte que ERP Sync calcula el monto", () => {
    const r = assembleRetentionBuild(
      {
        invoiceId: 30, code: "RT-1", cancelled: false, projectCode: "P", documentDate: NOW,
        fiscal: { fiscalNumber: null, authorizationCode: null, rangeStart: null, rangeEnd: null, issuanceDeadline: null },
        lines: [{ retentionCode: "RT01", percentage: "1.0000", amount: "160.0000" }],
        retentionGroups: { RT01: { code: "07010201", description: "Retención ISR 1%" } },
      },
      links
    );
    expect(r).toMatchObject({
      review: {
        brTotal: "160.00",
        sendTotal: "160.00",
        warnings: ["ERP Sync calcula el monto con el porcentaje; se comparará con L 160.00 cuando SAP lo confirme."],
      },
    });
  });

  it("pago y maestros llevan revisión sin advertencias", () => {
    const p = assemblePaymentBuild(
      {
        id: 42, code: "PAG-00000042", currency: "HNL", cancelled: false, supplier, projectCode: "P",
        postingDate: NOW, transferDate: NOW, bankReference: "T", transferAccount: "1101", total: "100.0000",
        allocations: [{ invoiceId: 30, amount: "100.0000" }],
      },
      links
    );
    expect(p).toMatchObject({ review: { brTotal: "100.00", sendTotal: "100.00", warnings: [] } });
    expect(assembleSupplierBuild(supplier)).toMatchObject({ review: { warnings: [] } });
  });
});
