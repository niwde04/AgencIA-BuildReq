BEGIN;

CREATE TABLE IF NOT EXISTS "supplierNoteReturnLinks" (
  "noteId" integer PRIMARY KEY REFERENCES "financialNotes"(id) ON DELETE RESTRICT,
  "returnId" integer NOT NULL UNIQUE REFERENCES "reverseLogistics"(id) ON DELETE RESTRICT,
  "invoiceId" integer NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  items jsonb NOT NULL,
  "createdForNote" boolean NOT NULL,
  "estimatedBase" numeric(14,4) NOT NULL,
  "estimatedTax" numeric(14,4) NOT NULL,
  "fiscalBase" numeric(14,4) NOT NULL,
  "fiscalTax" numeric(14,4) NOT NULL,
  reason text,
  "supportAttachmentId" integer REFERENCES attachments(id) ON DELETE RESTRICT,
  "requestedById" integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  "requestedAt" timestamptz NOT NULL DEFAULT now(),
  "approvedById" integer REFERENCES users(id) ON DELETE RESTRICT,
  "approvedAt" timestamptz,
  CONSTRAINT supplier_note_return_difference CHECK (
    ("estimatedBase" = "fiscalBase" AND "estimatedTax" = "fiscalTax") OR
    (length(trim(coalesce(reason,''))) >= 10 AND "supportAttachmentId" IS NOT NULL)
  ),
  CONSTRAINT supplier_note_return_approval CHECK (("approvedById" IS NULL) = ("approvedAt" IS NULL))
);
ALTER TABLE "supplierNoteReturnLinks" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "supplierNoteReturnLinks" FROM PUBLIC, anon, authenticated;

COMMIT;
