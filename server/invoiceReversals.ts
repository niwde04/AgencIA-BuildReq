import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { assertContractualInvoiceReady } from "./contractualAdvances";
import { reopenInvoiceArticleCosts } from "./articleCostHistory";

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const migratedConnections = new WeakSet<Database>();

export async function hasInvoiceQualityReversal(database: Database) {
  if (migratedConnections.has(database)) return true;
  const result = await database.execute(sql`
    select to_regprocedure('private.invoice_quality_reversal_active(integer)') is not null as available
  `);
  const available = result.rows[0]?.available === true;
  // A migration committed after startup must become visible on the next request.
  if (available) migratedConnections.add(database);
  return available;
}

const errors: Record<
  string,
  {
    code: "FORBIDDEN" | "BAD_REQUEST" | "NOT_FOUND" | "CONFLICT";
    message: string;
  }
> = {
  BR001: {
    code: "FORBIDDEN",
    message: "Solo ed_barah@hotmail.com puede revertir facturas contabilizadas",
  },
  BR002: {
    code: "BAD_REQUEST",
    message: "Ingrese un motivo de reversión de entre 5 y 2000 caracteres",
  },
  BR003: { code: "NOT_FOUND", message: "Factura no encontrada" },
  BR004: {
    code: "CONFLICT",
    message: "La factura ya no está contabilizada; actualice la pantalla",
  },
  BR005: {
    code: "BAD_REQUEST",
    message:
      "La factura tiene pagos o reservas de Tesorería y no puede revertirse",
  },
  BR006: {
    code: "BAD_REQUEST",
    message:
      "La factura tiene anticipos aplicados o amortización contractual comprometida y no puede revertirse",
  },
  BR007: {
    code: "BAD_REQUEST",
    message: "La factura tiene notas activas y no puede revertirse",
  },
  BR008: {
    code: "BAD_REQUEST",
    message:
      "La factura tiene liberaciones de calidad activas y no puede revertirse",
  },
  BR009: {
    code: "BAD_REQUEST",
    message: "La factura tiene devoluciones activas y no puede revertirse",
  },
  BR010: {
    code: "BAD_REQUEST",
    message:
      "La corrección requiere una retención de calidad omitida y una amortización contractual íntegramente aplicada.",
  },
  BR011: {
    code: "CONFLICT",
    message:
      "Revise el estado de la factura y el importe de calidad antes de continuar con la corrección.",
  },
  BR012: {
    code: "FORBIDDEN",
    message:
      "No tiene permiso para corregir la retención de calidad de esta factura.",
  },
};

function throwReversalError(error: unknown, message: string): never {
  if (error instanceof TRPCError) throw error;
  let cause: any = error;
  while (cause?.cause) cause = cause.cause;
  if (errors[cause?.code])
    throw new TRPCError({ ...errors[cause.code], cause: error });
  console.error("[Invoice reversal]", message, { code: cause?.code });
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message, cause: error });
}

export async function revertInvoiceToTreasury(
  invoiceId: number,
  actorId: number,
  reason: string,
  scope: "standard" | "quality_only" = "standard"
) {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "No se pudo conectar para revertir la factura",
    });
  try {
    return await db.transaction(async tx => {
      const result = await tx.execute(
        scope === "quality_only"
          ? sql`select private.revert_accounted_invoice(${invoiceId},${actorId},${reason},'quality_only') as result`
          : sql`select private.revert_accounted_invoice(${invoiceId},${actorId},${reason}) as result`
      );
      if (scope === "quality_only") {
        // The reversal has locked the order, advances and invoice. Roll back
        // the opening if its frozen amortization cannot pass the next review.
        await assertContractualInvoiceReady(tx, invoiceId);
      }
      await reopenInvoiceArticleCosts(tx, invoiceId);
      return result.rows[0].result as {
        id: number;
        status: "pendiente_contabilizar";
        reversalId: number;
        voidedRetentionCount: number;
      };
    });
  } catch (error) {
    throwReversalError(
      error,
      "No se pudo revertir la factura. Actualice la pantalla e intente nuevamente"
    );
  }
}

export async function setReversalQualityAmount(
  invoiceId: number,
  actorId: number,
  amount: number
) {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "No se pudo conectar para registrar la retención de calidad",
    });
  try {
    await db.execute(
      sql`select private.set_invoice_quality_reversal_amount(${invoiceId}, ${actorId}, ${amount}::numeric)`
    );
    return { id: invoiceId };
  } catch (error) {
    throwReversalError(error, "No se pudo registrar la retención de calidad");
  }
}

export async function getInvoiceReversalHistory(invoiceId: number) {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "No se pudo consultar el historial de reversión",
    });
  const qualityFields = await hasInvoiceQualityReversal(db)
    ? sql`r.scope, (select c.amount::text from private.invoice_quality_corrections c
        where c.reversal_id=r.id order by c.id desc limit 1) as "qualityAmount"`
    : sql`'standard' as scope, null::text as "qualityAmount"`;
  const result = await db.execute(sql`
    select r.id,r.reason,${qualityFields},r."createdAt",u.name "actorName",
      r."invoiceSnapshot"->>'accountedAt' "originalAccountedAt",
      count(d.id)::int "voidedRetentionCount"
    from "invoiceAccountingReversals" r join users u on u.id=r."actorId"
    left join "retentionDocuments" d on d."reversalId"=r.id
    where r."invoiceId"=${invoiceId} group by r.id,u.name order by r.id desc limit 25
  `);
  return result.rows as {
    id: number;
    reason: string;
    scope: "standard" | "quality_only";
    qualityAmount: string | null;
    createdAt: Date;
    actorName: string | null;
    originalAccountedAt: string | null;
    voidedRetentionCount: number;
  }[];
}
