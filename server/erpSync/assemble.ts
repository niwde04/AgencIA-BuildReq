import type { BuildResult } from "./worker";
import type { ErpSyncReview } from "./policy";
import {
  mapSupplier, mapFinancialGroupItem, mapInvoice, mapRetention, mapPayment,
  type BrDocumentLine, type BrFiscalData,
} from "./mappers";
import { isPilotClassification, PILOT_PREVIEW_MESSAGE } from "./invoiceClassificationPreview";
import { formatCents, normalizePercentage, toTenThousandths } from "./money";

export const PENDING_REMOTE_ID = "00000000-0000-0000-0000-000000000000";
export type LinkLookup = (entityType: string, entityId: string) => string | null;

export function toBrDate(value: Date | null): string | null {
  return value === null ? null : value.toISOString().slice(0, 10);
}

export type SupplierSource = {
  id: number; supplierCode: string | null; name: string | null; rtn: string | null;
  isActive: boolean; isLocal: boolean | null;
};
export type FinancialGroupSource = {
  level4Code?: string | null;
  financialGroupCode: string; financialGroupDescription: string;
  isActive: boolean; sapAccountCode: string | null;
};
export type FiscalSource = {
  fiscalNumber: string | null; authorizationCode: string | null;
  rangeStart: string | null; rangeEnd: string | null; issuanceDeadline: Date | null;
};
export type InvoiceSource = {
  id: number; code: string | null; currency: string; cancelled: boolean;
  total?: string;
  supplier: SupplierSource | null; projectCode: string | null;
  postingDate: Date | null; dueDate: Date | null;
  isFiscalDocument: boolean; fiscal: FiscalSource;
  lines: BrDocumentLine[]; taxErpCodes: Record<string, string>;
};
export type RetentionSource = {
  invoiceId: number; code: string | null; cancelled: boolean; projectCode: string | null;
  documentDate: Date | null; fiscal: FiscalSource;
  lines: Array<{ retentionCode: string; percentage: string | null; amount: string }>;
  retentionGroups: Record<string, { code: string; description: string }>;
};
export type PaymentSource = {
  id: number; code: string | null; currency: string; cancelled: boolean;
  supplier: SupplierSource | null; projectCode: string | null;
  postingDate: Date | null; transferDate: Date | null;
  bankReference: string | null; transferAccount: string | null;
  total: string; allocations: Array<{ invoiceId: number; amount: string }>;
};

type Dependency = Extract<BuildResult, { kind: "waiting" }>["dependencies"][number];
const invalid = (message: string): BuildResult => ({ kind: "invalid", errors: [message] });
const fiscalData = (src: FiscalSource): BrFiscalData => ({
  ...src, issuanceDeadline: toBrDate(src.issuanceDeadline),
});

function withReview(
  build: Extract<BuildResult, { kind: "ready" }>, review: ErpSyncReview,
): BuildResult {
  return { ...build, review };
}

function missingGroups(lines: Array<{ item_code: string }>, links: LinkLookup): string[] {
  return Array.from(new Set(lines.map(line => line.item_code)))
    .filter(code => !links("financial_group", code));
}

function addGroups(codes: string[], dependencies: Dependency[], messages: string[]) {
  if (!codes.length) return;
  dependencies.push(...codes.map(entityId => ({
    kind: "item.upsert" as const, entityType: "financial_group", entityId,
  })));
  messages.push(`Faltan grupos financieros en ERP Sync: ${codes.join(", ")}.`);
}

function addSupplier(src: SupplierSource, dependencies: Dependency[], messages: string[]) {
  dependencies.push({ kind: "supplier.upsert", entityType: "supplier", entityId: String(src.id) });
  messages.push(`El proveedor ${src.supplierCode} todavía no está registrado en ERP Sync.`);
}

export function assembleSupplierBuild(src: SupplierSource | null): BuildResult {
  if (!src) return invalid("El proveedor ya no existe en BuildReq.");
  const result = mapSupplier(src);
  return result.ok
    ? withReview({ kind: "ready", body: result.payload, lookupCode: result.payload.code }, { warnings: [] })
    : { kind: "invalid", errors: result.errors };
}

