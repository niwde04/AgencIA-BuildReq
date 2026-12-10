BEGIN;

-- Keep the document cutover and catalog snapshot in the same maintenance window.
LOCK TABLE public."purchaseOrders", public.receipts, public.invoices IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public."financialGroups", public."sapCatalog", public.projects IN SHARE MODE;
ALTER TABLE public."purchaseOrderItems" ADD COLUMN IF NOT EXISTS "financialClassification" jsonb;
ALTER TABLE public."receiptItems" ADD COLUMN IF NOT EXISTS "financialClassification" jsonb;
ALTER TABLE public."invoiceItems" ADD COLUMN IF NOT EXISTS "financialClassification" jsonb;
CREATE SCHEMA IF NOT EXISTS private;
CREATE INDEX IF NOT EXISTS cost_matrix_active_n4_n2 ON public."costMatrixEntries"(n4, n2) WHERE "isActive";

-- A single rule for the draft preview, final approval and direct issue. The
-- stable group identifier is distinct from a potentially repeated matrix N4.
CREATE OR REPLACE FUNCTION private.classify_purchase_article(
  source_project integer, article_code text, legacy boolean
) RETURNS TABLE (classification jsonb, problem text)
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  WITH selected AS (
    SELECT article."financialGroupCode" AS principal, nullif(trim(g."codN2"), '') AS principal_n2,
      coalesce(nullif(trim(g."level4Code"), ''),g."financialGroupCode") AS principal_n4,
      (NOT legacy AND g."secondaryFinancialGroupCode" IS NOT NULL) AS has_secondary_mapping,
      CASE WHEN NOT legacy AND p."useSecondaryFinancialGroup"
           THEN g."secondaryFinancialGroupCode" END AS secondary
    FROM (SELECT 1) seed
    LEFT JOIN public.projects p ON p.id = source_project
    LEFT JOIN public."sapCatalog" article ON article."itemCode" = article_code
    LEFT JOIN public."financialGroups" g ON g."financialGroupCode" = article."financialGroupCode"
  ), target AS (
    SELECT selected.*, g."financialGroupCode" AS applied, g."financialGroupDescription" AS description,
      nullif(trim(g."codN2"), '') AS n2, coalesce(nullif(trim(g."level4Code"), ''),g."financialGroupCode") AS n4,
      g."sapAccountCode" AS account, g."isActive" AS active
    FROM selected LEFT JOIN public."financialGroups" g
      ON g."financialGroupCode" = coalesce(selected.secondary, selected.principal)
  )
  SELECT jsonb_build_object(
    'projectId', source_project, 'articleCode', article_code,
    'principalGroupCode', principal, 'appliedGroupCode', applied, 'level4Code', n4,
    'hasSecondaryMapping', has_secondary_mapping,
    -- Old payments use the matrix for a single row and consult codN2 for repeated N4s.
    'level2Code', CASE WHEN branches.entries = 1 OR (NOT legacy AND branches.total = 1)
      THEN branches.only_n2 ELSE n2 END,
    'description', description, 'sapAccountCode', account,
    'source', CASE WHEN legacy THEN 'legacy' WHEN secondary IS NULL THEN 'principal' ELSE 'secondary' END
  ), CASE
    WHEN legacy THEN NULL
    WHEN secondary IS NOT NULL AND active IS DISTINCT FROM true
      THEN format('El grupo secundario %s está inactivo o no existe.', secondary)
    WHEN origin_branches.total > 1 AND origin_branches.matched IS DISTINCT FROM true
      THEN format('El grupo principal %s requiere un nivel 2 válido para el nivel 4 %s.', principal, principal_n4)
    WHEN branches.total > 1 AND branches.matched IS DISTINCT FROM true
      THEN format('El nivel 4 %s requiere un nivel 2 válido en la matriz de costos.', n4)
    ELSE NULL END
  FROM target
  CROSS JOIN LATERAL (
    SELECT count(DISTINCT m.n2) AS total, bool_or(m.n2 = target.principal_n2) AS matched
    FROM public."costMatrixEntries" m
    WHERE target.secondary IS NOT NULL AND m."isActive" AND m.n4 = target.principal_n4
  ) origin_branches
  CROSS JOIN LATERAL (
    SELECT count(*) AS entries, count(DISTINCT m.n2) AS total, min(m.n2) AS only_n2,
      bool_or(m.n2 = target.n2) AS matched
    FROM public."costMatrixEntries" m WHERE m."isActive" AND m.n4 = target.n4
  ) branches;
