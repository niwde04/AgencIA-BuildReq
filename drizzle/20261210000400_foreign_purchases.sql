BEGIN;
SET LOCAL lock_timeout='10s';
SELECT pg_advisory_xact_lock(hashtextextended('buildreq:foreign-purchases-v1',0));

CREATE TABLE IF NOT EXISTS public."foreignOrderPlans" (
  "orderId" integer PRIMARY KEY REFERENCES public."purchaseOrders"(id),
  "warehouseId" integer REFERENCES public.warehouses(id),
  "updatedById" integer NOT NULL REFERENCES public.users(id), "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public."foreignOrderAllocations" (
  "orderItemId" integer NOT NULL REFERENCES public."purchaseOrderItems"(id) ON DELETE CASCADE,
  "projectId" integer NOT NULL REFERENCES public.projects(id),
  value numeric(16,4) NOT NULL CHECK(value>0), PRIMARY KEY ("orderItemId","projectId")
);
CREATE TABLE IF NOT EXISTS public."foreignReceiptAllocations" (
  "receiptItemId" integer NOT NULL REFERENCES public."receiptItems"(id) ON DELETE CASCADE,
  "projectId" integer NOT NULL REFERENCES public.projects(id),
  quantity numeric(16,4) NOT NULL CHECK(quantity>0), PRIMARY KEY ("receiptItemId","projectId")
);
CREATE TABLE IF NOT EXISTS public."foreignTransitDocuments" (
  "orderId" integer PRIMARY KEY REFERENCES public."purchaseOrders"(id),
  reference varchar(100) NOT NULL CHECK(btrim(reference)<>''),
  "documentDate" date NOT NULL, "exchangeRate" numeric(18,8) NOT NULL CHECK("exchangeRate">0),
  "recordedById" integer NOT NULL REFERENCES public.users(id), "recordedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public."foreignCostTags" (
  id serial PRIMARY KEY, name varchar(100) NOT NULL CHECK(btrim(name)<>''),
  account varchar(80) NOT NULL DEFAULT '', "sapCode" varchar(80) NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS foreign_tag_name_unique ON public."foreignCostTags"(lower(btrim(name)));
CREATE TABLE IF NOT EXISTS public."foreignShipments" (
  id serial PRIMARY KEY, reference varchar(120) NOT NULL CHECK(btrim(reference)<>''),
  status varchar(10) NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','review','approved','posted')),
  "rateSource" varchar(12) NOT NULL CHECK("rateSource" IN ('receipt','transit')),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  snapshot jsonb, "createdById" integer NOT NULL REFERENCES public.users(id),
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
  CHECK(status NOT IN ('approved','posted') OR snapshot IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS foreign_shipment_reference_unique ON public."foreignShipments"(lower(btrim(reference)));
CREATE TABLE IF NOT EXISTS public."foreignShipmentReceipts" (
  "shipmentId" integer NOT NULL REFERENCES public."foreignShipments"(id),
  "receiptId" integer NOT NULL REFERENCES public.receipts(id),
  PRIMARY KEY("shipmentId","receiptId"), UNIQUE("receiptId")
);
CREATE TABLE IF NOT EXISTS public."foreignShipmentCharges" (
  id serial PRIMARY KEY, "shipmentId" integer NOT NULL REFERENCES public."foreignShipments"(id),
  "tagId" integer NOT NULL REFERENCES public."foreignCostTags"(id), document varchar(120) NOT NULL CHECK(btrim(document)<>''),
  amount numeric(14,2) NOT NULL CHECK(amount>0), "recoverableTax" numeric(14,2) NOT NULL CHECK("recoverableTax" BETWEEN 0 AND amount),
  "orderId" integer REFERENCES public."purchaseOrders"(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS foreign_charge_document_unique ON public."foreignShipmentCharges"
  ("shipmentId","tagId",lower(btrim(document)),coalesce("orderId",0));
CREATE TABLE IF NOT EXISTS public."foreignShipmentEvents" (
  id serial PRIMARY KEY, "shipmentId" integer NOT NULL REFERENCES public."foreignShipments"(id),
  revision integer NOT NULL, action text NOT NULL, note text NOT NULL DEFAULT '',
  "actorId" integer NOT NULL REFERENCES public.users(id), "createdAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE("shipmentId",revision)
);
CREATE TABLE IF NOT EXISTS public."foreignLandedCosts" (
  "shipmentId" integer NOT NULL REFERENCES public."foreignShipments"(id),
  "receiptItemId" integer NOT NULL REFERENCES public."receiptItems"(id),
  "projectId" integer NOT NULL REFERENCES public.projects(id), "warehouseId" integer NOT NULL REFERENCES public.warehouses(id),
  "sapItemCode" varchar(50) NOT NULL, quantity numeric(16,4) NOT NULL CHECK(quantity>0),
  "totalHnl" numeric(22,2) NOT NULL CHECK("totalHnl">=0), "unitCostHnl" numeric(24,8) NOT NULL CHECK("unitCostHnl">=0),
  "postedAt" timestamptz NOT NULL DEFAULT now(), PRIMARY KEY("receiptItemId","projectId")
);
CREATE INDEX IF NOT EXISTS foreign_landed_stock_idx ON public."foreignLandedCosts"("projectId","warehouseId","sapItemCode","postedAt" DESC,"receiptItemId" DESC);
CREATE INDEX IF NOT EXISTS foreign_landed_shipment_idx ON public."foreignLandedCosts"("shipmentId");
CREATE TABLE IF NOT EXISTS public."foreignServiceAllocations" (
  "invoiceItemId" integer NOT NULL REFERENCES public."invoiceItems"(id) ON DELETE CASCADE,
  "projectId" integer NOT NULL REFERENCES public.projects(id), percentage numeric(7,4) NOT NULL CHECK(percentage>0 AND percentage<=100),
  "subtotal" numeric(18,2) NOT NULL, PRIMARY KEY("invoiceItemId","projectId")
);
CREATE OR REPLACE FUNCTION public.buildreq_foreign_service_split() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  DELETE FROM public."foreignServiceAllocations" WHERE "invoiceItemId"=NEW.id;
  IF NEW."receiptItemId" IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public."foreignServiceAllocations"("invoiceItemId","projectId",percentage,subtotal)
  WITH shares AS (
    SELECT a."projectId",a.value, round(NEW.subtotal*100)*a.value/100 AS exact_cents
    FROM public."receiptItems" ri JOIN public."foreignOrderAllocations" a ON a."orderItemId"=ri."sourceItemId"
    JOIN public."purchaseOrderItems" oi ON oi.id=a."orderItemId"
    JOIN public.receipts r ON r.id=ri."receiptId" AND r."sourceType"='purchase_order' AND r."sourceId"=oi."purchaseOrderId"
    JOIN public."sapCatalog" c ON c."itemCode"=coalesce(oi."currentSapItemCode",oi."originalSapItemCode")
    JOIN public."sapCatalog" actual ON actual."itemCode"=coalesce(NEW."currentSapItemCode",ri."sapItemCode",oi."currentSapItemCode",oi."originalSapItemCode")
    WHERE ri.id=NEW."receiptItemId" AND c."tipoArticulo"=2 AND actual."tipoArticulo"=2
  ), ranked AS (
    SELECT *,floor(exact_cents) AS cents,row_number() OVER(ORDER BY exact_cents-floor(exact_cents) DESC,"projectId") AS seq,
      round(NEW.subtotal*100)-sum(floor(exact_cents)) OVER() AS spare FROM shares
  )
  SELECT NEW.id,"projectId",value,(cents+(seq<=spare)::int)/100 FROM ranked;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS buildreq_foreign_service_split ON public."invoiceItems";
CREATE TRIGGER buildreq_foreign_service_split AFTER INSERT OR UPDATE OF subtotal,"receiptItemId","currentSapItemCode" ON public."invoiceItems"
FOR EACH ROW EXECUTE FUNCTION public.buildreq_foreign_service_split();

-- Only orders explicitly enrolled through material distribution or a shipment take part in this gate.
CREATE OR REPLACE FUNCTION public.buildreq_foreign_invoice_cost_gate() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('pendiente_contabilizar','registrada') AND
    (EXISTS(SELECT 1 FROM public."foreignShipmentReceipts" WHERE "receiptId"=NEW."receiptId")
     OR EXISTS(SELECT 1 FROM public."foreignReceiptAllocations" a JOIN public."receiptItems" ri ON ri.id=a."receiptItemId" WHERE ri."receiptId"=NEW."receiptId" AND ri."quantityReceived">0))
    AND NOT EXISTS(SELECT 1 FROM public."foreignShipmentReceipts" sr JOIN public."foreignShipments" s ON s.id=sr."shipmentId"
      WHERE sr."receiptId"=NEW."receiptId" AND (s.status='posted' OR (s.status='approved' AND NEW.status='pendiente_contabilizar')) ) THEN
    IF NEW.status='registrada' THEN
      RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='Contabilidad debe confirmar los importes y contabilizar la nacionalización antes de registrar la factura.';
    END IF;
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='Costos debe aprobar la nacionalización antes de avanzar esta factura.';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS buildreq_foreign_invoice_cost_gate ON public.invoices;
CREATE TRIGGER buildreq_foreign_invoice_cost_gate BEFORE UPDATE OF status ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.buildreq_foreign_invoice_cost_gate();

-- Corrections must be settled before capitalising a superseded receipt.
CREATE OR REPLACE FUNCTION public.buildreq_foreign_receipt_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.status='anulada' AND OLD.status IS DISTINCT FROM NEW.status AND EXISTS (
    SELECT 1 FROM public."foreignShipmentReceipts" sr JOIN public."foreignShipments" s ON s.id=sr."shipmentId"
    WHERE sr."receiptId"=NEW.id AND s.status IN ('approved','posted')
  ) THEN RAISE EXCEPTION 'La recepción pertenece a una nacionalización aprobada o contabilizada.'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS buildreq_foreign_receipt_guard ON public.receipts;
CREATE TRIGGER buildreq_foreign_receipt_guard BEFORE UPDATE OF status ON public.receipts FOR EACH ROW EXECUTE FUNCTION public.buildreq_foreign_receipt_guard();

CREATE OR REPLACE FUNCTION public.buildreq_foreign_locked_material() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public."foreignShipmentReceipts" sr JOIN public."foreignShipments" s ON s.id=sr."shipmentId"
    WHERE sr."receiptId"=OLD."receiptId" AND s.status IN ('approved','posted')) THEN
    RAISE EXCEPTION 'Los materiales de la recepción ya tienen una nacionalización aprobada o contabilizada.';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS buildreq_foreign_locked_material ON public."receiptItems";
CREATE TRIGGER buildreq_foreign_locked_material BEFORE DELETE OR UPDATE OF "receiptId","quantityReceived","unitPrice",subtotal,"warehouseId","sapItemCode"
ON public."receiptItems" FOR EACH ROW EXECUTE FUNCTION public.buildreq_foreign_locked_material();
DO $$
DECLARE item text; role_name text; sequence_name text;
BEGIN
  FOREACH item IN ARRAY ARRAY['foreignOrderPlans','foreignOrderAllocations','foreignReceiptAllocations','foreignTransitDocuments','foreignCostTags','foreignShipments',
  'foreignShipmentReceipts','foreignShipmentCharges','foreignShipmentEvents','foreignLandedCosts','foreignServiceAllocations'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',item);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',item);
    sequence_name:=NULL;
    IF item IN ('foreignCostTags','foreignShipments','foreignShipmentCharges','foreignShipmentEvents') THEN
      sequence_name:=pg_get_serial_sequence(format('public.%I',item),'id');
    END IF;
    IF sequence_name IS NOT NULL THEN EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM PUBLIC',sequence_name); END IF;
    FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS(SELECT FROM pg_roles WHERE rolname=role_name) THEN
        EXECUTE format('REVOKE ALL ON public.%I FROM %I',item,role_name);
        IF sequence_name IS NOT NULL THEN EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM %I',sequence_name,role_name); END IF;
      END IF;
    END LOOP;
    IF EXISTS(SELECT FROM pg_roles WHERE rolname='service_role') THEN
      EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON public.%I TO service_role',item);
      IF sequence_name IS NOT NULL THEN EXECUTE format('GRANT USAGE,SELECT ON SEQUENCE %s TO service_role',sequence_name); END IF;
    END IF;
  END LOOP;
END $$;
COMMIT;
