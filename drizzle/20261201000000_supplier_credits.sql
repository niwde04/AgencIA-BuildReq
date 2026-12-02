BEGIN;

ALTER TABLE "financialNotes" ADD COLUMN IF NOT EXISTS "supplierCreditEnabled" boolean NOT NULL DEFAULT false;
ALTER TABLE "financialNotes" ADD COLUMN IF NOT EXISTS "originAppliedAmount" numeric(14,4);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fn_supplier_credit_mode' AND conrelid='"financialNotes"'::regclass) THEN
    ALTER TABLE "financialNotes" ADD CONSTRAINT fn_supplier_credit_mode CHECK (
      (NOT "supplierCreditEnabled" AND "originAppliedAmount" IS NULL) OR
      ("supplierCreditEnabled" AND type='credit' AND origin<>'retentions' AND
        ("originAppliedAmount" IS NULL OR ("originAppliedAmount" >= 0 AND "originAppliedAmount" <= total)) AND
        (status<>'registrada' OR (origin='supplier_return' AND "originAppliedAmount" IS NOT NULL)))
    );
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "supplierCreditMovements" (
  id serial PRIMARY KEY,
  "noteId" integer NOT NULL REFERENCES "financialNotes"(id) ON DELETE RESTRICT,
  "invoiceId" integer REFERENCES invoices(id) ON DELETE RESTRICT,
  kind varchar(16) NOT NULL,
  status varchar(16) NOT NULL CONSTRAINT scm_valid_status CHECK (status IN ('pending','confirmed','rejected','reversed')),
  amount numeric(14,4) NOT NULL CONSTRAINT scm_positive_amount CHECK (amount > 0),
  "bankAmount" numeric(14,2),
  "roundingAdjustment" numeric(5,4) NOT NULL DEFAULT 0,
  "receivedDate" date,
  reference varchar(200),
  "attachmentId" integer REFERENCES attachments(id) ON DELETE RESTRICT,
  "requestKey" varchar(100) NOT NULL UNIQUE,
  "createdById" integer NOT NULL REFERENCES users(id),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "decidedById" integer REFERENCES users(id),
  "decidedAt" timestamptz,
  "decisionReason" text,
  "reversedById" integer REFERENCES users(id),
  "reversedAt" timestamptz,
  "reversalReason" text,
  CONSTRAINT scm_kind_fields CHECK ((kind='application' AND "invoiceId" IS NOT NULL AND status IN ('confirmed','reversed') AND
          "bankAmount" IS NULL AND "roundingAdjustment"=0 AND "receivedDate" IS NULL AND reference IS NULL AND "attachmentId" IS NULL)
     OR (kind='refund' AND "invoiceId" IS NULL AND "bankAmount" IS NOT NULL AND "bankAmount">0 AND
         "receivedDate" IS NOT NULL AND reference IS NOT NULL AND length(trim(reference))>0 AND "attachmentId" IS NOT NULL AND
         amount="bankAmount"+"roundingAdjustment" AND abs("roundingAdjustment")<=0.005 AND round(amount,2)="bankAmount")),
  CONSTRAINT scm_decision_fields CHECK ((status='pending')=("decidedAt" IS NULL) AND ("decidedAt" IS NULL)=("decidedById" IS NULL)),
  CONSTRAINT scm_rejection_reason CHECK (status<>'rejected' OR length(trim(coalesce("decisionReason",'')))>=5),
  CONSTRAINT scm_reversal_fields CHECK ((status='reversed')=("reversedAt" IS NOT NULL) AND ("reversedAt" IS NULL)=("reversedById" IS NULL)
    AND (status<>'reversed' OR length(trim(coalesce("reversalReason",'')))>=5))
);
CREATE INDEX IF NOT EXISTS scm_note_status_idx ON "supplierCreditMovements"("noteId",status);
CREATE INDEX IF NOT EXISTS scm_invoice_status_idx ON "supplierCreditMovements"("invoiceId",status);
CREATE UNIQUE INDEX IF NOT EXISTS scm_active_evidence_unique ON "supplierCreditMovements"("attachmentId") WHERE status IN ('pending','confirmed');
CREATE UNIQUE INDEX IF NOT EXISTS scm_active_deposit_unique ON "supplierCreditMovements"
  ("noteId","receivedDate",upper(trim(regexp_replace(reference,'[[:space:]]+',' ','g'))))
  WHERE kind='refund' AND status IN ('pending','confirmed');
CREATE INDEX IF NOT EXISTS fn_posted_supplier_credit_idx ON "financialNotes"("supplierId",currency,id)
  WHERE "supplierCreditEnabled" AND status='registrada' AND "deletedAt" IS NULL;
ALTER TABLE "supplierCreditMovements" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "supplierCreditMovements" FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE "supplierCreditMovements_id_seq" FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.guard_invoice_supplier_credit() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog, public AS $$
BEGIN
  IF (OLD.status='registrada' AND NEW.status IS DISTINCT FROM OLD.status)
     OR NEW."supplierId" IS DISTINCT FROM OLD."supplierId"
     OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
     OR NEW.currency IS DISTINCT FROM OLD.currency THEN
    IF EXISTS(SELECT 1 FROM public."supplierCreditMovements" WHERE "invoiceId"=OLD.id AND status='confirmed') THEN
      RAISE EXCEPTION 'Revierta las aplicaciones de saldo a favor antes de corregir o anular la factura.' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_invoice_supplier_credit() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS guard_invoice_supplier_credit ON invoices;
CREATE TRIGGER guard_invoice_supplier_credit BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION private.guard_invoice_supplier_credit();
-- Preserve the settlement basis once the invoice has a supplier-credit history.
CREATE OR REPLACE FUNCTION private.guard_supplier_credit_settlement_policy() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM id FROM public.invoices WHERE id=NEW."invoiceId" FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public."supplierCreditMovements" WHERE "invoiceId"=NEW."invoiceId") THEN
    RAISE EXCEPTION 'La factura tiene historial de saldo a favor y conserva su política de liquidación.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_supplier_credit_settlement_policy() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS guard_supplier_credit_settlement_policy ON "invoiceSettlementPolicies";
CREATE TRIGGER guard_supplier_credit_settlement_policy BEFORE INSERT ON "invoiceSettlementPolicies"
  FOR EACH ROW EXECUTE FUNCTION private.guard_supplier_credit_settlement_policy();
COMMIT;
