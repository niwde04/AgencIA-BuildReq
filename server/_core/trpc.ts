import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from '@shared/const';
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import * as db from "../db";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
});

export const router = t.router;
export const publicProcedure = t.procedure;

const requireUser = t.middleware(async opts => {
  const { ctx, next } = opts;

  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }

  const result = await next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
  if (!result.ok) {
    let cause: unknown = result.error;
    for (let depth = 0; cause instanceof Error && depth < 6; depth++) {
      if (
        "code" in cause && cause.code === "23514" &&
        "constraint" in cause && cause.constraint === "buildreq_document_supplier_active"
      ) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: cause.message,
        });
      }
      cause = cause.cause;
    }
  }
  return result;
});

export const protectedProcedure = t.procedure.use(requireUser);

const loadProcurementApprovalSettings = t.middleware(async opts => {
  await db.getProcurementApprovalSettings();
  return opts.next();
});

export const procurementProcedure = protectedProcedure.use(
  loadProcurementApprovalSettings
);

// Selection can fail on the last row of a batch if a supplier was disabled.
// Roll back all requisitions, quantity splits and orders created by the operation.
export const transactionalProcurementProcedure = procurementProcedure.use(({ next }) =>
  db.withProcurementTransaction(async () => {
    const result = await next();
    if (!result.ok) throw result.error;
    return result;
  })
);

export const adminProcedure = t.procedure.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;

    if (!ctx.user || ctx.user.role !== 'admin') {
      throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
    }

    return next({
      ctx: {
        ...ctx,
        user: ctx.user,
      },
    });
  }),
);
