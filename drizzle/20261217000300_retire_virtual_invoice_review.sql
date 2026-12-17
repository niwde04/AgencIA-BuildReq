BEGIN;
SET LOCAL lock_timeout = '10s';
SELECT pg_advisory_xact_lock(hashtextextended('buildreq:foreign-purchases-v1',0));

DROP TRIGGER IF EXISTS buildreq_virtual_cost_invoice_gate ON public.invoices;
DROP TRIGGER IF EXISTS buildreq_virtual_cost_header_changed ON public.invoices;
DROP TRIGGER IF EXISTS buildreq_virtual_cost_line_changed ON public."invoiceItems";

DROP FUNCTION IF EXISTS public.buildreq_virtual_cost_invoice_gate();
DROP FUNCTION IF EXISTS public.buildreq_virtual_cost_header_changed();
DROP FUNCTION IF EXISTS public.buildreq_virtual_cost_line_changed();
DROP FUNCTION IF EXISTS public.buildreq_virtual_cost_basis_changed(integer);

COMMIT;
