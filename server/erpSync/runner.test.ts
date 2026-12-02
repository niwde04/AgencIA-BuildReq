import { afterEach, describe, expect, it, vi } from "vitest";
import type { ErpSyncClient } from "./client";
import { CircuitBreaker, type ErpSyncDecision, type ErpSyncOperation } from "./policy";
import { LEASE_MS, runErpSyncCycle, startErpSyncWorker } from "./runner";
import type { ClaimedOperation, ErpSyncStore } from "./store";
import type { BuildResult } from "./worker";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const REMOTE = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";

const op = (id: number, overrides: Partial<ErpSyncOperation> = {}): ErpSyncOperation => ({
  id,
  kind: "invoice.create",
  entityType: "invoice",
  entityId: String(id),
  status: "pending",
  attempts: 0,
  remoteId: null,
  sendStartedAt: null,
  acceptedAt: null,
  createdAt: NOW,
  ...overrides,
});

function fakeStore(claimed: ClaimedOperation[], paused = false) {
  const calls: string[] = [];
  const decisions: Array<{ id: number; token: string; decision: ErpSyncDecision }> = [];
  const store: ErpSyncStore = {
    isPaused: vi.fn(async () => paused),
    pause: vi.fn(async (reason: string) => {
      calls.push(`pause:${reason}`);
    }),
    resume: vi.fn(async () => undefined),
    claimDue: vi.fn(async () => claimed),
    markSendStarted: vi.fn(async (id: number, token: string) => {
      calls.push(`mark:${id}:${token}`);
      return true;
    }),
    saveDecision: vi.fn(async (id: number, token: string, decision: ErpSyncDecision) => {
      decisions.push({ id, token, decision });
      return true;
    }),
    getLink: vi.fn(async () => null),
    saveLink: vi.fn(async () => undefined),
    enqueue: vi.fn(async () => undefined),
  };
  return { store, calls, decisions };
}

function client(createInvoice: () => unknown): ErpSyncClient {
  return { createInvoice: vi.fn(async () => createInvoice()) } as unknown as ErpSyncClient;
}

const ready: BuildResult = { kind: "ready", body: { code: "FT" }, lookupCode: "FT" };

