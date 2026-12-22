import { z } from "zod";
import { foreignId, decimalUnits } from "./foreign-purchases";
import type { ConsumptionDistribution } from "./foreign-purchase-cost";

export const CLOSE_SOURCE_TYPES = [
  "shipment_line",
  "local_receipt_line",
  "service_invoice_line",
] as const;
export type CloseSourceType = (typeof CLOSE_SOURCE_TYPES)[number];
export const INVALID_PERIOD = "Indique un mes válido (AAAA-MM).";
const periodPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
export function closePeriodRange(period: string): {
  start: string;
  end: string;
} {
  if (!periodPattern.test(period)) throw new Error(INVALID_PERIOD);
  const start = new Date(period + "-01T06:00:00.000Z");
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}
export type CloseProjectTotal = {
  projectId: number;
  projectName: string;
  plannedHnl: string;
  consumptionHnl: string;
  differenceHnl: string;
};
function money(value: bigint) {
  const digits = (value < BigInt(0) ? -value : value)
    .toString()
    .padStart(3, "0");
  return (
    (value < BigInt(0) ? "-" : "") +
    digits.slice(0, -2) +
    "." +
    digits.slice(-2)
  );
}
export function closeTotalsByProject(
  lines: {
    planned: ConsumptionDistribution;
    consumption: ConsumptionDistribution;
  }[],
  projects: { id: number; name: string }[]
): {
  byProject: CloseProjectTotal[];
  plannedHnl: string;
  consumptionHnl: string;
} {
  const totals = new Map<number, { planned: bigint; consumption: bigint }>();
  const names = new Map(projects.map(p => [p.id, p.name]));
  for (const line of lines)
    for (const kind of ["planned", "consumption"] as const) {
      for (const part of line[kind].allocations) {
        const total = totals.get(part.projectId) ?? {
          planned: BigInt(0),
          consumption: BigInt(0),
        };
        total[kind] += decimalUnits(part.totalHnl, 2);
        totals.set(part.projectId, total);
      }
    }
  return {
    byProject: Array.from(totals, ([projectId, t]) => ({
      projectId,
      projectName: names.get(projectId) ?? `Proyecto ${projectId}`,
      plannedHnl: money(t.planned),
      consumptionHnl: money(t.consumption),
      differenceHnl: money(t.consumption - t.planned),
    })).sort(
      (a, b) =>
        a.projectName.localeCompare(b.projectName) || a.projectId - b.projectId
    ),
    plannedHnl: money(
      Array.from(totals.values()).reduce((s, t) => s + t.planned, BigInt(0))
    ),
    consumptionHnl: money(
      Array.from(totals.values()).reduce((s, t) => s + t.consumption, BigInt(0))
    ),
  };
}
export const closeQuantityPattern = /^\d{1,12}(?:\.\d{1,2})?$/;
const positive = z
  .string()
  .trim()
  .regex(
    /^\d{1,12}(?:\.\d{1,4})?$/,
    "Importe o cantidad con precisión no válida"
  )
  .refine(v => /[1-9]/.test(v), "Debe ser mayor que cero");
export const closeKeyInput = z.object({
  period: z.string().regex(periodPattern, INVALID_PERIOD),
  warehouseId: foreignId.nullable(),
});
export const closeSaveInput = closeKeyInput.extend({
  revision: z.number().int().min(0),
  note: z
    .string()
    .trim()
    .min(1, "Indique el motivo o el reporte de consumo.")
    .max(1000),
  lines: z
    .array(
      z
        .object({
          sourceType: z.enum(CLOSE_SOURCE_TYPES),
          sourceId: foreignId,
          mode: z.enum(["quantity", "percentage"]),
          allocations: z
            .array(z.object({ projectId: foreignId, value: positive }))
            .min(1)
            .max(4000),
        })
        .refine(
          line =>
            line.mode === "percentage" ||
            line.allocations.every(a => closeQuantityPattern.test(a.value)),
          "La cantidad consumida admite hasta dos decimales."
        )
    )
    .min(1)
    .max(4000),
});
export const closeApproveInput = closeKeyInput.extend({
  revision: z.number().int().min(0),
  note: z.string().trim().max(1000),
});
export const closeReopenInput = closeKeyInput.extend({
  revision: z.number().int().positive(),
  note: z
    .string()
    .trim()
    .min(1, "Indique el motivo para reabrir el cierre.")
    .max(1000),
});
