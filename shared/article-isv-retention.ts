import { decimalToMinorUnits } from "./money";
import {
  parsePurchaseOrderTaxBreakdown,
  type PurchaseOrderTaxBreakdownEntry,
} from "./purchase-orders";

type ArticleIsvLine = {
  id: number;
  itemName?: string | null;
  currentSapItemCode?: string | null;
  originalSapItemCode?: string | null;
  subtotal?: number | string | null;
  appliesIsvRetention15?: boolean | null;
  taxCode?: string | null;
  taxAmount?: number | string | null;
  taxBreakdown?: PurchaseOrderTaxBreakdownEntry[] | string | null;
};

type SavedRt15 = {
  invoiceItemId?: number | null;
  retentionCode?: string | null;
  percentage?: string | number | null;
  baseAmount?: string | number | null;
  amount?: string | number | null;
};

export function isRt15Code(code: string | null | undefined): boolean {
  return code?.trim().toUpperCase() === "RT15";
}

export function isArticleRt15Retention(value: {
  taxCode?: string | null;
  ratePercent?: number | string | null;
}): boolean {
  return isRt15Code(value.taxCode) && Number(value.ratePercent) === 15;
}

export function articleRt15Amount(
  subtotal: string | number | null | undefined
): number {
  const base = BigInt(decimalToMinorUnits(subtotal, 4));
  const retained = (base * BigInt(15) + BigInt(50)) / BigInt(100);
  return Number(retained) / 10000;
}

export function requiresArticleRt15(item: ArticleIsvLine): boolean {
  if (item.appliesIsvRetention15 !== true) return false;
  const breakdown = parsePurchaseOrderTaxBreakdown(item.taxBreakdown);
  if (breakdown.length) {
    return breakdown.some(
      entry =>
        entry.taxType === "base" &&
        entry.fiscalCategory === "gravado" &&
        entry.amount > 0
    );
  }
  // Older invoices may carry only the base tax code and its total.
  const code = item.taxCode?.trim().toLowerCase();
  return (
    (code === "isv_15" || code === "isv_18" || code === "isv_4") &&
    Number(item.taxAmount) > 0
  );
}

export function getArticleRt15Issue(
  items: ArticleIsvLine[],
  retentions: SavedRt15[]
): string | null {
  // An invoice closed before this rule has no RT15 eligibility snapshot.
  if (!items.some(item => typeof item.appliesIsvRetention15 === "boolean"))
    return null;
  const lines = new Map(items.map(item => [item.id, item]));
  const covered = new Set<number>();
  const label = (item: ArticleIsvLine) =>
    item.currentSapItemCode ||
    item.originalSapItemCode ||
    item.itemName ||
    String(item.id);
  for (const retention of retentions) {
    if (!isRt15Code(retention.retentionCode)) continue;
    const item =
      retention.invoiceItemId == null
        ? undefined
        : lines.get(retention.invoiceItemId);
    if (!item)
      return "Asigne RT15 (15 %) a la línea del artículo que corresponda.";
    if (!requiresArticleRt15(item))
      return `El artículo ${label(item)} no admite RT15 (15 %) en esta línea.`;
    if (
      !isArticleRt15Retention({
        taxCode: retention.retentionCode,
        ratePercent: retention.percentage,
      })
    ) {
      return `La tasa de RT15 para el artículo ${label(item)} debe ser 15 %.`;
    }
    const subtotal = Number(item.subtotal);
    if (!(subtotal > 0) || Number(retention.baseAmount) !== subtotal) {
      return `La base de RT15 debe coincidir con el subtotal de la línea del artículo ${label(item)}.`;
    }
    if (
      retention.amount !== undefined &&
      Number(retention.amount) !== articleRt15Amount(subtotal)
    ) {
      return `El monto de RT15 para el artículo ${label(item)} debe ser el 15 % de su subtotal.`;
    }
    if (covered.has(item.id))
      return `RT15 está duplicada en la línea del artículo ${label(item)}.`;
    covered.add(item.id);
  }
  const missing = items.filter(
    item => requiresArticleRt15(item) && !covered.has(item.id)
  );
  if (!missing.length) return null;
  return `Registre RT15 (15 %) en las líneas pendientes: ${missing.map(label).join(", ")}.`;
}
