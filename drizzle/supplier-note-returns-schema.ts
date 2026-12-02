import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  decimal,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { attachments, invoices, reverseLogistics, users } from "./schema";
import { financialNotes } from "./financial-notes-schema";

export const supplierNoteReturnLinks = pgTable(
  "supplierNoteReturnLinks",
  {
    noteId: integer("noteId")
      .primaryKey()
      .references(() => financialNotes.id, { onDelete: "restrict" }),
    returnId: integer("returnId")
      .notNull()
      .unique()
      .references(() => reverseLogistics.id, { onDelete: "restrict" }),
    invoiceId: integer("invoiceId")
      .notNull()
      .references(() => invoices.id, { onDelete: "restrict" }),
    items: jsonb("items")
      .$type<Array<{ receiptItemId: number; quantity: string }>>()
      .notNull(),
    createdForNote: boolean("createdForNote").notNull(),
    estimatedBase: decimal("estimatedBase", {
      precision: 14,
      scale: 4,
    }).notNull(),
    estimatedTax: decimal("estimatedTax", {
      precision: 14,
      scale: 4,
    }).notNull(),
    fiscalBase: decimal("fiscalBase", { precision: 14, scale: 4 }).notNull(),
    fiscalTax: decimal("fiscalTax", { precision: 14, scale: 4 }).notNull(),
    reason: text("reason"),
    supportAttachmentId: integer("supportAttachmentId").references(
      () => attachments.id,
      { onDelete: "restrict" }
    ),
    requestedById: integer("requestedById")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    requestedAt: timestamp("requestedAt", { withTimezone: true })
      .notNull()
      .defaultNow(),
    approvedById: integer("approvedById").references(() => users.id, {
      onDelete: "restrict",
    }),
    approvedAt: timestamp("approvedAt", { withTimezone: true }),
  },
  table => ({
    difference: check(
      "supplier_note_return_difference",
      sql`(${table.estimatedBase} = ${table.fiscalBase} AND ${table.estimatedTax} = ${table.fiscalTax}) OR (length(trim(coalesce(${table.reason},''))) >= 10 AND ${table.supportAttachmentId} IS NOT NULL)`
    ),
    approval: check(
      "supplier_note_return_approval",
      sql`(${table.approvedById} IS NULL) = (${table.approvedAt} IS NULL)`
    ),
  })
);
