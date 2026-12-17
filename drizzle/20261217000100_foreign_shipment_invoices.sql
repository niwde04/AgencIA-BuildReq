BEGIN;
SET LOCAL lock_timeout='10s';
SELECT pg_advisory_xact_lock(hashtextextended('buildreq:foreign-purchases-v1',0));

CREATE TABLE IF NOT EXISTS public."foreignShipmentInvoices" (
  "shipmentId" integer NOT NULL,
  "receiptId" integer NOT NULL,
  reference varchar(100) NOT NULL CHECK (btrim(reference) <> ''),
  "documentDate" date NOT NULL,
  "exchangeRate" numeric(18,8) NOT NULL CHECK ("exchangeRate" > 0),
  PRIMARY KEY ("shipmentId", "receiptId"),
  FOREIGN KEY ("shipmentId", "receiptId")
    REFERENCES public."foreignShipmentReceipts"("shipmentId", "receiptId") ON DELETE CASCADE
);

ALTER TABLE public."foreignShipments" ALTER COLUMN "rateSource" DROP NOT NULL;
DO $$
DECLARE constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT c.conname FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
    WHERE c.conrelid='public."foreignShipments"'::regclass
      AND c.contype='c' AND a.attname='rateSource'
  LOOP
    EXECUTE format('ALTER TABLE public."foreignShipments" DROP CONSTRAINT IF EXISTS %I',constraint_name);
  END LOOP;
END $$;

ALTER TABLE public."foreignShipmentInvoices" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."foreignShipmentInvoices" FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON public."foreignShipmentInvoices" FROM %I',role_name);
    END IF;
  END LOOP;
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='service_role') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON public."foreignShipmentInvoices" TO service_role;
  END IF;
END $$;
COMMIT;
