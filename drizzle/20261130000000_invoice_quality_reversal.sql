-- Install after the accounting reversal and contractual advance migrations.
ALTER TABLE "invoiceAccountingReversals" ADD COLUMN IF NOT EXISTS scope text NOT NULL
  DEFAULT 'standard' CHECK (scope IN ('standard','quality_only'));

-- Each submitted amount records the editor and original decision; the reversal contains the original invoice.
CREATE TABLE IF NOT EXISTS private.invoice_quality_corrections (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reversal_id integer NOT NULL REFERENCES "invoiceAccountingReversals"(id) ON DELETE RESTRICT,
  actor_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  previous_amount numeric(14,2) NOT NULL CHECK (previous_amount >= 0),
  amount numeric(14,2) NOT NULL CHECK (amount > 0 AND amount <> previous_amount),
  transaction_id bigint NOT NULL DEFAULT txid_current(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoice_quality_corrections_reversal_idx
  ON private.invoice_quality_corrections (reversal_id, id DESC);
ALTER TABLE private.invoice_quality_corrections ENABLE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS immutable_quality_correction ON private.invoice_quality_corrections;
CREATE TRIGGER immutable_quality_correction BEFORE UPDATE OR DELETE ON private.invoice_quality_corrections
  FOR EACH ROW EXECUTE FUNCTION private.retention_immutable();

CREATE OR REPLACE FUNCTION private.invoice_quality_reversal_active(p_invoice_id integer)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT 1 FROM invoices i WHERE i.id=p_invoice_id
      AND i.status IN ('pendiente_contabilizar','rechazada','revisada')
      AND (SELECT r.scope FROM "invoiceAccountingReversals" r WHERE r."invoiceId"=i.id
           ORDER BY r.id DESC LIMIT 1)='quality_only'
  )
$$;

-- The exception applies only to a fully consumed, traceable contractual deduction.
CREATE OR REPLACE FUNCTION private.invoice_quality_advance_matches(p_invoice_id integer)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT 1 FROM invoices i
    JOIN "invoiceContractualAmortizations" c ON c."invoiceId"=i.id AND c."purchaseOrderId"=i."purchaseOrderId"
    JOIN "invoiceDocumentAdjustments" d ON d.id=c."invoiceDocumentAdjustmentId" AND d."invoiceId"=i.id
    WHERE i.id=p_invoice_id AND c.treatment='contractual' AND d."adjustmentType"='advance_amortization'
      AND c.amount>0 AND c.amount=d.amount AND c.amount=round(c.amount,2)
      AND c."baseAmount"=d."baseAmount"
      AND c.amount=(SELECT sum(p.amount) FROM "purchaseOrderAdvanceApplications" p WHERE p."invoiceId"=i.id)
      AND NOT EXISTS (
        SELECT 1 FROM "purchaseOrderAdvanceApplications" p
        JOIN "purchaseOrderAdvances" a ON a.id=p."purchaseOrderAdvanceId"
        WHERE p."invoiceId"=i.id AND (
          p."applicationMode" <> 'contractual' OR p."invoiceDocumentAdjustmentId" IS DISTINCT FROM d.id
          OR a."applicationMode" <> 'contractual' OR a."cancelledAt" IS NOT NULL
          OR a."purchaseOrderId" <> i."purchaseOrderId" OR a."projectId" <> i."projectId"
          OR a."supplierId" IS DISTINCT FROM i."supplierId" OR a.currency <> i.currency
        )
      )
  )
$$;

