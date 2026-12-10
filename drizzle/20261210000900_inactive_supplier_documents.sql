SET LOCAL lock_timeout = '10s';

CREATE SCHEMA IF NOT EXISTS private;

CREATE OR REPLACE FUNCTION private.buildreq_document_supplier_must_be_active()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  supplier_active boolean;
BEGIN
  IF NEW."supplierId" IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."supplierId" IS NOT DISTINCT FROM OLD."supplierId" THEN
    IF TG_TABLE_NAME = 'purchaseOrders' THEN
      -- Recheck an old draft or pending approval when it is used to commit a purchase.
      -- Full rejection/cancellation and receiving an issued order do not make a new purchase.
      IF NEW.status = OLD.status
         OR OLD.status NOT IN ('borrador','pendiente_aprobacion','aprobada','rechazada')
         OR NEW.status NOT IN ('pendiente_aprobacion','aprobada','emitida','enviada') THEN
        RETURN NEW;
      END IF;
    ELSIF TG_TABLE_NAME = 'purchaseOrderAdvances' THEN
      IF NEW."purchaseOrderId" IS NOT DISTINCT FROM OLD."purchaseOrderId" THEN RETURN NEW; END IF;
    ELSE
      RETURN NEW;
    END IF;
  END IF;

  -- Share locks are compatible between document writers and serialize with deactivation.
  SELECT s."isActive" INTO supplier_active
  FROM public.suppliers s
  WHERE s.id = NEW."supplierId"
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'buildreq_document_supplier_active',
      MESSAGE = 'El proveedor seleccionado no existe.';
  ELSIF NOT supplier_active THEN
    IF TG_TABLE_NAME = 'purchaseOrderAdvances' THEN
      -- The advance pays an existing order; the supplier is inherited from that order.
      PERFORM 1 FROM public."purchaseOrders" po
      WHERE po.id = NEW."purchaseOrderId" AND po."supplierId" = NEW."supplierId"
        AND po.status IN ('emitida','enviada')
      FOR SHARE;
      IF FOUND THEN RETURN NEW; END IF;
    END IF;
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'buildreq_document_supplier_active',
      MESSAGE = 'El proveedor está deshabilitado. Seleccione un proveedor activo.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.buildreq_document_supplier_must_be_active() FROM PUBLIC;

-- These are the documents that establish a new supplier selection. Invoice settlement,
-- returns and retention records continue to use the supplier of the underlying document.
DROP TRIGGER IF EXISTS buildreq_require_active_supplier ON public."supplyFlowRecords";
CREATE TRIGGER buildreq_require_active_supplier
  BEFORE INSERT OR UPDATE OF "supplierId" ON public."supplyFlowRecords"
  FOR EACH ROW EXECUTE FUNCTION private.buildreq_document_supplier_must_be_active();

DROP TRIGGER IF EXISTS buildreq_require_active_supplier ON public."purchaseOrders";
CREATE TRIGGER buildreq_require_active_supplier
  BEFORE INSERT OR UPDATE OF "supplierId", status ON public."purchaseOrders"
  FOR EACH ROW EXECUTE FUNCTION private.buildreq_document_supplier_must_be_active();

DROP TRIGGER IF EXISTS buildreq_require_active_supplier ON public."purchaseOrderAdvances";
CREATE TRIGGER buildreq_require_active_supplier
  BEFORE INSERT OR UPDATE OF "supplierId", "purchaseOrderId" ON public."purchaseOrderAdvances"
  FOR EACH ROW EXECUTE FUNCTION private.buildreq_document_supplier_must_be_active();
