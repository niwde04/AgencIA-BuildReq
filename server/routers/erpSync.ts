import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import * as admin from "../erpSync/admin";

type User = { role?: string | null; buildreqRole?: string | null };

function assertCanView(user: User) {
  if (
    user.role !== "admin" &&
    !["contable", "financiero", "administracion_central"].includes(
      user.buildreqRole ?? ""
    )
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene permisos para ver la integración SAP.",
    });
  }
}

function assertCanManage(user: User) {
  if (user.role !== "admin" && user.buildreqRole !== "contable") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene permisos para gestionar la integración SAP.",
    });
  }
}

function assertCanControl(user: User) {
  if (user.role !== "admin") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Solo un administrador puede pausar o reanudar la integración SAP.",
    });
  }
}

const listInput = z.object({
  status: z
    .enum([
      "pending",
      "waiting_dependency",
      "blocked",
      "uncertain",
      "accepted",
      "synced",
      "review",
      "dead",
    ])
    .optional(),
  kind: z
    .enum([
      "supplier.upsert",
      "item.upsert",
      "invoice.create",
      "retention.create",
      "credit_note.create",
      "payment.create",
      "reconciliation.create",
    ])
    .optional(),
  search: z.string().trim().max(100).optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.union([z.literal(25), z.literal(50), z.literal(100)]).default(25),
});

export const erpSyncRouter = router({
  status: protectedProcedure.query(({ ctx }) => {
    assertCanView(ctx.user);
    return admin.getErpSyncStatus();
  }),

  list: protectedProcedure.input(listInput).query(({ ctx, input }) => {
    assertCanView(ctx.user);
    return admin.listErpSyncOperations(input);
  }),

  detail: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      assertCanView(ctx.user);
      const detail = await admin.getErpSyncOperationDetail(input.id);
      if (detail === null) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "La operación no existe.",
        });
      }
      return detail;
    }),

  revalidate: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      assertCanManage(ctx.user);
      try {
        const result = await admin.revalidateErpSyncOperation(input.id);
        if (result === null) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "La operación no existe.",
          });
        }
        return result;
      } catch (error) {
        if (error instanceof admin.ErpSyncAdminError) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: error.message,
            cause: error,
          });
        }
        throw error;
      }
    }),

  enqueueFinancialGroups: protectedProcedure.mutation(({ ctx }) => {
    assertCanManage(ctx.user);
    return admin.enqueueFinancialGroupItems();
  }),

  pause: protectedProcedure
    .input(z.object({ reason: z.string().trim().min(3).max(300) }))
    .mutation(({ ctx, input }) => {
      assertCanControl(ctx.user);
      return admin.pauseErpSync(`${input.reason} (usuario ${ctx.user.id})`);
    }),

  resume: protectedProcedure.mutation(({ ctx }) => {
    assertCanControl(ctx.user);
    return admin.resumeErpSync();
  }),
});
