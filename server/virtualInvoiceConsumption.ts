import { TRPCError } from "@trpc/server";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "./db";
import { getProjectScopeIds, type ProjectScopedUser } from "./projectAccess";
import {
  foreignId,
  foreignPurchaseCapabilities,
} from "../shared/foreign-purchases";
import {
  calculateConsumptionDistribution,
  type ConsumptionMode,
} from "../shared/foreign-purchase-cost";

type Actor = ProjectScopedUser & { id: number };
type Executor = { execute(query: SQL): Promise<{ rows: unknown[] }> };
type Status = "available" | "review" | "approved";
type Part = { projectId: number; value: string; amount: string };
type Line = {
  lineId: number;
  itemName: string;
  quantity: string;
  unit: string | null;
  amount: string;
  mode: ConsumptionMode;
  allocations: Part[];
};
type Head = {
  id: number;
  number: string;
  currency: string;
  status: string;
  projectName: string;
  projectId: number;
  reviewStatus: Status;
  revision: number;
  includeLocal: boolean;
  hasLocal: boolean;
  snapshot: { lines: Line[] } | null;
};
type History = {
  revision: number;
  action: string;
  note: string;
  actor: string;
  at: string;
  before: Line[] | null;
  after: Line[] | null;
};
export const reviewInput = z.object({
  id: foreignId,
  revision: z.number().int().min(0),
  action: z.enum(["start", "save", "approve", "reopen"]),
  note: z.string().trim().max(1000).optional(),
  lines: z
    .array(
      z.object({
        lineId: foreignId,
        mode: z.enum(["quantity", "percentage"]),
        allocations: z
          .array(
            z.object({
              projectId: foreignId,
              value: z.string().regex(/^\d{1,14}(?:\.\d{1,4})?$/),
            })
          )
          .min(1)
          .max(100),
      })
    )
    .min(1)
    .max(500)
    .optional(),
});
type Input = z.infer<typeof reviewInput>;
export const listInput = z.object({
  search: z.string().trim().max(120).optional(),
  candidates: z.boolean().optional(),
  page: z.number().int().min(1).max(100000).optional(),
});

async function database() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Base de datos no disponible.",
    });
  return db;
}
async function rows<T>(db: Executor, query: SQL): Promise<T[]> {
  return (await db.execute(query)).rows as T[];
}
function invalid(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}
function canReadInvoiceCosts(user: Actor) {
  const access = foreignPurchaseCapabilities(user);
  return access.prepare || access.review || access.post;
}
function allowed(user: Actor, cap: "read" | "prepare" | "review") {
  if (
    !(cap === "read"
      ? canReadInvoiceCosts(user)
      : foreignPurchaseCapabilities(user)[cap])
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Su usuario no tiene permiso para esta operación de Costos.",
    });
}
function visibleProject(ids: number[] | undefined, column: SQL) {
  return ids === undefined
    ? sql`true`
    : sql`${column}=ANY(${sql.param(ids)}::int[])`;
}
const joins = sql`FROM public.invoices i JOIN public."purchaseOrders" o ON o.id=i."purchaseOrderId"
  JOIN public.receipts r ON r.id=i."receiptId" AND r."sourceType"='purchase_order' AND r."sourceId"=o.id
  JOIN public.projects project ON project.id=i."projectId" LEFT JOIN public."virtualCostReviews" v ON v."invoiceId"=i.id`;
const services = sql`EXISTS(SELECT 1 FROM public."invoiceItems" ii JOIN public."foreignServiceAllocations" a ON a."invoiceItemId"=ii.id WHERE ii."invoiceId"=i.id)`;
const localLine = sql`(o."purchaseType"='local' AND w."isSharedWarehouse" AND NOT ii."isFixedAsset" AND NOT ri."isFixedAsset"
  AND coalesce(c."tipoArticulo",1) NOT IN (2,3) AND upper(coalesce(ii."currentSapItemCode",ri."sapItemCode",'')) NOT LIKE 'AFT%')`;
