/** Financial destination captured when the purchase order line is approved or issued. */
export type OrderFinancialClassification = {
  projectId: number | null;
  articleCode: string | null;
  principalGroupCode: string | null;
  hasSecondaryMapping?: boolean;
  appliedGroupCode: string | null;
  level2Code: string | null;
  level4Code: string | null;
  description: string | null;
  sapAccountCode: string | null;
  source: "principal" | "secondary" | "legacy";
};
