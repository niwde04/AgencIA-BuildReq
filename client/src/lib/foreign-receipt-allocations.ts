import { decimalToMinorUnits, hasAtMostDecimalPlaces } from "@shared/money";

type Distribution = { projectId: number; value: string; received: string };
type SavedDistribution = { projectId: number; quantity: string };
type AllocationRow = {
  projectId: number;
  projectName: string;
  pending: number;
  quantity: string;
};

function hundredths(value: string) {
  if (!value.trim()) return 0;
  if (
    !/^(?:\d{1,10}(?:\.\d*)?|\.\d+)$/.test(value) ||
    !hasAtMostDecimalPlaces(value, 2)
  )
    return NaN;
  return decimalToMinorUnits(value, 2);
}

export function foreignReceiptRows(
  plan: Distribution[],
  projects: ReadonlyMap<number, string>,
  receivedQuantity: string,
  edits?: Record<number, string>,
  saved?: SavedDistribution[]
): AllocationRow[] {
  const savedByProject = saved?.length
    ? new Map(saved.map(row => [row.projectId, row.quantity]))
    : undefined;
  return plan.map(row => {
    const pending =
      Math.max(0, hundredths(row.value) - hundredths(row.received)) / 100;
    const defaultQuantity = savedByProject
      ? (savedByProject.get(row.projectId) ?? "0")
      : plan.length === 1
        ? receivedQuantity
        : String(pending);
    return {
      projectId: row.projectId,
      projectName: projects.get(row.projectId) || `Proyecto ${row.projectId}`,
      pending,
      quantity: edits?.[row.projectId] ?? defaultQuantity,
    };
  });
}

export function validateForeignReceipt(
  rows: AllocationRow[],
  received: string
) {
  let total = 0;
  for (const row of rows) {
    const amount = hundredths(row.quantity);
    if (!Number.isFinite(amount))
      return `Ingrese una cantidad válida con hasta dos decimales para ${row.projectName}.`;
    if (amount > Math.round(row.pending * 100))
      return `La cantidad de ${row.projectName} supera su saldo pendiente.`;
    total += amount;
  }
  if (total !== hundredths(received))
    return "La suma por proyecto debe coincidir con la cantidad a recibir.";
  return "";
}

export function foreignReceiptTotal(rows: ReadonlyArray<{ quantity: string }>) {
  const total = rows.reduce((sum, row) => sum + hundredths(row.quantity), 0);
  return Number.isSafeInteger(total) ? String(total / 100) : undefined;
}
