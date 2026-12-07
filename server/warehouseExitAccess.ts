import { TRPCError } from "@trpc/server";
import type { WarehouseExit } from "../drizzle/schema";
import { canAccessProject, type ProjectScopedUser } from "./projectAccess";

export function canManageWarehouseExits(user: ProjectScopedUser) {
  return (
    user.role === "admin" ||
    user.buildreqRole === "jefe_bodega_central" ||
    user.buildreqRole === "administracion_central" ||
    user.buildreqRole === "bodeguero_proyecto"
  );
}

export function assertWarehouseExitProjectAccess(
  user: ProjectScopedUser,
  projectId: number
) {
  if (user.role === "admin" || user.buildreqRole !== "bodeguero_proyecto") {
    return;
  }
  if (!canAccessProject(user, projectId)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene acceso a salidas de bodega de otro proyecto",
    });
  }
}

export function assertWarehouseExitAttachmentsMutable(
  status: WarehouseExit["status"]
) {
  if (status === "anulada") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "La salida de bodega anulada no permite modificar adjuntos",
    });
  }
}
