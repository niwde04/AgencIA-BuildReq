type TreasuryPaymentReportCurrency = "HNL" | "USD";

import { isRt15Code } from "../../../shared/article-isv-retention";

type TreasuryPaymentReportRetention = {
  retentionCode?: string | null;
  retentionErpCode?: string | null;
  description?: string | null;
  percentage?: string | number | null;
  amount?: string | number | null;
};

type TreasuryPaymentReportInvoice = {
  invoiceNumber?: string | null;
  invoiceDocumentNumber: string;
  projectCode?: string | null;
  projectName?: string | null;
  documentDate?: string | Date | null;
  total?: string | number | null;
  supplierCode?: string | null;
  supplierName?: string | null;
  items?: Array<{
    itemName?: string | null;
    articleDescription?: string | null;
    financialGroupCode?: string | null;
  }>;
  retentions?: TreasuryPaymentReportRetention[];
};

type TreasuryPaymentReportItem = {
  supplierCode?: string | null;
  supplierName: string;
  invoiceDocumentNumber: string;
  invoiceNumber?: string | null;
  previousPaidAmount?: string | number | null;
  appliedAdvanceAmount?: string | number | null;
  bankPaidAmount?: string | number | null;
  reportAmount?: string | number | null;
  bankPaidDate?: string | Date | null;
  bankReference?: string | null;
};

export type TreasuryPaymentReportPayload = {
  generatedAt: string | Date;
  paymentTotals?: {
    originalBankPaidTotal: number;
    reversedBankPaidTotal: number;
    effectiveBankPaidTotal: number;
  };
  reversalLines?: Array<{
    documentNumber: string;
    orderNumber?: string | null;
    amount: number;
    cause: string;
    reason: string;
    decidedAt: string | Date | null;
  }>;
  batch: {
    batchNumber: string;
    currency: TreasuryPaymentReportCurrency;
    requestedPaymentDate: string | Date;
    paymentKind?:
      | "invoice"
      | "purchase_order_advance"
      | "quality_retention_release";
    paymentStatusLabel?: string | null;
    notes?: string | null;
  };
  project: {
    code: string;
    name: string;
  };
  signatures: {
    preparedBy?: string | null;
    reviewedBy?: string | null;
    approvedBy?: string | null;
  };
  lines: Array<{
    paymentItem: TreasuryPaymentReportItem;
    invoice: TreasuryPaymentReportInvoice;
  }>;
};

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function toNumber(value: unknown) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function formatNumber(value: number) {
  return roundMoney(value).toLocaleString("es-HN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatMoney(value: number, currency: TreasuryPaymentReportCurrency) {
  const symbol = currency === "USD" ? "US$" : "L";
  return `${symbol} ${formatNumber(value)}`;
}

function dateParts(value: string | Date | null | undefined) {
  if (!value) return null;
  if (typeof value === "string") {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      return {
        year: Number(match[1]),
        month: Number(match[2]),
        day: Number(match[3]),
      };
    }
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
  };
}

function formatDate(value: string | Date | null | undefined) {
  const parts = dateParts(value);
  if (!parts) return "-";
  return `${String(parts.day).padStart(2, "0")}/${String(parts.month).padStart(2, "0")}/${parts.year}`;
}

function formatLongDate(value: string | Date | null | undefined) {
  const parts = dateParts(value);
  if (!parts) return "-";
  const months = [
    "enero",
    "febrero",
    "marzo",
    "abril",
    "mayo",
    "junio",
    "julio",
    "agosto",
    "septiembre",
    "octubre",
    "noviembre",
    "diciembre",
  ];
  return `${String(parts.day).padStart(2, "0")} ${months[parts.month - 1]} ${parts.year}`;
}

function joinUnique(values: Array<string | null | undefined>) {
  return Array.from(
    new Set(values.map(value => value?.trim()).filter(Boolean) as string[])
  ).join(" / ");
}

