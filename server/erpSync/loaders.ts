import { alias } from "drizzle-orm/pg-core";
import { isForeignPurchasePilot, FOREIGN_PILOT_MESSAGE } from "./foreignPilot";
import { asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import {
  financialGroups, invoiceItems, invoiceRetentions, invoices, projects,
  purchaseOrderItems, salesTaxes, sapCatalog, suppliers, taxRetentions, treasuryPaymentItems,
} from "../../drizzle/schema";
import { financialNoteConcepts } from "../../drizzle/financial-notes-schema";
import { retentionDocuments } from "../../drizzle/retention-documents-schema";
import { getDb } from "../db";
import {
  assembleFinancialGroupBuild, assembleInvoiceBuild, assemblePaymentBuild,
  assembleRetentionBuild, assembleSupplierBuild, unsupportedBuild,
  type InvoiceSource, type LinkLookup, type PaymentSource, type RetentionSource,
} from "./assemble";
import { buildInvoiceClassificationPreview, invoiceErpGroup, isPilotClassification, PILOT_PREVIEW_MESSAGE } from "./invoiceClassificationPreview";
import type { ErpSyncOperation } from "./policy";
import type { BuildResult } from "./worker";

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type LinkKey = [entityType: string, entityId: string];
const noLinks: LinkLookup = () => null;
const supplierFields = {
  id: suppliers.id, supplierCode: suppliers.supplierCode, name: suppliers.name,
  rtn: suppliers.rtn, isActive: suppliers.isActive, isLocal: suppliers.isLocal,
};

async function loadLinks(db: Database, keys: LinkKey[]): Promise<LinkLookup> {
  const unique = new Map(keys.map(key => [JSON.stringify(key), key]));
  if (!unique.size) return noLinks;
  const tuples = Array.from(unique.values(), ([type, id]) => sql`(${type}, ${id})`);
  const result = await db.execute<{
    entity_type: string; entity_id: string; remote_id: string;
  }>(sql`
    SELECT entity_type, entity_id, remote_id FROM private.erp_sync_links
    WHERE (entity_type, entity_id) IN (${sql.join(tuples, sql`, `)})
  `);
  const links = new Map(result.rows.map(row => [
    JSON.stringify([row.entity_type, row.entity_id]), row.remote_id,
  ]));
  return (type, id) => links.get(JSON.stringify([type, id])) ?? null;
}

const appliedFinancialGroup = alias(financialGroups, "invoice_applied_financial_group");

async function loadInvoiceFinancialLines(db: Database, id: number) {
  const rows = await db.select({
    itemCode: sql<string>`coalesce(${invoiceItems.currentSapItemCode}, ${invoiceItems.originalSapItemCode}, ${invoiceItems.itemName})`,
    invoiceClassification: invoiceItems.financialClassification,
    orderClassification: purchaseOrderItems.financialClassification,
    appliedGroup: {
      code: appliedFinancialGroup.financialGroupCode,
      level2Code: appliedFinancialGroup.codN2,
      level4Code: appliedFinancialGroup.level4Code,
      account: appliedFinancialGroup.sapAccountCode,
    },
    group: {
      code: financialGroups.financialGroupCode,
      description: financialGroups.financialGroupDescription,
      level2Code: financialGroups.codN2,
      level4Code: financialGroups.level4Code,
      account: financialGroups.sapAccountCode,
    },
    taxCode: invoiceItems.taxCode,
    total: invoiceItems.total,
  }).from(invoiceItems)
    .leftJoin(purchaseOrderItems, eq(purchaseOrderItems.id, invoiceItems.purchaseOrderItemId))
    .leftJoin(appliedFinancialGroup, eq(appliedFinancialGroup.financialGroupCode,
      sql<string>`coalesce(${invoiceItems.financialClassification}, ${purchaseOrderItems.financialClassification})->>'appliedGroupCode'`
    ))
    .leftJoin(sapCatalog, eq(sapCatalog.itemCode, invoiceItems.currentSapItemCode))
    .leftJoin(financialGroups, eq(financialGroups.financialGroupCode, sapCatalog.financialGroupCode))
    .where(eq(invoiceItems.invoiceId, id)).orderBy(asc(invoiceItems.id));
  return rows.map(row => {
    const classification = row.invoiceClassification ?? row.orderClassification;
    return {
      itemCode: row.itemCode, taxCode: row.taxCode, total: row.total,
      ...invoiceErpGroup(classification, row.group, row.appliedGroup),
    };
  });
}

export async function readInvoiceClassificationPreview(
  invoiceId: number,
  assertAccess: (invoice: { projectId: number; status: string }) => void
) {
  const db = await getDb();
  if (!db) throw new Error("La base de datos de BuildReq no está disponible.");
  const [invoice] = await db.select({ projectId: invoices.projectId, status: invoices.status, currency: invoices.currency }).from(invoices)
    .where(eq(invoices.id, invoiceId)).limit(1);
  if (!invoice) return null;
  assertAccess(invoice);
  const preview = buildInvoiceClassificationPreview(await loadInvoiceFinancialLines(db, invoiceId));
  if (await isForeignPurchasePilot(db,"invoice",invoiceId)) {
    preview.pilot = true;
    preview.messages.push(FOREIGN_PILOT_MESSAGE);
  }
  return { currency: invoice.currency, ...preview };
}

async function loadInvoice(db: Database, id: number): Promise<BuildResult> {
  const [row] = await db.select({
    invoice: invoices, supplier: supplierFields, projectCode: projects.sapProjectCode,
  }).from(invoices)
    .leftJoin(suppliers, eq(suppliers.id, invoices.supplierId))
    .leftJoin(projects, eq(projects.id, invoices.projectId))
    .where(eq(invoices.id, id)).limit(1);
  if (!row) return assembleInvoiceBuild(null, noLinks);
  const lines = await loadInvoiceFinancialLines(db, id);
  const taxes = await db.select({ code: salesTaxes.taxCode, erpCode: salesTaxes.erpCode })
    .from(salesTaxes).where(isNotNull(salesTaxes.erpCode));
  const invoice = row.invoice;
  const source: InvoiceSource = {
    id, code: invoice.invoiceDocumentNumber, currency: invoice.currency,
    total: invoice.total,
    cancelled: invoice.status === "anulada", supplier: row.supplier,
    projectCode: row.projectCode, postingDate: invoice.postingDate,
    dueDate: invoice.documentDueDate, isFiscalDocument: invoice.isFiscalDocument,
    fiscal: {
      fiscalNumber: invoice.invoiceNumber, authorizationCode: invoice.cai,
      rangeStart: invoice.documentRangeStart, rangeEnd: invoice.documentRangeEnd,
      issuanceDeadline: invoice.emissionDeadline,
    },
    lines,
    taxErpCodes: Object.fromEntries(taxes.flatMap(tax =>
      tax.erpCode === null ? [] : [[tax.code, tax.erpCode]])),
  };
  const keys: LinkKey[] = row.supplier ? [["supplier", String(row.supplier.id)]] : [];
  for (const line of lines) {
    if (line.financialGroupCode) keys.push(["financial_group", line.financialGroupCode.trim()]);
  }
  return assembleInvoiceBuild(source, await loadLinks(db, keys));
}

async function loadRetention(db: Database, id: number): Promise<BuildResult> {
  const [row] = await db.select({ invoice: invoices, projectCode: projects.sapProjectCode })
    .from(invoices).leftJoin(projects, eq(projects.id, invoices.projectId))
    .where(eq(invoices.id, id)).limit(1);
  if (!row) return assembleRetentionBuild(null, noLinks);
  if ((await loadInvoiceFinancialLines(db, id)).some(isPilotClassification)) {
    return { kind: "invalid", errors: [PILOT_PREVIEW_MESSAGE] };
  }
  const lines = await db.select({
    retentionCode: invoiceRetentions.retentionCode,
    percentage: invoiceRetentions.percentage, amount: invoiceRetentions.amount,
  }).from(invoiceRetentions).where(eq(invoiceRetentions.invoiceId, id))
    .orderBy(asc(invoiceRetentions.id));
  const groups = await db.select({
    taxCode: taxRetentions.taxCode, code: financialGroups.financialGroupCode,
    description: financialGroups.financialGroupDescription,
  }).from(taxRetentions)
    .innerJoin(financialNoteConcepts, eq(financialNoteConcepts.retentionCatalogId, taxRetentions.id))
    .innerJoin(financialGroups, eq(financialGroups.financialGroupCode, financialNoteConcepts.financialGroupCode));
  // Priorizar el documento vigente; si no hay, el último permite detectar la anulación.
  const [document] = await db.select({
    documentNumber: retentionDocuments.documentNumber,
    documentDate: retentionDocuments.documentDate, status: retentionDocuments.status,
  }).from(retentionDocuments).where(eq(retentionDocuments.invoiceId, id))
    .orderBy(
      asc(sql`case when ${retentionDocuments.status} = 'registrada' then 0 else 1 end`),
      desc(retentionDocuments.id),
    ).limit(1);
  const invoice = row.invoice;
  const activeDocument = document?.status === "registrada" ? document : undefined;
  const source: RetentionSource = {
    invoiceId: id,
    code: activeDocument ? activeDocument.documentNumber : invoice.retentionReceiptNumber,
    documentDate: activeDocument ? activeDocument.documentDate : invoice.retentionDocumentDate,
    cancelled: document?.status === "anulada", projectCode: row.projectCode,
    fiscal: {
      fiscalNumber: invoice.retentionReceiptNumber, authorizationCode: invoice.retentionCai,
      rangeStart: invoice.retentionDocumentRangeStart, rangeEnd: invoice.retentionDocumentRangeEnd,
      issuanceDeadline: invoice.retentionEmissionDeadline,
    },
    // No inventar un código para filas antiguas sin catálogo: el mapeador las bloqueará.
    lines: lines.map(line => ({ ...line, retentionCode: line.retentionCode ?? "" })),
    retentionGroups: Object.fromEntries(groups.map(group => [
      group.taxCode, { code: group.code, description: group.description },
    ])),
  };
  const keys: LinkKey[] = [["invoice", String(id)]];
  for (const line of source.lines) {
    const code = source.retentionGroups[line.retentionCode.trim()]?.code;
    if (code) keys.push(["financial_group", code.trim()]);
  }
  return assembleRetentionBuild(source, await loadLinks(db, keys));
}

async function loadPayment(db: Database, id: number): Promise<BuildResult> {
  const [row] = await db.select({
    item: treasuryPaymentItems, invoice: invoices,
    supplier: supplierFields, projectCode: projects.sapProjectCode,
  }).from(treasuryPaymentItems)
    .leftJoin(invoices, eq(invoices.id, treasuryPaymentItems.invoiceId))
    .leftJoin(suppliers, eq(suppliers.id, invoices.supplierId))
    .leftJoin(projects, eq(projects.id, invoices.projectId))
    .where(eq(treasuryPaymentItems.id, id)).limit(1);
  if (!row) return assemblePaymentBuild(null, noLinks);
  if (row.item.status === "revertida") {
    return { kind: "invalid", errors: ["El pago está anulado en BuildReq."] };
  }
  if (!row.invoice) {
    return { kind: "invalid", errors: ["El pago no tiene una factura asociada en BuildReq."] };
  }
  if ((await loadInvoiceFinancialLines(db, row.invoice.id)).some(isPilotClassification)) {
    return { kind: "invalid", errors: [PILOT_PREVIEW_MESSAGE] };
  }
  const source: PaymentSource = {
    id, code: `PAG-${String(id).padStart(8, "0")}`, currency: row.invoice.currency,
    cancelled: false, supplier: row.supplier, projectCode: row.projectCode,
    postingDate: row.item.accountedAt, transferDate: row.item.bankPaidDate,
    bankReference: row.item.bankReference, transferAccount: null,
    total: row.item.bankPaidAmount ?? "",
    allocations: [{ invoiceId: row.invoice.id, amount: row.item.bankPaidAmount ?? "" }],
  };
  const keys: LinkKey[] = [["invoice", String(row.invoice.id)]];
  if (row.supplier) keys.unshift(["supplier", String(row.supplier.id)]);
  return assemblePaymentBuild(source, await loadLinks(db, keys));
}

export function createBuildPayload(): (op: ErpSyncOperation) => Promise<BuildResult> {
  return async op => {
    if (op.kind === "credit_note.create" || op.kind === "reconciliation.create") {
      return unsupportedBuild(op.kind);
    }
    const db = await getDb();
    if (!db) throw new Error("La base de datos de BuildReq no está disponible.");
    if (op.kind === "invoice.create" || op.kind === "retention.create" || op.kind === "payment.create") {
      if (await isForeignPurchasePilot(db, op.kind === "payment.create" ? "payment" : "invoice", Number(op.entityId))) {
        return {kind:"invalid",errors:[FOREIGN_PILOT_MESSAGE]};
      }
    }
    switch (op.kind) {
      case "supplier.upsert": {
        const [supplier] = await db.select(supplierFields).from(suppliers)
          .where(eq(suppliers.id, Number(op.entityId))).limit(1);
        return assembleSupplierBuild(supplier ?? null);
      }
      case "item.upsert": {
        const [group] = await db.select({
          financialGroupCode: financialGroups.financialGroupCode,
          level4Code: financialGroups.level4Code,
          financialGroupDescription: financialGroups.financialGroupDescription,
          isActive: financialGroups.isActive, sapAccountCode: financialGroups.sapAccountCode,
        }).from(financialGroups).where(eq(financialGroups.financialGroupCode, op.entityId)).limit(1);
        return assembleFinancialGroupBuild(group ?? null);
      }
      case "invoice.create": return loadInvoice(db, Number(op.entityId));
      case "retention.create": return loadRetention(db, Number(op.entityId));
      case "payment.create": return loadPayment(db, Number(op.entityId));
    }
  };
}
