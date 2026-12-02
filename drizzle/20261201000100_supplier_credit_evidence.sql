ALTER TYPE attachment_category ADD VALUE IF NOT EXISTS 'supplier_refund';
ALTER TABLE "treasuryPaymentItems"
  ADD COLUMN IF NOT EXISTS "supplierCreditApplied" numeric(14,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "cashAfterSupplierCredit" numeric(14,2);
