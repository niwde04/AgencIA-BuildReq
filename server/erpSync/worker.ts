import type { CreatedRef, ErpSyncClient, ErpSyncResult } from "./client";
import { payloadHash } from "./hash";
import { compareRetentionTotal, diffSupplier } from "./mappers";
import {
  CircuitBreaker,
  confirmationCheckAt,
  decideAfterLookup,
  decideAfterSend,
  type ErpSyncDecision,
  type ErpSyncOperation,
  type ErpSyncOperationKind,
  type ErpSyncReview,
} from "./policy";
import type {
  CreditInput, NewInvoice, NewItem, NewSupplier, PaymentInput,
  ReconciliationInput, RetentionInput,
} from "./types";

export type BuildResult =
  | { kind: "ready"; body: unknown; lookupCode: string; expectedTotal?: string; review?: ErpSyncReview }
  | { kind: "waiting"; message: string; dependencies: Array<{
      kind: ErpSyncOperationKind; entityType: string; entityId: string;
    }> }
  | { kind: "invalid"; errors: string[] };

export type ErpSyncWorkerDeps = {
  client: ErpSyncClient;
  buildPayload(op: ErpSyncOperation): Promise<BuildResult>;
  markSendStarted(opId: number, at: Date): Promise<boolean>;
  saveDecision(opId: number, decision: ErpSyncDecision): Promise<boolean>;
  saveLink(entityType: string, entityId: string, remoteId: string): Promise<void>;
  enqueue(kind: ErpSyncOperationKind, entityType: string, entityId: string): Promise<void>;
  now(): Date;
  random(): number;
  breaker: CircuitBreaker;
  requireApproval?: boolean;
};

function lookup(
  client: ErpSyncClient, kind: ErpSyncOperationKind, code: string,
): Promise<ErpSyncResult<unknown>> {
  switch (kind) {
    case "supplier.upsert": return client.getSupplier(code);
    case "item.upsert": return client.getItem(code);
    case "invoice.create": return client.getInvoiceByCode(code);
    case "retention.create": return client.getRetentionByCode(code);
    case "credit_note.create": return client.getCreditNoteByCode(code);
    case "payment.create": return client.getPaymentByCode(code);
    case "reconciliation.create": return client.getReconciliationByReference(code);
  }
}

function lookupRef(result: ErpSyncResult<unknown>): ErpSyncResult<CreatedRef> {
  if (result.kind !== "ok") return result;
  const data = result.data;
  if (typeof data === "object" && data !== null && "id" in data && typeof data.id === "string") {
    return { ...result, data: { id: data.id } };
  }
  return { kind: "transient", status: 200, message: "Respuesta sin id." };
}

function create(
  client: ErpSyncClient, kind: ErpSyncOperationKind, body: unknown,
): Promise<ErpSyncResult<CreatedRef>> {
  // buildPayload garantiza el cuerpo correspondiente al tipo de operación.
  switch (kind) {
    case "supplier.upsert": return client.createSupplier(body as NewSupplier);
    case "item.upsert": return client.createItem(body as NewItem);
    case "invoice.create": return client.createInvoice(body as NewInvoice);
    case "retention.create": return client.createRetention(body as RetentionInput);
    case "credit_note.create": return client.createCreditNote(body as CreditInput);
    case "payment.create": return client.createPayment(body as PaymentInput);
    case "reconciliation.create": return client.createReconciliation(body as ReconciliationInput);
  }
}

