import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "../_core/context";
import * as db from "../db";
import { appRouter } from "../routers";
import * as admin from "./admin";
import * as loaders from "./loaders";
import { revalidatedStatus } from "./admin";

const ctx = (buildreqRole: string | null, role = "user") =>
  ({
    user: { id: 9, role, buildreqRole, assignedProjectId: null, assignedProjectIds: [] },
    req: { headers: {} },
    res: {},
  }) as unknown as TrpcContext;
const caller = (buildreqRole: string | null, role = "user") => appRouter.createCaller(ctx(buildreqRole, role));

const status = {
  enabled: false,
  writesEnabled: false,
  paused: false,
  pausedReason: null,
  counts: { pending: 0, waiting_dependency: 0, blocked: 1, uncertain: 0, accepted: 0, synced: 0, review: 0, dead: 0 },
};

afterEach(() => vi.restoreAllMocks());

describe("permisos del router erpSync", () => {
  it("contable, financiero, administración central y admin pueden ver", async () => {
    const spy = vi.spyOn(admin, "getErpSyncStatus").mockResolvedValue(status);
    for (const [role, base] of [["contable", "user"], ["financiero", "user"], ["administracion_central", "user"], [null, "admin"]] as const) {
      await expect(caller(role, base).erpSync.status()).resolves.toEqual(status);
    }
    expect(spy).toHaveBeenCalledTimes(4);
  });

  it("la consulta local exige acceso a integración SAP y a la factura", async () => {
    const view = { currency: "HNL", groups: [], messages: [], pilot: false };
    const read = vi.spyOn(loaders, "readInvoiceClassificationPreview").mockImplementation(async (_id, assertAccess) => {
      assertAccess({ projectId: 7, status: "registrada" });
      return view;
    });
    for (const role of ["financiero", "bodeguero_proyecto", "administrador_proyecto"]) {
      await expect(caller(role).erpSync.invoiceClassificationPreview({ invoiceId: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(read).not.toHaveBeenCalled();
    await expect(caller("contable").erpSync.invoiceClassificationPreview({ invoiceId: 1 })).resolves.toEqual(view);
  });

  it("otros roles no pueden ver", async () => {
    const spy = vi.spyOn(admin, "getErpSyncStatus").mockResolvedValue(status);
    await expect(caller("ingeniero_residente").erpSync.status()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "No tiene permisos para ver la integración SAP.",
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it("solo contable y admin pueden revalidar o encolar grupos", async () => {
    vi.spyOn(admin, "revalidateErpSyncOperation").mockResolvedValue({ status: "pending" });
    const enqueue = vi.spyOn(admin, "enqueueFinancialGroupItems").mockResolvedValue({ enqueued: 3, skippedWithoutAccount: 2 });
    await expect(caller("contable").erpSync.revalidate({ id: 5 })).resolves.toEqual({ status: "pending" });
    await expect(caller(null, "admin").erpSync.enqueueFinancialGroups()).resolves.toEqual({ enqueued: 3, skippedWithoutAccount: 2 });
    await expect(caller("financiero").erpSync.revalidate({ id: 5 })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "No tiene permisos para gestionar la integración SAP.",
    });
    await expect(caller("administracion_central").erpSync.enqueueFinancialGroups()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("solo admin pausa y reanuda, y la razón registra al usuario", async () => {
    const pause = vi.spyOn(admin, "pauseErpSync").mockResolvedValue(undefined);
    const resume = vi.spyOn(admin, "resumeErpSync").mockResolvedValue(undefined);
    await expect(caller("contable").erpSync.pause({ reason: "Cierre de mes" })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Solo un administrador puede pausar o reanudar la integración SAP.",
    });
    await caller(null, "admin").erpSync.pause({ reason: "  Cierre de mes " });
    expect(pause).toHaveBeenCalledWith("Cierre de mes (usuario 9)");
    await caller(null, "admin").erpSync.resume();
    expect(resume).toHaveBeenCalledTimes(1);
  });
});

describe("procedimientos del router erpSync", () => {
  it("list valida el tamaño de página y aplica valores por defecto", async () => {
    const list = vi.spyOn(admin, "listErpSyncOperations").mockResolvedValue({ rows: [], total: 0 });
    await caller("contable").erpSync.list({ status: "blocked" });
    expect(list).toHaveBeenCalledWith({ status: "blocked", page: 1, pageSize: 25 });
    await expect(caller("contable").erpSync.list({ pageSize: 30 as 25 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("detail y revalidate devuelven NOT_FOUND si no existe", async () => {
    vi.spyOn(admin, "getErpSyncOperationDetail").mockResolvedValue(null);
    vi.spyOn(admin, "revalidateErpSyncOperation").mockResolvedValue(null);
    await expect(caller("contable").erpSync.detail({ id: 1 })).rejects.toMatchObject({ code: "NOT_FOUND", message: "La operación no existe." });
    await expect(caller("contable").erpSync.revalidate({ id: 1 })).rejects.toMatchObject({ code: "NOT_FOUND", message: "La operación no existe." });
  });

  it("revalidate convierte los errores de negocio en BAD_REQUEST", async () => {
    vi.spyOn(admin, "revalidateErpSyncOperation").mockRejectedValue(
      new admin.ErpSyncAdminError("Solo se pueden revalidar operaciones bloqueadas, en revisión, en espera o en cola muerta.")
    );
    await expect(caller("contable").erpSync.revalidate({ id: 1 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Solo se pueden revalidar operaciones bloqueadas, en revisión, en espera o en cola muerta.",
    });
  });

  it("pause exige una razón", async () => {
    await expect(caller(null, "admin").erpSync.pause({ reason: " a " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("revalidatedStatus", () => {
  const at = new Date("2026-12-01T12:00:00Z");
  it("nunca reenvía a ciegas lo que pudo haber llegado", () => {
    expect(revalidatedStatus({ kind: "supplier.upsert", remoteId: "x", sendStartedAt: at })).toBe("pending");
    expect(revalidatedStatus({ kind: "item.upsert", remoteId: null, sendStartedAt: null })).toBe("pending");
    expect(revalidatedStatus({ kind: "retention.create", remoteId: "x", sendStartedAt: at })).toBe("accepted");
    expect(revalidatedStatus({ kind: "invoice.create", remoteId: null, sendStartedAt: at })).toBe("uncertain");
    expect(revalidatedStatus({ kind: "payment.create", remoteId: null, sendStartedAt: null })).toBe("pending");
  });
});

describe("campos nuevos en routers existentes", () => {
  it("proveedores: isLocal llega a db al crear y actualizar", async () => {
    const create = vi.spyOn(db, "createSupplier").mockResolvedValue({ id: 1 } as never);
    const update = vi.spyOn(db, "updateSupplier").mockResolvedValue({ id: 1 } as never);
    await caller(null, "admin").suppliers.create({ supplierCode: "PROV-1", name: "Ferretería", isLocal: false } as never);
    expect(create.mock.calls[0][0]).toMatchObject({ isLocal: false });
    await caller(null, "admin").suppliers.update({ id: 1, isLocal: true } as never);
    expect(update.mock.calls[0][1]).toMatchObject({ isLocal: true });
    await caller(null, "admin").suppliers.update({ id: 1, name: "Otro" } as never);
    expect(update.mock.calls[1][1]).not.toHaveProperty("isLocal");
  });

  it("grupos financieros: sapAccountCode vacío se guarda como null", async () => {
    const create = vi.spyOn(db, "createFinancialGroup").mockResolvedValue({} as never);
    const update = vi.spyOn(db, "updateFinancialGroup").mockResolvedValue({} as never);
    const base = { financialGroupDescription: "Ret 1%", codN2: "0701", nivel2: "Impuestos", isActive: true };
    await caller(null, "admin").financialGroups.create({ ...base, financialGroupCode: "07010201", sapAccountCode: " 2105-01 " } as never);
    expect(create.mock.calls[0][0]).toMatchObject({ sapAccountCode: "2105-01" });
    await caller(null, "admin").financialGroups.update({ ...base, financialGroupCode: "07010201", sapAccountCode: "" } as never);
    expect(update.mock.calls[0][1]).toMatchObject({ sapAccountCode: null });
  });

});
