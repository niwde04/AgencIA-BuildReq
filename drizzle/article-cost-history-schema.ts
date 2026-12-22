import { sql } from "drizzle-orm";
import {
  check,
  decimal,
  index,
  integer,
  pgTable,
  serial,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { sapCatalog, suppliers } from "./schema";

// One row per receipt line. Posting finalizes pending imports.
// Corrections void the row and the replacement receipt adds new rows.
export const articleCostHistory = pgTable(
  "articleCostHistory",
  {
    id: serial("id").primaryKey(),
    articleId: integer("articleId")
      .notNull()
      .references(() => sapCatalog.id, { onDelete: "cascade" }),
    itemCode: varchar("itemCode", { length: 50 }).notNull(),
    supplierId: integer("supplierId").references(() => suppliers.id, {
      onDelete: "set null",
    }),
    purchaseOrderId: integer("purchaseOrderId").notNull(),
    purchaseType: varchar("purchaseType", { length: 30 }).notNull(),
    receiptId: integer("receiptId").notNull(),
    receiptItemId: integer("receiptItemId").notNull(),
    invoiceId: integer("invoiceId"),
    projectId: integer("projectId"),
    warehouseId: integer("warehouseId"),
    quantity: decimal("quantity", { precision: 12, scale: 2 }).notNull(),
    unit: varchar("unit", { length: 50 }),
    currency: varchar("currency", { length: 3 }).notNull(),
    exchangeRate: decimal("exchangeRate", {
      precision: 18,
      scale: 8,
    }).notNull(),
    unitPriceDocument: decimal("unitPriceDocument", {
      precision: 24,
      scale: 8,
    }).notNull(),
    baseAmountHnl: decimal("baseAmountHnl", {
      precision: 24,
      scale: 4,
    }).notNull(),
    chargesAmountHnl: decimal("chargesAmountHnl", { precision: 24, scale: 4 })
      .default("0.0000")
      .notNull(),
    unitCostHnl: decimal("unitCostHnl", { precision: 24, scale: 8 }).notNull(),
    status: varchar("status", { length: 30 }).notNull(),
    source: varchar("source", { length: 30 }).default("recepcion").notNull(),
    effectiveDate: timestamp("effectiveDate").notNull(),
    confirmedAt: timestamp("confirmedAt"),
    voidedAt: timestamp("voidedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    receiptItemSourceUnique: uniqueIndex("ach_receipt_item_source_unique").on(
      table.receiptItemId,
      table.source
    ),
    articleLatestIdx: index("ach_article_latest_idx").on(
      table.articleId,
      table.effectiveDate.desc(),
      table.id.desc()
    ),
    articleSupplierIdx: index("ach_article_supplier_idx").on(
      table.articleId,
      table.supplierId,
      table.effectiveDate.desc(),
      table.id.desc()
    ),
    receiptIdx: index("ach_receipt_idx").on(table.receiptId),
    invoiceIdx: index("ach_invoice_idx").on(table.invoiceId),
    statusCheck: check(
      "ach_status_check",
      sql`${table.status} in ('provisional', 'pendiente_nacionalizar', 'definitivo', 'anulado')`
    ),
    sourceCheck: check(
      "ach_source_check",
      sql`${table.source} in ('recepcion')`
    ),
    currencyCheck: check(
      "ach_currency_check",
      sql`${table.currency} in ('HNL', 'USD')`
    ),
    quantityCheck: check("ach_quantity_check", sql`${table.quantity} > 0`),
    exchangeRateCheck: check(
      "ach_exchange_rate_check",
      sql`${table.exchangeRate} > 0`
    ),
    unitCostCheck: check("ach_unit_cost_check", sql`${table.unitCostHnl} > 0`),
  })
);

export type ArticleCostHistoryRow = typeof articleCostHistory.$inferSelect;
export type InsertArticleCostHistoryRow =
  typeof articleCostHistory.$inferInsert;
