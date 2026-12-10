import {
  buildDmcReportPayload,
  type DmcReportSourceInvoice,
  type DmcStatusMode,
} from "./dmc-report";
import { roundPurchaseOrderMoney } from "./purchase-orders";
import { getInvoiceDocumentAdjustment } from "./invoice-document-adjustments";
import { decimalToMinorUnits, type DecimalValue } from "./money";

export const SYSTEM_ORDER_HEADERS = [
  "Orden Compra",
  "Job",
  "Proyecto",
  "Código Finanzas",
  "Fecha",
  "Rtn",
  "Proveedor",
  "Asesor De Venta",
  "Moneda",
  "Item",
  "No. Parte",
  "Descripcion",
  "Cantidad",
  "V Unitario",
  "Subtotal",
  "Isv",
  "Total",
  "Tipo_De_Compra",
  "Solicitado",
  "F Entrega",
  "Destino",
  "Estado",
  "Código financiero nivel 2",
] as const;

export const SYSTEM_INVOICE_HEADERS = [
  "N° Registro",
  "Cod_Finanzas",
  "Código financiero nivel 2",
  "Rtn",
  "Razón Social",
  "Sistema_De_Pago",
  "Tipo_De_Comprobante",
  "Fecha Factura",
  "Nro. Factura",
  "Lote de pago",
  "Referencia bancaria",
  "Fecha de pago",
  "Cai Factura",
  "Descripcion_Fac.",
  "Base_Isv_15%",
  "Base_Isv_18%",
  "Isv_4%",
  "Base_Isv_0%",
  "Anticipo",
  "No_Cpte_Retención",
  "Cai Ret.",
  "Fech_Cpte_Retención",
  "Empresa",
  "Total_Base",
  "Isv_15%",
  "Ice_18%",
  "Turismo 4%.",
  "Total_Factura",
  "Ret_Isr_1%",
  "Ret_Isr_12.5%",
  "Ret_Isr_25%",
  "Ret_Isv 15%.",
  "Total_Retencion.",
  "Retención calidad %",
  "Retención calidad",
  "Amortización anticipo %",
  "Amortización anticipo",
  "Pronto pago %",
  "Pronto pago",
  "TC %",
  "TC",
  "Otras retenciones",
  "Descuentos documento",
  "Neto_Pagar",
  "Fecha Vencimiento Crédito",
  "Tipo_de_compra",
  "Notas",
  "Destino (Subproyecto)",
] as const;

export const TREASURY_INVOICE_SUMMARY_HEADERS = [
  "N° Registro",
  "Documento interno",
  "Nro. Factura",
  "Orden de compra",
  "Recepción",
  "Fecha factura",
  "Fecha vencimiento",
  "Estado",
  "Lote de pago",
  "Fecha de pago",
  "Referencia de pago",
  "Monto pagado",
  "Saldo a favor aplicado",
  "Proyecto",
  "Código proveedor",
  "Rtn",
  "Proveedor",
  "Moneda",
  "Subtotal",
  "Impuesto",
  "Total factura",
  "Retenciones fiscales",
  "Retención calidad %",
  "Retención calidad",
  "Amortización anticipo %",
  "Amortización anticipo",
  "Pronto pago %",
  "Pronto pago",
  "TC %",
  "TC",
  "Otras retenciones",
  "Descuentos documento",
  "Neto a pagar",
  "Tipo de compra",
] as const;

export type SystemPurchaseOrderLine = {
  orderNumber: string;
  job: string;
  project: string;
  financialCode: string;
  financialLevel2Code?: string;
  date: Date | string | null;
  supplierRtn: string;
  supplierName: string;
  salesAdvisor: string;
  currency: string;
  orderId: number;
  itemNumber: number;
  partNumber: string;
  description: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  tax: number;
  total: number;
  purchaseType: string;
  requestedBy: string;
  deliveryDate: Date | string | null;
  destination: string;
  quoteReference: string;
  status: string;
};

export type SystemWorkbookPayload = {
  purchaseOrders: SystemPurchaseOrderLine[];
  invoices: Array<
    Record<
      (typeof SYSTEM_INVOICE_HEADERS)[number],
      string | number | Date | null
    >
  >;
  summary: {
    generatedAt: Date;
    dateFrom: Date | null;
    dateTo: Date | null;
    statusMode: DmcStatusMode;
    purchaseOrderLineCount: number;
    invoiceLineCount: number;
    invoiceCount: number;
    purchaseOrderTotal: number;
    invoiceTotal: number;
    retentionTotal: number;
    otherRetentionTotal: number;
    documentDiscountTotal: number;
    netPayable: number;
  };
};

