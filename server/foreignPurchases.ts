import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  calculateConsumptionDistribution,
  calculateForeignPurchaseCost,
  type ConsumptionDistribution,
  type ConsumptionMode,
} from "../shared/foreign-purchase-cost";
import {
  allocationInput,
  consumptionInput,
  costTagInput,
  decimalUnits,
  foreignPurchaseCapabilities,
  netChargeHnl,
  shipmentAction,
  shipmentInput,
  transitInput,
  validateForeignAllocations,
  type ShipmentStatus,
} from "../shared/foreign-purchases";
import { getDb } from "./db";
import {
  canAccessProject,
  getProjectScopeIds,
  type ProjectScopedUser,
} from "./projectAccess";

type Actor = ProjectScopedUser & { id: number };
type Executor = { execute(query: SQL): Promise<{ rows: unknown[] }> };
type Capability = keyof ReturnType<typeof foreignPurchaseCapabilities>;
type Order = {
  id: number;
  orderNumber: string;
  projectId: number;
  classification: string;
  purchaseType: string | null;
  currency: string;
  status: string;
};
type Line = {
  id: number;
  itemName: string;
  quantity: string;
  unit: string | null;
  unitPrice: string;
  mode: "quantity" | "percentage";
};
type Allocation = {
  orderItemId: number;
  projectId: number;
  value: string;
  received: string;
};
type Tag = {
  id: number;
  name: string;
  account: string;
  sapCode: string;
  active: boolean;
};
type Receipt = {
  id: number;
  receiptNumber: string;
  orderId: number;
  orderNumber: string;
  projectId: number;
  invoiceId: number | null;
  shipmentId: number | null;
  invoiceStatus: string | null;
  status: string;
};
type Transit = {
  reference: string;
  documentDate: string;
  exchangeRate: string;
};
type Header = {
  id: number;
  reference: string;
  status: ShipmentStatus;
  revision: number;
  rateSource: "receipt" | "transit";
};
type Charge = z.infer<typeof shipmentInput>["charges"][number] & {
  tagName: string;
  account: string;
  sapCode: string;
  active: boolean;
};
type Source = {
  receiptId: number;
  receiptNumber: string;
  currency: string;
  lineId: number;
  orderId: number;
  itemName: string;
  warehouseId: number | null;
  sapItemCode: string | null;
  quantity: string;
  unitPrice: string;
  exchangeRate: string | null;
  allocations: { projectId: number; quantity: string }[];
};
type Costed = ReturnType<
  typeof calculateForeignPurchaseCost
>["lines"][number] & {
  itemName: string;
  warehouseId: number;
  sapItemCode: string;
};
type Snapshot = {
  rates: {
    receiptId: number;
    receiptNumber: string;
    currency: string;
    exchangeRate: string;
  }[];
  totals: { baseHnl: string; chargesHnl: string; totalHnl: string };
  lines: (Costed & { consumption?: ConsumptionDistribution })[];
  charges: Charge[];
  receipts: Receipt[];
};
type HeadRow = Header & { snapshot: Snapshot | null };
type ConsumptionChange = {
  lineId: number;
  itemName: string;
  before: ConsumptionDistribution;
  after: ConsumptionDistribution;
};
type StoredConsumption = {
  lineId: number;
  projectId: number;
  mode: ConsumptionMode;
  value: string;
  sourceHash: string;
};

function fail(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}
function conflict(message: string): never {
  throw new TRPCError({ code: "CONFLICT", message });
}
function requireCap(user: Actor, cap: Capability) {
  if (!foreignPurchaseCapabilities(user)[cap])
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Su rol no tiene permiso para esta operación.",
    });
}
function checkProjects(user: Actor, ids: number[]) {
  if (ids.some(id => !canAccessProject(user, id)))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene acceso a todos los proyectos de este documento.",
    });
}
function scope(user: Actor, col: SQL) {
  const ids = getProjectScopeIds(user);
  return ids === undefined
    ? sql`true`
    : sql`${col}=ANY(${sql.param(ids)}::int[])`;
}
async function db() {
  const client = await getDb();
  if (!client)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Base de datos no disponible.",
    });
  return client;
}
async function rows<T>(q: Executor, stmt: SQL): Promise<T[]> {
  return (await q.execute(stmt)).rows as T[];
}
function checked<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof Error) fail(e.message);
    throw e;
  }
}
export async function foreignResult<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof TRPCError) throw e;
    const c =
      (e as { cause?: { code?: string }; code?: string })?.cause?.code ??
      (e as { code?: string })?.code;
    if (c === "23505")
      conflict(
        "La referencia, etiqueta, cargo o recepción ya está registrada. Actualice el listado."
      );
    if (c === "40001" || c === "40P01" || c === "55P03")
      conflict("Otro usuario cambió el registro. Actualice y reintente.");
    throw e;
  }
}
const receivedStatuses = sql`('parcial','completa','cierre_incompleto')`;
const receiptSelect = sql`SELECT r.id,r."receiptNumber",o.id AS "orderId",o."orderNumber",coalesce(r."projectId",o."projectId") AS "projectId",
  i.id AS "invoiceId",i.status::text AS "invoiceStatus",r.status::text AS status,sr."shipmentId" FROM public.receipts r
  JOIN public."purchaseOrders" o ON r."sourceType"='purchase_order' AND o.id=r."sourceId"
  LEFT JOIN public.invoices i ON i."receiptId"=r.id LEFT JOIN public."foreignShipmentReceipts" sr ON sr."receiptId"=r.id`;
