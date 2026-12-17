import { sql } from "drizzle-orm";
import {
  pgTable,
  serial,
  integer,
  char,
  text,
  jsonb,
  timestamp,
  check,
  uniqueIndex,
  primaryKey,
  unique,
} from "drizzle-orm/pg-core";
import { users, warehouses } from "./schema";

export const virtualWarehouseCloses = pgTable(
  "virtualWarehouseCloses",
  {
    id: serial("id").primaryKey(),
    period: char("period", { length: 7 }).notNull(),
    warehouseId: integer("warehouseId").references(() => warehouses.id),
    status: text("status").notNull(),
    revision: integer("revision").notNull(),
    approvedSnapshot: jsonb("approvedSnapshot"),
    createdById: integer("createdById")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updatedAt", { withTimezone: true })
      .notNull()
      .defaultNow(),
    approvedById: integer("approvedById").references(() => users.id),
    approvedAt: timestamp("approvedAt", { withTimezone: true }),
  },
  t => [
    uniqueIndex("virtual_warehouse_close_unique").on(
      t.period,
      sql`coalesce(${t.warehouseId},0)`
    ),
    check(
      "virtualWarehouseCloses_period_check",
      sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`
    ),
    check(
      "virtualWarehouseCloses_status_check",
      sql`${t.status} IN ('draft','approved')`
    ),
    check("virtualWarehouseCloses_revision_check", sql`${t.revision}>0`),
    check(
      "virtualWarehouseCloses_check",
      sql`${t.status}<>'approved' OR (${t.approvedSnapshot} IS NOT NULL AND ${t.approvedById} IS NOT NULL AND ${t.approvedAt} IS NOT NULL)`
    ),
  ]
).enableRLS();
export const virtualWarehouseCloseLines = pgTable(
  "virtualWarehouseCloseLines",
  {
    closeId: integer("closeId")
      .notNull()
      .references(() => virtualWarehouseCloses.id, { onDelete: "cascade" }),
    sourceType: text("sourceType").notNull(),
    sourceId: integer("sourceId").notNull(),
    mode: text("mode").notNull(),
    allocations: jsonb("allocations").notNull(),
  },
  t => [
    primaryKey({ columns: [t.closeId, t.sourceType, t.sourceId] }),
    check(
      "virtualWarehouseCloseLines_sourceType_check",
      sql`${t.sourceType} IN ('shipment_line','local_receipt_line','service_invoice_line')`
    ),
    check(
      "virtualWarehouseCloseLines_mode_check",
      sql`${t.mode} IN ('quantity','percentage')`
    ),
  ]
).enableRLS();
export const virtualWarehouseCloseEvents = pgTable(
  "virtualWarehouseCloseEvents",
  {
    id: serial("id").primaryKey(),
    closeId: integer("closeId")
      .notNull()
      .references(() => virtualWarehouseCloses.id),
    revision: integer("revision").notNull(),
    action: text("action").notNull(),
    note: text("note").notNull().default(""),
    changes: jsonb("changes"),
    actorId: integer("actorId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  t => [
    unique("virtualWarehouseCloseEvents_closeId_revision_key").on(
      t.closeId,
      t.revision
    ),
    check(
      "virtualWarehouseCloseEvents_action_check",
      sql`${t.action} IN ('redistribute','approve','reopen')`
    ),
  ]
).enableRLS();
