import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import { formatDecimalAmount } from "@shared/money";
import { isArticleCostEligibleStatus } from "@shared/article-costs";

type RouterOutputs = inferRouterOutputs<AppRouter>;

export type ArticleCostHistoryResult = RouterOutputs["articles"]["costHistory"];
export type ArticleLatestCostView = NonNullable<
  ArticleCostHistoryResult["latest"]
>;
export type ArticleCostHistoryRowView =
  ArticleCostHistoryResult["history"]["items"][number];

export function isAvailableArticleCost(
  cost: ArticleLatestCostView | null | undefined
): cost is ArticleLatestCostView {
  return Boolean(
    cost &&
      isArticleCostEligibleStatus(cost.status) &&
      cost.unitCostHnl != null &&
      String(cost.unitCostHnl).trim() &&
      Number.isFinite(Number(cost.unitCostHnl))
  );
}

/** dd/mm/aaaa of an entry date (stored at local noon). */
export function formatArticleCostDate(
  value: Date | string | null | undefined
): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("es-HN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "America/Tegucigalpa",
  }).format(date);
}

/** Unit cost in lempiras with 2 to 4 decimals, e.g. "L 2,704.05". */
export function formatArticleUnitCost(
  value: string | number | null | undefined
): string {
  if (value === null || value === undefined || value === "") return "—";
  return `L ${formatDecimalAmount(value, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  })}`;
}

/** "+2.00 %", "-7.55 %", "0.00 %" or "—" without a reference. */
export function formatArticleCostVariation(
  value: string | null | undefined
): string {
  if (value === null || value === undefined || value === "") return "—";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "—";
  return `${numeric > 0 ? "+" : ""}${value} %`;
}