export type SystemInvoiceTreasuryPayment = {
  batchNumber: string;
  bankReference?: string | null;
  paidDate?: Date | string | null;
};

export type TreasuryInvoiceSummaryRow = Record<
  (typeof TREASURY_INVOICE_SUMMARY_HEADERS)[number],
  string | number | Date | null
> & {
  navigation: {
    invoiceId: number;
    paymentBatches: Array<{ id: number; batchNumber: string }>;
  };
};

export type TreasuryInvoiceSummaryPayload = {
  invoices: TreasuryInvoiceSummaryRow[];
  summary: {
    generatedAt: Date;
    dateFrom: Date | null;
    dateTo: Date | null;
    invoiceCount: number;
  };
};

const INVOICE_STATUS_LABELS: Record<string, string> = {
  borrador: "Borrador",
  revisada: "Enviada a revisión",
  pendiente_contabilizar: "Pendiente de contabilizar",
  rechazada: "Rechazada",
  registrada: "Contabilizada",
  anulada: "Anulada",
};

function dateValue(value: Date | string | null | undefined) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function bankPaymentDate(value: Date | string | null | undefined) {
  const date = dateValue(value);
  if (!date) return null;
  return {
    date,
    // A bank DATE has no time zone. Preserve it through server/client JSON.
    value:
      typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? value
        : date,
  };
}

function money(value: unknown) {
  const parsed = Number(value ?? 0);
  return roundPurchaseOrderMoney(Number.isFinite(parsed) ? parsed : 0);
}

export function buildTreasuryInvoiceSummaryPayload(
  invoices: DmcReportSourceInvoice[],
  params: {
    generatedAt?: Date;
    dateFrom?: Date | string | null;
    dateTo?: Date | string | null;
  } = {}
): TreasuryInvoiceSummaryPayload {
  return {
    invoices: invoices.map((invoice, index) => {
      const adjustments = invoice.documentAdjustments ?? [];
      const quality = getInvoiceDocumentAdjustment(
        adjustments,
        "quality_retention"
      );
      const amortization = getInvoiceDocumentAdjustment(
        adjustments,
        "advance_amortization"
      );
      const promptPayment = getInvoiceDocumentAdjustment(
        adjustments,
        "prompt_payment_discount"
      );
      const tc = getInvoiceDocumentAdjustment(adjustments, "tc_discount");
      return {
        navigation: {
          invoiceId: invoice.invoiceId,
          paymentBatches: [],
        },
        "N° Registro": index + 1,
        "Documento interno": invoice.invoiceDocumentNumber,
        "Nro. Factura": invoice.invoiceNumber ?? "",
        "Orden de compra": invoice.purchaseOrderNumber ?? "",
        Recepción: invoice.receiptNumber ?? "",
        "Fecha factura": dateValue(invoice.documentDate),
        "Fecha vencimiento": dateValue(invoice.documentDueDate),
        Estado: INVOICE_STATUS_LABELS[invoice.status] ?? invoice.status,
        "Lote de pago": "",
        "Fecha de pago": null,
        "Referencia de pago": "",
        "Monto pagado": 0,
        "Saldo a favor aplicado": 0,
        Proyecto: [invoice.projectCode, invoice.projectName]
          .filter(Boolean)
          .join(" - "),
        "Código proveedor": invoice.supplierCode ?? "",
        Rtn: invoice.supplierRtn ?? "",
        Proveedor: invoice.supplierName ?? "",
        Moneda: invoice.currency ?? "HNL",
        Subtotal: money(invoice.subtotal),
        Impuesto: money(invoice.taxAmount),
        "Total factura": money(invoice.total),
        "Retenciones fiscales": money(invoice.retentionTotal),
        "Retención calidad %": money(quality?.percentage),
        "Retención calidad": money(quality?.amount),
        "Amortización anticipo %": money(amortization?.percentage),
        "Amortización anticipo": money(amortization?.amount),
        "Pronto pago %": money(promptPayment?.percentage),
        "Pronto pago": money(promptPayment?.amount),
        "TC %": money(tc?.percentage),
        TC: money(tc?.amount),
        "Otras retenciones": money(invoice.otherRetentionTotal),
        "Descuentos documento": money(invoice.documentDiscountTotal),
        "Neto a pagar": money(invoice.netPayable),
        "Tipo de compra": invoice.purchaseType ?? "",
      };
    }),
    summary: {
      generatedAt: params.generatedAt ?? new Date(),
      dateFrom: dateValue(params.dateFrom),
      dateTo: dateValue(params.dateTo),
      invoiceCount: invoices.length,
    },
  };
}