export function assembleFinancialGroupBuild(src: FinancialGroupSource | null): BuildResult {
  if (!src) return invalid("El grupo financiero ya no existe en BuildReq.");
  if (src.level4Code && src.level4Code !== src.financialGroupCode) {
    return invalid("Este grupo financiero con nivel 4 compartido está en piloto. El envío a SAP está pendiente de autorización.");
  }
  const result = mapFinancialGroupItem(src);
  return result.ok
    ? withReview({ kind: "ready", body: result.payload, lookupCode: result.payload.code }, { warnings: [] })
    : { kind: "invalid", errors: result.errors };
}

export function assembleInvoiceBuild(src: InvoiceSource | null, links: LinkLookup): BuildResult {
  if (!src) return invalid("La factura ya no existe en BuildReq.");
  if (src.cancelled) return invalid("La factura está anulada en BuildReq.");
  if (src.lines.some(isPilotClassification)) {
    return invalid(PILOT_PREVIEW_MESSAGE);
  }
  if (!src.supplier) return invalid("La factura no tiene proveedor.");
  const supplierErpId = links("supplier", String(src.supplier.id));
  const result = mapInvoice({
    ...src,
    supplierErpId: supplierErpId ?? PENDING_REMOTE_ID,
    supplierName: src.supplier.name, supplierRtn: src.supplier.rtn,
    postingDate: toBrDate(src.postingDate), dueDate: toBrDate(src.dueDate),
    fiscal: src.isFiscalDocument ? fiscalData(src.fiscal) : {
      fiscalNumber: null, authorizationCode: null, rangeStart: null,
      rangeEnd: null, issuanceDeadline: null,
    },
  });
  if (!result.ok) return { kind: "invalid", errors: result.errors };
  const dependencies: Dependency[] = [];
  const messages: string[] = [];
  if (!supplierErpId) addSupplier(src.supplier, dependencies, messages);
  addGroups(missingGroups(result.payload.lines, links), dependencies, messages);
  if (dependencies.length) return { kind: "waiting", dependencies, message: messages.join(" ") };

  // mapInvoice siempre completa gross_total, aunque el contrato de ERP Sync lo declare opcional.
  const sendTotal = formatCents(result.payload.lines.reduce(
    (total, line) => total + toTenThousandths(line.gross_total!), BigInt(0),
  ));
  let brTotal: string | undefined;
  const warnings: string[] = [];
  if (src.total !== undefined) {
    try {
      brTotal = formatCents(toTenThousandths(src.total));
    } catch {
      return invalid("El total de la factura en BuildReq no es válido.");
    }
    const difference = toTenThousandths(brTotal) - toTenThousandths(sendTotal);
    if (difference > BigInt(100) || difference < -BigInt(100)) {
      warnings.push(`El total que se envía (L ${sendTotal}) no coincide con el total de la factura en BuildReq (L ${brTotal}).`);
    }
  }
  return withReview(
    { kind: "ready", body: result.payload, lookupCode: result.payload.code },
    { ...(brTotal === undefined ? {} : { brTotal }), sendTotal, warnings },
  );
}

function percentageKey(value: string | null): string {
  try {
    return normalizePercentage(value ?? "");
  } catch {
    // El mapeador informa los porcentajes inválidos.
    return value ?? "";
  }
}

function fourDecimals(value: bigint): string {
  const magnitude = value < BigInt(0) ? -value : value;
  const scale = BigInt(10000);
  return `${value < BigInt(0) ? "-" : ""}${magnitude / scale}.${(magnitude % scale).toString().padStart(4, "0")}`;
}

