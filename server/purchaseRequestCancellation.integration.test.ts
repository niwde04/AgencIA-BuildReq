import { expect, it } from "vitest";
import type { TrpcContext } from "./_core/context";
import { purchaseRequestsRouter } from "./routers/purchaseRequests";
import {
  hasLocalProcurementDatabase,
  withLocalProcurementDatabase,
} from "./test-utils/local-procurement-database";

it.skipIf(!hasLocalProcurementDatabase)(
  "rolls back the SC and released requisition lines when one release fails, then allows a retry",
  () =>
    withLocalProcurementDatabase(async seed => {
      // An older direct SC can have two original requisition lines on a single SC line.
      await seed.query(`
      INSERT INTO users (id, "openId", role) VALUES (1, 'sc-qa', 'admin');
      INSERT INTO projects (id, code, name) VALUES (1, 'QA', 'Proyecto QA');
      INSERT INTO "materialRequests" (id, "requestNumber", "projectId", "requestedById") VALUES (1, 'REQ-QA', 1, 1);
      INSERT INTO "requestItems" (id, "requestId", "itemName", quantity, "assignedFlow") VALUES
        (10, 1, 'Pantalla', 1, 'compra_directa'), (11, 1, 'Archivero', 1, 'compra_directa');
      INSERT INTO "purchaseRequests" (id, "requestNumber", "materialRequestId", "projectId", "createdById", "purchaseType")
        VALUES (1, 'SC-QA', 1, 1, 1, 'compra_directa');
      INSERT INTO "purchaseRequestItems" (id, "purchaseRequestId", "materialRequestItemId", "itemName", quantity)
        VALUES (1, 1, 10, 'ACTIVO FIJO TEMPORAL', 2);
      INSERT INTO "supplyFlowRecords" ("requestId", "requestItemId", "flowType", "purchaseOrderNumber") VALUES
        (1, 10, 'compra_directa', 'SC-QA'), (1, 11, 'compra_directa', 'SC-QA');
      ALTER TABLE "requestItems" ADD CONSTRAINT qa_fail_second_release CHECK (id <> 11 OR "assignedFlow" IS NOT NULL);
    `);
      const [operator] = (await seed.query("SELECT * FROM users WHERE id = 1"))
        .rows;
      const caller = purchaseRequestsRouter.createCaller({
        user: operator,
        req: {},
        res: {},
      } as TrpcContext);
      const cancel = () =>
        caller.reject({ id: 1, reason: "Volver a tramitar por separado" });
      const readStatus = async () =>
        (
          await seed.query(`
      SELECT sc.status AS sc, item."assignedFlow" AS assignment, flow.status AS flow
      FROM "purchaseRequests" sc
      JOIN "supplyFlowRecords" flow ON flow."purchaseOrderNumber" = sc."requestNumber"
      JOIN "requestItems" item ON item.id = flow."requestItemId"
      WHERE sc.id = 1 ORDER BY item.id
    `)
        ).rows;

      await expect(cancel()).rejects.toMatchObject({
        cause: { cause: { constraint: "qa_fail_second_release" } },
      });
      const pending = {
        sc: "pendiente",
        assignment: "compra_directa",
        flow: "pendiente",
      };
      expect(await readStatus()).toEqual([pending, pending]);

      await seed.query(
        'ALTER TABLE "requestItems" DROP CONSTRAINT qa_fail_second_release'
      );
      await expect(cancel()).resolves.toEqual({ success: true });
      const cancelled = {
        sc: "anulada",
        assignment: null,
        flow: "cancelado",
      };
      expect(await readStatus()).toEqual([cancelled, cancelled]);
    }),
  60_000
);
