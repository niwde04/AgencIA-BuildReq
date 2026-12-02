import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "../_core/context";
import { appRouter } from "../routers";
import * as admin from "./admin";
import { cancelBlockReason, fixInSapBlockReason } from "./admin";

const ctx = (buildreqRole: string | null, role = "user") =>
  ({
    user: { id: 9, role, buildreqRole, assignedProjectId: null, assignedProjectIds: [] },
    req: { headers: {} },
    res: {},
  }) as unknown as TrpcContext;
const caller = (buildreqRole: string | null, role = "user") => appRouter.createCaller(ctx(buildreqRole, role));
const UUID = "3f2b8c1e-5a6d-4e7f-9a0b-1c2d3e4f5a6b";

afterEach(() => vi.restoreAllMocks());

describe("cuándo se puede anular", () => {
  it("solo antes de llegar a ERP Sync", () => {
    for (const status of ["awaiting_approval", "pending", "waiting_dependency", "blocked", "dead"]) {
      expect(cancelBlockReason({ status, remoteId: null })).toBeNull();
    }
    expect(cancelBlockReason({ status: "review", remoteId: UUID })).toBe(
      "La operación ya llegó a ERP Sync; márquela como «Corregir en SAP»."
    );
    expect(cancelBlockReason({ status: "pending", remoteId: UUID })).toBe(
      "La operación ya llegó a ERP Sync; márquela como «Corregir en SAP»."
    );
    expect(cancelBlockReason({ status: "uncertain", remoteId: null })).toBe(
      "La operación pudo haber llegado a ERP Sync; espere a que se verifique."
    );
    expect(cancelBlockReason({ status: "cancelled", remoteId: null })).toBe("La operación ya está anulada.");
    expect(cancelBlockReason({ status: "synced", remoteId: null })).toBe(
      "Esta operación no se puede anular en su estado actual."
    );
  });

  it("«Corregir en SAP» solo para lo que ya llegó", () => {
    for (const status of ["accepted", "synced", "review"]) {
      expect(fixInSapBlockReason({ status, remoteId: UUID })).toBeNull();
    }
    expect(fixInSapBlockReason({ status: "fix_in_sap", remoteId: UUID })).toBe(
      "La operación ya está marcada para corregir en SAP."
    );
    expect(fixInSapBlockReason({ status: "awaiting_approval", remoteId: null })).toBe(
      "Solo se pueden marcar operaciones que ya llegaron a ERP Sync."
    );
    expect(fixInSapBlockReason({ status: "blocked", remoteId: UUID })).toBe(
      "Solo se pueden marcar operaciones que ya llegaron a ERP Sync."
    );
  });
});

describe("acciones de supervisión en el router", () => {
  it("aprobar en lote registra al usuario", async () => {
    const approve = vi
      .spyOn(admin, "approveErpSyncOperations")
      .mockResolvedValue({ approved: [1, 2], skipped: [{ id: 3, reason: "Solo se pueden aprobar operaciones por aprobar." }] });
    await expect(caller("contable").erpSync.approve({ ids: [1, 2, 3] })).resolves.toEqual({
      approved: [1, 2],
      skipped: [{ id: 3, reason: "Solo se pueden aprobar operaciones por aprobar." }],
    });
    expect(approve).toHaveBeenCalledWith([1, 2, 3], 9);
    await expect(caller("contable").erpSync.approve({ ids: [] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("anular exige motivo y convierte los rechazos en BAD_REQUEST", async () => {
    const cancel = vi.spyOn(admin, "cancelErpSyncOperation").mockResolvedValue({ status: "cancelled" });
    await caller(null, "admin").erpSync.cancel({ id: 4, reason: "  Factura duplicada  " });
    expect(cancel).toHaveBeenCalledWith(4, "Factura duplicada", 9);
    await expect(caller("contable").erpSync.cancel({ id: 4, reason: "mal" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    cancel.mockRejectedValueOnce(new admin.ErpSyncAdminError("La operación ya llegó a ERP Sync; márquela como «Corregir en SAP»."));
    await expect(caller("contable").erpSync.cancel({ id: 4, reason: "Monto equivocado" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "La operación ya llegó a ERP Sync; márquela como «Corregir en SAP».",
    });
    cancel.mockResolvedValueOnce(null);
    await expect(caller("contable").erpSync.cancel({ id: 99, reason: "Monto equivocado" })).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "La operación no existe.",
    });
  });

  it("restaurar, marcar y resolver delegan con el usuario", async () => {
    const restore = vi.spyOn(admin, "restoreErpSyncOperation").mockResolvedValue({ status: "pending" });
    const mark = vi.spyOn(admin, "markErpSyncFixInSap").mockResolvedValue({ status: "fix_in_sap" });
    const resolve = vi.spyOn(admin, "resolveErpSyncFixInSap").mockResolvedValue({ status: "synced" });
    await caller("contable").erpSync.restore({ id: 5 });
    expect(restore).toHaveBeenCalledWith(5, 9);
    await caller("contable").erpSync.markFixInSap({ id: 6, note: "Proyecto equivocado" });
    expect(mark).toHaveBeenCalledWith(6, "Proyecto equivocado", 9);
    await expect(caller("contable").erpSync.markFixInSap({ id: 6, note: "x" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await caller("contable").erpSync.resolveFixInSap({ id: 6, note: "Reversado por Fabricio" });
    expect(resolve).toHaveBeenCalledWith(6, "Reversado por Fabricio", 9);
  });

  it("financiero y administración central solo ven: no aprueban ni anulan", async () => {
    const approve = vi.spyOn(admin, "approveErpSyncOperations").mockResolvedValue({ approved: [], skipped: [] });
    const cancel = vi.spyOn(admin, "cancelErpSyncOperation").mockResolvedValue({ status: "cancelled" });
    for (const role of ["financiero", "administracion_central"]) {
      await expect(caller(role).erpSync.approve({ ids: [1] })).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "No tiene permisos para gestionar la integración SAP.",
      });
      await expect(caller(role).erpSync.cancel({ id: 1, reason: "Motivo válido" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(approve).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it("el listado acepta los estados nuevos", async () => {
    const list = vi.spyOn(admin, "listErpSyncOperations").mockResolvedValue({ rows: [], total: 0 });
    for (const status of ["awaiting_approval", "cancelled", "fix_in_sap"] as const) {
      await caller("financiero").erpSync.list({ status });
    }
    expect(list).toHaveBeenCalledTimes(3);
    await caller("financiero").erpSync.list({ statuses: ["blocked", "dead", "review", "uncertain"] });
    expect(list).toHaveBeenLastCalledWith({ statuses: ["blocked", "dead", "review", "uncertain"], page: 1, pageSize: 25 });
    await expect(caller("financiero").erpSync.list({ statuses: [] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("migración con aprobación", () => {
  const migration = readFileSync(new URL("../../drizzle/20261201000000_erp_sync.sql", import.meta.url), "utf8");
  it("agrega estados y columnas de aprobación, anulación y corrección", () => {
    for (const status of ["awaiting_approval", "cancelled", "fix_in_sap"]) expect(migration).toContain(`'${status}'`);
    for (const column of [
      "prepared_payload jsonb", "prepared_hash text", "prepared_review jsonb", "prepared_at timestamptz",
      "approved_hash text", "approved_by integer", "approved_at timestamptz",
      "cancelled_by integer", "cancelled_at timestamptz", "cancel_reason text",
      "fix_note text", "fix_marked_by integer", "fix_marked_at timestamptz",
      "actor_id integer", "note text",
    ]) {
      expect(migration.toLowerCase()).toContain(column);
    }
  });
});