CREATE OR REPLACE FUNCTION private.assert_invoice_reversal_dependencies(
  p_invoice_id integer, p_receipt_id integer, p_standard boolean
)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "treasuryPaymentItems" t JOIN "treasuryPaymentBatches" b ON b.id=t."batchId"
      WHERE (t."invoiceId"=p_invoice_id OR t."qualityRetentionReleaseId" IN (
        SELECT q.id FROM "qualityRetentionReleases" q JOIN "invoiceDocumentAdjustments" a
          ON a.id=q."invoiceDocumentAdjustmentId" WHERE a."invoiceId"=p_invoice_id))
      AND (t.status IN ('pagada','con_diferencia','contabilizada') OR coalesce(t."bankPaidAmount",0)>0
        OR (t."activeReservation" AND b.status<>'anulado'))) THEN
    RAISE EXCEPTION 'La factura tiene pagos o reservas' USING ERRCODE='BR005';
  END IF;
  IF p_standard AND (EXISTS (SELECT 1 FROM "purchaseOrderAdvanceApplications" WHERE "invoiceId"=p_invoice_id)
      OR EXISTS (SELECT 1 FROM "invoiceContractualAmortizations" WHERE "invoiceId"=p_invoice_id)) THEN
    RAISE EXCEPTION 'La factura tiene anticipos o amortización comprometida' USING ERRCODE='BR006';
  END IF;
  IF EXISTS (SELECT 1 FROM "financialNotes" n WHERE n.origin<>'retentions' AND n.status<>'anulada'
      AND n."deletedAt" IS NULL AND (n."sourceInvoiceId"=p_invoice_id OR n.id IN (
        SELECT "noteId" FROM "financialNoteInvoices" WHERE "invoiceId"=p_invoice_id))) THEN
    RAISE EXCEPTION 'La factura tiene notas activas' USING ERRCODE='BR007';
  END IF;
  IF EXISTS (SELECT 1 FROM "qualityRetentionReleases" q JOIN "invoiceDocumentAdjustments" a
      ON a.id=q."invoiceDocumentAdjustmentId" WHERE a."invoiceId"=p_invoice_id
      AND q.status NOT IN ('cancelled','rejected')) THEN
    RAISE EXCEPTION 'La factura tiene liberaciones de calidad activas' USING ERRCODE='BR008';
  END IF;
  IF EXISTS (SELECT 1 FROM "reverseLogistics" WHERE "sourceReceiptId"=p_receipt_id
      AND status<>'rechazada') THEN
    RAISE EXCEPTION 'La factura tiene devoluciones activas' USING ERRCODE='BR009';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.revert_accounted_invoice(
  p_invoice_id integer, p_actor_id integer, p_reason text, p_scope text
) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  v_invoice invoices%ROWTYPE;
  v_order integer;
  v_reversal integer;
  v_count integer;
  v_now timestamptz := now();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE id=p_actor_id AND "isActive" AND role='admin'
      AND lower(btrim(email))='ed_barah@hotmail.com') THEN
    RAISE EXCEPTION 'Reversión no autorizada' USING ERRCODE='BR001';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 2000 THEN
    RAISE EXCEPTION 'Motivo inválido' USING ERRCODE='BR002';
  END IF;
  IF p_scope IS NULL OR p_scope NOT IN ('standard','quality_only') THEN
    RAISE EXCEPTION 'Alcance de reversión inválido' USING ERRCODE='BR010';
  END IF;
  SELECT "purchaseOrderId" INTO v_order FROM invoices WHERE id=p_invoice_id;
  PERFORM id FROM "purchaseOrders" WHERE id=v_order FOR UPDATE;
  PERFORM id FROM "purchaseOrderAdvances" WHERE "purchaseOrderId"=v_order ORDER BY id FOR UPDATE;
  SELECT * INTO v_invoice FROM invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Factura no encontrada' USING ERRCODE='BR003'; END IF;
  IF v_invoice.status<>'registrada' THEN
    RAISE EXCEPTION 'La factura cambió de estado' USING ERRCODE='BR004';
  END IF;
  PERFORM private.assert_invoice_reversal_dependencies(p_invoice_id,v_invoice."receiptId",p_scope='standard');
  IF p_scope='quality_only' THEN
    IF NOT private.invoice_quality_advance_matches(p_invoice_id)
        OR EXISTS (SELECT 1 FROM "invoiceDocumentAdjustments" WHERE "invoiceId"=p_invoice_id AND "adjustmentType"='quality_retention')
        OR v_invoice."netPayable"<=0 OR v_invoice.subtotal<=0
        OR v_invoice."otherRetentionTotal" IS DISTINCT FROM (
          SELECT amount FROM "invoiceDocumentAdjustments"
          WHERE "invoiceId"=p_invoice_id AND "adjustmentType"='advance_amortization')
        OR v_invoice."netPayable" IS DISTINCT FROM (v_invoice.total-v_invoice."retentionTotal"
          -v_invoice."otherRetentionTotal"-v_invoice."documentDiscountTotal"
          -v_invoice."creditNoteTotal"+v_invoice."debitNoteTotal") THEN
      RAISE EXCEPTION 'Se requiere una factura con calidad omitida y amortización contractual íntegramente aplicada' USING ERRCODE='BR010';
    END IF;
  END IF;
  INSERT INTO "invoiceAccountingReversals" ("invoiceId","actorId",reason,"createdAt","invoiceSnapshot",scope)
    VALUES (p_invoice_id,p_actor_id,btrim(p_reason),v_now,to_jsonb(v_invoice),p_scope) RETURNING id INTO v_reversal;
  UPDATE "retentionDocuments" SET status='anulada',"voidedAt"=v_now,"voidedById"=p_actor_id,
      "voidReason"=btrim(p_reason),"reversalId"=v_reversal
    WHERE "invoiceId"=p_invoice_id AND status IN ('registrada','historico');
  GET DIAGNOSTICS v_count=ROW_COUNT;
  UPDATE invoices SET status='pendiente_contabilizar',"accountedAt"=NULL,"accountedById"=NULL,
      "accountingComment"=NULL,"submittedForAccountingAt"=v_now,
      "submittedForAccountingById"=p_actor_id,"updatedAt"=v_now WHERE id=p_invoice_id;
  RETURN jsonb_build_object('id',p_invoice_id,'status','pendiente_contabilizar',
    'reversalId',v_reversal,'voidedRetentionCount',v_count);