$$;

-- A consolidated order can retain different source projects on its lines.
CREATE OR REPLACE FUNCTION private.purchase_line_project(
  order_project integer, request_item integer, purchase_request_item integer
) RETURNS integer LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(mr."projectId", pr."projectId", order_project)
  FROM (SELECT 1) seed
  LEFT JOIN public."purchaseRequestItems" pri ON pri.id = purchase_request_item
  LEFT JOIN public."purchaseRequests" pr ON pr.id = pri."purchaseRequestId"
  LEFT JOIN public."requestItems" ri ON ri.id = coalesce(request_item, pri."materialRequestItemId")
  LEFT JOIN public."materialRequests" mr ON mr.id = ri."requestId";
$$;

-- The cutover stores the former primary group, even on a now-central project.
-- An old invoice can contain a different received article than its order.
CREATE TABLE IF NOT EXISTS private.purchase_finance_cutover (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  applied_at timestamptz NOT NULL DEFAULT now()
);
DO $cutover$
BEGIN
INSERT INTO private.purchase_finance_cutover DEFAULT VALUES ON CONFLICT DO NOTHING;
IF NOT FOUND THEN RETURN; END IF;

WITH historical AS (
  SELECT i.id, c.classification FROM public."purchaseOrderItems" i
  JOIN public."purchaseOrders" o ON o.id = i."purchaseOrderId"
  CROSS JOIN LATERAL private.classify_purchase_article(
    private.purchase_line_project(o."projectId",i."materialRequestItemId",i."purchaseRequestItemId"),
    coalesce(nullif(i."currentSapItemCode",''),i."originalSapItemCode"), true
  ) c WHERE i."financialClassification" IS NULL AND
    (o.status IN ('aprobada','emitida','enviada','parcialmente_recibida','recibida') OR
     o."issuedAt" IS NOT NULL OR o."approvalStatus" = 'aprobada'
     OR EXISTS (SELECT 1 FROM public.receipts r WHERE r."sourceType" = 'purchase_order' AND r."sourceId" = o.id AND r.status <> 'borrador'))
)
UPDATE public."purchaseOrderItems" i SET "financialClassification" = h.classification FROM historical h WHERE i.id = h.id;

WITH historical AS (
  SELECT i.id, c.classification || jsonb_build_object(
    'articleCode',coalesce(nullif(trim(i."currentSapItemCode"),''),nullif(trim(i."originalSapItemCode"),''))
  ) AS classification FROM public."invoiceItems" i
  JOIN public.invoices f ON f.id = i."invoiceId"
  LEFT JOIN public."sapCatalog" actual ON actual."itemCode" = nullif(trim(i."currentSapItemCode"),'')
  CROSS JOIN LATERAL private.classify_purchase_article(
    f."projectId", coalesce(CASE WHEN actual."financialGroupCode" IS NOT NULL THEN actual."itemCode" END,
      nullif(trim(i."originalSapItemCode"),''),nullif(trim(i."currentSapItemCode"),'')), true
  ) c WHERE i."financialClassification" IS NULL
)
UPDATE public."invoiceItems" i SET "financialClassification" = h.classification FROM historical h WHERE i.id = h.id;