const modeColumn = sql`CASE WHEN c."tipoArticulo"=2 THEN 'percentage' ELSE 'quantity' END`;
const allowedLine = sql`(c."tipoArticulo"=2 OR (o."purchaseType"='extranjera' AND coalesce(c."tipoArticulo",1) NOT IN (2,3)
  AND NOT oi."isFixedAsset" AND oi."fixedAssetArticleId" IS NULL AND upper(coalesce(oi."currentSapItemCode",oi."originalSapItemCode",'')) NOT LIKE 'AFT%'))`;

async function orderBase(
  q: Executor,
  user: Actor,
  orderId: number,
  lock = false
) {
  const [order] = await rows<Order>(
    q,
    sql`SELECT id,"orderNumber","projectId",classification,"purchaseType",currency,status FROM public."purchaseOrders"
    WHERE id=${orderId} ${lock ? sql`FOR UPDATE` : sql.empty()}`
  );
  if (!order)
    throw new TRPCError({ code: "NOT_FOUND", message: "Orden no encontrada." });
  checkProjects(user, [order.projectId]);
  const lines = await rows<Line>(
    q,
    sql`SELECT oi.id,oi."itemName",oi.quantity::text,oi.unit,oi."unitPrice"::text,${modeColumn} AS mode
    FROM public."purchaseOrderItems" oi JOIN public."purchaseOrders" o ON o.id=oi."purchaseOrderId"
    LEFT JOIN public."sapCatalog" c ON c."itemCode"=coalesce(oi."currentSapItemCode",oi."originalSapItemCode")
    WHERE o.id=${orderId} AND ${allowedLine} ORDER BY oi.id`
  );
  if (order.purchaseType !== "extranjera" && !lines.length)
    fail("La orden no contiene servicios repartibles.");
  const allocations = await rows<Allocation>(
    q,
    sql`SELECT a."orderItemId",a."projectId",a.value::text,coalesce((
    SELECT sum(ra.quantity) FROM public."foreignReceiptAllocations" ra JOIN public."receiptItems" ri ON ri.id=ra."receiptItemId"
    JOIN public.receipts r ON r.id=ri."receiptId" WHERE r."sourceType"='purchase_order' AND r."sourceId"=${orderId} AND r.status IN ${receivedStatuses}
    AND ri."sourceItemId"=oi.id AND ra."projectId"=a."projectId"),0)::text AS received
    FROM public."foreignOrderAllocations" a JOIN public."purchaseOrderItems" oi ON oi.id=a."orderItemId" WHERE oi."purchaseOrderId"=${orderId}
    ORDER BY a."orderItemId",a."projectId"`
  );
  checkProjects(
    user,
    allocations.map(a => a.projectId)
  );
  return { order, lines, allocations };
}
function assignedWarehouse(project: SQL, warehouse: SQL) {
  return sql`(${project}."warehouseId"=${warehouse} OR EXISTS(SELECT 1 FROM public."projectWarehouseAssignments" a WHERE a."projectId"=${project}.id AND a."warehouseId"=${warehouse}))`;
}
function canSeeShipment(user: Actor, id: SQL) {
  if (getProjectScopeIds(user) === undefined) return sql`true`;
  return sql`NOT EXISTS(SELECT 1 FROM public."foreignShipmentReceipts" sr JOIN public.receipts r ON r.id=sr."receiptId"
   JOIN public."purchaseOrders" o ON o.id=r."sourceId" WHERE sr."shipmentId"=${id} AND (NOT (${scope(user, sql`o."projectId"`)})
    OR NOT (${scope(user, sql`coalesce(r."projectId",o."projectId")`)}) OR EXISTS(SELECT 1 FROM public."receiptItems" ri JOIN public."foreignReceiptAllocations" ra
    ON ra."receiptItemId"=ri.id WHERE ri."receiptId"=r.id AND NOT (${scope(user, sql`ra."projectId"`)}))))
    AND NOT EXISTS(SELECT 1 FROM public."foreignConsumptionAllocations" ca
      WHERE ca."shipmentId"=${id} AND NOT (${scope(user, sql`ca."projectId"`)}))`;
}
export async function getOrder(user: Actor, orderId: number) {
  requireCap(user, "read");
  const q = await db();
  const base = await orderBase(q, user, orderId);
  const projects = await rows<{ id: number; name: string }>(
    q,
    sql`SELECT id,name FROM public.projects p WHERE status='activo' AND ${scope(user, sql`p.id`)} ORDER BY name,id`
  );
  const warehouses = await rows<{ id: number; name: string }>(
    q,
    sql`SELECT w.id,w."displayName" AS name FROM public.warehouses w JOIN public.projects p ON p.id=${base.order.projectId}
    WHERE w."isActive" AND w."isSharedWarehouse" AND ${assignedWarehouse(sql`p`, sql`w.id`)} ORDER BY w."displayName"`
  );
  const [plan] = await rows<{ warehouseId: number | null }>(
    q,
    sql`SELECT "warehouseId" FROM public."foreignOrderPlans" WHERE "orderId"=${orderId}`
  );
  const [transit] = await rows<Transit>(
    q,
    sql`SELECT reference,"documentDate"::text,"exchangeRate"::text FROM public."foreignTransitDocuments" WHERE "orderId"=${orderId}`
  );
  const receipts = await rows<Receipt>(
    q,
    sql`${receiptSelect} WHERE o.id=${orderId} AND ${scope(user, sql`coalesce(r."projectId",o."projectId")`)}
    AND (sr."shipmentId" IS NULL OR ${canSeeShipment(user, sql`sr."shipmentId"`)}) ORDER BY r.id DESC`
  );
  const shipments = await rows<Header>(
    q,
    sql`SELECT DISTINCT s.id,s.reference,s.status,s.revision,s."rateSource" FROM public."foreignShipments" s
    JOIN public."foreignShipmentReceipts" sr ON sr."shipmentId"=s.id JOIN public.receipts r ON r.id=sr."receiptId"
    WHERE r."sourceId"=${orderId} AND ${canSeeShipment(user, sql`s.id`)} ORDER BY s.id DESC`
  );
  const serviceAllocations = await rows<{
    invoiceItemId: number;
    invoiceId: number;
    invoiceNumber: string;
    currency: string;
    itemName: string;
    projectId: number;
    percentage: string;
    subtotal: string;
  }>(
    q,
    sql`
    SELECT a."invoiceItemId",i.id AS "invoiceId",i."invoiceDocumentNumber" AS "invoiceNumber",i.currency,ii."itemName",a."projectId",a.percentage::text,a.subtotal::text FROM public."foreignServiceAllocations" a
    JOIN public."invoiceItems" ii ON ii.id=a."invoiceItemId" JOIN public.invoices i ON i.id=ii."invoiceId" WHERE i."purchaseOrderId"=${orderId}
    AND i.status<>'anulada' AND ${scope(user, sql`i."projectId"`)} AND ${scope(user, sql`a."projectId"`)} ORDER BY i.id,ii.id,a."projectId"`
  );
  return {
    ...base,
    projects,
    warehouses,
    warehouseId: plan?.warehouseId ?? null,
    transit: transit ?? null,
    receipts,
    shipments,
    serviceAllocations,
    capabilities: foreignPurchaseCapabilities(user),
  };
}
async function requireBeforeReceipt(q: Executor, orderId: number) {
  const [posted] = await rows<{ id: number }>(
    q,
    sql`SELECT id FROM public.receipts WHERE "sourceType"='purchase_order' AND "sourceId"=${orderId}
    AND status IN ${receivedStatuses} LIMIT 1`
  );
  if (posted)
    fail(
      "Ya existe una recepción registrada. La configuración de esta orden está fijada."
    );
}
export async function saveAllocations(
  user: Actor,
  input: z.infer<typeof allocationInput>
) {
  requireCap(user, "prepare");
  const q = await db();
  return q.transaction(async tx => {
    const { order, lines } = await orderBase(tx, user, input.orderId, true);
    if (order.status === "anulada") fail("La orden está anulada.");
    await requireBeforeReceipt(tx, order.id);
    checked(() => validateForeignAllocations(lines, input.allocations));
    const projectIds = Array.from(
      new Set([order.projectId, ...input.allocations.map(a => a.projectId)])
    );
    checkProjects(user, projectIds);
    const materials = new Set(
      lines.filter(l => l.mode === "quantity").map(l => l.id)
    );
    const materialIds = Array.from(
      new Set([
        order.projectId,
        ...input.allocations
          .filter(a => materials.has(a.orderItemId))
          .map(a => a.projectId),
      ])
    );
    const needsWarehouse = input.allocations.some(a =>
      materials.has(a.orderItemId)
    );
    const warehouseId = needsWarehouse ? input.warehouseId : null;
    if (needsWarehouse && !warehouseId)
      fail(
        "Seleccione la bodega virtual compartida para el reparto de materiales."
      );
    const projects = await rows<{ id: number }>(
      tx,
      sql`SELECT p.id FROM public.projects p WHERE p.id=ANY(${sql.param(projectIds)}::int[]) AND p.status='activo' FOR SHARE`
    );
    if (projects.length !== projectIds.length)
      fail("Todos los proyectos del reparto deben estar activos.");
    if (warehouseId) {
      const valid = await rows<{ id: number }>(
        tx,
        sql`SELECT p.id FROM public.projects p JOIN public.warehouses w ON w.id=${warehouseId} AND w."isActive" AND w."isSharedWarehouse"
        WHERE p.id=ANY(${sql.param(materialIds)}::int[]) AND ${assignedWarehouse(sql`p`, sql`w.id`)}`
      );
      if (valid.length !== materialIds.length)
        fail(
          "La bodega compartida debe estar asignada a los proyectos del reparto y de la orden."
        );
    }
    await tx.execute(sql`INSERT INTO public."foreignOrderPlans" ("orderId","warehouseId","updatedById") VALUES(${order.id},${warehouseId ?? null},${user.id})
      ON CONFLICT("orderId") DO UPDATE SET "warehouseId"=excluded."warehouseId","updatedById"=excluded."updatedById","updatedAt"=now()`);
    await tx.execute(
      sql`DELETE FROM public."foreignOrderAllocations" a USING public."purchaseOrderItems" oi WHERE a."orderItemId"=oi.id AND oi."purchaseOrderId"=${order.id}`
    );
    if (input.allocations.length)
      await tx.execute(sql`INSERT INTO public."foreignOrderAllocations" ("orderItemId","projectId",value) VALUES
      ${sql.join(
        input.allocations.map(
          x => sql`(${x.orderItemId},${x.projectId},${x.value})`
        ),
        sql`,`
      )}`);
    return { orderId: order.id };
  });
}
export async function saveTransit(
  user: Actor,
  input: z.infer<typeof transitInput>
) {
  requireCap(user, "prepare");
  const q = await db();
  return q.transaction(async tx => {
    const { order, lines } = await orderBase(tx, user, input.orderId, true);
    if (
      order.purchaseType !== "extranjera" ||
      !lines.some(l => l.mode === "quantity") ||
      !["emitida", "enviada"].includes(order.status)
    )
      fail(
        "La referencia en tránsito requiere una orden extranjera emitida con materiales pendientes de recibir."
      );
    await requireBeforeReceipt(tx, order.id);
    if (
      order.currency === "HNL" &&
      decimalUnits(input.exchangeRate, 8) !== BigInt(100000000)
    )
      fail("Para HNL la tasa debe ser 1.");
    await tx.execute(sql`INSERT INTO public."foreignTransitDocuments" ("orderId",reference,"documentDate","exchangeRate","recordedById")
      VALUES (${order.id},${input.reference},${input.documentDate},${input.exchangeRate},${user.id}) ON CONFLICT("orderId") DO UPDATE SET
      reference=excluded.reference,"documentDate"=excluded."documentDate","exchangeRate"=excluded."exchangeRate","recordedById"=excluded."recordedById","recordedAt"=now()`);
    return { orderId: order.id };
  });
}
export async function getTags(user: Actor) {
  requireCap(user, "read");
  return rows<Tag>(
    await db(),
    sql`SELECT id,name,account,"sapCode",active FROM public."foreignCostTags" ORDER BY active DESC,name`
  );
}
export async function saveTag(
  user: Actor,
  input: z.infer<typeof costTagInput>
) {
  requireCap(user, "manageTags");
  const q = await db();
  const [tag] = await rows<{ id: number }>(
    q,
    input.id
      ? sql`UPDATE public."foreignCostTags" SET name=${input.name},account=${input.account},"sapCode"=${input.sapCode},active=${input.active} WHERE id=${input.id} RETURNING id`
      : sql`INSERT INTO public."foreignCostTags"(name,account,"sapCode",active) VALUES(${input.name},${input.account},${input.sapCode},${input.active}) RETURNING id`
  );
  if (!tag) fail("La etiqueta no existe.");
  return tag;
}
const materialReceipt = sql`EXISTS(SELECT 1 FROM public."receiptItems" ri JOIN public."foreignOrderPlans" p ON p."orderId"=o.id AND p."warehouseId"=ri."warehouseId"
    JOIN public."foreignReceiptAllocations" ra ON ra."receiptItemId"=ri.id
    WHERE ri."receiptId"=r.id AND ri."quantityReceived">0 AND NOT ri."isFixedAsset")`;