END $$;

CREATE OR REPLACE FUNCTION private.revert_accounted_invoice(p_invoice_id integer, p_actor_id integer, p_reason text)
RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog,public AS $$
  SELECT private.revert_accounted_invoice(p_invoice_id,p_actor_id,p_reason,'standard')
$$;

CREATE OR REPLACE FUNCTION private.set_invoice_quality_reversal_amount(
  p_invoice_id integer, p_actor_id integer, p_amount numeric
) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  v_invoice invoices%ROWTYPE;
  v_reversal "invoiceAccountingReversals"%ROWTYPE;
  v_previous numeric;
BEGIN
  SELECT * INTO v_invoice FROM invoices WHERE id=p_invoice_id FOR UPDATE;
  SELECT * INTO v_reversal FROM "invoiceAccountingReversals" WHERE "invoiceId"=p_invoice_id ORDER BY id DESC LIMIT 1;
  IF v_invoice.status IS DISTINCT FROM 'rechazada' OR v_reversal.scope IS DISTINCT FROM 'quality_only' THEN
    RAISE EXCEPTION 'La factura no está en revisión de calidad' USING ERRCODE='BR011';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM users u WHERE u.id=p_actor_id AND u."isActive" AND (
    u.role='admin' OR u."buildreqRole"='administracion_central' OR (u."buildreqRole"='administrador_proyecto'
      AND (EXISTS (SELECT 1 FROM "userProjectAssignments" a WHERE a."userId"=u.id AND a."projectId"=v_invoice."projectId")
        OR (u."assignedProjectId"=v_invoice."projectId" AND NOT EXISTS (
          SELECT 1 FROM "userProjectAssignments" a WHERE a."userId"=u.id)))))) THEN
    RAISE EXCEPTION 'Sin autorización para editar la calidad de esta factura' USING ERRCODE='BR012';
  END IF;
  IF p_amount IS NULL OR p_amount<=0 OR p_amount<>round(p_amount,2)
      OR p_amount>least(v_invoice.subtotal,(v_reversal."invoiceSnapshot"->>'netPayable')::numeric) THEN
    RAISE EXCEPTION 'El importe de calidad debe estar en centavos y caber en el subtotal y el neto original' USING ERRCODE='BR011';
  END IF;
  SELECT amount INTO v_previous FROM "invoiceDocumentAdjustments" WHERE "invoiceId"=p_invoice_id AND "adjustmentType"='quality_retention';
  IF v_previous=p_amount THEN RETURN; END IF;
  INSERT INTO private.invoice_quality_corrections(reversal_id,actor_id,previous_amount,amount)
    VALUES (v_reversal.id,p_actor_id,coalesce(v_previous,0),p_amount);
  INSERT INTO "invoiceDocumentAdjustments" ("invoiceId","adjustmentType","inputMode",percentage,"baseAmount",amount)
    VALUES (p_invoice_id,'quality_retention','amount',round(100*p_amount/v_invoice.subtotal,8),v_invoice.subtotal,p_amount)
    ON CONFLICT ("invoiceId","adjustmentType") DO UPDATE SET percentage=excluded.percentage,
      amount=excluded.amount,"updatedAt"=now();
  UPDATE invoices SET "otherRetentionTotal"=(v_reversal."invoiceSnapshot"->>'otherRetentionTotal')::numeric+p_amount,
      "netPayable"=(v_reversal."invoiceSnapshot"->>'netPayable')::numeric-p_amount,"updatedAt"=now()
    WHERE id=p_invoice_id;
