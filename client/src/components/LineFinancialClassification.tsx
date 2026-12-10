import type { OrderFinancialClassification } from "@shared/order-financial-classification";

export function LineFinancialClassification({
  value,
  preview = false,
  problem,
}: {
  value?: OrderFinancialClassification | null;
  preview?: boolean;
  problem?: string | null;
}) {
  if (problem)
    return <p className="mt-1 text-sm text-destructive">{problem}</p>;
  if (!value?.articleCode && !value?.appliedGroupCode) return null;
  if (!value.appliedGroupCode) {
    return (
      <p className="mt-1 text-sm text-muted-foreground">Sin grupo financiero</p>
    );
  }
  return (
    <p className="mt-1 text-sm font-normal text-muted-foreground">
      {preview ? "Grupo previsto" : "Grupo aplicado"}
      {value.source === "secondary" ? " (secundario)" : ""}:{" "}
      {value.appliedGroupCode}
      {value.description ? ` · ${value.description}` : ""}
      {" · N2 "}
      {value.level2Code || "—"}
      {" / N4 "}
      {value.level4Code || "—"}
    </p>
  );
}