export async function eligibleReceipts(
  user: Actor,
  search = "",
  orderId?: number
) {
  requireCap(user, "read");
  return rows<Receipt>(
    await db(),
    sql`${receiptSelect} WHERE r.status IN ${receivedStatuses} AND sr."shipmentId" IS NULL AND o."purchaseType"='extranjera'
    AND i.status IN ('borrador','revisada','rechazada') AND ${materialReceipt} AND ${scope(user, sql`o."projectId"`)} AND ${scope(user, sql`coalesce(r."projectId",o."projectId")`)}
    AND NOT EXISTS(SELECT 1 FROM public."receiptItems" ri JOIN public."foreignReceiptAllocations" ra ON ra."receiptItemId"=ri.id WHERE ri."receiptId"=r.id AND NOT (${scope(user, sql`ra."projectId"`)}))
    ${orderId ? sql`AND o.id=${orderId}` : sql.empty()} AND (r."receiptNumber" ILIKE ${"%" + search + "%"} OR o."orderNumber" ILIKE ${"%" + search + "%"})
    ORDER BY r.id DESC LIMIT 100`
  );
}
export async function listShipments(user: Actor, search = "", page = 1) {
  requireCap(user, "read");
  return rows<Header>(
    await db(),
    sql`SELECT s.id,s.reference,s.status,s.revision,s."rateSource" FROM public."foreignShipments" s
    WHERE s.reference ILIKE ${"%" + search + "%"} AND ${canSeeShipment(user, sql`s.id`)} ORDER BY s.id DESC LIMIT 25 OFFSET ${(page - 1) * 25}`
  );
}
async function header(q: Executor, user: Actor, id: number, lock = false) {
  const [s] = await rows<HeadRow>(
    q,
    sql`SELECT s.id,s.reference,s.status,s.revision,s."rateSource",s.snapshot FROM public."foreignShipments" s
    WHERE s.id=${id} AND ${canSeeShipment(user, sql`s.id`)} ${lock ? sql`FOR UPDATE OF s` : sql.empty()}`
  );
  if (!s)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "La nacionalización no existe o pertenece a otro proyecto.",
    });
  return s;
}
async function lockReceipts(q: Executor, ids: number[]) {
  if (!ids.length) return;
  await q.execute(
    sql`SELECT id FROM public.receipts WHERE id=ANY(${sql.param(ids)}::int[]) ORDER BY id FOR UPDATE`
  );
  await q.execute(
    sql`SELECT id FROM public.invoices WHERE "receiptId"=ANY(${sql.param(ids)}::int[]) ORDER BY id FOR UPDATE`
  );
}
async function shipmentReceiptIds(q: Executor, id: number) {
  const links = await rows<{ id: number }>(
    q,
    sql`
    SELECT "receiptId" AS id FROM public."foreignShipmentReceipts" WHERE "shipmentId"=${id} ORDER BY "receiptId"`
  );
  return links.map(link => link.id);
}
async function readSources(
  q: Executor,
  user: Actor,
  ids: number[],
  rateSource: Header["rateSource"]
) {
  const receipts = await rows<Receipt>(
    q,
    sql`${receiptSelect} WHERE r.id=ANY(${sql.param(ids)}::int[]) AND o."purchaseType"='extranjera'
    AND ${scope(user, sql`o."projectId"`)} AND ${scope(user, sql`coalesce(r."projectId",o."projectId")`)} ORDER BY r.id`
  );
  if (receipts.length !== ids.length)
    fail(
      "Todas las recepciones deben pertenecer a órdenes extranjeras accesibles."
    );
  const sources = await rows<Source>(
    q,
    sql`SELECT r.id AS "receiptId",r."receiptNumber",r.currency,ri.id AS "lineId",o.id AS "orderId",ri."itemName",ri."warehouseId",ri."sapItemCode",
    ri."quantityReceived"::text AS quantity,
    CASE WHEN r."pricesIncludeTax" THEN round(ri.subtotal/nullif(ri."quantityReceived",0),8) ELSE ri."unitPrice" END::text AS "unitPrice",
    CASE WHEN r.currency='HNL' THEN 1 WHEN ${rateSource}='transit' THEN t."exchangeRate" ELSE r."exchangeRate" END::text AS "exchangeRate",
    (SELECT jsonb_agg(jsonb_build_object('projectId',a."projectId",'quantity',a.quantity::text) ORDER BY a."projectId")
      FROM public."foreignReceiptAllocations" a WHERE a."receiptItemId"=ri.id) AS allocations
    FROM public."receiptItems" ri JOIN public.receipts r ON r.id=ri."receiptId" JOIN public."purchaseOrders" o ON o.id=r."sourceId"
    JOIN public."foreignOrderPlans" p ON p."orderId"=o.id AND p."warehouseId"=ri."warehouseId"
    LEFT JOIN public."foreignTransitDocuments" t ON t."orderId"=o.id LEFT JOIN public."sapCatalog" c ON c."itemCode"=ri."sapItemCode"
    WHERE ri."receiptId"=ANY(${sql.param(ids)}::int[]) AND ri."quantityReceived">0 AND ri."warehouseId" IS NOT NULL AND NOT ri."isFixedAsset"
    AND EXISTS(SELECT 1 FROM public."foreignReceiptAllocations" a WHERE a."receiptItemId"=ri.id)
    AND coalesce(c."tipoArticulo",1) NOT IN(2,3) AND upper(coalesce(ri."sapItemCode",'')) NOT LIKE 'AFT%' ORDER BY ri.id`
  );
  checkProjects(
    user,
    sources.flatMap(s => s.allocations.map(a => a.projectId))
  );
  return { receipts, sources };
}
function calculate(
  sources: Source[],
  charges: Charge[],
  receipts: Receipt[]
): Snapshot {
  const ids = new Set(sources.map(s => s.receiptId));
  for (const r of receipts)
    if (!ids.has(r.id))
      fail(
        "Cada recepción debe incluir material repartido por proyecto en la bodega virtual de su orden extranjera."
      );
  for (const s of sources) {
    if (!s.exchangeRate)
      fail("Falta la tasa de cambio seleccionada en una de las órdenes.");
    if (!s.sapItemCode || !s.warehouseId)
      fail("Se requiere código de artículo y bodega para cada material.");
    if (
      s.allocations.reduce(
        (sum, a) => sum + decimalUnits(a.quantity, 4),
        BigInt(0)
      ) !== decimalUnits(s.quantity, 4)
    )
      fail("El total recibido por proyecto no coincide con la recepción.");
  }
  if (!sources.length)
    fail("Seleccione recepciones con materiales y cantidades positivas.");
  const byId = new Map(sources.map(s => [s.lineId, s]));
  const result = checked(() =>
    calculateForeignPurchaseCost(
      sources.map(s => ({ ...s, exchangeRate: s.exchangeRate! })),
      charges.map(c => ({ amountHnl: netChargeHnl(c), orderId: c.orderId }))
    )
  );
  const rates = Array.from(
    new Map(
      sources.map(s => [
        s.receiptId,
        {
          receiptId: s.receiptId,
          receiptNumber: s.receiptNumber,
          currency: s.currency,
          exchangeRate: s.exchangeRate!,
        },
      ])
    ).values()
  );
  return {
    rates,
    totals: {
      baseHnl: result.baseHnl,
      chargesHnl: result.chargesHnl,
      totalHnl: result.totalHnl,
    },
    charges,
    receipts,
    lines: result.lines.map(l => {
      const s = byId.get(l.lineId)!;
      return {
        ...l,
        itemName: s.itemName,
        warehouseId: s.warehouseId!,
        sapItemCode: s.sapItemCode!,
      };
    }),
  };
}
function receivedDistribution(line: Costed): ConsumptionDistribution {
  return {
    mode: "quantity",
    allocations: line.allocations.map(p => ({
      projectId: p.projectId,
      value: p.quantity,
      totalHnl: p.totalHnl,
    })),
  };
}

