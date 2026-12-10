import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";
import * as db from "./db";
import {
  findOtherItemsWithSapCode,
  getRequesterItemNameForTemporaryFixedAsset,
  isTemporaryFixedAssetSapArticle,
} from "../shared/material-requests";

function createWarehouseChiefContext() {
  return {
    user: {
      id: 3,
      openId: "sap-duplicates-test",
      email: "bodega@example.com",
      name: "Jefe Bodega Test",
      loginMethod: "test",
      role: "user",
      isActive: true,
      buildreqRole: "jefe_bodega_central",
      assignedProjectId: null,
      assignedProjectIds: [],
      assignedProjects: [],
      mustChangePassword: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    },
    req: { protocol: "https", headers: {} },
    res: { clearCookie: vi.fn() },
  } as unknown as TrpcContext;
}

const requestItems = [
  {
    id: 10,
    itemName: "PANTALLA LED PARA PC DE 27\" CURB",
    quantity: "2.00",
    unit: "und",
    sapItemCode: "ACTIVO FIJO TEMPORAL",
    sapItemDescription: "ACTIVO FIJO TEMPORAL",
  },
  {
    id: 11,
    itemName: "BREAKER 1 POLO 60A 0180",
    quantity: "2.00",
    unit: "und",
    sapItemCode: "050500180",
    sapItemDescription: "BREAKER 1 POLO 60A",
  },
  {
    id: 12,
    itemName: "ARCHIVO 3 GAV ECONOFFICE NEGRO",
    quantity: "1.00",
    unit: "und",
    sapItemCode: null,
    sapItemDescription: null,
  },
];

describe("requested names of temporary fixed assets", () => {
  it("keeps the original name of each asset sharing a placeholder", () => {
    const line = { itemName: "ACTIVO FIJO TEMPORAL" };
    const names = ["Pantalla", "Archivero"];
    expect(names.map(requestedItemName =>
      getRequesterItemNameForTemporaryFixedAsset({ ...line, requestedItemName })
    )).toEqual(names);
  });

  it.each([
    { originalSapItemCode: "activo  fijo temporal" },
    { sourceDescription: "ACTIVO FIJO TEMPORAL" },
    { catalogItem: { description: "ACTIVO FIJO TEMPORAL" } },
  ])("recognizes historical placeholder codes and descriptions", marker => {
    expect(getRequesterItemNameForTemporaryFixedAsset({
      ...marker,
      itemName: "Equipo general",
      requestedItemName: " Pantalla ",
    })).toBe("Pantalla");
  });

  it.each([
    { itemName: "Motor SAP", currentSapItemCode: "1001", requestedItemName: "Otro" },
    { itemName: "ACTIVO FIJO TEMPORAL", requestedItemName: null },
    { itemName: "Pantalla", originalSapItemCode: "ACTIVO FIJO TEMPORAL", requestedItemName: "activo fijo temporal" },
  ])("preserves the saved description when no specific asset name applies", line => {
    expect(getRequesterItemNameForTemporaryFixedAsset(line)).toBeNull();
  });
});

describe("findOtherItemsWithSapCode", () => {
  it("still flags a regular SAP code already used by another line", () => {
    expect(
      findOtherItemsWithSapCode(requestItems, 12, " 050500180 ").map(
        item => item.id
      )
    ).toEqual([11]);
  });

  it("ignores the temporary fixed asset placeholder code", () => {
    expect(
      findOtherItemsWithSapCode(requestItems, 12, "ACTIVO FIJO TEMPORAL")
    ).toEqual([]);
    expect(
      findOtherItemsWithSapCode(requestItems, 12, "  activo   fijo temporal ")
    ).toEqual([]);
  });

  it("ignores lines whose SAP description is the placeholder even with another code", () => {
    const items = [
      {
        id: 20,
        itemName: "PIZARRA DE CORCHO",
        sapItemCode: "AFT-001",
        sapItemDescription: "Activo Fijo Temporal",
      },
    ];

    expect(findOtherItemsWithSapCode(items, 21, "AFT-001")).toEqual([]);
  });

  it("recognizes the placeholder by code or by description", () => {
    expect(
      isTemporaryFixedAssetSapArticle({ sapItemCode: "ACTIVO FIJO TEMPORAL" })
    ).toBe(true);
    expect(
      isTemporaryFixedAssetSapArticle({
        sapItemCode: "AFT-001",
        sapItemDescription: "activo fijo temporal",
      })
    ).toBe(true);
    expect(
      isTemporaryFixedAssetSapArticle({
        sapItemCode: "110100155",
        sapItemDescription: "MOUSE INALAMBRICO NEGRO VERTICAL",
      })
    ).toBe(false);
  });
});

describe("requestItems.translateToSap with fixed assets", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("assigns ACTIVO FIJO TEMPORAL to a second line without asking for duplicate confirmation", async () => {
    const caller = appRouter.createCaller(createWarehouseChiefContext());
    vi.spyOn(db, "getRequestItemById").mockResolvedValue({
      id: 12,
      requestId: 9,
      itemName: "ARCHIVO 3 GAV ECONOFFICE NEGRO",
      sapItemCode: null,
      approvalStatus: "aprobada",
      deliveredQuantity: "0.00",
      dispatchedQuantity: "0.00",
    } as any);
    vi.spyOn(db, "getMaterialRequestById").mockResolvedValue({
      request: {
        id: 9,
        requestedById: 2,
        projectId: 1,
        requestType: "bienes",
        approvalStatus: "aprobada",
      },
      items: requestItems,
    } as any);
    vi.spyOn(db, "getSupplyFlowByRequestId").mockResolvedValue([] as any);
    const translateRequestItemToSapSpy = vi
      .spyOn(db, "translateRequestItemToSap")
      .mockResolvedValue({
        success: true,
        sapItemCode: "ACTIVO FIJO TEMPORAL",
        sapItemDescription: "ACTIVO FIJO TEMPORAL",
        unit: "und",
        tipoArticulo: 3,
        articleUnitUpdated: false,
      } as any);

    await expect(
      caller.requestItems.translateToSap({
        id: 12,
        sapItemCode: "ACTIVO FIJO TEMPORAL",
      })
    ).resolves.toMatchObject({
      success: true,
      sapItemCode: "ACTIVO FIJO TEMPORAL",
    });
    expect(translateRequestItemToSapSpy).toHaveBeenCalledTimes(1);
  });

  it("keeps asking for confirmation when a regular SAP code is repeated", async () => {
    const caller = appRouter.createCaller(createWarehouseChiefContext());
    vi.spyOn(db, "getRequestItemById").mockResolvedValue({
      id: 12,
      requestId: 9,
      itemName: "ARCHIVO 3 GAV ECONOFFICE NEGRO",
      sapItemCode: null,
      approvalStatus: "aprobada",
      deliveredQuantity: "0.00",
      dispatchedQuantity: "0.00",
    } as any);
    vi.spyOn(db, "getMaterialRequestById").mockResolvedValue({
      request: {
        id: 9,
        requestedById: 2,
        projectId: 1,
        requestType: "bienes",
        approvalStatus: "aprobada",
      },
      items: requestItems,
    } as any);
    vi.spyOn(db, "getSupplyFlowByRequestId").mockResolvedValue([] as any);
    const translateRequestItemToSapSpy = vi.spyOn(
      db,
      "translateRequestItemToSap"
    );

    await expect(
      caller.requestItems.translateToSap({
        id: 12,
        sapItemCode: "050500180",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(translateRequestItemToSapSpy).not.toHaveBeenCalled();
  });
});