describe("runErpSyncCycle", () => {
  it("no reclama nada si la conexión está pausada", async () => {
    const { store } = fakeStore([], true);
    const r = await runErpSyncCycle({
      store,
      client: client(() => ({ kind: "ok", status: 201, data: { id: REMOTE } })),
      buildPayload: async () => ready,
      breaker: new CircuitBreaker(),
      now: () => NOW,
      random: () => 0.5,
    });
    expect(r).toEqual({ processed: 0, paused: true });
    expect(store.claimDue).not.toHaveBeenCalled();
  });

  it("reclama con la reserva de 120 s y procesa en orden usando el token de cada operación", async () => {
    const { store, calls, decisions } = fakeStore([
      { op: op(1), leaseToken: "t1" },
      { op: op(2), leaseToken: "t2" },
    ]);
    const r = await runErpSyncCycle({
      store,
      client: client(() => ({ kind: "ok", status: 201, data: { id: REMOTE } })),
      buildPayload: async () => ready,
      breaker: new CircuitBreaker(),
      now: () => NOW,
      random: () => 0.5,
      batchSize: 3,
    });
    expect(LEASE_MS).toBe(120_000);
    expect(store.claimDue).toHaveBeenCalledWith(3, 120_000, NOW);
    expect(calls).toEqual(["mark:1:t1", "mark:2:t2"]);
    expect(decisions.map(d => [d.id, d.token, d.decision.status])).toEqual([
      [1, "t1", "accepted"],
      [2, "t2", "accepted"],
    ]);
    expect(store.saveLink).toHaveBeenCalledWith("invoice", "1", REMOTE);
    expect(r).toEqual({ processed: 2, paused: false });
  });

  it("usa lote de 5 por defecto", async () => {
    const { store } = fakeStore([]);
    await runErpSyncCycle({
      store,
      client: client(() => null),
      buildPayload: async () => ready,
      breaker: new CircuitBreaker(),
      now: () => NOW,
      random: () => 0.5,
    });
    expect(store.claimDue).toHaveBeenCalledWith(5, 120_000, NOW);
  });

  it("una clave rechazada pausa la conexión y no procesa las siguientes", async () => {
    const { store, calls } = fakeStore([
      { op: op(1), leaseToken: "t1" },
      { op: op(2), leaseToken: "t2" },
    ]);
    const r = await runErpSyncCycle({
      store,
      client: client(() => ({ kind: "unauthorized", status: 401, message: "bad key" })),
      buildPayload: async () => ready,
      breaker: new CircuitBreaker(),
      now: () => NOW,
      random: () => 0.5,
    });
    expect(calls).toEqual(["mark:1:t1", "pause:ERP Sync rechazó la clave: bad key"]);
    expect(r).toEqual({ processed: 1, paused: true });
  });

  it("un error interno se registra en la operación y el ciclo sigue", async () => {
    const { store, decisions } = fakeStore([
      { op: op(1, { attempts: 2, status: "pending" }), leaseToken: "t1" },
      { op: op(2), leaseToken: "t2" },
    ]);
    let first = true;
    const r = await runErpSyncCycle({
      store,
      client: client(() => ({ kind: "ok", status: 201, data: { id: REMOTE } })),
      buildPayload: async () => {
        if (first) {
          first = false;
          throw new Error("consulta falló");
        }
        return ready;
      },
      breaker: new CircuitBreaker(),
      now: () => NOW,
      random: () => 0.5,
    });
    expect(decisions[0]).toEqual({
      id: 1,
      token: "t1",
      decision: {
        status: "pending",
        attempts: 2,
        nextRunAt: new Date(NOW.getTime() + 60_000),
        remoteId: null,
        lastError: "Error interno al procesar: consulta falló",
        acceptedAt: null,
        pauseConnection: false,
      },
    });
    expect(decisions[1].decision.status).toBe("accepted");
    expect(r).toEqual({ processed: 1, paused: false });
  });
});

describe("startErpSyncWorker", () => {
  afterEach(() => vi.useRealTimers());

  it("no arranca si la integración está apagada", () => {
    vi.useFakeTimers();
    const store = fakeStore([]).store;
    const w = startErpSyncWorker({ buildPayload: async () => ready, env: {}, store });
    expect(w).toBeNull();
    vi.advanceTimersByTime(60_000);
    expect(store.isPaused).not.toHaveBeenCalled();
  });

  it("corre ciclos con el intervalo y se detiene", async () => {
    vi.useFakeTimers();
    const { store } = fakeStore([]);
    const w = startErpSyncWorker({
      buildPayload: async () => ready,
      env: { ERP_SYNC_ENABLED: "true", ERP_SYNC_API_KEY: "k" },
      store,
      intervalMs: 1000,
      log: () => undefined,
    });
    expect(w).not.toBeNull();
    await vi.advanceTimersByTimeAsync(3000);
    expect((store.isPaused as ReturnType<typeof vi.fn>).mock.calls.length).toBe(3);
    w!.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect((store.isPaused as ReturnType<typeof vi.fn>).mock.calls.length).toBe(3);
  });

  it("no superpone ciclos si uno tarda", async () => {
    vi.useFakeTimers();
    const { store } = fakeStore([]);
    let release: () => void = () => undefined;
    (store.isPaused as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise<boolean>(resolve => (release = () => resolve(true)))
    );
    const w = startErpSyncWorker({
      buildPayload: async () => ready,
      env: { ERP_SYNC_ENABLED: "true", ERP_SYNC_API_KEY: "k" },
      store,
      intervalMs: 1000,
      log: () => undefined,
    });
    await vi.advanceTimersByTimeAsync(3500);
    expect((store.isPaused as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect((store.isPaused as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2);
    w!.stop();
  });
});
