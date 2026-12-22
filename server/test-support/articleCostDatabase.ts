/**
 * Disposable local PostgreSQL for the article cost tests.
 * Never points at DATABASE_URL: it requires localhost and the exact database name.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import type { Client } from "pg";
import * as baseSchema from "../../drizzle/schema";
import * as financialNotesSchema from "../../drizzle/financial-notes-schema";
import * as retentionDocumentsSchema from "../../drizzle/retention-documents-schema";
import * as costMatrixSchema from "../../drizzle/cost-matrix-schema";
import * as billing from "../../drizzle/purchase-order-billing-schema";
import * as inventory from "../../drizzle/inventory-cutoff-schema";
import * as returns from "../../drizzle/supplier-note-returns-schema";

export const ARTICLE_COSTS_TEST_DATABASE = "buildreq_article_costs_test";

export function getArticleCostsTestUrl() {
  const url = process.env.ARTICLE_COSTS_TEST_DATABASE_URL;
  if (!url) return undefined;
  const target = new URL(url);
  if (
    !["localhost", "127.0.0.1"].includes(target.hostname) ||
    target.pathname !== `/${ARTICLE_COSTS_TEST_DATABASE}`
  ) {
    throw new Error(
      `Las pruebas de costos requieren PostgreSQL local y la base ${ARTICLE_COSTS_TEST_DATABASE}`
    );
  }
  return url;
}

export function readArticleCostMigration() {
  return readFileSync(
    new URL(
      "../../drizzle/20261203000000_article_cost_history.sql",
      import.meta.url
    ),
    "utf8"
  );
}

/** Rebuilds the current schema without articleCostHistory, then applies the SQL migration twice. */
export async function rebuildArticleCostSchema(client: Client) {
  const { generateDrizzleJson, generateMigration } = createRequire(
    import.meta.url
  )("drizzle-kit/api") as typeof import("drizzle-kit/api");

  await client.query(
    `DROP SCHEMA IF EXISTS public CASCADE;
     DROP SCHEMA IF EXISTS private CASCADE;
     CREATE SCHEMA public;
     DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
     END $$;
     GRANT USAGE ON SCHEMA public TO anon, authenticated;
     ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
     ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;`
  );

  const { articleCostHistory: _history, ...core } = baseSchema;
  const statements = await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson({
      ...core,
      ...billing,
      ...inventory,
      ...returns,
      ...financialNotesSchema,
      ...retentionDocumentsSchema,
      ...costMatrixSchema,
    })
  );
  for (const statement of statements) {
    await client.query(statement);
  }

  for (const file of [
    "20261210000400_foreign_purchases.sql",
    "20261210000500_foreign_transfer_costs.sql",
    "20261210000600_foreign_return_allocations.sql",
    "20261210000700_foreign_consumption_allocations.sql",
    "20261217000100_foreign_shipment_invoices.sql",
    "20261217000300_retire_virtual_invoice_review.sql",
  ]) {
    await client.query(
      readFileSync(new URL("../../drizzle/" + file, import.meta.url), "utf8")
    );
  }
  const migration = readArticleCostMigration();
  await client.query(migration);
  await client.query(migration);
}

export async function truncateAllPublicTables(client: Client) {
  await client.query(`DO $$ DECLARE names text; BEGIN
    SELECT string_agg(format('%I', tablename), ', ') INTO names
    FROM pg_tables WHERE schemaname = 'public';
    IF names IS NOT NULL THEN
      EXECUTE 'TRUNCATE TABLE ' || names || ' RESTART IDENTITY CASCADE';
    END IF;
  END $$;`);
}

