export const ARTICLE_COST_STATUSES = [
  "provisional",
  "pendiente_nacionalizar",
  "definitivo",
  "anulado",
] as const;

export type ArticleCostStatus = (typeof ARTICLE_COST_STATUSES)[number];

export const ARTICLE_COST_STATUS_LABELS: Record<ArticleCostStatus, string> = {
  provisional: "Provisional",
  pendiente_nacionalizar: "Pendiente de nacionalizar",
  definitivo: "Contabilizado",
  anulado: "Anulado",
};

/** Statuses that can be the last cost of an article. */
export const ARTICLE_COST_ELIGIBLE_STATUSES = [
  "provisional",
  "definitivo",
] as const;

const ARTICLE_COST_VIEWER_ROLES = new Set([
  "administracion_central",
  "jefe_bodega_central",
  "administrador_proyecto",
  "contable",
  "financiero",
  "gerente",
  "superintendente",
  "superintendente_aprobador",
]);

export function isArticleCostEligibleStatus(
  status: string | null | undefined
): boolean {
  return (
    typeof status === "string" &&
    (ARTICLE_COST_ELIGIBLE_STATUSES as readonly string[]).includes(status)
  );
}

export function getInitialArticleCostStatus(
  purchaseType: string | null | undefined
): "provisional" | "pendiente_nacionalizar" {
  return purchaseType === "extranjera"
    ? "pendiente_nacionalizar"
    : "provisional";
}

function toFiniteNumber(value: string | number | null | undefined) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatRoundedPercent(value: number) {
  // Half away from zero; the epsilon absorbs binary noise such as 10.004999999.
  const rounded =
    (Math.sign(value) * Math.round(Math.abs(value) * 100 + 1e-7)) / 100;
  return (Object.is(rounded, -0) ? 0 : rounded).toFixed(2);
}

/** (current - previous) / previous × 100 with two decimals, or null without a usable reference. */
export function calculateArticleCostVariationPercent(
  previous: string | number | null | undefined,
  current: string | number | null | undefined
): string | null {
  const previousValue = toFiniteNumber(previous);
  const currentValue = toFiniteNumber(current);
  if (previousValue === null || currentValue === null || previousValue === 0) {
    return null;
  }
  return formatRoundedPercent(
    ((currentValue - previousValue) * 100) / previousValue
  );
}

export function canViewArticleCosts(
  user:
    | { role?: string | null; buildreqRole?: string | null }
    | null
    | undefined
): boolean {
  if (!user) return false;
  if (user.role === "admin") return true;
  return Boolean(
    user.buildreqRole && ARTICLE_COST_VIEWER_ROLES.has(user.buildreqRole)
  );
}
