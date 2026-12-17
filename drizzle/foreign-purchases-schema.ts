import { sql } from "drizzle-orm";
import {
  pgTable,
  serial,
  integer,
  varchar,
  numeric,
  text,
  boolean,
  jsonb,
  date,
  timestamp,
  primaryKey,
  foreignKey,
  uniqueIndex,
  index,
  check,
  unique,
} from "drizzle-orm/pg-core";
import {
  purchaseOrders,
  purchaseOrderItems,
  projects,
  warehouses,
  users,
  receipts,
  receiptItems,
  invoiceItems,
} from "./schema";
import type { ShipmentStatus } from "../shared/foreign-purchases";

export const foreignOrderPlans = pgTable("foreignOrderPlans", {
  orderId: integer("orderId")
    .primaryKey()
    .references(() => purchaseOrders.id),
  warehouseId: integer("warehouseId").references(() => warehouses.id),
  updatedById: integer("updatedById")
    .notNull()
    .references(() => users.id),
  updatedAt: timestamp("updatedAt", { withTimezone: true })
    .notNull()
    .defaultNow(),
}).enableRLS();

export const foreignOrderAllocations = pgTable(
  "foreignOrderAllocations",
  {
    orderItemId: integer("orderItemId")
      .notNull()
      .references(() => purchaseOrderItems.id, { onDelete: "cascade" }),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id),
    value: numeric("value", { precision: 16, scale: 4 }).notNull(),
  },
  t => [
    primaryKey({
      name: "foreignOrderAllocations_pkey",
      columns: [t.orderItemId, t.projectId],
    }),
    check("foreignOrderAllocations_value_check", sql`${t.value}>0`),
  ]
).enableRLS();

export const foreignReceiptAllocations = pgTable(
  "foreignReceiptAllocations",
  {
    receiptItemId: integer("receiptItemId")
      .notNull()
      .references(() => receiptItems.id, { onDelete: "cascade" }),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id),
    quantity: numeric("quantity", { precision: 16, scale: 4 }).notNull(),
  },
  t => [
    primaryKey({
      name: "foreignReceiptAllocations_pkey",
      columns: [t.receiptItemId, t.projectId],
    }),
    check("foreignReceiptAllocations_quantity_check", sql`${t.quantity}>0`),
  ]
).enableRLS();

export const foreignTransitDocuments = pgTable(
  "foreignTransitDocuments",
  {
    orderId: integer("orderId")
      .primaryKey()
      .references(() => purchaseOrders.id),
    reference: varchar("reference", { length: 100 }).notNull(),
    documentDate: date("documentDate").notNull(),
    exchangeRate: numeric("exchangeRate", {
      precision: 18,
      scale: 8,
    }).notNull(),
    recordedById: integer("recordedById")
      .notNull()
      .references(() => users.id),
    recordedAt: timestamp("recordedAt", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  t => [
    check(
      "foreignTransitDocuments_reference_check",
      sql`btrim(${t.reference})<>''`
    ),
    check(
      "foreignTransitDocuments_exchangeRate_check",
      sql`${t.exchangeRate}>0`
    ),
  ]
).enableRLS();

export const foreignCostTags = pgTable(
  "foreignCostTags",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 100 }).notNull(),
    account: varchar("account", { length: 80 }).notNull().default(""),
    sapCode: varchar("sapCode", { length: 80 }).notNull().default(""),
    active: boolean("active").notNull().default(true),
  },
  t => [
    check("foreignCostTags_name_check", sql`btrim(${t.name})<>''`),
    uniqueIndex("foreign_tag_name_unique").on(sql`lower(btrim(${t.name}))`),
  ]
).enableRLS();

