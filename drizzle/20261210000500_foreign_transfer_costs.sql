BEGIN;
CREATE TABLE IF NOT EXISTS public."foreignTransferCosts" (
  "transferId" integer NOT NULL REFERENCES public.transfers(id),
  "requestItemId" integer NOT NULL REFERENCES public."transferRequestItems"(id),
  "shipmentId" integer NOT NULL REFERENCES public."foreignShipments"(id),
  "sapItemCode" varchar(50) NOT NULL,
  "unitCostHnl" numeric(24,8) NOT NULL CHECK ("unitCostHnl" >= 0),
  "totalHnl" numeric(24,2) NOT NULL CHECK ("totalHnl" >= 0),
  PRIMARY KEY ("transferId", "requestItemId")
);
CREATE INDEX IF NOT EXISTS foreign_transfer_cost_code_idx ON public."foreignTransferCosts" ("sapItemCode","requestItemId");
ALTER TABLE public."foreignTransferCosts" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."foreignTransferCosts" FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON public."foreignTransferCosts" FROM %I',role_name);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    GRANT SELECT, INSERT ON public."foreignTransferCosts" TO service_role;
  END IF;
END $$;

-- Freeze the latest posted cost at dispatch. A later transfer can inherit the
-- snapshot only after goods have actually arrived in its origin project/store.
CREATE OR REPLACE FUNCTION public.buildreq_capture_foreign_transfer_costs()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.status <> 'confirmado' THEN RETURN NEW; END IF;
  -- Existing, already valued stock remains transferable while a newer shipment
  -- waits for accounting. Block only the portion still awaiting a posted cost.
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT "sourceProjectId" AS project, "sourceWarehouseId" AS warehouse, "sapItemCode" AS sku,
        nullif(btrim("sourceStorageLocation"),'') AS location, sum(quantity) AS requested
      FROM public."transferRequestItems" WHERE "transferRequestId"=NEW."transferRequestId"
      GROUP BY 1,2,3,4
    ) item
    CROSS JOIN LATERAL (
      SELECT sum(a.quantity - coalesce((
        SELECT sum(returned.quantity) FROM public."foreignReturnAllocations" returned
        WHERE returned."receiptItemId"=a."receiptItemId" AND returned."projectId"=a."projectId"
      ),0)) AS waiting
      FROM public."foreignReceiptAllocations" a
      JOIN public."receiptItems" ri ON ri.id=a."receiptItemId"
      JOIN public.receipts r ON r.id=ri."receiptId"
      JOIN public."purchaseOrderItems" oi ON oi.id=ri."sourceItemId"
      WHERE a."projectId"=item.project AND ri."warehouseId"=item.warehouse
        AND coalesce(ri."sapItemCode",oi."currentSapItemCode",oi."originalSapItemCode")=item.sku
        AND (item.location IS NULL OR nullif(btrim(ri."storageLocation"),'')=item.location)
        AND r.status IN ('parcial','completa','cierre_incompleto')
        AND NOT EXISTS (SELECT 1 FROM public."foreignLandedCosts" c
          WHERE c."receiptItemId"=ri.id AND c."projectId"=a."projectId")
    ) pending
    WHERE pending.waiting>0 AND item.requested > (
      SELECT coalesce(sum(i."currentStock"),0)-pending.waiting FROM public."inventoryItems" i
      WHERE i."isActive" AND i."projectId"=item.project AND i."warehouseId"=item.warehouse AND i."sapItemCode"=item.sku
        AND (item.location IS NULL OR nullif(btrim(i."storageLocation"),'')=item.location)
    )
  ) THEN
    RAISE EXCEPTION 'La cantidad del traslado incluye mercancía pendiente de contabilizar su nacionalización.';
  END IF;
  INSERT INTO public."foreignTransferCosts"
    ("transferId","requestItemId","shipmentId","sapItemCode","unitCostHnl","totalHnl")
  SELECT NEW.id, item.id, cost.shipment, item."sapItemCode", cost.price, round(item.quantity*cost.price,2)
  FROM public."transferRequestItems" item
  CROSS JOIN LATERAL (
    SELECT source.shipment, source.price FROM (
      SELECT c."shipmentId" AS shipment,c."unitCostHnl" AS price,c."postedAt" AS at,c."receiptItemId" AS seq
      FROM public."foreignLandedCosts" c
      WHERE c."projectId"=item."sourceProjectId" AND c."warehouseId"=item."sourceWarehouseId"
        AND c."sapItemCode"=item."sapItemCode"
      UNION ALL
      SELECT c."shipmentId",c."unitCostHnl",r."createdAt",ri.id
      FROM public."foreignTransferCosts" c
      JOIN public.receipts r ON r."sourceType"='transfer' AND r."sourceId"=c."transferId"
      JOIN public."receiptItems" ri ON ri."receiptId"=r.id AND ri."sourceItemId"=c."requestItemId"
      JOIN public.transfers t ON t.id=c."transferId"
      JOIN public."transferRequests" tr ON tr.id=t."transferRequestId"
      WHERE c."sapItemCode"=item."sapItemCode" AND ri."warehouseId"=item."sourceWarehouseId"
        AND coalesce(CASE WHEN tr."destinationType"='proyecto' THEN tr."destinationProjectId" END,r."projectId")
          IS NOT DISTINCT FROM item."sourceProjectId"
        AND ri."quantityReceived">0 AND r.status NOT IN ('anulada','borrador') AND t.status<>'anulado'
    ) source ORDER BY source.at DESC,source.seq DESC,source.shipment DESC LIMIT 1
  ) cost
  WHERE item."transferRequestId"=NEW."transferRequestId" AND item.quantity>0
  ON CONFLICT ("transferId","requestItemId") DO NOTHING;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS buildreq_capture_foreign_transfer_costs ON public.transfers;
CREATE TRIGGER buildreq_capture_foreign_transfer_costs AFTER INSERT ON public.transfers
FOR EACH ROW EXECUTE FUNCTION public.buildreq_capture_foreign_transfer_costs();
COMMIT;