END $$;

-- The active reversal is the latest immutable reversal while the invoice is in the review cycle.
CREATE OR REPLACE FUNCTION private.guard_invoice_quality_review() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  v_reversal "invoiceAccountingReversals"%ROWTYPE;
  v_amount numeric;
  v_change_tx bigint;
  v_allowed_fields text[];
BEGIN
  IF OLD.status NOT IN ('rechazada','revisada','pendiente_contabilizar') THEN
    RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
  END IF;
  SELECT * INTO v_reversal FROM "invoiceAccountingReversals" WHERE "invoiceId"=OLD.id ORDER BY id DESC LIMIT 1;
  IF v_reversal.scope IS DISTINCT FROM 'quality_only' THEN
    RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'La factura conserva la amortización contractual durante la corrección de calidad' USING ERRCODE='BR011';
  END IF;
  SELECT amount,transaction_id INTO v_amount,v_change_tx FROM private.invoice_quality_corrections
    WHERE reversal_id=v_reversal.id ORDER BY id DESC LIMIT 1;
  IF (NEW."otherRetentionTotal" IS DISTINCT FROM (v_reversal."invoiceSnapshot"->>'otherRetentionTotal')::numeric+coalesce(v_amount,0)
      OR NEW."netPayable" IS DISTINCT FROM (v_reversal."invoiceSnapshot"->>'netPayable')::numeric-coalesce(v_amount,0)) THEN
    RAISE EXCEPTION 'Los importes no corresponden a la corrección de calidad' USING ERRCODE='BR011';
  END IF;
  IF OLD.status=NEW.status THEN
    IF OLD.status<>'rechazada' OR v_change_tx IS DISTINCT FROM txid_current() THEN
      RAISE EXCEPTION 'Use el registro de calidad durante esta revisión' USING ERRCODE='BR011';
    END IF;
    v_allowed_fields := ARRAY['otherRetentionTotal','netPayable','updatedAt'];
  ELSE
    IF NOT ((OLD.status='pendiente_contabilizar' AND NEW.status IN ('rechazada','registrada'))
       OR (OLD.status='rechazada' AND NEW.status='revisada')
       OR (OLD.status='revisada' AND NEW.status IN ('pendiente_contabilizar','rechazada'))) THEN
      RAISE EXCEPTION 'Transición inválida durante la revisión de calidad' USING ERRCODE='BR011';
    END IF;
    IF NEW.status<>'rechazada' AND (v_amount IS NULL OR NOT EXISTS (
      SELECT 1 FROM "invoiceDocumentAdjustments" WHERE "invoiceId"=OLD.id
        AND "adjustmentType"='quality_retention' AND amount=v_amount AND "baseAmount"=NEW.subtotal
    )) THEN
      RAISE EXCEPTION 'Registre la calidad antes de continuar con la factura' USING ERRCODE='BR011';
    END IF;
    IF NEW.status='registrada' THEN
      PERFORM private.assert_invoice_reversal_dependencies(OLD.id,OLD."receiptId",false);
      IF NOT private.invoice_quality_advance_matches(OLD.id) THEN
        RAISE EXCEPTION 'La amortización contractual cambió durante la revisión' USING ERRCODE='BR010';
      END IF;
    END IF;
    v_allowed_fields := ARRAY['status','updatedAt','reviewedById','reviewedAt','submittedForAccountingAt',
      'submittedForAccountingById','accountedAt','accountedById','accountingComment',
      'rejectedById','rejectedAt','rejectionComment'];
  END IF;
  IF (to_jsonb(NEW)-v_allowed_fields) IS DISTINCT FROM (to_jsonb(OLD)-v_allowed_fields) THEN
    RAISE EXCEPTION 'Esta reversión permite corregir únicamente la calidad' USING ERRCODE='BR011';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_invoice_quality_review ON invoices;
CREATE TRIGGER guard_invoice_quality_review BEFORE UPDATE OR DELETE ON invoices
  FOR EACH ROW EXECUTE FUNCTION private.guard_invoice_quality_review();

