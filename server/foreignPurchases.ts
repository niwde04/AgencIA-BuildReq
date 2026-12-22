import { TRPCError } from "@trpc/server";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  calculateForeignPurchaseCost,
  type ConsumptionDistribution,
} from "../shared/foreign-purchase-cost";
import {
  allocationInput,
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
import {
  consolidateShipmentInvoices,
  SUPPLIER_INVOICE_REQUIRED,
  type ConsolidatedShipmentInvoices,
} from "../shared/foreign-shipment-invoices";
import { getDb } from "./db";
import { recordLandedArticleCosts } from "./articleCostHistory";
import type { PageInput } from "./paginatedLists";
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
  projectName: string;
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
  currency: "USD" | "HNL";
  suggestedReference: string;
  suggestedDocumentDate: string | null;
  suggestedExchangeRate: string | null;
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
  currency: "USD" | "HNL";
  reference: string | null;
  documentDate: string | null;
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
  invoices: ConsolidatedShipmentInvoices;
  rates: {
    receiptId: number;
    receiptNumber: string;
    currency: string;
    exchangeRate: string;
  }[];
  totals: { baseHnl: string; chargesHnl: string; totalHnl: string };
  lines: Costed[];
  charges: Charge[];
  receipts: Receipt[];
};
type HeadRow = Header & {
  snapshot:
    | (Omit<Snapshot, "invoices"> & { invoices?: ConsolidatedShipmentInvoices })
    | null;
};
type ConsumptionChange = {
  lineId: number;
  itemName: string;
  before: ConsumptionDistribution;
  after: ConsumptionDistribution;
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
  r.currency,coalesce(r."invoiceNumber",t.reference,'') AS "suggestedReference",
  coalesce(r."documentDate"::date,t."documentDate")::text AS "suggestedDocumentDate",
  CASE WHEN r.currency='HNL' THEN 1 ELSE coalesce(t."exchangeRate",r."exchangeRate") END::text AS "suggestedExchangeRate",
  i.id AS "invoiceId",i.status::text AS "invoiceStatus",r.status::text AS status,sr."shipmentId" FROM public.receipts r
  JOIN public."purchaseOrders" o ON r."sourceType"='purchase_order' AND o.id=r."sourceId"
  LEFT JOIN public."foreignTransitDocuments" t ON t."orderId"=o.id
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
    sql`SELECT a."orderItemId",a."projectId",p.name AS "projectName",a.value::text,coalesce((
    SELECT sum(ra.quantity) FROM public."foreignReceiptAllocations" ra JOIN public."receiptItems" ri ON ri.id=ra."receiptItemId"
    JOIN public.receipts r ON r.id=ri."receiptId" WHERE r."sourceType"='purchase_order' AND r."sourceId"=${orderId} AND r.status IN ${receivedStatuses}
    AND ri."sourceItemId"=oi.id AND ra."projectId"=a."projectId"),0)::text AS received
    FROM public."foreignOrderAllocations" a JOIN public."purchaseOrderItems" oi ON oi.id=a."orderItemId"
    JOIN public.projects p ON p.id=a."projectId" WHERE oi."purchaseOrderId"=${orderId}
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
    ON ra."receiptItemId"=ri.id WHERE ri."receiptId"=r.id AND NOT (${scope(user, sql`ra."projectId"`)}))))`;
}
export async function getOrder(user: Actor, orderId: number) {
  requireCap(user, "read");
  const q = await db();
  const base = await orderBase(q, user, orderId);
  const projects = await rows<{ id: number; name: string }>(
    q,
    sql`SELECT p.id,p.name FROM public.projects p
    WHERE p.status='activo' AND NOT p."useSecondaryFinancialGroup" AND ${scope(user, sql`p.id`)} ORDER BY p.name,p.id`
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
    sql`SELECT DISTINCT s.id,s.reference,s.status,s.revision FROM public."foreignShipments" s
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
    projectName: string;
    percentage: string;
    subtotal: string;
  }>(
    q,
    sql`
    SELECT a."invoiceItemId",i.id AS "invoiceId",i."invoiceDocumentNumber" AS "invoiceNumber",i.currency,ii."itemName",
      a."projectId",p.name AS "projectName",a.percentage::text,a.subtotal::text
    FROM public."foreignServiceAllocations" a
    JOIN public."invoiceItems" ii ON ii.id=a."invoiceItemId" JOIN public.invoices i ON i.id=ii."invoiceId"
    JOIN public.projects p ON p.id=a."projectId" WHERE i."purchaseOrderId"=${orderId}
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
    const needsWarehouse = input.allocations.some(a =>
      materials.has(a.orderItemId)
    );
    const warehouseId = needsWarehouse ? input.warehouseId : null;
    if (needsWarehouse && !warehouseId)
      fail(
        "Seleccione la bodega virtual compartida para el reparto de materiales."
      );
    const projects = await rows<{
      id: number;
      useSecondaryFinancialGroup: boolean;
    }>(
      tx,
      sql`SELECT p.id,p."useSecondaryFinancialGroup" FROM public.projects p
      WHERE p.id=ANY(${sql.param(projectIds)}::int[]) AND p.status='activo' ORDER BY p.id FOR SHARE`
    );
    if (projects.length !== projectIds.length)
      fail("Todos los proyectos del reparto deben estar activos.");
    const secondaryProjectIds = new Set(
      projects.filter(p => p.useSecondaryFinancialGroup).map(p => p.id)
    );
    if (input.allocations.some(a => secondaryProjectIds.has(a.projectId)))
      fail("Seleccione proyectos que no usen grupo financiero secundario.");
    if (warehouseId) {
      const [warehouse] = await rows<{ id: number }>(
        tx,
        sql`SELECT w.id FROM public.warehouses w JOIN public.projects p ON p.id=${order.projectId}
        WHERE w.id=${warehouseId} AND w."isActive" AND w."isSharedWarehouse" AND ${assignedWarehouse(sql`p`, sql`w.id`)}`
      );
      if (!warehouse)
        fail(
          "Seleccione una bodega compartida activa asignada al proyecto de la orden."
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
// El permiso individual se vuelve a evaluar dentro del INSERT, incluso con la
// pantalla abierta. Nunca se toma un identificador de usuario del formulario.
function tagCreationGrant(user: Actor) {
  return sql`EXISTS (
    SELECT 1 FROM private.foreign_cost_tag_creators c
    JOIN public.users u ON u.id=c.user_id
    WHERE c.user_id=${user.id} AND u."isActive"
      AND u."buildreqRole"='administrador_proyecto'
  )`;
}
export async function getCapabilities(user: Actor) {
  const caps = foreignPurchaseCapabilities(user);
  if (caps.manageTags || user.buildreqRole !== "administrador_proyecto")
    return { ...caps, createTags: caps.manageTags };
  const [grant] = await rows<{ allowed: boolean }>(
    await db(),
    sql`SELECT ${tagCreationGrant(user)} AS allowed`
  );
  return { ...caps, createTags: grant?.allowed === true };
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
  const editing = input.id !== undefined;
  if (editing || user.buildreqRole !== "administrador_proyecto")
    requireCap(user, "manageTags");
  const canInsert = foreignPurchaseCapabilities(user).manageTags
    ? sql`true`
    : tagCreationGrant(user);
  const q = await db();
  const [tag] = await rows<{ id: number }>(
    q,
    editing
      ? sql`UPDATE public."foreignCostTags" SET name=${input.name},account=${input.account},"sapCode"=${input.sapCode},active=${input.active} WHERE id=${input.id} RETURNING id`
      : sql`INSERT INTO public."foreignCostTags"(name,account,"sapCode",active)
            SELECT ${input.name},${input.account},${input.sapCode},${input.active}
            WHERE ${canInsert} RETURNING id`
  );
  if (!tag && !editing)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene permiso para crear etiquetas de cargos.",
    });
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
    sql`SELECT s.id,s.reference,s.status,s.revision FROM public."foreignShipments" s
    WHERE s.reference ILIKE ${"%" + search + "%"} AND ${canSeeShipment(user, sql`s.id`)} ORDER BY s.id DESC LIMIT 25 OFFSET ${(page - 1) * 25}`
  );
}
export async function pendingAccounting(
  user: Actor,
  { search, page: requestedPage = 1, pageSize = 10 }: PageInput = {}
) {
  requireCap(user, "post");
  const q = await db();
  const pending = sql`s.status='approved' AND ${canSeeShipment(user, sql`s.id`)}`;
  const matches = search
    ? sql`strpos(lower(s.reference),lower(${search}))>0`
    : sql`true`;
  return q.transaction(
    async tx => {
      const [{ total, totalAll }] = await rows<{
        total: number;
        totalAll: number;
      }>(
        tx,
        sql`SELECT count(*)::int AS "totalAll",count(*) FILTER (WHERE ${matches})::int AS total
        FROM public."foreignShipments" s WHERE ${pending}`
      );
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const page = Math.min(requestedPage, totalPages);
      if (!total)
        return { items: [], total, totalAll, page, pageSize, totalPages };
      const items = await rows<{
        id: number;
        reference: string;
        updatedAt: string;
        receiptCount: number;
        totalHnl: string | null;
      }>(
        tx,
        sql`SELECT s.id,s.reference,
          to_char(s."updatedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "updatedAt",
          (SELECT count(*)::int FROM public."foreignShipmentReceipts" sr WHERE sr."shipmentId"=s.id) AS "receiptCount",
          s.snapshot #>> '{totals,totalHnl}' AS "totalHnl"
        FROM public."foreignShipments" s WHERE ${pending} AND ${matches}
        ORDER BY s."updatedAt",s.id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`
      );
      return { items, total, totalAll, page, pageSize, totalPages };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}
async function header(q: Executor, user: Actor, id: number, lock = false) {
  const [s] = await rows<HeadRow>(
    q,
    sql`SELECT s.id,s.reference,s.status,s.revision,s.snapshot FROM public."foreignShipments" s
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
  shipmentId: number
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
    sql`SELECT r.id AS "receiptId",r."receiptNumber",r.currency,si.reference,si."documentDate"::text AS "documentDate",ri.id AS "lineId",o.id AS "orderId",ri."itemName",ri."warehouseId",ri."sapItemCode",
    ri."quantityReceived"::text AS quantity,
    CASE WHEN r."pricesIncludeTax" THEN round(ri.subtotal/nullif(ri."quantityReceived",0),8) ELSE ri."unitPrice" END::text AS "unitPrice",
    CASE WHEN r.currency='HNL' THEN 1 ELSE si."exchangeRate" END::text AS "exchangeRate",
    (SELECT jsonb_agg(jsonb_build_object('projectId',a."projectId",'quantity',a.quantity::text) ORDER BY a."projectId")
      FROM public."foreignReceiptAllocations" a WHERE a."receiptItemId"=ri.id) AS allocations
    FROM public."receiptItems" ri JOIN public.receipts r ON r.id=ri."receiptId" JOIN public."purchaseOrders" o ON o.id=r."sourceId"
    JOIN public."foreignOrderPlans" p ON p."orderId"=o.id AND p."warehouseId"=ri."warehouseId"
    LEFT JOIN public."foreignShipmentInvoices" si ON si."shipmentId"=${shipmentId} AND si."receiptId"=r.id LEFT JOIN public."sapCatalog" c ON c."itemCode"=ri."sapItemCode"
    WHERE ri."receiptId"=ANY(${sql.param(ids)}::int[]) AND ri."quantityReceived">0 AND ri."warehouseId" IS NOT NULL AND NOT ri."isFixedAsset"
    AND EXISTS(SELECT 1 FROM public."foreignReceiptAllocations" a WHERE a."receiptItemId"=ri.id)
    AND coalesce(c."tipoArticulo",1) NOT IN(2,3) AND upper(coalesce(ri."sapItemCode",'')) NOT LIKE 'AFT%' ORDER BY ri.id`
  );
  if (sources.some(s => !s.reference || !s.documentDate || !s.exchangeRate))
    fail(SUPPLIER_INVOICE_REQUIRED);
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
    if (!s.exchangeRate) fail(SUPPLIER_INVOICE_REQUIRED);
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
    invoices: checked(() =>
      consolidateShipmentInvoices(
        receipts.map(receipt => {
          const lines = sources.filter(s => s.receiptId === receipt.id);
          const first = lines[0];
          return {
            receiptId: receipt.id,
            receiptNumber: receipt.receiptNumber,
            orderNumber: receipt.orderNumber,
            reference: first.reference!,
            documentDate: first.documentDate!,
            currency: first.currency,
            exchangeRate: first.exchangeRate!,
            lines,
          };
        }),
        charges.map(c => ({
          ...c,
          orderNumber:
            c.orderId == null
              ? null
              : receipts.find(r => r.orderId === c.orderId)!.orderNumber,
        }))
      )
    ),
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
async function shipmentData(
  q: Executor,
  user: Actor,
  s: HeadRow
): Promise<Snapshot> {
  if (s.snapshot) {
    const snapshot = s.snapshot;
    const invoices = snapshot.invoices ?? {
      ...consolidateShipmentInvoices(
        [],
        snapshot.charges.map(c => ({
          ...c,
          orderNumber:
            snapshot.receipts.find(r => r.orderId === c.orderId)?.orderNumber ??
            null,
        }))
      ),
      totals: {
        merchandiseHnl: snapshot.totals.baseHnl,
        chargesHnl: snapshot.totals.chargesHnl,
        totalHnl: snapshot.totals.totalHnl,
      },
    };
    return { ...snapshot, invoices };
  }
  const linked = await shipmentReceiptIds(q, s.id);
  const charges = await rows<Charge>(
    q,
    sql`SELECT c."tagId",c.document,c.amount::text,c."recoverableTax"::text,c."orderId",t.name AS "tagName",t.account,t."sapCode",t.active
    FROM public."foreignShipmentCharges" c JOIN public."foreignCostTags" t ON t.id=c."tagId" WHERE c."shipmentId"=${s.id} ORDER BY c.id`
  );
  const { receipts, sources } = await readSources(q, user, linked, s.id);
  return calculate(sources, charges, receipts);
}
export async function getShipment(user: Actor, id: number) {
  requireCap(user, "read");
  const q = await db();
  return q.transaction(
    async tx => {
      const { snapshot, ...head } = await header(tx, user, id);
      let data: Snapshot;
      let invoiceRegistrationRequired = false;
      try {
        data = await shipmentData(tx, user, { ...head, snapshot });
      } catch (error) {
        // Old drafts/reviews must remain editable/returnable without inventing invoices.
        if (
          !(error instanceof TRPCError) ||
          error.message !== SUPPLIER_INVOICE_REQUIRED ||
          !["draft", "review"].includes(head.status)
        )
          throw error;
        invoiceRegistrationRequired = true;
        const receipts = await rows<Receipt>(
          tx,
          sql`${receiptSelect} WHERE sr."shipmentId"=${id} ORDER BY r.id`
        );
        const charges = await rows<Charge>(
          tx,
          sql`SELECT c."tagId",c.document,c.amount::text,c."recoverableTax"::text,c."orderId",t.name AS "tagName",t.account,t."sapCode",t.active
          FROM public."foreignShipmentCharges" c JOIN public."foreignCostTags" t ON t.id=c."tagId" WHERE c."shipmentId"=${id} ORDER BY c.id`
        );
        const invoices = consolidateShipmentInvoices(
          [],
          charges.map(c => ({
            ...c,
            orderNumber:
              receipts.find(r => r.orderId === c.orderId)?.orderNumber ?? null,
          }))
        );
        data = {
          receipts,
          charges,
          invoices,
          rates: [],
          lines: [],
          totals: {
            baseHnl: invoices.totals.merchandiseHnl,
            chargesHnl: invoices.totals.chargesHnl,
            totalHnl: invoices.totals.totalHnl,
          },
        };
      }
      const receiptInvoices = invoiceRegistrationRequired
        ? await rows<
            Pick<
              ConsolidatedShipmentInvoices["supplier"][number],
              | "receiptId"
              | "reference"
              | "documentDate"
              | "exchangeRate"
              | "currency"
            >
          >(
            tx,
            sql`SELECT si."receiptId",si.reference,si."documentDate"::text,CASE WHEN r.currency='HNL' THEN 1 ELSE si."exchangeRate" END::text AS "exchangeRate",r.currency
            FROM public."foreignShipmentInvoices" si JOIN public.receipts r ON r.id=si."receiptId" WHERE si."shipmentId"=${id} ORDER BY si."receiptId"`
          )
        : data.invoices.supplier.map(
            ({
              receiptId,
              reference,
              documentDate,
              exchangeRate,
              currency,
            }) => ({
              receiptId,
              reference,
              documentDate,
              exchangeRate,
              currency,
            })
          );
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
          ...data.lines.flatMap(l => l.allocations.map(a => a.projectId)),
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
      return {
        ...head,
        ...data,
        events,
        projects,
        receiptInvoices,
        legacyInvoices: !!snapshot && !snapshot.invoices,
        invoiceRegistrationRequired,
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
async function requireActiveProjects(q: Executor, user: Actor, ids: number[]) {
  const projectIds = Array.from(new Set(ids));
  checkProjects(user, projectIds);
  if (!projectIds.length) return;
  const active = await rows<{ id: number }>(
    q,
    sql`SELECT id FROM public.projects
    WHERE id=ANY(${sql.param(projectIds)}::int[]) AND status='activo' ORDER BY id FOR SHARE`
  );
  if (active.length !== projectIds.length)
    fail("Seleccione proyectos destino activos.");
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
  const invoiceIds = input.invoices?.map(i => i.receiptId) ?? [];
  if (
    invoiceIds.length !== input.receiptIds.length ||
    new Set(invoiceIds).size !== invoiceIds.length ||
    input.receiptIds.some(id => !invoiceIds.includes(id))
  )
    fail(
      "Cada recepción del embarque debe tener una sola factura del proveedor."
    );
  const parsedInvoices = shipmentInput.shape.invoices.safeParse(input.invoices);
  if (!parsedInvoices.success) fail(SUPPLIER_INVOICE_REQUIRED);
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
    const receipts = await rows<Receipt>(
      tx,
      sql`${receiptSelect} WHERE r.id=ANY(${sql.param(input.receiptIds)}::int[]) AND o."purchaseType"='extranjera'
      AND ${scope(user, sql`o."projectId"`)} AND ${scope(user, sql`coalesce(r."projectId",o."projectId")`)} ORDER BY r.id`
    );
    if (receipts.length !== input.receiptIds.length)
      fail(
        "Todas las recepciones deben pertenecer a órdenes extranjeras accesibles."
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
        ? sql`UPDATE public."foreignShipments" SET reference=${input.reference},revision=revision+1,"updatedAt"=now()
      WHERE id=${existing.id} RETURNING id,reference,status,revision,snapshot`
        : sql`INSERT INTO public."foreignShipments"(reference,"createdById") VALUES(${input.reference},${user.id}) RETURNING id,reference,status,revision,snapshot`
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
    await tx.execute(sql`INSERT INTO public."foreignShipmentInvoices"("shipmentId","receiptId",reference,"documentDate","exchangeRate") VALUES
      ${sql.join(
        parsedInvoices.data.map(
          invoice =>
            sql`(${s.id},${invoice.receiptId},${invoice.reference},${invoice.documentDate},${receipts.find(r => r.id === invoice.receiptId)!.currency === "HNL" ? "1" : invoice.exchangeRate})`
        ),
        sql`,`
      )}`);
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
  submit: { from: "draft", to: "approved", cap: "prepare" },
  return: { from: "review", to: "draft", cap: "prepare" },
  post: { from: "approved", to: "posted", cap: "post" },
} as const;
export async function transition(
  user: Actor,
  input: z.infer<typeof shipmentAction>
) {
  input = shipmentAction.parse(input);
  const action = actions[input.action];
  requireCap(user, input.action === "return" ? "read" : action.cap);
  if (input.action === "post" && input.confirmAmounts !== true)
    fail(
      "Debe confirmar expresamente la tasa, los cargos y el total del embarque."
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
      requireCap(
        user,
        accountingReturn || foreignPurchaseCapabilities(user).post
          ? "post"
          : "prepare"
      );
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
      if (input.action === "submit") {
        await requireActiveProjects(
          tx,
          user,
          data.lines.flatMap(l => l.allocations.map(a => a.projectId))
        );
      }
      if (
        input.action === "submit" &&
        data.charges.some(
          c => !c.active || (!c.account && netChargeHnl(c) !== "0.00")
        )
      )
        fail(
          "Para enviar a Contabilidad, cada cargo capitalizable necesita una etiqueta activa con cuenta transitoria indicada por Contabilidad."
        );
    }
    if (input.action === "return") {
      await tx.execute(
        sql`DELETE FROM public."foreignConsumptionAllocations" WHERE "shipmentId"=${s.id}`
      );
    }
    if (input.action === "post" && data) {
      // Landed costs follow the quantities in the physical receipt.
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
      snapshot=${input.action === "submit" ? JSON.stringify(data) : input.action === "return" ? null : s.snapshot ? JSON.stringify(s.snapshot) : null}::jsonb WHERE id=${s.id}`);
    if (input.action === "post") await recordLandedArticleCosts(tx, s.id);
    const note =
      input.action === "post"
        ? "Se confirmaron las tasas, los cargos y el total del embarque aprobado. " +
          input.note
        : input.note;
    await event(tx, s.id, s.revision + 1, input.action, user.id, note);
    return { id: s.id, status: action.to };
  });
}
