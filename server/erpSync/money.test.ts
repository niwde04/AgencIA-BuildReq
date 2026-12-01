import { describe, expect, it } from "vitest";
import { formatCents, normalizePercentage, toTenThousandths } from "./money";

describe("toTenThousandths", () => {
  it("convierte decimales de hasta 4 cifras", () => {
    expect(toTenThousandths("1150.0000")).toBe(11500000n);
    expect(toTenThousandths("1150.5")).toBe(11505000n);
    expect(toTenThousandths("-3.1234")).toBe(-31234n);
    expect(toTenThousandths("0")).toBe(0n);
    expect(toTenThousandths(" 12 ")).toBe(120000n);
  });
  it("rechaza valores inválidos", () => {
    for (const bad of ["", "abc", "1.23456", "1,5", "1e3", ".", "--1", "1.2.3"]) {
      expect(() => toTenThousandths(bad)).toThrow(`Monto inválido: ${bad}`);
    }
  });
});

describe("formatCents", () => {
  it("redondea mitad lejos de cero a dos decimales", () => {
    expect(formatCents(11505000n)).toBe("1150.50");
    expect(formatCents(125n)).toBe("0.01");
    expect(formatCents(124n)).toBe("0.01");
    expect(formatCents(150n)).toBe("0.02");
    expect(formatCents(49n)).toBe("0.00");
    expect(formatCents(50n)).toBe("0.01");
    expect(formatCents(-50n)).toBe("-0.01");
    expect(formatCents(-125n)).toBe("-0.01");
    expect(formatCents(-49n)).toBe("0.00");
    expect(formatCents(0n)).toBe("0.00");
    expect(formatCents(1234567895n)).toBe("123456.79");
  });
});

describe("normalizePercentage", () => {
  it("quita ceros sobrantes", () => {
    expect(normalizePercentage("1.0000")).toBe("1");
    expect(normalizePercentage("12.5000")).toBe("12.5");
    expect(normalizePercentage("0.2500")).toBe("0.25");
    expect(normalizePercentage("15")).toBe("15");
  });
  it("rechaza inválidos", () => {
    expect(() => normalizePercentage("x")).toThrow();
  });
});
