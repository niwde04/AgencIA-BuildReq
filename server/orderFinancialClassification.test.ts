import { describe, expect, it } from "vitest";
import { purchaseOrderDecisionError } from "./orderFinancialClassification";

describe("Errores al clasificar una orden", () => {
  it("expone el artículo y el problema de matriz devueltos por el disparador", () => {
    const message = "Diésel (línea 24): El nivel 4 requiere un nivel 2 válido.";
    const cause = Object.assign(new Error(message), {
      constraint: "purchase_line_financial_destination",
    });
    expect(
      purchaseOrderDecisionError(
        new Error("Failed query", { cause }),
        "Error de emisión"
      )
    ).toBe(message);
  });

  it("conserva los mensajes de negocio y oculta los detalles SQL ajenos a la validación", () => {
    expect(
      purchaseOrderDecisionError(
        new Error("La orden requiere aprobación."),
        "Error de emisión"
      )
    ).toBe("La orden requiere aprobación.");
    expect(
      purchaseOrderDecisionError(
        new Error("Failed query", { cause: new Error("database error") }),
        "Error de emisión"
      )
    ).toBe("Error de emisión");
  });
});
