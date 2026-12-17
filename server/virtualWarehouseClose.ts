import { TRPCError } from "@trpc/server";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "./db";
import {
  decimalUnits,
  foreignPurchaseCapabilities,
} from "../shared/foreign-purchases";
import {
  calculateConsumptionDistribution,
  type ConsumptionDistribution,
  type ConsumptionMode,
  type ConsumptionValue,
} from "../shared/foreign-purchase-cost";
import {
  closeKeyInput,
  closeSaveInput,
  closeApproveInput,
  closeReopenInput,
  closePeriodRange,
  closeTotalsByProject,
  type CloseSourceType,
} from "../shared/virtual-warehouse-close";

type Actor = { id: number; role?: string | null; buildreqRole?: string | null };
type Executor = { execute(query: SQL): Promise<{ rows: unknown[] }> };
type Key = z.infer<typeof closeKeyInput>;
type SavedLine = z.infer<typeof closeSaveInput>["lines"][number];
type Line = {
  sourceType: CloseSourceType;
  sourceId: number;
  label: string;
  itemName: string;
  sapItemCode: string | null;
  quantity: string;
  costHnl: string;
  planned: ConsumptionDistribution;
  consumption: ConsumptionDistribution;
  edited: boolean;
};
type Change = Pick<Line, "sourceType" | "sourceId" | "label"> & {
  before: ConsumptionDistribution;
  after: ConsumptionDistribution;
};
type Event = {
  revision: number;
  action: "redistribute" | "approve" | "reopen";
  note: string;
  actorName: string;
  createdAt: string;
  changes: Change[] | null;
};
export type CloseDetail = Key & {
  warehouseName: string;
  status: "open" | "draft" | "approved";
  revision: number;
  canEdit: boolean;
  lines: Line[];
  totals: ReturnType<typeof closeTotalsByProject> & { costHnl: string };
  projects: { id: number; name: string }[];
  events: Event[];
};
type Head = {
  id: number;
  status: "draft" | "approved";
  revision: number;
  approvedSnapshot: CloseDetail | null;
};
function fail(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}
function conflict(message: string): never {
  throw new TRPCError({ code: "CONFLICT", message });
}
function allowed(user: Actor, write = false) {
  const c = foreignPurchaseCapabilities(user);
  if (!(c.review || (!write && c.post)))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Su usuario no tiene permiso para esta operación de Costos.",
    });
}
async function database() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Base de datos no disponible.",
    });
  return db;
}
async function rows<T>(db: Executor, query: SQL) {
  return (await db.execute(query)).rows as T[];
}
function distribute(
  cost: string,
  quantity: string,
  mode: ConsumptionMode,
  allocations: ConsumptionValue[]
) {
  try {
    return calculateConsumptionDistribution(cost, quantity, mode, allocations);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Reparto no válido.");
  }
}
function converted(amount: string, rate: string): string {
  const cents =
    (decimalUnits(amount, 4) * decimalUnits(rate, 8) + BigInt("5000000000")) /
    BigInt("10000000000");
  const digits = cents.toString().padStart(3, "0");
  return digits.slice(0, -2) + "." + digits.slice(-2);
}
const lineKey = (l: { sourceType: string; sourceId: number }) =>
  `${l.sourceType}:${l.sourceId}`;
