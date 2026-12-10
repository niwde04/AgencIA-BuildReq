import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { OrderFinancialClassification } from "../shared/order-financial-classification";

type LinePreview = {
  id: number;
  classification: OrderFinancialClassification;
  problem: string | null;
};

export async function getOrderFinancialPreview(
  db: Pick<NodePgDatabase, "execute">,
  orderId: number
) {
  const result = await db.execute<LinePreview>(sql`
    SELECT i.id, c.classification, c.problem
    FROM public."purchaseOrderItems" i
    JOIN public."purchaseOrders" o ON o.id = i."purchaseOrderId"
    CROSS JOIN LATERAL private.classify_purchase_article(
      private.purchase_line_project(o."projectId", i."materialRequestItemId", i."purchaseRequestItemId"),
      coalesce(nullif(i."currentSapItemCode", ''), i."originalSapItemCode"), false
    ) c
    WHERE o.id = ${orderId} AND i."financialClassification" IS NULL
  `);
  return new Map(result.rows.map(line => [line.id, line]));
}

/** Only the explicitly labeled validation exception is safe to show from the database. */
export function financialClassificationErrorMessage(
  error: unknown
): string | undefined {
  let cause = error;
  for (
    let depth = 0;
    cause && typeof cause === "object" && depth < 5;
    depth++
  ) {
    if (
      "constraint" in cause &&
      cause.constraint === "purchase_line_financial_destination" &&
      "message" in cause &&
      typeof cause.message === "string"
    )
      return cause.message;
    cause = "cause" in cause ? cause.cause : undefined;
  }
  return undefined;
}

export function purchaseOrderDecisionError(
  error: unknown,
  fallback: string
): string {
  const classificationError = financialClassificationErrorMessage(error);
  if (classificationError) return classificationError;
  if (error instanceof Error && !("cause" in error) && !("code" in error))
    return error.message;
  return fallback;
}