export async function processOperation(
  op: ErpSyncOperation, deps: ErpSyncWorkerDeps,
): Promise<ErpSyncDecision | null> {
  const now = deps.now();
  if (!deps.breaker.canSend(now)) return null;

  const base: ErpSyncDecision = {
    status: op.status, attempts: op.attempts, nextRunAt: null,
    remoteId: op.remoteId, lastError: null, acceptedAt: op.acceptedAt,
    pauseConnection: false,
  };
  let lastKind: ErpSyncResult<unknown>["kind"] | null = null;
  const track = <T>(result: ErpSyncResult<T>): ErpSyncResult<T> => {
    lastKind = result.kind;
    return result;
  };
  const random = () => deps.random();
  const link = (id: string) => deps.saveLink(op.entityType, op.entityId, id);
  const isMaster = op.kind === "supplier.upsert" || op.kind === "item.upsert";

  async function send(body: unknown): Promise<ErpSyncDecision | null> {
    if (!await deps.markSendStarted(op.id, now)) return null;
    const result = track(await create(deps.client, op.kind, body));
    const decision = decideAfterSend(op, result, now, random);
    if (result.kind === "ok") {
      await link(result.data.id);
      if (isMaster) return { ...decision, status: "synced", nextRunAt: null };
    }
    return decision;
  }

  async function confirm(): Promise<ErpSyncDecision> {
    if (op.kind === "reconciliation.create") return { ...base, status: "synced" };
    if (op.kind === "supplier.upsert" || op.kind === "item.upsert") {
      return { ...base, status: "review", lastError: "El maestro no tiene consulta de confirmación financiera." };
    }
    const financialTypes = {
      "invoice.create": "invoice", "retention.create": "retention",
      "credit_note.create": "credit_note", "payment.create": "payment",
    } as const;
    const result = track(await deps.client.getFinancials(financialTypes[op.kind], op.remoteId!));
    if (result.kind === "ok") {
      if (op.kind === "retention.create") {
        const build = await deps.buildPayload(op);
        if (build.kind === "ready" && build.expectedTotal !== undefined) {
          const comparison = compareRetentionTotal(build.expectedTotal, result.data.booked_total);
          if (!comparison.matches) {
            return { ...base, status: "review",
              lastError: `SAP registró ${result.data.booked_total} y BuildReq calculó ${build.expectedTotal} (diferencia ${comparison.difference}).` };
          }
        }
      }
      return { ...base, status: "synced" };
    }
    const next = confirmationCheckAt(op.acceptedAt ?? now, now);
    return { ...base, status: next === null ? "review" : "accepted", nextRunAt: next,
      lastError: next === null ? "SAP no confirmó el documento en 24 horas." : null,
      pauseConnection: result.kind === "unauthorized" };
  }

  async function run(): Promise<ErpSyncDecision | null> {
    if (op.status === "accepted") return confirm();
    const build = await deps.buildPayload(op);
    if (build.kind === "invalid") {
      return { ...base, status: "blocked", lastError: build.errors.join(" ") };
    }
    if (build.kind === "waiting") {
      for (const dependency of build.dependencies) {
        await deps.enqueue(dependency.kind, dependency.entityType, dependency.entityId);
      }
      return { ...base, status: "waiting_dependency", lastError: build.message,
        nextRunAt: new Date(now.getTime() + 60_000) };
    }

    if (op.status === "uncertain") {
      const result = track(lookupRef(await lookup(deps.client, op.kind, build.lookupCode)));
      const decision = decideAfterLookup(op, result, now, random);
      if (result.kind === "ok") {
        await link(result.data.id);
        if (isMaster) return { ...decision, status: "synced", nextRunAt: null };
      }
      return decision;
    }

    if (deps.requireApproval === true) {
      const hash = payloadHash(build.body);
      if (op.approvedHash !== hash) {
        return {
          ...base,
          status: "awaiting_approval",
          nextRunAt: null,
          lastError: op.approvedHash
            ? "El documento cambió en BuildReq después de aprobarlo; revíselo de nuevo."
            : null,
          prepared: { body: build.body, hash, review: build.review ?? { warnings: [] } },
          clearApproval: Boolean(op.approvedHash),
          pauseConnection: false,
        };
      }
    }

    if (op.kind === "supplier.upsert") {
      const result = track(await deps.client.getSupplier(build.lookupCode));
      if (result.kind === "not_found") return send(build.body);
      if (result.kind !== "ok") return decideAfterSend(op, result, now, random);
      const differences = diffSupplier(build.body as NewSupplier, result.data);
      await link(result.data.id);
      return { ...base, status: differences.length ? "review" : "synced", remoteId: result.data.id,
        lastError: differences.length ? `Diferencias con ERP Sync: ${differences.join(", ")}.` : null };
    }

    if (op.kind === "item.upsert") {
      const result = track(await deps.client.getItem(build.lookupCode));
      if (result.kind === "not_found") return send(build.body);
      if (result.kind !== "ok") return decideAfterSend(op, result, now, random);
      const { description, is_active, sap_account_code } = build.body as NewItem;
      if (description !== result.data.description || is_active !== result.data.is_active ||
          sap_account_code !== result.data.sap_account_code) {
        const updated = track(await deps.client.updateItem(build.lookupCode, {
          description, is_active, sap_account_code,
        }));
        if (updated.kind !== "ok") return decideAfterSend(op, updated, now, random);
      }
      await link(result.data.id);
      return { ...base, status: "synced", remoteId: result.data.id };
    }

    return send(build.body);
  }

  function recordCircuitResult(kind: ErpSyncResult<unknown>["kind"] | null): void {
    switch (kind) {
      case "ok": case "not_found": case "rejected": case "conflict":
        deps.breaker.recordSuccess();
        break;
      case "transient": case "uncertain":
        deps.breaker.recordFailure(now);
        break;
    }
  }

  let decision: ErpSyncDecision | null;
  try {
    decision = await run();
  } finally {
    // Solo el último resultado determina la salud del circuito, incluso si se pierde la reserva.
    recordCircuitResult(lastKind);
  }
  if (decision === null) return null;
  return await deps.saveDecision(op.id, decision) ? decision : null;
}
