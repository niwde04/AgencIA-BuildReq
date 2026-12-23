import { expect, it } from "vitest";
import type { TrpcContext } from "./_core/context";
import { reviewInvoice, updateReceiptFixedAssetDescription } from "./db";
import { appRouter } from "./routers";
import {
  hasLocalProcurementDatabase,
  withLocalProcurementDatabase,
} from "./test-utils/local-procurement-database";

const temporaryName = "ACTIVO FIJO TEMPORAL ACTIVO FIJO TEMPORAL";
const correctedName = "AIRE ACONDICIONADO TIPO MINI SPLIT";

it.skipIf(!hasLocalProcurementDatabase)(
  "corrects fixed asset descriptions during capture and on a returned invoice without reversing the receipt",
  () =>
    withLocalProcurementDatabase(async seed => {
      await seed.query(`
        INSERT INTO projects(id,code,name) VALUES
          (1,'023','Proyecto de prueba'), (2,'024','Otro proyecto');
        INSERT INTO users(id,"openId",role,"buildreqRole","assignedProjectId") VALUES
          (1,'qa-descripcion-admin','admin',NULL,NULL),
          (2,'qa-descripcion-contable','user','contable',NULL),
          (3,'qa-descripcion-otra-bodega','user','bodeguero_proyecto',2);
        INSERT INTO suppliers(id,"supplierCode",name) VALUES (1,'QA','Proveedor');
        INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","supplierId","createdById",status)
          VALUES (1,'CD-023-QA',1,1,1,'recibida');
        INSERT INTO "purchaseOrderItems"(id,"purchaseOrderId","itemName",quantity,"receivedQuantity","isFixedAsset","fixedAssetStatus","unitPrice",subtotal)
          VALUES (10,1,'${temporaryName}',2,2,true,'resuelto',100,200),
                 (11,1,'OTRA UNIDAD',1,1,true,'resuelto',50,50);
        INSERT INTO "sapCatalog"(id,"itemCode",description,"tipoArticulo","projectId","temporaryItemCode","fixedAssetStatus","fixedAssetSourcePurchaseOrderId","fixedAssetSourcePurchaseOrderItemId","fixedAssetSerialNumber")
          VALUES (1,'EQ-1','${temporaryName}',3,1,'OC-023-0001','resuelto',1,10,'SERIE-1'),
                 (2,'EQ-2','${temporaryName}',3,1,'OC-023-0002','resuelto',1,10,'SERIE-2'),
                 (3,'EQ-3','OTRA UNIDAD',3,1,'OC-023-0003','resuelto',1,11,'SERIE-3');
        INSERT INTO receipts(id,"receiptNumber","sourceType","sourceId","projectId","receivedById",status)
          VALUES (1,'RE-023-QA','purchase_order',1,1,1,'completa'),
                 (2,'RE-023-QA-ANTERIOR','purchase_order',1,1,1,'anulada');
        INSERT INTO "receiptItems"(id,"receiptId","sourceItemId","itemName","sapItemCode","receivedArticleId","fixedAssetSapItemCode","fixedAssetName","isFixedAsset","assetDetails","quantityExpected","quantityReceived","unitPrice",subtotal,total)
          VALUES (1,1,10,'${temporaryName}','EQ-1',NULL,'EQ-1','${temporaryName}',true,'[{"serialNumber":"SERIE-1","condition":"nuevo"}]',1,1,100,100,100),
                 (2,1,10,'${temporaryName}','EQ-2',2,'EQ-2','${temporaryName}',true,'[{"serialNumber":"SERIE-2","condition":"nuevo"}]',1,1,100,100,100),
                 (3,1,11,'OTRA UNIDAD','EQ-3',3,'EQ-3','OTRA UNIDAD',true,'[{"serialNumber":"SERIE-3","condition":"nuevo"}]',1,1,50,50,50),
                 (4,2,10,'${temporaryName}','EQ-1',1,'EQ-1','${temporaryName}',true,'[{"serialNumber":"SERIE-1","condition":"nuevo"}]',1,1,100,100,100);
        INSERT INTO invoices(id,"invoiceDocumentNumber","receiptId","purchaseOrderId","projectId","supplierId",status,"postingDate","receiptDate","emissionDeadline",subtotal,total,"netPayable","rejectionComment","rejectedById","rejectedAt")
          VALUES (1,'FT-023-QA',1,1,1,1,'rechazada',NOW(),NOW(),NOW(),250,250,250,'Descripción incorrecta',1,NOW()),
                 (2,'FT-023-QA-ANTERIOR',2,1,1,1,'anulada',NOW(),NOW(),NOW(),100,100,100,NULL,NULL,NULL);
        INSERT INTO "invoiceItems"(id,"invoiceId","receiptItemId","purchaseOrderItemId","itemName","currentSapItemCode","fixedAssetSapItemCode","fixedAssetName","isFixedAsset","assetDetails",quantity,"unitPrice",subtotal,total)
          SELECT id,"receiptId",id,"sourceItemId","itemName","sapItemCode","fixedAssetSapItemCode","fixedAssetName","isFixedAsset","assetDetails","quantityReceived","unitPrice",subtotal,total FROM "receiptItems";
        INSERT INTO "inventoryItems"(id,"sapItemCode",name,"projectId","currentStock")
          VALUES (1,'EQ-1','${temporaryName}',1,1), (2,'EQ-2','${temporaryName}',1,1);
      `);

      const edit = {
        scope: "receipt" as const,
        receiptId: 1,
        receiptItemId: 1,
        description: correctedName,
        applyToLine: true,
        reason: "Contraloría devolvió la factura por la descripción.",
      };
      const actor = { actorId: 1, projectId: 1 };
      const snapshotFacts = async () =>
        (
          await seed.query(`
            SELECT
              (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM "inventoryItems" AS i) AS stock,
              (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM "purchaseOrderItems" AS i) AS order_lines,
              (SELECT jsonb_agg(to_jsonb(r) - 'updatedAt' ORDER BY id) FROM receipts AS r) AS receipts,
              (SELECT jsonb_agg(to_jsonb(i) - 'updatedAt' ORDER BY id) FROM invoices AS i) AS invoices,
              (SELECT jsonb_agg(to_jsonb(i) - 'itemName' - 'fixedAssetName' ORDER BY id) FROM "receiptItems" AS i) AS receipt_facts,
              (SELECT jsonb_agg(to_jsonb(i) - 'itemName' - 'fixedAssetName' ORDER BY id) FROM "invoiceItems" AS i) AS invoice_facts,
              (SELECT jsonb_agg(to_jsonb(a) - 'description' - 'updatedAt' - 'updatedById' ORDER BY id) FROM "sapCatalog" AS a) AS assets
          `)
        ).rows[0];
      const before = await snapshotFacts();

      await expect(
        updateReceiptFixedAssetDescription({ ...edit, ...actor, reason: "" })
      ).rejects.toThrow(/motivo/i);
      await expect(
        updateReceiptFixedAssetDescription({
          ...edit,
          ...actor,
          description: temporaryName.toLowerCase(),
        })
      ).rejects.toThrow(/descripci[oó]n/i);
      await expect(
        updateReceiptFixedAssetDescription({
          ...edit,
          ...actor,
          receiptItemId: 4,
        })
      ).rejects.toThrow();
      await expect(
        updateReceiptFixedAssetDescription({ ...edit, ...actor, projectId: 2 })
      ).rejects.toThrow();

      const users = (await seed.query("SELECT * FROM users ORDER BY id")).rows;
      const callerFor = (user: TrpcContext["user"]) =>
        appRouter.createCaller({
          user,
          req: { headers: {} },
          res: {},
        } as TrpcContext);
      await expect(
        callerFor(users[1]).receipts.updateFixedAssetDescription(edit)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        callerFor(users[2]).receipts.updateFixedAssetDescription(edit)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const receipts = callerFor(users[0]).receipts;
      expect((await receipts.getById({ id: 1 })).items).toMatchObject([
        { id: 1, canCorrectFixedAssetDescription: true },
        { id: 2, canCorrectFixedAssetDescription: true },
        { id: 3, canCorrectFixedAssetDescription: true },
      ]);
      expect(
        (await callerFor(users[1]).receipts.getById({ id: 1 }))
          .canCorrectFixedAssetDescription
      ).toBe(false);
      await receipts.updateFixedAssetDescription(edit);
      expect(await snapshotFacts()).toEqual(before);

      const descriptions = async () =>
        (
          await seed.query(`
            SELECT 'catalogo' AS origin, id, description, NULL::varchar AS asset
            FROM "sapCatalog"
            UNION ALL
            SELECT 'recepcion', id, "itemName", "fixedAssetName" FROM "receiptItems"
            UNION ALL
            SELECT 'factura', id, "itemName", "fixedAssetName" FROM "invoiceItems"
            ORDER BY origin, id
          `)
        ).rows;
      const savedDescriptions = await descriptions();
      expect(savedDescriptions).toEqual([
        ...[1, 2, 3].map(id => ({
          origin: "catalogo",
          id,
          description: id < 3 ? correctedName : "OTRA UNIDAD",
          asset: null,
        })),
        ...["factura", "recepcion"].flatMap(origin =>
          [correctedName, correctedName, "OTRA UNIDAD", temporaryName].map(
            (description, index) => ({
              origin,
              id: index + 1,
              description,
              asset: description,
            })
          )
        ),
      ]);
      const audit = await seed.query(`
        SELECT "purchaseOrderId", "purchaseOrderItemId", field, "oldValue", "newValue", "changedById", note
          FROM "purchaseOrderAuditLogs"
          WHERE action='corregir_descripcion_activo_fijo' ORDER BY id
      `);
      expect(audit.rows).toHaveLength(2);
      for (const row of audit.rows) {
        expect(row).toMatchObject({
          purchaseOrderId: 1,
          purchaseOrderItemId: 10,
          field: "description",
          oldValue: temporaryName,
          newValue: correctedName,
          changedById: 1,
          note: expect.stringContaining(edit.reason),
        });
      }

      expect((await reviewInvoice(1, 1)).status).toBe("revisada");
      await expect(
        updateReceiptFixedAssetDescription({
          ...edit,
          ...actor,
          description: "OTRO NOMBRE DESPUÉS DEL REENVÍO",
        })
      ).rejects.toThrow();
      expect(await descriptions()).toEqual(savedDescriptions);
      expect(
        (await receipts.getById({ id: 1 })).canCorrectFixedAssetDescription
      ).toBe(false);

      await seed.query(`
        INSERT INTO "purchaseOrders"(id,"orderNumber","projectId","supplierId","createdById",status,"approvalStatus")
          VALUES (2,'CD-023-QA-CAPTURA',1,1,1,'emitida','aprobada');
        INSERT INTO "purchaseOrderItems"(id,"purchaseOrderId","itemName",quantity,"receivedQuantity",unit,"isFixedAsset","fixedAssetStatus","fixedAssetArticleId","currentSapItemCode","unitPrice",subtotal,"assetDetails")
          VALUES (20,2,'${temporaryName}',1,0,'und',true,'resuelto',4,'EQ-4',100,100,'[{"serialNumber":"SERIE-4","condition":"nuevo"}]');
        INSERT INTO "sapCatalog"(id,"itemCode",description,"tipoArticulo","projectId","temporaryItemCode","fixedAssetStatus","fixedAssetSourcePurchaseOrderId","fixedAssetSourcePurchaseOrderItemId","fixedAssetSerialNumber","fixedAssetCondition")
          VALUES (4,'EQ-4','${temporaryName}',3,1,'OC-023-0004','resuelto',2,20,'SERIE-4','nuevo');
        SELECT setval(pg_get_serial_sequence('receipts','id'), 2),
               setval(pg_get_serial_sequence('"receiptItems"','id'), 4),
               setval(pg_get_serial_sequence('invoices','id'), 2),
               setval(pg_get_serial_sequence('"invoiceItems"','id'), 4);
      `);
      await receipts.updateFixedAssetDescription({
        scope: "purchase_order",
        purchaseOrderId: 2,
        articleId: 4,
        description: "  aire acondicionado tipo mini split  ",
      });
      const received = await receipts.register({
        sourceType: "purchase_order",
        sourceId: 2,
        projectId: 1,
        cai: "338827-15203E-A419E0-63BE03-0909A6-53",
        invoiceNumber: "000-001-01-00000001",
        documentRangeStart: "000-001-01-00000001",
        documentRangeEnd: "000-001-01-99999999",
        documentDate: "2026-12-10",
        documentDueDate: "2027-01-10",
        emissionDeadline: "2027-01-31",
        postingDate: "2026-12-10",
        receiptDate: "2026-12-10",
        items: [
          {
            sourceItemId: 20,
            itemName: temporaryName,
            sapItemCode: "EQ-4",
            quantityExpected: "1.00",
            quantityReceived: "1",
            expectedReceivedQuantity: "0",
            unit: "und",
            isFixedAsset: true,
            assetDetails: [{ serialNumber: "SERIE-4", condition: "nuevo" }],
          },
        ],
      });
      const captured = (
        await seed.query(
          `
          SELECT r."itemName" AS receipt, b."itemName" AS bill, r."sapItemCode" AS code,
                 r."assetDetails"->0->>'serialNumber' AS serial
            FROM "invoiceItems" AS b JOIN "receiptItems" AS r ON r.id=b."receiptItemId"
            WHERE b."invoiceId"=$1
        `,
          [received.invoiceId]
        )
      ).rows;
      expect(captured).toEqual([
        {
          receipt: correctedName,
          bill: correctedName,
          code: "EQ-4",
          serial: "SERIE-4",
        },
      ]);
    }),
  60_000
);