WITH historical AS (
  SELECT i.id, c.classification FROM public."receiptItems" i
  JOIN public.receipts r ON r.id = i."receiptId" AND r."sourceType" = 'purchase_order'
  LEFT JOIN public."purchaseOrders" o ON o.id = r."sourceId"
  LEFT JOIN public."purchaseOrderItems" p ON p.id = i."sourceItemId" AND p."purchaseOrderId" = o.id
  CROSS JOIN LATERAL private.classify_purchase_article(
    private.purchase_line_project(coalesce(o."projectId",r."projectId"),p."materialRequestItemId",p."purchaseRequestItemId"),
    coalesce(nullif(i."sapItemCode",''),p."currentSapItemCode",p."originalSapItemCode"), true
  ) c WHERE i."financialClassification" IS NULL AND r.status <> 'borrador'
)
UPDATE public."receiptItems" i SET "financialClassification" = h.classification FROM historical h WHERE i.id = h.id;
END;
$cutover$;

CREATE OR REPLACE FUNCTION private.freeze_order_finances() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE invalid_lines text;
BEGIN
  WITH candidates AS MATERIALIZED (
    SELECT i.id, i."itemName", c.* FROM public."purchaseOrderItems" i
    CROSS JOIN LATERAL private.classify_purchase_article(
      private.purchase_line_project(NEW."projectId", i."materialRequestItemId", i."purchaseRequestItemId"),
      coalesce(nullif(i."currentSapItemCode",''), i."originalSapItemCode"), false
    ) c WHERE i."purchaseOrderId" = NEW.id AND i."financialClassification" IS NULL
  ), frozen AS (
    UPDATE public."purchaseOrderItems" i SET "financialClassification" = c.classification
    FROM candidates c WHERE i.id = c.id AND c.problem IS NULL
  )
  SELECT string_agg(format('%s (línea %s): %s', "itemName", id, problem), ' ' ORDER BY id)
  INTO invalid_lines FROM candidates WHERE problem IS NOT NULL;
  IF invalid_lines IS NOT NULL THEN
    RAISE EXCEPTION USING MESSAGE = invalid_lines, ERRCODE = '23514', CONSTRAINT = 'purchase_line_financial_destination';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS classify_finances_on_order_confirmation ON public."purchaseOrders";
CREATE TRIGGER classify_finances_on_order_confirmation BEFORE UPDATE OF status ON public."purchaseOrders"
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND
    NEW.status IN ('aprobada','emitida','enviada','parcialmente_recibida','recibida'))
  EXECUTE FUNCTION private.freeze_order_finances();

-- Covers a directly confirmed order created by an importer and serializes line
-- insertion with a concurrent approval. The application's normal edit path also locks the header.
CREATE OR REPLACE FUNCTION private.classify_inserted_order_line() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  header public."purchaseOrders"%ROWTYPE;
  candidate record;
BEGIN
  SELECT * INTO STRICT header FROM public."purchaseOrders" WHERE id = NEW."purchaseOrderId" FOR SHARE;
  NEW."financialClassification" := NULL;
  IF header.status IN ('aprobada','emitida','enviada','parcialmente_recibida','recibida') THEN
    SELECT * INTO candidate FROM private.classify_purchase_article(
      private.purchase_line_project(header."projectId", NEW."materialRequestItemId", NEW."purchaseRequestItemId"),
      coalesce(nullif(NEW."currentSapItemCode",''), NEW."originalSapItemCode"), false);
    IF candidate.problem IS NOT NULL THEN
      RAISE EXCEPTION USING MESSAGE = format('%s: %s', NEW."itemName", candidate.problem),
        ERRCODE = '23514', CONSTRAINT = 'purchase_line_financial_destination';
    END IF;
    NEW."financialClassification" := candidate.classification;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS classify_inserted_order_line ON public."purchaseOrderItems";
CREATE TRIGGER classify_inserted_order_line BEFORE INSERT ON public."purchaseOrderItems"
  FOR EACH ROW EXECUTE FUNCTION private.classify_inserted_order_line();

