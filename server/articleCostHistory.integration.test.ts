import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import {
  ARTICLE_COST_SEED_SQL,
  ISV15_BREAKDOWN,
  getArticleCostsTestUrl,
  readArticleCostMigration,
  rebuildArticleCostSchema,
  receivePurchaseOrder,
  truncateAllPublicTables,
} from "./test-support/articleCostDatabase";

const testUrl = getArticleCostsTestUrl();

const LLANTA_LOCAL_HNL = {
  sourceItemId: 1001,
  code: "INV-001",
  name: "LLANTA 11R22.5",
  quantity: "10",
  unitPrice: "2500",
  subtotal: "25000.0000",
};
const FLETE_SERVICIO = {
  sourceItemId: 1002,
  code: "SRV-001",
  name: "SERVICIO DE FLETE",
  quantity: "1",
  unitPrice: "1500",
  subtotal: "1500.0000",
  inventory: false,
};
const FILTRO_BONIFICADO = {
  sourceItemId: 1003,
  code: "INV-002",
  name: "FILTRO DE ACEITE",
  quantity: "5",
  unitPrice: "0",
  subtotal: "0.0000",
};
const LLANTA_LOCAL_USD = {
  sourceItemId: 1004,
  code: "INV-001",
  name: "LLANTA 11R22.5",
  quantity: "100",
  unitPrice: "100",
  subtotal: "10000.0000",
};
const LLANTA_EXTRANJERA = { ...LLANTA_LOCAL_USD, sourceItemId: 1005 };
const LLANTA_SUR = {
  sourceItemId: 1006,
  code: "INV-001",
  name: "LLANTA 11R22.5",
  quantity: "10",
  unitPrice: "2550",
  subtotal: "25500.0000",
};
const ACEITE_CON_ISV = {
  sourceItemId: 1007,
  code: "INV-003",
  name: "GALON DE ACEITE",
  quantity: "4",
  unitPrice: "115",
  subtotal: "400.0000",
  taxAmount: "60.0000",
  total: "460.0000",
  taxCode: "isv15",
  taxBreakdown: ISV15_BREAKDOWN,
};

const OC_101 = { id: 101, currency: "HNL" as const };
const OC_102 = { id: 102, currency: "USD" as const, exchangeRate: "27.0405" };
const OC_103 = { id: 103, currency: "USD" as const, exchangeRate: "27.0405" };
const OC_104 = { id: 104, currency: "HNL" as const };
const OC_105 = { id: 105, currency: "HNL" as const, pricesIncludeTax: true };

