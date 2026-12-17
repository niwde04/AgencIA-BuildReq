import { router, protectedProcedure } from "../_core/trpc";
import {
  closeKeyInput,
  closeSaveInput,
  closeApproveInput,
  closeReopenInput,
} from "../../shared/virtual-warehouse-close";
import * as operations from "../virtualWarehouseClose";

export const virtualWarehouseCloseRouter = router({
  options: protectedProcedure.query(({ ctx }) => operations.options(ctx.user)),
  detail: protectedProcedure
    .input(closeKeyInput)
    .query(({ ctx, input }) => operations.detail(ctx.user, input)),
  save: protectedProcedure
    .input(closeSaveInput)
    .mutation(({ ctx, input }) => operations.save(ctx.user, input)),
  approve: protectedProcedure
    .input(closeApproveInput)
    .mutation(({ ctx, input }) => operations.approve(ctx.user, input)),
  reopen: protectedProcedure
    .input(closeReopenInput)
    .mutation(({ ctx, input }) => operations.reopen(ctx.user, input)),
});