CREATE OR REPLACE FUNCTION private.inherit_purchase_classification() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE origin_project integer; legacy_order boolean; draft_receipt boolean; candidate record;
BEGIN
  IF TG_TABLE_NAME = 'receiptItems' THEN
    -- A correction can be re-entered from an old receipt whose substituted
    -- article had its own classification before the order snapshot existed.
    SELECT prior."financialClassification" INTO NEW."financialClassification"
    FROM public.receipts correction JOIN public.receipts original
      ON original.id = correction."correctsReceiptId" AND original."sourceId" = correction."sourceId"
    JOIN public."receiptItems" prior ON prior."receiptId" = original.id
    WHERE correction.id = NEW."receiptId" AND correction."sourceType" = 'purchase_order'
      AND prior."sourceItemId" IS NOT DISTINCT FROM NEW."sourceItemId"
      AND prior."sapItemCode" IS NOT DISTINCT FROM NEW."sapItemCode"
      AND prior."financialClassification" IS NOT NULL
    ORDER BY prior.id LIMIT 1;
    IF FOUND THEN RETURN NEW; END IF;
    SELECT i."financialClassification" INTO NEW."financialClassification"
    FROM public.receipts r JOIN public."purchaseOrderItems" i
      ON r."sourceType" = 'purchase_order' AND r."sourceId" = i."purchaseOrderId"
    WHERE r.id = NEW."receiptId" AND i.id = NEW."sourceItemId";
    IF NEW."financialClassification" IS NULL THEN
      -- Additional receipt lines have no approved order line to inherit.
      SELECT o."projectId", r.status = 'borrador', EXISTS (
        SELECT 1 FROM public."purchaseOrderItems" i WHERE i."purchaseOrderId" = o.id
          AND i."financialClassification"->>'source' = 'legacy'
      ) INTO origin_project, draft_receipt, legacy_order
      FROM public.receipts r JOIN public."purchaseOrders" o ON o.id = r."sourceId"
      WHERE r.id = NEW."receiptId" AND r."sourceType" = 'purchase_order';
      IF FOUND AND NEW."sourceItemId" IS NULL THEN
        SELECT * INTO candidate FROM private.classify_purchase_article(origin_project, NEW."sapItemCode", legacy_order);
        IF candidate.problem IS NOT NULL AND NOT draft_receipt THEN
          RAISE EXCEPTION USING MESSAGE = format('%s: %s', NEW."itemName", candidate.problem),
            ERRCODE = '23514', CONSTRAINT = 'purchase_line_financial_destination';
        END IF;
        IF candidate.problem IS NULL THEN NEW."financialClassification" := candidate.classification; END IF;
      END IF;
    END IF;
  ELSE
    SELECT coalesce(r."financialClassification", i."financialClassification") INTO NEW."financialClassification"
    FROM public.invoices f
    LEFT JOIN public."receiptItems" r ON r.id = NEW."receiptItemId" AND f."receiptId" = r."receiptId"
    LEFT JOIN public."purchaseOrderItems" i ON i.id = NEW."purchaseOrderItemId" AND i."purchaseOrderId" = f."purchaseOrderId"
    WHERE f.id = NEW."invoiceId";
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS inherit_order_finances ON public."receiptItems";
CREATE TRIGGER inherit_order_finances BEFORE INSERT ON public."receiptItems"
  FOR EACH ROW EXECUTE FUNCTION private.inherit_purchase_classification();
DROP TRIGGER IF EXISTS inherit_receipt_finances ON public."invoiceItems";
CREATE TRIGGER inherit_receipt_finances BEFORE INSERT ON public."invoiceItems"
  FOR EACH ROW EXECUTE FUNCTION private.inherit_purchase_classification();

CREATE OR REPLACE FUNCTION private.protect_purchase_classification() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'La clasificación financiera del documento ya está fijada.' USING ERRCODE = '23514';
END;
$$;
DO $$
DECLARE target_table text;
BEGIN
  FOREACH target_table IN ARRAY ARRAY['purchaseOrderItems','receiptItems','invoiceItems'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS protect_financial_classification ON public.%I', target_table);
    EXECUTE format('CREATE TRIGGER protect_financial_classification BEFORE UPDATE OF "financialClassification" ON public.%I
        FOR EACH ROW WHEN (OLD."financialClassification" IS NOT NULL AND
        NEW."financialClassification" IS DISTINCT FROM OLD."financialClassification")
        EXECUTE FUNCTION private.protect_purchase_classification()', target_table);
  END LOOP;
END;
$$;
COMMIT;