function consumptionSourceHash(data: Snapshot) {
  const basis = [
    data.rates.map(r => [r.receiptId, r.currency, r.exchangeRate]),
    data.charges.map(c => [
      c.tagId,
      c.orderId,
      c.document,
      c.amount,
      c.recoverableTax,
    ]),
    data.lines.map(l => [
      l.lineId,
      l.orderId,
      l.warehouseId,
      l.sapItemCode,
      l.quantity,
      l.baseHnl,
      l.chargesHnl,
      l.allocations.map(a => [a.projectId, a.quantity, a.totalHnl]),
    ]),
  ];
  return createHash("sha256").update(JSON.stringify(basis)).digest("hex");
}

function withConsumption(data: Snapshot, stored: StoredConsumption[] = []) {
  const sourceHash = consumptionSourceHash(data);
  const consumptionOutdated = stored.some(p => p.sourceHash !== sourceHash);
  const byLine = new Map<number, StoredConsumption[]>();
  for (const row of stored) {
    const parts = byLine.get(row.lineId) ?? [];
    parts.push(row);
    byLine.set(row.lineId, parts);
  }
  return {
    ...data,
    consumptionOutdated,
    lines: data.lines.map(line => {
      const parts = byLine.get(line.lineId);
      const consumption =
        parts && !consumptionOutdated
          ? checked(() =>
              calculateConsumptionDistribution(
                line.totalHnl,
                line.quantity,
                parts[0].mode,
                parts
              )
            )
          : (line.consumption ?? receivedDistribution(line));
      return { ...line, consumption };
    }),
  };
}

