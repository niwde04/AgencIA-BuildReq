import type {
  NewSupplier, SupplierView, NewItem, NewInvoice, NewInvoiceLine,
  DocumentFiscalInfo, RetentionInput, CreditInput, PaymentInput, ReconciliationInput,
} from "./types";
import { formatCents, normalizePercentage, toTenThousandths } from "./money";

export type MapResult<T> = { ok: true; payload: T } | { ok: false; errors: string[] };

export type BrFiscalData = {
  fiscalNumber: string | null;
  authorizationCode: string | null;
  rangeStart: string | null;
  rangeEnd: string | null;
  issuanceDeadline: string | null;
};

export type BrDocumentLine = {
  itemCode: string;
  financialGroupCode: string | null;
  financialGroupDescription: string | null;
  level2Code?: string | null;
  level4Code?: string | null;
  sapAccountCode?: string | null;
  classificationSource?: "legacy" | "principal" | "secondary";
  hasSecondaryMapping?: boolean;
  taxCode: string;
  total: string;
};

const ZERO = BigInt(0);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function clean(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

// El constructor se ejecuta únicamente cuando toda la validación fue exitosa.
function result<T>(errors: string[], payload: () => T): MapResult<T> {
  return errors.length ? { ok: false, errors: Array.from(new Set(errors)) } : { ok: true, payload: payload() };
}

function required(value: string | null, message: string, errors: string[]): string {
  const text = clean(value);
  if (text === null) errors.push(message);
  return text ?? "";
}

function date(value: string | null, message: string, errors: string[]): string {
  const text = clean(value) ?? "";
  if (!DATE.test(text)) errors.push(message);
  return text;
}

/** Redondea a centavos y vuelve a diezmilésimos: compara lo mismo que se envía. */
function cents(value: bigint): bigint {
  return toTenThousandths(formatCents(value));
}

function amount(value: string): bigint | null {
  try {
    return toTenThousandths(value);
  } catch {
    return null;
  }
}

function fiscalInfo(input: BrFiscalData): MapResult<DocumentFiscalInfo | null> {
  const fiscal = {
    fiscalNumber: clean(input.fiscalNumber),
    authorizationCode: clean(input.authorizationCode),
    rangeStart: clean(input.rangeStart),
    rangeEnd: clean(input.rangeEnd),
    issuanceDeadline: clean(input.issuanceDeadline),
  };
  const fields = Object.entries(fiscal);
  if (fields.every(([, value]) => value === null)) return { ok: true, payload: null };
  const errors: string[] = [];
  const missing = fields.filter(([, value]) => value === null).map(([key]) => key);
  if (missing.length) errors.push(`Los datos fiscales están incompletos: faltan ${missing.join(", ")}.`);
  if (fiscal.issuanceDeadline !== null && !DATE.test(fiscal.issuanceDeadline)) {
    errors.push("La fecha límite de emisión no es válida.");
  }
  return result(errors, () => ({
    fiscal_number: fiscal.fiscalNumber!,
    authorization_code: fiscal.authorizationCode!,
    fiscal_range_start: fiscal.rangeStart!,
    fiscal_range_end: fiscal.rangeEnd!,
    issuance_deadline: fiscal.issuanceDeadline!,
  }));
}

export function mapSupplier(input: {
  supplierCode: string | null; name: string | null; rtn: string | null;
  isActive: boolean; isLocal: boolean | null;
}): MapResult<NewSupplier> {
  const errors: string[] = [];
  const code = required(input.supplierCode, "El proveedor no tiene código.", errors);
  const label = code || "sin código";
  const name = required(input.name, `El proveedor ${label} no tiene nombre.`, errors);
  if (input.isLocal === null) errors.push(`Falta indicar si el proveedor ${label} es local o extranjero.`);
  return result(errors, () => ({
    code, name, is_active: input.isActive, is_local: input.isLocal!, federal_tax_id: clean(input.rtn),
  }));
}

export function diffSupplier(local: NewSupplier, remote: SupplierView): string[] {
  const fields: string[] = [];
  if (clean(local.name) !== clean(remote.name)) fields.push("name");
  if (local.is_local !== remote.is_local) fields.push("is_local");
  if (local.is_active !== remote.is_active) fields.push("is_active");
  if (clean(local.federal_tax_id) !== clean(remote.federal_tax_id)) fields.push("federal_tax_id");
  return fields;
}

export function mapFinancialGroupItem(input: {
  financialGroupCode: string; financialGroupDescription: string;
  isActive: boolean; sapAccountCode: string | null;
}): MapResult<NewItem> {
  const errors: string[] = [];
  const code = input.financialGroupCode.trim();
  const account = required(input.sapAccountCode, `El grupo financiero ${code} no tiene cuenta SAP.`, errors);
  return result(errors, () => ({
    code, description: input.financialGroupDescription.trim(), is_active: input.isActive,
    sap_account_code: account, invoice_eligible: true, credit_note_eligible: true,
  }));
}

export function summarizeLines(
  lines: BrDocumentLine[], taxErpCodes: Record<string, string>,
): MapResult<NewInvoiceLine[]> {
  const errors: string[] = [];
  if (!lines.length) return { ok: false, errors: ["El documento no tiene líneas."] };
  const groups = new Map<string, { code: string; description: string; tax: string; total: bigint }>();
  for (const line of lines) {
    const item = line.itemCode.trim();
    const code = clean(line.financialGroupCode);
    const tax = line.taxCode.trim();
    const erpTax = Object.prototype.hasOwnProperty.call(taxErpCodes, tax) ? clean(taxErpCodes[tax]) : null;
    if (!code) errors.push(`El artículo ${item} no tiene grupo financiero.`);
    if (!erpTax) errors.push(`El impuesto ${tax} no tiene código ERP.`);
    const total = amount(line.total);
    if (total === null) errors.push(`El total del artículo ${item} no es un monto válido.`);
    if (code && erpTax && total !== null) {
      // Una tupla serializada evita colisiones entre códigos que contengan separadores.
      const key = JSON.stringify([code, erpTax]);
      const group = groups.get(key);
      if (group) group.total += total;
      else groups.set(key, { code, description: clean(line.financialGroupDescription) ?? code, tax: erpTax, total });
    }
  }
  if (errors.length) return { ok: false, errors: Array.from(new Set(errors)) };
  const orderedGroups = Array.from(groups.values());
  for (const group of orderedGroups) {
    if (group.total < ZERO) {
      errors.push(`El grupo ${group.code} con impuesto ${group.tax} suma un total negativo (${formatCents(group.total)}).`);
    }
  }
  const nonzero = orderedGroups.filter(group => formatCents(group.total) !== "0.00");
  if (!nonzero.length) errors.push("El documento no tiene montos que enviar.");
  return result(errors, () => nonzero.map(group => ({
    item_code: group.code, item_description: group.description, quantity: "1",
    tax_code: group.tax, gross_total: formatCents(group.total),
  })));
}

type InvoiceFields = {
  code: string | null; currency: string; supplierErpId: string;
  projectCode: string | null; postingDate: string | null; dueDate: string | null;
  fiscal: BrFiscalData; lines: BrDocumentLine[]; taxErpCodes: Record<string, string>;
};

function invoiceFields(input: InvoiceFields, credit: boolean): MapResult<NewInvoice> {
  const errors: string[] = [];
  const label = credit ? "La nota de crédito" : "La factura";
  const code = required(input.code, `${label} no tiene número BuildReq.`, errors);
  const currency = input.currency.trim();
  if (currency !== "HNL") {
    errors.push(`Las ${credit ? "notas de crédito" : "facturas"} en ${currency} todavía no se pueden enviar: ERP Sync no tiene campo de moneda.`);
  }
  const supplier = required(input.supplierErpId, "El proveedor todavía no está registrado en ERP Sync.", errors);
  const project = required(input.projectCode, `${label} no tiene código de proyecto SAP.`, errors);
  const posting = date(input.postingDate, "Falta la fecha de contabilización.", errors);
  const due = date(input.dueDate, "Falta la fecha de vencimiento.", errors);
  const fiscal = fiscalInfo(input.fiscal);
  if (!fiscal.ok) errors.push(...fiscal.errors);
  const lines = summarizeLines(input.lines, input.taxErpCodes);
  if (!lines.ok) errors.push(...lines.errors);
  if (!fiscal.ok || !lines.ok) return { ok: false, errors: Array.from(new Set(errors)) };
  return result(errors, () => ({
    code, supplier_id: supplier, project, posting_date: posting, due_date: due,
    fiscal_info: fiscal.payload, lines: lines.payload,
  }));
}

export function mapInvoice(input: InvoiceFields & {
  supplierName: string | null; supplierRtn: string | null;
}): MapResult<NewInvoice> {
  const mapped = invoiceFields(input, false);
  if (!mapped.ok) return mapped;
  return { ok: true, payload: {
    ...mapped.payload, supplier_name: clean(input.supplierName), supplier_federal_tax_id: clean(input.supplierRtn),
  } };
}

export function mapCreditNote(input: InvoiceFields & {
  invoiceErpId: string | null;
}): MapResult<CreditInput> {
  const mapped = invoiceFields(input, true);
  if (!mapped.ok) return mapped;
  return { ok: true, payload: { ...mapped.payload, invoice_id: clean(input.invoiceErpId) } };
}

export function mapRetention(input: {
  code: string | null; invoiceErpId: string; projectCode: string | null;
  postingDate: string | null; dueDate: string | null; fiscal: BrFiscalData;
  lines: Array<{ retentionTaxCode: string; ratePercent: string; amount: string }>;
  retentionGroups: Record<string, { code: string; description: string }>;
}): MapResult<{ body: RetentionInput; expectedTotal: string }> {
  const errors: string[] = [];
  const code = required(input.code, "La retención no tiene número de comprobante.", errors);
  const invoice = required(input.invoiceErpId, "La factura de la retención todavía no está registrada en ERP Sync.", errors);
  const project = required(input.projectCode, "La retención no tiene código de proyecto SAP.", errors);
  const posting = date(input.postingDate, "Falta la fecha de contabilización.", errors);
  const due = date(input.dueDate, "Falta la fecha de vencimiento.", errors);
  const fiscal = fiscalInfo(input.fiscal);
  if (!fiscal.ok) errors.push(...fiscal.errors);
  if (!input.lines.length) errors.push("La retención no tiene líneas.");
  let total = ZERO;
  for (const line of input.lines) {
    const tax = line.retentionTaxCode.trim();
    const group = Object.prototype.hasOwnProperty.call(input.retentionGroups, tax) ? input.retentionGroups[tax] : undefined;
    if (!group || !clean(group.code)) errors.push(`La retención ${tax} no tiene grupo financiero asignado.`);
    const rate = amount(line.ratePercent);
    if (rate === null || rate <= ZERO) errors.push(`El porcentaje de la retención ${tax} no es válido.`);
    const value = amount(line.amount);
    if (value === null) errors.push(`El monto de la retención ${tax} no es válido.`);
    else total += value;
  }
  if (!fiscal.ok) return { ok: false, errors: Array.from(new Set(errors)) };
  return result(errors, () => ({
    body: {
      code, invoice_id: invoice, project, posting_date: posting, due_date: due, fiscal_info: fiscal.payload,
      lines: input.lines.map(line => {
        const group = input.retentionGroups[line.retentionTaxCode.trim()];
        return {
          item_code: group.code.trim(), item_description: group.description.trim(),
          percentage: normalizePercentage(line.ratePercent),
        };
      }),
    },
    expectedTotal: formatCents(total),
  }));
}

export function compareRetentionTotal(expected: string, remote: string): { matches: boolean; difference: string } {
  const delta = toTenThousandths(remote) - toTenThousandths(expected);
  return { matches: (delta < ZERO ? -delta : delta) <= BigInt(100), difference: formatCents(delta) };
}

export function mapPayment(input: {
  code: string | null; supplierErpId: string; projectCode: string | null; currency: string;
  postingDate: string | null; transferDate: string | null;
  bankReference: string | null; transferAccount: string | null; total: string;
  allocations: Array<{ invoiceErpId: string; amount: string }>;
}): MapResult<PaymentInput> {
  const errors: string[] = [];
  const code = required(input.code, "El pago no tiene número BuildReq.", errors);
  const supplier = required(input.supplierErpId, "El proveedor todavía no está registrado en ERP Sync.", errors);
  const posting = date(input.postingDate, "Falta la fecha de contabilización.", errors);
  const transfer = date(input.transferDate, "Falta la fecha de la transferencia.", errors);
  const reference = required(input.bankReference, "El pago no tiene referencia bancaria.", errors);
  const account = required(input.transferAccount, "Falta la cuenta bancaria de origen del pago.", errors);
  const total = amount(input.total);
  const validTotal = total !== null && total > ZERO;
  if (!validTotal) errors.push("El total del pago no es válido.");
  const amounts = input.allocations.map(allocation => amount(allocation.amount));
  const validAllocations = amounts.every(value => value !== null && value >= ZERO);
  if (!validAllocations) errors.push("Una asignación del pago no tiene un monto válido.");
  if (validTotal && validAllocations) {
    const sum = amounts.reduce<bigint>((sum, value) => sum + cents(value!), ZERO);
    if (sum > cents(total)) errors.push(`Las asignaciones (${formatCents(sum)}) superan el total del pago (${formatCents(total)}).`);
  }
  return result(errors, () => ({
    code, supplier_id: supplier, project: clean(input.projectCode), currency: clean(input.currency),
    posting_date: posting, transfer_date: transfer, bank_transfer_reference: reference,
    transfer_account: account, total: formatCents(total!),
    allocations: input.allocations.map((allocation, index) => ({
      invoice_id: allocation.invoiceErpId.trim(), amount: formatCents(amounts[index]!),
    })).filter(allocation => allocation.amount !== "0.00"),
  }));
}

export function mapReconciliation(input: {
  externalReference: string | null; supplierErpId: string; projectCode: string | null;
  currency: string; reconDate: string | null;
  documents: Array<{ type: "invoice" | "credit_note" | "payment"; erpId: string; amount: string }>;
}): MapResult<ReconciliationInput> {
  const errors: string[] = [];
  const reference = required(input.externalReference, "La conciliación no tiene referencia.", errors);
  const supplier = required(input.supplierErpId, "El proveedor todavía no está registrado en ERP Sync.", errors);
  const project = required(input.projectCode, "La conciliación no tiene código de proyecto SAP.", errors);
  const reconDate = clean(input.reconDate);
  if (reconDate !== null && !DATE.test(reconDate)) errors.push("La fecha de la conciliación no es válida.");
  const amounts = input.documents.map(document => amount(document.amount));
  const validAmounts = amounts.every(value => value !== null && value > ZERO);
  if (!validAmounts) errors.push("Un documento de la conciliación no tiene un monto válido.");
  if (!input.documents.some(document => document.type === "invoice") ||
      !input.documents.some(document => document.type === "payment" || document.type === "credit_note")) {
    errors.push("La conciliación necesita al menos una factura y un pago o nota de crédito.");
  }
  if (validAmounts) {
    const sum = input.documents.reduce((sum, document, index) =>
      sum + (document.type === "invoice" ? cents(amounts[index]!) : -cents(amounts[index]!)), ZERO);
    if (sum !== ZERO) errors.push(`La conciliación no está balanceada: diferencia ${formatCents(sum)}.`);
  }
  return result(errors, () => ({
    external_reference: reference, supplier_id: supplier, project,
    currency: input.currency.trim(), recon_date: reconDate,
    documents: input.documents.map((document, index) => ({
      document_type: document.type, document_id: document.erpId.trim(),
      amount: formatCents(document.type === "invoice" ? amounts[index]! : -amounts[index]!),
    })),
  }));
}
