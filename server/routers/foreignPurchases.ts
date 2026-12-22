import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { SUPPLIER_INVOICE_REQUIRED } from "../../shared/foreign-shipment-invoices";
import { router, protectedProcedure } from "../_core/trpc";
import {
  allocationInput,
  foreignOrderInput,
  foreignId,
  costTagInput,
  transitInput,
  shipmentInput,
  shipmentAction,
} from "../../shared/foreign-purchases";
import * as operations from "../foreignPurchases";

const id = z.object({ id: foreignId });
const search = z.string().trim().max(120).optional();
const guard = operations.foreignResult;

export const foreignPurchasesRouter = router({
  capabilities: protectedProcedure.query(({ ctx }) =>
    operations.getCapabilities(ctx.user)
  ),
  order: protectedProcedure
    .input(foreignOrderInput)
    .query(({ input, ctx }) =>
      guard(() => operations.getOrder(ctx.user, input.orderId))
    ),
  saveAllocations: protectedProcedure
    .input(allocationInput)
    .mutation(({ input, ctx }) =>
      guard(() => operations.saveAllocations(ctx.user, input))
    ),
  saveTransit: protectedProcedure
    .input(transitInput)
    .mutation(({ input, ctx }) =>
      guard(() => operations.saveTransit(ctx.user, input))
    ),
  eligibleReceipts: protectedProcedure
    .input(z.object({ search, orderId: foreignId.optional() }).optional())
    .query(({ ctx, input }) =>
      guard(() =>
        operations.eligibleReceipts(ctx.user, input?.search, input?.orderId)
      )
    ),
  tags: protectedProcedure.query(({ ctx }) =>
    guard(() => operations.getTags(ctx.user))
  ),
  saveTag: protectedProcedure
    .input(costTagInput)
    .mutation(({ ctx, input }) =>
      guard(() => operations.saveTag(ctx.user, input))
    ),
  list: protectedProcedure
    .input(
      z
        .object({
          search,
          page: z.number().int().min(1).max(100000).optional(),
        })
        .optional()
    )
    .query(({ ctx, input }) =>
      guard(() =>
        operations.listShipments(ctx.user, input?.search, input?.page)
      )
    ),
  pendingAccounting: protectedProcedure
    .input(
      z
        .object({
          search,
          page: z.number().int().min(1).max(100000).optional(),
          pageSize: z.number().int().min(1).max(100).optional(),
        })
        .optional()
    )
    .query(({ ctx, input }) =>
      guard(() => operations.pendingAccounting(ctx.user, input))
    ),
  shipment: protectedProcedure
    .input(id)
    .query(({ ctx, input }) =>
      guard(() => operations.getShipment(ctx.user, input.id))
    ),
  saveShipment: protectedProcedure
    .use(async ({ next }) => {
      const result = await next();
      if (!result.ok && result.error.cause instanceof z.ZodError) {
        const issue = result.error.cause.issues.find(
          issue => issue.path[0] === "invoices"
        );
        if (issue)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              issue.path.length === 1 && issue.code === "too_small"
                ? "Cada recepción del embarque debe tener una sola factura del proveedor."
                : SUPPLIER_INVOICE_REQUIRED,
          });
      }
      return result;
    })
    .input(shipmentInput)
    .mutation(({ ctx, input }) =>
      guard(() => operations.saveShipment(ctx.user, input))
    ),
  transition: protectedProcedure
    .input(shipmentAction)
    .mutation(({ ctx, input }) =>
      guard(() => operations.transition(ctx.user, input))
    ),
});
