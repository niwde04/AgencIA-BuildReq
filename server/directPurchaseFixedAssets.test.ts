import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";
import * as db from "./db";

function createContext(overrides: Record<string, unknown>) {
  const user = {
    id: 3,
    openId: "direct-purchase-fixed-assets-test",
    email: "compras@example.com",
    name: "Usuario Test",
    loginMethod: "test",
    role: "user",
    isActive: true,
    buildreqRole: "jefe_bodega_central",
    assignedProjectId: null,
    mustChangePassword: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
    ...overrides,
  } as Record<string, unknown>;
  user.assignedProjectIds = user.assignedProjectId
    ? [user.assignedProjectId]
    : [];
  user.assignedProjects = [];

  return {
    user,
    req: { protocol: "https", headers: {} },
    res: { clearCookie: vi.fn() },
  } as unknown as TrpcContext;
}

const warehouseChiefContext = () => createContext({});
const projectAdminContext = () =>
  createContext({
    id: 5,
    buildreqRole: "administrador_proyecto",
    assignedProjectId: 1,
  });

beforeEach(() => {
  vi.spyOn(db, "withProcurementTransaction").mockImplementation(run => run());
});

afterEach(() => vi.restoreAllMocks());

function mockDirectPurchaseDependencies(items: any[]) {
  vi.spyOn(db, "getMaterialRequestById").mockResolvedValue({
    request: {
      id: 9,
      projectId: 1,
      requestType: "bienes",
      approvalStatus: "aprobada",
      neededBy: new Date("2026-12-20"),
    },
    items,
  } as any);
  vi.spyOn(db, "getActiveSupplyFlowForRequestItem").mockResolvedValue(
    undefined
  );
  vi.spyOn(db, "updateRequestItem").mockResolvedValue({ success: true });
  vi.spyOn(db, "createSupplyFlowRecord").mockResolvedValue({ id: 901 } as any);
  vi.spyOn(db, "syncMaterialRequestFulfillmentStatus").mockResolvedValue({
    changed: true,
    status: "en_proceso",
  });
  return vi
    .spyOn(db, "createPurchaseRequest")
    .mockResolvedValue({ id: 601, requestNumber: "SC-010-00000473" } as any);
}

const subprojectTarget = { targetType: "subproyecto", subProjectId: 5 };

describe("supplyFlows.createDirectPurchaseBatch with ACTIVO FIJO TEMPORAL", () => {
  it("keeps each temporary fixed asset in its own purchase request line", async () => {
    const createPurchaseRequestSpy = mockDirectPurchaseDependencies([
      {
        id: 21,
        itemName: "PANTALLA LED PARA PC DE 27\" CURB",
        sapItemCode: "ACTIVO FIJO TEMPORAL",
        sapItemDescription: "ACTIVO FIJO TEMPORAL",
        quantity: "1.00",
        unit: "und",
        approvalStatus: "aprobada",
        ...subprojectTarget,
      },
      {
        id: 22,
        itemName: "ARCHIVO 3 GAV ECONOFFICE NEGRO",
        sapItemCode: "ACTIVO FIJO TEMPORAL",
        sapItemDescription: "ACTIVO FIJO TEMPORAL",
        quantity: "1.00",
        unit: "und",
        approvalStatus: "aprobada",
        ...subprojectTarget,
      },
    ]);
    const caller = appRouter.createCaller(warehouseChiefContext());

    await expect(
      caller.supplyFlows.createDirectPurchaseBatch({
        items: [
          { requestId: 9, requestItemId: 21, quantity: "1.00" },
          { requestId: 9, requestItemId: 22, quantity: "1.00" },
        ],
      })
    ).resolves.toMatchObject({ success: true, processedItems: 2 });

    expect(createPurchaseRequestSpy).toHaveBeenCalledTimes(1);
    const lines = createPurchaseRequestSpy.mock.calls[0]?.[1] ?? [];
    expect(lines).toHaveLength(2);
    expect(lines).toEqual([
      expect.objectContaining({
        materialRequestItemId: 21,
        currentSapItemCode: "ACTIVO FIJO TEMPORAL",
        quantity: "1.00",
      }),
      expect.objectContaining({
        materialRequestItemId: 22,
        currentSapItemCode: "ACTIVO FIJO TEMPORAL",
        quantity: "1.00",
      }),
    ]);
  });

  it("still merges a regular SAP code repeated in the same destination", async () => {
    const createPurchaseRequestSpy = mockDirectPurchaseDependencies([
      {
        id: 31,
        itemName: "MOUSE INALAMBRICO",
        sapItemCode: "110100155",
        sapItemDescription: "MOUSE INALAMBRICO NEGRO VERTICAL",
        quantity: "1.00",
        unit: "und",
        approvalStatus: "aprobada",
        ...subprojectTarget,
      },
      {
        id: 32,
        itemName: "MOUSE INALAMBRICO ERGONOMICO",
        sapItemCode: "110100155",
        sapItemDescription: "MOUSE INALAMBRICO NEGRO VERTICAL",
        quantity: "2.00",
        unit: "und",
        approvalStatus: "aprobada",
        ...subprojectTarget,
      },
    ]);
    const caller = appRouter.createCaller(warehouseChiefContext());

    await caller.supplyFlows.createDirectPurchaseBatch({
      items: [
        { requestId: 9, requestItemId: 31, quantity: "1.00" },
        { requestId: 9, requestItemId: 32, quantity: "2.00" },
      ],
    });

    const lines = createPurchaseRequestSpy.mock.calls[0]?.[1] ?? [];
    expect(lines).toEqual([
      expect.objectContaining({
        materialRequestItemId: 31,
        currentSapItemCode: "110100155",
        quantity: "3.00",
      }),
    ]);
  });
});

