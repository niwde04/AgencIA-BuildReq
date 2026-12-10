BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE TABLE IF NOT EXISTS public."foreignReturnAllocations" (
  "returnItemId" integer NOT NULL REFERENCES public."reverseLogisticsItems"(id) ON DELETE RESTRICT,
  "receiptItemId" integer NOT NULL,
  "projectId" integer NOT NULL,
  quantity numeric(12,2) NOT NULL CHECK (quantity > 0),
  PRIMARY KEY ("returnItemId", "projectId"),
  FOREIGN KEY ("receiptItemId", "projectId")
    REFERENCES public."foreignReceiptAllocations" ("receiptItemId", "projectId") ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS foreign_return_source_project_idx ON public."foreignReturnAllocations" ("receiptItemId","projectId");
ALTER TABLE public."foreignReturnAllocations" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."foreignReturnAllocations" FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON public."foreignReturnAllocations" FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON public."foreignReturnAllocations" FROM authenticated;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN
    GRANT SELECT,INSERT ON public."foreignReturnAllocations" TO service_role;
  END IF;
END $$;
COMMIT;