describe.skipIf(!testUrl)(
  "article cost history (PostgreSQL)",
  { timeout: 60_000 },
  () => {
    let client: Client;
    let db: typeof import("./db");
    let costs: typeof import("./articleCostHistory");
    let database: any;

    const rows = async () =>
      (
        await client.query(`
          select id, "articleId", "itemCode", "supplierId", "purchaseOrderId", "purchaseType",
                 "receiptId", "receiptItemId", "invoiceId", "projectId", "warehouseId",
                 quantity, unit, currency, "exchangeRate", "unitPriceDocument", "baseAmountHnl",
                 "chargesAmountHnl", "unitCostHnl", status, source,
                 to_char("effectiveDate", 'YYYY-MM-DD HH24:MI') as "effectiveDay",
                 "confirmedAt" is not null as "isConfirmed",
                 "voidedAt" is not null as "isVoided"
          from "articleCostHistory" order by id`)
      ).rows;

    const invoiceOf = async (receiptId: number) =>
      (
        await client.query(
          `select id, "invoiceDocumentNumber" from invoices where "receiptId" = $1`,
          [receiptId]
        )
      ).rows[0];

    const sendToAccounting = (invoiceId: number) =>
      client.query(
        `update invoices set status = 'pendiente_contabilizar' where id = $1`,
        [invoiceId]
      );

    beforeAll(async () => {
      process.env.DATABASE_URL = testUrl;
      client = new Client({ connectionString: testUrl });
      await client.connect();
      await rebuildArticleCostSchema(client);
      db = await import("./db");
      database = await db.getDb();
    });

    afterAll(async () => {
      await (database as any)?.$client?.end?.();
      await client?.end();
    });

    beforeEach(async () => {
      await truncateAllPublicTables(client);
      await client.query(ARTICLE_COST_SEED_SQL);
      costs = await import("./articleCostHistory");
    });

    describe("migration", () => {
      it("creates the table with RLS, no public grants and is idempotent", async () => {
        await client.query(readArticleCostMigration());
        const columns = (
          await client.query(
            `select column_name, data_type, numeric_precision, numeric_scale, is_nullable
             from information_schema.columns
             where table_schema = 'public' and table_name = 'articleCostHistory'
             order by column_name`
          )
        ).rows;
        const byName = Object.fromEntries(
          columns.map(column => [column.column_name, column])
        );
        expect(Object.keys(byName).sort()).toEqual(
          [
            "articleId",
            "baseAmountHnl",
            "chargesAmountHnl",
            "confirmedAt",
            "createdAt",
            "currency",
            "effectiveDate",
            "exchangeRate",
            "id",
            "invoiceId",
            "itemCode",
            "projectId",
            "purchaseOrderId",
            "purchaseType",
            "quantity",
            "receiptId",
            "receiptItemId",
            "source",
            "status",
            "supplierId",
            "unit",
            "unitCostHnl",
            "unitPriceDocument",
            "updatedAt",
            "voidedAt",
            "warehouseId",
          ].sort()
        );
        expect(byName.unitCostHnl).toMatchObject({
          data_type: "numeric",
          numeric_precision: 24,
          numeric_scale: 8,
          is_nullable: "NO",
        });
        expect(byName.baseAmountHnl).toMatchObject({
          numeric_precision: 24,
          numeric_scale: 4,
        });
        expect(byName.invoiceId.is_nullable).toBe("YES");

        const access = (
          await client.query(
            `select c.relrowsecurity,
                    has_table_privilege('anon', c.oid, 'SELECT') as anon_select,
                    has_table_privilege('authenticated', c.oid, 'INSERT') as auth_insert
             from pg_class c where c.oid = '"articleCostHistory"'::regclass`
          )
        ).rows[0];
        expect(access).toEqual({
          relrowsecurity: true,
          anon_select: false,
          auth_insert: false,
        });

        const indexes = (
          await client.query(
            `select indexname from pg_indexes where tablename = 'articleCostHistory'`
          )
        ).rows.map(row => row.indexname);
        expect(indexes).toEqual(
          expect.arrayContaining([
            "ach_receipt_item_source_unique",
            "ach_article_latest_idx",
            "ach_article_supplier_idx",
            "ach_receipt_idx",
            "ach_invoice_idx",
          ])
        );
      });

      it("rejects invalid statuses and duplicate lines", async () => {
        const insert = (status: string, receiptItemId: number) =>
          client.query(
            `insert into "articleCostHistory"("articleId","itemCode","purchaseOrderId","purchaseType","receiptId","receiptItemId",quantity,currency,"exchangeRate","unitPriceDocument","baseAmountHnl","unitCostHnl",status,"effectiveDate")
             values (1,'INV-001',101,'local',1,$2,1,'HNL',1,10,10,10,$1,now())`,
            [status, receiptItemId]
          );
        await insert("provisional", 900);
        await expect(insert("otro", 901)).rejects.toThrow();
        await expect(insert("provisional", 900)).rejects.toThrow();
      });
    });

    describe("recording on receipt", () => {
      it("records a provisional local HNL cost and skips services and zero-price lines", async () => {
        const receipt = await receivePurchaseOrder(
          db,
          OC_101,
          [LLANTA_LOCAL_HNL, FLETE_SERVICIO, FILTRO_BONIFICADO],
          "2026-11-10T12:00:00.000Z"
        );
        const invoice = await invoiceOf(receipt.id);
        expect(await rows()).toEqual([
          expect.objectContaining({
            articleId: 1,
            itemCode: "INV-001",
            supplierId: 501,
            purchaseOrderId: 101,
            purchaseType: "local",
            receiptId: receipt.id,
            invoiceId: invoice.id,
            projectId: 13,
            warehouseId: 19,
            quantity: "10.00",
            unit: "und",
            currency: "HNL",
            exchangeRate: "1.00000000",
            unitPriceDocument: "2500.00000000",
            baseAmountHnl: "25000.0000",
            chargesAmountHnl: "0.0000",
            unitCostHnl: "2500.00000000",
            status: "provisional",
            source: "recepcion",
            isConfirmed: false,
            isVoided: false,
          }),
        ]);
        const [row] = await rows();
        const receiptDate = (
          await client.query(
            `select to_char("receiptDate", 'YYYY-MM-DD HH24:MI') as day from receipts where id = $1`,
            [receipt.id]
          )
        ).rows[0].day;
        expect(row.effectiveDay).toBe(receiptDate);
      });

      it("converts USD with the receipt rate and keeps foreign purchases pending", async () => {
        await receivePurchaseOrder(
          db,
          OC_102,
          [LLANTA_LOCAL_USD],
          "2026-11-12T12:00:00.000Z"
        );
        await receivePurchaseOrder(
          db,
          OC_103,
          [LLANTA_EXTRANJERA],
          "2026-11-14T12:00:00.000Z"
        );
        const [local, foreign] = await rows();
        expect(local).toMatchObject({
          purchaseType: "local",
          currency: "USD",
          exchangeRate: "27.04050000",
          unitPriceDocument: "100.00000000",
          baseAmountHnl: "270405.0000",
          unitCostHnl: "2704.05000000",
          status: "provisional",
        });
        expect(foreign).toMatchObject({
          purchaseOrderId: 103,
          supplierId: 503,
          purchaseType: "extranjera",
          unitCostHnl: "2704.05000000",
          status: "pendiente_nacionalizar",
        });

        const latest = await costs.getLatestArticleCosts(database, [1, 5]);
        expect(latest.get(1)).toMatchObject({
          historyId: local.id,
          purchaseOrderId: 102,
          orderNumber: "OC-001-0102",
          unitCostHnl: "2704.05000000",
          supplierName: "FERRETERIA NORTE",
          status: "provisional",
        });
        expect(latest.has(5)).toBe(false);
        expect((await costs.getLatestArticleCosts(database, [])).size).toBe(0);
      });

      it("promotes the same pending line using the posted shipment rate and charges", async () => {
        const receipt = await receivePurchaseOrder(
          db,
          OC_103,
          [LLANTA_EXTRANJERA],
          "2026-11-14T12:00:00.000Z"
        );
        const [pending] = await rows();
        expect(pending.status).toBe("pendiente_nacionalizar");
        expect((await costs.getLatestArticleCosts(database, [1])).size).toBe(0);
        await client.query(
          `INSERT INTO "foreignShipments"(id, reference, status, snapshot, "createdById")
           VALUES (1, 'EMB-002', 'posted', $1, 1)`,
          [
            JSON.stringify({
              rates: [{ receiptId: receipt.id, exchangeRate: "26.50" }],
              lines: [
                {
                  lineId: pending.receiptItemId,
                  baseHnl: "265000.00",
                  chargesHnl: "2500.00",
                },
              ],
            }),
          ]
        );
        await client.query(
          `INSERT INTO "foreignLandedCosts" ("shipmentId", "receiptItemId", "projectId",
             "warehouseId", "sapItemCode", quantity, "totalHnl", "unitCostHnl")
           VALUES (1, $1, 13, 19, 'INV-001', 100, 267500, 2675)`,
          [pending.receiptItemId]
        );
        expect(
          (await costs.backfillArticleCostHistory(database, { apply: false }))
            .confirmed
        ).toBe(1);
        expect((await rows())[0]).toEqual(pending);
        expect(await costs.recordLandedArticleCosts(database, 1)).toBe(1);
        expect(await costs.recordLandedArticleCosts(database, 1)).toBe(0);
        const [posted] = await rows();
        expect(posted).toMatchObject({
          id: pending.id,
          status: "definitivo",
          exchangeRate: "26.50000000",
          baseAmountHnl: "265000.0000",
          chargesAmountHnl: "2500.0000",
          unitCostHnl: "2675.00000000",
          isConfirmed: true,
        });
        expect(
          (await costs.getLatestArticleCosts(database, [1])).get(1)?.historyId
        ).toBe(pending.id);
        await costs.voidReceiptArticleCosts(database, receipt.id, new Date());
        expect(await costs.recordLandedArticleCosts(database, 1)).toBe(0);
        expect((await costs.getLatestArticleCosts(database, [1])).size).toBe(0);
      });

      it("uses the subtotal without ISV when prices include tax", async () => {
        await receivePurchaseOrder(
          db,
          OC_105,
          [ACEITE_CON_ISV],
          "2026-11-11T12:00:00.000Z"
        );
        expect(await rows()).toEqual([
          expect.objectContaining({
            articleId: 4,
            purchaseType: "local",
            unitPriceDocument: "100.00000000",
            baseAmountHnl: "400.0000",
            unitCostHnl: "100.00000000",
          }),
        ]);
      });

      it("does not duplicate rows when recording the same receipt again", async () => {
        const receipt = await receivePurchaseOrder(
          db,
          OC_101,
          [LLANTA_LOCAL_HNL],
          "2026-11-10T12:00:00.000Z"
        );
        const result = await costs.recordReceiptArticleCosts(
          database,
          receipt.id
        );
        expect(result).toEqual({ inserted: 0 });
        expect(await rows()).toHaveLength(1);
      });
    });

    describe("accounting, correction and date changes", () => {
      it("turns the cost definitive when the invoice is accounted; foreign stays pending", async () => {
        const local = await receivePurchaseOrder(
          db,
          OC_101,
          [LLANTA_LOCAL_HNL],
          "2026-11-10T12:00:00.000Z"
        );
        const foreign = await receivePurchaseOrder(
          db,
          OC_103,
          [LLANTA_EXTRANJERA],
          "2026-11-14T12:00:00.000Z"
        );
        const localInvoice = await invoiceOf(local.id);
        const foreignInvoice = await invoiceOf(foreign.id);
        await sendToAccounting(localInvoice.id);
        await sendToAccounting(foreignInvoice.id);

        await db.accountInvoice({ id: localInvoice.id, accountedById: 1 });
        await db.accountInvoice({ id: foreignInvoice.id, accountedById: 1 });

        const [localRow, foreignRow] = await rows();
        expect(localRow).toMatchObject({
          status: "definitivo",
          invoiceId: localInvoice.id,
          isConfirmed: true,
        });
        expect(foreignRow).toMatchObject({
          status: "pendiente_nacionalizar",
          invoiceId: foreignInvoice.id,
          isConfirmed: false,
        });
        expect(
          await costs.confirmInvoiceArticleCosts(
            database,
            localInvoice.id,
            new Date()
          )
        ).toEqual({ confirmed: 0 });
      });

      it("reopens the local cost on reversal and confirms the same line again", async () => {
        const receipt = await receivePurchaseOrder(
          db,
          OC_101,
          [LLANTA_LOCAL_HNL],
          "2026-11-10T12:00:00.000Z"
        );
        const invoice = await invoiceOf(receipt.id);
        await sendToAccounting(invoice.id);
        await db.accountInvoice({ id: invoice.id, accountedById: 1 });
        const [original] = await rows();
        await costs.reopenInvoiceArticleCosts(database, invoice.id);
        expect(await rows()).toMatchObject([
          { id: original.id, status: "provisional", isConfirmed: false },
        ]);
        await costs.confirmInvoiceArticleCosts(
          database,
          invoice.id,
          new Date()
        );
        expect(await rows()).toMatchObject([
          { id: original.id, status: "definitivo", isConfirmed: true },
        ]);
      });

      it("voids the cost on invoice correction and falls back to the previous cost", async () => {
        await receivePurchaseOrder(
          db,
          OC_101,
          [LLANTA_LOCAL_HNL],
          "2026-11-10T12:00:00.000Z"
        );
        const wrong = await receivePurchaseOrder(
          db,
          OC_104,
          [LLANTA_SUR],
          "2026-11-15T12:00:00.000Z"
        );
        expect(
          (await costs.getLatestArticleCosts(database, [1])).get(1)
        ).toMatchObject({ unitCostHnl: "2550.00000000", supplierId: 502 });

        const wrongInvoice = await invoiceOf(wrong.id);
        await db.correctInvoiceReceiptFromInvoice({
          invoiceId: wrongInvoice.id,
          correctedById: 1,
          reason: "Precio unitario equivocado",
        });
        const voided = (await rows()).find(row => row.receiptId === wrong.id);
        expect(voided).toMatchObject({ status: "anulado", isVoided: true });
        expect(
          (await costs.getLatestArticleCosts(database, [1])).get(1)
        ).toMatchObject({ unitCostHnl: "2500.00000000", supplierId: 501 });

        const replacement = await receivePurchaseOrder(
          db,
          OC_104,
          [{ ...LLANTA_SUR, unitPrice: "2450", subtotal: "24500.0000" }],
          "2026-11-15T12:00:00.000Z"
        );
        expect(replacement.id).not.toBe(wrong.id);
        expect(
          (await costs.getLatestArticleCosts(database, [1])).get(1)
        ).toMatchObject({
          receiptId: replacement.id,
          unitCostHnl: "2450.00000000",
          status: "provisional",
        });
      });

      it("follows the receipt date when the invoice changes it", async () => {
        const receipt = await receivePurchaseOrder(
          db,
          OC_101,
          [LLANTA_LOCAL_HNL],
          "2026-11-10T12:00:00.000Z"
        );
        const invoice = await invoiceOf(receipt.id);
        await db.updateInvoice(
          invoice.id,
          { receiptDate: new Date("2026-11-18T12:00:00.000Z") },
          { syncReceiptFiscalData: true }
        );
        const expected = (
          await client.query(
            `select to_char("receiptDate", 'YYYY-MM-DD HH24:MI') as day from receipts where id = $1`,
            [receipt.id]
          )
        ).rows[0].day;
        expect(expected.startsWith("2026-11-18")).toBe(true);
        expect((await rows())[0].effectiveDay).toBe(expected);
      });
    });

    describe("queries", () => {
      const buildHistory = async () => {
        const local = await receivePurchaseOrder(
          db,
          OC_101,
          [LLANTA_LOCAL_HNL],
          "2026-11-10T12:00:00.000Z"
        );
        const sur = await receivePurchaseOrder(
          db,
          OC_104,
          [LLANTA_SUR],
          "2026-11-15T12:00:00.000Z"
        );
        const older = await receivePurchaseOrder(
          db,
          OC_102,
          [LLANTA_LOCAL_USD],
          "2026-11-05T12:00:00.000Z"
        );
        const foreign = await receivePurchaseOrder(
          db,
          OC_103,
          [LLANTA_EXTRANJERA],
          "2026-11-20T12:00:00.000Z"
        );
        return { local, sur, older, foreign };
      };

      it("picks the last cost by entry date, not by registration order", async () => {
        const { sur } = await buildHistory();
        expect(
          (await costs.getLatestArticleCosts(database, [1])).get(1)
        ).toMatchObject({
          receiptId: sur.id,
          unitCostHnl: "2550.00000000",
          supplierId: 502,
          supplierCode: "P-502",
          supplierName: "LLANTAS DEL SUR",
          orderNumber: "OC-001-0104",
        });

        const bySupplier = await costs.listLatestArticleCostsBySupplier(
          database,
          1
        );
        expect(
          bySupplier.map(row => [row.supplierId, row.unitCostHnl])
        ).toEqual([
          [502, "2550.00000000"],
          [501, "2500.00000000"],
        ]);
      });

      it("lists the full history newest first with variation against the previous eligible cost", async () => {
        const { local, sur, older, foreign } = await buildHistory();
        const page = await costs.listArticleCostHistory(database, {
          articleId: 1,
        });
        expect(page).toMatchObject({
          total: 4,
          page: 1,
          pageSize: 20,
          totalPages: 1,
        });
        expect(
          page.items.map(item => ({
            receiptId: item.receiptId,
            status: item.status,
            previous: item.previousUnitCostHnl,
            variation: item.variationPercent,
          }))
        ).toEqual([
          {
            receiptId: foreign.id,
            status: "pendiente_nacionalizar",
            previous: null,
            variation: null,
          },
          {
            receiptId: sur.id,
            status: "provisional",
            previous: "2500.00000000",
            variation: "2.00",
          },
          {
            receiptId: local.id,
            status: "provisional",
            previous: "2704.05000000",
            variation: "-7.55",
          },
          {
            receiptId: older.id,
            status: "provisional",
            previous: null,
            variation: null,
          },
        ]);
        const invoice = await invoiceOf(local.id);
        expect(page.items[2]).toMatchObject({
          supplierName: "FERRETERIA NORTE",
          orderNumber: "OC-001-0101",
          invoiceId: invoice.id,
          invoiceDocumentNumber: invoice.invoiceDocumentNumber,
          baseAmountHnl: "25000.0000",
          chargesAmountHnl: "0.0000",
          projectId: 13,
          warehouseId: 19,
        });
        expect(page.items[2].receiptNumber).toBeTruthy();
      });

      it("filters by supplier and keeps the previous cost across pages", async () => {
        const { local, sur, older } = await buildHistory();
        const filtered = await costs.listArticleCostHistory(database, {
          articleId: 1,
          supplierId: 501,
        });
        expect(filtered.total).toBe(2);
        expect(
          filtered.items.map(item => [item.receiptId, item.variationPercent])
        ).toEqual([
          [local.id, "-7.55"],
          [older.id, null],
        ]);

        const second = await costs.listArticleCostHistory(database, {
          articleId: 1,
          page: 2,
          pageSize: 2,
        });
        expect(second).toMatchObject({ page: 2, pageSize: 2, totalPages: 2 });
        expect(second.items.map(item => item.receiptId)).toEqual([
          local.id,
          older.id,
        ]);
        expect(second.items[0].previousUnitCostHnl).toBe("2704.05000000");

        const first = await costs.listArticleCostHistory(database, {
          articleId: 1,
          page: 1,
          pageSize: 2,
        });
        expect(first.items[1]).toMatchObject({
          receiptId: sur.id,
          previousUnitCostHnl: "2500.00000000",
        });

        const beyond = await costs.listArticleCostHistory(database, {
          articleId: 1,
          page: 99,
          pageSize: 2,
        });
        expect(beyond.page).toBe(2);
      });
    });

    describe("initial load", () => {
      it("rebuilds the same rows from existing receipts, only once", async () => {
        const local = await receivePurchaseOrder(
          db,
          OC_101,
          [LLANTA_LOCAL_HNL],
          "2026-11-10T12:00:00.000Z"
        );
        await receivePurchaseOrder(
          db,
          OC_102,
          [LLANTA_LOCAL_USD],
          "2026-11-12T12:00:00.000Z"
        );
        await receivePurchaseOrder(
          db,
          OC_103,
          [LLANTA_EXTRANJERA],
          "2026-11-14T12:00:00.000Z"
        );
        const wrong = await receivePurchaseOrder(
          db,
          OC_104,
          [LLANTA_SUR],
          "2026-11-15T12:00:00.000Z"
        );
        const localInvoice = await invoiceOf(local.id);
        await sendToAccounting(localInvoice.id);
        await db.accountInvoice({ id: localInvoice.id, accountedById: 1 });
        await db.correctInvoiceReceiptFromInvoice({
          invoiceId: (await invoiceOf(wrong.id)).id,
          correctedById: 1,
          reason: "Precio unitario equivocado",
        });
        await receivePurchaseOrder(
          db,
          OC_104,
          [{ ...LLANTA_SUR, unitPrice: "2450", subtotal: "24500.0000" }],
          "2026-11-15T12:00:00.000Z"
        );

        const comparable = (list: any[]) =>
          list
            .filter(row => row.status !== "anulado")
            .map(({ id: _id, isConfirmed: _confirmed, ...rest }) => rest)
            .sort((a, b) => a.receiptItemId - b.receiptItemId);
        const before = comparable(await rows());
        expect(before).toHaveLength(4);

        await client.query(`delete from "articleCostHistory"`);
        const dryRun = await costs.backfillArticleCostHistory(database, {
          apply: false,
        });
        expect(dryRun).toEqual({
          apply: false,
          receipts: 4,
          inserted: 4,
          confirmed: 1,
        });
        expect(await rows()).toHaveLength(0);

        const applied = await costs.backfillArticleCostHistory(database, {
          apply: true,
        });
        expect(applied).toEqual({
          apply: true,
          receipts: 4,
          inserted: 4,
          confirmed: 1,
        });
        expect(comparable(await rows())).toEqual(before);
        expect(
          (await rows()).find(row => row.receiptId === local.id)
        ).toMatchObject({ status: "definitivo", isConfirmed: true });

        const again = await costs.backfillArticleCostHistory(database, {
          apply: true,
        });
        expect(again).toEqual({
          apply: true,
          receipts: 4,
          inserted: 0,
          confirmed: 0,
        });
      });
    });
  }
);