const itemJoins = sql`JOIN public."receiptItems" ri ON ri.id=ii."receiptItemId" AND ri."receiptId"=i."receiptId"
  LEFT JOIN public.warehouses w ON w.id=ri."warehouseId"
  LEFT JOIN public."sapCatalog" c ON c."itemCode"=coalesce(ii."currentSapItemCode",ri."sapItemCode")`;
const localMaterial = sql`(o."purchaseType"='local' AND EXISTS(SELECT 1 FROM public."invoiceItems" ii ${itemJoins} WHERE ii."invoiceId"=i.id AND ${localLine}))`;
const open = sql`i.status IN ('borrador','rechazada','revisada','pendiente_contabilizar')`;
function destinationsVisible(ids: number[] | undefined, path: SQL) {
  if (ids === undefined) return sql`true`;
  return sql`NOT EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(${path},'[]'::jsonb)) line
    CROSS JOIN LATERAL jsonb_array_elements(line->'allocations') part WHERE NOT (${visibleProject(ids, sql`(part->>'projectId')::int`)}))`;
}
function scope(user: Actor) {
  const ids = getProjectScopeIds(user);
  if (ids === undefined) return sql`true`;
  return sql`(${visibleProject(ids, sql`i."projectId"`)} AND ${visibleProject(ids, sql`o."projectId"`)}
    AND ${visibleProject(ids, sql`coalesce(r."projectId",o."projectId")`)} AND
    NOT EXISTS(SELECT 1 FROM public."invoiceItems" ii JOIN public."foreignServiceAllocations" a ON a."invoiceItemId"=ii.id WHERE ii."invoiceId"=i.id AND NOT (${visibleProject(ids, sql`a."projectId"`)}))
    AND ${destinationsVisible(ids, sql`v.snapshot->'lines'`)})`;
}
const status = sql`coalesce(v.status,CASE WHEN ${services} THEN 'review' ELSE 'available' END)`;
const headerColumns = sql`i.id,i."invoiceDocumentNumber" AS number,i.currency,i.status::text,project.name AS "projectName",i."projectId",
  ${status} AS "reviewStatus",coalesce(v.revision,0) AS revision,coalesce(v."includeLocalMaterials",false) AS "includeLocal",${localMaterial} AS "hasLocal"`;
