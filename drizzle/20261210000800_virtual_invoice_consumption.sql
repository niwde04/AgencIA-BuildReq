BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE TABLE IF NOT EXISTS public."virtualCostReviews" (
  "invoiceId" integer PRIMARY KEY REFERENCES public.invoices(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('review', 'approved')),
  revision integer NOT NULL CHECK (revision > 0),
  snapshot jsonb,
  "includeLocalMaterials" boolean NOT NULL DEFAULT false,
  CHECK (status <> 'approved' OR snapshot IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS public."virtualCostReviewEvents" (
  id bigserial PRIMARY KEY,
  "invoiceId" integer NOT NULL REFERENCES public."virtualCostReviews"("invoiceId") ON DELETE CASCADE,
  revision integer NOT NULL,
  action text NOT NULL CHECK (action IN ('start','save','approve','reopen','source_changed')),
  "actorId" integer REFERENCES public.users(id),
  "recordedAt" timestamptz NOT NULL DEFAULT now(),
  note text NOT NULL DEFAULT '',
  "beforeLines" jsonb,
  "afterLines" jsonb,
  UNIQUE ("invoiceId", revision)
);
ALTER TABLE public."virtualCostReviews" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."virtualCostReviewEvents" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."virtualCostReviews", public."virtualCostReviewEvents" FROM PUBLIC;
REVOKE ALL ON SEQUENCE public."virtualCostReviewEvents_id_seq" FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON public."virtualCostReviews", public."virtualCostReviewEvents" FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON SEQUENCE public."virtualCostReviewEvents_id_seq" FROM %I',role_name);
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public."virtualCostReviews", public."virtualCostReviewEvents" TO service_role;
    GRANT USAGE, SELECT ON SEQUENCE public."virtualCostReviewEvents_id_seq" TO service_role;
  END IF;
END $$;

-- Enrolled local purchases and service lines previously split by project require approval.
CREATE OR REPLACE FUNCTION public.buildreq_virtual_cost_invoice_gate() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('pendiente_contabilizar','registrada') AND (
    EXISTS (SELECT 1 FROM public."virtualCostReviews" v WHERE v."invoiceId"=NEW.id AND v.status='review') OR
    (NOT EXISTS (SELECT 1 FROM public."virtualCostReviews" v WHERE v."invoiceId"=NEW.id) AND
     EXISTS (SELECT 1 FROM public."invoiceItems" ii JOIN public."foreignServiceAllocations" a ON a."invoiceItemId"=ii.id WHERE ii."invoiceId"=NEW.id))
  ) THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='El superadmin debe aprobar el consumo por proyecto antes de contabilizar esta factura.';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS buildreq_virtual_cost_invoice_gate ON public.invoices;
CREATE TRIGGER buildreq_virtual_cost_invoice_gate BEFORE UPDATE OF status ON public.invoices
FOR EACH ROW EXECUTE FUNCTION public.buildreq_virtual_cost_invoice_gate();

-- Invalidate drafts and approvals together with edits to the cost basis. Preserve the last split for audit.
CREATE OR REPLACE FUNCTION public.buildreq_virtual_cost_basis_changed(doc integer) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog,public AS $$
DECLARE prior public."virtualCostReviews"%ROWTYPE; invoice_state text;
BEGIN
  SELECT * INTO prior FROM public."virtualCostReviews" WHERE "invoiceId"=doc FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT status::text INTO invoice_state FROM public.invoices WHERE id=doc FOR UPDATE;
  IF invoice_state IN ('registrada','anulada') THEN
    RAISE EXCEPTION 'La distribución de una factura cerrada no se puede modificar.';
  END IF;
  UPDATE public."virtualCostReviews" SET status='review', snapshot=NULL, revision=revision+1 WHERE "invoiceId"=doc;
  INSERT INTO public."virtualCostReviewEvents" ("invoiceId",revision,action,note,"beforeLines")
  VALUES (doc,prior.revision+1,'source_changed','La base de la factura cambió. Revise de nuevo el consumo.',prior.snapshot->'lines');
END $$;
CREATE OR REPLACE FUNCTION public.buildreq_virtual_cost_line_changed() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,public AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF ROW(NEW."invoiceId",NEW."receiptItemId",NEW.subtotal,NEW.quantity,NEW."currentSapItemCode",NEW."isFixedAsset")
       IS NOT DISTINCT FROM ROW(OLD."invoiceId",OLD."receiptItemId",OLD.subtotal,OLD.quantity,OLD."currentSapItemCode",OLD."isFixedAsset") THEN RETURN NULL; END IF;
  END IF;
  IF TG_OP IN ('DELETE','UPDATE') THEN PERFORM public.buildreq_virtual_cost_basis_changed(OLD."invoiceId"); END IF;
  IF TG_OP='INSERT' OR (TG_OP='UPDATE' AND NEW."invoiceId"<>OLD."invoiceId") THEN
    PERFORM public.buildreq_virtual_cost_basis_changed(NEW."invoiceId");
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS buildreq_virtual_cost_line_changed ON public."invoiceItems";
CREATE TRIGGER buildreq_virtual_cost_line_changed AFTER INSERT OR DELETE OR UPDATE OF "invoiceId","receiptItemId",subtotal,quantity,"currentSapItemCode","isFixedAsset" ON public."invoiceItems"
FOR EACH ROW EXECUTE FUNCTION public.buildreq_virtual_cost_line_changed();
CREATE OR REPLACE FUNCTION public.buildreq_virtual_cost_header_changed() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,public AS $$
BEGIN
  PERFORM public.buildreq_virtual_cost_basis_changed(NEW.id);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS buildreq_virtual_cost_header_changed ON public.invoices;
CREATE TRIGGER buildreq_virtual_cost_header_changed AFTER UPDATE OF currency,"receiptId","projectId","purchaseOrderId" ON public.invoices
FOR EACH ROW WHEN ((OLD.currency,OLD."receiptId",OLD."projectId",OLD."purchaseOrderId") IS DISTINCT FROM (NEW.currency,NEW."receiptId",NEW."projectId",NEW."purchaseOrderId"))
EXECUTE FUNCTION public.buildreq_virtual_cost_header_changed();
REVOKE EXECUTE ON FUNCTION public.buildreq_virtual_cost_invoice_gate(), public.buildreq_virtual_cost_basis_changed(integer),
  public.buildreq_virtual_cost_line_changed(), public.buildreq_virtual_cost_header_changed() FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.buildreq_virtual_cost_invoice_gate(), public.buildreq_virtual_cost_basis_changed(integer), public.buildreq_virtual_cost_line_changed(), public.buildreq_virtual_cost_header_changed() FROM %I',role_name);
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN
    GRANT EXECUTE ON FUNCTION public.buildreq_virtual_cost_basis_changed(integer) TO service_role;
  END IF;
END $$;
COMMIT;