async function head(db: Executor, key: Key, lock = false) {
  return (
    await rows<Head>(
      db,
      sql`SELECT id,status,revision,"approvedSnapshot" FROM public."virtualWarehouseCloses"
    WHERE period=${key.period} AND "warehouseId" IS NOT DISTINCT FROM ${key.warehouseId}::int ${lock ? sql`FOR UPDATE` : sql.empty()}`
    )
  )[0];
}
export async function options(user: Actor) {
  allowed(user);
  return {
    warehouses: await rows<{ id: number; name: string }>(
      await database(),
      sql`SELECT id,name FROM public.warehouses WHERE "isSharedWarehouse" ORDER BY name,id`
    ),
  };
}
async function originals(db: Executor, key: Key): Promise<Line[]> {
  const { start, end } = closePeriodRange(key.period);
  type Source = Pick<
    Line,
    | "sourceType"
    | "sourceId"
    | "label"
    | "itemName"
    | "sapItemCode"
    | "quantity"
  > & {
    costHnl: string | null;
    amount: string | null;
    rate: string | null;
    mode: ConsumptionMode;
    allocations: ConsumptionValue[];
  };
  const sources = await rows<Source>(
    db,
    sql`
    WITH landed AS (
      SELECT f."receiptItemId",f."projectId",sum(f.quantity) AS quantity,sum(f."totalHnl") AS cost,
        string_agg(DISTINCT s.reference,' / ' ORDER BY s.reference) AS reference
      FROM public."foreignLandedCosts" f JOIN public."foreignShipments" s ON s.id=f."shipmentId"
      WHERE f."warehouseId"=${key.warehouseId} AND f."postedAt">=${start}::timestamptz AND f."postedAt"<${end}::timestamptz
      GROUP BY f."receiptItemId",f."projectId"
    )
    SELECT 'shipment_line' AS "sourceType",ri.id AS "sourceId",ri."itemName"||' · '||string_agg(DISTINCT f.reference,' / ')||' · '||r."receiptNumber" AS label,
      ri."itemName",ri."sapItemCode",sum(f.quantity)::text AS quantity,sum(f.cost)::text AS "costHnl",NULL::text AS amount,NULL::text AS rate,'quantity' AS mode,
      jsonb_agg(jsonb_build_object('projectId',f."projectId",'value',f.quantity::text) ORDER BY f."projectId") AS allocations
    FROM landed f JOIN public."receiptItems" ri ON ri.id=f."receiptItemId" JOIN public.receipts r ON r.id=ri."receiptId"
    GROUP BY ri.id,r.id
    UNION ALL
    SELECT 'local_receipt_line',ri.id,ri."itemName"||' · '||r."receiptNumber",ri."itemName",ri."sapItemCode",ri."quantityReceived"::text,NULL,
      ri.subtotal::text,CASE WHEN r.currency='HNL' THEN '1' ELSE r."exchangeRate"::text END,'quantity',
      jsonb_build_array(jsonb_build_object('projectId',coalesce(r."projectId",o."projectId"),'value',ri."quantityReceived"::text))
    FROM public."receiptItems" ri JOIN public.receipts r ON r.id=ri."receiptId"
      JOIN public."purchaseOrders" o ON r."sourceType"='purchase_order' AND o.id=r."sourceId"
      JOIN public.warehouses w ON w.id=ri."warehouseId" AND w."isSharedWarehouse"
      LEFT JOIN public."sapCatalog" c ON c."itemCode"=ri."sapItemCode"
    WHERE o."purchaseType"='local' AND ri."warehouseId"=${key.warehouseId} AND r.status<>'anulada'
      AND NOT ri."isFixedAsset" AND coalesce(c."tipoArticulo",1) NOT IN (2,3) AND upper(coalesce(ri."sapItemCode",'')) NOT LIKE 'AFT%'
      AND r."receiptDate">=(${start}::timestamptz AT TIME ZONE 'UTC') AND r."receiptDate"<(${end}::timestamptz AT TIME ZONE 'UTC')
    UNION ALL
    SELECT 'service_invoice_line',ii.id,ii."itemName"||' · '||i."invoiceDocumentNumber",ii."itemName",ii."currentSapItemCode",'1',NULL,
      sum(a.subtotal)::text,CASE WHEN i.currency='HNL' THEN '1' ELSE i."exchangeRate"::text END,'percentage',
      jsonb_agg(jsonb_build_object('projectId',a."projectId",'value',a.percentage::text) ORDER BY a."projectId")
    FROM public."invoiceItems" ii JOIN public.invoices i ON i.id=ii."invoiceId"
      JOIN public.receipts r ON r.id=i."receiptId"
      JOIN public."foreignServiceAllocations" a ON a."invoiceItemId"=ii.id
      LEFT JOIN public."foreignOrderPlans" p ON p."orderId"=i."purchaseOrderId"
    WHERE i.status<>'anulada' AND p."warehouseId" IS NOT DISTINCT FROM ${key.warehouseId}::int
      AND r."receiptDate">=(${start}::timestamptz AT TIME ZONE 'UTC') AND r."receiptDate"<(${end}::timestamptz AT TIME ZONE 'UTC')
    GROUP BY ii.id,i.id
    ORDER BY "sourceType","sourceId"`
  );
  return sources.map(s => {
    if (s.costHnl === null && (s.rate === null || s.amount === null))
      fail("La línea no tiene una tasa de cambio válida.");
    const costHnl = s.costHnl ?? converted(s.amount!, s.rate!);
    const planned = distribute(costHnl, s.quantity, s.mode, s.allocations);
    return {
      sourceType: s.sourceType,
      sourceId: s.sourceId,
      label: s.label,
      itemName: s.itemName,
      sapItemCode: s.sapItemCode,
      quantity: s.quantity,
      costHnl,
      planned,
      consumption: planned,
      edited: false,
    };
  });
}
async function history(db: Executor, id: number) {
  return rows<Event>(
    db,
    sql`SELECT e.revision,e.action,e.note,coalesce(u.name,'Sistema') AS "actorName",e."createdAt"::text AS "createdAt",e.changes
    FROM public."virtualWarehouseCloseEvents" e JOIN public.users u ON u.id=e."actorId" WHERE e."closeId"=${id} ORDER BY e.revision DESC`
  );
}
async function buildDetail(
  db: Executor,
  user: Actor,
  key: Key,
  stored?: Head
): Promise<CloseDetail> {
  const canEdit = foreignPurchaseCapabilities(user).review;
  // Only authorization is live for approved closes; all financial data stays frozen.
  if (stored?.status === "approved" && stored.approvedSnapshot)
    return { ...stored.approvedSnapshot, canEdit };
  const warehouse =
    key.warehouseId === null
      ? undefined
      : (
          await rows<{ name: string }>(
            db,
            sql`SELECT name FROM public.warehouses WHERE id=${key.warehouseId} AND "isSharedWarehouse"`
          )
        )[0];
  if (key.warehouseId !== null && !warehouse)
    fail("Seleccione una bodega virtual.");
  const projects = await rows<{ id: number; name: string }>(
    db,
    sql`SELECT id,name FROM public.projects WHERE status='activo' ORDER BY name,id`
  );
  const saved = stored
    ? await rows<SavedLine>(
        db,
        sql`SELECT "sourceType","sourceId",mode,allocations FROM public."virtualWarehouseCloseLines" WHERE "closeId"=${stored.id}`
      )
    : [];
  const edits = new Map(saved.map(l => [lineKey(l), l]));
  const lines = (await originals(db, key)).map(l => {
    const edit = edits.get(lineKey(l));
    return edit
      ? {
          ...l,
          consumption: distribute(
            l.costHnl,
            l.quantity,
            edit.mode,
            edit.allocations
          ),
          edited: true,
        }
      : l;
  });
  const totals = closeTotalsByProject(lines, projects);
  return {
    period: key.period,
    warehouseId: key.warehouseId,
    warehouseName: warehouse?.name ?? "Servicios sin bodega virtual",
    status: stored?.status ?? "open",
    revision: stored?.revision ?? 0,
    canEdit,
    lines,
    totals: { ...totals, costHnl: totals.plannedHnl },
    projects,
    events: stored ? await history(db, stored.id) : [],
  };
}
export async function detail(user: Actor, input: Key) {
  allowed(user);
  const key = closeKeyInput.parse(input);
  const db = await database();
  return db.transaction(
    async tx => buildDetail(tx, user, key, await head(tx, key)),
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}
async function mutate(
  user: Actor,
  input: z.infer<typeof closeApproveInput> & { lines?: SavedLine[] },
  action: Event["action"]
) {
  allowed(user, true);
  if (
    action !== "reopen" &&
    input.period > new Date(Date.now() - 6 * 3600000).toISOString().slice(0, 7)
  )
    fail("No se puede cerrar un mes que no ha comenzado.");
  const db = await database();
  return db.transaction(async tx => {
    // Serialize the absent-row case as well as updates, including the NULL warehouse key.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('virtual-warehouse-close'),hashtext(${input.period + ":" + (input.warehouseId ?? 0)}))`
    );
    let stored = await head(tx, input, true);
    if (action !== "reopen" && stored?.status === "approved")
      conflict("El cierre está aprobado. Reábralo para ajustarlo.");
    if ((stored?.revision ?? 0) !== input.revision)
      conflict("El cierre cambió. Actualice la pantalla antes de continuar.");
    if (action === "reopen" && stored?.status !== "approved")
      conflict("El cierre no está aprobado.");
    const revision = input.revision + 1;
    const current =
      action === "reopen"
        ? undefined
        : await buildDetail(tx, user, input, stored);
    const changes: Change[] = [];
    if (current) {
      const available = new Map(current.lines.map(l => [lineKey(l), l]));
      const seen = new Set<string>();
      for (const edit of input.lines ?? []) {
        const key = lineKey(edit);
        const line = available.get(key);
        if (!line)
          fail("La línea no pertenece al cierre de este mes y bodega.");
        if (seen.has(key)) fail("Una línea se repite en el cierre.");
        seen.add(key);
        if (
          edit.sourceType === "service_invoice_line" &&
          edit.mode !== "percentage"
        )
          fail("Los servicios se reparten por porcentaje.");
        const after = distribute(
          line.costHnl,
          line.quantity,
          edit.mode,
          edit.allocations
        );
        changes.push({
          sourceType: line.sourceType,
          sourceId: line.sourceId,
          label: line.label,
          before: line.consumption,
          after,
        });
        line.consumption = after;
      }
      if (action === "approve" && !current.lines.length)
        fail("No hay movimientos de bodega virtual en este mes.");
      const ids = Array.from(
        new Set(
          (action === "approve"
            ? current.lines.map(l => l.consumption)
            : changes.map(c => c.after)
          ).flatMap(d => d.allocations.map(a => a.projectId))
        )
      );
      const active = await rows<{ id: number }>(
        tx,
        sql`SELECT id FROM public.projects WHERE id=ANY(${sql.param(ids)}::int[]) AND status='activo' ORDER BY id FOR SHARE`
      );
      if (active.length !== ids.length)
        fail("El reparto incluye un proyecto inactivo.");
    }
    if (!stored) {
      [stored] = await rows<Head>(
        tx,
        sql`INSERT INTO public."virtualWarehouseCloses" (period,"warehouseId",status,revision,"createdById") VALUES(${input.period},${input.warehouseId},'draft',${revision},${user.id}) RETURNING id,status,revision,"approvedSnapshot"`
      );
    }
    for (const edit of input.lines ?? [])
      await tx.execute(sql`INSERT INTO public."virtualWarehouseCloseLines" ("closeId","sourceType","sourceId",mode,allocations)
      VALUES(${stored.id},${edit.sourceType},${edit.sourceId},${edit.mode},${JSON.stringify(edit.allocations)}::jsonb)
      ON CONFLICT ("closeId","sourceType","sourceId") DO UPDATE SET mode=excluded.mode,allocations=excluded.allocations`);
    await tx.execute(sql`INSERT INTO public."virtualWarehouseCloseEvents" ("closeId",revision,action,note,changes,"actorId")
      VALUES(${stored.id},${revision},${action},${input.note},${action === "redistribute" ? JSON.stringify(changes) : null}::jsonb,${user.id})`);
    if (action === "approve") {
      const snapshot: CloseDetail = {
        ...current!,
        status: "approved",
        revision,
        events: await history(tx, stored.id),
      };
      await tx.execute(
        sql`UPDATE public."virtualWarehouseCloses" SET status='approved',revision=${revision},"approvedSnapshot"=${JSON.stringify(snapshot)}::jsonb,"approvedById"=${user.id},"approvedAt"=now(),"updatedAt"=now() WHERE id=${stored.id}`
      );
    } else {
      await tx.execute(
        sql`UPDATE public."virtualWarehouseCloses" SET status='draft',revision=${revision},"approvedSnapshot"=NULL,"approvedById"=NULL,"approvedAt"=NULL,"updatedAt"=now() WHERE id=${stored.id}`
      );
    }
    return { revision };
  });
}
export async function save(user: Actor, input: z.infer<typeof closeSaveInput>) {
  allowed(user, true);
  return mutate(user, closeSaveInput.parse(input), "redistribute");
}
export async function approve(
  user: Actor,
  input: z.infer<typeof closeApproveInput>
) {
  allowed(user, true);
  return mutate(user, closeApproveInput.parse(input), "approve");
}
export async function reopen(
  user: Actor,
  input: z.infer<typeof closeReopenInput>
) {
  allowed(user, true);
  return mutate(user, closeReopenInput.parse(input), "reopen");
}
