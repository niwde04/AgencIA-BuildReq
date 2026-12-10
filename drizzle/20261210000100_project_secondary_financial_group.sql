ALTER TABLE public."projects"
  ADD COLUMN IF NOT EXISTS "useSecondaryFinancialGroup" boolean NOT NULL DEFAULT false;