/** Allocate the official payable in integer cents, with no per-line rounding loss. */
function allocateSettlementCents(amount: number, weights: DecimalValue[]) {
  const cents = BigInt(decimalToMinorUnits(amount));
  let normalized = (weights.length ? weights : [1]).map(weight =>
    BigInt(Math.max(0, decimalToMinorUnits(weight, 4)))
  );
  let total = normalized.reduce((sum, weight) => sum + weight, BigInt(0));
  if (total === BigInt(0)) {
    normalized = normalized.map(() => BigInt(1));
    total = BigInt(normalized.length);
  }
  let cumulativeWeight = BigInt(0);
  let allocated = BigInt(0);
  return normalized.map(weight => {
    cumulativeWeight += weight;
    const cumulativeCents =
      (cents * cumulativeWeight + total / BigInt(2)) / total;
    const lineCents = cumulativeCents - allocated;
    allocated = cumulativeCents;
    return Number(lineCents) / 100;
  });
}

export function buildSystemWorkbookPayload(
  invoices: DmcReportSourceInvoice[],
  purchaseOrders: SystemPurchaseOrderLine[],
  params: {
    generatedAt?: Date;
    dateFrom?: Date | string | null;
    dateTo?: Date | string | null;
    statusMode?: DmcStatusMode;
  } = {},
  treasuryPaymentsByInvoice: ReadonlyMap<
    number,
    readonly SystemInvoiceTreasuryPayment[]
  > = new Map(),
  settlementPayables: ReadonlyMap<number, number> = new Map()
): SystemWorkbookPayload {
  let registration = 0;
  const invoiceRows = invoices.flatMap(invoice => {
    const rows = buildDmcReportPayload([invoice]).rows;
    const settlement = settlementPayables.get(invoice.invoiceId);
    const settlementByItem =
      settlement === undefined
        ? undefined
        : allocateSettlementCents(
            settlement,
            invoice.items.map(item => item.total)
          );
    const adjustments = invoice.documentAdjustments ?? [];
    const quality = getInvoiceDocumentAdjustment(
      adjustments,
      "quality_retention"
    );
    const amortization = getInvoiceDocumentAdjustment(
      adjustments,
      "advance_amortization"
    );
    const promptPayment = getInvoiceDocumentAdjustment(
      adjustments,
      "prompt_payment_discount"
    );
    const tc = getInvoiceDocumentAdjustment(adjustments, "tc_discount");
    const treasuryPayments =
      treasuryPaymentsByInvoice.get(invoice.invoiceId) ?? [];
    const treasuryBatchNumbers = Array.from(
      new Set(
        treasuryPayments
          .map(payment => payment.batchNumber.trim())
          .filter(Boolean)
      )
    ).join(", ");
    const treasuryBankReferences = Array.from(
      new Set(
        treasuryPayments
          .map(payment => payment.bankReference?.trim())
          .filter((reference): reference is string => Boolean(reference))
      )
    ).join(", ");
    const treasuryPaymentDates = treasuryPayments
      .map(payment => bankPaymentDate(payment.paidDate))
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    const latestTreasuryPaymentDate = treasuryPaymentDates.reduce<
      (typeof treasuryPaymentDates)[number] | null
    >(
      (latest, entry) => (!latest || entry.date > latest.date ? entry : latest),
      null
    );
    return rows.map((row, itemIndex) => {
      const invoiceItem = invoice.items[itemIndex];
      registration += 1;
      return {
        "N° Registro": registration,
        "Código financiero nivel 2": invoiceItem?.financialGroupLevel2Code ?? "",
        Cod_Finanzas: String(
          invoiceItem?.financialGroupCode ?? row.codFinanzas ?? ""
        ),
        Rtn: String(row.rtn ?? ""),
        "Razón Social": String(row.razonSocial ?? ""),
        Sistema_De_Pago: String(row.sistemaDePago ?? ""),
        Tipo_De_Comprobante: String(row.tipoDeComprobante ?? ""),
        "Fecha Factura": dateValue(row.fechaFactura as Date | string | null),
        "Nro. Factura": invoice.invoiceNumber || invoice.invoiceDocumentNumber,
        "Lote de pago": treasuryBatchNumbers,
        "Referencia bancaria": treasuryBankReferences,
        "Fecha de pago": latestTreasuryPaymentDate?.value ?? null,
        "Cai Factura": String(row.cai ?? ""),
        "Descripcion_Fac.": String(
          invoiceItem?.articleDescription ||
            invoiceItem?.itemName ||
            row.descripcionFactura ||
            ""
        ),
        "Base_Isv_15%": money(row.baseIsv15),
        "Base_Isv_18%": money(row.baseIsv18),
        "Isv_4%": money(row.baseIsv4),
        "Base_Isv_0%": money(row.baseIsv0),
        Anticipo: money(row.anticipo),
        No_Cpte_Retención: String(row.noComprobanteRetencion ?? ""),
        "Cai Ret.": invoice.retentionCai ?? "",
        Fech_Cpte_Retención: dateValue(invoice.retentionDocumentDate),
        Empresa: [invoice.projectCode, invoice.projectName]
          .filter(Boolean)
          .join(" - "),
        Total_Base: money(row.totalBase),
        "Isv_15%": money(row.isv15),
        "Ice_18%": money(row.isv18),
        "Turismo 4%.": money(row.isv4),
        Total_Factura: money(row.totalFactura),
        "Ret_Isr_1%": money(row.retIsr1),
        "Ret_Isr_12.5%": money(row.retIsr12_5),
        "Ret_Isr_25%": money(row.retIsr25),
        "Ret_Isv 15%.": money(row.retIsv),
        "Total_Retencion.": money(row.totalRetencion),
        "Retención calidad %": money(quality?.percentage),
        "Retención calidad": itemIndex === 0 ? money(quality?.amount) : 0,
        "Amortización anticipo %": money(amortization?.percentage),
        "Amortización anticipo":
          itemIndex === 0 ? money(amortization?.amount) : 0,
        "Pronto pago %": money(promptPayment?.percentage),
        "Pronto pago": itemIndex === 0 ? money(promptPayment?.amount) : 0,
        "TC %": money(tc?.percentage),
        TC: itemIndex === 0 ? money(tc?.amount) : 0,
        "Otras retenciones":
          itemIndex === 0 ? money(invoice.otherRetentionTotal) : 0,
        "Descuentos documento":
          itemIndex === 0 ? money(invoice.documentDiscountTotal) : 0,
        Neto_Pagar: settlementByItem?.[itemIndex] ?? money(row.netoPagar),
        "Fecha Vencimiento Crédito": dateValue(
          row.fechaVencimiento as Date | string | null
        ),
        Tipo_de_compra: invoice.purchaseType ?? "",
        Notas: invoice.notes ?? "",
        "Destino (Subproyecto)": invoiceItem
          ? (invoiceItem.subProjectLabel ?? "")
          : String(row.level3 ?? ""),
      };
    });
  });

  return {
    purchaseOrders,
    invoices: invoiceRows,
    summary: {
      generatedAt: params.generatedAt ?? new Date(),
      dateFrom: dateValue(params.dateFrom),
      dateTo: dateValue(params.dateTo),
      statusMode: params.statusMode ?? "non_void",
      purchaseOrderLineCount: purchaseOrders.length,
      invoiceLineCount: invoiceRows.length,
      invoiceCount: invoices.length,
      purchaseOrderTotal: money(
        purchaseOrders.reduce((sum, row) => sum + row.total, 0)
      ),
      invoiceTotal: money(
        invoiceRows.reduce((sum, row) => sum + money(row.Total_Factura), 0)
      ),
      retentionTotal: money(
        invoiceRows.reduce(
          (sum, row) => sum + money(row["Total_Retencion."]),
          0
        )
      ),
      otherRetentionTotal: money(
        invoiceRows.reduce(
          (sum, row) => sum + money(row["Otras retenciones"]),
          0
        )
      ),
      documentDiscountTotal: money(
        invoiceRows.reduce(
          (sum, row) => sum + money(row["Descuentos documento"]),
          0
        )
      ),
      netPayable: money(
        invoiceRows.reduce((sum, row) => sum + money(row.Neto_Pagar), 0)
      ),
    },
  };
}
