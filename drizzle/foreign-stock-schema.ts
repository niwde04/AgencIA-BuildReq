import { sql } from "drizzle-orm";
import {
  check,
  decimal,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  varchar,
} from "drizzle-orm/pg-core";
import {
  reverseLogisticsItems,
  transferRequestItems,
  transfers,
} from "./schema";
import {
  foreignShipments,
  foreignReceiptAllocations,
} from "./foreign-purchases-schema";

export const foreignTransferCosts = pgTable(
  "foreignTransferCosts",
  {
    transferId: integer("transferId")
      .notNull()
      .references(() => transfers.id),
    requestItemId: integer("requestItemId")
      .notNull()
      .references(() => transferRequestItems.id),
    shipmentId: integer("shipmentId")
      .notNull()
      .references(() => foreignShipments.id),
    sapItemCode: varchar("sapItemCode", { length: 50 }).notNull(),
    unitCostHnl: decimal("unitCostHnl", { precision: 24, scale: 8 }).notNull(),
    totalHnl: decimal("totalHnl", { precision: 24, scale: 2 }).notNull(),
  },
  table => [
    primaryKey({ columns: [table.transferId, table.requestItemId] }),
    index("foreign_transfer_cost_code_idx").on(
      table.sapItemCode,
      table.requestItemId
    ),
    check(
      "foreignTransferCosts_unitCostHnl_check",
      sql`${table.unitCostHnl} >= 0`
    ),
    check("foreignTransferCosts_totalHnl_check", sql`${table.totalHnl} >= 0`),
  ]
).enableRLS();

export const foreignReturnAllocations = pgTable(
  "foreignReturnAllocations",
  {
    returnItemId: integer("returnItemId")
      .notNull()
      .references(() => reverseLogisticsItems.id, { onDelete: "restrict" }),
    receiptItemId: integer("receiptItemId").notNull(),
    projectId: integer("projectId").notNull(),
    quantity: decimal("quantity", { precision: 12, scale: 2 }).notNull(),
  },
  table => [
    primaryKey({ columns: [table.returnItemId, table.projectId] }),
    foreignKey({
      columns: [table.receiptItemId, table.projectId],
      foreignColumns: [
        foreignReceiptAllocations.receiptItemId,
        foreignReceiptAllocations.projectId,
      ],
    }).onDelete("restrict"),
    index("foreign_return_source_project_idx").on(
      table.receiptItemId,
      table.projectId
    ),
    check(
      "foreignReturnAllocations_quantity_check",
      sql`${table.quantity} > 0`
    ),
  ]
).enableRLS();
