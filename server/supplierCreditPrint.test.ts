import { describe, expect, it } from "vitest";
import { buildFinancialNotePrintHtml } from "../client/src/lib/financial-note-print";

describe("impresión de la nota sobre una factura pagada", () => {
  const detail = {
    note: {
      type: "credit",
      currency: "HNL",
      origin: "supplier_return",
      status: "registrada",
      supplierCreditEnabled: true,
      total: "115.0000",
      originAppliedAmount: "0.0000",
    },
    allocations: [
      {
        invoiceDocumentNumber: "FT-ORIGEN",
        invoiceNumber: "FISCAL",
        amount: "115.0000",
      },
    ],
    lines: [],
    events: [],
  };
  it("identifica el origen y muestra el importe efectivamente aplicado y el saldo posterior", () => {
    const html = buildFinancialNotePrintHtml({
      ...detail,
      credit: {
        issued: "115.0000",
        applied: "25.0000",
        refunded: "0.0000",
        reserved: "0.0000",
        available: "90.0000",
        movements: [
          {
            kind: "application",
            status: "confirmed",
            invoiceDocumentNumber: "FT-DESTINO",
            projectName: "Proyecto B",
            amount: "25.0000",
            reference: null,
          },
        ],
      },
    });
    expect(html).toContain("<h2>Factura de origen</h2>");
    expect(html).toMatch(
      /FT-ORIGEN<\/td><td>FISCAL<\/td><td class="amount">HNL 0\.00/
    );
    expect(html).toMatch(/Disponible<\/th><td class="amount">HNL 90\.00/);
    expect(html).toContain("FT-DESTINO");
    expect(html).toContain("Proyecto B");
  });
  it("identifica una aplicación pendiente cuando la nota está en revisión", () => {
    const html = buildFinancialNotePrintHtml({
      ...detail,
      note: { ...detail.note, status: "revisada", originAppliedAmount: null },
    });
    expect(html).toMatch(/FT-ORIGEN<\/td><td>FISCAL<\/td><td class="amount">—/);
  });
});
