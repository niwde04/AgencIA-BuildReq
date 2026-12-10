import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import * as admin from "../erpSync/admin";
import { readInvoiceClassificationPreview } from "../erpSync/loaders";
import { invoiceReadGuard } from "./invoices";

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

async function adminAction<T>(action: () => Promise<T | null>): Promise<T> {
  try {
    const result = await action();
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
}

const operationStatus = z.enum([
  "pending",
  "waiting_dependency",
  "blocked",
  "uncertain",
  "accepted",
  "synced",
  "review",
  "dead",
  "awaiting_approval",
  "cancelled",
  "fix_in_sap",
]);

const listInput = z.object({
  status: operationStatus.optional(),
  statuses: z.array(operationStatus).min(1).max(11).optional(),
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

  invoiceClassificationPreview: protectedProcedure
    .input(z.object({ invoiceId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      assertCanView(ctx.user);
      const preview = await readInvoiceClassificationPreview(input.invoiceId, invoiceReadGuard(ctx.user));
      if (!preview) throw new TRPCError({ code: "NOT_FOUND", message: "Factura no encontrada." });
      return preview;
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

  approve: protectedProcedure
    .input(
      z.object({ ids: z.array(z.number().int().positive()).min(1).max(100) })
    )
    .mutation(({ ctx, input }) => {
      assertCanManage(ctx.user);
      return adminAction(() =>
        admin.approveErpSyncOperations(input.ids, ctx.user.id)
      );
    }),

  cancel: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        reason: z.string().trim().min(5).max(500),
      })
    )
    .mutation(({ ctx, input }) => {
      assertCanManage(ctx.user);
      return adminAction(() =>
        admin.cancelErpSyncOperation(input.id, input.reason, ctx.user.id)
      );
    }),

  restore: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(({ ctx, input }) => {
      assertCanManage(ctx.user);
      return adminAction(() =>
        admin.restoreErpSyncOperation(input.id, ctx.user.id)
      );
    }),

  markFixInSap: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        note: z.string().trim().min(5).max(1000),
      })
    )
    .mutation(({ ctx, input }) => {
      assertCanManage(ctx.user);
      return adminAction(() =>
        admin.markErpSyncFixInSap(input.id, input.note, ctx.user.id)
      );
    }),

  resolveFixInSap: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        note: z.string().trim().min(3).max(1000),
      })
    )
    .mutation(({ ctx, input }) => {
      assertCanManage(ctx.user);
      return adminAction(() =>
        admin.resolveErpSyncFixInSap(input.id, input.note, ctx.user.id)
      );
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