function retentionBreakdown(retentions: TreasuryPaymentReportRetention[] = []) {
  let retIsv = 0;
  let retIsr1 = 0;
  let otherRetentions = 0;

  for (const retention of retentions) {
    const amount = toNumber(retention.amount);
    const text = joinUnique([
      retention.retentionCode,
      retention.retentionErpCode,
      retention.description,
    ]).toLocaleUpperCase("es-HN");
    const percentage = toNumber(retention.percentage);
    if (isRt15Code(retention.retentionCode) || text.includes("ISV")) {
      retIsv += amount;
    } else if (Math.abs(percentage - 1) < 0.0001 || text.includes("1%")) {
      retIsr1 += amount;
    } else {
      otherRetentions += amount;
    }
  }

  return {
    retIsv: roundMoney(retIsv),
    retIsr1: roundMoney(retIsr1),
    otherRetentions: roundMoney(otherRetentions),
  };
}

function wordsUnderThousand(value: number): string {
  const units = [
    "",
    "uno",
    "dos",
    "tres",
    "cuatro",
    "cinco",
    "seis",
    "siete",
    "ocho",
    "nueve",
  ];
  const special: Record<number, string> = {
    10: "diez",
    11: "once",
    12: "doce",
    13: "trece",
    14: "catorce",
    15: "quince",
    16: "dieciseis",
    17: "diecisiete",
    18: "dieciocho",
    19: "diecinueve",
    20: "veinte",
    21: "veintiuno",
    22: "veintidos",
    23: "veintitres",
    24: "veinticuatro",
    25: "veinticinco",
    26: "veintiseis",
    27: "veintisiete",
    28: "veintiocho",
    29: "veintinueve",
  };
  const tens = [
    "",
    "",
    "veinte",
    "treinta",
    "cuarenta",
    "cincuenta",
    "sesenta",
    "setenta",
    "ochenta",
    "noventa",
  ];
  const hundreds = [
    "",
    "ciento",
    "doscientos",
    "trescientos",
    "cuatrocientos",
    "quinientos",
    "seiscientos",
    "setecientos",
    "ochocientos",
    "novecientos",
  ];

  if (value === 0) return "";
  if (value === 100) return "cien";
  if (value < 10) return units[value];
  if (value < 30) return special[value];
  if (value < 100) {
    const ten = Math.floor(value / 10);
    const unit = value % 10;
    return unit ? `${tens[ten]} y ${units[unit]}` : tens[ten];
  }
  const hundred = Math.floor(value / 100);
  const rest = value % 100;
  return rest
    ? `${hundreds[hundred]} ${wordsUnderThousand(rest)}`
    : hundreds[hundred];
}

function integerToSpanishWords(value: number): string {
  if (value === 0) return "cero";
  const millions = Math.floor(value / 1_000_000);
  const thousands = Math.floor((value % 1_000_000) / 1_000);
  const rest = value % 1_000;
  const parts: string[] = [];
  if (millions > 0) {
    parts.push(
      millions === 1
        ? "un millon"
        : `${integerToSpanishWords(millions)} millones`
    );
  }
  if (thousands > 0) {
    parts.push(
      thousands === 1 ? "mil" : `${wordsUnderThousand(thousands)} mil`
    );
  }
  if (rest > 0) parts.push(wordsUnderThousand(rest));
  return parts.join(" ");
}

function amountInWords(value: number, currency: TreasuryPaymentReportCurrency) {
  const centsTotal = Math.max(0, Math.round(value * 100));
  const units = Math.floor(centsTotal / 100);
  const cents = centsTotal % 100;
  const currencyName =
    currency === "USD"
      ? units === 1
        ? "Dolar"
        : "Dolares"
      : units === 1
        ? "Lempira"
        : "Lempiras";
  return `${integerToSpanishWords(units)} ${currencyName} ${String(cents).padStart(2, "0")}/100`;
}

type ReportAmounts = {
  totalInvoice: number;
  advances: number;
  previousPayments: number;
  retIsv: number;
  retIsr1: number;
  otherRetentions: number;
  netPaid: number;
};

function emptyAmounts(): ReportAmounts {
  return {
    totalInvoice: 0,
    advances: 0,
    previousPayments: 0,
    retIsv: 0,
    retIsr1: 0,
    otherRetentions: 0,
    netPaid: 0,
  };
}