CREATE OR REPLACE FUNCTION private.guard_invoice_quality_child() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  v_old_invoice integer;
  v_new_invoice integer;
  v_invoice invoices%ROWTYPE;
  v_reversal "invoiceAccountingReversals"%ROWTYPE;
  v_quality_amount numeric;
BEGIN
  IF TG_TABLE_NAME='attachments' THEN
    IF TG_OP<>'INSERT' AND OLD."entityType"='invoice' THEN v_old_invoice := OLD."entityId"; END IF;
    IF TG_OP<>'DELETE' AND NEW."entityType"='invoice' THEN v_new_invoice := NEW."entityId"; END IF;
  ELSE
    IF TG_OP<>'INSERT' THEN v_old_invoice := OLD."invoiceId"; END IF;
    IF TG_OP<>'DELETE' THEN v_new_invoice := NEW."invoiceId"; END IF;
  END IF;
  -- Also lock registered invoices: the status may change while a concurrent child writer waits.
  FOR v_invoice IN SELECT * FROM invoices WHERE id IN (v_old_invoice,v_new_invoice) ORDER BY id FOR UPDATE LOOP
    IF v_invoice.status NOT IN ('rechazada','revisada','pendiente_contabilizar') THEN CONTINUE; END IF;
    SELECT * INTO v_reversal FROM "invoiceAccountingReversals" WHERE "invoiceId"=v_invoice.id ORDER BY id DESC LIMIT 1;
    IF v_reversal.scope IS DISTINCT FROM 'quality_only' THEN CONTINUE; END IF;
    IF TG_TABLE_NAME='invoiceDocumentAdjustments' AND TG_OP IN ('INSERT','UPDATE') AND v_invoice.status='rechazada' THEN
      IF NEW."adjustmentType"='quality_retention' AND NEW."invoiceId"=v_invoice.id
          AND NEW."inputMode"='amount' AND NEW."baseAmount"=v_invoice.subtotal
          AND NEW.percentage=round(100*NEW.amount/v_invoice.subtotal,8) THEN
        SELECT amount INTO v_quality_amount FROM private.invoice_quality_corrections
          WHERE reversal_id=v_reversal.id AND transaction_id=txid_current() ORDER BY id DESC LIMIT 1;
        IF NEW.amount=v_quality_amount THEN
          IF TG_OP='INSERT' THEN CONTINUE; END IF;
          IF (to_jsonb(OLD)-ARRAY['percentage','amount','updatedAt'])=(to_jsonb(NEW)-ARRAY['percentage','amount','updatedAt']) THEN CONTINUE; END IF;
        END IF;
      END IF;
    END IF;
    RAISE EXCEPTION 'Las líneas, soportes y anticipos están cerrados durante la corrección de calidad' USING ERRCODE='BR011';
  END LOOP;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['invoiceRetentions','invoiceItems','invoiceOtherCharges','invoiceDocumentAdjustments','attachments',
      'purchaseOrderAdvanceApplications','invoiceContractualAmortizations','treasuryPaymentItems'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS guard_invoice_quality_child ON %I',t);
    EXECUTE format('CREATE TRIGGER guard_invoice_quality_child BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION private.guard_invoice_quality_child()',t);
  END LOOP;
END $$;

-- All writers are invoker-rights and backend-only, including in projects with custom default grants.
DO $$ DECLARE grantee text; fn regprocedure; BEGIN
  FOREACH grantee IN ARRAY ARRAY['PUBLIC','anon','authenticated'] LOOP
    IF grantee='PUBLIC' OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname=grantee) THEN
      EXECUTE format('REVOKE ALL ON private.invoice_quality_corrections, private.invoice_quality_corrections_id_seq FROM %s',grantee);
      FOREACH fn IN ARRAY ARRAY[
        'private.revert_accounted_invoice(integer,integer,text,text)'::regprocedure,
        'private.revert_accounted_invoice(integer,integer,text)'::regprocedure,
        'private.set_invoice_quality_reversal_amount(integer,integer,numeric)'::regprocedure,
        'private.invoice_quality_reversal_active(integer)'::regprocedure,
        'private.assert_invoice_reversal_dependencies(integer,integer,boolean)'::regprocedure,
        'private.invoice_quality_advance_matches(integer)'::regprocedure,
        'private.guard_invoice_quality_review()'::regprocedure,
        'private.guard_invoice_quality_child()'::regprocedure] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s',fn,grantee);
      END LOOP;
    END IF;
  END LOOP;
END $$;
