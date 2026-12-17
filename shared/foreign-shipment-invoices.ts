import { z } from "zod";
import { decimalUnits, netChargeHnl } from "./foreign-purchases";

export type SupplierInvoiceInput = {
  receiptId: number;
  receiptNumber: string;
  orderNumber: string;
  reference: string;
  documentDate: string;
  currency: "USD" | "HNL";
  exchangeRate: string;
  lines: { quantity: string; unitPrice: string }[];
};
export type ChargeInvoiceInput = {
  document: string;
  tagName: string;
  orderNumber: string | null;
  amount: string;
  recoverableTax: string;
};
export type ConsolidatedShipmentInvoices = {
  supplier: (Omit<SupplierInvoiceInput, "lines"> & {
    amountCurrency: string;
    amountHnl: string;
  })[];
  charges: (ChargeInvoiceInput & { costHnl: string })[];
  totals: { merchandiseHnl: string; chargesHnl: string; totalHnl: string };
};
export const SUPPLIER_INVOICE_REQUIRED =
  "Registre la factura del proveedor de cada recepción: número, fecha y tasa.";

export function formatExchangeRate(value: string): string {
  const [integer, fraction = ""] = value.split(".");
  return integer + "." + fraction.replace(/0+$/, "").padEnd(4, "0");
}

const zero = BigInt(0);
const hundred = BigInt(100);
const scale = (places: number) => BigInt("1" + "0".repeat(places));
const round = (value: bigint, divisor: bigint) =>
  (value + divisor / BigInt(2)) / divisor;
const money = (value: bigint) =>
  (value / hundred).toString() +
  "." +
  (value % hundred).toString().padStart(2, "0");

export function consolidateShipmentInvoices(
  supplier: SupplierInvoiceInput[],
  charges: ChargeInvoiceInput[]
): ConsolidatedShipmentInvoices {
  let merchandiseHnl = zero;
  let chargesHnl = zero;
  const consolidatedSupplier = supplier.map(({ lines, ...invoice }) => {
    let rate: bigint;
    try {
      rate = decimalUnits(invoice.exchangeRate, 8);
      if (
        !invoice.reference.trim() ||
        !z.string().date().safeParse(invoice.documentDate).success ||
        rate <= zero
      )
        throw new Error(SUPPLIER_INVOICE_REQUIRED);
    } catch {
      throw new Error(SUPPLIER_INVOICE_REQUIRED);
    }
    let amountCurrency = zero;
    let amountHnl = zero;
    for (const line of lines) {
      const value =
        decimalUnits(line.quantity, 4) * decimalUnits(line.unitPrice, 8);
      amountCurrency += round(value * hundred, scale(12));
      amountHnl += round(value * rate * hundred, scale(20));
    }
    merchandiseHnl += amountHnl;
    return {
      ...invoice,
      amountCurrency: money(amountCurrency),
      amountHnl: money(amountHnl),
    };
  });
  const consolidatedCharges = charges.map(charge => {
    const costHnl = netChargeHnl(charge);
    chargesHnl += decimalUnits(costHnl, 2);
    return {
      ...charge,
      amount: money(decimalUnits(charge.amount, 2)),
      recoverableTax: money(decimalUnits(charge.recoverableTax, 2)),
      costHnl,
    };
  });
  return {
    supplier: consolidatedSupplier,
    charges: consolidatedCharges,
    totals: {
      merchandiseHnl: money(merchandiseHnl),
      chargesHnl: money(chargesHnl),
      totalHnl: money(merchandiseHnl + chargesHnl),
    },
  };
}