async function shipmentData(q: Executor, user: Actor, s: HeadRow) {
  if (s.snapshot) return withConsumption(s.snapshot);
  const linked = await shipmentReceiptIds(q, s.id);
  const charges = await rows<Charge>(
    q,
    sql`SELECT c."tagId",c.document,c.amount::text,c."recoverableTax"::text,c."orderId",t.name AS "tagName",t.account,t."sapCode",t.active
    FROM public."foreignShipmentCharges" c JOIN public."foreignCostTags" t ON t.id=c."tagId" WHERE c."shipmentId"=${s.id} ORDER BY c.id`
  );
  const { receipts, sources } = await readSources(
    q,
    user,
    linked,
    s.rateSource
  );
  const stored = await rows<StoredConsumption>(
    q,
    sql`
    SELECT "receiptItemId" AS "lineId","projectId",mode,value::text,"sourceHash"
    FROM public."foreignConsumptionAllocations" WHERE "shipmentId"=${s.id} ORDER BY "receiptItemId","projectId"`
  );
  return withConsumption(calculate(sources, charges, receipts), stored);
}
export async function getShipment(user: Actor, id: number) {
  requireCap(user, "read");
  const q = await db();
  return q.transaction(
    async tx => {
      const { snapshot, ...head } = await header(tx, user, id);
      const data = await shipmentData(tx, user, { ...head, snapshot });
      const history = await rows<{
        action: string;
        note: string;
        revision: number;
        actorId: number;
        actorName: string | null;
        createdAt: string;
        changes: ConsumptionChange[] | null;
      }>(
        tx,
        sql`SELECT e.action,e.note,e.revision,e."actorId",u.name AS "actorName",e."createdAt"::text,e."distributionChange" AS changes
          FROM public."foreignShipmentEvents" e JOIN public.users u ON u.id=e."actorId" WHERE e."shipmentId"=${id} ORDER BY e.revision`
      );
      // A returned distribution may refer to a project outside the viewer's current scope.
      const events = history.filter(
        event =>
          !event.changes ||
          event.changes.every(change =>
            [...change.before.allocations, ...change.after.allocations].every(
              a => canAccessProject(user, a.projectId)
            )
          )
      );
      const projectIds = Array.from(
        new Set([
          ...data.lines.flatMap(l =>
            [...l.allocations, ...l.consumption.allocations].map(
              a => a.projectId
            )
          ),
          ...events.flatMap(e =>
            (e.changes ?? []).flatMap(c =>
              [...c.before.allocations, ...c.after.allocations].map(
                a => a.projectId
              )
            )
          ),
        ])
      );
      const projects = await rows<{ id: number; name: string }>(
        tx,
        sql`SELECT id,name FROM public.projects WHERE id=ANY(${sql.param(projectIds)}::int[]) ORDER BY name`
      );
      const capabilities = foreignPurchaseCapabilities(user);
      const availableProjects =
        head.status === "review" && capabilities.review
          ? await rows<{ id: number; name: string }>(
              tx,
              sql`SELECT p.id,p.name FROM public.projects p
          WHERE p.status='activo' AND ${scope(user, sql`p.id`)} ORDER BY p.name,p.id`
            )
          : [];
      return {
        ...head,
        ...data,
        events,
        projects,
        availableProjects,
        receiptIds: data.receipts.map(r => r.id),
        capabilities,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}
async function event(
  q: Executor,
  id: number,
  revision: number,
  action: string,
  actorId: number,
  note = "",
  changes: ConsumptionChange[] | null = null
) {
  await q.execute(
    sql`INSERT INTO public."foreignShipmentEvents"("shipmentId",revision,action,"actorId",note,"distributionChange")
        VALUES(${id},${revision},${action},${actorId},${note},${changes ? JSON.stringify(changes) : null}::jsonb)`
  );
}
function sameDistribution(
  a: ConsumptionDistribution,
  b: ConsumptionDistribution
) {
  return (
    a.mode === b.mode &&
    a.allocations.length === b.allocations.length &&
    a.allocations.every(
      (p, i) =>
        p.projectId === b.allocations[i].projectId &&
        p.value === b.allocations[i].value
    )
  );
}

async function requireActiveConsumptionProjects(
  q: Executor,
  user: Actor,
  ids: number[]
) {
  const projectIds = Array.from(new Set(ids));
  checkProjects(user, projectIds);
  if (!projectIds.length) return;
  const active = await rows<{ id: number }>(
    q,
    sql`SELECT id FROM public.projects
    WHERE id=ANY(${sql.param(projectIds)}::int[]) AND status='activo' ORDER BY id FOR SHARE`
  );
  if (active.length !== projectIds.length)
    fail("Seleccione proyectos de consumo activos.");
}

function checkValidReceipts(receipts: Receipt[]) {
  if (
    receipts.some(
      r =>
        !["parcial", "completa", "cierre_incompleto"].includes(r.status) ||
        !r.invoiceStatus ||
        r.invoiceStatus === "anulada"
    )
  )
    fail("Una recepción o factura fue anulada o dejó de ser válida.");
}

export async function saveConsumption(
  user: Actor,
  input: z.infer<typeof consumptionInput>
) {
  requireCap(user, "review");
  const note = input.note.trim();
  if (!note) fail("Indique el motivo del ajuste de consumo.");
  const lineIds = input.lines.map(l => l.lineId);
  if (!lineIds.length || new Set(lineIds).size !== lineIds.length)
    fail("Indique cada línea de recepción una sola vez.");
  const q = await db();
  return q.transaction(async tx => {
    const s = await header(tx, user, input.id, true);
    if (s.status !== "review")
      conflict("El embarque debe estar en revisión de Costos.");
    const retry = s.revision === input.revision + 1;
    if (s.revision !== input.revision && !retry)
      conflict(
        "La revisión cambió. Actualice el embarque antes de ajustar el consumo."
      );
    await lockReceipts(tx, await shipmentReceiptIds(tx, s.id));
    const data = await shipmentData(tx, user, s);
    checkValidReceipts(data.receipts);
    if (data.consumptionOutdated)
      conflict(
        "La base del consumo cambió. Devuelva el embarque a borrador y recalcule el reparto."
      );
    const lines = new Map(data.lines.map(l => [l.lineId, l]));
    const changes: ConsumptionChange[] = [];
    const sourceHash = consumptionSourceHash(data);
    const values: SQL[] = [];
    for (const edit of input.lines) {
      const line = lines.get(edit.lineId);
      if (!line) fail("Una línea indicada no pertenece al embarque.");
      const after = checked(() =>
        calculateConsumptionDistribution(
          line.totalHnl,
          line.quantity,
          edit.mode,
          edit.allocations
        )
      );
      if (sameDistribution(after, line.consumption)) continue;
      changes.push({
        lineId: line.lineId,
        itemName: line.itemName,
        before: line.consumption,
        after,
      });
      if (!sameDistribution(after, receivedDistribution(line))) {
        for (const part of after.allocations)
          values.push(
            sql`(${s.id},${line.lineId},${part.projectId},${after.mode},${part.value},${sourceHash})`
          );
      }
    }
    if (retry) {
      const [previous] = await rows<{ changes: ConsumptionChange[] }>(
        tx,
        sql`SELECT "distributionChange" AS changes
        FROM public."foreignShipmentEvents" WHERE "shipmentId"=${s.id} AND revision=${s.revision}
          AND action='redistribute' AND "actorId"=${user.id} AND note=${note}`
      );
      if (
        !changes.length &&
        previous?.changes.every(c => lineIds.includes(c.lineId))
      )
        return { id: s.id, revision: s.revision };
      conflict(
        "La revisión cambió. Actualice el embarque antes de ajustar el consumo."
      );
    }
    if (!changes.length)
      fail("El reparto de consumo ya coincide con el indicado.");
    await requireActiveConsumptionProjects(
      tx,
      user,
      changes.flatMap(c => c.after.allocations.map(p => p.projectId))
    );
    await tx.execute(sql`DELETE FROM public."foreignConsumptionAllocations"
      WHERE "shipmentId"=${s.id} AND "receiptItemId"=ANY(${sql.param(changes.map(c => c.lineId))}::int[])`);
    if (values.length)
      await tx.execute(sql`INSERT INTO public."foreignConsumptionAllocations"
      ("shipmentId","receiptItemId","projectId",mode,value,"sourceHash") VALUES ${sql.join(values, sql`,`)}`);
    await tx.execute(
      sql`UPDATE public."foreignShipments" SET revision=revision+1,"updatedAt"=now() WHERE id=${s.id}`
    );
    await event(
      tx,
      s.id,
      s.revision + 1,
      "redistribute",
      user.id,
      note,
      changes
    );
    return { id: s.id, revision: s.revision + 1 };
  });
}

async function persistCharges(
  q: Executor,
  id: number,
  charges: z.infer<typeof shipmentInput>["charges"],
  orderIds: number[]
) {
  if (!charges.length) return;
  const tags = Array.from(new Set(charges.map(c => c.tagId)));
  const valid = await rows<{ id: number }>(
    q,
    sql`SELECT id FROM public."foreignCostTags" WHERE active AND id=ANY(${sql.param(tags)}::int[]) FOR SHARE`
  );
  if (valid.length !== tags.length)
    fail("Seleccione etiquetas activas para todos los cargos.");
  for (const c of charges) {
    checked(() => netChargeHnl(c));
    if (c.orderId && !orderIds.includes(c.orderId))
      fail("Un cargo corresponde a una orden ajena al embarque.");
  }
  await q.execute(sql`INSERT INTO public."foreignShipmentCharges"("shipmentId","tagId",document,amount,"recoverableTax","orderId") VALUES
    ${sql.join(
      charges.map(
        c =>
          sql`(${id},${c.tagId},${c.document},${c.amount},${c.recoverableTax},${c.orderId ?? null})`
      ),
      sql`,`
    )}`);
}
export async function saveShipment(
  user: Actor,
  input: z.infer<typeof shipmentInput>
) {
  requireCap(user, "prepare");
  const q = await db();
  return q.transaction(async tx => {
    if (new Set(input.receiptIds).size !== input.receiptIds.length)
      fail("Una recepción figura dos veces.");
    const existing = input.id ? await header(tx, user, input.id, true) : null;
    if (
      existing &&
      (existing.status !== "draft" || existing.revision !== input.revision)
    )
      conflict("El borrador ha cambiado. Actualice antes de guardar.");
    await lockReceipts(tx, input.receiptIds);
    const { receipts } = await readSources(
      tx,
      user,
      input.receiptIds,
      input.rateSource
    );
    for (const r of receipts) {
      if (
        !["completa", "parcial", "cierre_incompleto"].includes(r.status) ||
        !r.invoiceStatus ||
        !["borrador", "revisada", "rechazada"].includes(r.invoiceStatus)
      )
        fail(
          "La recepción debe estar registrada y su factura todavía abierta antes de enviar a Contabilidad."
        );
      if (r.shipmentId && r.shipmentId !== input.id)
        conflict("Una recepción ya pertenece a otro embarque.");
    }
    const [s] = await rows<HeadRow>(
      tx,
      existing
        ? sql`UPDATE public."foreignShipments" SET reference=${input.reference},"rateSource"=${input.rateSource},revision=revision+1,"updatedAt"=now()
      WHERE id=${existing.id} RETURNING id,reference,status,revision,"rateSource",snapshot`
        : sql`INSERT INTO public."foreignShipments"(reference,"rateSource","createdById") VALUES(${input.reference},${input.rateSource},${user.id}) RETURNING id,reference,status,revision,"rateSource",snapshot`
    );
    if (existing) {
      await tx.execute(
        sql`DELETE FROM public."foreignConsumptionAllocations" WHERE "shipmentId"=${s.id}`
      );
      await tx.execute(
        sql`DELETE FROM public."foreignShipmentCharges" WHERE "shipmentId"=${s.id}`
      );
      await tx.execute(
        sql`DELETE FROM public."foreignShipmentReceipts" WHERE "shipmentId"=${s.id}`
      );
    }
    await tx.execute(
      sql`INSERT INTO public."foreignShipmentReceipts"("shipmentId","receiptId") SELECT ${s.id},unnest(${sql.param(input.receiptIds)}::int[])`
    );
    await persistCharges(
      tx,
      s.id,
      input.charges,
      receipts.map(r => r.orderId)
    );
    await shipmentData(tx, user, s);
    await event(tx, s.id, s.revision, existing ? "edit" : "create", user.id);
    return { id: s.id };
  });
}
const actions = {
  submit: { from: "draft", to: "review", cap: "prepare" },
  approve: { from: "review", to: "approved", cap: "review" },
  return: { from: "review", to: "draft", cap: "review" },
  post: { from: "approved", to: "posted", cap: "post" },
} as const;
export async function transition(
  user: Actor,
  input: z.infer<typeof shipmentAction>
) {
  const action = actions[input.action];
  requireCap(user, input.action === "return" ? "read" : action.cap);
  if (input.action === "post" && input.confirmAmounts !== true)
    fail(
      "Contabilidad debe confirmar expresamente la tasa, los cargos y el total del embarque."
    );
  const q = await db();
  return q.transaction(async tx => {
    const s = await header(tx, user, input.id, true);
    if (s.status === action.to && s.revision === input.revision + 1) {
      const [last] = await rows<{ action: string; actorId: number }>(
        tx,
        sql`SELECT action,"actorId" FROM public."foreignShipmentEvents" WHERE "shipmentId"=${s.id} AND revision=${s.revision}`
      );
      if (last?.action === input.action && last.actorId === user.id)
        return { id: s.id, status: s.status };
    }
    const accountingReturn =
      input.action === "return" && s.status === "approved";
    if (input.action === "return")
      requireCap(user, accountingReturn ? "post" : "review");
    if (
      s.revision !== input.revision ||
      (!accountingReturn && s.status !== action.from)
    )
      conflict("El estado o la revisión del embarque ha cambiado.");
    if (input.action === "return" && !input.note)
      fail("Indique el motivo de la devolución.");
    const links = await shipmentReceiptIds(tx, s.id);
    await lockReceipts(tx, links);
    if (accountingReturn) {
      const processed = await rows<{ id: number }>(
        tx,
        sql`SELECT id FROM public.invoices WHERE "receiptId"=ANY(${sql.param(links)}::int[]) AND status IN ('pendiente_contabilizar','registrada') LIMIT 1`
      );
      if (processed.length)
        fail(
          "Devuelva primero a revisión las facturas que están en Contabilidad antes de corregir su nacionalización."
        );
    }
    const data =
      input.action === "return" ? null : await shipmentData(tx, user, s);
    if (data) {
      const actual = await rows<Receipt>(
        tx,
        sql`${receiptSelect} WHERE sr."shipmentId"=${s.id} ORDER BY r.id`
      );
      checkValidReceipts(actual);
      if (input.action === "approve") {
        if (data.consumptionOutdated)
          conflict(
            "La base del consumo cambió. Devuelva el embarque a borrador y recalcule el reparto."
          );
        const destinations = await rows<{ projectId: number }>(
          tx,
          sql`SELECT DISTINCT "projectId"
          FROM public."foreignConsumptionAllocations" WHERE "shipmentId"=${s.id}`
        );
        await requireActiveConsumptionProjects(
          tx,
          user,
          destinations.map(p => p.projectId)
        );
      }
      if (
        input.action === "approve" &&
        data.charges.some(
          c => !c.active || (!c.account && netChargeHnl(c) !== "0.00")
        )
      )
        fail(
          "Para aprobar, cada cargo capitalizable necesita una etiqueta activa con cuenta transitoria indicada por Contabilidad."
        );
    }
    if (input.action === "return") {
      await tx.execute(
        sql`DELETE FROM public."foreignConsumptionAllocations" WHERE "shipmentId"=${s.id}`
      );
    }
    if (input.action === "post" && data) {
      // Landed stock follows the physical receipt. Accounting's distribution is in the approved snapshot.
      const parts = data.lines.flatMap(l =>
        l.allocations.map(
          a =>
            sql`(${s.id},${l.lineId},${a.projectId},${l.warehouseId},${l.sapItemCode},${a.quantity},${a.totalHnl},${l.unitCostHnl})`
        )
      );
      await tx.execute(sql`INSERT INTO public."foreignLandedCosts"("shipmentId","receiptItemId","projectId","warehouseId","sapItemCode",quantity,"totalHnl","unitCostHnl")
        VALUES ${sql.join(parts, sql`,`)}`);
    }
    await tx.execute(sql`UPDATE public."foreignShipments" SET status=${action.to},revision=revision+1,"updatedAt"=now(),
      snapshot=${input.action === "approve" ? JSON.stringify(data) : input.action === "return" ? null : s.snapshot ? JSON.stringify(s.snapshot) : null}::jsonb WHERE id=${s.id}`);
    const note =
      input.action === "post"
        ? "Contabilidad confirmó las tasas, los cargos y el total de la instantánea aprobada. " +
          input.note
        : input.note;
    await event(tx, s.id, s.revision + 1, input.action, user.id, note);
    return { id: s.id, status: action.to };
  });
}
