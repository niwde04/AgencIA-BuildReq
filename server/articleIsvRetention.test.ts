import { describe, expect, it } from "vitest";
import {
  articleRt15Amount,
  getArticleRt15Issue,
  requiresArticleRt15,
  isArticleRt15Retention,
} from "../shared/article-isv-retention";
import { assertInvoiceFiscalRetentions } from "./invoiceAccountingValidation";
import type { PurchaseOrderTaxBreakdownEntry } from "../shared/purchase-orders";

const rent = {
  id: 1,
  currentSapItemCode: "ALQUILER",
  appliesIsvRetention15: true,
  taxCode: "isv_15",
  taxAmount: "15.0000",
  subtotal: "100",
  allowsTaxWithholding: false,
};
const cement = {
  ...rent,
  id: 2,
  currentSapItemCode: "CEMENTO",
  appliesIsvRetention15: false,
  allowsTaxWithholding: true,
};
const rt15 = {
  invoiceItemId: 1,
  retentionCode: "RT15",
  percentage: "15.0000",
  baseAmount: "100",
  amount: "15",
};
const rentTax = (
  overrides: Partial<PurchaseOrderTaxBreakdownEntry>
): PurchaseOrderTaxBreakdownEntry => ({
  taxCode: "isv_15",
  taxType: "base",
  fiscalCategory: "gravado",
  amount: 15,
  ratePercent: 15,
  label: "ISV 15 %",
  shortLabel: "15 %",
  displayOrder: 1,
  baseAmount: 100,
  rate: 0.15,
  ...overrides,
});

describe("RT15 por artículo de factura", () => {
  it("calcula 15 % del subtotal con redondeo decimal exacto a cuatro posiciones", () => {
    expect(articleRt15Amount("1000.0000")).toBe(150);
    expect(articleRt15Amount("8.9370")).toBe(1.3406);
  });
  it("identifica el código de catálogo de RT15 y su tasa exacta", () => {
    expect(
      isArticleRt15Retention({
        taxCode: "rt15",
        ratePercent: "15.0000",
      })
    ).toBe(true);
    expect(
      isArticleRt15Retention({
        taxCode: "RT01",
        ratePercent: "15.0000",
      })
    ).toBe(false);
    expect(
      isArticleRt15Retention({
        taxCode: "RT15",
        ratePercent: "10.0000",
      })
    ).toBe(false);
  });

  it("exige una retención en cada línea marcada con ISV, independiente del permiso general", () => {
    expect(getArticleRt15Issue([rent, cement], [])).toContain("ALQUILER");
    expect(getArticleRt15Issue([rent, cement], [rt15])).toBeNull();
    expect(
      getArticleRt15Issue([rent], [{ ...rt15, baseAmount: "90" }])
    ).toContain("base");
    expect(getArticleRt15Issue([rent], [{ ...rt15, amount: "1" }])).toContain(
      "monto"
    );
    expect(
      getArticleRt15Issue([rent, cement], [{ ...rt15, invoiceItemId: 2 }])
    ).toContain("CEMENTO");
    expect(
      getArticleRt15Issue([rent], [{ ...rt15, invoiceItemId: null }])
    ).toContain("línea");
    expect(
      getArticleRt15Issue(
        [rent],
        [{ ...rt15, retentionCode: "RT01", percentage: "1" }]
      )
    ).toContain("ALQUILER");
    expect(getArticleRt15Issue([rent], [rt15, rt15])).toContain("duplicada");
    expect(
      getArticleRt15Issue([rent], [{ ...rt15, percentage: "1" }])
    ).toContain("tasa");
    expect(
      getArticleRt15Issue(
        [rent, { ...rent, id: 3, currentSapItemCode: "FLETE" }],
        []
      )
    ).toMatch(/ALQUILER.*FLETE/);
  });

  it("usa el ISV efectivamente causado y excluye adicionales, líneas exentas y exoneradas", () => {
    expect(
      requiresArticleRt15({
        ...rent,
        taxCode: "exe",
        taxBreakdown: [rentTax({})],
      })
    ).toBe(true);
    for (const entry of [
      rentTax({ taxType: "additional" }),
      rentTax({ fiscalCategory: "exento" }),
      rentTax({ fiscalCategory: "exonerado" }),
      rentTax({ amount: 0 }),
    ]) {
      expect(requiresArticleRt15({ ...rent, taxBreakdown: [entry] })).toBe(
        false
      );
    }
    expect(requiresArticleRt15({ ...rent, taxCode: "exe" })).toBe(false);
    expect(requiresArticleRt15({ ...rent, taxAmount: "0" })).toBe(false);
  });

  it("respeta la clasificación histórica al revisar facturas anteriores a la migración", () => {
    expect(
      getArticleRt15Issue(
        [{ ...rent, appliesIsvRetention15: null }],
        [{ ...rt15, invoiceItemId: null }]
      )
    ).toBeNull();
  });

  it("valida las reglas de renta y de ISV por separado al avanzar en el flujo de contabilidad", () => {
    const check = (
      policy: "manual" | "none",
      rows: {
        invoiceItemId: number;
        retentionCode: string;
        percentage: string;
      }[],
      validCpc = false
    ) =>
      assertInvoiceFiscalRetentions({
        items: [
          { ...rent, subtotal: "100" },
          { ...cement, subtotal: "100" },
        ],
        invoice: { isFiscalDocument: true, documentDate: new Date() },
        retentions: rows,
        retentionPolicy: policy,
        accountPaymentCertificate: validCpc ? { status: "vigente" } : null,
      } as unknown as Parameters<typeof assertInvoiceFiscalRetentions>[0]);
    for (const policy of ["manual", "none"] as const)
      expect(() => check(policy, [])).toThrow("ALQUILER");
    expect(() => check("manual", [rt15])).toThrow("RT01");
    expect(() => check("none", [rt15], true)).not.toThrow();
    expect(() => check("none", [rt15])).not.toThrow();
    expect(() =>
      check("manual", [
        rt15,
        { invoiceItemId: 2, retentionCode: "RT01", percentage: "1" },
      ])
    ).not.toThrow();
  });
});
