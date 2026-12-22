import { and, asc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { articleCostHistory } from "../drizzle/article-cost-history-schema";
import { receipts, sapCatalog } from "../drizzle/schema";
import {
  calculateArticleCostVariationPercent,
  getInitialArticleCostStatus,
  isArticleCostEligibleStatus,
  type ArticleCostStatus,
} from "@shared/article-costs";
import { isPurchaseOrderNonInventoryLine } from "@shared/receipt-inventory";

/** The Drizzle database or an open transaction. */
export type ArticleCostExecutor = Pick<
  NodePgDatabase<any>,
  "execute" | "select" | "insert" | "update" | "transaction"
>;

export type ArticleLatestCost = {
  historyId: number;
  articleId: number;
  itemCode: string;
  unitCostHnl: string;
  unitPriceDocument: string;
  currency: "HNL" | "USD";
  exchangeRate: string;
  quantity: string;
  unit: string | null;
  supplierId: number | null;
  supplierCode: string | null;
  supplierName: string | null;
  purchaseOrderId: number;
  orderNumber: string | null;
  purchaseType: string;
  receiptId: number;
  receiptNumber: string | null;
  invoiceId: number | null;
  invoiceDocumentNumber: string | null;
  status: ArticleCostStatus;
  effectiveDate: Date;
};

export type ArticleCostHistoryItem = ArticleLatestCost & {
  baseAmountHnl: string;
  chargesAmountHnl: string;
  projectId: number | null;
  warehouseId: number | null;
  confirmedAt: Date | null;
  voidedAt: Date | null;
  previousUnitCostHnl: string | null;
  variationPercent: string | null;
};

export type ArticleCostHistoryPage = {
  items: ArticleCostHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

export type ArticleCostBackfillResult = {
  apply: boolean;
  receipts: number;
  inserted: number;
  confirmed: number;
};

const COST_RECORDING_RECEIPT_STATUSES = [
  "parcial",
  "completa",
  "cierre_incompleto",
] as const;

const ELIGIBLE_STATUS_SQL = sql`('provisional', 'definitivo')`;

// Timestamps are stored as UTC wall time (Drizzle convention); read them as ISO UTC text.
const utcText = (column: SQL) =>
  sql`to_char(${column}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

function rowsOf<T>(result: unknown): T[] {
  return ((result as { rows?: T[] })?.rows ?? []) as T[];
}

function toDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  return new Date(String(value));
}

function trimCode(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function idList(ids: number[]) {
  return sql.join(
    ids.map(id => sql`${id}`),
    sql`, `
  );
}

type ReceiptCostCandidate = {
  receiptItemId: number;
  sourceItemId: number | null;
  receiptSapItemCode: string | null;
  receivedArticleId: number | null;
  receiptIsFixedAsset: boolean;
  warehouseId: number | null;
  receiptUnit: string | null;
  quantity: string;
  invoiceUnit: string | null;
  subtotal: string;
  currentSapItemCode: string | null;
  originalSapItemCode: string | null;
  invoiceIsFixedAsset: boolean;
  receiptId: number;
  projectId: number | null;
  invoiceId: number;
  accounted: boolean;
  currency: "HNL" | "USD";
  exchangeRate: string | null;
  purchaseOrderId: number;
  supplierId: number | null;
  purchaseType: string | null;
  poItemId: number | null;
  poCurrentSapItemCode: string | null;
  poOriginalSapItemCode: string | null;
  poIsFixedAsset: boolean | null;
  poFixedAssetArticleId: number | null;
};

type CatalogRow = { id: number; itemCode: string; tipoArticulo: number };

/**
 * Adds one cost row per inventory line of a purchase-order receipt that has an
 * invoice line with quantity and subtotal above zero. Idempotent per line.
 */
export async function recordReceiptArticleCosts(
  executor: ArticleCostExecutor,
  receiptId: number
): Promise<{ inserted: number }> {
  const { inserted } = await recordReceiptBatch(executor, [receiptId], true);
  return { inserted };
}

async function recordReceiptBatch(
  executor: ArticleCostExecutor,
  receiptIds: number[],
  apply: boolean
) {
  const candidates = rowsOf<ReceiptCostCandidate>(
    await executor.execute(sql`
      select ri.id as "receiptItemId",
             ri."sourceItemId",
             ri."sapItemCode" as "receiptSapItemCode",
             ri."receivedArticleId",
             ri."isFixedAsset" as "receiptIsFixedAsset",
             ri."warehouseId",
             ri.unit as "receiptUnit",
             ii.quantity,
             ii.unit as "invoiceUnit",
             ii.subtotal,
             ii."currentSapItemCode",
             ii."originalSapItemCode",
             ii."isFixedAsset" as "invoiceIsFixedAsset",
             r.id as "receiptId",
             r."projectId",
             inv.id as "invoiceId",
             inv.status = 'registrada' as accounted,
             inv.currency,
             inv."exchangeRate",
             po.id as "purchaseOrderId",
             po."supplierId",
             po."purchaseType",
             poi.id as "poItemId",
             poi."currentSapItemCode" as "poCurrentSapItemCode",
             poi."originalSapItemCode" as "poOriginalSapItemCode",
             poi."isFixedAsset" as "poIsFixedAsset",
             poi."fixedAssetArticleId" as "poFixedAssetArticleId"
      from receipts r
      join "receiptItems" ri on ri."receiptId" = r.id
      join invoices inv on inv."receiptId" = r.id
      join "invoiceItems" ii on ii."invoiceId" = inv.id and ii."receiptItemId" = ri.id
      join "purchaseOrders" po on po.id = r."sourceId"
      left join "purchaseOrderItems" poi on poi.id = ri."sourceItemId"
      where r.id = any(${sql.param(receiptIds)}::int[])
        and not exists (select 1 from "articleCostHistory" h where h."receiptItemId" = ri.id and h.source = 'recepcion')
        and inv.status <> 'anulada'
        and (inv.currency <> 'USD' or inv."exchangeRate" > 0)
        and r."sourceType" = 'purchase_order'
        and r.status in ('parcial', 'completa', 'cierre_incompleto')
        and ii.quantity > 0
        and ii.subtotal > 0
      order by ri.id
    `)
  );
  if (candidates.length === 0) return { inserted: 0, pendingConfirmations: 0 };

  const articleIds = Array.from(
    new Set(
      candidates
        .map(candidate => candidate.receivedArticleId)
        .filter((id): id is number => typeof id === "number")
    )
  );
  const codes = Array.from(
    new Set(
      candidates
        .flatMap(candidate => [
          candidate.receiptSapItemCode,
          candidate.currentSapItemCode,
          candidate.originalSapItemCode,
          candidate.poCurrentSapItemCode,
          candidate.poOriginalSapItemCode,
        ])
        .map(trimCode)
        .filter((code): code is string => Boolean(code))
    )
  );
  const catalogConditions: SQL[] = [];
  if (articleIds.length > 0) {
    catalogConditions.push(sql`id in (${idList(articleIds)})`);
  }
  if (codes.length > 0) {
    catalogConditions.push(
      sql`"itemCode" in (${sql.join(
        codes.map(code => sql`${code}`),
        sql`, `
      )})`
    );
  }
  const catalogRows =
    catalogConditions.length > 0
      ? rowsOf<CatalogRow>(
          await executor.execute(sql`
            select id, "itemCode", "tipoArticulo"
            from "sapCatalog"
            where ${sql.join(catalogConditions, sql` or `)}
          `)
        )
      : [];
  const catalogById = new Map(catalogRows.map(row => [row.id, row]));
  const catalogByCode = new Map(catalogRows.map(row => [row.itemCode, row]));
  const findByCode = (...values: Array<string | null | undefined>) => {
    for (const value of values) {
      const code = trimCode(value);
      if (code && catalogByCode.has(code)) return catalogByCode.get(code)!;
    }
    return null;
  };

  const values = [];
  let pendingConfirmations = 0;
  for (const candidate of candidates) {
    const article =
      (candidate.receivedArticleId
        ? catalogById.get(candidate.receivedArticleId)
        : null) ??
      findByCode(
        candidate.receiptSapItemCode,
        candidate.currentSapItemCode,
        candidate.originalSapItemCode
      );
    if (!article || article.tipoArticulo !== 1) continue;

    const sourceCatalog = findByCode(
      candidate.poCurrentSapItemCode,
      candidate.poOriginalSapItemCode
    );
    const isNonInventory =
      candidate.invoiceIsFixedAsset === true ||
      isPurchaseOrderNonInventoryLine({
        item: { isFixedAsset: candidate.receiptIsFixedAsset },
        sourceItem: candidate.poItemId
          ? {
              currentSapItemCode: candidate.poCurrentSapItemCode,
              originalSapItemCode: candidate.poOriginalSapItemCode,
              isFixedAsset: candidate.poIsFixedAsset,
              fixedAssetArticleId: candidate.poFixedAssetArticleId,
              catalogItem: sourceCatalog ?? article,
            }
          : { sapItemCode: article.itemCode, catalogItem: article },
        catalogItem: article,
      });
    if (isNonInventory) continue;

    const purchaseType = candidate.purchaseType ?? "local";
    const rate =
      candidate.currency === "USD" ? (candidate.exchangeRate ?? "0") : "1";
    const status = getInitialArticleCostStatus(purchaseType);
    if (candidate.accounted && status === "provisional") pendingConfirmations++;
    values.push({
      articleId: article.id,
      itemCode: article.itemCode,
      supplierId: candidate.supplierId,
      purchaseOrderId: candidate.purchaseOrderId,
      purchaseType,
      receiptId: candidate.receiptId,
      receiptItemId: candidate.receiptItemId,
      invoiceId: candidate.invoiceId,
      projectId: candidate.projectId,
      warehouseId: candidate.warehouseId,
      quantity: candidate.quantity,
      unit: candidate.invoiceUnit ?? candidate.receiptUnit,
      currency: candidate.currency,
      exchangeRate: sql`round(${rate}::numeric, 8)`,
      unitPriceDocument: sql`round(${candidate.subtotal}::numeric / ${candidate.quantity}::numeric, 8)`,
      baseAmountHnl: sql`round(${candidate.subtotal}::numeric * ${rate}::numeric, 4)`,
      chargesAmountHnl: "0.0000",
      unitCostHnl: sql`round(${candidate.subtotal}::numeric * ${rate}::numeric / ${candidate.quantity}::numeric, 8)`,
      status,
      source: "recepcion",
      effectiveDate: sql`(select "receiptDate" from receipts where id = ${candidate.receiptId})`,
    });
  }
  if (!apply) return { inserted: values.length, pendingConfirmations };
  let inserted = 0;
  for (let start = 0; start < values.length; start += 250) {
    const created = await executor
      .insert(articleCostHistory)
      .values(values.slice(start, start + 250))
      .onConflictDoNothing({
        target: [articleCostHistory.receiptItemId, articleCostHistory.source],
      })
      .returning({ id: articleCostHistory.id });
    inserted += created.length;
  }
  return { inserted, pendingConfirmations: 0 };
}

/** Los importes se fijan al contabilizar el embarque. Usar su línea original
 * evita multiplicar costos al repartir la recepción entre varios proyectos. */
export async function recordLandedArticleCosts(
  executor: Pick<ArticleCostExecutor, "execute">,
  shipmentId?: number,
  apply = true
) {
  const source = sql`
    with landed as (
      select c."shipmentId", c."receiptItemId",
             max(c."unitCostHnl") as "unitCostHnl",
             min(c."postedAt") at time zone 'UTC' as "confirmedAt"
      from "foreignLandedCosts" c
      ${shipmentId == null ? sql`` : sql`where c."shipmentId" = ${shipmentId}`}
      group by c."shipmentId", c."receiptItemId"
    )
    select a.id, a."itemCode", po."supplierId", po.id, po."purchaseType",
           r.id, ri.id, inv.id, r."projectId", ri."warehouseId",
           ri."quantityReceived", ri.unit, r.currency, rate."exchangeRate",
           case when r."pricesIncludeTax" then ri.subtotal / ri."quantityReceived"
                else ri."unitPrice" end,
           line."baseHnl", line."chargesHnl", c."unitCostHnl", 'definitivo',
           r."receiptDate", c."confirmedAt"
    from "foreignShipments" s
    cross join lateral jsonb_to_recordset(s.snapshot->'lines')
      as line("lineId" integer, "baseHnl" numeric, "chargesHnl" numeric)
    join landed c on c."shipmentId" = s.id and c."receiptItemId" = line."lineId"
    join "receiptItems" ri on ri.id = c."receiptItemId"
    join receipts r on r.id = ri."receiptId"
    join lateral jsonb_to_recordset(s.snapshot->'rates')
      as rate("receiptId" integer, "exchangeRate" numeric) on rate."receiptId" = r.id
    join "purchaseOrders" po on po.id = r."sourceId"
    join "sapCatalog" a on a."itemCode" = ri."sapItemCode"
    left join invoices inv on inv."receiptId" = r.id
    where s.status = 'posted' and r."sourceType" = 'purchase_order'
      ${shipmentId == null ? sql`` : sql`and s.id = ${shipmentId}`}
      and r.status in ('parcial', 'completa', 'cierre_incompleto')
      and po."purchaseType" = 'extranjera' and a."tipoArticulo" = 1
      and ri."quantityReceived" > 0 and c."unitCostHnl" > 0
      and not exists (select 1 from "articleCostHistory" h
                      where h."receiptItemId" = ri.id and h.status <> 'pendiente_nacionalizar')
    order by ri.id
  `;
  if (!apply) {
    const [row] = rowsOf<{ count: number }>(
      await executor.execute(
        sql`select count(*)::int as count from (${source}) eligible`
      )
    );
    return row.count;
  }
  const result = await executor.execute(sql`
    insert into "articleCostHistory" as h (
      "articleId", "itemCode", "supplierId", "purchaseOrderId", "purchaseType",
      "receiptId", "receiptItemId", "invoiceId", "projectId", "warehouseId",
      quantity, unit, currency, "exchangeRate", "unitPriceDocument",
      "baseAmountHnl", "chargesAmountHnl", "unitCostHnl", status,
      "effectiveDate", "confirmedAt"
    )
    ${source}
    on conflict ("receiptItemId", source) do update set
      "exchangeRate" = excluded."exchangeRate",
      "baseAmountHnl" = excluded."baseAmountHnl",
      "chargesAmountHnl" = excluded."chargesAmountHnl",
      "unitCostHnl" = excluded."unitCostHnl",
      status = excluded.status, "confirmedAt" = excluded."confirmedAt",
      "updatedAt" = now()
    where h.status = 'pendiente_nacionalizar'
    returning id
  `);
  return result.rows.length;
}

const receiptDateOf = (receiptId: number) =>
  sql`(select "receiptDate" from receipts where id = ${receiptId})`;

/** Accounting the invoice turns provisional costs into definitive ones. */
export async function confirmInvoiceArticleCosts(
  executor: ArticleCostExecutor,
  invoiceId: number,
  confirmedAt: Date
): Promise<{ confirmed: number }> {
  const confirmed = await executor
    .update(articleCostHistory)
    .set({ status: "definitivo", confirmedAt, updatedAt: new Date() })
    .where(
      and(
        eq(articleCostHistory.invoiceId, invoiceId),
        eq(articleCostHistory.status, "provisional")
      )
    )
    .returning({ id: articleCostHistory.id });

  return { confirmed: confirmed.length };
}

/** Only the shipment can finalize import costs, independently of invoice status. */
export async function reopenInvoiceArticleCosts(
  executor: ArticleCostExecutor,
  invoiceId: number
) {
  await executor
    .update(articleCostHistory)
    .set({ status: "provisional", confirmedAt: null, updatedAt: new Date() })
    .where(
      and(
        eq(articleCostHistory.invoiceId, invoiceId),
        ne(articleCostHistory.purchaseType, "extranjera"),
        eq(articleCostHistory.status, "definitivo")
      )
    );
}

/** A voided receipt voids its costs; the previous cost becomes the last one again. */
export async function voidReceiptArticleCosts(
  executor: ArticleCostExecutor,
  receiptId: number,
  voidedAt: Date
): Promise<{ voided: number }> {
  const voided = await executor
    .update(articleCostHistory)
    .set({ status: "anulado", voidedAt, updatedAt: new Date() })
    .where(
      and(
        eq(articleCostHistory.receiptId, receiptId),
        ne(articleCostHistory.status, "anulado")
      )
    )
    .returning({ id: articleCostHistory.id });
  return { voided: voided.length };
}

/** Keeps the entry date in step when the invoice edits the receipt date. */
export async function refreshReceiptArticleCostDates(
  executor: ArticleCostExecutor,
  receiptId: number
): Promise<{ updated: number }> {
  const updated = await executor
    .update(articleCostHistory)
    .set({
      effectiveDate: receiptDateOf(receiptId),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(articleCostHistory.receiptId, receiptId),
        ne(articleCostHistory.status, "anulado")
      )
    )
    .returning({ id: articleCostHistory.id });
  return { updated: updated.length };
}

const COST_COLUMNS = sql`
  h.id as "historyId",
  h."articleId",
  h."itemCode",
  h."unitCostHnl",
  h."unitPriceDocument",
  h.currency,
  h."exchangeRate",
  h.quantity,
  h.unit,
  h."supplierId",
  s."supplierCode",
  s.name as "supplierName",
  h."purchaseOrderId",
  po."orderNumber",
  h."purchaseType",
  h."receiptId",
  r."receiptNumber",
  h."invoiceId",
  i."invoiceDocumentNumber",
  h.status,
  ${utcText(sql`h."effectiveDate"`)} as "effectiveDate"
`;

const COST_JOINS = sql`
  left join suppliers s on s.id = h."supplierId"
  left join "purchaseOrders" po on po.id = h."purchaseOrderId"
  left join receipts r on r.id = h."receiptId"
  left join invoices i on i.id = h."invoiceId"
`;

type RawLatestCost = Omit<ArticleLatestCost, "effectiveDate"> & {
  effectiveDate: string;
};

function toLatestCost(row: RawLatestCost): ArticleLatestCost {
  return {
    ...row,
    effectiveDate: toDate(row.effectiveDate) as Date,
  };
}

/** Last eligible cost per article (provisional or definitive), by entry date. */
export async function getLatestArticleCosts(
  executor: ArticleCostExecutor,
  articleIds: number[]
): Promise<Map<number, ArticleLatestCost>> {
  const ids = Array.from(new Set(articleIds));
  if (ids.length === 0) return new Map();
  const rows = rowsOf<RawLatestCost>(
    await executor.execute(sql`
      select distinct on (h."articleId") ${COST_COLUMNS}
      from "articleCostHistory" h
      ${COST_JOINS}
      where h."articleId" in (${idList(ids)})
        and h.status in ${ELIGIBLE_STATUS_SQL}
      order by h."articleId", h."effectiveDate" desc, h.id desc
    `)
  );
  return new Map(rows.map(row => [row.articleId, toLatestCost(row)]));
}

/** The article header shown above its cost history. */
export async function getArticleCostSubject(
  executor: ArticleCostExecutor,
  articleId: number
): Promise<{
  id: number;
  itemCode: string;
  description: string;
  unit: string | null;
} | null> {
  const [article] = await executor
    .select({
      id: sapCatalog.id,
      itemCode: sapCatalog.itemCode,
      description: sapCatalog.description,
      unit: sapCatalog.unit,
    })
    .from(sapCatalog)
    .where(eq(sapCatalog.id, articleId))
    .limit(1);
  return article ?? null;
}

/** Last eligible cost of an article for each supplier, newest first. */
export async function listLatestArticleCostsBySupplier(
  executor: ArticleCostExecutor,
  articleId: number
): Promise<ArticleLatestCost[]> {
  const rows = rowsOf<RawLatestCost>(
    await executor.execute(sql`
      select * from (
        select distinct on (h."supplierId") ${COST_COLUMNS},
               h."effectiveDate" as "sortDate"
        from "articleCostHistory" h
        ${COST_JOINS}
        where h."articleId" = ${articleId}
          and h.status in ${ELIGIBLE_STATUS_SQL}
        order by h."supplierId", h."effectiveDate" desc, h.id desc
      ) latest
      order by latest."sortDate" desc, latest."historyId" desc
    `)
  );
  return rows.map(({ sortDate: _sortDate, ...row }: any) => toLatestCost(row));
}

type RawHistoryRow = RawLatestCost & {
  baseAmountHnl: string;
  chargesAmountHnl: string;
  projectId: number | null;
  warehouseId: number | null;
  confirmedAt: string | null;
  voidedAt: string | null;
  previousUnitCostHnl: string | null;
};

/** Full history of an article, newest first, with the variation against the previous eligible cost. */
export async function listArticleCostHistory(
  executor: ArticleCostExecutor,
  params: {
    articleId: number;
    supplierId?: number | null;
    page?: number;
    pageSize?: number;
  }
): Promise<ArticleCostHistoryPage> {
  const pageSize = Math.min(
    Math.max(Math.trunc(params.pageSize ?? 20), 1),
    100
  );
  const supplierFilter =
    params.supplierId !== null && params.supplierId !== undefined
      ? sql`and h."supplierId" = ${params.supplierId}`
      : sql``;

  const [countRow] = rowsOf<{ total: string | number }>(
    await executor.execute(sql`
      select count(*) as total
      from "articleCostHistory" h
      where h."articleId" = ${params.articleId} ${supplierFilter}
    `)
  );
  const total = Number(countRow?.total ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(Math.trunc(params.page ?? 1), 1), totalPages);
  const offset = (page - 1) * pageSize;

  const rows = rowsOf<RawHistoryRow>(
    await executor.execute(sql`
      with eligible as (
        select h.id,
               lag(h."unitCostHnl") over (order by h."effectiveDate", h.id) as "previousUnitCostHnl"
        from "articleCostHistory" h
        where h."articleId" = ${params.articleId}
          and h.status in ${ELIGIBLE_STATUS_SQL}
          ${supplierFilter}
      )
      select ${COST_COLUMNS},
             h."baseAmountHnl",
             h."chargesAmountHnl",
             h."projectId",
             h."warehouseId",
             ${utcText(sql`h."confirmedAt"`)} as "confirmedAt",
             ${utcText(sql`h."voidedAt"`)} as "voidedAt",
             e."previousUnitCostHnl"
      from "articleCostHistory" h
      ${COST_JOINS}
      left join eligible e on e.id = h.id
      where h."articleId" = ${params.articleId} ${supplierFilter}
      order by h."effectiveDate" desc, h.id desc
      limit ${pageSize} offset ${offset}
    `)
  );

  return {
    items: rows.map(row => {
      const eligible = isArticleCostEligibleStatus(row.status);
      const previousUnitCostHnl = eligible
        ? (row.previousUnitCostHnl ?? null)
        : null;
      return {
        ...toLatestCost(row),
        baseAmountHnl: row.baseAmountHnl,
        chargesAmountHnl: row.chargesAmountHnl,
        projectId: row.projectId,
        warehouseId: row.warehouseId,
        confirmedAt: toDate(row.confirmedAt),
        voidedAt: toDate(row.voidedAt),
        previousUnitCostHnl,
        variationPercent: calculateArticleCostVariationPercent(
          previousUnitCostHnl,
          row.unitCostHnl
        ),
      };
    }),
    total,
    page,
    pageSize,
    totalPages,
  };
}

/** Simulate with SELECTs only. Applying the load does not duplicate costs. */
export async function backfillArticleCostHistory(
  executor: ArticleCostExecutor,
  { apply }: { apply: boolean }
): Promise<ArticleCostBackfillResult> {
  return executor.transaction(async tx => {
    if (!apply) await tx.execute(sql`set transaction read only`);
    const receiptRows = await tx
      .select({ id: receipts.id })
      .from(receipts)
      .where(
        and(
          eq(receipts.sourceType, "purchase_order"),
          inArray(receipts.status, [...COST_RECORDING_RECEIPT_STATUSES])
        )
      )
      .orderBy(asc(receipts.id));

    let inserted = 0;
    let confirmed = 0;
    for (let start = 0; start < receiptRows.length; start += 200) {
      const ids = receiptRows.slice(start, start + 200).map(r => r.id);
      const batch = await recordReceiptBatch(tx, ids, apply);
      inserted += batch.inserted;
      confirmed += batch.pendingConfirmations;
    }

    const provisional = sql`h."invoiceId" = i.id and h.status = 'provisional'
                            and i.status = 'registrada'`;
    if (apply) {
      const result = await tx.execute(sql`
        update "articleCostHistory" h set status = 'definitivo',
          "confirmedAt" = coalesce(i."accountedAt", i."updatedAt"), "updatedAt" = now()
        from invoices i where ${provisional}
      `);
      confirmed += result.rowCount ?? 0;
    } else {
      const [row] = rowsOf<{ count: number }>(
        await tx.execute(sql`
          select count(*)::int as count from "articleCostHistory" h
          join invoices i on ${provisional}
        `)
      );
      confirmed += row.count;
    }
    confirmed += await recordLandedArticleCosts(tx, undefined, apply);
    return { apply, receipts: receiptRows.length, inserted, confirmed };
  });
}
