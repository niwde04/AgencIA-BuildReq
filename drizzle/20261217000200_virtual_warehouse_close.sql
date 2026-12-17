BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE TABLE IF NOT EXISTS public."virtualWarehouseCloses" (
  id serial PRIMARY KEY,
  period char(7) NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  "warehouseId" integer REFERENCES public.warehouses(id),
  status text NOT NULL CHECK (status IN ('draft','approved')),
  revision integer NOT NULL CHECK (revision > 0),
  "approvedSnapshot" jsonb,
  "createdById" integer NOT NULL REFERENCES public.users(id),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "approvedById" integer REFERENCES public.users(id),
  "approvedAt" timestamptz,
  CHECK (status <> 'approved' OR ("approvedSnapshot" IS NOT NULL AND "approvedById" IS NOT NULL AND "approvedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS virtual_warehouse_close_unique ON public."virtualWarehouseCloses"(period, coalesce("warehouseId", 0));
CREATE TABLE IF NOT EXISTS public."virtualWarehouseCloseLines" (
  "closeId" integer NOT NULL REFERENCES public."virtualWarehouseCloses"(id) ON DELETE CASCADE,
  "sourceType" text NOT NULL CHECK ("sourceType" IN ('shipment_line','local_receipt_line','service_invoice_line')),
  "sourceId" integer NOT NULL,
  mode text NOT NULL CHECK (mode IN ('quantity','percentage')),
  allocations jsonb NOT NULL,
  PRIMARY KEY ("closeId", "sourceType", "sourceId")
);
CREATE TABLE IF NOT EXISTS public."virtualWarehouseCloseEvents" (
  id serial PRIMARY KEY,
  "closeId" integer NOT NULL REFERENCES public."virtualWarehouseCloses"(id),
  revision integer NOT NULL,
  action text NOT NULL CHECK (action IN ('redistribute','approve','reopen')),
  note text NOT NULL DEFAULT '',
  changes jsonb,
  "actorId" integer NOT NULL REFERENCES public.users(id),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("closeId", revision)
);
ALTER TABLE public."virtualWarehouseCloses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."virtualWarehouseCloseLines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."virtualWarehouseCloseEvents" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."virtualWarehouseCloses", public."virtualWarehouseCloseLines", public."virtualWarehouseCloseEvents" FROM PUBLIC;
REVOKE ALL ON SEQUENCE public."virtualWarehouseCloses_id_seq", public."virtualWarehouseCloseEvents_id_seq" FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON public."virtualWarehouseCloses", public."virtualWarehouseCloseLines", public."virtualWarehouseCloseEvents" FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON SEQUENCE public."virtualWarehouseCloses_id_seq", public."virtualWarehouseCloseEvents_id_seq" FROM %I',role_name);
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public."virtualWarehouseCloses", public."virtualWarehouseCloseLines", public."virtualWarehouseCloseEvents" TO service_role;
    GRANT USAGE, SELECT ON SEQUENCE public."virtualWarehouseCloses_id_seq", public."virtualWarehouseCloseEvents_id_seq" TO service_role;
  END IF;
END $$;
COMMIT;
