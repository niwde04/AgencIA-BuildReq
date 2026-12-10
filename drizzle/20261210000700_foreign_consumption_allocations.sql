BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public."foreignConsumptionAllocations" (
  "shipmentId" integer NOT NULL REFERENCES public."foreignShipments"(id),
  "receiptItemId" integer NOT NULL REFERENCES public."receiptItems"(id),
  "projectId" integer NOT NULL REFERENCES public.projects(id),
  mode text NOT NULL CHECK (mode IN ('quantity','percentage')),
  value numeric(16,4) NOT NULL CHECK (value > 0 AND (mode <> 'percentage' OR value <= 100)),
  "sourceHash" varchar(64) NOT NULL CHECK ("sourceHash" ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY ("shipmentId","receiptItemId","projectId")
);

ALTER TABLE public."foreignShipmentEvents" ADD COLUMN IF NOT EXISTS "distributionChange" jsonb
  CONSTRAINT "foreignShipmentEvents_distributionChange_check" CHECK (
    CASE WHEN action = 'redistribute' THEN
      "distributionChange" IS NOT NULL AND jsonb_typeof("distributionChange") = 'array'
      AND "distributionChange" <> '[]'::jsonb AND btrim(note) <> ''
    ELSE "distributionChange" IS NULL END
  );

-- A consumption split can only refer to a receipt line belonging to the same shipment.
CREATE OR REPLACE FUNCTION public.buildreq_foreign_consumption_line_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public."foreignShipmentReceipts" sr
    JOIN public."receiptItems" ri ON ri."receiptId" = sr."receiptId"
    WHERE sr."shipmentId" = NEW."shipmentId" AND ri.id = NEW."receiptItemId"
  ) THEN
    RAISE EXCEPTION USING ERRCODE='23503', MESSAGE='La línea de recepción no pertenece al embarque.';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS buildreq_foreign_consumption_line_guard ON public."foreignConsumptionAllocations";
CREATE TRIGGER buildreq_foreign_consumption_line_guard
BEFORE INSERT OR UPDATE OF "shipmentId","receiptItemId" ON public."foreignConsumptionAllocations"
FOR EACH ROW EXECUTE FUNCTION public.buildreq_foreign_consumption_line_guard();
REVOKE ALL ON FUNCTION public.buildreq_foreign_consumption_line_guard() FROM PUBLIC;

ALTER TABLE public."foreignConsumptionAllocations" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."foreignConsumptionAllocations" FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON public."foreignConsumptionAllocations" FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON public."foreignConsumptionAllocations" FROM authenticated;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN
    GRANT SELECT, INSERT, DELETE ON public."foreignConsumptionAllocations" TO service_role;
  END IF;
END $$;
COMMIT;