export function assembleRetentionBuild(src: RetentionSource | null, links: LinkLookup): BuildResult {
  if (!src) return invalid("La retención ya no existe en BuildReq.");
  if (src.cancelled) return invalid("La retención está anulada en BuildReq.");
  const groups = new Map<string, { percentage: string | null; amount: bigint }>();
  for (const line of src.lines) {
    const group = groups.get(line.retentionCode);
    if (group && percentageKey(group.percentage) !== percentageKey(line.percentage)) {
      return invalid(`La retención ${line.retentionCode} tiene porcentajes distintos en la misma factura.`);
    }
    let amount: bigint;
    try {
      amount = toTenThousandths(line.amount);
    } catch {
      return invalid(`El monto de la retención ${line.retentionCode} no es válido.`);
    }
    if (group) group.amount += amount;
    else groups.set(line.retentionCode, { percentage: line.percentage, amount });
  }
  const invoiceErpId = links("invoice", String(src.invoiceId));
  const result = mapRetention({
    ...src,
    invoiceErpId: invoiceErpId ?? PENDING_REMOTE_ID,
    postingDate: toBrDate(src.documentDate), dueDate: toBrDate(src.documentDate),
    fiscal: fiscalData(src.fiscal),
    lines: Array.from(groups, ([retentionTaxCode, group]) => ({
      retentionTaxCode, ratePercent: group.percentage ?? "", amount: fourDecimals(group.amount),
    })),
  });
  if (!result.ok) return { kind: "invalid", errors: result.errors };
  const { body, expectedTotal } = result.payload;
  const dependencies: Dependency[] = [];
  const messages: string[] = [];
  if (!invoiceErpId) {
    dependencies.push({ kind: "invoice.create", entityType: "invoice", entityId: String(src.invoiceId) });
    messages.push("La factura todavía no está registrada en ERP Sync.");
  }
  addGroups(missingGroups(body.lines, links), dependencies, messages);
  return dependencies.length
    ? { kind: "waiting", dependencies, message: messages.join(" ") }
    : withReview(
        { kind: "ready", body, lookupCode: body.code, expectedTotal },
        {
          brTotal: expectedTotal, sendTotal: expectedTotal,
          warnings: [`ERP Sync calcula el monto con el porcentaje; se comparará con L ${expectedTotal} cuando SAP lo confirme.`],
        },
      );
}

export function assemblePaymentBuild(src: PaymentSource | null, links: LinkLookup): BuildResult {
  if (!src) return invalid("El pago ya no existe en BuildReq.");
  if (src.cancelled) return invalid("El pago está anulado en BuildReq.");
  if (!src.supplier) return invalid("El pago no tiene proveedor.");
  const supplierErpId = links("supplier", String(src.supplier.id));
  const invoiceIds = Array.from(new Set(src.allocations.map(line => line.invoiceId)));
  const invoiceLinks = new Map(invoiceIds.map(id => [id, links("invoice", String(id))]));
  const result = mapPayment({
    ...src, supplierErpId: supplierErpId ?? PENDING_REMOTE_ID,
    postingDate: toBrDate(src.postingDate), transferDate: toBrDate(src.transferDate),
    allocations: src.allocations.map(line => ({
      invoiceErpId: invoiceLinks.get(line.invoiceId) ?? PENDING_REMOTE_ID, amount: line.amount,
    })),
  });
  if (!result.ok) return { kind: "invalid", errors: result.errors };
  const dependencies: Dependency[] = [];
  const messages: string[] = [];
  if (!supplierErpId) addSupplier(src.supplier, dependencies, messages);
  const missing = invoiceIds.filter(id => !invoiceLinks.get(id));
  if (missing.length) {
    dependencies.push(...missing.map(id => ({
      kind: "invoice.create" as const, entityType: "invoice", entityId: String(id),
    })));
    messages.push(`Faltan facturas en ERP Sync: ${missing.join(", ")}.`);
  }
  return dependencies.length
    ? { kind: "waiting", dependencies, message: messages.join(" ") }
    : withReview(
        { kind: "ready", body: result.payload, lookupCode: result.payload.code },
        { brTotal: result.payload.total, sendTotal: result.payload.total, warnings: [] },
      );
}

export function unsupportedBuild(kind: "credit_note.create" | "reconciliation.create"): BuildResult {
  return invalid(kind === "credit_note.create"
    ? "El envío de notas de crédito todavía no está conectado en BuildReq."
    : "El envío de conciliaciones todavía no está conectado en BuildReq.");
}