export const foreignShipments = pgTable(
  "foreignShipments",
  {
    id: serial("id").primaryKey(),
    reference: varchar("reference", { length: 120 }).notNull(),
    status: varchar("status", { length: 10 })
      .$type<ShipmentStatus>()
      .notNull()
      .default("draft"),
    rateSource: varchar("rateSource", { length: 12 }),
    revision: integer("revision").notNull().default(1),
    snapshot: jsonb("snapshot"),
    createdById: integer("createdById")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updatedAt", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  t => [
    uniqueIndex("foreign_shipment_reference_unique").on(
      sql`lower(btrim(${t.reference}))`
    ),
    check("foreignShipments_reference_check", sql`btrim(${t.reference})<>''`),
    check(
      "foreignShipments_status_check",
      sql`${t.status} IN ('draft','review','approved','posted')`
    ),
    check("foreignShipments_revision_check", sql`${t.revision}>0`),
    check(
      "foreignShipments_check",
      sql`${t.status} NOT IN ('approved','posted') OR ${t.snapshot} IS NOT NULL`
    ),
  ]
).enableRLS();

export const foreignShipmentReceipts = pgTable(
  "foreignShipmentReceipts",
  {
    shipmentId: integer("shipmentId")
      .notNull()
      .references(() => foreignShipments.id),
    receiptId: integer("receiptId")
      .notNull()
      .references(() => receipts.id),
  },
  t => [
    primaryKey({
      name: "foreignShipmentReceipts_pkey",
      columns: [t.shipmentId, t.receiptId],
    }),
    unique("foreignShipmentReceipts_receiptId_key").on(t.receiptId),
  ]
).enableRLS();

export const foreignShipmentInvoices = pgTable(
  "foreignShipmentInvoices",
  {
    shipmentId: integer("shipmentId").notNull(),
    receiptId: integer("receiptId").notNull(),
    reference: varchar("reference", { length: 100 }).notNull(),
    documentDate: date("documentDate").notNull(),
    exchangeRate: numeric("exchangeRate", {
      precision: 18,
      scale: 8,
    }).notNull(),
  },
  t => [
    primaryKey({ columns: [t.shipmentId, t.receiptId] }),
    foreignKey({
      columns: [t.shipmentId, t.receiptId],
      foreignColumns: [
        foreignShipmentReceipts.shipmentId,
        foreignShipmentReceipts.receiptId,
      ],
    }).onDelete("cascade"),
    check(
      "foreignShipmentInvoices_reference_check",
      sql`btrim(${t.reference})<>''`
    ),
    check(
      "foreignShipmentInvoices_exchangeRate_check",
      sql`${t.exchangeRate}>0`
    ),
  ]
).enableRLS();

export const foreignShipmentCharges = pgTable(
  "foreignShipmentCharges",
  {
    id: serial("id").primaryKey(),
    shipmentId: integer("shipmentId")
      .notNull()
      .references(() => foreignShipments.id),
    tagId: integer("tagId")
      .notNull()
      .references(() => foreignCostTags.id),
    document: varchar("document", { length: 120 }).notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    recoverableTax: numeric("recoverableTax", {
      precision: 14,
      scale: 2,
    }).notNull(),
    orderId: integer("orderId").references(() => purchaseOrders.id),
  },
  t => [
    uniqueIndex("foreign_charge_document_unique").on(
      t.shipmentId,
      t.tagId,
      sql`lower(btrim(${t.document}))`,
      sql`coalesce(${t.orderId},0)`
    ),
    check(
      "foreignShipmentCharges_document_check",
      sql`btrim(${t.document})<>''`
    ),
    check("foreignShipmentCharges_amount_check", sql`${t.amount}>0`),
    check(
      "foreignShipmentCharges_recoverableTax_check",
      sql`${t.recoverableTax} BETWEEN 0 AND ${t.amount}`
    ),
  ]
).enableRLS();

