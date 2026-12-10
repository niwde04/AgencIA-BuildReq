import { afterEach, describe, expect, it, vi } from "vitest";
import { TEMPORARY_FIXED_ASSET_SAP_NAME } from "@shared/material-requests";
import type { TrpcContext } from "./_core/context";
import * as db from "./db";
import { appRouter } from "./routers";

const assetCode = TEMPORARY_FIXED_ASSET_SAP_NAME;
const table = (id: number, code: string) => ({
  materialRequestItemId: id,
  originalSapItemCode: code,
  currentSapItemCode: code,
  itemName: code,
});

function prepareDeletion({
  remainingLines,
  sapCode = assetCode,
  convertedQuantity = "0.00",
}: {
  remainingLines: ReturnType<typeof table>[];
  sapCode?: string;
  convertedQuantity?: string;
}) {
  const orderNumber = "CD-010-00000010";
  const caller = appRouter.createCaller({
    user: {
      id: 4,
      role: "admin",
      isActive: true,
      buildreqRole: "administracion_central",
    },
    req: { headers: {} },
    res: {},
  } as unknown as TrpcContext);
  vi.spyOn(db, "withProcurementTransaction").mockImplementation(operation =>
    operation()
  );
  vi.spyOn(db, "getPurchaseOrderItemById").mockResolvedValue({
    item: {
      ...table(21, sapCode),
      purchaseRequestItemId: 301,
      purchaseOrderId: 10,
      itemName: sapCode,
      quantity: "1.00",
      receivedQuantity: "0.00",
    },
    purchaseOrder: {
      id: 10,
      classification: "cd",
      status: "borrador",
      projectId: 1,
      orderNumber,
    },
  } as NonNullable<Awaited<ReturnType<typeof db.getPurchaseOrderItemById>>>);
  vi.spyOn(db, "deletePurchaseOrderItem").mockResolvedValue({ success: true });
  vi.spyOn(db, "countPurchaseOrderItems").mockResolvedValue(
    remainingLines.length
  );
  vi.spyOn(db, "listPurchaseOrderLineSources").mockResolvedValue(
    remainingLines
  );
  vi.spyOn(db, "adjustPurchaseRequestItemConvertedQuantity").mockResolvedValue({
    materialRequestItemId: 21,
    purchaseRequestId: 11,
    convertedQuantity,
  } as Awaited<
    ReturnType<typeof db.adjustPurchaseRequestItemConvertedQuantity>
  >);
  vi.spyOn(db, "findOrderForConvertedRequestItem").mockResolvedValue({
    orderNumber: "OC-010-00000029",
  });
  vi.spyOn(db, "syncPurchaseRequestConversionStatus").mockResolvedValue(
    {} as Awaited<ReturnType<typeof db.syncPurchaseRequestConversionStatus>>
  );

  const listFlows = vi
    .spyOn(db, "listDirectPurchaseFlowItemsByOrder")
    .mockImplementation(async filter => {
      if (filter.purchaseOrderNumber !== orderNumber) return [];
      return [21, 22]
        .filter(
          id =>
            (!filter.requestItemIds || filter.requestItemIds.includes(id)) &&
            (!filter.sapItemCode || filter.sapItemCode === sapCode)
        )
        .map(id => ({ item: { id }, flow: { id: id + 100 } })) as Awaited<
        ReturnType<typeof db.listDirectPurchaseFlowItemsByOrder>
      >;
    });
  vi.spyOn(db, "getRequestItemById").mockImplementation(
    async id =>
      ({
        id,
        requestId: 5,
        assignedFlow: "compra_directa",
      }) as NonNullable<Awaited<ReturnType<typeof db.getRequestItemById>>>
  );
  vi.spyOn(db, "getActiveSupplyFlowForRequestItem").mockImplementation(
    async ({ requestItemId }) =>
      ({
        id: requestItemId + 100,
      }) as NonNullable<
        Awaited<ReturnType<typeof db.getActiveSupplyFlowForRequestItem>>
      >
  );
  const released = vi
    .spyOn(db, "updateRequestItem")
    .mockResolvedValue({ success: true });
  const cancelled = vi
    .spyOn(db, "updateSupplyFlowRecord")
    .mockResolvedValue({ success: true });
  vi.spyOn(db, "syncMaterialRequestFulfillmentStatus").mockResolvedValue(
    {} as Awaited<ReturnType<typeof db.syncMaterialRequestFulfillmentStatus>>
  );
  vi.spyOn(db, "updatePurchaseOrder").mockResolvedValue({ success: true });
  return {
    remove: () =>
      caller.purchaseOrders.deleteItem({ purchaseOrderItemId: 401 }),
    released,
    cancelled,
    listFlows,
  };
}

describe("deleting one direct purchase order line", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps the other temporary asset committed when both share their SAP code", async () => {
    const { remove, released, cancelled } = prepareDeletion({
      remainingLines: [table(22, assetCode)],
    });
    await expect(remove()).resolves.toEqual({
      success: true,
      orderCancelled: false,
    });
    expect(released.mock.calls.map(([id]) => id)).toEqual([21]);
    expect(cancelled.mock.calls.map(([id]) => id)).toEqual([121]);
  });

  it("keeps the flow when another line in the order still needs the same requisition item", async () => {
    const { remove, released } = prepareDeletion({
      remainingLines: [table(21, assetCode)],
    });
    await remove();
    expect(released).not.toHaveBeenCalled();
  });

  it("moves the affected flow to the surviving order when the source was partially converted", async () => {
    const { remove, released, cancelled } = prepareDeletion({
      remainingLines: [],
      convertedQuantity: "1.00",
    });
    await expect(remove()).resolves.toEqual({
      success: true,
      orderCancelled: true,
    });
    expect(released).not.toHaveBeenCalled();
    expect(cancelled.mock.calls).toEqual([
      [121, { purchaseOrderNumber: "OC-010-00000029" }],
    ]);
  });

  it.each([assetCode, "110100155"])(
    "releases all sources of a legacy consolidated line with code %s",
    async sapCode => {
      const { remove, released } = prepareDeletion({
        sapCode,
        remainingLines: [table(23, "OTHER")],
      });
      await remove();
      expect(released.mock.calls.map(([id]) => id)).toEqual([21, 22]);
    }
  );
});
