import { describe, expect, it } from "vitest";
import {
  consolidateShipmentInvoices,
  formatExchangeRate,
  SUPPLIER_INVOICE_REQUIRED,
  type ChargeInvoiceInput,
  type SupplierInvoiceInput,
} from "../shared/foreign-shipment-invoices";
import { shipmentAction, shipmentInput } from "../shared/foreign-purchases";

const supplier = (
  overrides: Partial<SupplierInvoiceInput> = {}
): SupplierInvoiceInput => ({
  receiptId: 34,
  receiptNumber: "REC-0034",
  orderNumber: "OC-0029",
  reference: "INV-901",
  documentDate: "2026-12-10",
  currency: "USD",
  exchangeRate: "25",
  lines: [
    { quantity: "4", unitPrice: "12" },
    { quantity: "4", unitPrice: "12" },
  ],
  ...overrides,
});
const charge = (
  document: string,
  tagName: string,
  orderNumber: string | null = null
): ChargeInvoiceInput => ({
  document,
  tagName,
  orderNumber,
  amount: "115.00",
  recoverableTax: "15.00",
});

describe("consolidateShipmentInvoices", () => {
  it("consolida EMB-012: una factura del proveedor y dos de gastos", () => {
    const result = consolidateShipmentInvoices(
      [supplier()],
      [charge("FAC-902", "Flete"), charge("FAC-903", "Agente aduanero")]
    );
    expect(result.supplier).toHaveLength(1);
    expect(result.supplier[0]).toMatchObject({
      receiptId: 34,
      reference: "INV-901",
      documentDate: "2026-12-10",
      currency: "USD",
      exchangeRate: "25",
      amountCurrency: "96.00",
      amountHnl: "2400.00",
    });
    expect(result.supplier[0]).not.toHaveProperty("lines");
    expect(result.charges.map(c => [c.document, c.costHnl])).toEqual([
      ["FAC-902", "100.00"],
      ["FAC-903", "100.00"],
    ]);
    expect(result.totals).toEqual({
      merchandiseHnl: "2400.00",
      chargesHnl: "200.00",
      totalHnl: "2600.00",
    });
  });

  it("usa la tasa de cada factura cuando el embarque reúne varias", () => {
    const result = consolidateShipmentInvoices(
      [
        supplier({ lines: [{ quantity: "4", unitPrice: "12" }] }),
        supplier({
          receiptId: 35,
          receiptNumber: "REC-0035",
          orderNumber: "OC-0031",
          reference: "INV-915",
          documentDate: "2026-12-12",
          exchangeRate: "24.5",
          lines: [
            { quantity: "10", unitPrice: "3.30" },
            { quantity: "3", unitPrice: "1.114" },
          ],
        }),
      ],
      [
        charge("FAC-902", "Flete"),
        { ...charge("DUA-77", "Impuestos", "OC-0031"), recoverableTax: "0" },
      ]
    );
    expect(
      result.supplier.map(s => [s.reference, s.amountCurrency, s.amountHnl])
    ).toEqual([
      ["INV-901", "48.00", "1200.00"],
      // 10 × 3.30 × 24.5 = 808.50 y 3 × 1.114 × 24.5 = 81.879 → 81.88
      ["INV-915", "36.34", "890.38"],
    ]);
    expect(result.charges.map(c => [c.document, c.orderNumber, c.costHnl])).toEqual([
      ["FAC-902", null, "100.00"],
      ["DUA-77", "OC-0031", "115.00"],
    ]);
    expect(result.totals).toEqual({
      merchandiseHnl: "2090.38",
      chargesHnl: "215.00",
      totalHnl: "2305.38",
    });
  });

  it("acepta facturas en lempiras con tasa 1", () => {
    const result = consolidateShipmentInvoices(
      [
        supplier({
          currency: "HNL",
          exchangeRate: "1",
          lines: [{ quantity: "2", unitPrice: "150.50" }],
        }),
      ],
      []
    );
    expect(result.supplier[0].amountCurrency).toBe("301.00");
    expect(result.supplier[0].amountHnl).toBe("301.00");
    expect(result.totals).toEqual({
      merchandiseHnl: "301.00",
      chargesHnl: "0.00",
      totalHnl: "301.00",
    });
  });

  it.each([
    ["sin número", { reference: "   " }],
    ["con fecha inválida", { documentDate: "2026-13-01" }],
    ["con tasa cero", { exchangeRate: "0" }],
    ["sin tasa", { exchangeRate: "" }],
  ])("rechaza una factura del proveedor %s", (_name, overrides) => {
    expect(() => consolidateShipmentInvoices([supplier(overrides)], [])).toThrow(
      SUPPLIER_INVOICE_REQUIRED
    );
  });

  it("publica el mensaje acordado", () => {
    expect(SUPPLIER_INVOICE_REQUIRED).toBe(
      "Registre la factura del proveedor de cada recepción: número, fecha y tasa."
    );
  });
});

describe("validación del embarque", () => {
  const base = {
    reference: "EMB-012",
    receiptIds: [34],
    charges: [],
    invoices: [
      {
        receiptId: 34,
        reference: "INV-901",
        documentDate: "2026-12-10",
        exchangeRate: "25",
      },
    ],
  };

  it("pide las facturas y ya no tiene fuente de la tasa", () => {
    expect(shipmentInput.safeParse(base).success).toBe(true);
    const { invoices: _omit, ...withoutInvoices } = base;
    expect(shipmentInput.safeParse(withoutInvoices).success).toBe(false);
    expect("rateSource" in shipmentInput.shape).toBe(false);
  });

  it("rechaza una factura sin fecha válida o con tasa cero", () => {
    expect(
      shipmentInput.safeParse({
        ...base,
        invoices: [{ ...base.invoices[0], documentDate: "10/12/2026" }],
      }).success
    ).toBe(false);
    expect(
      shipmentInput.safeParse({
        ...base,
        invoices: [{ ...base.invoices[0], exchangeRate: "0" }],
      }).success
    ).toBe(false);
  });

  it("ya no admite la aprobación de Costos", () => {
    const action = { id: 12, revision: 2, note: "" };
    expect(shipmentAction.safeParse({ ...action, action: "approve" }).success).toBe(
      false
    );
    for (const name of ["submit", "return", "post"])
      expect(shipmentAction.safeParse({ ...action, action: name }).success).toBe(true);
  });
});

describe("formatExchangeRate", () => {
  it.each([
    ["25.00000000", "25.0000"],
    ["24.5", "24.5000"],
    ["24.50000000", "24.5000"],
    ["24.81234567", "24.81234567"],
    ["24.81230000", "24.8123"],
    ["1", "1.0000"],
    ["27.04050000", "27.0405"],
  ])("muestra %s como %s", (value, expected) => {
    expect(formatExchangeRate(value)).toBe(expected);
  });
});
