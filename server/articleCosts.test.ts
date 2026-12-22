import { describe, expect, it } from "vitest";
import {
  ARTICLE_COST_ELIGIBLE_STATUSES,
  ARTICLE_COST_STATUSES,
  ARTICLE_COST_STATUS_LABELS,
  calculateArticleCostVariationPercent,
  canViewArticleCosts,
  getInitialArticleCostStatus,
  isArticleCostEligibleStatus,
} from "@shared/article-costs";

describe("article cost rules", () => {
  it("lists the four statuses with their visible labels", () => {
    expect([...ARTICLE_COST_STATUSES]).toEqual([
      "provisional",
      "pendiente_nacionalizar",
      "definitivo",
      "anulado",
    ]);
    expect(ARTICLE_COST_STATUS_LABELS).toEqual({
      provisional: "Provisional",
      pendiente_nacionalizar: "Pendiente de nacionalizar",
      definitivo: "Contabilizado",
      anulado: "Anulado",
    });
    expect([...ARTICLE_COST_ELIGIBLE_STATUSES]).toEqual([
      "provisional",
      "definitivo",
    ]);
  });

  it("only provisional and accounted costs count as last cost", () => {
    expect(isArticleCostEligibleStatus("provisional")).toBe(true);
    expect(isArticleCostEligibleStatus("definitivo")).toBe(true);
    expect(isArticleCostEligibleStatus("pendiente_nacionalizar")).toBe(false);
    expect(isArticleCostEligibleStatus("anulado")).toBe(false);
    expect(isArticleCostEligibleStatus("otro")).toBe(false);
    expect(isArticleCostEligibleStatus(null)).toBe(false);
    expect(isArticleCostEligibleStatus(undefined)).toBe(false);
  });

  it("foreign purchases wait for nationalization; everything else is provisional", () => {
    expect(getInitialArticleCostStatus("extranjera")).toBe(
      "pendiente_nacionalizar"
    );
    expect(getInitialArticleCostStatus("local")).toBe("provisional");
    expect(getInitialArticleCostStatus("compra_directa")).toBe("provisional");
    expect(getInitialArticleCostStatus(null)).toBe("provisional");
    expect(getInitialArticleCostStatus(undefined)).toBe("provisional");
  });

  it.each([
    ["2704.05", "2920.7167", "8.01"],
    ["2920.7167", "2704.05", "-7.42"],
    ["100", "100", "0.00"],
    [2500, 2750, "10.00"],
    ["0.35", "0.42", "20.00"],
    ["2500.00000000", "2400.00000000", "-4.00"],
  ])("variation from %s to %s is %s %%", (previous, current, expected) => {
    expect(calculateArticleCostVariationPercent(previous, current)).toBe(
      expected
    );
  });

  it.each([
    [null, "100"],
    ["100", null],
    [undefined, "100"],
    ["0", "100"],
    [0, 100],
    ["abc", "100"],
    ["100", "NaN"],
  ])(
    "variation without a usable reference (%s → %s) is null",
    (previous, current) => {
      expect(
        calculateArticleCostVariationPercent(previous as any, current as any)
      ).toBeNull();
    }
  );

  it.each([
    [{ role: "admin" }, true],
    [{ role: "user", buildreqRole: "administracion_central" }, true],
    [{ role: "user", buildreqRole: "jefe_bodega_central" }, true],
    [{ role: "user", buildreqRole: "administrador_proyecto" }, true],
    [{ role: "user", buildreqRole: "contable" }, true],
    [{ role: "user", buildreqRole: "financiero" }, true],
    [{ role: "user", buildreqRole: "gerente" }, true],
    [{ role: "user", buildreqRole: "superintendente" }, true],
    [{ role: "user", buildreqRole: "superintendente_aprobador" }, true],
    [{ role: "user", buildreqRole: "bodeguero_proyecto" }, false],
    [{ role: "user", buildreqRole: "ingeniero_residente" }, false],
    [{ role: "user", buildreqRole: "otro" }, false],
    [{ role: "user", buildreqRole: null }, false],
    [null, false],
    [undefined, false],
  ])("cost visibility for %j is %s", (user, expected) => {
    expect(canViewArticleCosts(user as any)).toBe(expected);
  });
});
