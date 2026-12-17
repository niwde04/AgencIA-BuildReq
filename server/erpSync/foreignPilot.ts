import { sql, type SQL } from "drizzle-orm";

export const FOREIGN_PILOT_MESSAGE =
  "La distribución por proyecto está en piloto. El envío a SAP de sus facturas, retenciones y pagos requiere validar el mapeo contable y, para nacionalizaciones, el contrato de Precios de entrega.";
type Executor = { execute(query: SQL): Promise<unknown> };

async function exists(db: Executor, query: SQL) {
  const result = (await db.execute(query)) as { rows: { found: boolean }[] };
  return result.rows[0]?.found === true;
}
export async function isForeignPurchasePilot(
  db: Executor,
  kind: "invoice" | "payment",
  id: number
) {
  // Historical installations operate without these optional purchasing tables.
  const installed = await exists(
    db,
    sql`SELECT to_regclass('public."foreignShipmentReceipts"') IS NOT NULL AS found`
  );
  if (!installed) return false;
  const invoiceId =
    kind === "invoice"
      ? sql`${id}`
      : sql`(SELECT p."invoiceId" FROM public."treasuryPaymentItems" p WHERE p.id=${id})`;
  const advance =
    kind === "payment"
      ? sql`OR EXISTS (
    SELECT 1 FROM public."treasuryPaymentItems" p JOIN public."purchaseOrderAdvances" a ON a.id=p."purchaseOrderAdvanceId"
    JOIN public."foreignOrderPlans" plan ON plan."orderId"=a."purchaseOrderId"
    WHERE p.id=${id} AND plan."warehouseId" IS NOT NULL)`
      : sql.empty();
  const hasCostReviews = await exists(
    db,
    sql`SELECT to_regclass('public."virtualCostReviews"') IS NOT NULL AS found`
  );
  const reviewedInvoice = hasCostReviews
    ? sql` OR EXISTS(SELECT 1 FROM public."virtualCostReviews" reviewed WHERE reviewed."invoiceId"=i.id)`
    : sql.empty();
  return exists(
    db,
    sql`SELECT EXISTS(SELECT 1 FROM public.invoices i WHERE i.id=${invoiceId} AND
    (EXISTS(SELECT 1 FROM public."foreignShipmentReceipts" sr WHERE sr."receiptId"=i."receiptId")
     OR EXISTS(SELECT 1 FROM public."invoiceItems" ii JOIN public."foreignServiceAllocations" a ON a."invoiceItemId"=ii.id WHERE ii."invoiceId"=i.id)
     OR EXISTS(SELECT 1 FROM public."receiptItems" ri JOIN public."foreignReceiptAllocations" a ON a."receiptItemId"=ri.id WHERE ri."receiptId"=i."receiptId") ${reviewedInvoice}))
    ${advance} AS found`
  );
}