export const foreignConsumptionAllocations = pgTable(
  "foreignConsumptionAllocations",
  {
    shipmentId: integer("shipmentId")
      .notNull()
      .references(() => foreignShipments.id),
    receiptItemId: integer("receiptItemId")
      .notNull()
      .references(() => receiptItems.id),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id),
    mode: text("mode").$type<"quantity" | "percentage">().notNull(),
    value: numeric("value", { precision: 16, scale: 4 }).notNull(),
    sourceHash: varchar("sourceHash", { length: 64 }).notNull(),
  },
  t => [
    primaryKey({
      name: "foreignConsumptionAllocations_pkey",
      columns: [t.shipmentId, t.receiptItemId, t.projectId],
    }),
    check(
      "foreignConsumptionAllocations_mode_check",
      sql`${t.mode} IN ('quantity','percentage')`
    ),
    check(
      "foreignConsumptionAllocations_value_check",
      sql`${t.value}>0 AND (${t.mode}<>'percentage' OR ${t.value}<=100)`
    ),
    check(
      "foreignConsumptionAllocations_sourceHash_check",
      sql`${t.sourceHash} ~ '^[0-9a-f]{64}$'`
    ),
  ]
).enableRLS();

export const foreignShipmentEvents = pgTable(
  "foreignShipmentEvents",
  {
    id: serial("id").primaryKey(),
    shipmentId: integer("shipmentId")
      .notNull()
      .references(() => foreignShipments.id),
    revision: integer("revision").notNull(),
    action: text("action").notNull(),
    note: text("note").notNull().default(""),
    distributionChange: jsonb("distributionChange"),
    actorId: integer("actorId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  t => [
    check(
      "foreignShipmentEvents_distributionChange_check",
      sql`CASE WHEN ${t.action}='redistribute' THEN
        ${t.distributionChange} IS NOT NULL AND jsonb_typeof(${t.distributionChange})='array'
        AND ${t.distributionChange}<>'[]'::jsonb AND btrim(${t.note})<>''
        ELSE ${t.distributionChange} IS NULL END`
    ),
    unique("foreignShipmentEvents_shipmentId_revision_key").on(
      t.shipmentId,
      t.revision
    ),
  ]
).enableRLS();

export const foreignLandedCosts = pgTable(
  "foreignLandedCosts",
  {
    shipmentId: integer("shipmentId")
      .notNull()
      .references(() => foreignShipments.id),
    receiptItemId: integer("receiptItemId")
      .notNull()
      .references(() => receiptItems.id),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id),
    warehouseId: integer("warehouseId")
      .notNull()
      .references(() => warehouses.id),
    sapItemCode: varchar("sapItemCode", { length: 50 }).notNull(),
    quantity: numeric("quantity", { precision: 16, scale: 4 }).notNull(),
    totalHnl: numeric("totalHnl", { precision: 22, scale: 2 }).notNull(),
    unitCostHnl: numeric("unitCostHnl", { precision: 24, scale: 8 }).notNull(),
    postedAt: timestamp("postedAt", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  t => [
    primaryKey({
      name: "foreignLandedCosts_pkey",
      columns: [t.receiptItemId, t.projectId],
    }),
    index("foreign_landed_stock_idx").on(
      t.projectId,
      t.warehouseId,
      t.sapItemCode,
      t.postedAt.desc(),
      t.receiptItemId.desc()
    ),
    index("foreign_landed_shipment_idx").on(t.shipmentId),
    check("foreignLandedCosts_quantity_check", sql`${t.quantity}>0`),
    check("foreignLandedCosts_totalHnl_check", sql`${t.totalHnl}>=0`),
    check("foreignLandedCosts_unitCostHnl_check", sql`${t.unitCostHnl}>=0`),
  ]
).enableRLS();

export const foreignServiceAllocations = pgTable(
  "foreignServiceAllocations",
  {
    invoiceItemId: integer("invoiceItemId")
      .notNull()
      .references(() => invoiceItems.id, { onDelete: "cascade" }),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id),
    percentage: numeric("percentage", { precision: 7, scale: 4 }).notNull(),
    subtotal: numeric("subtotal", { precision: 18, scale: 2 }).notNull(),
  },
  t => [
    primaryKey({
      name: "foreignServiceAllocations_pkey",
      columns: [t.invoiceItemId, t.projectId],
    }),
    check(
      "foreignServiceAllocations_percentage_check",
      sql`${t.percentage}>0 AND ${t.percentage}<=100`
    ),
  ]
).enableRLS();
