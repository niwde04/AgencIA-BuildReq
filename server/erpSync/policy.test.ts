import { describe, expect, it } from "vitest";
import {
  CircuitBreaker,
  MAX_ATTEMPTS,
  confirmationCheckAt,
  decideAfterLookup,
  decideAfterSend,
  retryDelayMs,
  type ErpSyncOperation,
} from "./policy";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const UUID = "3f2b8c1e-5a6d-4e7f-9a0b-1c2d3e4f5a6b";
const half = () => 0.5;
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

describe("retryDelayMs", () => {
  it("sigue la tabla con variación de ±20 %", () => {
    expect(MAX_ATTEMPTS).toBe(8);
    expect(retryDelayMs(0, half)).toBe(15000);
    expect(retryDelayMs(0, () => 0)).toBe(12000);
    expect(retryDelayMs(0, () => 1)).toBe(18000);
    expect(retryDelayMs(1, half)).toBe(60000);
    expect(retryDelayMs(6, () => 1)).toBe(25920000);
  });
  it("se agota al usar los 8 intentos", () => {
    expect(retryDelayMs(7, half)).toBeNull();
    expect(retryDelayMs(9, half)).toBeNull();
  });
});

describe("confirmationCheckAt", () => {
  it("15 s, luego cada minuto hasta 30 min, cada 5 min hasta 24 h y después nada", () => {
    expect(confirmationCheckAt(NOW, at(5_000))).toEqual(at(15_000));
    expect(confirmationCheckAt(NOW, at(20_000))).toEqual(at(80_000));
    expect(confirmationCheckAt(NOW, at(31 * 60_000))).toEqual(at(36 * 60_000));
    expect(confirmationCheckAt(NOW, at(24 * 3_600_000))).toBeNull();
  });
});

describe("decideAfterSend", () => {
  it("ok: aceptada, con id y hora", () => {
    expect(decideAfterSend(op({ attempts: 2 }), { kind: "ok", status: 201, data: { id: UUID } }, NOW, half)).toEqual({
      status: "accepted",
      attempts: 2,
      nextRunAt: at(15_000),
      remoteId: UUID,
      lastError: null,
      acceptedAt: NOW,
      pauseConnection: false,
    });
  });
  it("disabled: sigue pendiente sin gastar intentos", () => {
    expect(decideAfterSend(op(), { kind: "disabled", message: "apagado" }, NOW, half)).toMatchObject({
      status: "pending",
      attempts: 0,
      nextRunAt: at(300_000),
      lastError: "apagado",
    });
  });
  it("400 y 404 bloquean sin reintento", () => {
    expect(decideAfterSend(op(), { kind: "rejected", status: 400, message: "falta project" }, NOW, half)).toMatchObject({
      status: "blocked",
      nextRunAt: null,
      lastError: "ERP Sync rechazó los datos: falta project",
    });
    expect(decideAfterSend(op(), { kind: "not_found", status: 404, message: "supplier" }, NOW, half)).toMatchObject({
      status: "blocked",
      nextRunAt: null,
      lastError: "ERP Sync no encontró una referencia del documento: supplier",
    });
  });
  it("409 pasa a verificar por código", () => {
    expect(decideAfterSend(op(), { kind: "conflict", status: 409, message: "code" }, NOW, half)).toMatchObject({
      status: "uncertain",
      attempts: 0,
      nextRunAt: at(15_000),
      lastError: "ERP Sync indica que el documento ya existe: code",
    });
  });
  it("401 pausa la conexión sin gastar intentos", () => {
    expect(decideAfterSend(op({ attempts: 1 }), { kind: "unauthorized", status: 401, message: "key" }, NOW, half)).toEqual({
      status: "pending",
      attempts: 1,
      nextRunAt: at(300_000),
      remoteId: null,
      lastError: "ERP Sync rechazó la clave: key",
      acceptedAt: null,
      pauseConnection: true,
    });
  });
  it("429 respeta Retry-After o espera 60 s", () => {
    expect(
      decideAfterSend(op(), { kind: "rate_limited", status: 429, retryAfterSeconds: 30, message: "slow" }, NOW, half)
    ).toMatchObject({ status: "pending", attempts: 0, nextRunAt: at(30_000), lastError: "slow" });
    expect(
      decideAfterSend(op(), { kind: "rate_limited", status: 429, retryAfterSeconds: null, message: "slow" }, NOW, half)
    ).toMatchObject({ nextRunAt: at(60_000) });
  });
  it("incierto: suma un intento y verifica en 60 s, nunca reenvía", () => {
    expect(decideAfterSend(op({ attempts: 7 }), { kind: "uncertain", status: 504, message: "timeout" }, NOW, half)).toMatchObject({
      status: "uncertain",
      attempts: 8,
      nextRunAt: at(60_000),
      lastError: "No se sabe si ERP Sync recibió el documento: timeout",
    });
  });
  it("transient reintenta con espera y se agota en cola muerta", () => {
    expect(decideAfterSend(op({ attempts: 1 }), { kind: "transient", status: 503, message: "busy" }, NOW, half)).toMatchObject({
      status: "pending",
      attempts: 2,
      nextRunAt: at(60_000),
      lastError: "busy",
    });
    expect(decideAfterSend(op({ attempts: 7 }), { kind: "transient", status: 503, message: "busy" }, NOW, half)).toMatchObject({
      status: "dead",
      attempts: 8,
      nextRunAt: null,
      lastError: "Se agotaron los reintentos: busy",
    });
  });
});

