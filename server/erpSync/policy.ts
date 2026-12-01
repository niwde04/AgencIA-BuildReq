import type { CreatedRef, ErpSyncResult } from "./client";

export type ErpSyncOperationKind =
  | "supplier.upsert" | "item.upsert" | "invoice.create" | "retention.create"
  | "credit_note.create" | "payment.create" | "reconciliation.create";

export type ErpSyncOperationStatus =
  | "pending" | "waiting_dependency" | "blocked" | "uncertain"
  | "accepted" | "synced" | "review" | "dead"
  | "awaiting_approval" | "cancelled" | "fix_in_sap";

export type ErpSyncOperation = {
  id: number;
  kind: ErpSyncOperationKind;
  entityType: string;
  entityId: string;
  status: ErpSyncOperationStatus;
  attempts: number;
  remoteId: string | null;
  sendStartedAt: Date | null;
  acceptedAt: Date | null;
  createdAt: Date;
  approvedHash?: string | null;
};

export type ErpSyncReview = { brTotal?: string; sendTotal?: string; warnings: string[] };
export type ErpSyncPrepared = { body: unknown; hash: string; review: ErpSyncReview };

export type ErpSyncDecision = {
  status: ErpSyncOperationStatus;
  attempts: number;
  nextRunAt: Date | null;
  remoteId: string | null;
  lastError: string | null;
  acceptedAt: Date | null;
  pauseConnection: boolean;
  prepared?: ErpSyncPrepared;
  clearApproval?: boolean;
};

export const MAX_ATTEMPTS = 8;
export const RETRY_DELAYS_MS = [15_000, 60_000, 300_000, 900_000, 3_600_000, 10_800_000, 21_600_000];

export function retryDelayMs(attempts: number, random: () => number): number | null {
  if (attempts >= MAX_ATTEMPTS - 1) return null;
  return Math.round(RETRY_DELAYS_MS[attempts] * (0.8 + 0.4 * random()));
}

export function confirmationCheckAt(acceptedAt: Date, now: Date): Date | null {
  const elapsed = now.getTime() - acceptedAt.getTime();
  if (elapsed >= 24 * 3_600_000) return null;
  if (elapsed < 15_000) return new Date(acceptedAt.getTime() + 15_000);
  return new Date(now.getTime() + (elapsed < 30 * 60_000 ? 60_000 : 300_000));
}

function baseDecision(op: ErpSyncOperation): ErpSyncDecision {
  return {
    status: op.status,
    attempts: op.attempts,
    nextRunAt: null,
    remoteId: op.remoteId,
    lastError: null,
    acceptedAt: op.acceptedAt,
    pauseConnection: false,
  };
}

export function decideAfterSend(
  op: ErpSyncOperation,
  result: ErpSyncResult<CreatedRef>,
  now: Date,
  random: () => number,
): ErpSyncDecision {
  const base = baseDecision(op);
  const at = (ms: number) => new Date(now.getTime() + ms);
  switch (result.kind) {
    case "ok":
      return { ...base, status: "accepted", remoteId: result.data.id,
        acceptedAt: now, nextRunAt: at(15_000) };
    case "disabled":
      return { ...base, status: "pending", nextRunAt: at(300_000), lastError: result.message };
    case "rejected":
      return { ...base, status: "blocked", lastError: "ERP Sync rechazó los datos: " + result.message };
    case "not_found":
      return { ...base, status: "blocked",
        lastError: "ERP Sync no encontró una referencia del documento: " + result.message };
    case "conflict":
      return { ...base, status: "uncertain", nextRunAt: at(15_000),
        lastError: "ERP Sync indica que el documento ya existe: " + result.message };
    case "unauthorized":
      return { ...base, status: "pending", nextRunAt: at(300_000), pauseConnection: true,
        lastError: "ERP Sync rechazó la clave: " + result.message };
    case "rate_limited":
      return { ...base, status: "pending", nextRunAt: at((result.retryAfterSeconds ?? 60) * 1000),
        lastError: result.message };
    case "uncertain":
      return { ...base, status: "uncertain", attempts: op.attempts + 1, nextRunAt: at(60_000),
        lastError: "No se sabe si ERP Sync recibió el documento: " + result.message };
    case "transient": {
      const delay = retryDelayMs(op.attempts, random);
      return { ...base, status: delay === null ? "dead" : "pending", attempts: op.attempts + 1,
        nextRunAt: delay === null ? null : at(delay),
        lastError: delay === null ? "Se agotaron los reintentos: " + result.message : result.message };
    }
  }
}

export function decideAfterLookup(
  op: ErpSyncOperation,
  result: ErpSyncResult<{ id: string }>,
  now: Date,
  random: () => number,
): ErpSyncDecision {
  const base = baseDecision(op);
  const at = (ms: number) => new Date(now.getTime() + ms);
  switch (result.kind) {
    case "ok":
      return { ...base, status: "accepted", remoteId: result.data.id,
        acceptedAt: now, nextRunAt: at(15_000) };
    case "not_found": {
      const delay = retryDelayMs(op.attempts, random);
      return { ...base, status: delay === null ? "dead" : "pending", attempts: op.attempts + 1,
        nextRunAt: delay === null ? null : at(delay),
        lastError: delay === null
          ? "Se agotaron los reintentos: el documento no llegó a ERP Sync."
          : "El documento no llegó a ERP Sync; se reenviará." };
    }
    case "unauthorized":
      return { ...base, status: "uncertain", nextRunAt: at(300_000), pauseConnection: true,
        lastError: "ERP Sync rechazó la clave: " + result.message };
    default:
      return { ...base, status: "uncertain", nextRunAt: at(60_000),
        lastError: "No se pudo verificar el documento en ERP Sync: " + result.message };
  }
}

export class CircuitBreaker {
  private readonly threshold: number;
  private readonly openMs: number;
  private failures = 0;
  private openUntil: number | null = null;

  constructor(options: { threshold?: number; openMs?: number } = {}) {
    this.threshold = options.threshold ?? 5;
    this.openMs = options.openMs ?? 300_000;
  }

  canSend(now: Date): boolean {
    return this.openUntil === null || now.getTime() >= this.openUntil;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openUntil = null;
  }

  recordFailure(now: Date): void {
    this.failures += 1;
    // Se conserva el contador al vencer la apertura: un fallo en prueba reabre.
    if (this.failures >= this.threshold) this.openUntil = now.getTime() + this.openMs;
  }
}