function addAmounts(target: ReportAmounts, source: ReportAmounts) {
  target.totalInvoice += source.totalInvoice;
  target.advances += source.advances;
  target.previousPayments += source.previousPayments;
  target.retIsv += source.retIsv;
  target.retIsr1 += source.retIsr1;
  target.otherRetentions += source.otherRetentions;
  target.netPaid += source.netPaid;
}

function amountCells(
  amounts: ReportAmounts,
  currency: TreasuryPaymentReportCurrency
) {
  return `
    <td class="money">${escapeHtml(formatMoney(amounts.totalInvoice, currency))}</td>
    <td class="money">${escapeHtml(formatMoney(amounts.advances, currency))}</td>
    <td class="money">${escapeHtml(formatMoney(amounts.previousPayments, currency))}</td>
    <td class="money">${escapeHtml(formatMoney(amounts.retIsv, currency))}</td>
    <td class="money">${escapeHtml(formatMoney(amounts.retIsr1, currency))}</td>
    <td class="money">${escapeHtml(formatMoney(amounts.otherRetentions, currency))}</td>
    <td class="money">${escapeHtml(formatMoney(amounts.netPaid, currency))}</td>
  `;
}

export function buildTreasuryPaymentReportHtml(
  payload: TreasuryPaymentReportPayload
) {
  const currency = payload.batch.currency;
  const groups = new Map<
    string,
    {
      supplierName: string;
      rows: string[];
      totals: ReportAmounts;
    }
  >();
  const generalTotals = emptyAmounts();
  const defaultProjectLabel =
    [payload.project.code, payload.project.name]
      .map(value => value?.trim())
      .filter(Boolean)
      .join(" - ") || "-";

  for (const line of payload.lines) {
    const supplierName =
      line.invoice.supplierName ||
      line.paymentItem.supplierName ||
      "Proveedor sin nombre";
    const supplierCode =
      line.invoice.supplierCode || line.paymentItem.supplierCode || "";
    const groupKey = `${supplierCode}:${supplierName}`;
    const group = groups.get(groupKey) ?? {
      supplierName,
      rows: [],
      totals: emptyAmounts(),
    };
    groups.set(groupKey, group);

    const retention = retentionBreakdown(line.invoice.retentions);
    const amounts: ReportAmounts = {
      totalInvoice: roundMoney(toNumber(line.invoice.total)),
      advances: roundMoney(toNumber(line.paymentItem.appliedAdvanceAmount)),
      previousPayments: roundMoney(
        toNumber(line.paymentItem.previousPaidAmount)
      ),
      retIsv: retention.retIsv,
      retIsr1: retention.retIsr1,
      otherRetentions: retention.otherRetentions,
      netPaid: roundMoney(
        toNumber(
          line.paymentItem.reportAmount ?? line.paymentItem.bankPaidAmount
        )
      ),
    };
    addAmounts(group.totals, amounts);
    addAmounts(generalTotals, amounts);

    const descriptions =
      joinUnique(
        (line.invoice.items ?? []).map(
          item => item.itemName || item.articleDescription
        )
      ) || "-";
    const invoiceNumber =
      line.invoice.invoiceNumber ||
      line.paymentItem.invoiceNumber ||
      line.invoice.invoiceDocumentNumber ||
      line.paymentItem.invoiceDocumentNumber;
    const projectLabel =
      [line.invoice.projectCode, line.invoice.projectName]
        .map(value => value?.trim())
        .filter(Boolean)
        .join(" - ") || defaultProjectLabel;

    group.rows.push(`
      <tr class="detail-row">
        <td>
          <div class="supplier-name">${escapeHtml(supplierName)}</div>
        </td>
        <td>${escapeHtml(invoiceNumber)}</td>
        <td>${escapeHtml(formatDate(line.invoice.documentDate))}</td>
        <td>${escapeHtml(projectLabel)}</td>
        <td class="description">${escapeHtml(descriptions)}</td>
        ${amountCells(amounts, currency)}
      </tr>
    `);
  }

  const bodyRows = Array.from(groups.values())
    .map(
      group => `
        ${group.rows.join("")}
        <tr class="supplier-total">
          <td colspan="5">Total ${escapeHtml(group.supplierName)}</td>
          ${amountCells(group.totals, currency)}
        </tr>
      `
    )
    .join("");
  const firstPaymentDate =
    payload.lines.find(line => line.paymentItem.bankPaidDate)?.paymentItem
      .bankPaidDate ?? payload.generatedAt;
  const currencyLabel = currency === "USD" ? "Dolares" : "Lempiras";
  const batchNotes = payload.batch.notes?.trim();
  const paymentTotals = payload.paymentTotals;
  const hasReversal = Boolean(
    paymentTotals && paymentTotals.reversedBankPaidTotal > 0
  );
  const fullyReversed =
    hasReversal && paymentTotals?.effectiveBankPaidTotal === 0;
  const reportTitle = fullyReversed
    ? "Constancia de reversión de pago"
    : "Detalle de pago";
  const reportHeading = fullyReversed
    ? "CONSTANCIA DE REVERSIÓN DE PAGO"
    : "DETALLE PAGO A PROVEEDORES";
  const reversalRows = (payload.reversalLines ?? [])
    .map(
      line => `
    <tr>
      <td>${escapeHtml(line.documentNumber)}</td>
      <td>${escapeHtml(line.orderNumber ?? "-")}</td>
      <td>${escapeHtml(formatDate(line.decidedAt))}</td>
      <td>${escapeHtml(line.cause)}</td>
      <td>${escapeHtml(line.reason)}</td>
      <td class="money">${escapeHtml(formatMoney(line.amount, currency))}</td>
    </tr>
  `
    )
    .join("");
  const reversalSummary =
    hasReversal && paymentTotals
      ? `
    <section class="reversal-summary" aria-label="Reversión de pago">
      <div class="reversal-totals">
        <span><strong>Pago original registrado</strong> ${escapeHtml(formatMoney(paymentTotals.originalBankPaidTotal, currency))}</span>
        <span><strong>Pago revertido</strong> ${escapeHtml(formatMoney(paymentTotals.reversedBankPaidTotal, currency))}</span>
        <span><strong>Pago vigente</strong> ${escapeHtml(formatMoney(paymentTotals.effectiveBankPaidTotal, currency))}</span>
      </div>
      ${
        reversalRows
          ? `
        <table>
          <thead>
            <tr><th>Anticipo</th><th>Orden de compra</th><th>Aprobación</th><th>Causa</th><th>Motivo</th><th>Importe revertido</th></tr>
          </thead>
          <tbody>${reversalRows}</tbody>
        </table>
      `
          : ""
      }
    </section>`
      : "";

  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(payload.batch.batchNumber)} - ${escapeHtml(reportTitle)}</title>
    <style>
      @page { size: letter landscape; margin: 9mm 7mm 10mm; }
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; color: #111; font-family: Arial, Helvetica, sans-serif; }
      body { font-size: 7.5px; }
      .report { width: 100%; }
      .report-header { position: relative; display: flex; min-height: 66px; justify-content: center; padding: 2px 105px 0; }
      .logo { position: absolute; top: 0; left: 0; width: 76px; height: auto; }
      .heading { text-align: center; }
      .company { text-align: center; font-size: 10px; font-weight: 700; }
      .title { margin-top: 2px; text-align: center; font-size: 9px; font-weight: 700; text-transform: uppercase; text-decoration: underline; }
      .meta { width: 31%; margin-top: 7px; border-bottom: 0.45pt solid #111; padding: 2px 0 4px; }
      .meta-line { display: flex; gap: 8px; }
      .meta-label { font-weight: 700; }
      .location { margin: 16px 0 5px; text-align: right; }
      .values-label { margin: 0 0 3px; text-align: center; font-weight: 700; }
      table { width: 100%; border-collapse: collapse; table-layout: fixed; }
      thead { display: table-header-group; }
      tr { break-inside: avoid; page-break-inside: avoid; }
      th, td { border-bottom: 0.35pt solid #111; padding: 3px; vertical-align: top; }
      th { border-top: 0.45pt solid #111; border-bottom: 0.45pt solid #111; font-size: 6.8px; text-align: center; }
      td { font-size: 6.8px; }
      .money { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .description { line-height: 1.35; }
      .supplier-name { font-weight: 600; }
      .supplier-total td { border-top: 0.35pt solid #111; font-weight: 700; }
      .general-total td { border-top: 0.6pt solid #111; border-bottom: 0.6pt solid #111; font-weight: 700; }
      .amount-words { margin-top: 6px; font-size: 7px; }
      .reversal-summary { margin: 10px 0; overflow-wrap: anywhere; }
      .reversal-totals { display: flex; gap: 20px; margin-bottom: 8px; font-size: 8px; }
      .reversal-totals strong { display: block; margin-bottom: 2px; }
      .signatures { display: grid; grid-template-columns: repeat(3, 1fr); gap: 70px; margin: 48px auto 0; width: 76%; break-inside: avoid; page-break-inside: avoid; }
      .signature { border-top: 0.45pt solid #111; padding-top: 12px; text-align: center; font-size: 8px; }
      .batch-notes { margin-top: 22px; font-size: 7px; line-height: 1.4; white-space: pre-wrap; break-inside: avoid; page-break-inside: avoid; }
      .batch-notes-label { font-weight: 700; }
      .footer { display: flex; justify-content: flex-end; margin-top: 22px; color: #4b5563; font-size: 6px; }
      col.reason { width: 14%; }
      col.invoice { width: 7%; }
      col.date { width: 6%; }
      col.project { width: 13%; }
      col.description { width: 21%; }
      col.amount { width: 6.5%; }
    </style>
  </head>
  <body>
    <main class="report">
      <header class="report-header">
        <img class="logo" src="/logo_heh.png" alt="Hidalgo e Hidalgo Constructores" />
        <div class="heading">
          <div class="company">HIDALGO e HIDALGO HONDURAS SA DE CV</div>
          <div class="title">${escapeHtml(reportHeading)}</div>
        </div>
      </header>

      <section class="meta">
        <div class="meta-line"><span class="meta-label">Ref Lote de Pago:</span><span>${escapeHtml(payload.batch.batchNumber)}</span></div>
      </section>
      <div class="location">Oficina Central, Tegucigalpa, ${escapeHtml(formatLongDate(firstPaymentDate))}</div>
      <div class="values-label">Valores en ${escapeHtml(currencyLabel)}</div>
      ${reversalSummary}

      ${
        fullyReversed
          ? ""
          : `
      <table>
        <colgroup>
          <col class="reason" />
          <col class="invoice" />
          <col class="date" />
          <col class="project" />
          <col class="description" />
          <col class="amount" />
          <col class="amount" />
          <col class="amount" />
          <col class="amount" />
          <col class="amount" />
          <col class="amount" />
          <col class="amount" />
        </colgroup>
        <thead>
          <tr>
            <th>Razón Social</th>
            <th>No. Factura</th>
            <th>F. emisión</th>
            <th>Job o Proyecto</th>
            <th>Descripción Compra</th>
            <th>Total Factura</th>
            <th>Anticipos</th>
            <th>Abonos anteriores</th>
            <th>Ret. ISV</th>
            <th>Ret. ISR 1%</th>
            <th>Otras ret.</th>
            <th>Neto pagar</th>
          </tr>
        </thead>
        <tbody>
          ${bodyRows}
          <tr class="general-total">
            <td colspan="5">Total general</td>
            ${amountCells(generalTotals, currency)}
          </tr>
        </tbody>
      </table>

      <div class="amount-words"><strong>Son:</strong> ${escapeHtml(amountInWords(generalTotals.netPaid, currency))}.</div>
      <section class="signatures">
        <div class="signature">Elaborado por.</div>
        <div class="signature">Revisado por.</div>
        <div class="signature">Aprobado por.</div>
      </section>`
      }
      ${batchNotes ? `<div class="batch-notes"><span class="batch-notes-label">Notas:</span> ${escapeHtml(batchNotes)}</div>` : ""}
    </main>
    <div class="footer">${escapeHtml(payload.batch.batchNumber)}</div>
  </body>
</html>`;
}
