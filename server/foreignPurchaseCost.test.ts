import { describe, expect, it } from "vitest";
import {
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
