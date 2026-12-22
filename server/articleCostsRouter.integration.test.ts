import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import {
  ARTICLE_COST_SEED_SQL,
  rebuildArticleCostSchema,
  receivePurchaseOrder,
  truncateAllPublicTables,
} from "./test-support/articleCostDatabase";

const ROUTER_TEST_DATABASE = "buildreq_article_costs_router_test";
const testUrl = (() => {
  const url = process.env.ARTICLE_COSTS_ROUTER_TEST_DATABASE_URL;
  if (!url) return undefined;
  const target = new URL(url);
  if (
    !["localhost", "127.0.0.1"].includes(target.hostname) ||
    target.pathname !== `/${ROUTER_TEST_DATABASE}`
  ) {
    throw new Error(
      `Las pruebas del router de costos requieren PostgreSQL local y la base ${ROUTER_TEST_DATABASE}`
    );
  }
  return url;
})();

const LLANTA_NORTE = {
  sourceItemId: 1001,
  code: "INV-001",
  name: "LLANTA 11R22.5",
  quantity: "10",
  unitPrice: "2500",
  subtotal: "25000.0000",
};
const LLANTA_SUR = {
  sourceItemId: 1006,
  code: "INV-001",
  name: "LLANTA 11R22.5",
  quantity: "10",
  unitPrice: "2550",
  subtotal: "25500.0000",
};
const LLANTA_EXTRANJERA = {
  sourceItemId: 1005,
  code: "INV-001",
  name: "LLANTA 11R22.5",
  quantity: "100",
  unitPrice: "100",
  subtotal: "10000.0000",
};

describe.skipIf(!testUrl)(
  "articles router: last cost and cost history (PostgreSQL)",
  { timeout: 60_000 },
  () => {
    let client: Client;
    let db: typeof import("./db");
    let appRouter: typeof import("./routers").appRouter;
    let database: any;

    const caller = (user: Record<string, unknown>) =>
      appRouter.createCaller({
        user: { id: 1, role: "user", ...user },
        req: { headers: {} },
        res: {},
      } as any);
    const central = () =>
      caller({ id: 1, buildreqRole: "administracion_central" });
    const bodega = () =>
      caller({
        id: 2,
        buildreqRole: "bodeguero_proyecto",
        assignedProjectId: 13,
        assignedProjectIds: [13],
      });

    beforeAll(async () => {
      process.env.DATABASE_URL = testUrl;
      client = new Client({ connectionString: testUrl });
      await client.connect();
      await rebuildArticleCostSchema(client);
      db = await import("./db");
      database = await db.getDb();
      ({ appRouter } = await import("./routers"));
    });

    afterAll(async () => {
      await (database as any)?.$client?.end?.();
      await client?.end();
    });

    beforeEach(async () => {
      await truncateAllPublicTables(client);
      await client.query(ARTICLE_COST_SEED_SQL);
      await receivePurchaseOrder(
        db,
        { id: 101, currency: "HNL" },
        [LLANTA_NORTE],
        "2026-11-10T12:00:00.000Z"
      );
      await receivePurchaseOrder(
        db,
        { id: 104, currency: "HNL" },
        [LLANTA_SUR],
        "2026-11-15T12:00:00.000Z"
      );
      await receivePurchaseOrder(
        db,
        { id: 103, currency: "USD", exchangeRate: "27.0405" },
        [LLANTA_EXTRANJERA],
        "2026-11-20T12:00:00.000Z"
      );
    });

    it("adds the last cost to the article list for users who can see costs", async () => {
      const result = await central().articles.list({ pageSize: 50 });
      const byCode = Object.fromEntries(
        result.items.map((item: any) => [item.itemCode, item])
      );
      expect(byCode["INV-001"].lastCost).toMatchObject({
        articleId: 1,
        unitCostHnl: "2550.00000000",
        supplierId: 502,
        supplierName: "LLANTAS DEL SUR",
        orderNumber: "OC-001-0104",
        status: "provisional",
      });
      expect(byCode["INV-004"].lastCost).toBeNull();
    });

    it("keeps the article list unchanged for users who cannot see costs", async () => {
      const result = await bodega().articles.list({ pageSize: 50 });
      expect(result.items.length).toBeGreaterThan(0);
      for (const item of result.items as any[]) {
        expect(Object.prototype.hasOwnProperty.call(item, "lastCost")).toBe(
          false
        );
      }
    });

    it("returns the article, last cost, last cost by supplier and history", async () => {
      const result = await central().articles.costHistory({ articleId: 1 });
      expect(result.article).toEqual({
        id: 1,
        itemCode: "INV-001",
        description: "LLANTA 11R22.5",
        unit: "und",
      });
      expect(result.latest).toMatchObject({
        unitCostHnl: "2550.00000000",
        supplierId: 502,
      });
      expect(
        result.latestBySupplier.map((row: any) => [
          row.supplierId,
          row.unitCostHnl,
        ])
      ).toEqual([
        [502, "2550.00000000"],
        [501, "2500.00000000"],
      ]);
      expect(result.history).toMatchObject({
        total: 3,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      });
      expect(result.history.items.map((row: any) => row.status)).toEqual([
        "pendiente_nacionalizar",
        "provisional",
        "provisional",
      ]);
      expect(result.history.items[1]).toMatchObject({
        supplierId: 502,
        previousUnitCostHnl: "2500.00000000",
        variationPercent: "2.00",
      });
    });

    it("filters the history by supplier and paginates", async () => {
      const filtered = await central().articles.costHistory({
        articleId: 1,
        supplierId: 501,
      });
      expect(filtered.history.total).toBe(1);
      expect(filtered.history.items[0]).toMatchObject({
        supplierId: 501,
        unitCostHnl: "2500.00000000",
      });
      expect(filtered.latest).toMatchObject({ supplierId: 502 });

      const paged = await central().articles.costHistory({
        articleId: 1,
        page: 2,
        pageSize: 2,
      });
      expect(paged.history).toMatchObject({ page: 2, totalPages: 2 });
      expect(paged.history.items).toHaveLength(1);
    });

    it("returns empty data for an article without purchases", async () => {
      const result = await central().articles.costHistory({ articleId: 5 });
      expect(result.latest).toBeNull();
      expect(result.latestBySupplier).toEqual([]);
      expect(result.history).toMatchObject({ total: 0, items: [] });
    });

    it("rejects users without cost permission before looking up the article", async () => {
      await expect(
        bodega().articles.costHistory({ articleId: 1 })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "No tiene permisos para ver costos de artículos",
      });
      await expect(
        bodega().articles.costHistory({ articleId: 999 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("reports a missing article", async () => {
      await expect(
        central().articles.costHistory({ articleId: 999 })
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "Artículo no encontrado",
      });
    });

    it("enforces catalog access for cost viewers outside the catalog", async () => {
      const finance = caller({ buildreqRole: "financiero" });
      await expect(finance.articles.list()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        finance.articles.costHistory({ articleId: 1 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("validates the input", async () => {
      await expect(
        central().articles.costHistory({ articleId: 0 })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        central().articles.costHistory({ articleId: 1, pageSize: 101 })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });
  }
);
