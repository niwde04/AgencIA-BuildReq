BEGIN;

ALTER TABLE public."financialGroups"
  ADD COLUMN IF NOT EXISTS "level4Code" varchar(20),
  ADD COLUMN IF NOT EXISTS "secondaryFinancialGroupCode" varchar(20);

CREATE UNIQUE INDEX IF NOT EXISTS financial_group_n2_n4_unique
  ON public."financialGroups" ("codN2", (coalesce("level4Code", "financialGroupCode")));

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_group_secondary_fk'
                 AND conrelid = 'public."financialGroups"'::regclass) THEN
    ALTER TABLE public."financialGroups" ADD CONSTRAINT financial_group_secondary_fk
      FOREIGN KEY ("secondaryFinancialGroupCode") REFERENCES public."financialGroups" ("financialGroupCode") ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_group_secondary_not_self'
                 AND conrelid = 'public."financialGroups"'::regclass) THEN
    ALTER TABLE public."financialGroups" ADD CONSTRAINT financial_group_secondary_not_self
      CHECK ("secondaryFinancialGroupCode" <> "financialGroupCode");
  END IF;
END $$;

COMMIT;
