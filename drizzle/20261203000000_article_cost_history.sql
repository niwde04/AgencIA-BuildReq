BEGIN;

SET LOCAL lock_timeout = '5s';

-- One cost per receipt line. Pending imports acquire their final cost on posting.
CREATE TABLE IF NOT EXISTS "articleCostHistory" (
  "id" serial PRIMARY KEY,
  "articleId" integer NOT NULL REFERENCES "sapCatalog"("id") ON DELETE CASCADE,
  "itemCode" varchar(50) NOT NULL,
  "supplierId" integer REFERENCES "suppliers"("id") ON DELETE SET NULL,
  "purchaseOrderId" integer NOT NULL,
  "purchaseType" varchar(30) NOT NULL,
  "receiptId" integer NOT NULL,
  "receiptItemId" integer NOT NULL,
  "invoiceId" integer,
  "projectId" integer,
  "warehouseId" integer,
  "quantity" numeric(12, 2) NOT NULL,
  "unit" varchar(50),
  "currency" varchar(3) NOT NULL,
  "exchangeRate" numeric(18, 8) NOT NULL,
  "unitPriceDocument" numeric(24, 8) NOT NULL,
  "baseAmountHnl" numeric(24, 4) NOT NULL,
  "chargesAmountHnl" numeric(24, 4) DEFAULT '0.0000' NOT NULL,
  "unitCostHnl" numeric(24, 8) NOT NULL,
  "status" varchar(30) NOT NULL,
  "source" varchar(30) DEFAULT 'recepcion' NOT NULL,
  "effectiveDate" timestamp NOT NULL,
  "confirmedAt" timestamp,
  "voidedAt" timestamp,
  "createdAt" timestamp DEFAULT now() NOT NULL,
  "updatedAt" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "ach_status_check" CHECK ("status" IN ('provisional', 'pendiente_nacionalizar', 'definitivo', 'anulado')),
  CONSTRAINT "ach_source_check" CHECK ("source" IN ('recepcion')),
  CONSTRAINT "ach_currency_check" CHECK ("currency" IN ('HNL', 'USD')),
  CONSTRAINT "ach_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "ach_exchange_rate_check" CHECK ("exchangeRate" > 0),
  CONSTRAINT "ach_unit_cost_check" CHECK ("unitCostHnl" > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "ach_receipt_item_source_unique"
  ON "articleCostHistory" ("receiptItemId", "source");
CREATE INDEX IF NOT EXISTS "ach_article_latest_idx"
  ON "articleCostHistory" ("articleId", "effectiveDate" DESC, "id" DESC);
CREATE INDEX IF NOT EXISTS "ach_article_supplier_idx"
  ON "articleCostHistory" ("articleId", "supplierId", "effectiveDate" DESC, "id" DESC);
CREATE INDEX IF NOT EXISTS "ach_receipt_idx" ON "articleCostHistory" ("receiptId");
CREATE INDEX IF NOT EXISTS "ach_invoice_idx" ON "articleCostHistory" ("invoiceId");

-- Server-only table: no access through the public API roles.
DO $$
BEGIN
  ALTER TABLE "articleCostHistory" ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE "articleCostHistory" FROM PUBLIC;
  REVOKE ALL ON SEQUENCE "articleCostHistory_id_seq" FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "articleCostHistory" FROM anon;
    REVOKE ALL ON SEQUENCE "articleCostHistory_id_seq" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "articleCostHistory" FROM authenticated;
    REVOKE ALL ON SEQUENCE "articleCostHistory_id_seq" FROM authenticated;
  END IF;
END $$;

COMMIT;
