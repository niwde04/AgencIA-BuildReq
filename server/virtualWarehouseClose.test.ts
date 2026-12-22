import { describe, expect, it } from "vitest";
import { calculateConsumptionDistribution } from "../shared/foreign-purchase-cost";
import {
  closeApproveInput,
  closeKeyInput,
  closePeriodRange,
  closeReopenInput,
  closeSaveInput,
  closeTotalsByProject,
  CLOSE_SOURCE_TYPES,
  INVALID_PERIOD,
} from "../shared/virtual-warehouse-close";

describe("closePeriodRange", () => {
  it("mide el mes en hora de Honduras (UTC-6)", () => {
    expect(closePeriodRange("2026-12")).toEqual({
      start: "2026-12-01T06:00:00.000Z",
      end: "2027-01-01T06:00:00.000Z",
    });
    expect(closePeriodRange("2026-02")).toEqual({
      start: "2026-02-01T06:00:00.000Z",
      end: "2026-03-01T06:00:00.000Z",
    });
  });

  it.each(["2026-13", "2026-1", "26-12", "2026-00", "diciembre", ""])(
    "rechaza el mes %s",
    period => {
      expect(() => closePeriodRange(period)).toThrow(INVALID_PERIOD);
    }
  );
});

describe("closeTotalsByProject", () => {
  // EMB-012: Norte recibió 4 llantas y 4 vidrios (L 1,300.00 cada línea).
  // Según el consumo, las llantas se reparten 2 y 2 con Este y el vidrio 75 % / 25 % con Sur.
  const norte = 7;
  const sur = 9;
  const este = 11;
  const projects = [
    { id: norte, name: "Norte" },
    { id: sur, name: "Sur" },
    { id: este, name: "Este" },
  ];
  const plannedLine = calculateConsumptionDistribution("1300.00", "4", "quantity", [
    { projectId: norte, value: "4" },
  ]);
  const lines = [
    {
      planned: plannedLine,
      consumption: calculateConsumptionDistribution("1300.00", "4", "quantity", [
        { projectId: norte, value: "2" },
        { projectId: este, value: "2" },
      ]),
    },
    {
      planned: plannedLine,
      consumption: calculateConsumptionDistribution("1300.00", "4", "percentage", [
        { projectId: norte, value: "75" },
        { projectId: sur, value: "25" },
      ]),
    },
  ];

  it("compara planificado y consumo por proyecto, ordenado por nombre", () => {
    expect(closeTotalsByProject(lines, projects)).toEqual({
      byProject: [
        {
          projectId: este,
          projectName: "Este",
          plannedHnl: "0.00",
          consumptionHnl: "650.00",
          differenceHnl: "650.00",
        },
        {
          projectId: norte,
          projectName: "Norte",
          plannedHnl: "2600.00",
          consumptionHnl: "1625.00",
          differenceHnl: "-975.00",
        },
        {
          projectId: sur,
          projectName: "Sur",
          plannedHnl: "0.00",
          consumptionHnl: "325.00",
          differenceHnl: "325.00",
        },
      ],
      plannedHnl: "2600.00",
      consumptionHnl: "2600.00",
    });
  });

  it("nombra un proyecto desconocido por su número", () => {
    const result = closeTotalsByProject([lines[0]], [{ id: norte, name: "Norte" }]);
    expect(result.byProject.map(p => p.projectName)).toEqual(["Norte", "Proyecto 11"]);
  });

  it("devuelve ceros sin líneas", () => {
    expect(closeTotalsByProject([], projects)).toEqual({
      byProject: [],
      plannedHnl: "0.00",
      consumptionHnl: "0.00",
    });
  });
});

describe("validación del cierre", () => {
  const key = { period: "2026-12", warehouseId: 1 };
  const line = {
    sourceType: "shipment_line" as const,
    sourceId: 77,
    mode: "quantity" as const,
    allocations: [
      { projectId: 7, value: "2" },
      { projectId: 11, value: "2" },
    ],
  };

  it.each([
    ["quantity", "113.47", true],
    ["quantity", "0.01", true],
    ["quantity", "0.00", false],
    ["quantity", "113.471", false],
    ["percentage", "33.3333", true],
    ["percentage", "33.33333", false],
  ])("valida la precisión de %s con el valor %s", (mode, value, valid) => {
    const result = closeSaveInput.safeParse({
      ...key,
      revision: 0,
      note: "Consumo del mes",
      lines: [{ ...line, mode, allocations: [{ projectId: 7, value }] }],
    });
    expect(result.success).toBe(valid);
  });

  it("acepta la bodega o el cierre de servicios sin bodega", () => {
    expect(closeKeyInput.safeParse(key).success).toBe(true);
    expect(closeKeyInput.safeParse({ ...key, warehouseId: null }).success).toBe(true);
    const bad = closeKeyInput.safeParse({ ...key, period: "2026-13" });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.message).toBe(INVALID_PERIOD);
  });

  it("exige el motivo y al menos una línea al guardar", () => {
    expect(
      closeSaveInput.safeParse({ ...key, revision: 0, note: "Reporte de diciembre", lines: [line] })
        .success
    ).toBe(true);
    const noNote = closeSaveInput.safeParse({ ...key, revision: 0, note: "  ", lines: [line] });
    expect(noNote.success).toBe(false);
    expect(noNote.error?.issues[0]?.message).toBe("Indique el motivo o el reporte de consumo.");
    expect(
      closeSaveInput.safeParse({ ...key, revision: 0, note: "x", lines: [] }).success
    ).toBe(false);
    expect(
      closeSaveInput.safeParse({
        ...key,
        revision: 0,
        note: "x",
        lines: [{ ...line, allocations: [{ projectId: 7, value: "0" }] }],
      }).success
    ).toBe(false);
    expect(
      closeSaveInput.safeParse({
        ...key,
        revision: 0,
        note: "x",
        lines: [{ ...line, sourceType: "invoice" }],
      }).success
    ).toBe(false);
  });

  it("aprueba con nota opcional y reabre solo con motivo", () => {
    expect(closeApproveInput.safeParse({ ...key, revision: 0, note: "" }).success).toBe(true);
    const noReason = closeReopenInput.safeParse({ ...key, revision: 2, note: " " });
    expect(noReason.success).toBe(false);
    expect(noReason.error?.issues[0]?.message).toBe("Indique el motivo para reabrir el cierre.");
    expect(
      closeReopenInput.safeParse({ ...key, revision: 2, note: "Faltó el reporte de Sur" }).success
    ).toBe(true);
  });

  it("conoce los tres orígenes", () => {
    expect(CLOSE_SOURCE_TYPES).toEqual([
      "shipment_line",
      "local_receipt_line",
      "service_invoice_line",
    ]);
  });
});
