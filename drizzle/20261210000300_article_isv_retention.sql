BEGIN;
SET LOCAL lock_timeout = '10s';
SELECT pg_advisory_xact_lock(hashtextextended('buildreq:article-isv-retention-15', 0));

-- Skip DDL on later starts, including deployments using a runtime role
-- with ordinary read/write grants after a separate migration.
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_attribute WHERE attrelid = 'public."sapCatalog"'::regclass
      AND attname = 'appliesIsvRetention15' AND NOT attisdropped
  ) THEN
    ALTER TABLE public."sapCatalog"
      ADD COLUMN "appliesIsvRetention15" boolean NOT NULL DEFAULT false;
  END IF;

  IF NOT EXISTS (
    SELECT FROM pg_attribute WHERE attrelid = 'public."invoiceItems"'::regclass
      AND attname = 'appliesIsvRetention15' AND NOT attisdropped
  ) THEN
    ALTER TABLE public."invoiceItems" ADD COLUMN "appliesIsvRetention15" boolean;
  END IF;
END
$migration$;
COMMIT;
