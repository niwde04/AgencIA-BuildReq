import { describe, expect, it } from "vitest";
import {
  foreignReceiptRows,
  foreignReceiptTotal,
  validateForeignReceipt,
} from "../client/src/lib/foreign-receipt-allocations";

const projects = new Map([
  [1, "Obra A"],
  [2, "Obra B"],
]);
const plan = [
  { projectId: 1, value: "12.5000", received: "5.1" },
  { projectId: 2, value: "8.60", received: "4.00" },
];

describe("recepción de compra extranjera por proyecto", () => {
  it("precarga el saldo de cada proyecto tras una recepción parcial", () => {
    const rows = foreignReceiptRows(plan, projects, "12");
    expect(rows.map(row => row.quantity)).toEqual(["7.4", "4.6"]);
    expect(foreignReceiptTotal(rows)).toBe("12");
    expect(validateForeignReceipt(rows, "12")).toBe("");
  });

  it("conserva un borrador parcial aunque omita un proyecto sin recepción", () => {
    const rows = foreignReceiptRows(plan, projects, "2", undefined, [
      { projectId: 2, quantity: "2" },
    ]);
    expect(rows.map(row => row.quantity)).toEqual(["0", "2"]);
    expect(validateForeignReceipt(rows, "2")).toBe("");
    const edited = foreignReceiptRows(plan, projects, "0.3", {
      1: "0.1",
      2: "0.2",
    });
    expect(foreignReceiptTotal(edited)).toBe("0.3");
    expect(validateForeignReceipt(edited, "0.3")).toBe("");
  });

  it("avisa cuando excede el saldo del proyecto o la suma no coincide", () => {
    let rows = foreignReceiptRows(plan, projects, "3.15", { 1: "3.14", 2: "" });
    expect(validateForeignReceipt(rows, "3.15")).toContain("suma por proyecto");
    rows = foreignReceiptRows(plan, projects, "4.61", { 1: "", 2: "4.61" });
    expect(validateForeignReceipt(rows, "4.61")).toContain("Obra B");
  });

  it("rechaza cantidad negativa y decimales que la recepción no puede almacenar", () => {
    for (const quantity of ["-1", ".015", "abc"]) {
      const rows = foreignReceiptRows(plan, projects, "0", {
        1: quantity,
        2: "",
      });
      expect(validateForeignReceipt(rows, "0")).toContain("dos decimales");
      expect(foreignReceiptTotal(rows)).toBeUndefined();
    }
    expect(foreignReceiptTotal([{ quantity: "1.0100" }])).toBe("1.01");
  });
});