export const ARTICLE_COST_SEED_SQL = `
INSERT INTO users(id,"openId",name,email,role,"buildreqRole") VALUES
  (1,'qa-admin','QA Admin','qa-admin@example.com','admin','administracion_central'),
  (2,'qa-bodega','QA Bodega','qa-bodega@example.com','user','bodeguero_proyecto'),
  (3,'qa-jefe','QA Jefe','qa-jefe@example.com','user','jefe_bodega_central');
INSERT INTO warehouses(id,code,name,"displayName") VALUES (19,'001','LA BARCA','001 - LA BARCA');
INSERT INTO projects(id,code,name,"warehouseId") VALUES (13,'001','CENTRAL',19);
INSERT INTO "projectWarehouseAssignments"("projectId","warehouseId","isPrimary") VALUES (13,19,true);
INSERT INTO suppliers(id,"supplierCode",name) VALUES
  (501,'P-501','FERRETERIA NORTE'),
  (502,'P-502','LLANTAS DEL SUR'),
  (503,'E-503','IMPORT USA INC');
INSERT INTO "sapCatalog"(id,"itemCode",description,unit,"tipoArticulo") VALUES
  (1,'INV-001','LLANTA 11R22.5','und',1),
  (2,'SRV-001','SERVICIO DE FLETE','und',2),
  (3,'INV-002','FILTRO DE ACEITE','und',1),
  (4,'INV-003','GALON DE ACEITE','und',1),
  (5,'INV-004','ARTICULO SIN COMPRAS','und',1);
SELECT setval(pg_get_serial_sequence('"sapCatalog"','id'), 5);
INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","purchaseType",currency,"pricesIncludeTax","exchangeRate","exchangeRateDate","supplierId",status,"createdById") VALUES
  (101,'OC-001-0101',13,'local','HNL',false,NULL,NULL,501,'emitida',1),
  (102,'OC-001-0102',13,'local','USD',false,27.0405,'2026-11-20',501,'emitida',1),
  (103,'OC-001-0103',13,'extranjera','USD',false,27.0405,'2026-11-20',503,'emitida',1),
  (104,'OC-001-0104',13,'local','HNL',false,NULL,NULL,502,'emitida',1),
  (105,'OC-001-0105',13,NULL,'HNL',true,NULL,NULL,501,'emitida',1);
INSERT INTO "purchaseOrderItems"(id,"purchaseOrderId","currentSapItemCode","originalSapItemCode","itemName",quantity,"receivedQuantity",unit,"unitPrice",subtotal,"taxCode") VALUES
  (1001,101,'INV-001','INV-001','LLANTA 11R22.5',10,0,'und',2500,25000,'exe'),
  (1002,101,'SRV-001','SRV-001','SERVICIO DE FLETE',1,0,'und',1500,1500,'exe'),
  (1003,101,'INV-002','INV-002','FILTRO DE ACEITE',5,0,'und',0,0,'exe'),
  (1004,102,'INV-001','INV-001','LLANTA 11R22.5',100,0,'und',100,10000,'exe'),
  (1005,103,'INV-001','INV-001','LLANTA 11R22.5',100,0,'und',100,10000,'exe'),
  (1006,104,'INV-001','INV-001','LLANTA 11R22.5',10,0,'und',2550,25500,'exe'),
  (1007,105,'INV-003','INV-003','GALON DE ACEITE',4,0,'und',115,400,'isv15');
`;

export type ArticleCostTestLine = {
  sourceItemId: number;
  code: string;
  name: string;
  quantity: string;
  unitPrice: string;
  subtotal: string;
  taxAmount?: string;
  total?: string;
  taxCode?: string;
  taxBreakdown?: unknown[];
  inventory?: boolean;
};

export const ISV15_BREAKDOWN = [
  {
    taxCode: "isv15",
    label: "ISV 15%",
    shortLabel: "15%",
    taxType: "base",
    fiscalCategory: "gravado",
    ratePercent: 15,
    rate: 0.15,
    baseAmount: 400,
    amount: 60,
    displayOrder: 1,
  },
];

/** Registers a purchase-order receipt through the real db.registerReceipt. */
export function receivePurchaseOrder(
  db: typeof import("../db"),
  order: {
    id: number;
    currency: "HNL" | "USD";
    exchangeRate?: string;
    pricesIncludeTax?: boolean;
  },
  lines: ArticleCostTestLine[],
  receiptDate: string
) {
  const date = new Date(receiptDate);
  return db.registerReceipt(
    {
      sourceType: "purchase_order",
      sourceId: order.id,
      projectId: 13,
      currency: order.currency,
      exchangeRate: order.exchangeRate ?? null,
      exchangeRateDate: order.exchangeRate ? new Date("2026-11-20") : null,
      pricesIncludeTax: order.pricesIncludeTax ?? false,
      receivedById: 1,
      isFiscalDocument: false,
      postingDate: date,
      receiptDate: date,
    } as any,
    lines.map(line => ({
      sourceItemId: line.sourceItemId,
      sapItemCode: line.code,
      itemName: line.name,
      quantityExpected: line.quantity,
      quantityReceived: line.quantity,
      unit: "und",
      unitPrice: line.unitPrice,
      subtotal: line.subtotal,
      taxAmount: line.taxAmount ?? "0.0000",
      total: line.total ?? line.subtotal,
      taxCode: line.taxCode ?? "exe",
      taxBreakdown: (line.taxBreakdown ?? []) as any,
      additionalTaxCodes: [],
      warehouseId: line.inventory === false ? undefined : 19,
      storageLocation: null,
    })) as any
  );
}
