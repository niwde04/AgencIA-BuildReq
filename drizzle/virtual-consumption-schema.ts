import { sql } from "drizzle-orm";
import {
  pgTable,
  integer,
  boolean,
  bigserial,
  text,
  jsonb,
  timestamp,
  unique,
  check,
} from "drizzle-orm/pg-core";
import { invoices, users } from "./schema";

export const virtualCostReviews = pgTable(
  "virtualCostReviews",
  {
    invoiceId: integer("invoiceId")
      .primaryKey()
      .references(() => invoices.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    revision: integer("revision").notNull(),
    snapshot: jsonb("snapshot"),
    includeLocalMaterials: boolean("includeLocalMaterials")
      .notNull()
      .default(false),
  },
  t => [
    check(
      "virtualCostReviews_status_check",
      sql`${t.status} in ('review','approved')`
    ),
    check("virtualCostReviews_revision_check", sql`${t.revision}>0`),
    check(
      "virtualCostReviews_check",
      sql`${t.status}<>'approved' OR ${t.snapshot} IS NOT NULL`
    ),
  ]
).enableRLS();
export const virtualCostReviewEvents = pgTable(
  "virtualCostReviewEvents",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    invoiceId: integer("invoiceId")
      .notNull()
      .references(() => virtualCostReviews.invoiceId, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    action: text("action").notNull(),
    actorId: integer("actorId").references(() => users.id),
    recordedAt: timestamp("recordedAt", { withTimezone: true })
      .notNull()
      .defaultNow(),
    note: text("note").notNull().default(""),
    beforeLines: jsonb("beforeLines"),
    afterLines: jsonb("afterLines"),
  },
  t => [
    unique("virtualCostReviewEvents_invoiceId_revision_key").on(
      t.invoiceId,
      t.revision
    ),
    check(
      "virtualCostReviewEvents_action_check",
      sql`${t.action} in ('start','save','approve','reopen','source_changed')`
    ),
  ]
).enableRLS();