describe("decideAfterLookup", () => {
  const uncertain = op({ status: "uncertain", attempts: 1, sendStartedAt: NOW });
  it("encontrado: aceptada con su id", () => {
    expect(decideAfterLookup(uncertain, { kind: "ok", status: 200, data: { id: UUID } }, NOW, half)).toEqual({
      status: "accepted",
      attempts: 1,
      nextRunAt: at(15_000),
      remoteId: UUID,
      lastError: null,
      acceptedAt: NOW,
      pauseConnection: false,
    });
  });
  it("no encontrado: se reenvía con espera porque el código es único", () => {
    expect(decideAfterLookup(uncertain, { kind: "not_found", status: 404, message: "" }, NOW, half)).toMatchObject({
      status: "pending",
      attempts: 2,
      nextRunAt: at(60_000),
      lastError: "El documento no llegó a ERP Sync; se reenviará.",
    });
    expect(
      decideAfterLookup({ ...uncertain, attempts: 7 }, { kind: "not_found", status: 404, message: "" }, NOW, half)
    ).toMatchObject({
      status: "dead",
      attempts: 8,
      nextRunAt: null,
      lastError: "Se agotaron los reintentos: el documento no llegó a ERP Sync.",
    });
  });
  it("clave rechazada: sigue incierta y pausa", () => {
    expect(decideAfterLookup(uncertain, { kind: "unauthorized", status: 403, message: "no" }, NOW, half)).toMatchObject({
      status: "uncertain",
      attempts: 1,
      nextRunAt: at(300_000),
      pauseConnection: true,
      lastError: "ERP Sync rechazó la clave: no",
    });
  });
  it("cualquier otra falla deja la operación incierta", () => {
    expect(decideAfterLookup(uncertain, { kind: "transient", status: 503, message: "busy" }, NOW, half)).toMatchObject({
      status: "uncertain",
      attempts: 1,
      nextRunAt: at(60_000),
      lastError: "No se pudo verificar el documento en ERP Sync: busy",
    });
  });
});

describe("CircuitBreaker", () => {
  it("se abre tras 5 fallos, prueba tras 5 min y se cierra con un éxito", () => {
    const b = new CircuitBreaker();
    for (let i = 0; i < 4; i++) b.recordFailure(NOW);
    expect(b.canSend(NOW)).toBe(true);
    b.recordFailure(NOW);
    expect(b.canSend(at(1_000))).toBe(false);
    expect(b.canSend(at(299_999))).toBe(false);
    expect(b.canSend(at(300_000))).toBe(true);
    b.recordFailure(at(300_000));
    expect(b.canSend(at(300_001))).toBe(false);
    expect(b.canSend(at(600_000))).toBe(true);
    b.recordSuccess();
    b.recordFailure(at(600_000));
    expect(b.canSend(at(600_001))).toBe(true);
  });
  it("un éxito reinicia el conteo", () => {
    const b = new CircuitBreaker({ threshold: 2, openMs: 1000 });
    b.recordFailure(NOW);
    b.recordSuccess();
    b.recordFailure(NOW);
    expect(b.canSend(NOW)).toBe(true);
    b.recordFailure(NOW);
    expect(b.canSend(NOW)).toBe(false);
    expect(b.canSend(at(1000))).toBe(true);
  });
});
