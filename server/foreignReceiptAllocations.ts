import { TRPCError } from "@trpc/server";
import { sql, type SQL } from "drizzle-orm";
import { decimalToMinorUnits } from "../shared/money";

export type ForeignReceiptAllocation = {
  projectId: number;
  quantity: string;
  projectName?: string;
};
type Db = { execute(query: SQL): Promise<{ rows: Record<string, unknown>[] }> };
type ReceiptLine = {
  sourceItemId?: number | null;
  warehouseId?: number | null;
  quantityReceived: string;
  foreignAllocations?: ForeignReceiptAllocation[];
};

function invalid(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

export async function checkForeignReceiptAllocations(
  db: Db,
  orderId: number,
  items: ReceiptLine[],
  isDraft: boolean,
  nonStockIds: Set<number>
) {
  const { rows } = await db.execute(sql`
    SELECT a."orderItemId", a."projectId", a.value, plan."warehouseId", po.quantity,
      sum(a.value) OVER (PARTITION BY a."orderItemId") AS planned,
      coalesce(sum(actual.quantity) FILTER (WHERE r.status NOT IN ('borrador','anulada')),0) AS received
    FROM "foreignOrderAllocations" a
    JOIN "purchaseOrderItems" po ON po.id=a."orderItemId"
    JOIN "foreignOrderPlans" plan ON plan."orderId"=po."purchaseOrderId"
    LEFT JOIN "receiptItems" ri ON ri."sourceItemId"=po.id
    LEFT JOIN receipts r ON r.id=ri."receiptId" AND r."sourceType"='purchase_order' AND r."sourceId"=po."purchaseOrderId"
    LEFT JOIN "foreignReceiptAllocations" actual ON actual."receiptItemId"=ri.id AND actual."projectId"=a."projectId"
    WHERE po."purchaseOrderId"=${orderId}
    GROUP BY a."orderItemId",a."projectId",a.value,plan."warehouseId",po.quantity`);
  const plans = new Map<
    number,
    Map<number, { left: number; warehouse: number }>
  >();
  for (const row of rows) {
    const lineId = Number(row.orderItemId);
    if (
      !nonStockIds.has(lineId) &&
      decimalToMinorUnits(String(row.planned), 4) !==
        decimalToMinorUnits(String(row.quantity), 4)
    ) {
      invalid(
        "La cantidad de la orden cambió. Actualice su reparto antes de recibir."
      );
    }
    const projects = plans.get(lineId) ?? new Map();
    projects.set(Number(row.projectId), {
      left:
        decimalToMinorUnits(String(row.value), 4) -
        decimalToMinorUnits(String(row.received), 4),
      warehouse: Number(row.warehouseId),
    });
    plans.set(lineId, projects);
  }
  const seen = new Set<number>();
  for (const item of items) {
    const sourceId = item.sourceItemId;
    const parts = item.foreignAllocations ?? [];
    const projects = sourceId ? plans.get(sourceId) : undefined;
    if (!sourceId || !projects || nonStockIds.has(sourceId)) {
      if (parts.length)
        invalid("La línea no tiene reparto físico autorizado en la orden.");
      continue;
    }
    if (seen.has(sourceId))
      invalid("Una línea con reparto se incluyó dos veces en la recepción.");
    seen.add(sourceId);
    if (
      decimalToMinorUnits(item.quantityReceived, 2) > 0 &&
      (!isDraft || item.warehouseId) &&
      item.warehouseId !== projects.values().next().value?.warehouse
    ) {
      invalid("Seleccione la bodega virtual configurada en la orden.");
    }
    const projectIds = new Set<number>();
    let total = 0;
    for (const part of parts) {
      const plan = projects.get(part.projectId);
      const qty = decimalToMinorUnits(part.quantity, 4);
      if (
        !plan ||
        projectIds.has(part.projectId) ||
        qty <= 0 ||
        qty > plan.left
      ) {
        invalid(
          "Revise los proyectos y las cantidades pendientes de la orden."
        );
      }
      projectIds.add(part.projectId);
      total += qty;
    }
    if (!isDraft && total !== decimalToMinorUnits(item.quantityReceived, 4)) {
      invalid("El reparto por proyecto debe sumar la cantidad recibida.");
    }
  }
}

export async function storeForeignReceiptAllocations(
  db: Db,
  items: ReceiptLine[],
  saved: { id: number; sourceItemId: number | null }[]
) {
  const ids = new Map(saved.map(item => [item.sourceItemId, item.id]));
  const tuples: SQL[] = [];
  for (const item of items) {
    for (const part of item.foreignAllocations ?? []) {
      const id = ids.get(item.sourceItemId ?? null);
      if (!id) invalid("La línea recibida no corresponde a la orden.");
      tuples.push(sql`(${id}, ${part.projectId}, ${part.quantity})`);
    }
  }
  if (tuples.length)
    await db.execute(sql`INSERT INTO "foreignReceiptAllocations"
    ("receiptItemId","projectId",quantity) VALUES ${sql.join(tuples, sql`, `)}`);
}

export async function readForeignReceiptAllocations(db: Db, receiptId: number) {
  const { rows } =
    await db.execute(sql`SELECT a."receiptItemId", a."projectId", p.name AS "projectName", a.quantity
    FROM "foreignReceiptAllocations" a JOIN "receiptItems" ri ON ri.id=a."receiptItemId"
    JOIN projects p ON p.id=a."projectId"
    WHERE ri."receiptId"=${receiptId} ORDER BY a."receiptItemId",a."projectId"`);
  const byLine = new Map<number, ForeignReceiptAllocation[]>();
  for (const row of rows) {
    const key = Number(row.receiptItemId);
    const parts = byLine.get(key) ?? [];
    parts.push({
      projectId: Number(row.projectId),
      projectName: String(row.projectName),
      quantity: String(row.quantity),
    });
    byLine.set(key, parts);
  }
  return byLine;
}
