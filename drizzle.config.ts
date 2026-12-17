import { defineConfig } from "drizzle-kit";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required to run drizzle commands");
}

export default defineConfig({
  schema: [
    "./drizzle/schema.ts",
    "./drizzle/financial-notes-schema.ts",
    "./drizzle/supplier-note-returns-schema.ts",
    "./drizzle/retention-documents-schema.ts",
    "./drizzle/cost-matrix-schema.ts",
    "./drizzle/purchase-order-billing-schema.ts",
    "./drizzle/inventory-cutoff-schema.ts",
    "./drizzle/foreign-purchases-schema.ts",
    "./drizzle/foreign-stock-schema.ts",
    "./drizzle/virtual-consumption-schema.ts",
    "./drizzle/virtual-warehouse-close-schema.ts",
  ],
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: connectionString,
  },
});
