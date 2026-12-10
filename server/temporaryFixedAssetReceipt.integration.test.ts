import { expect, it } from "vitest";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";
import {
  hasLocalProcurementDatabase,
  withLocalProcurementDatabase,
} from "./test-utils/local-procurement-database";

it.skipIf(!hasLocalProcurementDatabase)(
  "requires an individual definitive code from an approved order through each partial receipt",
  () =>
    withLocalProcurementDatabase(async seed => {
      await seed.query(`
      INSERT INTO users(id,"openId",role,"buildreqRole") VALUES
        (1,'qa-compras','user','administracion_central'), (2,'qa-contable','user','contable');
      INSERT INTO projects(id,code,name) VALUES (1,'010','Proyecto de prueba');
      INSERT INTO suppliers(id,"supplierCode",name) VALUES (1,'PRUEBA','Proveedor de prueba');
      INSERT INTO "materialRequests"(id,"requestNumber","projectId","requestedById","approvalStatus")
        VALUES (1,'REQ-PRUEBA',1,1,'aprobada');
      INSERT INTO "requestItems"(id,"requestId","itemName","sapItemCode","sapItemDescription",quantity,unit,"approvalStatus")
        VALUES (21,1,'Pantalla de 27 pulgadas','99901','ACTIVO FIJO TEMPORAL',2,'und','aprobada');
      INSERT INTO "sapCatalog"("itemCode",description,"tipoArticulo") VALUES ('99901','ACTIVO FIJO TEMPORAL',3);
    `);
      const operators = (await seed.query("SELECT * FROM users ORDER BY id"))
        .rows;
      const callerFor = (user: TrpcContext["user"]) =>
        appRouter.createCaller({
          user,
          req: { headers: {} },
          res: {},
        } as TrpcContext);
      const purchasing = callerFor(operators[0]);
      const accounting = callerFor(operators[1]);
      const sc = await purchasing.supplyFlows.createDirectPurchaseBatch({
        requestId: 1,
        supplierId: 1,
        items: [{ requestItemId: 21, quantity: "2" }],
      });
      await seed.query(
        `UPDATE "purchaseRequests" SET status='aprobada',"approvalStatus"='aprobada' WHERE id=$1`,
        [sc.purchaseRequestId]
      );
      const selectedLine = (
        await seed.query(
          'SELECT id FROM "purchaseRequestItems" WHERE "purchaseRequestId"=$1',
          [sc.purchaseRequestId]
        )
      ).rows[0];
      const order = await purchasing.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: sc.purchaseRequestId,
        selectedItemIds: [selectedLine.id],
        supplierId: 1,
      });
      const orderId = order.purchaseOrderId!;
      const line = (
        await seed.query(
          'SELECT * FROM "purchaseOrderItems" WHERE "purchaseOrderId"=$1',
          [orderId]
        )
      ).rows[0];
      expect(line).toMatchObject({
        isFixedAsset: true,
        fixedAssetStatus: "pendiente",
      });

      // An older, already issued order can have the same source but no stored AF flag.
      await seed.query(
        'UPDATE "purchaseOrderItems" SET "isFixedAsset"=false,"fixedAssetStatus"=NULL WHERE id=$1',
        [line.id]
      );
      await seed.query(
        `UPDATE "purchaseOrders" SET status='emitida',"approvalStatus"='aprobada' WHERE id=$1`,
        [orderId]
      );
      const receive = (
        invoiceNumber: string,
        expectedReceivedQuantity?: string
      ) =>
        purchasing.receipts.register({
          sourceType: "purchase_order",
          sourceId: orderId,
          projectId: 1,
          cai: "338827-15203E-A419E0-63BE03-0909A6-53",
          invoiceNumber,
          documentRangeStart: "000-001-01-00000001",
          documentRangeEnd: "000-001-01-99999999",
          documentDate: "2026-12-10",
          documentDueDate: "2027-01-10",
          emissionDeadline: "2027-01-31",
          postingDate: "2026-12-10",
          receiptDate: "2026-12-10",
          // The decision and final code must come from the OC, even with an old form.
          items: [
            {
              sourceItemId: line.id,
              itemName: line.itemName,
              sapItemCode: "99901",
              quantityExpected: "2.00",
              quantityReceived: "1",
              expectedReceivedQuantity,
              unit: "und",
              isFixedAsset: false,
            },
          ],
        });
      const firstInvoice = "000-001-01-00000001";
      await expect(receive(firstInvoice)).rejects.toThrow(/activo|ficha/i);
      const serials = ["SERIE-01", "SERIE-02"];
      const ficha = await purchasing.purchaseOrders.saveFixedAssetDraftLine({
        purchaseOrderItemId: line.id,
        assetDetails: serials.map(serialNumber => ({
          serialNumber,
          condition: "nuevo",
        })),
      });
      const [first, second] = ficha.articles;
      expect(first.temporaryItemCode).toMatch(/^OC-010-/);
      expect(second.temporaryItemCode).not.toBe(first.temporaryItemCode);
      const resolve = (id: number, itemCode: string) =>
        accounting.articles.resolveFixedAssetCode({ id, itemCode });
      // An imported numeric placeholder can outlive its SAP catalog entry.
      await seed.query(`DELETE FROM "sapCatalog" WHERE "itemCode"='99901'`);
      for (const code of [
        first.temporaryItemCode!,
        second.temporaryItemCode!,
        "ACTIVO FIJO TEMPORAL",
        "99901",
      ]) {
        await expect(resolve(first.id, code)).rejects.toThrow();
      }
      // A provisional incorrectly accepted by an older version must be recoverable.
      await seed.query(
        `UPDATE "sapCatalog" SET "fixedAssetStatus"='resuelto' WHERE id=$1`,
        [first.id]
      );
      const pending = () =>
        accounting.articles.list({
          temporaryOnly: true,
          fixedAssetStatus: "pendiente",
        });
      expect((await pending()).items.map(row => row.id).sort()).toEqual(
        [first.id, second.id].sort()
      );
      await resolve(first.id, "AF-REAL-01");
      await expect(receive(firstInvoice)).rejects.toThrow(/activo|ficha/i);
      await resolve(second.id, "AF-REAL-02");
      expect((await pending()).total).toBe(0);

      const firstReceipt = await receive(firstInvoice, "0");
      // An older client could have left a received unit marked resolved with
      // its provisional code. Do not reopen it because another unit is pending receipt.
      await seed.query(
        'UPDATE "sapCatalog" SET "itemCode"="temporaryItemCode" WHERE id=$1',
        [first.id]
      );
      expect((await pending()).total).toBe(0);
      await expect(resolve(first.id, "AF-CAMBIO-TARDIO")).rejects.toThrow();
      await expect(receive("000-001-01-00000002", "0")).rejects.toMatchObject({
        code: "CONFLICT",
      });
      const secondReceipt = await receive("000-001-01-00000002", "1");
      expect(firstReceipt.invoiceId).toBeTruthy();
      expect(secondReceipt.invoiceId).toBeTruthy();
      const received = await seed.query(`
      SELECT "sapItemCode" AS code, "fixedAssetSapItemCode" AS asset,
             "assetDetails"->0->>'serialNumber' AS serial FROM "receiptItems" ORDER BY id
    `);
      expect(received.rows).toEqual([
        { code: "AF-REAL-01", asset: "AF-REAL-01", serial: serials[0] },
        { code: "AF-REAL-02", asset: "AF-REAL-02", serial: serials[1] },
      ]);
      const billed = await seed.query(`
        SELECT "currentSapItemCode" AS code, "fixedAssetSapItemCode" AS asset,
          "assetDetails"->0->>'serialNumber' AS serial FROM "invoiceItems" ORDER BY id
      `);
      expect(billed.rows).toEqual(received.rows);
      expect(
        (
          await seed.query('SELECT status FROM "purchaseOrders" WHERE id=$1', [
            orderId,
          ])
        ).rows[0].status
      ).toBe("recibida");
    }),
  60_000
);