describe("purchaseRequests.reject on a direct purchase", () => {
  it("also releases requisition lines merged into another line of the SC", async () => {
    vi.spyOn(db, "getPurchaseRequestById").mockResolvedValue({
      purchaseRequest: {
        id: 473,
        projectId: 1,
        status: "pendiente",
        requestNumber: "SC-010-00000473",
        purchaseType: "compra_directa",
      },
      items: [
        {
          id: 701,
          materialRequestItemId: 21,
          itemName: "ACTIVO FIJO TEMPORAL",
        },
      ],
    } as any);
    vi.spyOn(db, "cancelPurchaseRequest").mockResolvedValue({ success: true });
    const listFlowsSpy = vi
      .spyOn(db, "listDirectPurchaseFlowItemsByOrder")
      .mockResolvedValue([
        { flow: { id: 801 }, item: { id: 21 } },
        { flow: { id: 802 }, item: { id: 22 } },
      ] as any);
    vi.spyOn(db, "getRequestItemById").mockImplementation(
      async (id: number) =>
        ({
          id,
          requestId: 9,
          assignedFlow: "compra_directa",
        }) as any
    );
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true });
    vi.spyOn(db, "getActiveSupplyFlowForRequestItem").mockImplementation(
      async ({ requestItemId }: { requestItemId: number }) =>
        ({ id: requestItemId === 21 ? 801 : 802 }) as any
    );
    const updateSupplyFlowRecordSpy = vi
      .spyOn(db, "updateSupplyFlowRecord")
      .mockResolvedValue({ success: true } as any);
    vi.spyOn(db, "syncMaterialRequestFulfillmentStatus").mockResolvedValue({
      status: "en_espera",
    } as any);

    const caller = appRouter.createCaller(projectAdminContext());
    await expect(
      caller.purchaseRequests.reject({
        id: 473,
        reason: "Se fusionaron activos fijos distintos",
      })
    ).resolves.toEqual({ success: true });

    expect(listFlowsSpy).toHaveBeenCalledWith({
      purchaseOrderNumber: "SC-010-00000473",
    });
    expect(updateRequestItemSpy).toHaveBeenCalledTimes(2);
    expect(updateRequestItemSpy).toHaveBeenCalledWith(21, {
      assignedFlow: null,
      status: "pendiente",
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(22, {
      assignedFlow: null,
      status: "pendiente",
    });
    expect(updateSupplyFlowRecordSpy).toHaveBeenCalledWith(802, {
      status: "cancelado",
      notes: "Flujo cancelado por anular la solicitud SC-010-00000473",
    });
  });
});