async function header(
  db: Executor,
  user: Actor,
  id: number
): Promise<Head | undefined> {
  const [head] = await rows<Head>(
    db,
    sql`SELECT ${headerColumns},v.snapshot ${joins} WHERE i.id=${id} AND ${scope(user)}
    AND (v."invoiceId" IS NOT NULL OR (${open} AND (${services} OR ${localMaterial})))`
  );
  return head;
}
export async function listInvoices(
  user: Actor,
  input: z.infer<typeof listInput> = {}
) {
  allowed(user, "read");
  const db = await database();
  const filter = input.candidates
    ? sql`v."invoiceId" IS NULL AND ${open} AND ${localMaterial} AND NOT ${services}`
    : sql`(v."invoiceId" IS NOT NULL OR (${open} AND ${services}))`;
  const match = input.search
    ? sql`AND (i."invoiceDocumentNumber" ILIKE ${"%" + input.search + "%"} OR i."invoiceNumber" ILIKE ${"%" + input.search + "%"})`
    : sql.empty();
  const list = await rows<
    Pick<
      Head,
      "id" | "number" | "currency" | "status" | "reviewStatus" | "projectName"
    >
  >(
    db,
    sql`
    SELECT i.id,i."invoiceDocumentNumber" AS number,i.currency,i.status::text,${status} AS "reviewStatus",project.name AS "projectName"
    ${joins} WHERE ${filter} AND ${scope(user)} ${match} ORDER BY i.id DESC LIMIT 21 OFFSET ${((input.page ?? 1) - 1) * 20}`
  );
  return { items: list.slice(0, 20), hasNext: list.length > 20 };
}
export async function availability(user: Actor, id: number) {
  if (!canReadInvoiceCosts(user))
    return { available: false, reviewStatus: null };
  const head = await header(await database(), user, id);
  return { available: !!head, reviewStatus: head?.reviewStatus ?? null };
}
async function originalLines(
  db: Executor,
  head: Head,
  includeLocal = head.includeLocal || head.reviewStatus === "available"
): Promise<Line[]> {
  return rows<Line>(
    db,
    sql`SELECT ii.id AS "lineId",ii."itemName",ii.quantity::text,ii.unit,round(ii.subtotal,2)::text AS amount,
    CASE WHEN shares.parts IS NULL THEN 'quantity' ELSE 'percentage' END AS mode,
    coalesce(shares.parts,jsonb_build_array(jsonb_build_object('projectId',i."projectId",'value',ii.quantity::text,'amount',round(ii.subtotal,2)::text))) AS allocations
    FROM public."invoiceItems" ii JOIN public.invoices i ON i.id=ii."invoiceId" JOIN public."purchaseOrders" o ON o.id=i."purchaseOrderId" ${itemJoins}
    LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('projectId',a."projectId",'value',a.percentage::text,'amount',a.subtotal::text) ORDER BY a."projectId") AS parts
      FROM public."foreignServiceAllocations" a WHERE a."invoiceItemId"=ii.id) shares ON true
    WHERE i.id=${head.id} AND (shares.parts IS NOT NULL OR (${includeLocal} AND ${localLine})) ORDER BY ii.id`
  );
}
function flags(user: Actor, head: Head) {
  const cap = foreignPurchaseCapabilities(user);
  const mutable = [
    "borrador",
    "revisada",
    "rechazada",
    "pendiente_contabilizar",
  ].includes(head.status);
  return {
    canStart:
      cap.prepare &&
      mutable &&
      head.hasLocal &&
      !head.includeLocal &&
      head.reviewStatus !== "approved",
    canEdit: cap.review && mutable && head.reviewStatus === "review",
    canApprove: cap.review && mutable && head.reviewStatus === "review",
    canReopen: cap.review && mutable && head.reviewStatus === "approved",
  };
}
export async function invoiceDetail(user: Actor, id: number) {
  allowed(user, "read");
  const db = await database();
  const head = await header(db, user, id);
  if (!head)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "No se encontró una factura de bodega virtual disponible.",
    });
  const lines = head.snapshot?.lines ?? (await originalLines(db, head));
  const ids = getProjectScopeIds(user);
  const history = await rows<History>(
    db,
    sql`SELECT e.revision,e.action,e.note,coalesce(u.name,'Sistema') AS actor,e."recordedAt" AS at,e."beforeLines" AS before,e."afterLines" AS after
    FROM public."virtualCostReviewEvents" e LEFT JOIN public.users u ON u.id=e."actorId" WHERE e."invoiceId"=${id}
    AND ${destinationsVisible(ids, sql`e."beforeLines"`)} AND ${destinationsVisible(ids, sql`e."afterLines"`)} ORDER BY e.revision DESC`
  );
  const referenced = Array.from(
    new Set(
      [
        ...lines,
        ...history.flatMap(e => [...(e.before ?? []), ...(e.after ?? [])]),
      ].flatMap(l => l.allocations.map(a => a.projectId))
    )
  );
  const projects = await rows<{ id: number; name: string; active: boolean }>(
    db,
    sql`SELECT p.id,p.name,(p.status='activo') AS active FROM public.projects p
    WHERE ${visibleProject(ids, sql`p.id`)} AND (p.status='activo' OR p.id=ANY(${sql.param(referenced)}::int[])) ORDER BY p.name,p.id`
  );
  return {
    id,
    number: head.number,
    currency: head.currency,
    status: head.status,
    reviewStatus: head.reviewStatus,
    revision: head.revision,
    projects,
    lines,
    history,
    ...flags(user, head),
  };
}
export async function applyInvoiceReview(user: Actor, input: Input) {
  const { id, action, revision } = input;
  allowed(user, action === "start" ? "prepare" : "review");
  const note = input.note?.trim() ?? "";
  if (action !== "approve" && !note)
    invalid("Indique el motivo o la referencia del reporte de consumo.");
  if (action === "save" && !input.lines?.length)
    invalid("Seleccione al menos una línea para ajustar.");
  if (action !== "save" && input.lines)
    invalid("Guarde los cambios de las líneas antes de continuar.");
  const db = await database();
  return db.transaction(async tx => {
    // All financial transitions serialize on the invoice, including the first auto-enrolled service review.
    await tx.execute(
      sql`SELECT i.id ${joins} WHERE i.id=${id} AND ${scope(user)} FOR UPDATE OF i`
    );
    const head = await header(tx, user, id);
    if (!head)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "La factura no está disponible para revisar el consumo.",
      });
    if (head.revision !== revision)
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "Otro usuario modificó el reparto. Actualice la factura antes de continuar.",
      });
    const access = flags(user, head);
    if (
      !(action === "start"
        ? access.canStart
        : action === "save"
          ? access.canEdit
          : action === "approve"
            ? access.canApprove
            : access.canReopen)
    )
      invalid("El estado de la factura no permite esta operación de Costos.");
    const previous = head.snapshot?.lines ?? (await originalLines(tx, head));
    // Enrolling shared-warehouse material on a mixed invoice preserves the reviewed service split.
    const current =
      action === "start"
        ? (await originalLines(tx, head, true)).map(
            line => previous.find(p => p.lineId === line.lineId) ?? line
          )
        : previous;
    if (!current.length)
      invalid("La factura ya no contiene líneas para distribuir por proyecto.");
    const edits = new Map(input.lines?.map(l => [l.lineId, l]));
    if (
      edits.size !== (input.lines?.length ?? 0) ||
      Array.from(edits.keys()).some(k => !current.some(l => l.lineId === k))
    )
      invalid("Una línea está repetida o no pertenece a la factura.");
    const lines = current.map(line => {
      const edit = edits.get(line.lineId);
      if (!edit) return line;
      try {
        const dist = calculateConsumptionDistribution(
          line.amount,
          line.quantity,
          edit.mode,
          edit.allocations
        );
        return {
          ...line,
          mode: dist.mode,
          allocations: dist.allocations.map(a => ({
            projectId: a.projectId,
            value: a.value,
            amount: a.totalHnl,
          })),
        };
      } catch (error) {
        return invalid(
          error instanceof Error ? error.message : "Reparto no válido."
        );
      }
    });
    if (action === "save" || action === "approve") {
      const ids = Array.from(
        new Set(lines.flatMap(l => l.allocations.map(a => a.projectId)))
      );
      const valid = await rows<{ id: number }>(
        tx,
        sql`SELECT p.id FROM public.projects p WHERE p.id=ANY(${sql.param(ids)}::int[]) AND p.status='activo'
        AND ${visibleProject(getProjectScopeIds(user), sql`p.id`)} ORDER BY p.id FOR SHARE`
      );
      if (valid.length !== ids.length)
        invalid(
          "Cada destino debe ser un proyecto activo al que tenga acceso."
        );
    }
    const nextStatus = action === "approve" ? "approved" : "review";
    const nextRevision = revision + 1;
    await tx.execute(sql`INSERT INTO public."virtualCostReviews" ("invoiceId",status,revision,snapshot,"includeLocalMaterials")
      VALUES(${id},${nextStatus},${nextRevision},${JSON.stringify({ lines })}::jsonb,${action === "start" || head.includeLocal})
      ON CONFLICT ("invoiceId") DO UPDATE SET status=excluded.status,revision=excluded.revision,snapshot=excluded.snapshot,"includeLocalMaterials"=excluded."includeLocalMaterials"`);
    await tx.execute(sql`INSERT INTO public."virtualCostReviewEvents" ("invoiceId",revision,action,"actorId",note,"beforeLines","afterLines")
      VALUES(${id},${nextRevision},${action},${user.id},${note},${JSON.stringify(previous)}::jsonb,${JSON.stringify(lines)}::jsonb)`);
    return { id, revision: nextRevision, status: nextStatus };
  });
}
