import { z } from "zod";
import { isProcurementApproverRole } from "./buildreq-roles";

type Role = { role?: string | null; buildreqRole?: string | null };
export function foreignPurchaseCapabilities(user?: Role | null) {
  const valid = Boolean(user) && !isProcurementApproverRole(user?.buildreqRole);
  const admin = valid && user?.role === "admin";
  const role = valid ? user?.buildreqRole : undefined;
  const review = admin;
  const central = role === "administracion_central";
  const prepare = admin || central || role === "administrador_proyecto";
  const post = role === "contable";
  return {
    read:
      prepare ||
      post ||
      role === "jefe_bodega_central" ||
      role === "bodeguero_proyecto" ||
      role === "financiero",
    prepare,
    review,
    post,
    manageTags: admin || central || post,
  };
}
export const foreignId = z.number().int().positive().max(2147483647);
export const foreignOrderInput = z.object({ orderId: foreignId });
const decimal = (integerDigits: number, scale: number) =>
  z
    .string()
    .trim()
    .regex(
      new RegExp("^\\d{1," + integerDigits + "}(?:\\.\\d{1," + scale + "})?$"),
      "Importe o cantidad con precisión no válida"
    );
const positive = (integerDigits: number, scale: number) =>
  decimal(integerDigits, scale).refine(
    v => /[1-9]/.test(v),
    "Debe ser mayor que cero"
  );
const date = z.string().date();
export const allocationInput = foreignOrderInput.extend({
  warehouseId: foreignId.nullish(),
  allocations: z
    .array(
      z.object({
        orderItemId: foreignId,
        projectId: foreignId,
        value: positive(10, 4),
      })
    )
    .max(4000),
});
export const transitInput = foreignOrderInput.extend({
  reference: z.string().trim().min(1).max(100),
  documentDate: date,
  exchangeRate: positive(9, 8),
});
export const costTagInput = z.object({
  id: foreignId.optional(),
  name: z.string().trim().min(1).max(100),
  account: z.string().trim().max(80),
  sapCode: z.string().trim().max(80),
  active: z.boolean(),
});
export const shipmentInput = z.object({
  id: foreignId.optional(),
  revision: foreignId.optional(),
  reference: z.string().trim().min(1).max(120),
  receiptIds: z.array(foreignId).min(1).max(80),
  charges: z
    .array(
      z.object({
        tagId: foreignId,
        document: z.string().trim().min(1).max(120),
        amount: positive(12, 2),
        recoverableTax: decimal(12, 2),
        orderId: foreignId.nullish(),
      })
    )
    .max(200),
  rateSource: z.enum(["receipt", "transit"]),
});
export const shipmentAction = z.object({
  id: foreignId,
  revision: foreignId,
  action: z.enum(["submit", "approve", "return", "post"]),
  confirmAmounts: z.boolean().optional(),
  note: z.string().trim().max(1000),
});
export const consumptionInput = z
  .object({
    id: foreignId,
    revision: foreignId,
    note: z.string().trim().min(1, "Indique el motivo del ajuste.").max(1000),
    lines: z
      .array(
        z.object({
          lineId: foreignId,
          mode: z.enum(["quantity", "percentage"]),
          allocations: z
            .array(
              z.object({
                projectId: foreignId,
                value: positive(12, 4),
              })
            )
            .min(1)
            .max(4000),
        })
      )
      .min(1)
      .max(4000),
  })
  .refine(
    input =>
      input.lines.reduce((count, line) => count + line.allocations.length, 0) <=
      4000,
    {
      message: "El ajuste excede el máximo de 4000 asignaciones.",
    }
  );
export type ShipmentStatus = "draft" | "review" | "approved" | "posted";
export type ShipmentCharge = z.infer<typeof shipmentInput>["charges"][number];
export function decimalUnits(value: string, scale: number): bigint {
  const [whole, fraction = ""] = value.split(".");
  if (
    !/^\d+$/.test(whole) ||
    !/^\d*$/.test(fraction) ||
    /[1-9]/.test(fraction.slice(scale))
  )
    throw new Error("La cantidad excede la precisión admitida");
  return BigInt(whole + fraction.slice(0, scale).padEnd(scale, "0"));
}
export function netChargeHnl(
  charge: Pick<ShipmentCharge, "amount" | "recoverableTax">
) {
  const net =
    decimalUnits(charge.amount, 2) - decimalUnits(charge.recoverableTax, 2);
  if (net < BigInt(0))
    throw new Error("El impuesto recuperable supera el monto del cargo");
  return (
    (net / BigInt(100)).toString() +
    "." +
    (net % BigInt(100)).toString().padStart(2, "0")
  );
}
export function validateForeignAllocations(
  lines: { id: number; quantity: string; mode: "quantity" | "percentage" }[],
  allocations: z.infer<typeof allocationInput>["allocations"]
) {
  const sums = new Map<number, bigint>();
  const pairs = new Set<string>();
  const known = new Map(lines.map(line => [line.id, line]));
  for (const row of allocations) {
    const line = known.get(row.orderItemId);
    if (!line)
      throw new Error(
        "La distribución contiene una línea no habilitada de la orden"
      );
    const key = row.orderItemId + "/" + row.projectId;
    if (pairs.has(key))
      throw new Error("Un proyecto se repite en la misma línea");
    pairs.add(key);
    const value = decimalUnits(row.value, line.mode === "quantity" ? 2 : 4);
    if (value <= BigInt(0))
      throw new Error("La distribución debe ser mayor que cero");
    sums.set(line.id, (sums.get(line.id) ?? BigInt(0)) + value);
  }
  for (const [id, actual] of Array.from(sums.entries())) {
    const line = known.get(id)!;
    const target =
      line.mode === "quantity"
        ? decimalUnits(line.quantity, 2)
        : BigInt(1000000);
    if (actual !== target)
      throw new Error("Revise el reparto completo de la línea " + id);
  }
}
