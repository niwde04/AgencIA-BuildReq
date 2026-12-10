import { describe, expect, it } from "vitest";
import {
  calculateConsumptionDistribution,
  calculateForeignPurchaseCost,
  type ForeignCostLine,
} from "../shared/foreign-purchase-cost";

function line(lineId: number, price: string): ForeignCostLine {
  return {
    lineId,
    orderId: lineId,
    unitPrice: price,
    exchangeRate: "27.0405",
    allocations: [
      { projectId: 1, quantity: "50" },
      { projectId: 2, quantity: "50" },
    ],
  };
}

describe("Costos de nacionalización por documento y proyecto", () => {
  it("concilia el embarque de referencia y sus centavos por proyecto", () => {
    const result = calculateForeignPurchaseCost(
      [line(2, "200"), line(1, "100")],
      [{ amountHnl: "50000.00" }, { amountHnl: "15000.00" }]
    );
    expect([result.baseHnl, result.chargesHnl, result.totalHnl]).toEqual([
      "811215.00",
      "65000.00",
      "876215.00",
    ]);
    expect(result.lines.map(l => l.unitCostHnl)).toEqual([
      "2920.71670000",
      "5841.43330000",
    ]);
    expect(result.lines.map(l => l.allocations.map(p => p.totalHnl))).toEqual([
      ["146035.84", "146035.83"],
      ["292071.67", "292071.66"],
    ]);
  });
  it("aplica un cargo solo a su orden y conserva ceros y medios centavos", () => {
    const material = {
      ...line(7, "1.00500000"),
      exchangeRate: "1",
      allocations: [{ projectId: 2, quantity: "1" }],
    };
    const free = {
      ...line(9, "0"),
      allocations: [{ projectId: 2, quantity: "1" }],
    };
    const r = calculateForeignPurchaseCost(
      [free, material],
      [{ orderId: 7, amountHnl: "0.01" }]
    );
    expect(r.lines.map(l => l.totalHnl)).toEqual(["1.02", "0.00"]);
    expect(() =>
      calculateForeignPurchaseCost([free], [{ amountHnl: "0.01" }])
    ).toThrow(/base/);
  });
  it("rechaza duplicados, fracciones de centavo y cargos de otra orden", () => {
    const material = line(1, "50");
    expect(() =>
      calculateForeignPurchaseCost([material, material], [])
    ).toThrow(/duplicada/);
    expect(() =>
      calculateForeignPurchaseCost([material], [{ amountHnl: "1.003" }])
    ).toThrow(/decimal/);
    expect(() =>
      calculateForeignPurchaseCost([material], [{ amountHnl: "1", orderId: 2 }])
    ).toThrow(/fuera/);
  });
});

describe("Redistribución del costo según el consumo real", () => {
  it("permite cambiar de proyectos sin perder centavos ni depender del orden de captura", () => {
    const distribution = calculateConsumptionDistribution(
      "93.01",
      "11",
      "percentage",
      [
        { projectId: 7, value: "50.0000" },
        { projectId: 2, value: "50" },
      ]
    );
    expect(distribution.allocations).toEqual([
      { projectId: 2, value: "50.0000", totalHnl: "46.51" },
      { projectId: 7, value: "50.0000", totalHnl: "46.50" },
    ]);
  });
  it("reparte por unidades fraccionarias y conserva un costo cero", () => {
    const parts = [
      { projectId: 3, value: "0.1001" },
      { projectId: 8, value: "0.8999" },
    ];
    expect(
      calculateConsumptionDistribution(
        "10.00",
        "1",
        "quantity",
        parts
      ).allocations.map(p => p.totalHnl)
    ).toEqual(["1.00", "9.00"]);
    expect(
      calculateConsumptionDistribution(
        "0.00",
        "1",
        "quantity",
        parts
      ).allocations.map(p => p.totalHnl)
    ).toEqual(["0.00", "0.00"]);
  });
  it("exige el total físico o el 100 %, sin filas duplicadas, vacías ni cero", () => {
    const half = { projectId: 2, value: "50" };
    expect(() =>
      calculateConsumptionDistribution("50", "51", "quantity", [half])
    ).toThrow(/cantidad recibida/);
    expect(() =>
      calculateConsumptionDistribution("50", "50", "percentage", [half])
    ).toThrow(/100 %/);
    expect(() =>
      calculateConsumptionDistribution("50", "50", "percentage", [half, half])
    ).toThrow(/repite/);
    expect(() =>
      calculateConsumptionDistribution("50", "50", "percentage", [])
    ).toThrow(/al menos/);
    expect(() =>
      calculateConsumptionDistribution("50", "50", "quantity", [
        { ...half, value: "0" },
      ])
    ).toThrow(/mayor que cero/);
  });
});
