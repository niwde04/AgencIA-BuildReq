import { z } from "zod";
import { router, protectedProcedure } from "../_core/trpc";
import {
  allocationInput,
  foreignOrderInput,
  foreignId,
  costTagInput,
  transitInput,
  shipmentInput,
  shipmentAction,
  consumptionInput,
  foreignPurchaseCapabilities,
} from "../../shared/foreign-purchases";
import * as operations from "../foreignPurchases";

const id = z.object({ id: foreignId });
const search = z.string().trim().max(120).optional();
const guard = operations.foreignResult;

export const foreignPurchasesRouter = router({
  capabilities: protectedProcedure.query(({ ctx }) =>
    foreignPurchaseCapabilities(ctx.user)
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
  shipment: protectedProcedure
    .input(id)
    .query(({ ctx, input }) =>
      guard(() => operations.getShipment(ctx.user, input.id))
    ),
  saveShipment: protectedProcedure
    .input(shipmentInput)
    .mutation(({ ctx, input }) =>
      guard(() => operations.saveShipment(ctx.user, input))
    ),
  transition: protectedProcedure
    .input(shipmentAction)
    .mutation(({ ctx, input }) =>
      guard(() => operations.transition(ctx.user, input))
    ),
  saveConsumption: protectedProcedure
    .input(consumptionInput)
    .mutation(({ ctx, input }) =>
      guard(() => operations.saveConsumption(ctx.user, input))
    ),
});
