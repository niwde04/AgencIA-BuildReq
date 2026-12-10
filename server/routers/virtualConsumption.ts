import { z } from "zod";
import { router, protectedProcedure } from "../_core/trpc";
import { foreignId } from "../../shared/foreign-purchases";
import { foreignResult } from "../foreignPurchases";
import {
  listInvoices,
  availability,
  invoiceDetail,
  applyInvoiceReview,
  reviewInput,
  listInput,
} from "../virtualInvoiceConsumption";

const byId = z.object({ id: foreignId });
export const virtualConsumptionRouter = router({
  list: protectedProcedure
    .input(listInput.optional())
    .query(({ ctx, input }) =>
      foreignResult(() => listInvoices(ctx.user, input))
    ),
  availability: protectedProcedure
    .input(byId)
    .query(({ ctx, input }) =>
      foreignResult(() => availability(ctx.user, input.id))
    ),
  detail: protectedProcedure
    .input(byId)
    .query(({ ctx, input }) =>
      foreignResult(() => invoiceDetail(ctx.user, input.id))
    ),
  changeReview: protectedProcedure
    .input(reviewInput)
    .mutation(({ ctx, input }) =>
      foreignResult(() => applyInvoiceReview(ctx.user, input))
    ),
});
