import { sql } from "drizzle-orm";
import { isForeignPurchasePilot } from "./foreignPilot";
import { invoiceRetentions } from "../../drizzle/schema";
import { readErpSyncConfig } from "./client";
import { enqueueErpSyncOperation } from "./store";

type Executor = Parameters<typeof enqueueErpSyncOperation>[0];

export async function captureAccountedInvoice(
  tx: Executor, invoiceId: number, env?: Record<string, string | undefined>,
): Promise<void> {
  if (!readErpSyncConfig(env ?? process.env).enabled) return;
  if (await isForeignPurchasePilot(tx,"invoice",invoiceId)) return;
  await enqueueErpSyncOperation(tx, "invoice.create", "invoice", String(invoiceId));
  // La existencia y el encolado se resuelven juntos en la misma transacción.
  await tx.execute(sql`
    INSERT INTO private.erp_sync_operations (kind, entity_type, entity_id)
    SELECT ${"retention.create"}, ${"invoice"}, ${String(invoiceId)}
    WHERE EXISTS (
      SELECT 1 FROM ${invoiceRetentions} WHERE ${invoiceRetentions.invoiceId} = ${invoiceId}
    )
    ON CONFLICT ON CONSTRAINT erp_sync_operations_identity_key DO NOTHING
  `);
}

export async function captureAccountedPayment(
  tx: Executor, paymentItemId: number, env?: Record<string, string | undefined>,
): Promise<void> {
  if (!readErpSyncConfig(env ?? process.env).enabled) return;
  if (await isForeignPurchasePilot(tx,"payment",paymentItemId)) return;
  await enqueueErpSyncOperation(tx, "payment.create", "payment", String(paymentItemId));
}
