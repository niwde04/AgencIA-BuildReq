import { createErpSyncClient, readErpSyncConfig, type ErpSyncClient } from "./client";
import { CircuitBreaker, type ErpSyncDecision, type ErpSyncOperation } from "./policy";
import { createErpSyncStore, type ErpSyncStore } from "./store";
import { processOperation, type BuildResult, type ErpSyncWorkerDeps } from "./worker";

export const LEASE_MS = 120_000;

export type ErpSyncCycleInput = {
  store: ErpSyncStore;
  client: ErpSyncClient;
  buildPayload: (op: ErpSyncOperation) => Promise<BuildResult>;
  breaker: CircuitBreaker;
  now: () => Date;
  random: () => number;
  batchSize?: number;
  requireApproval?: boolean;
};

export async function runErpSyncCycle(
  input: ErpSyncCycleInput,
): Promise<{ processed: number; paused: boolean }> {
  const { store, now } = input;
  if (await store.isPaused()) return { processed: 0, paused: true };

  const claimed = await store.claimDue(input.batchSize ?? 5, LEASE_MS, now());
  let processed = 0;
  for (const { op, leaseToken } of claimed) {
    const deps: ErpSyncWorkerDeps = {
      client: input.client,
      requireApproval: input.requireApproval,
      buildPayload: input.buildPayload,
      breaker: input.breaker,
      now,
      random: input.random,
      markSendStarted: (id, at) => store.markSendStarted(id, leaseToken, at),
      saveDecision: (id, decision) => store.saveDecision(id, leaseToken, decision),
      saveLink: (entityType, entityId, remoteId) => store.saveLink(entityType, entityId, remoteId),
      enqueue: (kind, entityType, entityId) => store.enqueue(kind, entityType, entityId),
    };

    let decision: ErpSyncDecision | null;
    try {
      decision = await processOperation(op, deps);
    } catch (error) {
      const recovery: ErpSyncDecision = {
        status: op.status,
        attempts: op.attempts,
        remoteId: op.remoteId,
        acceptedAt: op.acceptedAt,
        nextRunAt: new Date(now().getTime() + 60_000),
        lastError: "Error interno al procesar: " + (error instanceof Error ? error.message : String(error)),
        pauseConnection: false,
      };
      try {
        await store.saveDecision(op.id, leaseToken, recovery);
      } catch {
        // Si falla la persistencia, la reserva vencerá y permitirá recuperar la operación.
      }
      continue;
    }

    if (decision === null) continue;
    processed += 1;
    if (decision.pauseConnection) {
      await store.pause(decision.lastError ?? "ERP Sync rechazó la clave.");
      return { processed, paused: true };
    }
  }
  return { processed, paused: false };
}

export function startErpSyncWorker(options: {
  buildPayload: (op: ErpSyncOperation) => Promise<BuildResult>;
  env?: Record<string, string | undefined>;
  store?: ErpSyncStore;
  intervalMs?: number;
  log?: (message: string) => void;
}): { stop(): void } | null {
  const config = readErpSyncConfig(options.env ?? process.env);
  if (!config.enabled) return null;

  const client = createErpSyncClient(config);
  const store = options.store ?? createErpSyncStore();
  const breaker = new CircuitBreaker();
  const log = options.log ?? console.warn;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await runErpSyncCycle({
        store,
        client,
        requireApproval: config.requireApproval ?? true,
        buildPayload: options.buildPayload,
        breaker,
        now: () => new Date(),
        random: Math.random,
      });
    } catch {
      // Los errores externos pueden contener credenciales; no se registra su contenido.
      log("No se pudo completar el ciclo de ERP Sync; se reintentará en el próximo intervalo.");
    } finally {
      running = false;
    }
  }, options.intervalMs ?? 5000);

  return { stop: () => clearInterval(timer) };
}
