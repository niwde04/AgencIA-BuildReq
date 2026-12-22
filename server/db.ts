import { checkForeignReceiptAllocations, readForeignReceiptAllocations, storeForeignReceiptAllocations, type ForeignReceiptAllocation } from "./foreignReceiptAllocations";
import { assertContractualInvoiceReady, getContractualInvoiceContext, getInvoiceAdvanceReconciliationMap, lockInvoiceAdvanceOrder, prepareContractualAmortization, saveContractualSnapshot } from "./contractualAdvances";
import { enrollNewInvoiceSettlement, getInvoiceSettlementMap } from "./invoiceSettlement";
import { hasInvoiceQualityReversal } from "./invoiceReversals";
import { TRPCError } from "@trpc/server";
import {
  omitUserProfileFields,
  selectPublicUserColumns,
  type PublicUser,
} from "./userPublicProjection";
import * as purchaseOrderBilling from "./purchaseOrderBilling";
import { getOrderFinancialPreview } from "./orderFinancialClassification";
import { getContractBillingDecision } from "../shared/purchase-order-billing";
import { getFixedAssetExportDescription } from "./fixedAssetExportDescriptions";
import { createHash, randomBytes } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";
import {
  eq,
  and,
  desc,
  asc,
  sql,
  count,
  sum,
  ilike,
  or,
  inArray,
  notInArray,
  isNotNull,
  isNull,
  gte,
  lte,
  getTableColumns,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { alias } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { financialNoteConcepts } from "../drizzle/financial-notes-schema";
import {
  normalizeOpeningBalanceItems,
  type OpeningBalanceItemInput,
} from "../shared/opening-balances";
import { isRetiredOpeningBalanceNumber } from "../shared/opening-balance-numbering";
import {
  getInventoryPendingScopeKey,
  loadInventoryPendingQuantitiesByScope,
} from "../shared/inventory-pending";
import {
  assertValidTransferConversionDestination,
  TransferConversionValidationError,
} from "./transferConversionValidation";
import {
  getInternalRelocationDestinationError,
  getInternalRelocationReason,
  getTransferMovementKind,
  isInternalRelocationLine,
  isSameTransferScope,
  sameStorageLocation,
} from "../shared/internal-relocations";
import {
  assertConfirmedTransferCanBeCancelled,
  ConfirmedTransferCancellationError,
} from "./confirmedTransferCancellation";
import { canCancelConfirmedTransfer } from "../shared/confirmed-transfer-cancellation";
import { assertWarehouseExitAttachmentsMutable } from "./warehouseExitAccess";
import {
  InsertUser,
  User,
  users,
  systemSettings,
  userProjectAssignments,
  warehouseUserAssignments,
  projectWarehouseAssignments,
  projects,
  projectSubprojects,
  materialRequests,
  requestItems,
  supplyFlowRecords,
  purchaseRequests,
  purchaseRequestItems,
  purchaseOrders,
  procurementApprovalHistory,
  purchaseOrderDigitalSeals,
  purchaseOrderAuditLogs,
  purchaseOrderItems,
  transferRequests,
  transferRequestItems,
  transfers,
  remissionGuides,
  receipts,
  receiptItems,
  receiptOtherCharges,
  invoices,
  purchaseOrderAdvanceApplications,
  purchaseOrderAdvances,
  treasuryPaymentBatches,
  treasuryPaymentItems,
  invoiceItems,
  invoiceOtherCharges,
  invoiceDocumentAdjustments,
  invoiceRetentions,
  salesTaxes,
  taxRetentions,
  warehouseExits,
  warehouseExitItems,
  openingBalances,
  openingBalanceItems,
  reverseLogistics,
  reverseLogisticsItems,
  attachments,
  notifications,
  inventoryItems,
  sapSyncLog,
  invitations,
  invitationProjectAssignments,
  financialGroups,
  sapCatalog,
  suppliers,
  supplierFiscalDocumentRanges,
  retentionFiscalDocumentRanges,
  supplierContacts,
  supplierDocumentTypes,
  supplierDocuments,
  warehouses,
} from "../drizzle/schema";
import type {
  InsertProject,
  InsertProjectSubproject,
  ProjectSubproject,
  InsertMaterialRequest,
  InsertRequestItem,
  InsertSupplyFlowRecord,
  InsertPurchaseRequest,
  InsertPurchaseRequestItem,
  InsertPurchaseOrder,
  InsertProcurementApprovalHistory,
  InsertPurchaseOrderAuditLog,
  InsertPurchaseOrderItem,
  InsertTransferRequest,
  InsertTransferRequestItem,
  InsertTransfer,
  InsertRemissionGuide,
  InsertReceipt,
  InsertReceiptItem,
  InsertReceiptOtherCharge,
  InsertInvoice,
  InsertInvoiceItem,
  InsertInvoiceOtherCharge,
  InsertInvoiceDocumentAdjustment,
  InsertInvoiceRetention,
  InsertSalesTax,
  InsertTaxRetention,
  InsertWarehouseExit,
  InsertWarehouseExitItem,
  InsertOpeningBalance,
  InsertReverseLogistic,
  InsertReverseLogisticItem,
  InsertAttachment,
  InsertNotification,
  InsertInventoryItem,
  InventoryItem,
  InsertSapSyncLogEntry,
  Invitation,
  InsertInvitation,
  InsertFinancialGroup,
  InsertSapCatalogItem,
  InsertSupplier,
  InsertSupplierFiscalDocumentRange,
  InsertRetentionFiscalDocumentRange,
  Invoice,
  Supplier,
  InsertSupplierContact,
  InsertSupplierDocumentType,
  InsertSupplierDocument,
  SupplierDocumentType,
  SupplierDocument,
  Attachment,
  InsertWarehouse,
  Warehouse,
  OpeningBalance,
} from "../drizzle/schema";
import type { DmcReportSourceInvoice } from "../shared/dmc-report";
import type { SystemPurchaseOrderLine } from "../shared/system-workbook-report";
import {
  calculateInvoiceDocumentAdjustments,
  calculateInvoiceNetPayable,
  getInvoiceBaseIsvAmount,
  type InvoiceDocumentAdjustmentInput,
} from "../shared/invoice-document-adjustments";
import {
  getBuildReqRoleLabel,
  type BuildReqRole,
} from "@shared/buildreq-roles";
export type { BuildReqRole } from "@shared/buildreq-roles";
import type { PurchaseOrderSealType } from "@shared/purchase-order-seals";
import {
  formatApprovalSnapshotAmount,
  getRuntimeProcurementApprovalSettings,
  getPurchaseOrderApprovalReadinessError,
  isPurchaseOrderDraftLike,
  isPurchaseRequestDraftLike,
  isPurchaseOrderApprovalEnabled,
  isPurchaseRequestApprovalEnabled,
  PROCUREMENT_APPROVALS_DISABLED_MESSAGE,
  PURCHASE_ORDER_APPROVED_SNAPSHOT_ACTIONS,
  DEFAULT_PROCUREMENT_APPROVAL_SETTINGS,
  purchaseOrderRequiresApproval,
  setRuntimeProcurementApprovalSettings,
  summarizePurchaseRequestApprovalItems,
  type ProcurementApprovalSettings,
} from "@shared/procurement-approvals";
import {
  getEffectiveSupplierFiscalProfile,
  getSupplierAccountPaymentCertificateStatus,
  getSupplierRetentionPolicy,
  resolveInvoiceItemAllowsTaxWithholding,
  SUPPLIER_ACCOUNT_PAYMENT_CERTIFICATE_CODES,
} from "../shared/supplier-documents";
import {
  articleRt15Amount,
  getArticleRt15Issue,
  isArticleRt15Retention,
  isRt15Code,
  requiresArticleRt15,
} from "@shared/article-isv-retention";
import { ENV } from "./_core/env";
import {
  buildEmailPreview,
  buildProcurementPdfBase64,
  buildPurchaseOrderPrintPdfBase64,
  buildSimplePdfBase64,
} from "./_core/documents";
import {
  calculatePurchaseOrderLineAmounts,
  DEFAULT_SALES_TAXES,
  formatPurchaseOrderCurrency,
  formatPurchaseOrderPaymentMethodPrintLabel,
  formatPurchaseOrderUnitPrice,
  getPurchaseCurrencyLabel,
  getPurchaseOrderContractSummary,
  getPurchaseOrderFiscalSummaryRows,
  getPurchaseOrderTaxSelectionError,
  normalizePurchaseOrderTaxCode,
  parsePurchaseOrderAdditionalTaxCodes,
  parsePurchaseOrderTaxBreakdown,
  roundPurchaseOrderDisplayMoney,
  summarizePurchaseOrderLines,
  type PurchaseOrderTaxBreakdownEntry,
  type PurchaseCurrency,
  type SalesTaxCatalogItem,
} from "@shared/purchase-orders";
import {
  isIssuedFixedAssetOrder,
  isProvisionalFixedAssetCode,
  normalizeFixedAssetDetails,
  type FixedAssetDetail,
} from "@shared/fixed-assets";
import { isTemporaryFixedAssetPurchaseLine } from "@shared/material-requests";
import {
  normalizeArticleDescription,
  normalizeOptionalArticleDescription,
} from "@shared/article-descriptions";
import {
  INVENTORY_POSTED_RECEIPT_STATUSES,
  isPurchaseOrderNonInventoryLine,
} from "@shared/receipt-inventory";
import {
  isReceiptArticleSubstitution,
  normalizeReceiptArticleIdentity,
  normalizeReceiptArticleValue,
} from "@shared/receipt-substitutions";
import { extractSapItemGroupCode } from "@shared/sap-item-codes";
import {
  normalizeInventoryUnitValue,
  normalizeUnitValue,
  resolveArticleTranslationUnit,
} from "@shared/units";
import {
  getDemoImportWorkload,
  type ParsedDemoImportPayload,
} from "./_core/demoData";
import {
  buildSupplierExcelImportAnalysis,
  parseSupplierExcelWorkbook,
  summarizeSupplierExcelImportAnalysis,
  type SupplierExcelFileInput,
} from "./_core/supplierExcelImport";
import {
  formatCaiInput,
  formatInvoiceNumberInput,
  getFiscalInvoiceNumberKey,
  isFiscalInvoiceRangeOrdered,
  isInvoiceNumberWithinFiscalRange,
  isValidCai,
  isValidInvoiceNumber,
  normalizeFiscalRtn,
} from "@shared/invoices";
import { isTreasuryItemBlockingInvoiceReview } from "./invoiceReview";
import { allocateNextSapItemCode } from "./sapItemCodeAllocator";
import {
  confirmInvoiceArticleCosts,
  recordReceiptArticleCosts,
  refreshReceiptArticleCostDates,
  voidReceiptArticleCosts,
} from "./articleCostHistory";
import {
  invalidateDatabaseRequestCache,
  memoizeDatabaseRequest,
  recordDatabaseQuery,
} from "./_core/databaseRequestContext";

const purchaseRequestColumns = getTableColumns(purchaseRequests);
const {
  printedDocumentContent: _purchaseRequestPrintedDocumentContent,
  ...lightPurchaseRequestColumns
} = purchaseRequestColumns;
const purchaseOrderColumns = getTableColumns(purchaseOrders);
const {
  printedDocumentContent: _purchaseOrderPrintedDocumentContent,
  ...lightPurchaseOrderColumns
} = purchaseOrderColumns;
const warehouseExitColumns = getTableColumns(warehouseExits);
const {
  printedDocumentContent: _warehouseExitPrintedDocumentContent,
  ...lightWarehouseExitColumns
} = warehouseExitColumns;

function selectPurchaseRequestColumns(
  includePrintedDocumentContent = true
): any {
  return {
    ...(includePrintedDocumentContent
      ? purchaseRequestColumns
      : lightPurchaseRequestColumns),
    ...(includePrintedDocumentContent
      ? {}
      : { printedDocumentContent: sql<string | null>`null` }),
    hasPrintedDocument: sql<boolean>`${purchaseRequests.printedDocumentContent} is not null`,
  };
}

function selectPurchaseOrderColumns(includePrintedDocumentContent = true): any {
  return {
    ...(includePrintedDocumentContent
      ? purchaseOrderColumns
      : lightPurchaseOrderColumns),
    ...(includePrintedDocumentContent
      ? {}
      : { printedDocumentContent: sql<string | null>`null` }),
    hasPrintedDocument: sql<boolean>`${purchaseOrders.printedDocumentContent} is not null`,
  };
}

function selectWarehouseExitColumns(includePrintedDocumentContent = true): any {
  return {
    ...(includePrintedDocumentContent
      ? warehouseExitColumns
      : lightWarehouseExitColumns),
    ...(includePrintedDocumentContent
      ? {}
      : { printedDocumentContent: sql<string | null>`null` }),
    hasPrintedDocument: sql<boolean>`${warehouseExits.printedDocumentContent} is not null`,
  };
}

const DEFAULT_DATABASE_POOL_MAX = 4;
let _pool: Pool | null = null;
let _db: ReturnType<typeof drizzle> | null = null;
const databaseTransactionScope = new AsyncLocalStorage<
  ReturnType<typeof drizzle>
>();

function getDatabasePoolMax() {
  const configured = Number.parseInt(process.env.DATABASE_POOL_MAX ?? "", 10);
  return Number.isInteger(configured) && configured > 0
    ? configured
    : DEFAULT_DATABASE_POOL_MAX;
}

function instrumentDatabasePool(pool: Pool) {
  const originalQuery = pool.query.bind(pool);

  (pool as any).query = (...args: any[]) => {
    const queryText =
      typeof args[0] === "string"
        ? args[0]
        : typeof args[0]?.text === "string"
          ? args[0].text
          : undefined;
    const startedAt = performance.now();
    const callbackIndex =
      typeof args[args.length - 1] === "function" ? args.length - 1 : -1;

    if (callbackIndex >= 0) {
      const callback = args[callbackIndex];
      args[callbackIndex] = (error: unknown, result: any) => {
        recordDatabaseQuery({
          queryText,
          durationMs: performance.now() - startedAt,
          rows: Number(result?.rowCount ?? result?.rows?.length ?? 0),
        });
        callback(error, result);
      };
      return (originalQuery as any)(...args);
    }

    const result = (originalQuery as any)(...args) as Promise<any>;
    return result.then(
      value => {
        recordDatabaseQuery({
          queryText,
          durationMs: performance.now() - startedAt,
          rows: Array.isArray(value)
            ? value.reduce(
                (total, entry) =>
                  total + Number(entry?.rowCount ?? entry?.rows?.length ?? 0),
                0
              )
            : Number(value?.rowCount ?? value?.rows?.length ?? 0),
        });
        return value;
      },
      error => {
        recordDatabaseQuery({
          queryText,
          durationMs: performance.now() - startedAt,
          rows: 0,
        });
        throw error;
      }
    );
  };
}

export async function getDb(): Promise<ReturnType<typeof drizzle> | null> {
  const scopedDb = databaseTransactionScope.getStore();
  if (scopedDb) return scopedDb;

  if (!_db && process.env.DATABASE_URL) {
    try {
      _pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        max: getDatabasePoolMax(),
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 10_000,
      });
      instrumentDatabasePool(_pool);
      _pool.on("error", error => {
        console.error("[Database] Idle connection error:", error);
      });
      _db = drizzle(_pool);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _pool = null;
      _db = null;
    }
  }
  return _db;
}

export async function withProcurementTransaction<T>(operation: () => Promise<T>): Promise<T> {
  if (databaseTransactionScope.getStore()) return operation();
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  return db.transaction(tx => databaseTransactionScope.run(tx as any, operation));
}

export const DUPLICATE_SUPPLIER_FISCAL_INVOICE_MESSAGE =
  "El número de factura fiscal ya está registrado para este proveedor";

export class DuplicateSupplierFiscalInvoiceError extends Error {
  readonly code = "SUPPLIER_FISCAL_INVOICE_DUPLICATE";

  constructor() {
    super(DUPLICATE_SUPPLIER_FISCAL_INVOICE_MESSAGE);
    this.name = "DuplicateSupplierFiscalInvoiceError";
  }
}

export function isDuplicateSupplierFiscalInvoiceError(error: unknown) {
  let current: unknown = error;

  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (current instanceof DuplicateSupplierFiscalInvoiceError) return true;
    if (typeof current !== "object") return false;

    const record = current as Record<string, unknown>;
    if (record.code === "SUPPLIER_FISCAL_INVOICE_DUPLICATE") return true;
    if (
      record.code === "23505" &&
      (record.constraint === "supplier_fiscal_invoice_number_unique" ||
        String(record.message ?? "").includes(
          DUPLICATE_SUPPLIER_FISCAL_INVOICE_MESSAGE
        ))
    ) {
      return true;
    }

    current = record.cause;
  }

  return false;
}

async function assertSupplierFiscalInvoiceNumberAvailable(params: {
  supplierId?: number | null;
  invoiceNumber?: string | null;
  excludeInvoiceId?: number;
}) {
  const invoiceNumberKey = getFiscalInvoiceNumberKey(params.invoiceNumber);
  if (!params.supplierId || !invoiceNumberKey) return;

  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const conditions = [
    eq(invoices.supplierId, params.supplierId),
    eq(invoices.isFiscalDocument, true),
    sql`${invoices.status} <> 'anulada'`,
    sql`regexp_replace(coalesce(${invoices.invoiceNumber}, ''), '[^0-9]', '', 'g') = ${invoiceNumberKey}`,
  ];
  if (params.excludeInvoiceId) {
    conditions.push(sql`${invoices.id} <> ${params.excludeInvoiceId}`);
  }

  const [duplicate] = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(...conditions))
    .limit(1);

  if (duplicate) throw new DuplicateSupplierFiscalInvoiceError();
}

function toProcurementApprovalSettings(
  settings?: typeof systemSettings.$inferSelect | null
): ProcurementApprovalSettings {
  if (!settings) return { ...DEFAULT_PROCUREMENT_APPROVAL_SETTINGS };
  return {
    purchaseRequestApprovalsEnabled:
      settings.purchaseRequestApprovalsEnabled === true,
    purchaseOrderApprovalsEnabled:
      settings.purchaseOrderApprovalsEnabled === true,
    purchaseOrderApprovalMinimumHnl: Number(
      settings.purchaseOrderApprovalMinimumHnl
    ),
    purchaseOrderApprovalMinimumUsd: Number(
      settings.purchaseOrderApprovalMinimumUsd
    ),
    updatedAt: settings.updatedAt,
  };
}

const PROCUREMENT_APPROVAL_SETTINGS_TTL_MS = 60_000;
let procurementApprovalSettingsCache: {
  value: ProcurementApprovalSettings;
  expiresAt: number;
} | null = null;
let procurementApprovalSettingsPending: Promise<ProcurementApprovalSettings> | null =
  null;

function cacheProcurementApprovalSettings(value: ProcurementApprovalSettings) {
  const runtimeValue = setRuntimeProcurementApprovalSettings(value);
  procurementApprovalSettingsCache = {
    value: runtimeValue,
    expiresAt: Date.now() + PROCUREMENT_APPROVAL_SETTINGS_TTL_MS,
  };
  return runtimeValue;
}

export async function getProcurementApprovalSettings() {
  if (
    procurementApprovalSettingsCache &&
    procurementApprovalSettingsCache.expiresAt > Date.now()
  ) {
    return procurementApprovalSettingsCache.value;
  }
  if (procurementApprovalSettingsPending) {
    return procurementApprovalSettingsPending;
  }

  procurementApprovalSettingsPending = (async () => {
    const db = await getDb();
    if (!db) {
      return cacheProcurementApprovalSettings({
        ...DEFAULT_PROCUREMENT_APPROVAL_SETTINGS,
      });
    }

    try {
      const [settings] = await db
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.id, 1));
      return cacheProcurementApprovalSettings(
        toProcurementApprovalSettings(settings)
      );
    } catch {
      // During deployment the feature stays safely disabled until the system
      // settings migrations have been applied.
      return cacheProcurementApprovalSettings({
        ...DEFAULT_PROCUREMENT_APPROVAL_SETTINGS,
      });
    }
  })();

  try {
    return await procurementApprovalSettingsPending;
  } finally {
    procurementApprovalSettingsPending = null;
  }
}

export async function updatePurchaseRequestApprovalSettings(params: {
  purchaseRequestApprovalsEnabled: boolean;
  updatedByUserId: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const updatedAt = new Date();
  const [settings] = await db
    .update(systemSettings)
    .set({
      purchaseRequestApprovalsEnabled: params.purchaseRequestApprovalsEnabled,
      updatedByUserId: params.updatedByUserId,
      updatedAt,
    })
    .where(eq(systemSettings.id, 1))
    .returning();

  if (!settings) throw new Error("Configuración del sistema no disponible");

  return cacheProcurementApprovalSettings(
    toProcurementApprovalSettings(settings)
  );
}

export async function updatePurchaseOrderApprovalSettings(params: {
  purchaseOrderApprovalsEnabled: boolean;
  purchaseOrderApprovalMinimumHnl: number;
  purchaseOrderApprovalMinimumUsd: number;
  actor: ProcurementApprovalActor;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const updatedAt = new Date();
  const settings = await db.transaction(async tx => {
    const [updatedSettings] = await tx
      .update(systemSettings)
      .set({
        purchaseOrderApprovalsEnabled: params.purchaseOrderApprovalsEnabled,
        purchaseOrderApprovalMinimumHnl:
          params.purchaseOrderApprovalMinimumHnl.toFixed(2),
        purchaseOrderApprovalMinimumUsd:
          params.purchaseOrderApprovalMinimumUsd.toFixed(2),
        updatedByUserId: params.actor.id,
        updatedAt,
      })
      .where(eq(systemSettings.id, 1))
      .returning();

    if (!updatedSettings) {
      throw new Error("Configuración del sistema no disponible");
    }

    const nextSettings = toProcurementApprovalSettings(updatedSettings);
    const openApprovalOrders = await tx
      .select()
      .from(purchaseOrders)
      .where(
        or(
          and(
            eq(purchaseOrders.status, "pendiente_aprobacion"),
            eq(purchaseOrders.approvalStatus, "pendiente")
          ),
          and(
            eq(purchaseOrders.status, "rechazada"),
            eq(purchaseOrders.approvalStatus, "rechazada")
          )
        )
      );

    const openOrderItems =
      openApprovalOrders.length > 0
        ? await tx
            .select()
            .from(purchaseOrderItems)
            .where(
              inArray(
                purchaseOrderItems.purchaseOrderId,
                openApprovalOrders.map(purchaseOrder => purchaseOrder.id)
              )
            )
        : [];
    const itemsByPurchaseOrderId = new Map<number, typeof openOrderItems>();
    for (const item of openOrderItems) {
      const items = itemsByPurchaseOrderId.get(item.purchaseOrderId) ?? [];
      items.push(item);
      itemsByPurchaseOrderId.set(item.purchaseOrderId, items);
    }

    for (const purchaseOrder of openApprovalOrders) {
      const snapshot = summarizePersistedPurchaseOrder(
        purchaseOrder,
        itemsByPurchaseOrderId.get(purchaseOrder.id) ?? [],
        nextSettings
      );
      if (snapshot.requiresApproval) continue;

      const previousStatus = purchaseOrder.approvalStatus;
      const [reopened] = await tx
        .update(purchaseOrders)
        .set({
          status: "borrador",
          approvalStatus: null,
          updatedAt,
        })
        .where(
          and(
            eq(purchaseOrders.id, purchaseOrder.id),
            eq(purchaseOrders.status, purchaseOrder.status),
            eq(purchaseOrders.approvalStatus, previousStatus!)
          )
        )
        .returning({ id: purchaseOrders.id });
      if (!reopened) continue;

      await tx.insert(procurementApprovalHistory).values({
        documentType: "purchase_order",
        documentId: purchaseOrder.id,
        action: "reopened_by_settings",
        previousStatus,
        newStatus: null,
        ...getApprovalActorSnapshot(params.actor),
        comment:
          "Reabierta automáticamente por cambio en la configuración de aprobación",
        amount: snapshot.amount,
        currency: snapshot.currency,
      });
    }

    return updatedSettings;
  });

  return cacheProcurementApprovalSettings(
    toProcurementApprovalSettings(settings)
  );
}

function toAuditUser(
  user: Pick<User, "id" | "name" | "email"> | null | undefined
) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
  };
}

type AttachmentEntityType = InsertAttachment["entityType"];

function parseDecimal(value: string | number | null | undefined) {
  if (value === null || value === undefined) return 0;
  const normalized = typeof value === "number" ? value : parseFloat(value);
  return Number.isFinite(normalized) ? normalized : 0;
}

function toDecimalString(value: string | number | null | undefined) {
  return parseDecimal(value).toFixed(2);
}

function toMoneyString4(value: string | number | null | undefined) {
  return parseDecimal(value).toFixed(4);
}

function toMoneyString8(value: string | number | null | undefined) {
  return parseDecimal(value).toFixed(8);
}

function toRateString(value: string | number | null | undefined) {
  return parseDecimal(value).toFixed(4);
}

function roundMoney(value: string | number | null | undefined) {
  return Math.round((parseDecimal(value) + Number.EPSILON) * 10000) / 10000;
}

function getPendingConversionQuantity(item: {
  quantity: string | number | null | undefined;
  convertedQuantity?: string | number | null | undefined;
}) {
  return Math.max(
    parseDecimal(item.quantity) - parseDecimal(item.convertedQuantity),
    0
  );
}

function getWarehouseExitPendingQuantityForRequestItem(item: {
  quantity: string | number | null | undefined;
  deliveredQuantity?: string | number | null | undefined;
  dispatchedQuantity?: string | number | null | undefined;
  assignedFlow?: string | null | undefined;
}) {
  const requestedQuantity = Math.max(parseDecimal(item.quantity), 0);
  const alreadyDispatched = Math.max(parseDecimal(item.dispatchedQuantity), 0);
  const receivedQuantity = Math.min(
    Math.max(parseDecimal(item.deliveredQuantity), 0),
    requestedQuantity
  );
  const dispatchableQuantity =
    item.assignedFlow === "despacho_bodega"
      ? requestedQuantity
      : receivedQuantity;

  return Math.max(dispatchableQuantity - alreadyDispatched, 0);
}

function getOpenQuantity(item: {
  quantity: string | number | null | undefined;
  receivedQuantity?: string | number | null | undefined;
  receiptClosed?: boolean | null | undefined;
}) {
  if (item.receiptClosed) return 0;
  return Math.max(
    parseDecimal(item.quantity) - parseDecimal(item.receivedQuantity),
    0
  );
}

function getPurchaseOrderReceiptStatus(
  items: Array<{
    quantity: string | number | null | undefined;
    receivedQuantity?: string | number | null | undefined;
    receiptClosed?: boolean | null | undefined;
  }>
) {
  if (items.length === 0) {
    return "emitida" as const;
  }

  const allResolved = items.every(item => getOpenQuantity(item) <= 0);
  if (allResolved) {
    return "recibida" as const;
  }

  const hasProgress = items.some(
    item => item.receiptClosed || parseDecimal(item.receivedQuantity) > 0
  );

  return hasProgress
    ? ("parcialmente_recibida" as const)
    : ("emitida" as const);
}

function getTransferOpenQuantity(item: {
  quantity: string | number | null | undefined;
  receivedQuantity?: string | number | null | undefined;
  returnedToOriginQuantity?: string | number | null | undefined;
  receiptClosed?: boolean | null | undefined;
}) {
  if (item.receiptClosed) return 0;
  return Math.max(
    parseDecimal(item.quantity) -
      parseDecimal(item.receivedQuantity) -
      parseDecimal(item.returnedToOriginQuantity),
    0
  );
}

function getTransferReceiptStatus(
  items: Array<{
    quantity: string | number | null | undefined;
    receivedQuantity?: string | number | null | undefined;
    returnedToOriginQuantity?: string | number | null | undefined;
    receiptClosed?: boolean | null | undefined;
  }>
) {
  if (items.length === 0) {
    return "confirmado" as const;
  }

  const allResolved = items.every(item => getTransferOpenQuantity(item) <= 0);
  const hasReturnedToOrigin = items.some(
    item =>
      item.receiptClosed || parseDecimal(item.returnedToOriginQuantity) > 0
  );

  if (allResolved) {
    return hasReturnedToOrigin
      ? ("cerrado_incompleto" as const)
      : ("recibido" as const);
  }

  const hasProgress = items.some(
    item =>
      parseDecimal(item.receivedQuantity) > 0 ||
      parseDecimal(item.returnedToOriginQuantity) > 0 ||
      Boolean(item.receiptClosed)
  );

  return hasProgress
    ? ("parcialmente_recibido" as const)
    : ("confirmado" as const);
}

type PurchaseHistoryReference = {
  unitPrice: string;
  currency: PurchaseCurrency;
  pricesIncludeTax: boolean;
  supplierId: number | null;
  supplierCode: string | null;
  supplierName: string | null;
  orderNumber: string | null;
  purchasedAt: Date | null;
};

type SapProcurementInsight = {
  sapDescription: string | null;
  lastPurchase: PurchaseHistoryReference | null;
  minimumPurchase: PurchaseHistoryReference | null;
  minimumPurchasesByCurrency: Partial<
    Record<PurchaseCurrency, PurchaseHistoryReference>
  >;
};

async function getSapProcurementInsightsByCodes(sapCodes: string[]) {
  const db = await getDb();
  const normalizedCodes = Array.from(
    new Set(
      sapCodes
        .map(code => code?.trim())
        .filter((code): code is string => Boolean(code))
    )
  );

  const emptyInsights = Object.fromEntries(
    normalizedCodes.map(code => [
      code,
      {
        sapDescription: null,
        lastPurchase: null,
        minimumPurchase: null,
        minimumPurchasesByCurrency: {},
      } satisfies SapProcurementInsight,
    ])
  ) as Record<string, SapProcurementInsight>;

  if (!db || normalizedCodes.length === 0) {
    return emptyInsights;
  }

  const [catalogRows, inventoryRows, purchaseRows] = await Promise.all([
    db
      .select({
        sapItemCode: sapCatalog.itemCode,
        description: sapCatalog.description,
      })
      .from(sapCatalog)
      .where(
        and(
          eq(sapCatalog.isActive, true),
          inArray(sapCatalog.itemCode, normalizedCodes)
        )
      ),
    db
      .select({
        sapItemCode: inventoryItems.sapItemCode,
        description: inventoryItems.description,
        name: inventoryItems.name,
      })
      .from(inventoryItems)
      .where(inArray(inventoryItems.sapItemCode, normalizedCodes))
      .orderBy(desc(inventoryItems.updatedAt)),
    db
      .select({
        currentSapItemCode: purchaseOrderItems.currentSapItemCode,
        originalSapItemCode: purchaseOrderItems.originalSapItemCode,
        unitPrice: purchaseOrderItems.unitPrice,
        currency: purchaseOrders.currency,
        pricesIncludeTax: purchaseOrders.pricesIncludeTax,
        orderNumber: purchaseOrders.orderNumber,
        purchasedAt: purchaseOrders.createdAt,
        supplierId: purchaseOrders.supplierId,
        supplierCode: suppliers.supplierCode,
        supplierName: suppliers.name,
      })
      .from(purchaseOrderItems)
      .innerJoin(
        purchaseOrders,
        eq(purchaseOrderItems.purchaseOrderId, purchaseOrders.id)
      )
      .leftJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
      .where(
        and(
          sql`${purchaseOrders.status} IN ('emitida', 'enviada', 'parcialmente_recibida', 'recibida')`,
          sql`${purchaseOrderItems.unitPrice} > 0`,
          or(
            and(
              isNotNull(purchaseOrderItems.currentSapItemCode),
              inArray(purchaseOrderItems.currentSapItemCode, normalizedCodes)
            ),
            and(
              isNotNull(purchaseOrderItems.originalSapItemCode),
              inArray(purchaseOrderItems.originalSapItemCode, normalizedCodes)
            )
          )
        )
      )
      .orderBy(desc(purchaseOrders.createdAt), desc(purchaseOrderItems.id)),
  ]);

  for (const row of catalogRows) {
    if (!emptyInsights[row.sapItemCode]) continue;
    emptyInsights[row.sapItemCode].sapDescription =
      row.description?.trim() || null;
  }

  for (const row of inventoryRows) {
    if (!emptyInsights[row.sapItemCode]) continue;
    if (emptyInsights[row.sapItemCode].sapDescription) continue;
    emptyInsights[row.sapItemCode].sapDescription =
      row.description?.trim() || row.name?.trim() || null;
  }

  const sapCodeSet = new Set(normalizedCodes);

  for (const row of purchaseRows) {
    const matchedCodes = [
      row.currentSapItemCode?.trim(),
      row.originalSapItemCode?.trim(),
    ].filter((code, index, values): code is string => {
      if (!code) return false;
      if (!sapCodeSet.has(code)) return false;
      return values.indexOf(code) === index;
    });

    if (matchedCodes.length === 0) continue;

    const reference: PurchaseHistoryReference = {
      unitPrice: toMoneyString8(row.unitPrice),
      currency: row.currency,
      pricesIncludeTax: row.pricesIncludeTax,
      supplierId: row.supplierId ?? null,
      supplierCode: row.supplierCode ?? null,
      supplierName: row.supplierName ?? null,
      orderNumber: row.orderNumber ?? null,
      purchasedAt: row.purchasedAt ?? null,
    };

    for (const code of matchedCodes) {
      const insight = emptyInsights[code];
      if (!insight) continue;

      if (!insight.lastPurchase) {
        insight.lastPurchase = reference;
      }

      const currentMinimum =
        insight.minimumPurchasesByCurrency[reference.currency];
      if (
        !currentMinimum ||
        parseDecimal(reference.unitPrice) <
          parseDecimal(currentMinimum.unitPrice)
      ) {
        insight.minimumPurchasesByCurrency[reference.currency] = reference;
      }
      insight.minimumPurchase = insight.lastPurchase
        ? (insight.minimumPurchasesByCurrency[insight.lastPurchase.currency] ??
          null)
        : null;
    }
  }

  return emptyInsights;
}

export async function getLatestSupplierPurchasePrices(params: {
  supplierId: number;
  sapCodes: string[];
  projectId?: number;
  projectIds?: number[];
  currency?: PurchaseCurrency;
  pricesIncludeTax?: boolean;
}) {
  const db = await getDb();
  const normalizedCodes = Array.from(
    new Set(
      params.sapCodes
        .map(code => code?.trim())
        .filter((code): code is string => Boolean(code))
    )
  );

  if (!db || normalizedCodes.length === 0) {
    return {} as Record<string, PurchaseHistoryReference>;
  }

  const conditions = [
    eq(purchaseOrders.supplierId, params.supplierId),
    sql`${purchaseOrders.status} IN ('emitida', 'enviada', 'parcialmente_recibida', 'recibida')`,
    sql`${purchaseOrderItems.unitPrice} > 0`,
    or(
      and(
        isNotNull(purchaseOrderItems.currentSapItemCode),
        inArray(purchaseOrderItems.currentSapItemCode, normalizedCodes)
      ),
      and(
        isNotNull(purchaseOrderItems.originalSapItemCode),
        inArray(purchaseOrderItems.originalSapItemCode, normalizedCodes)
      )
    ),
  ];

  if (params.projectId) {
    conditions.push(eq(purchaseOrders.projectId, params.projectId));
  } else if (params.projectIds) {
    applyProjectScope(conditions, purchaseOrders.projectId, params.projectIds);
  }
  if (params.currency) {
    conditions.push(eq(purchaseOrders.currency, params.currency));
  }
  if (params.pricesIncludeTax !== undefined) {
    conditions.push(
      eq(purchaseOrders.pricesIncludeTax, params.pricesIncludeTax)
    );
  }

  const rows = await db
    .select({
      currentSapItemCode: purchaseOrderItems.currentSapItemCode,
      originalSapItemCode: purchaseOrderItems.originalSapItemCode,
      unitPrice: purchaseOrderItems.unitPrice,
      currency: purchaseOrders.currency,
      pricesIncludeTax: purchaseOrders.pricesIncludeTax,
      orderNumber: purchaseOrders.orderNumber,
      purchasedAt: purchaseOrders.createdAt,
      supplierId: purchaseOrders.supplierId,
      supplierCode: suppliers.supplierCode,
      supplierName: suppliers.name,
    })
    .from(purchaseOrderItems)
    .innerJoin(
      purchaseOrders,
      eq(purchaseOrderItems.purchaseOrderId, purchaseOrders.id)
    )
    .leftJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
    .where(and(...conditions))
    .orderBy(desc(purchaseOrders.createdAt), desc(purchaseOrderItems.id));

  const result = {} as Record<string, PurchaseHistoryReference>;
  const sapCodeSet = new Set(normalizedCodes);

  for (const row of rows) {
    const matchedCodes = [
      row.currentSapItemCode?.trim(),
      row.originalSapItemCode?.trim(),
    ].filter((code, index, values): code is string => {
      if (!code) return false;
      if (!sapCodeSet.has(code)) return false;
      return values.indexOf(code) === index;
    });

    if (matchedCodes.length === 0) continue;

    const reference: PurchaseHistoryReference = {
      unitPrice: toMoneyString8(row.unitPrice),
      currency: row.currency,
      pricesIncludeTax: row.pricesIncludeTax,
      supplierId: row.supplierId ?? null,
      supplierCode: row.supplierCode ?? null,
      supplierName: row.supplierName ?? null,
      orderNumber: row.orderNumber ?? null,
      purchasedAt: row.purchasedAt ?? null,
    };

    for (const code of matchedCodes) {
      if (!result[code]) {
        result[code] = reference;
      }
    }
  }

  return result;
}

function formatDateLabel(date: Date | string | null | undefined) {
  if (!date) return "Sin fecha";
  return new Date(date).toLocaleDateString("es-HN");
}

function formatPrintDateLabel(date: Date | string | null | undefined) {
  if (!date) return "-";
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return "-";
  return parsed.toLocaleDateString("es-HN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function formatPrintDateTimeLabel(date: Date | string | null | undefined) {
  if (!date) return "-";
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return "-";
  return parsed.toLocaleString("es-HN", {
    timeZone: "America/Tegucigalpa",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function sha256Hex(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

function formatPrintNumberLabel(value: string | number | null | undefined) {
  const parsed = parseDecimal(value);
  return parsed.toLocaleString("es-HN", {
    minimumFractionDigits: Number.isInteger(parsed) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function formatPrintMoneyLabel(value: string | number | null | undefined) {
  return roundPurchaseOrderDisplayMoney(value).toLocaleString("es-HN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function buildPurchaseOrderSummaryRows(
  items: Array<{
    quantity: string | number | null | undefined;
    unitPrice?: string | number | null;
    subtotal?: string | number | null;
    taxCode?: string | null;
  }>
) {
  const summary = summarizePurchaseOrderLines(items);
  return [
    {
      label: "Subtotal",
      value: formatPurchaseOrderCurrency(summary.subtotal),
    },
    {
      label: "Total exento",
      value: formatPurchaseOrderCurrency(summary.totalExempt),
    },
    {
      label: "Total ISV",
      value: formatPurchaseOrderCurrency(summary.totalIsv),
    },
    {
      label: "Total",
      value: formatPurchaseOrderCurrency(summary.total),
      emphasized: true,
    },
  ];
}

// ============================================================
// USERS
// ============================================================
function normalizeProjectIds(
  projectIds?: Array<number | null | undefined> | null
) {
  if (!Array.isArray(projectIds)) return [];
  return Array.from(
    new Set(
      projectIds
        .map(projectId => Number(projectId))
        .filter(
          (projectId): projectId is number =>
            Number.isInteger(projectId) && projectId > 0
        )
    )
  );
}

const WAREHOUSE_ASSIGNABLE_ROLES: BuildReqRole[] = [
  "administracion_central",
  "jefe_bodega_central",
  "administrador_proyecto",
  "bodeguero_proyecto",
];

const PROJECT_SCOPED_WAREHOUSE_USER_ROLES: BuildReqRole[] = [
  "administrador_proyecto",
  "bodeguero_proyecto",
];

const WAREHOUSE_ASSIGNMENT_SOURCE_MANUAL = "manual";
const WAREHOUSE_ASSIGNMENT_SOURCE_PROJECT_SCOPE = "project_scope";

function isWarehouseAssignableUser(user?: Pick<User, "buildreqRole"> | null) {
  return Boolean(
    user?.buildreqRole &&
      WAREHOUSE_ASSIGNABLE_ROLES.includes(user.buildreqRole as BuildReqRole)
  );
}

function isProjectScopedWarehouseUserRole(role?: string | null) {
  return Boolean(
    role && PROJECT_SCOPED_WAREHOUSE_USER_ROLES.includes(role as BuildReqRole)
  );
}

type ProjectScopedWarehouseAssignment = {
  id: number;
  warehouseId: number;
  assignmentSource?: string | null;
  isResponsible?: boolean | null;
};

export function calculateProjectScopedWarehouseAssignmentChanges(params: {
  buildreqRole?: string | null;
  projectWarehouseIds: number[];
  existingAssignments: ProjectScopedWarehouseAssignment[];
}) {
  const desiredWarehouseIds = isProjectScopedWarehouseUserRole(
    params.buildreqRole
  )
    ? normalizeProjectIds(params.projectWarehouseIds)
    : [];
  const desiredWarehouseIdSet = new Set(desiredWarehouseIds);
  const existingWarehouseIds = new Set(
    params.existingAssignments.map(assignment => Number(assignment.warehouseId))
  );

  return {
    warehouseIdsToInsert: desiredWarehouseIds.filter(
      warehouseId => !existingWarehouseIds.has(warehouseId)
    ),
    assignmentIdsToDelete: params.existingAssignments
      .filter(
        assignment =>
          assignment.assignmentSource ===
            WAREHOUSE_ASSIGNMENT_SOURCE_PROJECT_SCOPE &&
          !assignment.isResponsible &&
          !desiredWarehouseIdSet.has(Number(assignment.warehouseId))
      )
      .map(assignment => Number(assignment.id)),
  };
}

function mapWarehouseAssignedUser(row: {
  assignment: typeof warehouseUserAssignments.$inferSelect;
  user: PublicUser;
}) {
  return {
    assignmentId: row.assignment.id,
    id: row.user.id,
    name: row.user.name,
    email: row.user.email,
    role: row.user.role,
    buildreqRole: row.user.buildreqRole,
    isResponsible: row.assignment.isResponsible,
    assignmentSource: row.assignment.assignmentSource,
    assignedById: row.assignment.assignedById,
    assignedAt: row.assignment.createdAt,
  };
}

async function replaceUserProjectAssignmentsForUser(
  userId: number,
  projectIds?: number[] | null
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const normalizedProjectIds = normalizeProjectIds(projectIds);
  await db
    .delete(userProjectAssignments)
    .where(eq(userProjectAssignments.userId, userId));

  if (normalizedProjectIds.length > 0) {
    await db.insert(userProjectAssignments).values(
      normalizedProjectIds.map(projectId => ({
        userId,
        projectId,
      }))
    );
  }
}

export async function syncUserWarehouseAssignmentsFromProjects(params: {
  userId: number;
  buildreqRole?: string | null;
  projectIds?: number[] | null;
  assignedById?: number | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const normalizedProjectIds = normalizeProjectIds(params.projectIds);
  const projectWarehouseRows =
    isProjectScopedWarehouseUserRole(params.buildreqRole) &&
    normalizedProjectIds.length > 0
      ? await db
          .select({ warehouseId: projectWarehouseAssignments.warehouseId })
          .from(projectWarehouseAssignments)
          .innerJoin(
            warehouses,
            eq(projectWarehouseAssignments.warehouseId, warehouses.id)
          )
          .where(
            and(
              inArray(
                projectWarehouseAssignments.projectId,
                normalizedProjectIds
              ),
              eq(warehouses.isActive, true)
            )
          )
      : [];
  const projectWarehouseIds = normalizeProjectIds(
    projectWarehouseRows.map(row => row.warehouseId)
  );

  const existingAssignments = await db
    .select({
      id: warehouseUserAssignments.id,
      warehouseId: warehouseUserAssignments.warehouseId,
      assignmentSource: warehouseUserAssignments.assignmentSource,
      isResponsible: warehouseUserAssignments.isResponsible,
    })
    .from(warehouseUserAssignments)
    .where(eq(warehouseUserAssignments.userId, params.userId));

  const { warehouseIdsToInsert, assignmentIdsToDelete } =
    calculateProjectScopedWarehouseAssignmentChanges({
      buildreqRole: params.buildreqRole,
      projectWarehouseIds,
      existingAssignments,
    });

  if (warehouseIdsToInsert.length === 0 && assignmentIdsToDelete.length === 0) {
    return {
      success: true,
      insertedRows: 0,
      deletedRows: 0,
    };
  }

  await db.transaction(async tx => {
    if (assignmentIdsToDelete.length > 0) {
      await tx
        .delete(warehouseUserAssignments)
        .where(inArray(warehouseUserAssignments.id, assignmentIdsToDelete));
    }

    if (warehouseIdsToInsert.length > 0) {
      await tx
        .insert(warehouseUserAssignments)
        .values(
          warehouseIdsToInsert.map(warehouseId => ({
            warehouseId,
            userId: params.userId,
            isResponsible: false,
            assignmentSource: WAREHOUSE_ASSIGNMENT_SOURCE_PROJECT_SCOPE,
            assignedById: params.assignedById ?? null,
          }))
        )
        .onConflictDoNothing();
    }
  });

  return {
    success: true,
    insertedRows: warehouseIdsToInsert.length,
    deletedRows: assignmentIdsToDelete.length,
  };
}

async function replaceInvitationProjectAssignmentsForInvitation(
  invitationId: number,
  projectIds?: number[] | null
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const normalizedProjectIds = normalizeProjectIds(projectIds);
  await db
    .delete(invitationProjectAssignments)
    .where(eq(invitationProjectAssignments.invitationId, invitationId));

  if (normalizedProjectIds.length > 0) {
    await db.insert(invitationProjectAssignments).values(
      normalizedProjectIds.map(projectId => ({
        invitationId,
        projectId,
      }))
    );
  }
}

async function hydrateUsersWithAssignedProjects<
  T extends Pick<User, "id" | "assignedProjectId">,
>(rows: T[]): Promise<
  Array<T & { assignedProjectIds: number[]; assignedProjects: any[] }>
> {
  const db = await getDb();
  if (!db || rows.length === 0)
    return rows.map(row => ({
      ...row,
      assignedProjectIds: row.assignedProjectId ? [row.assignedProjectId] : [],
      assignedProjects: [],
    }));

  const userIds = rows.map(row => row.id);
  const assignmentRows = await db
    .select({
      userId: userProjectAssignments.userId,
      project: projects,
    })
    .from(userProjectAssignments)
    .innerJoin(projects, eq(userProjectAssignments.projectId, projects.id))
    .where(inArray(userProjectAssignments.userId, userIds))
    .orderBy(asc(projects.code), asc(projects.name));

  const assignmentsByUserId = new Map<number, any[]>();
  for (const row of assignmentRows) {
    const current = assignmentsByUserId.get(row.userId) ?? [];
    current.push(row.project);
    assignmentsByUserId.set(row.userId, current);
  }

  return rows.map(row => {
    const assignedProjects = assignmentsByUserId.get(row.id) ?? [];
    const assignedProjectIds =
      assignedProjects.length > 0
        ? assignedProjects.map(project => project.id)
        : row.assignedProjectId
          ? [row.assignedProjectId]
          : [];

    return {
      ...row,
      assignedProjectIds,
      assignedProjects,
    };
  });
}

async function hydrateInvitationsWithAssignedProjects<T extends Invitation>(
  rows: T[]
): Promise<
  Array<T & { assignedProjectIds: number[]; assignedProjects: any[] }>
> {
  const db = await getDb();
  if (!db || rows.length === 0)
    return rows.map(row => ({
      ...row,
      assignedProjectIds: row.assignedProjectId ? [row.assignedProjectId] : [],
      assignedProjects: [],
    }));

  const invitationIds = rows.map(row => row.id);
  const assignmentRows = await db
    .select({
      invitationId: invitationProjectAssignments.invitationId,
      project: projects,
    })
    .from(invitationProjectAssignments)
    .innerJoin(
      projects,
      eq(invitationProjectAssignments.projectId, projects.id)
    )
    .where(inArray(invitationProjectAssignments.invitationId, invitationIds))
    .orderBy(asc(projects.code), asc(projects.name));

  const assignmentsByInvitationId = new Map<number, any[]>();
  for (const row of assignmentRows) {
    const current = assignmentsByInvitationId.get(row.invitationId) ?? [];
    current.push(row.project);
    assignmentsByInvitationId.set(row.invitationId, current);
  }

  return rows.map(row => {
    const assignedProjects = assignmentsByInvitationId.get(row.id) ?? [];
    const assignedProjectIds =
      assignedProjects.length > 0
        ? assignedProjects.map(project => project.id)
        : row.assignedProjectId
          ? [row.assignedProjectId]
          : [];

    return {
      ...row,
      assignedProjectIds,
      assignedProjects,
    };
  });
}

export async function upsertUser(
  user: InsertUser & { assignedProjectIds?: number[] | null }
): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");

  const values: InsertUser = { openId: user.openId };
  const updateSet: Record<string, unknown> = {};

  const textFields = [
    "name",
    "email",
    "loginMethod",
    "phone",
    "jobTitle",
    "identityNumber",
  ] as const;
  type TextField = (typeof textFields)[number];
  const assignNullable = (field: TextField) => {
    const value = user[field];
    if (value === undefined) return;
    const normalized = value ?? null;
    values[field] = normalized;
    updateSet[field] = normalized;
  };
  textFields.forEach(assignNullable);

  if (user.lastSignedIn !== undefined) {
    values.lastSignedIn = user.lastSignedIn;
    updateSet.lastSignedIn = user.lastSignedIn;
  }
  if (user.role !== undefined) {
    values.role = user.role;
    updateSet.role = user.role;
  } else if (user.openId === ENV.ownerOpenId) {
    values.role = "admin";
    updateSet.role = "admin";
  }
  if (user.buildreqRole !== undefined) {
    values.buildreqRole = user.buildreqRole;
    updateSet.buildreqRole = user.buildreqRole;
  }
  if (user.assignedProjectId !== undefined) {
    values.assignedProjectId = user.assignedProjectId ?? null;
    updateSet.assignedProjectId = user.assignedProjectId ?? null;
  } else if (user.assignedProjectIds !== undefined) {
    values.assignedProjectId =
      normalizeProjectIds(user.assignedProjectIds)[0] ?? null;
    updateSet.assignedProjectId =
      normalizeProjectIds(user.assignedProjectIds)[0] ?? null;
  }
  if (user.mustChangePassword !== undefined) {
    values.mustChangePassword = user.mustChangePassword;
    updateSet.mustChangePassword = user.mustChangePassword;
  }
  if (user.isActive !== undefined) {
    values.isActive = user.isActive;
    updateSet.isActive = user.isActive;
  }
  if (!values.lastSignedIn) values.lastSignedIn = new Date();
  if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();

  const db = await getDb();
  if (!db) return;
  await db
    .insert(users)
    .values(values)
    .onConflictDoUpdate({
      target: users.openId,
      set: updateSet as any,
    });

  if (user.assignedProjectIds !== undefined) {
    const [savedUser] = await db
      .select({ id: users.id, buildreqRole: users.buildreqRole })
      .from(users)
      .where(eq(users.openId, user.openId))
      .limit(1);
    if (savedUser) {
      await replaceUserProjectAssignmentsForUser(
        savedUser.id,
        user.assignedProjectIds
      );
      await syncUserWarehouseAssignmentsFromProjects({
        userId: savedUser.id,
        buildreqRole: user.buildreqRole ?? savedUser.buildreqRole,
        projectIds: user.assignedProjectIds,
      });
    }
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(users)
    .where(eq(users.openId, openId))
    .limit(1);
  if (result.length === 0) return undefined;
  const [user] = await hydrateUsersWithAssignedProjects(result);
  return user;
}

export async function touchUserLastSignedIn(
  openId: string,
  lastSignedIn: Date = new Date()
) {
  const db = await getDb();
  if (!db) return;
  await db.update(users).set({ lastSignedIn }).where(eq(users.openId, openId));
}

export async function getUserById(userId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (result.length === 0) return undefined;
  const [user] = await hydrateUsersWithAssignedProjects(result);
  return user;
}

export async function listUsers() {
  const db = await getDb();
  if (!db) return [];
  const rows = await db.select().from(users).orderBy(desc(users.createdAt));
  return hydrateUsersWithAssignedProjects(rows);
}

export async function bootstrapInitialAdmin(userId: number) {
  const db = await getDb();
  if (!db) return false;

  const [adminCountResult, totalUsersResult] = await Promise.all([
    db.select({ count: count() }).from(users).where(eq(users.role, "admin")),
    db.select({ count: count() }).from(users),
  ]);

  const adminCount = adminCountResult[0]?.count ?? 0;
  const totalUsers = totalUsersResult[0]?.count ?? 0;

  if (adminCount > 0 || totalUsers !== 1) {
    return false;
  }

  await db
    .update(users)
    .set({
      role: "admin",
      buildreqRole: "administracion_central",
      assignedProjectId: null,
    })
    .where(eq(users.id, userId));

  return true;
}

export async function updateUserRole(
  userId: number,
  buildreqRole: BuildReqRole,
  assignedProjectId?: number | null,
  assignedProjectIds?: number[] | null
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [targetUser] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  const where = targetUser?.email?.trim()
    ? sql`lower(${users.email}) = lower(${targetUser.email})`
    : eq(users.id, userId);

  const normalizedProjectIds =
    assignedProjectIds !== undefined
      ? normalizeProjectIds(assignedProjectIds)
      : assignedProjectId
        ? [assignedProjectId]
        : [];
  const legacyAssignedProjectId = normalizedProjectIds[0] ?? null;
  const targetUsers = await db
    .select({ id: users.id })
    .from(users)
    .where(where);

  await db
    .update(users)
    .set({ buildreqRole, assignedProjectId: legacyAssignedProjectId })
    .where(where);

  for (const row of targetUsers) {
    await replaceUserProjectAssignmentsForUser(row.id, normalizedProjectIds);
    await syncUserWarehouseAssignmentsFromProjects({
      userId: row.id,
      buildreqRole,
      projectIds: normalizedProjectIds,
    });
  }
  return { success: true };
}

export async function updateUserAdmin(
  userId: number,
  data: {
    name: string;
    email: string;
    phone?: string | null;
    jobTitle?: string | null;
    identityNumber?: string | null;
    buildreqRole: BuildReqRole;
    assignedProjectIds?: number[] | null;
    isActive: boolean;
  }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const normalizedProjectIds = normalizeProjectIds(data.assignedProjectIds);
  const legacyAssignedProjectId = normalizedProjectIds[0] ?? null;

  await db
    .update(users)
    .set({
      name: data.name,
      email: data.email,
      ...(data.phone !== undefined ? { phone: data.phone } : {}),
      ...(data.jobTitle !== undefined ? { jobTitle: data.jobTitle } : {}),
      ...(data.identityNumber !== undefined
        ? { identityNumber: data.identityNumber }
        : {}),
      buildreqRole: data.buildreqRole,
      assignedProjectId: legacyAssignedProjectId,
      isActive: data.isActive,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));

  await replaceUserProjectAssignmentsForUser(userId, normalizedProjectIds);
  await syncUserWarehouseAssignmentsFromProjects({
    userId,
    buildreqRole: data.buildreqRole,
    projectIds: normalizedProjectIds,
  });

  return { success: true };
}

export async function updateUserName(userId: number, name: string) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  await db.update(users).set({ name }).where(eq(users.id, userId));

  return { success: true };
}

export async function updateUserPasswordChangeRequirement(
  userId: number,
  mustChangePassword: boolean
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  await db
    .update(users)
    .set({ mustChangePassword })
    .where(eq(users.id, userId));

  return { success: true };
}

// ============================================================
// PROJECTS
// ============================================================
function mapWarehouseSummary(
  row: Warehouse,
  options?: { isPrimary?: boolean }
) {
  return {
    id: row.id,
    code: row.code,
    localCode: row.localCode,
    name: row.name,
    displayName: row.displayName,
    description: row.description,
    isDefault: row.isDefault,
    isCentralWarehouse: row.isCentralWarehouse,
    isSharedWarehouse: row.isSharedWarehouse,
    isActive: row.isActive,
    isPrimary: Boolean(options?.isPrimary),
  };
}

function orderProjectWarehouses(
  project: typeof projects.$inferSelect,
  assignedWarehouses: Warehouse[]
) {
  const seen = new Set<number>();
  const uniqueWarehouses = assignedWarehouses.filter(warehouse => {
    if (seen.has(warehouse.id)) return false;
    seen.add(warehouse.id);
    return true;
  });

  return uniqueWarehouses.sort((left, right) => {
    if (left.id === project.warehouseId) return -1;
    if (right.id === project.warehouseId) return 1;
    return (
      left.code.localeCompare(right.code) || left.name.localeCompare(right.name)
    );
  });
}

async function getProjectWarehousesByProjectId(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  projectRows: Array<typeof projects.$inferSelect>
) {
  const warehousesByProjectId = new Map<number, Warehouse[]>();
  if (projectRows.length === 0) return warehousesByProjectId;

  const projectIds = projectRows.map(project => project.id);
  const assignmentRows = await db
    .select({
      projectId: projectWarehouseAssignments.projectId,
      warehouse: warehouses,
    })
    .from(projectWarehouseAssignments)
    .innerJoin(
      warehouses,
      eq(projectWarehouseAssignments.warehouseId, warehouses.id)
    )
    .where(inArray(projectWarehouseAssignments.projectId, projectIds))
    .orderBy(
      asc(projectWarehouseAssignments.projectId),
      desc(projectWarehouseAssignments.isPrimary),
      asc(warehouses.code),
      asc(warehouses.name)
    );

  for (const row of assignmentRows) {
    const current = warehousesByProjectId.get(row.projectId) ?? [];
    current.push(row.warehouse);
    warehousesByProjectId.set(row.projectId, current);
  }

  const legacyWarehouseIds = Array.from(
    new Set(
      projectRows
        .map(project => project.warehouseId)
        .filter((id): id is number => typeof id === "number")
    )
  );
  if (legacyWarehouseIds.length > 0) {
    const legacyWarehouseRows = await db
      .select()
      .from(warehouses)
      .where(inArray(warehouses.id, legacyWarehouseIds));
    const legacyWarehouseById = new Map(
      legacyWarehouseRows.map(warehouse => [warehouse.id, warehouse])
    );

    for (const project of projectRows) {
      if (!project.warehouseId) continue;
      const legacyWarehouse = legacyWarehouseById.get(project.warehouseId);
      if (!legacyWarehouse) continue;
      const current = warehousesByProjectId.get(project.id) ?? [];
      if (!current.some(warehouse => warehouse.id === legacyWarehouse.id)) {
        current.push(legacyWarehouse);
        warehousesByProjectId.set(project.id, current);
      }
    }
  }

  for (const project of projectRows) {
    warehousesByProjectId.set(
      project.id,
      orderProjectWarehouses(
        project,
        warehousesByProjectId.get(project.id) ?? []
      )
    );
  }

  return warehousesByProjectId;
}

function mapProjectWithWarehouses(
  project: typeof projects.$inferSelect,
  assignedWarehouses: Warehouse[] = [],
  subprojectsCount = 0,
  inventorySummary?: {
    inventoryRows?: number;
    totalStock?: string | number | null;
  }
) {
  const orderedWarehouses = orderProjectWarehouses(project, assignedWarehouses);
  const warehouseSummaries = orderedWarehouses.map(warehouse =>
    mapWarehouseSummary(warehouse, {
      isPrimary: warehouse.id === project.warehouseId,
    })
  );
  const warehouseSummary =
    warehouseSummaries.find(
      warehouse => warehouse.id === project.warehouseId
    ) ??
    warehouseSummaries[0] ??
    null;

  return {
    ...project,
    warehouses: warehouseSummaries,
    defaultWarehouse: warehouseSummary,
    warehouse: warehouseSummary,
    warehouseCount: warehouseSummaries.length,
    inventoryRows: Number(inventorySummary?.inventoryRows ?? 0),
    totalStock: toDecimalString(inventorySummary?.totalStock ?? 0),
    subprojectsCount,
  };
}

export async function listProjects(statusFilter?: string) {
  const db = await getDb();
  if (!db) return [];
  const where = statusFilter
    ? eq(projects.status, statusFilter as any)
    : undefined;

  const projectRows = await db
    .select()
    .from(projects)
    .where(where)
    .orderBy(desc(projects.createdAt));

  const projectIds = projectRows.map(project => project.id);
  const [warehousesByProjectId, subprojectCounts, inventoryRows] =
    await Promise.all([
      getProjectWarehousesByProjectId(db, projectRows),
      db
        .select({
          projectId: projectSubprojects.projectId,
          total: count(),
        })
        .from(projectSubprojects)
        .groupBy(projectSubprojects.projectId),
      db
        .select({
          projectId: inventoryItems.projectId,
          inventoryRows: count(),
          totalStock: sql<string>`coalesce(sum(${inventoryItems.currentStock}), 0)`,
        })
        .from(inventoryItems)
        .where(
          projectIds.length > 0
            ? inArray(inventoryItems.projectId, projectIds)
            : sql`1 = 0`
        )
        .groupBy(inventoryItems.projectId),
    ]);

  const countByProject = new Map(
    subprojectCounts.map(entry => [entry.projectId, entry.total])
  );
  const inventoryByProject = new Map(
    inventoryRows
      .filter(entry => typeof entry.projectId === "number")
      .map(entry => [
        entry.projectId as number,
        {
          inventoryRows: Number(entry.inventoryRows ?? 0),
          totalStock: entry.totalStock,
        },
      ])
  );

  return projectRows.map(project =>
    mapProjectWithWarehouses(
      project,
      warehousesByProjectId.get(project.id) ?? [],
      countByProject.get(project.id) ?? 0,
      inventoryByProject.get(project.id)
    )
  );
}

export async function getProjectById(id: number) {
  return memoizeDatabaseRequest(`project:${id}`, () => loadProjectById(id));
}

async function loadProjectById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, id))
    .limit(1);
  if (!project) return undefined;

  const [warehousesByProjectId, subprojects, inventorySummary] =
    await Promise.all([
      getProjectWarehousesByProjectId(db, [project]),
      db
        .select({ total: count() })
        .from(projectSubprojects)
        .where(eq(projectSubprojects.projectId, id)),
      db
        .select({
          inventoryRows: count(),
          totalStock: sql<string>`coalesce(sum(${inventoryItems.currentStock}), 0)`,
        })
        .from(inventoryItems)
        .where(eq(inventoryItems.projectId, id)),
    ]);

  return mapProjectWithWarehouses(
    project,
    warehousesByProjectId.get(project.id) ?? [],
    subprojects?.[0]?.total ?? 0,
    {
      inventoryRows: Number(inventorySummary?.[0]?.inventoryRows ?? 0),
      totalStock: inventorySummary?.[0]?.totalStock ?? "0.00",
    }
  );
}

export async function getProjectByCode(code: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(projects)
    .where(eq(projects.code, code))
    .limit(1);
  return result[0] ? getProjectById(result[0].id) : undefined;
}

export async function createProject(data: InsertProject) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const [project] = await db.insert(projects).values(data).returning();
  invalidateDatabaseRequestCache("project:");
  invalidateDatabaseRequestCache("project-warehouses:");
  return {
    id: project.id,
    warehouseId: project.warehouseId ?? null,
  };
}

export async function updateProject(id: number, data: Partial<InsertProject>) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db
    .update(projects)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(projects.id, id));
  invalidateDatabaseRequestCache(`project:${id}`);
  invalidateDatabaseRequestCache(`project-warehouses:${id}:`);
  return { success: true };
}

export async function listProjectSubprojects(projectId: number) {
  const db = await getDb();
  if (!db) return [] as ProjectSubproject[];

  return db
    .select()
    .from(projectSubprojects)
    .where(eq(projectSubprojects.projectId, projectId))
    .orderBy(asc(projectSubprojects.code), asc(projectSubprojects.name));
}

export async function getProjectSubprojectByCode(
  projectId: number,
  code: string
) {
  const db = await getDb();
  if (!db) return undefined;

  const rows = await db
    .select()
    .from(projectSubprojects)
    .where(
      and(
        eq(projectSubprojects.projectId, projectId),
        eq(projectSubprojects.code, code)
      )
    )
    .limit(1);

  return rows[0];
}

export async function getProjectSubprojectById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const rows = await db
    .select()
    .from(projectSubprojects)
    .where(eq(projectSubprojects.id, id))
    .limit(1);

  return rows[0];
}

export async function createProjectSubproject(data: InsertProjectSubproject) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [subproject] = await db
    .insert(projectSubprojects)
    .values(data)
    .returning();

  return subproject;
}

export async function updateProjectSubproject(
  id: number,
  data: Partial<InsertProjectSubproject>
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [subproject] = await db
    .update(projectSubprojects)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(projectSubprojects.id, id))
    .returning();

  return subproject;
}

export async function listMaterialRequestTargetOptions(
  projectId: number,
  search?: string
) {
  const db = await getDb();
  if (!db) {
    return { subprojects: [], fixedAssets: [] };
  }

  const normalizedSearch = search?.trim();
  const subprojectConditions = [
    eq(projectSubprojects.projectId, projectId),
    eq(projectSubprojects.isActive, true),
  ];
  const fixedAssetConditions = [
    eq(sapCatalog.isActive, true),
    eq(sapCatalog.tipoArticulo, 3),
    eq(sapCatalog.projectId, projectId),
  ];

  if (normalizedSearch) {
    subprojectConditions.push(
      or(
        ilike(projectSubprojects.code, `%${normalizedSearch}%`),
        ilike(projectSubprojects.name, `%${normalizedSearch}%`),
        ilike(projectSubprojects.description, `%${normalizedSearch}%`)
      )!
    );
    fixedAssetConditions.push(
      or(
        ilike(sapCatalog.itemCode, `%${normalizedSearch}%`),
        ilike(sapCatalog.description, `%${normalizedSearch}%`)
      )!
    );
  }

  const [subprojects, fixedAssets] = await Promise.all([
    db
      .select()
      .from(projectSubprojects)
      .where(and(...subprojectConditions))
      .orderBy(asc(projectSubprojects.code), asc(projectSubprojects.name))
      .limit(50),
    db
      .select()
      .from(sapCatalog)
      .where(and(...fixedAssetConditions))
      .orderBy(asc(sapCatalog.itemCode))
      .limit(50),
  ]);

  return { subprojects, fixedAssets };
}

export async function getActiveFixedAssetByCode(
  itemCode: string,
  projectId?: number
) {
  const db = await getDb();
  if (!db) return undefined;

  const normalizedItemCode = itemCode.trim();
  if (!normalizedItemCode) return undefined;

  const conditions = [
    eq(sapCatalog.isActive, true),
    eq(sapCatalog.tipoArticulo, 3),
    eq(sapCatalog.itemCode, normalizedItemCode),
  ];

  if (projectId) {
    conditions.push(eq(sapCatalog.projectId, projectId));
  }

  const rows = await db
    .select()
    .from(sapCatalog)
    .where(and(...conditions))
    .limit(1);

  return rows[0];
}

function formatProjectForDiagnostic(
  project:
    | { id?: number | null; code?: string | null; name?: string | null }
    | null
    | undefined,
  fallbackId?: number | null
) {
  const code = project?.code?.trim();
  const name = project?.name?.trim();
  const id = project?.id ?? fallbackId ?? null;
  const label =
    code && name
      ? `${code} - ${name}`
      : name ||
        (code
          ? `Proyecto ${code}`
          : id
            ? `Proyecto ID ${id}`
            : "proyecto sin definir");

  return id ? `${label} (ID ${id})` : label;
}

async function getProjectForDiagnostic(projectId?: number | null) {
  if (!projectId) return undefined;

  try {
    const db = await getDb();
    if (!db) return undefined;

    const [project] = await db
      .select({
        id: projects.id,
        code: projects.code,
        name: projects.name,
        warehouseId: projects.warehouseId,
      })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);

    return project;
  } catch (error) {
    console.warn(
      `No se pudo obtener el proyecto ${projectId} para diagnóstico`,
      error
    );
    return undefined;
  }
}

async function getSapCatalogItemForDiagnostic(itemCode: string) {
  const db = await getDb();
  if (!db) return undefined;

  const normalizedItemCode = itemCode.trim();
  if (!normalizedItemCode) return undefined;

  const [item] = await db
    .select({
      itemCode: sapCatalog.itemCode,
      description: sapCatalog.description,
      tipoArticulo: sapCatalog.tipoArticulo,
      projectId: sapCatalog.projectId,
      isActive: sapCatalog.isActive,
    })
    .from(sapCatalog)
    .where(eq(sapCatalog.itemCode, normalizedItemCode))
    .limit(1);

  return item;
}

async function buildFixedAssetTargetDiagnostic(params: {
  itemCode: string;
  itemName: string;
  projectId: number;
  requestNumber?: string | null;
}) {
  const expectedProject = await getProjectForDiagnostic(params.projectId);
  const expectedProjectLabel = formatProjectForDiagnostic(
    expectedProject,
    params.projectId
  );
  const contextLabel = params.requestNumber
    ? `la requisición ${params.requestNumber} en ${expectedProjectLabel}`
    : `el proyecto ${expectedProjectLabel}`;
  const baseMessage = `El activo fijo destino ${params.itemCode} de ${params.itemName} no es válido para ${contextLabel}.`;

  const activeFixedAsset = await getActiveFixedAssetByCode(params.itemCode);
  if (activeFixedAsset) {
    const assetProject = activeFixedAsset.projectId
      ? await getProjectForDiagnostic(activeFixedAsset.projectId)
      : undefined;
    const assetProjectLabel = activeFixedAsset.projectId
      ? formatProjectForDiagnostic(assetProject, activeFixedAsset.projectId)
      : "sin proyecto asignado";

    return `${baseMessage} El código existe como activo fijo activo en ${assetProjectLabel}: ${activeFixedAsset.description}.`;
  }

  const catalogItem = await getSapCatalogItemForDiagnostic(params.itemCode);
  if (!catalogItem) {
    return `${baseMessage} El código no existe en el catálogo SAP.`;
  }

  const reasons: string[] = [];
  if (!catalogItem.isActive) reasons.push("está inactivo");
  if (catalogItem.tipoArticulo !== 3) {
    reasons.push(
      `es tipo de artículo ${catalogItem.tipoArticulo}, no activo fijo`
    );
  }
  if (catalogItem.projectId !== params.projectId) {
    const catalogProject = catalogItem.projectId
      ? await getProjectForDiagnostic(catalogItem.projectId)
      : undefined;
    reasons.push(
      `pertenece a ${formatProjectForDiagnostic(catalogProject, catalogItem.projectId)}`
    );
  }

  return `${baseMessage} El código existe como "${catalogItem.description}", pero ${reasons.join(", ")}.`;
}

// ============================================================
// MATERIAL REQUESTS
// ============================================================
const DOCUMENT_SEQUENCE_WIDTH = 8;

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildProjectScopedDocumentNumber(params: {
  prefix: string;
  projectCode: string;
  /** Numbers must already be limited to the same stable project ID. */
  existingNumbers: Array<string | null | undefined>;
  sequencePrefixes?: string[];
}) {
  const projectCode = params.projectCode.trim();
  if (!projectCode) {
    throw new Error("El proyecto no tiene código para correlativo");
  }

  const documentPrefix = `${params.prefix}-${projectCode}-`;
  const sequencePrefixes =
    params.sequencePrefixes && params.sequencePrefixes.length > 0
      ? Array.from(new Set(params.sequencePrefixes))
      : [params.prefix];
  const sequencePrefixPattern = `(?:${sequencePrefixes
    .map(prefix => escapeRegExp(`${prefix}-`))
    .join("|")})`;
  const sequencePattern = new RegExp(
    `^${sequencePrefixPattern}.+-(\\d{${DOCUMENT_SEQUENCE_WIDTH}})$`
  );
  const maxSequence = params.existingNumbers.reduce((max, value) => {
    const match = String(value ?? "").match(sequencePattern);
    if (!match) return max;

    const parsed = Number(match[1]);
    return Number.isFinite(parsed) ? Math.max(max, parsed) : max;
  }, 0);

  return `${documentPrefix}${String(maxSequence + 1).padStart(DOCUMENT_SEQUENCE_WIDTH, "0")}`;
}

export async function findAvailableProjectScopedDocumentNumber(params: {
  prefix: string;
  projectCode: string;
  /** Numbers must already be limited to the same stable project ID. */
  existingNumbers: Array<string | null | undefined>;
  sequencePrefixes?: string[];
  isDocumentNumberTaken: (documentNumber: string) => Promise<boolean>;
}) {
  const projectCode = params.projectCode.trim();
  let documentNumber = buildProjectScopedDocumentNumber(params);
  const documentPrefix = `${params.prefix}-${projectCode}-`;
  let sequence = Number.parseInt(
    documentNumber.slice(documentPrefix.length),
    10
  );

  while (await params.isDocumentNumberTaken(documentNumber)) {
    sequence += 1;
    if (!Number.isSafeInteger(sequence)) {
      throw new Error("No se pudo generar un correlativo válido");
    }
    documentNumber = `${documentPrefix}${String(sequence).padStart(DOCUMENT_SEQUENCE_WIDTH, "0")}`;
  }

  return documentNumber;
}

async function generateProjectScopedDocumentNumber(params: {
  prefix: string;
  projectId: number;
  selectExistingNumbers: (
    projectId: number
  ) => Promise<Array<string | null | undefined>>;
}) {
  const project = await getProjectForDiagnostic(params.projectId);
  if (!project) {
    throw new Error("Proyecto no encontrado para correlativo");
  }

  const projectCode = project.code.trim();
  if (!projectCode) {
    throw new Error("El proyecto no tiene código para correlativo");
  }

  const existingNumbers = await params.selectExistingNumbers(params.projectId);
  return buildProjectScopedDocumentNumber({
    prefix: params.prefix,
    projectCode,
    existingNumbers,
  });
}

export async function generateRequestNumber(projectId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return generateProjectScopedDocumentNumber({
    prefix: "REQ",
    projectId,
    selectExistingNumbers: async scopedProjectId => {
      const rows = await db
        .select({ documentNumber: materialRequests.requestNumber })
        .from(materialRequests)
        .where(eq(materialRequests.projectId, scopedProjectId));
      return rows.map(row => row.documentNumber);
    },
  });
}

export async function createMaterialRequest(
  data: Omit<InsertMaterialRequest, "requestNumber">,
  items: Omit<InsertRequestItem, "requestId">[]
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const isService = data.requestType === "servicios";
  const recipient =
    data.recipient ??
    (isService ? "administrador_proyecto" : "bodega_proyecto");
  const workflowStage =
    data.workflowStage ??
    (isService ? "administrador_proyecto" : "bodega_proyecto");
  const approvalStatus =
    data.approvalStatus ?? (isService ? "pendiente" : "no_requiere");
  const requestNumber = await generateRequestNumber(data.projectId);
  const [request] = await db
    .insert(materialRequests)
    .values({
      ...data,
      recipient,
      workflowStage,
      approvalStatus,
      requestNumber,
    })
    .returning({ id: materialRequests.id });
  const requestId = request.id;

  if (items.length > 0) {
    await db
      .insert(requestItems)
      .values(items.map(item => ({ ...item, requestId })));
  }

  return { id: requestId, requestNumber };
}

function mapMaterialRequestTarget(
  request: {
    targetType?: "subproyecto" | "activo_fijo" | null;
    subProjectId?: number | null;
    fixedAssetSapItemCode?: string | null;
    fixedAssetName?: string | null;
  },
  subproject?: ProjectSubproject | null
) {
  if (request.targetType === "subproyecto" && request.subProjectId) {
    const subprojectLabel = subproject
      ? `${subproject.code} - ${subproject.name}`
      : `Subproyecto #${request.subProjectId}`;
    return {
      type: "subproyecto" as const,
      subProjectId: request.subProjectId,
      projectId: subproject?.projectId ?? null,
      code: subproject?.code ?? null,
      name: subproject?.name ?? null,
      label: `Subproyecto: ${subprojectLabel}`,
    };
  }

  if (request.targetType === "activo_fijo" && request.fixedAssetSapItemCode) {
    const assetLabel = request.fixedAssetName
      ? `${request.fixedAssetSapItemCode} - ${request.fixedAssetName}`
      : request.fixedAssetSapItemCode;
    return {
      type: "activo_fijo" as const,
      fixedAssetSapItemCode: request.fixedAssetSapItemCode,
      fixedAssetName: request.fixedAssetName ?? null,
      label: `Activo fijo: ${assetLabel}`,
    };
  }

  return null;
}

export async function updateMaterialRequest(
  id: number,
  data: Partial<InsertMaterialRequest>
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  await db
    .update(materialRequests)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(materialRequests.id, id));

  return { success: true };
}

export async function replaceRequestItems(
  requestId: number,
  items: Omit<InsertRequestItem, "requestId">[]
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  await db.delete(requestItems).where(eq(requestItems.requestId, requestId));

  if (items.length > 0) {
    await db.insert(requestItems).values(
      items.map(item => ({
        ...item,
        requestId,
      }))
    );
  }

  return { success: true };
}

export async function listMaterialRequests(filters?: {
  ids?: number[];
  projectId?: number;
  projectIds?: number[];
  status?: string;
  requestedById?: number;
  requestType?: string;
  workflowStage?: string;
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [];
  if (filters?.ids)
    conditions.push(
      filters.ids.length > 0
        ? inArray(materialRequests.id, filters.ids)
        : sql`false`
    );
  if (filters?.projectId)
    conditions.push(eq(materialRequests.projectId, filters.projectId));
  if (filters?.projectIds) {
    applyProjectScope(
      conditions,
      materialRequests.projectId,
      filters.projectIds
    );
  }
  if (filters?.status) {
    conditions.push(sql`${materialRequests.status}::text = ${filters.status}`);
  }
  if (filters?.requestedById)
    conditions.push(eq(materialRequests.requestedById, filters.requestedById));
  if (filters?.requestType)
    conditions.push(
      eq(materialRequests.requestType, filters.requestType as any)
    );
  if (filters?.workflowStage)
    conditions.push(
      eq(materialRequests.workflowStage, filters.workflowStage as any)
    );

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select({
      request: materialRequests,
      project: projects,
      requestedBy: selectPublicUserColumns(users),
    })
    .from(materialRequests)
    .leftJoin(projects, eq(materialRequests.projectId, projects.id))
    .leftJoin(users, eq(materialRequests.requestedById, users.id))
    .where(where)
    .orderBy(desc(materialRequests.createdAt), desc(materialRequests.id));

  if (rows.length === 0) {
    return rows;
  }

  const requestIds = rows.map(row => row.request.id);
  const targetRows = await db
    .select({
      requestId: requestItems.requestId,
      itemId: requestItems.id,
      itemName: requestItems.itemName,
      targetType: requestItems.targetType,
      subProjectId: requestItems.subProjectId,
      fixedAssetSapItemCode: requestItems.fixedAssetSapItemCode,
      fixedAssetName: requestItems.fixedAssetName,
      targetSubproject: projectSubprojects,
    })
    .from(requestItems)
    .leftJoin(
      projectSubprojects,
      eq(requestItems.subProjectId, projectSubprojects.id)
    )
    .where(
      and(
        inArray(requestItems.requestId, requestIds),
        isNotNull(requestItems.targetType)
      )
    )
    .orderBy(asc(requestItems.id));
  const itemTargetsByRequestId = new Map<number, unknown[]>();

  for (const row of targetRows) {
    const target = mapMaterialRequestTarget(row, row.targetSubproject);
    if (!target) continue;

    const current = itemTargetsByRequestId.get(row.requestId) ?? [];
    current.push({
      ...target,
      itemId: row.itemId,
      itemName: row.itemName,
    });
    itemTargetsByRequestId.set(row.requestId, current);
  }

  return rows.map(row => ({
    ...row,
    itemTargets: itemTargetsByRequestId.get(row.request.id) ?? [],
  }));
}

export async function listWarehouseExitRequestOptions(filters?: {
  projectId?: number;
  projectIds?: number[];
  search?: string;
  limit?: number;
}) {
  const db = await getDb();
  if (!db) return { items: [], hasMore: false };

  const conditions = [
    eq(materialRequests.requestType, "bienes"),
    inArray(materialRequests.status, [
      "flujo_completado",
      "parcialmente_atendida",
    ]),
  ];
  if (filters?.projectId) {
    conditions.push(eq(materialRequests.projectId, filters.projectId));
  }
  if (filters?.projectIds) {
    applyProjectScope(
      conditions,
      materialRequests.projectId,
      filters.projectIds
    );
  }

  const search = filters?.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    const matchingItemRequestIds = db
      .select({ requestId: requestItems.requestId })
      .from(requestItems)
      .where(
        or(
          ilike(requestItems.itemName, pattern),
          ilike(requestItems.sapItemCode, pattern),
          ilike(requestItems.sapItemDescription, pattern),
          ilike(requestItems.fixedAssetSapItemCode, pattern)
        )
      );

    conditions.push(
      or(
        ilike(materialRequests.requestNumber, pattern),
        ilike(projects.code, pattern),
        ilike(projects.name, pattern),
        ilike(users.name, pattern),
        inArray(materialRequests.id, matchingItemRequestIds)
      )!
    );
  }

  const limit = Math.min(Math.max(filters?.limit ?? 80, 10), 100);
  const rows = await db
    .select({
      request: {
        id: materialRequests.id,
        requestNumber: materialRequests.requestNumber,
        projectId: materialRequests.projectId,
        status: materialRequests.status,
        createdAt: materialRequests.createdAt,
      },
      project: {
        id: projects.id,
        code: projects.code,
        name: projects.name,
      },
      requestedBy: {
        id: users.id,
        name: users.name,
      },
    })
    .from(materialRequests)
    .leftJoin(projects, eq(materialRequests.projectId, projects.id))
    .leftJoin(users, eq(materialRequests.requestedById, users.id))
    .where(and(...conditions))
    .orderBy(desc(materialRequests.createdAt), desc(materialRequests.id))
    .limit(limit + 1);

  return {
    items: rows.slice(0, limit),
    hasMore: rows.length > limit,
  };
}

async function getCommittedQuantityForItem(
  requestId: number,
  item: { sapItemCode?: string | null; itemName: string }
) {
  const db = await getDb();
  if (!db) return "0.00";
  if (!item.sapItemCode) return "0.00";

  const rows = await db
    .select({
      quantity: requestItems.quantity,
      deliveredQuantity: requestItems.deliveredQuantity,
      requestStatus: materialRequests.status,
    })
    .from(requestItems)
    .leftJoin(materialRequests, eq(requestItems.requestId, materialRequests.id))
    .where(
      and(
        eq(requestItems.sapItemCode, item.sapItemCode),
        sql`${requestItems.requestId} <> ${requestId}`,
        or(
          and(
            sql`${requestItems.status}::text <> 'completo'`,
            sql`${materialRequests.status}::text IN ('pendiente_aprobar', 'en_espera', 'en_proceso', 'parcialmente_atendida')`
          ),
          sql`${materialRequests.status}::text IN ('flujo_completado', 'cerrada_incompleta')`
        )
      )
    );

  const total = rows.reduce((sum, row) => {
    if (
      row.requestStatus === "flujo_completado" ||
      row.requestStatus === "cerrada_incompleta"
    ) {
      return sum + Math.max(parseDecimal(row.deliveredQuantity), 0);
    }

    const pending = Math.max(
      parseDecimal(row.quantity) - parseDecimal(row.deliveredQuantity),
      0
    );
    return sum + pending;
  }, 0);

  return toDecimalString(total);
}

async function getStockByItem(params: {
  sapItemCode?: string | null;
  itemName: string;
  projectId?: number | null;
  warehouseId?: number | null;
  storageLocation?: string | null;
  includeUnclassifiedProjectStock?: boolean;
}) {
  const db = await getDb();
  if (!db) return "0.00";

  const conditions = [];
  if (params.sapItemCode) {
    conditions.push(eq(inventoryItems.sapItemCode, params.sapItemCode));
  } else {
    conditions.push(
      sql`lower(${inventoryItems.name}) = lower(${params.itemName})`
    );
  }
  if (params.projectId === null || params.projectId === undefined) {
    conditions.push(sql`${inventoryItems.projectId} IS NULL`);
  } else if (params.includeUnclassifiedProjectStock) {
    conditions.push(
      or(
        eq(inventoryItems.projectId, params.projectId),
        isNull(inventoryItems.projectId)
      )!
    );
  } else {
    conditions.push(eq(inventoryItems.projectId, params.projectId));
  }
  if (params.warehouseId) {
    conditions.push(eq(inventoryItems.warehouseId, params.warehouseId));
  }
  if ("storageLocation" in params) {
    const normalizedStorageLocation = normalizeInventoryStorageLocation(
      params.storageLocation
    );
    if (normalizedStorageLocation) {
      conditions.push(
        sql`lower(trim(coalesce(${inventoryItems.storageLocation}, ''))) = lower(${normalizedStorageLocation})`
      );
    } else {
      conditions.push(
        sql`nullif(trim(coalesce(${inventoryItems.storageLocation}, '')), '') IS NULL`
      );
    }
  }

  const rows = await db
    .select({ currentStock: inventoryItems.currentStock })
    .from(inventoryItems)
    .where(and(...conditions));

  const total = rows.reduce(
    (sum, row) => sum + parseDecimal(row.currentStock),
    0
  );
  return toDecimalString(total);
}

async function getProjectSharedWarehouseIds(projectId: number) {
  const projectWarehouses = await listProjectWarehouses(projectId, {
    isActive: true,
  });
  return projectWarehouses
    .filter(warehouse => warehouse.isSharedWarehouse)
    .map(warehouse => warehouse.id);
}

async function getProjectStockBreakdownByWarehouse(params: {
  sapItemCode?: string | null;
  itemName: string;
  projectId: number;
}) {
  const projectWarehouses = await listProjectWarehouses(params.projectId, {
    isActive: true,
  });
  const stockRows = await listInventoryRowsForStock({
    sapItemCode: params.sapItemCode,
    itemName: params.itemName,
    projectId: params.projectId,
  });
  const projectWarehouseById = new Map(
    projectWarehouses.map(warehouse => [warehouse.id, warehouse])
  );
  const quantitiesByWarehouse = new Map<number, number>(
    projectWarehouses.map(warehouse => [warehouse.id, 0])
  );
  const extraWarehouseIds = new Set<number>();
  let legacyQuantity = 0;

  for (const row of stockRows) {
    const quantity = parseDecimal(row.currentStock);
    if (typeof row.warehouseId === "number") {
      if (quantitiesByWarehouse.has(row.warehouseId)) {
        quantitiesByWarehouse.set(
          row.warehouseId,
          (quantitiesByWarehouse.get(row.warehouseId) ?? 0) + quantity
        );
      } else {
        extraWarehouseIds.add(row.warehouseId);
        quantitiesByWarehouse.set(
          row.warehouseId,
          (quantitiesByWarehouse.get(row.warehouseId) ?? 0) + quantity
        );
      }
    } else {
      legacyQuantity += quantity;
    }
  }

  const db = await getDb();
  const extraWarehouseRows =
    db && extraWarehouseIds.size > 0
      ? await db
          .select()
          .from(warehouses)
          .where(inArray(warehouses.id, Array.from(extraWarehouseIds)))
      : [];
  const extraWarehouseById = new Map(
    extraWarehouseRows.map(row => [row.id, row])
  );
  const total = Array.from(quantitiesByWarehouse.values()).reduce(
    (sum, quantity) => sum + quantity,
    legacyQuantity
  );

  const mapWarehouseStock = (warehouse: Warehouse) => ({
    warehouseId: warehouse.id,
    warehouseCode: warehouse.code,
    localCode: warehouse.localCode,
    warehouseName: warehouse.name,
    displayName: warehouse.displayName,
    isDefault: warehouse.isDefault,
    isActive: warehouse.isActive,
    quantity: toDecimalString(quantitiesByWarehouse.get(warehouse.id) ?? 0),
  });

  const projectBreakdown = projectWarehouses.map(mapWarehouseStock);
  const extraBreakdown = Array.from(extraWarehouseIds).map(warehouseId => {
    const warehouse = extraWarehouseById.get(warehouseId);
    return warehouse
      ? mapWarehouseStock(warehouse)
      : {
          warehouseId,
          warehouseCode: null,
          localCode: null,
          warehouseName: null,
          displayName: `Almacén #${warehouseId}`,
          isDefault: false,
          isActive: false,
          quantity: toDecimalString(
            quantitiesByWarehouse.get(warehouseId) ?? 0
          ),
        };
  });
  const legacyBreakdown =
    legacyQuantity > 0
      ? [
          {
            warehouseId: null,
            warehouseCode: null,
            localCode: null,
            warehouseName: null,
            displayName: "Sin almacén asignado",
            isDefault: false,
            isActive: false,
            quantity: toDecimalString(legacyQuantity),
          },
        ]
      : [];

  return {
    quantity: toDecimalString(total),
    warehouses: [...projectBreakdown, ...extraBreakdown, ...legacyBreakdown],
  };
}

async function getAssignedWarehouseStockBreakdown(params: {
  sapItemCode?: string | null;
  itemName: string;
  projectId: number;
}) {
  const db = await getDb();
  const projectWarehouses = await listProjectWarehouses(params.projectId, {
    isActive: true,
  });
  if (!db || projectWarehouses.length === 0) {
    return {
      quantity: "0.00",
      warehouses: [],
    };
  }

  const warehouseIds = projectWarehouses.map(warehouse => warehouse.id);
  const conditions = [
    eq(inventoryItems.isActive, true),
    inArray(inventoryItems.warehouseId, warehouseIds),
  ];
  const sapItemCode = params.sapItemCode?.trim() || null;
  if (sapItemCode) {
    conditions.push(eq(inventoryItems.sapItemCode, sapItemCode));
  } else {
    conditions.push(
      sql`lower(${inventoryItems.name}) = lower(${params.itemName})`
    );
  }

  const rows = await db
    .select({
      warehouseId: inventoryItems.warehouseId,
      quantity: sql<string>`coalesce(sum(${inventoryItems.currentStock}), 0)`,
    })
    .from(inventoryItems)
    .where(and(...conditions))
    .groupBy(inventoryItems.warehouseId);

  const quantitiesByWarehouse = new Map<number, number>();
  for (const row of rows) {
    if (typeof row.warehouseId !== "number") continue;
    quantitiesByWarehouse.set(row.warehouseId, parseDecimal(row.quantity));
  }

  const warehouses = projectWarehouses.map(warehouse => ({
    warehouseId: warehouse.id,
    warehouseCode: warehouse.code,
    localCode: warehouse.localCode,
    warehouseName: warehouse.name,
    displayName: warehouse.displayName,
    isDefault: warehouse.isDefault,
    isActive: warehouse.isActive,
    quantity: toDecimalString(quantitiesByWarehouse.get(warehouse.id) ?? 0),
  }));
  const total = warehouses.reduce(
    (sum, warehouse) => sum + parseDecimal(warehouse.quantity),
    0
  );

  return {
    quantity: toDecimalString(total),
    warehouses,
  };
}

export async function listProjectStockForItems(params: {
  projectId: number;
  items: Array<{
    id: number;
    sapItemCode?: string | null;
    itemName: string;
  }>;
}) {
  const db = await getDb();
  const stockByKey = new Map<string, string>();
  const breakdownByKey = new Map<
    string,
    Array<{
      warehouseId: number | null;
      warehouseCode: string | null;
      warehouseName: string | null;
      displayName: string | null;
      quantity: string;
    }>
  >();

  for (const item of params.items) {
    const sapItemCode = item.sapItemCode?.trim() || null;
    const itemName = item.itemName.trim();
    const key = sapItemCode
      ? `sap:${sapItemCode}`
      : `name:${itemName.toLowerCase()}`;
    if (stockByKey.has(key)) continue;

    const stockRows = await listInventoryRowsForStock({
      sapItemCode,
      itemName,
      projectId: params.projectId,
    });
    const warehouseIds = Array.from(
      new Set(
        stockRows
          .map(row => row.warehouseId)
          .filter((value): value is number => typeof value === "number")
      )
    );
    const warehouseRows =
      db && warehouseIds.length > 0
        ? await db
            .select()
            .from(warehouses)
            .where(inArray(warehouses.id, warehouseIds))
        : [];
    const warehouseById = new Map(warehouseRows.map(row => [row.id, row]));
    const quantityByWarehouse = new Map<number | null, number>();
    for (const row of stockRows) {
      const warehouseKey = row.warehouseId ?? null;
      quantityByWarehouse.set(
        warehouseKey,
        (quantityByWarehouse.get(warehouseKey) ?? 0) +
          parseDecimal(row.currentStock)
      );
    }

    const total = Array.from(quantityByWarehouse.values()).reduce(
      (sum, value) => sum + value,
      0
    );
    stockByKey.set(key, toDecimalString(total));
    breakdownByKey.set(
      key,
      Array.from(quantityByWarehouse.entries()).map(
        ([warehouseId, quantity]) => {
          const warehouse =
            typeof warehouseId === "number"
              ? warehouseById.get(warehouseId)
              : null;
          return {
            warehouseId,
            warehouseCode: warehouse?.code ?? null,
            warehouseName: warehouse?.name ?? null,
            displayName:
              warehouse?.displayName ??
              stockRows.find(row => row.warehouseId === warehouseId)
                ?.warehouseLocation ??
              null,
            quantity: toDecimalString(quantity),
          };
        }
      )
    );
  }

  return params.items.map(item => {
    const sapItemCode = item.sapItemCode?.trim() || null;
    const itemName = item.itemName.trim();
    const key = sapItemCode
      ? `sap:${sapItemCode}`
      : `name:${itemName.toLowerCase()}`;

    return {
      itemId: item.id,
      quantity: stockByKey.get(key) ?? "0.00",
      warehouses: breakdownByKey.get(key) ?? [],
    };
  });
}

export async function listVisibleWarehouseStockForItems(params: {
  warehouseIds: number[];
  hideQuantities?: boolean;
  items: Array<{
    id: number;
    sapItemCode?: string | null;
    itemName: string;
  }>;
}) {
  const db = await getDb();
  if (!db || params.warehouseIds.length === 0) {
    return params.items.map(item => ({
      itemId: item.id,
      quantity: "0.00",
      warehouses: [],
    }));
  }

  const warehouseIds = Array.from(new Set(params.warehouseIds));
  const [assignedProjectRows, legacyProjectRows] = await Promise.all([
    db
      .select({
        warehouseId: warehouses.id,
        warehouseCode: warehouses.code,
        warehouseName: warehouses.name,
        warehouseDisplayName: warehouses.displayName,
        projectId: projects.id,
        projectCode: projects.code,
        projectName: projects.name,
        isPrimary: projectWarehouseAssignments.isPrimary,
      })
      .from(warehouses)
      .leftJoin(
        projectWarehouseAssignments,
        eq(projectWarehouseAssignments.warehouseId, warehouses.id)
      )
      .leftJoin(
        projects,
        eq(projectWarehouseAssignments.projectId, projects.id)
      )
      .where(inArray(warehouses.id, warehouseIds))
      .orderBy(
        asc(warehouses.displayName),
        desc(projectWarehouseAssignments.isPrimary),
        asc(projects.code)
      ),
    db
      .select({
        warehouseId: warehouses.id,
        warehouseCode: warehouses.code,
        warehouseName: warehouses.name,
        warehouseDisplayName: warehouses.displayName,
        projectId: projects.id,
        projectCode: projects.code,
        projectName: projects.name,
        isPrimary: sql<boolean>`true`,
      })
      .from(projects)
      .innerJoin(warehouses, eq(projects.warehouseId, warehouses.id))
      .where(inArray(projects.warehouseId, warehouseIds)),
  ]);
  const visibleWarehouseOptionsByScope = new Map<
    string,
    {
      warehouseId: number;
      warehouseCode: string | null;
      warehouseName: string | null;
      displayName: string | null;
      projectId: number | null;
      projectCode: string | null;
      projectName: string | null;
      quantity: string;
    }
  >();
  for (const row of [...assignedProjectRows, ...legacyProjectRows]) {
    if (
      typeof row.warehouseId !== "number" ||
      typeof row.projectId !== "number"
    ) {
      continue;
    }
    const scopeKey = `${row.projectId}:${row.warehouseId}`;
    if (visibleWarehouseOptionsByScope.has(scopeKey)) continue;
    visibleWarehouseOptionsByScope.set(scopeKey, {
      warehouseId: row.warehouseId,
      warehouseCode: row.warehouseCode,
      warehouseName: row.warehouseName,
      displayName: row.warehouseDisplayName,
      projectId: row.projectId,
      projectCode: row.projectCode,
      projectName: row.projectName,
      quantity: "0.00",
    });
  }
  if (params.hideQuantities) {
    const options = Array.from(visibleWarehouseOptionsByScope.values()).sort(
      (left, right) => {
        const leftProject = left.projectCode ?? "";
        const rightProject = right.projectCode ?? "";
        return (
          leftProject.localeCompare(rightProject) ||
          (left.displayName ?? "").localeCompare(right.displayName ?? "") ||
          left.warehouseId - right.warehouseId
        );
      }
    );

    return params.items.map(item => ({
      itemId: item.id,
      quantity: null,
      quantityHidden: true,
      warehouses: options.map(option => ({
        ...option,
        quantity: null,
        quantityHidden: true,
        storageLocations: [],
      })),
    }));
  }

  const stockByKey = new Map<string, string>();
  const breakdownByKey = new Map<
    string,
    Array<{
      warehouseId: number;
      warehouseCode: string | null;
      warehouseName: string | null;
      displayName: string | null;
      projectId: number | null;
      projectCode: string | null;
      projectName: string | null;
      quantity: string;
      storageLocations?: Array<{
        storageLocation: string | null;
        label: string;
        quantity: string;
      }>;
    }>
  >();

  for (const item of params.items) {
    const sapItemCode = item.sapItemCode?.trim() || null;
    const itemName = item.itemName.trim();
    const key = sapItemCode
      ? `sap:${sapItemCode}`
      : `name:${itemName.toLowerCase()}`;
    if (stockByKey.has(key)) continue;

    const itemConditions = [
      eq(inventoryItems.isActive, true),
      inArray(inventoryItems.warehouseId, warehouseIds),
      sql`${inventoryItems.currentStock}::numeric > 0`,
    ];

    if (sapItemCode) {
      itemConditions.push(eq(inventoryItems.sapItemCode, sapItemCode));
    } else {
      itemConditions.push(
        sql`lower(${inventoryItems.name}) = lower(${itemName})`
      );
    }

    const rows = await db
      .select({
        warehouseId: inventoryItems.warehouseId,
        warehouseLocation: inventoryItems.warehouseLocation,
        warehouseCode: warehouses.code,
        warehouseName: warehouses.name,
        warehouseDisplayName: warehouses.displayName,
        projectId: inventoryItems.projectId,
        projectCode: projects.code,
        projectName: projects.name,
        storageLocation: inventoryItems.storageLocation,
        quantity: sql<string>`coalesce(sum(${inventoryItems.currentStock}), 0)`,
      })
      .from(inventoryItems)
      .leftJoin(warehouses, eq(inventoryItems.warehouseId, warehouses.id))
      .leftJoin(projects, eq(inventoryItems.projectId, projects.id))
      .where(and(...itemConditions))
      .groupBy(
        inventoryItems.warehouseId,
        inventoryItems.warehouseLocation,
        warehouses.code,
        warehouses.name,
        warehouses.displayName,
        inventoryItems.projectId,
        projects.code,
        projects.name,
        inventoryItems.storageLocation
      )
      .orderBy(asc(projects.code), asc(warehouses.displayName));

    const optionsByScope = new Map(
      Array.from(visibleWarehouseOptionsByScope.entries()).map(
        ([scopeKey, option]) => [
          scopeKey,
          { ...option, quantity: "0.00", storageLocations: [] },
        ]
      )
    );
    const storageLocationsByScope = new Map<
      string,
      Map<
        string,
        { storageLocation: string | null; label: string; quantity: string }
      >
    >();

    for (const row of rows) {
      if (typeof row.warehouseId !== "number") {
        continue;
      }

      const isUnclassifiedStock = typeof row.projectId !== "number";
      const scopeKey = `${isUnclassifiedStock ? "unclassified" : row.projectId}:${row.warehouseId}`;
      const existing = optionsByScope.get(scopeKey);
      const nextQuantity =
        parseDecimal(existing?.quantity) + parseDecimal(row.quantity);
      optionsByScope.set(scopeKey, {
        warehouseId: row.warehouseId,
        warehouseCode: row.warehouseCode,
        warehouseName: row.warehouseName,
        displayName:
          existing?.displayName ??
          row.warehouseDisplayName ??
          row.warehouseLocation ??
          null,
        projectId: isUnclassifiedStock ? null : row.projectId,
        projectCode: isUnclassifiedStock ? null : row.projectCode,
        projectName: isUnclassifiedStock ? "Por clasificar" : row.projectName,
        quantity: toDecimalString(nextQuantity),
        storageLocations: existing?.storageLocations ?? [],
      });

      const storageLocation = normalizeInventoryStorageLocation(
        row.storageLocation
      );
      const storageLocationKey = storageLocation?.toLowerCase() ?? "";
      const scopeStorageLocations =
        storageLocationsByScope.get(scopeKey) ?? new Map();
      const currentLocation = scopeStorageLocations.get(storageLocationKey);
      scopeStorageLocations.set(storageLocationKey, {
        storageLocation,
        label: storageLocation ?? "Sin ubicación",
        quantity: toDecimalString(
          parseDecimal(currentLocation?.quantity) + parseDecimal(row.quantity)
        ),
      });
      storageLocationsByScope.set(scopeKey, scopeStorageLocations);
    }

    const options = Array.from(optionsByScope.entries())
      .map(([scopeKey, option]) => ({
        ...option,
        storageLocations: Array.from(
          storageLocationsByScope.get(scopeKey)?.values() ?? []
        )
          .filter(location => parseDecimal(location.quantity) > 0)
          .sort((left, right) => {
            if (left.storageLocation && !right.storageLocation) return -1;
            if (!left.storageLocation && right.storageLocation) return 1;
            return left.label.localeCompare(right.label);
          }),
      }))
      .sort((left, right) => {
        const leftProject = left.projectCode ?? "";
        const rightProject = right.projectCode ?? "";
        return (
          leftProject.localeCompare(rightProject) ||
          (left.displayName ?? "").localeCompare(right.displayName ?? "") ||
          left.warehouseId - right.warehouseId
        );
      });
    const total = options.reduce(
      (sum, row) => sum + parseDecimal(row.quantity),
      0
    );

    stockByKey.set(key, toDecimalString(total));
    breakdownByKey.set(key, options);
  }

  return params.items.map(item => {
    const sapItemCode = item.sapItemCode?.trim() || null;
    const itemName = item.itemName.trim();
    const key = sapItemCode
      ? `sap:${sapItemCode}`
      : `name:${itemName.toLowerCase()}`;

    return {
      itemId: item.id,
      quantity: stockByKey.get(key) ?? "0.00",
      warehouses: breakdownByKey.get(key) ?? [],
    };
  });
}

export async function getMaterialRequestItemsPreview(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const requestRows = await db
    .select({ request: materialRequests })
    .from(materialRequests)
    .where(eq(materialRequests.id, id))
    .limit(1);
  const request = requestRows[0]?.request;
  if (!request) return undefined;

  const items = await db
    .select({
      id: requestItems.id,
      sapItemCode: requestItems.sapItemCode,
      fixedAssetSapItemCode: requestItems.fixedAssetSapItemCode,
      itemName: requestItems.itemName,
      sapItemDescription: requestItems.sapItemDescription,
      quantity: requestItems.quantity,
      unit: requestItems.unit,
    })
    .from(requestItems)
    .where(eq(requestItems.requestId, id))
    .orderBy(asc(requestItems.id));

  return { request, items };
}

export async function getMaterialRequestById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const rows = await db
    .select({
      request: materialRequests,
      project: projects,
      requestedBy: selectPublicUserColumns(users),
    })
    .from(materialRequests)
    .leftJoin(projects, eq(materialRequests.projectId, projects.id))
    .leftJoin(users, eq(materialRequests.requestedById, users.id))
    .where(eq(materialRequests.id, id))
    .limit(1);

  if (!rows[0]) return undefined;

  const items = await db
    .select()
    .from(requestItems)
    .where(eq(requestItems.requestId, id));
  const itemSubProjectIds = Array.from(
    new Set(
      items
        .map(item => item.subProjectId)
        .filter((subProjectId): subProjectId is number => Boolean(subProjectId))
    )
  );
  const itemSubprojects = itemSubProjectIds.length
    ? await db
        .select()
        .from(projectSubprojects)
        .where(inArray(projectSubprojects.id, itemSubProjectIds))
    : [];
  const itemSubprojectById = new Map(
    itemSubprojects.map(subproject => [subproject.id, subproject])
  );
  const itemIds = items.map(item => item.id);
  const transferWarehouseRows =
    itemIds.length > 0
      ? await db
          .select({
            materialRequestItemId: transferRequestItems.materialRequestItemId,
            sourceProjectId: transferRequestItems.sourceProjectId,
            sourceWarehouseId: transferRequestItems.sourceWarehouseId,
            receiptProjectId: receipts.projectId,
            receiptWarehouseId: receiptItems.warehouseId,
            receivedQuantity: receiptItems.quantityReceived,
            receiptItemId: receiptItems.id,
          })
          .from(transferRequestItems)
          .innerJoin(
            transferRequests,
            eq(transferRequestItems.transferRequestId, transferRequests.id)
          )
          .leftJoin(
            transfers,
            eq(transfers.transferRequestId, transferRequests.id)
          )
          .leftJoin(
            receipts,
            and(
              eq(receipts.sourceType, "transfer"),
              eq(receipts.sourceId, transfers.id)
            )
          )
          .leftJoin(
            receiptItems,
            and(
              eq(receiptItems.receiptId, receipts.id),
              eq(receiptItems.sourceItemId, transferRequestItems.id)
            )
          )
          .where(
            and(
              inArray(transferRequestItems.materialRequestItemId, itemIds),
              inArray(transferRequests.status, [
                "pendiente",
                "aprobada",
                "convertida",
              ])
            )
          )
      : [];
  const transferWarehouseByItemId = new Map<
    number,
    {
      sourceProjectId: number | null;
      sourceWarehouseId: number | null;
      receiptProjectId: number | null;
      receiptWarehouseId: number | null;
      receiptItemId: number | null;
    }
  >();

  for (const row of transferWarehouseRows) {
    if (!row.materialRequestItemId) continue;
    const current = transferWarehouseByItemId.get(row.materialRequestItemId);
    const receivedQuantity = parseDecimal(row.receivedQuantity);
    const hasReceiptWarehouse =
      receivedQuantity > 0 && typeof row.receiptWarehouseId === "number";
    const nextValue = {
      sourceProjectId: row.sourceProjectId ?? null,
      sourceWarehouseId: row.sourceWarehouseId ?? null,
      receiptProjectId: hasReceiptWarehouse
        ? (row.receiptProjectId ?? null)
        : null,
      receiptWarehouseId: hasReceiptWarehouse ? row.receiptWarehouseId : null,
      receiptItemId: hasReceiptWarehouse ? (row.receiptItemId ?? null) : null,
    };

    if (!current) {
      transferWarehouseByItemId.set(row.materialRequestItemId, nextValue);
      continue;
    }

    if (
      nextValue.receiptWarehouseId &&
      (!current.receiptWarehouseId ||
        (nextValue.receiptItemId ?? 0) > (current.receiptItemId ?? 0))
    ) {
      transferWarehouseByItemId.set(row.materialRequestItemId, nextValue);
      continue;
    }

    if (!current.sourceWarehouseId && nextValue.sourceWarehouseId) {
      transferWarehouseByItemId.set(row.materialRequestItemId, {
        ...current,
        sourceProjectId: nextValue.sourceProjectId,
        sourceWarehouseId: nextValue.sourceWarehouseId,
      });
    }
  }

  const sapItemCodes = Array.from(
    new Set(
      items
        .map(item => item.sapItemCode?.trim())
        .filter((value): value is string => Boolean(value))
    )
  );
  const [committedRows, projectWarehouses] =
    sapItemCodes.length > 0
      ? await Promise.all([
          db
            .select({
              sapItemCode: requestItems.sapItemCode,
              quantity: sql<string>`coalesce(sum(
                case
                  when ${materialRequests.status}::text in ('flujo_completado', 'cerrada_incompleta')
                    then greatest(coalesce(${requestItems.deliveredQuantity}, 0), 0)
                  else greatest(
                    ${requestItems.quantity} - coalesce(${requestItems.deliveredQuantity}, 0),
                    0
                  )
                end
              ), 0)`,
            })
            .from(requestItems)
            .leftJoin(
              materialRequests,
              eq(requestItems.requestId, materialRequests.id)
            )
            .where(
              and(
                inArray(requestItems.sapItemCode, sapItemCodes),
                sql`${requestItems.requestId} <> ${id}`,
                or(
                  and(
                    sql`${requestItems.status}::text <> 'completo'`,
                    sql`${materialRequests.status}::text in ('pendiente_aprobar', 'en_espera', 'en_proceso', 'parcialmente_atendida')`
                  ),
                  sql`${materialRequests.status}::text in ('flujo_completado', 'cerrada_incompleta')`
                )
              )
            )
            .groupBy(requestItems.sapItemCode),
          listProjectWarehouses(rows[0].request.projectId, {
            isActive: true,
          }),
        ])
      : [[], []];
  const projectWarehouseIds = projectWarehouses.map(warehouse => warehouse.id);
  const inventoryScopeConditions = [
    isNull(inventoryItems.projectId),
    eq(inventoryItems.projectId, rows[0].request.projectId),
  ];
  if (projectWarehouseIds.length > 0) {
    inventoryScopeConditions.push(
      inArray(inventoryItems.warehouseId, projectWarehouseIds)
    );
  }
  const inventoryRowsForCodes =
    sapItemCodes.length > 0
      ? await db
          .select({
            sapItemCode: inventoryItems.sapItemCode,
            projectId: inventoryItems.projectId,
            warehouseId: inventoryItems.warehouseId,
            currentStock: inventoryItems.currentStock,
            isActive: inventoryItems.isActive,
          })
          .from(inventoryItems)
          .where(
            and(
              inArray(inventoryItems.sapItemCode, sapItemCodes),
              or(...inventoryScopeConditions)
            )
          )
      : [];
  const extraProjectWarehouseIds = Array.from(
    new Set(
      inventoryRowsForCodes
        .filter(
          row =>
            row.projectId === rows[0].request.projectId &&
            typeof row.warehouseId === "number" &&
            !projectWarehouseIds.includes(row.warehouseId)
        )
        .map(row => row.warehouseId as number)
    )
  );
  const extraProjectWarehouses =
    extraProjectWarehouseIds.length > 0
      ? await db
          .select()
          .from(warehouses)
          .where(inArray(warehouses.id, extraProjectWarehouseIds))
      : [];
  const committedBySapItemCode = new Map(
    committedRows
      .filter(row => Boolean(row.sapItemCode))
      .map(row => [row.sapItemCode as string, row.quantity])
  );

  const buildStockSummary = (sapItemCode: string) => {
    const sapStock = inventoryRowsForCodes
      .filter(row => row.sapItemCode === sapItemCode && row.projectId === null)
      .reduce((sum, row) => sum + parseDecimal(row.currentStock), 0);
    const projectQuantitiesByWarehouse = new Map<number | null, number>();
    const assignedQuantitiesByWarehouse = new Map<number, number>();

    for (const row of inventoryRowsForCodes) {
      if (row.sapItemCode !== sapItemCode) continue;
      if (row.projectId === rows[0].request.projectId) {
        const warehouseId = row.warehouseId ?? null;
        projectQuantitiesByWarehouse.set(
          warehouseId,
          (projectQuantitiesByWarehouse.get(warehouseId) ?? 0) +
            parseDecimal(row.currentStock)
        );
      }
      if (
        row.isActive &&
        typeof row.warehouseId === "number" &&
        projectWarehouseIds.includes(row.warehouseId)
      ) {
        assignedQuantitiesByWarehouse.set(
          row.warehouseId,
          (assignedQuantitiesByWarehouse.get(row.warehouseId) ?? 0) +
            parseDecimal(row.currentStock)
        );
      }
    }

    const mapProjectWarehouse = (warehouse: Warehouse) => ({
      warehouseId: warehouse.id,
      warehouseCode: warehouse.code,
      localCode: warehouse.localCode,
      warehouseName: warehouse.name,
      displayName: warehouse.displayName,
      isDefault: warehouse.isDefault,
      isActive: warehouse.isActive,
      quantity: toDecimalString(
        projectQuantitiesByWarehouse.get(warehouse.id) ?? 0
      ),
    });
    const projectStockWarehouses = [
      ...projectWarehouses.map(mapProjectWarehouse),
      ...extraProjectWarehouses.map(mapProjectWarehouse),
    ];
    const legacyProjectStock = projectQuantitiesByWarehouse.get(null) ?? 0;
    if (legacyProjectStock > 0) {
      projectStockWarehouses.push({
        warehouseId: null,
        warehouseCode: null,
        localCode: null,
        warehouseName: null,
        displayName: "Sin almacén asignado",
        isDefault: false,
        isActive: false,
        quantity: toDecimalString(legacyProjectStock),
      } as any);
    }
    const projectStock = Array.from(
      projectQuantitiesByWarehouse.values()
    ).reduce((sum, quantity) => sum + quantity, 0);
    const warehouseStockWarehouses = projectWarehouses.map(warehouse => ({
      warehouseId: warehouse.id,
      warehouseCode: warehouse.code,
      localCode: warehouse.localCode,
      warehouseName: warehouse.name,
      displayName: warehouse.displayName,
      isDefault: warehouse.isDefault,
      isActive: warehouse.isActive,
      quantity: toDecimalString(
        assignedQuantitiesByWarehouse.get(warehouse.id) ?? 0
      ),
    }));
    const warehouseStock = Array.from(
      assignedQuantitiesByWarehouse.values()
    ).reduce((sum, quantity) => sum + quantity, 0);

    return {
      sapStock: toDecimalString(sapStock),
      projectStock: toDecimalString(projectStock),
      projectStockWarehouses,
      warehouseStock: toDecimalString(warehouseStock),
      warehouseStockWarehouses,
    };
  };
  const stockSummaryBySapItemCode = new Map(
    sapItemCodes.map(sapItemCode => [
      sapItemCode,
      buildStockSummary(sapItemCode),
    ])
  );

  const enrichedItems = items.map(item => {
    const sapItemCode = item.sapItemCode?.trim() || null;
    const transferWarehouse = transferWarehouseByItemId.get(item.id);
    const stockSummary = sapItemCode
      ? stockSummaryBySapItemCode.get(sapItemCode)
      : undefined;

    return {
      ...item,
      target: mapMaterialRequestTarget(
        item,
        item.subProjectId
          ? (itemSubprojectById.get(item.subProjectId) ?? null)
          : null
      ),
      committedQuantity: sapItemCode
        ? (item.committedQuantity ??
          committedBySapItemCode.get(sapItemCode) ??
          "0.00")
        : null,
      sapStock: stockSummary?.sapStock ?? null,
      projectStock: stockSummary?.projectStock ?? null,
      projectStockWarehouses: stockSummary?.projectStockWarehouses ?? [],
      warehouseStock: stockSummary?.warehouseStock ?? null,
      warehouseStockWarehouses: stockSummary?.warehouseStockWarehouses ?? [],
      transferSourceWarehouseId: transferWarehouse?.sourceWarehouseId ?? null,
      transferSourceProjectId: transferWarehouse?.sourceProjectId ?? null,
      transferReceiptProjectId: transferWarehouse?.receiptProjectId ?? null,
      transferReceiptWarehouseId: transferWarehouse?.receiptWarehouseId ?? null,
      physicalDispatchedQuantity: item.dispatchedQuantity ?? "0.00",
      dispatchedQuantity:
        item.dispatchedQuantity ?? item.deliveredQuantity ?? "0.00",
    };
  });

  return {
    ...rows[0],
    items: enrichedItems,
  };
}

type MaterialRequestWorkflowStatus =
  | "borrador"
  | "pendiente_aprobar"
  | "en_espera"
  | "en_proceso"
  | "parcialmente_atendida"
  | "flujo_completado"
  | "cerrada"
  | "cerrada_incompleta"
  | "anulada";

async function updateMaterialRequestStatusWithDatabase(
  database: any,
  id: number,
  status: MaterialRequestWorkflowStatus,
  processedById?: number
) {
  const updateData: Record<string, unknown> = { status };
  if (processedById) updateData.processedById = processedById;
  if (
    status === "en_proceso" ||
    status === "parcialmente_atendida" ||
    status === "flujo_completado" ||
    status === "cerrada_incompleta"
  ) {
    updateData.processedAt = new Date();
  }
  if (status === "cerrada" || status === "cerrada_incompleta") {
    updateData.closedAt = new Date();
    updateData.workflowStage = "cerrada";
  } else if (status === "flujo_completado") {
    updateData.workflowStage = "bodega_proyecto";
    updateData.closedAt = null;
  } else if (status !== "anulada") {
    updateData.closedAt = null;
  }
  if (status === "anulada") updateData.workflowStage = "rechazada";

  await database
    .update(materialRequests)
    .set(updateData)
    .where(eq(materialRequests.id, id));
  return { success: true };
}

export async function updateMaterialRequestStatus(
  id: number,
  status: MaterialRequestWorkflowStatus,
  processedById?: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  return updateMaterialRequestStatusWithDatabase(db, id, status, processedById);
}

async function syncMaterialRequestFulfillmentStatusWithDatabase(
  database: any,
  requestId: number,
  processedById?: number
) {
  const [request] = await database
    .select()
    .from(materialRequests)
    .where(eq(materialRequests.id, requestId))
    .limit(1);
  if (!request) {
    throw new Error("Requisición no encontrada");
  }

  if (
    request.status === "borrador" ||
    request.status === "pendiente_aprobar" ||
    request.status === "anulada"
  ) {
    return { success: true, status: request.status, changed: false };
  }

  const items = (await database
    .select()
    .from(requestItems)
    .where(eq(requestItems.requestId, requestId))) as Array<
    typeof requestItems.$inferSelect
  >;
  const activeItems = items.filter(item => item.approvalStatus !== "rechazada");
  if (activeItems.length === 0) {
    return { success: true, status: request.status, changed: false };
  }

  const activeItemIds = activeItems.map(item => item.id);
  const purchaseReceiptRows =
    activeItemIds.length > 0
      ? await database
          .select({
            materialRequestItemId: purchaseOrderItems.materialRequestItemId,
            receivedQuantity: sql<string>`coalesce(sum(${purchaseOrderItems.receivedQuantity}), 0)`,
          })
          .from(purchaseOrderItems)
          .where(
            inArray(purchaseOrderItems.materialRequestItemId, activeItemIds)
          )
          .groupBy(purchaseOrderItems.materialRequestItemId)
      : [];
  const purchaseReceivedByItemId = new Map<number, number>();
  for (const row of purchaseReceiptRows) {
    if (!row.materialRequestItemId) continue;
    purchaseReceivedByItemId.set(
      row.materialRequestItemId,
      parseDecimal(row.receivedQuantity)
    );
  }

  for (const item of activeItems) {
    const purchaseReceivedQuantity = purchaseReceivedByItemId.get(item.id) ?? 0;
    if (purchaseReceivedQuantity <= 0) continue;

    const requested = parseDecimal(item.quantity);
    const nextDelivered = Math.min(
      Math.max(parseDecimal(item.deliveredQuantity), purchaseReceivedQuantity),
      requested
    );
    const fulfilledQuantity = Math.max(
      nextDelivered,
      parseDecimal(item.dispatchedQuantity)
    );
    const nextItemStatus =
      fulfilledQuantity <= 0
        ? "pendiente"
        : fulfilledQuantity < requested
          ? "parcial"
          : "completo";

    if (
      toDecimalString(nextDelivered) !==
        toDecimalString(item.deliveredQuantity) ||
      nextItemStatus !== item.status
    ) {
      await database
        .update(requestItems)
        .set({
          deliveredQuantity: toDecimalString(nextDelivered),
          status: nextItemStatus,
          updatedAt: new Date(),
        })
        .where(eq(requestItems.id, item.id));

      item.deliveredQuantity = toDecimalString(nextDelivered);
      item.status = nextItemStatus;
    }
  }

  const transferClosureRows =
    activeItemIds.length > 0
      ? await database
          .select({
            materialRequestItemId: transferRequestItems.materialRequestItemId,
            quantity: transferRequestItems.quantity,
            receivedQuantity: transferRequestItems.receivedQuantity,
            returnedToOriginQuantity:
              transferRequestItems.returnedToOriginQuantity,
            receiptClosed: transferRequestItems.receiptClosed,
          })
          .from(transferRequestItems)
          .where(
            inArray(transferRequestItems.materialRequestItemId, activeItemIds)
          )
      : [];
  const transferClosureByItemId = new Map<
    number,
    { resolvedQuantity: number; returnedQuantity: number }
  >();

  for (const row of transferClosureRows) {
    if (!row.materialRequestItemId) continue;

    const receivedQuantity = parseDecimal(row.receivedQuantity);
    const returnedQuantity = parseDecimal(row.returnedToOriginQuantity);
    if (!row.receiptClosed && returnedQuantity <= 0) continue;

    const current = transferClosureByItemId.get(row.materialRequestItemId) ?? {
      resolvedQuantity: 0,
      returnedQuantity: 0,
    };
    current.resolvedQuantity += Math.min(
      parseDecimal(row.quantity),
      receivedQuantity + returnedQuantity
    );
    current.returnedQuantity += returnedQuantity;
    transferClosureByItemId.set(row.materialRequestItemId, current);
  }

  const isItemPhysicallyDelivered = (item: (typeof activeItems)[number]) => {
    const requested = parseDecimal(item.quantity);
    if (requested <= 0) return true;
    return parseDecimal(item.dispatchedQuantity) >= requested;
  };

  const isItemClosedIncomplete = (item: (typeof activeItems)[number]) => {
    if (item.assignedFlow !== "traslado_proyecto") return false;

    const requested = parseDecimal(item.quantity);
    if (requested <= 0) return false;

    const closure = transferClosureByItemId.get(item.id);
    return Boolean(
      closure &&
        closure.returnedQuantity > 0 &&
        closure.resolvedQuantity >= requested
    );
  };

  const isItemFlowCompleted = (item: (typeof activeItems)[number]) => {
    const requested = parseDecimal(item.quantity);
    if (requested <= 0) return true;
    return (
      item.status === "completo" ||
      isItemClosedIncomplete(item) ||
      parseDecimal(item.deliveredQuantity) >= requested ||
      parseDecimal(item.dispatchedQuantity) >= requested
    );
  };

  const hasProgress = activeItems.some(
    item =>
      Boolean(item.assignedFlow) ||
      item.status !== "pendiente" ||
      parseDecimal(item.deliveredQuantity) > 0 ||
      parseDecimal(item.dispatchedQuantity) > 0
  );
  const hasAttention = activeItems.some(
    item =>
      item.status !== "pendiente" ||
      parseDecimal(item.deliveredQuantity) > 0 ||
      parseDecimal(item.dispatchedQuantity) > 0
  );
  const hasIncompleteClosure = activeItems.some(isItemClosedIncomplete);
  const hasPendingWarehouseExitForIncompleteClosure = activeItems.some(
    item =>
      isItemClosedIncomplete(item) &&
      parseDecimal(item.deliveredQuantity) >
        parseDecimal(item.dispatchedQuantity)
  );
  const allResolvedWithIncompleteClosure =
    hasIncompleteClosure &&
    !hasPendingWarehouseExitForIncompleteClosure &&
    activeItems.every(
      item => isItemPhysicallyDelivered(item) || isItemClosedIncomplete(item)
    );
  const nextStatus = activeItems.every(isItemPhysicallyDelivered)
    ? "cerrada"
    : allResolvedWithIncompleteClosure
      ? "cerrada_incompleta"
      : activeItems.every(isItemFlowCompleted)
        ? "flujo_completado"
        : hasAttention
          ? "parcialmente_atendida"
          : hasProgress
            ? "en_proceso"
            : "en_espera";

  if (nextStatus === request.status) {
    return { success: true, status: request.status, changed: false };
  }

  await updateMaterialRequestStatusWithDatabase(
    database,
    requestId,
    nextStatus,
    processedById
  );
  return { success: true, status: nextStatus, changed: true };
}

export async function syncMaterialRequestFulfillmentStatus(
  requestId: number,
  processedById?: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  return syncMaterialRequestFulfillmentStatusWithDatabase(
    db,
    requestId,
    processedById
  );
}

export async function approveMaterialRequest(id: number, approvedById: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  await db
    .update(materialRequests)
    .set({
      approvalStatus: "aprobada",
      approvedById,
      approvedAt: new Date(),
      workflowStage: "oficina_central",
      recipient: "oficina_central",
      status: "en_proceso",
      processedById: approvedById,
      processedAt: new Date(),
    })
    .where(eq(materialRequests.id, id));

  return { success: true };
}

export async function rejectMaterialRequest(
  id: number,
  approvedById: number,
  rejectionReason: string
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  await db
    .update(materialRequests)
    .set({
      approvalStatus: "rechazada",
      rejectionReason,
      approvedById,
      approvedAt: new Date(),
      workflowStage: "rechazada",
      recipient: "administrador_proyecto",
      status: "anulada",
      processedById: approvedById,
      processedAt: new Date(),
    })
    .where(eq(materialRequests.id, id));

  return { success: true };
}

export async function reviewMaterialRequestItems(params: {
  requestId: number;
  itemIds: number[];
  approvalStatus: "aprobada" | "rechazada";
  approvedById: number;
  rejectionReason?: string | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const nextRejectionReason =
    params.approvalStatus === "rechazada"
      ? params.rejectionReason?.trim() ||
        "No autorizado por el Administrador del Proyecto o Administración Central"
      : null;

  await db
    .update(requestItems)
    .set({
      approvalStatus: params.approvalStatus,
      approvedById: params.approvedById,
      approvedAt: new Date(),
      rejectionReason: nextRejectionReason,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(requestItems.requestId, params.requestId),
        inArray(requestItems.id, params.itemIds)
      )
    );

  return syncMaterialRequestApprovalState(
    params.requestId,
    params.approvedById
  );
}

export async function syncMaterialRequestApprovalState(
  requestId: number,
  processedById: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [request] = await db
    .select({
      id: materialRequests.id,
      requestType: materialRequests.requestType,
    })
    .from(materialRequests)
    .where(eq(materialRequests.id, requestId))
    .limit(1);

  if (!request) {
    throw new Error("Requisición no encontrada");
  }

  const items = await db
    .select({
      approvalStatus: requestItems.approvalStatus,
    })
    .from(requestItems)
    .where(eq(requestItems.requestId, requestId));

  const pendingCount = items.filter(
    item => item.approvalStatus === "pendiente"
  ).length;
  const approvedCount = items.filter(
    item =>
      item.approvalStatus === "aprobada" ||
      item.approvalStatus === "no_requiere"
  ).length;
  const rejectedCount = items.filter(
    item => item.approvalStatus === "rechazada"
  ).length;
  const now = new Date();

  if (request.requestType !== "bienes") {
    return {
      pendingCount,
      approvedCount,
      rejectedCount,
      requestStatus: null,
      approvalStatus: null,
      workflowStage: null,
    };
  }

  if (pendingCount > 0) {
    await db
      .update(materialRequests)
      .set({
        approvalStatus: "pendiente",
        workflowStage: "administrador_proyecto",
        recipient: "administrador_proyecto",
        status: "pendiente_aprobar",
        rejectionReason: null,
        closedAt: null,
        updatedAt: now,
      })
      .where(eq(materialRequests.id, requestId));

    return {
      pendingCount,
      approvedCount,
      rejectedCount,
      requestStatus: "pendiente_aprobar" as const,
      approvalStatus: "pendiente" as const,
      workflowStage: "administrador_proyecto" as const,
    };
  }

  if (approvedCount > 0) {
    await db
      .update(materialRequests)
      .set({
        approvalStatus: "aprobada",
        workflowStage: "bodega_proyecto",
        recipient: "bodega_proyecto",
        status: "en_espera",
        processedById,
        processedAt: now,
        rejectionReason: null,
        closedAt: null,
        updatedAt: now,
      })
      .where(eq(materialRequests.id, requestId));

    return {
      pendingCount,
      approvedCount,
      rejectedCount,
      requestStatus: "en_espera" as const,
      approvalStatus: "aprobada" as const,
      workflowStage: "bodega_proyecto" as const,
    };
  }

  await db
    .update(materialRequests)
    .set({
      approvalStatus: "rechazada",
      workflowStage: "rechazada",
      recipient: "administrador_proyecto",
      status: "anulada",
      processedById,
      processedAt: now,
      closedAt: now,
      updatedAt: now,
    })
    .where(eq(materialRequests.id, requestId));

  return {
    pendingCount,
    approvedCount,
    rejectedCount,
    requestStatus: "anulada" as const,
    approvalStatus: "rechazada" as const,
    workflowStage: "rechazada" as const,
  };
}

export async function assignFlow(
  requestId: number,
  flowType:
    | "compra_directa"
    | "despacho_bodega"
    | "traslado_proyecto"
    | "solicitud_compra",
  processedById: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  await db
    .update(materialRequests)
    .set({
      assignedFlow: flowType,
      processedById,
      processedAt: new Date(),
      status: "en_proceso",
    })
    .where(eq(materialRequests.id, requestId));

  return { success: true };
}

// ============================================================
// REQUEST ITEMS
// ============================================================
export async function updateRequestItem(
  id: number,
  data: Partial<InsertRequestItem>
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db.update(requestItems).set(data).where(eq(requestItems.id, id));
  return { success: true };
}

export async function translateRequestItemToSap(params: {
  requestItemId: number;
  sapItemCode: string;
  proposedUnit?: string | null;
  updatedById: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const normalizedSapItemCode = params.sapItemCode.trim();
  return db.transaction(async tx => {
    const [article] = await tx
      .select({
        id: sapCatalog.id,
        itemCode: sapCatalog.itemCode,
        description: sapCatalog.description,
        unit: sapCatalog.unit,
        tipoArticulo: sapCatalog.tipoArticulo,
      })
      .from(sapCatalog)
      .where(
        and(
          eq(sapCatalog.itemCode, normalizedSapItemCode),
          eq(sapCatalog.isActive, true)
        )
      )
      .limit(1)
      .for("update");

    if (!article) {
      throw new Error("El artículo SAP no existe o está inactivo");
    }

    const resolvedTranslationUnit = resolveArticleTranslationUnit(
      article.unit,
      params.proposedUnit
    );
    if (!resolvedTranslationUnit) {
      throw new Error(
        `El artículo SAP ${article.itemCode} no tiene unidad base. Seleccione una unidad para continuar.`
      );
    }

    // The row lock makes the first completed assignment authoritative when
    // several users translate the same unit-less article concurrently.
    const resolvedUnit = resolvedTranslationUnit.unit;
    const articleUnitUpdated = resolvedTranslationUnit.shouldUpdateCatalog;

    if (articleUnitUpdated) {
      await tx
        .update(sapCatalog)
        .set({
          unit: resolvedUnit,
          updatedById: params.updatedById,
          updatedAt: new Date(),
        })
        .where(eq(sapCatalog.id, article.id));
    }

    const [updatedItem] = await tx
      .update(requestItems)
      .set({
        sapItemCode: article.itemCode,
        sapItemDescription: article.description,
        unit: resolvedUnit,
        updatedAt: new Date(),
      })
      .where(eq(requestItems.id, params.requestItemId))
      .returning({ id: requestItems.id });

    if (!updatedItem) {
      throw new Error("El ítem de la requisición ya no existe");
    }

    return {
      success: true as const,
      sapItemCode: article.itemCode,
      sapItemDescription: article.description,
      unit: resolvedUnit,
      tipoArticulo: article.tipoArticulo,
      articleUnitUpdated,
    };
  });
}

export async function createRequestItem(data: InsertRequestItem) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [item] = await db
    .insert(requestItems)
    .values(data)
    .returning({ id: requestItems.id });

  return { id: item.id };
}

export async function getRequestItemsByRequestId(requestId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(requestItems)
    .where(eq(requestItems.requestId, requestId));
}

export async function getRequestItemById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const [item] = await db
    .select()
    .from(requestItems)
    .where(eq(requestItems.id, id))
    .limit(1);

  return item;
}

export async function returnWarehouseDispatchItemToRequisition(params: {
  requestItemId: number;
  processedById: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [item] = await db
    .select()
    .from(requestItems)
    .where(eq(requestItems.id, params.requestItemId))
    .limit(1);
  if (!item) {
    throw new Error("Ítem de requisición no encontrado");
  }
  if (item.assignedFlow !== "despacho_bodega") {
    throw new Error(
      "Solo se pueden devolver ítems asignados a salida de bodega"
    );
  }

  const requestedQuantity = parseDecimal(item.quantity);
  const dispatchedQuantity = Math.min(
    Math.max(parseDecimal(item.dispatchedQuantity), 0),
    requestedQuantity
  );
  const pendingQuantity = Math.max(requestedQuantity - dispatchedQuantity, 0);

  if (pendingQuantity <= 0) {
    throw new Error(
      "Este ítem no tiene cantidad pendiente para devolver a requisición"
    );
  }

  const activeDraftFlows = await db
    .select()
    .from(supplyFlowRecords)
    .where(
      and(
        eq(supplyFlowRecords.requestItemId, item.id),
        eq(supplyFlowRecords.flowType, "despacho_bodega"),
        eq(supplyFlowRecords.status, "pendiente"),
        isNotNull(supplyFlowRecords.sapDocumentNumber)
      )
    );
  if (activeDraftFlows.length > 0) {
    throw new Error(
      "Este ítem tiene una salida en borrador. Anule o emita esa salida antes de devolverlo a requisición"
    );
  }

  let returnedItemId = item.id;
  let pendingRequestItemId: number | null = null;

  if (dispatchedQuantity > 0) {
    const deliveredQuantity = Math.min(
      Math.max(parseDecimal(item.deliveredQuantity), 0),
      dispatchedQuantity
    );

    await db
      .update(requestItems)
      .set({
        quantity: toDecimalString(dispatchedQuantity),
        deliveredQuantity: toDecimalString(deliveredQuantity),
        dispatchedQuantity: toDecimalString(dispatchedQuantity),
        assignedFlow: "despacho_bodega",
        status: "completo",
        updatedAt: new Date(),
      })
      .where(eq(requestItems.id, item.id));

    await db
      .update(supplyFlowRecords)
      .set({
        status: "completado",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(supplyFlowRecords.requestItemId, item.id),
          eq(supplyFlowRecords.flowType, "despacho_bodega"),
          sql`${supplyFlowRecords.status} <> 'cancelado'`
        )
      );

    const createdItem = await createRequestItem({
      requestId: item.requestId,
      itemName: item.itemName,
      quantity: toDecimalString(pendingQuantity),
      unit: item.unit,
      approvalStatus: item.approvalStatus,
      approvedById: item.approvedById,
      approvedAt: item.approvedAt,
      rejectionReason: item.rejectionReason,
      sapItemCode: item.sapItemCode,
      sapItemDescription: item.sapItemDescription,
      assignedFlow: null,
      warehouseId: null,
      deliveredQuantity: "0.00",
      dispatchedQuantity: "0.00",
      committedQuantity: item.committedQuantity ?? "0.00",
      projectStock: item.projectStock ?? "0.00",
      sapStock: item.sapStock ?? "0.00",
      warehouseExitNote: null,
      status: "pendiente",
      notes: item.notes,
    });
    pendingRequestItemId = createdItem.id;
  } else {
    await db
      .update(requestItems)
      .set({
        assignedFlow: null,
        warehouseId: null,
        status: "pendiente",
        updatedAt: new Date(),
      })
      .where(eq(requestItems.id, item.id));
    returnedItemId = item.id;
    pendingRequestItemId = item.id;
  }

  await syncMaterialRequestFulfillmentStatus(
    item.requestId,
    params.processedById
  );

  return {
    success: true,
    requestId: item.requestId,
    returnedItemId,
    pendingRequestItemId,
    pendingQuantity: toDecimalString(pendingQuantity),
  };
}

export async function returnTransferFlowItemToRequisition(params: {
  requestItemId: number;
  processedById: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [item] = await db
    .select()
    .from(requestItems)
    .where(eq(requestItems.id, params.requestItemId))
    .limit(1);
  if (!item) {
    throw new Error("Ítem de requisición no encontrado");
  }
  if (item.assignedFlow !== "traslado_proyecto") {
    throw new Error("Solo se pueden devolver ítems asignados a traslado");
  }

  const activeFlow = await getActiveSupplyFlowForRequestItem({
    requestId: item.requestId,
    requestItemId: item.id,
    flowType: "traslado_proyecto",
  });
  if (activeFlow) {
    throw new Error(
      "Este ítem tiene una solicitud de traslado activa. Anule la ST antes de devolverlo a requisición"
    );
  }

  await db
    .update(requestItems)
    .set({
      assignedFlow: null,
      status: "pendiente",
      updatedAt: new Date(),
    })
    .where(eq(requestItems.id, item.id));

  await syncMaterialRequestFulfillmentStatus(
    item.requestId,
    params.processedById
  );

  return {
    success: true,
    requestId: item.requestId,
    returnedItemId: item.id,
    pendingQuantity: toDecimalString(item.quantity),
  };
}

export async function rejectRequestItemPendingQuantity(params: {
  requestItemId: number;
  rejectedById: number;
  rejectionReason: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [item] = await db
    .select()
    .from(requestItems)
    .where(eq(requestItems.id, params.requestItemId))
    .limit(1);
  if (!item) {
    throw new Error("Ítem de requisición no encontrado");
  }
  if (item.approvalStatus === "rechazada") {
    throw new Error("Este ítem ya fue rechazado");
  }

  const requestedQuantity = parseDecimal(item.quantity);
  const deliveredQuantity = Math.max(parseDecimal(item.deliveredQuantity), 0);
  const dispatchedQuantity = Math.max(parseDecimal(item.dispatchedQuantity), 0);
  const processedQuantity = Math.min(
    Math.max(deliveredQuantity, dispatchedQuantity),
    requestedQuantity
  );
  const pendingQuantity = Math.max(requestedQuantity - processedQuantity, 0);
  if (pendingQuantity <= 0) {
    throw new Error("Este ítem no tiene saldo pendiente para rechazar");
  }

  const reason = params.rejectionReason.trim();
  const rejectionNote = item.notes?.trim()
    ? `${item.notes.trim()}\n\nNota de rechazo de saldo: ${reason}`
    : `Nota de rechazo de saldo: ${reason}`;
  const now = new Date();

  if (processedQuantity <= 0) {
    await db
      .update(requestItems)
      .set({
        approvalStatus: "rechazada",
        approvedById: params.rejectedById,
        approvedAt: now,
        rejectionReason: reason,
        notes: rejectionNote,
        assignedFlow: null,
        status: "pendiente",
        updatedAt: now,
      })
      .where(eq(requestItems.id, item.id));

    await db
      .update(supplyFlowRecords)
      .set({
        status: "cancelado",
        notes: rejectionNote,
        updatedAt: now,
      })
      .where(
        and(
          eq(supplyFlowRecords.requestItemId, item.id),
          sql`${supplyFlowRecords.status} <> 'cancelado'`
        )
      );

    await syncMaterialRequestFulfillmentStatus(
      item.requestId,
      params.rejectedById
    );

    return {
      success: true,
      requestId: item.requestId,
      processedItemId: null,
      rejectedItemId: item.id,
      rejectedQuantity: toDecimalString(pendingQuantity),
    };
  }

  await db
    .update(requestItems)
    .set({
      quantity: toDecimalString(processedQuantity),
      deliveredQuantity: toDecimalString(
        Math.min(deliveredQuantity, processedQuantity)
      ),
      dispatchedQuantity: toDecimalString(
        Math.min(dispatchedQuantity, processedQuantity)
      ),
      status: "completo",
      updatedAt: now,
    })
    .where(eq(requestItems.id, item.id));

  const rejectedItem = await createRequestItem({
    requestId: item.requestId,
    itemName: item.itemName,
    quantity: toDecimalString(pendingQuantity),
    unit: item.unit,
    approvalStatus: "rechazada",
    approvedById: params.rejectedById,
    approvedAt: now,
    rejectionReason: reason,
    sapItemCode: item.sapItemCode,
    sapItemDescription: item.sapItemDescription,
    assignedFlow: null,
    deliveredQuantity: "0.00",
    dispatchedQuantity: "0.00",
    committedQuantity: item.committedQuantity ?? "0.00",
    projectStock: item.projectStock ?? "0.00",
    sapStock: item.sapStock ?? "0.00",
    warehouseExitNote: null,
    status: "pendiente",
    notes: rejectionNote,
  });

  await syncMaterialRequestFulfillmentStatus(
    item.requestId,
    params.rejectedById
  );

  return {
    success: true,
    requestId: item.requestId,
    processedItemId: item.id,
    rejectedItemId: rejectedItem.id,
    rejectedQuantity: toDecimalString(pendingQuantity),
  };
}

export async function rejectApprovedRequestItem(params: {
  requestItemId: number;
  rejectedById: number;
  rejectionReason: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [item] = await db
    .select()
    .from(requestItems)
    .where(eq(requestItems.id, params.requestItemId))
    .limit(1);
  if (!item) {
    throw new Error("Ítem de requisición no encontrado");
  }
  if (item.approvalStatus === "rechazada") {
    throw new Error("Este ítem ya fue rechazado");
  }
  if (
    item.approvalStatus !== "aprobada" &&
    item.approvalStatus !== "no_requiere"
  ) {
    throw new Error("Solo se pueden rechazar ítems aprobados");
  }
  if (
    parseDecimal(item.deliveredQuantity) > 0 ||
    parseDecimal(item.dispatchedQuantity) > 0
  ) {
    throw new Error(
      "Este ítem ya tiene movimientos y no se puede rechazar completo"
    );
  }
  if (item.assignedFlow) {
    throw new Error("Quite el flujo asignado antes de rechazar este ítem");
  }

  const activeFlows = await db
    .select()
    .from(supplyFlowRecords)
    .where(
      and(
        eq(supplyFlowRecords.requestItemId, item.id),
        sql`${supplyFlowRecords.status} <> 'cancelado'`
      )
    );
  if (activeFlows.length > 0) {
    throw new Error(
      "Este ítem tiene movimientos de flujo activos y no se puede rechazar"
    );
  }

  const reason = params.rejectionReason.trim();
  const rejectionNote = item.notes?.trim()
    ? `${item.notes.trim()}\n\nNota de rechazo administrativo: ${reason}`
    : `Nota de rechazo administrativo: ${reason}`;
  const now = new Date();

  await db
    .update(requestItems)
    .set({
      approvalStatus: "rechazada",
      approvedById: params.rejectedById,
      approvedAt: now,
      rejectionReason: reason,
      notes: rejectionNote,
      assignedFlow: null,
      status: "pendiente",
      updatedAt: now,
    })
    .where(eq(requestItems.id, item.id));

  const remainingItems = await db
    .select({ approvalStatus: requestItems.approvalStatus })
    .from(requestItems)
    .where(eq(requestItems.requestId, item.requestId));
  const remainingApprovedCount = remainingItems.filter(
    entry =>
      entry.approvalStatus === "aprobada" ||
      entry.approvalStatus === "no_requiere"
  ).length;

  if (remainingApprovedCount > 0) {
    await syncMaterialRequestFulfillmentStatus(
      item.requestId,
      params.rejectedById
    );
  } else {
    await syncMaterialRequestApprovalState(item.requestId, params.rejectedById);
  }

  return {
    success: true,
    requestId: item.requestId,
    rejectedItemId: item.id,
    rejectedQuantity: toDecimalString(item.quantity),
  };
}

export async function recordWarehouseExit(params: {
  requestId: number;
  requestItemId: number;
  quantity: string;
  warehouseId?: number | null;
  storageLocation?: string | null;
  note?: string;
  receivedByName?: string | null;
  processedById: number;
}) {
  const created = await recordWarehouseExitBatch({
    requestId: params.requestId,
    items: [
      {
        requestItemId: params.requestItemId,
        quantity: params.quantity,
        warehouseId: params.warehouseId,
        storageLocation: params.storageLocation,
      },
    ],
    note: params.note,
    receivedByName: params.receivedByName,
    processedById: params.processedById,
  });

  return {
    success: true,
    id: created.id,
    exitNumber: created.exitNumber,
    status: created.status,
  };
}

export async function recordWarehouseExitBatch(params: {
  requestId: number;
  destinationProjectId?: number | null;
  destinationWarehouseId?: number | null;
  items: Array<{
    requestItemId: number;
    quantity: string;
    sourceProjectId?: number | null;
    warehouseId?: number | null;
    storageLocation?: string | null;
    destinationProjectId?: number | null;
    destinationWarehouseId?: number | null;
    targetType?: "subproyecto" | "activo_fijo" | null;
    subProjectId?: number | null;
    fixedAssetSapItemCode?: string | null;
    fixedAssetName?: string | null;
  }>;
  note?: string;
  receivedByName?: string | null;
  processedById: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  if (params.items.length === 0) {
    throw new Error("Debe registrar al menos un ítem");
  }

  const requestItemIds = params.items.map(item => item.requestItemId);
  const uniqueRequestItemIds = Array.from(new Set(requestItemIds));
  if (uniqueRequestItemIds.length !== requestItemIds.length) {
    throw new Error("No se puede repetir el mismo ítem en una salida");
  }

  const [request] = await db
    .select({
      projectId: materialRequests.projectId,
      requestNumber: materialRequests.requestNumber,
    })
    .from(materialRequests)
    .where(eq(materialRequests.id, params.requestId))
    .limit(1);

  if (!request) {
    throw new Error("Requisición no encontrada");
  }
  const getEntrySourceProjectId = (entry: {
    sourceProjectId?: number | null;
  }) => {
    const sourceProjectId = Number(entry.sourceProjectId ?? 0);
    return Number.isInteger(sourceProjectId) && sourceProjectId > 0
      ? sourceProjectId
      : request.projectId;
  };
  const sourceProjectIds = Array.from(
    new Set(params.items.map(entry => getEntrySourceProjectId(entry)))
  );
  if (sourceProjectIds.length > 1) {
    throw new Error(
      "Seleccione ítems de una misma bodega/proyecto origen para crear la salida"
    );
  }
  const warehouseExitProjectId = sourceProjectIds[0] ?? request.projectId;

  const selectedItems = await db
    .select()
    .from(requestItems)
    .where(inArray(requestItems.id, uniqueRequestItemIds));
  const itemById = new Map(selectedItems.map(item => [item.id, item]));
  const transferSourceWarehouseRows =
    uniqueRequestItemIds.length > 0
      ? await db
          .select({
            materialRequestItemId: transferRequestItems.materialRequestItemId,
            sourceProjectId: transferRequestItems.sourceProjectId,
            sourceWarehouseId: transferRequestItems.sourceWarehouseId,
          })
          .from(transferRequestItems)
          .innerJoin(
            transferRequests,
            eq(transferRequestItems.transferRequestId, transferRequests.id)
          )
          .where(
            and(
              inArray(
                transferRequestItems.materialRequestItemId,
                uniqueRequestItemIds
              ),
              isNotNull(transferRequestItems.sourceWarehouseId),
              inArray(transferRequests.status, [
                "pendiente",
                "aprobada",
                "convertida",
              ])
            )
          )
      : [];
  const transferSourceScopesByItemId = new Map<number, Set<string>>();
  for (const row of transferSourceWarehouseRows) {
    if (!row.materialRequestItemId || !row.sourceWarehouseId) continue;
    const sourceProjectId = row.sourceProjectId ?? request.projectId;
    const sourceScopes =
      transferSourceScopesByItemId.get(row.materialRequestItemId) ??
      new Set<string>();
    sourceScopes.add(`${sourceProjectId}:${row.sourceWarehouseId}`);
    transferSourceScopesByItemId.set(row.materialRequestItemId, sourceScopes);
  }

  for (const requestItemId of uniqueRequestItemIds) {
    const item = itemById.get(requestItemId);
    if (!item) {
      throw new Error("Ítem de requisición no encontrado");
    }
    if (item.requestId !== params.requestId) {
      throw new Error(
        "Todos los ítems de la salida deben pertenecer a la misma requisición"
      );
    }

    const quantity = params.items.find(
      entry => entry.requestItemId === requestItemId
    )?.quantity;
    const dispatchedQuantity = parseDecimal(quantity);
    const pendingQuantity = getWarehouseExitPendingQuantityForRequestItem(item);

    if (dispatchedQuantity <= 0) {
      throw new Error(
        `La cantidad despachada de ${item.itemName} debe ser mayor que cero`
      );
    }
    if (dispatchedQuantity - pendingQuantity > 0.000001) {
      throw new Error(
        `La cantidad despachada de ${item.itemName} no puede exceder la cantidad recibida disponible para salida`
      );
    }
    if (!item.sapItemCode?.trim()) {
      throw new Error(`El ítem ${item.itemName} no tiene código SAP`);
    }
  }

  const requestedByStockKey = new Map<
    string,
    {
      sapItemCode: string | null;
      itemName: string;
      sourceProjectId: number;
      warehouseId: number;
      storageLocation: string | null;
      quantity: number;
    }
  >();
  for (const entry of params.items) {
    const item = itemById.get(entry.requestItemId)!;
    if (!entry.warehouseId) {
      throw new Error(`Seleccione almacén origen para ${item.itemName}`);
    }
    const sourceProjectId = getEntrySourceProjectId(entry);
    if (
      transferSourceScopesByItemId
        .get(entry.requestItemId)
        ?.has(`${sourceProjectId}:${entry.warehouseId}`)
    ) {
      throw new Error(
        `${item.itemName}: no se puede despachar desde la misma bodega/proyecto de origen del traslado`
      );
    }
    const assignment = await resolveProjectAssignment(
      sourceProjectId,
      entry.warehouseId
    );
    if (!assignment) {
      throw new Error(
        `Seleccione un almacén activo de la bodega/proyecto origen para ${item.itemName}`
      );
    }
    const sapItemCode = item.sapItemCode?.trim() || null;
    const storageLocation = normalizeInventoryStorageLocation(
      entry.storageLocation
    );
    const stockKey = `${
      sapItemCode || item.itemName.trim().toLowerCase()
    }::${sourceProjectId}::${entry.warehouseId}::${storageLocation ?? ""}`;
    const current = requestedByStockKey.get(stockKey) ?? {
      sapItemCode,
      itemName: item.itemName,
      sourceProjectId,
      warehouseId: entry.warehouseId,
      storageLocation,
      quantity: 0,
    };
    current.quantity += parseDecimal(entry.quantity);
    requestedByStockKey.set(stockKey, current);
  }

  for (const requested of Array.from(requestedByStockKey.values())) {
    const stockRows = await listInventoryRowsForStock({
      sapItemCode: requested.sapItemCode,
      itemName: requested.itemName,
      projectId: requested.sourceProjectId,
      warehouseId: requested.warehouseId,
      ...(requested.storageLocation
        ? { storageLocation: requested.storageLocation }
        : {}),
      includeUnclassifiedProjectStock: true,
    });
    const availableQuantity = stockRows.reduce(
      (sum, row) => sum + parseDecimal(row.currentStock),
      0
    );

    if (requested.quantity - availableQuantity > 0.000001) {
      throw new Error(
        `Stock insuficiente para ${requested.itemName}${
          requested.storageLocation
            ? ` en ${requested.storageLocation}`
            : " en el almacén seleccionado"
        }. Disponible: ${toDecimalString(
          availableQuantity
        )}, solicitado para salida: ${toDecimalString(requested.quantity)}.`
      );
    }
  }

  const existingDraftRows = await db
    .select({
      flow: supplyFlowRecords,
      warehouseExit: warehouseExits,
    })
    .from(supplyFlowRecords)
    .innerJoin(
      warehouseExits,
      eq(supplyFlowRecords.sapDocumentNumber, warehouseExits.exitNumber)
    )
    .where(
      and(
        eq(supplyFlowRecords.requestId, params.requestId),
        inArray(supplyFlowRecords.requestItemId, uniqueRequestItemIds),
        eq(supplyFlowRecords.flowType, "despacho_bodega"),
        eq(supplyFlowRecords.status, "pendiente"),
        isNotNull(supplyFlowRecords.sapDocumentNumber),
        eq(warehouseExits.materialRequestId, params.requestId),
        eq(warehouseExits.status, "borrador")
      )
    );

  if (existingDraftRows[0]) {
    throw new Error(
      `Ya existe la salida en borrador ${existingDraftRows[0].warehouseExit.exitNumber} para este ítem. Abra o anule ese borrador antes de crear una nueva.`
    );
  }

  const targetByRequestItemId = new Map<
    number,
    Awaited<ReturnType<typeof resolveWarehouseExitItemTarget>>
  >();
  const destinationByRequestItemId = new Map<
    number,
    { projectId: number; warehouseId: number } | null
  >();
  for (const entry of params.items) {
    const item = itemById.get(entry.requestItemId)!;
    const hasExplicitDestinationScope =
      entry.destinationProjectId != null ||
      entry.destinationWarehouseId != null ||
      params.destinationProjectId != null ||
      params.destinationWarehouseId != null;
    if (hasExplicitDestinationScope) {
      const destinationProjectId =
        entry.destinationProjectId ?? params.destinationProjectId ?? null;
      const destinationWarehouseId =
        entry.destinationWarehouseId ?? params.destinationWarehouseId ?? null;
      const destinationAssignment = await resolveProjectAssignment(
        destinationProjectId,
        destinationWarehouseId
      );
      if (!destinationAssignment) {
        throw new Error(
          `Seleccione almacén destino y bodega/proyecto destino para ${item.itemName}`
        );
      }
      destinationByRequestItemId.set(entry.requestItemId, {
        projectId: destinationAssignment.projectId,
        warehouseId: destinationAssignment.warehouseId,
      });
    } else {
      destinationByRequestItemId.set(entry.requestItemId, null);
    }

    const hasExplicitTarget =
      entry.targetType !== undefined ||
      entry.subProjectId !== undefined ||
      entry.fixedAssetSapItemCode !== undefined ||
      entry.fixedAssetName !== undefined;
    targetByRequestItemId.set(
      entry.requestItemId,
      await resolveWarehouseExitItemTarget({
        projectId: request.projectId,
        requestNumber: request.requestNumber,
        itemName: item.sapItemDescription || item.itemName,
        targetType: hasExplicitTarget ? entry.targetType : item.targetType,
        subProjectId: hasExplicitTarget
          ? entry.subProjectId
          : item.subProjectId,
        fixedAssetSapItemCode: hasExplicitTarget
          ? entry.fixedAssetSapItemCode
          : item.fixedAssetSapItemCode,
        fixedAssetName: hasExplicitTarget
          ? entry.fixedAssetName
          : item.fixedAssetName,
      })
    );
  }

  const created = await createWarehouseExit(
    {
      projectId: warehouseExitProjectId,
      destinationProjectId: params.destinationProjectId ?? undefined,
      destinationWarehouseId: params.destinationWarehouseId ?? undefined,
      materialRequestId: params.requestId,
      createdById: params.processedById,
      status: "borrador",
      exitDate: new Date(),
      notes: params.note,
      receivedByName: params.receivedByName?.trim() || null,
    },
    params.items.map(entry => {
      const item = itemById.get(entry.requestItemId)!;
      const target = targetByRequestItemId.get(entry.requestItemId)!;
      const destination = destinationByRequestItemId.get(entry.requestItemId);
      return {
        materialRequestItemId: entry.requestItemId,
        warehouseId: entry.warehouseId,
        storageLocation: normalizeInventoryStorageLocation(
          entry.storageLocation
        ),
        ...(destination
          ? {
              destinationProjectId: destination.projectId,
              destinationWarehouseId: destination.warehouseId,
            }
          : {}),
        sapItemCode: item.sapItemCode ?? "",
        itemName: item.sapItemDescription || item.itemName,
        quantity: entry.quantity,
        unit: item.unit,
        ...target,
        notes: params.note,
      };
    })
  );

  await db.insert(supplyFlowRecords).values(
    params.items.map(entry => ({
      requestId: params.requestId,
      requestItemId: entry.requestItemId,
      flowType: "despacho_bodega" as const,
      sourceWarehouse: "Bodega del Proyecto",
      sapDocumentType: "salida_inventario" as const,
      sapDocumentNumber: created.exitNumber,
      processedById: params.processedById,
      notes: params.note ?? null,
      status: "pendiente" as const,
    }))
  );

  return {
    success: true,
    id: created.id,
    exitNumber: created.exitNumber,
    status: "borrador",
    itemCount: params.items.length,
  };
}

// ============================================================
// SUPPLY FLOW RECORDS
// ============================================================
export async function createSupplyFlowRecord(data: InsertSupplyFlowRecord) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const [flowRecord] = await db
    .insert(supplyFlowRecords)
    .values(data)
    .returning({ id: supplyFlowRecords.id });
  return { id: flowRecord.id };
}

export async function getSupplyFlowByRequestId(requestId: number) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(supplyFlowRecords)
    .where(eq(supplyFlowRecords.requestId, requestId))
    .orderBy(desc(supplyFlowRecords.createdAt));
}

export async function getSupplyFlowRecordById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const rows = await db
    .select({
      flow: supplyFlowRecords,
      request: materialRequests,
      project: projects,
    })
    .from(supplyFlowRecords)
    .leftJoin(
      materialRequests,
      eq(supplyFlowRecords.requestId, materialRequests.id)
    )
    .leftJoin(projects, eq(materialRequests.projectId, projects.id))
    .where(eq(supplyFlowRecords.id, id))
    .limit(1);

  return rows[0];
}

export async function listDirectPurchaseFlowItemsByOrder(params: {
  purchaseOrderNumber: string;
  sapItemCode?: string | null;
  requestItemIds?: number[];
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [
    eq(supplyFlowRecords.flowType, "compra_directa"),
    eq(supplyFlowRecords.purchaseOrderNumber, params.purchaseOrderNumber),
    isNotNull(supplyFlowRecords.requestItemId),
    sql`${supplyFlowRecords.status} <> 'cancelado'`,
  ];

  if (params.sapItemCode?.trim()) {
    conditions.push(eq(requestItems.sapItemCode, params.sapItemCode.trim()));
  }
  if (params.requestItemIds?.length) {
    conditions.push(inArray(requestItems.id, params.requestItemIds));
  }

  return db
    .select({
      flow: supplyFlowRecords,
      item: requestItems,
    })
    .from(supplyFlowRecords)
    .innerJoin(
      requestItems,
      eq(supplyFlowRecords.requestItemId, requestItems.id)
    )
    .where(and(...conditions))
    .orderBy(desc(supplyFlowRecords.createdAt), asc(requestItems.id));
}

export async function updateSupplyFlowRecord(
  id: number,
  data: Partial<InsertSupplyFlowRecord>
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db
    .update(supplyFlowRecords)
    .set(data)
    .where(eq(supplyFlowRecords.id, id));
  return { success: true };
}

export async function listSupplyFlowRecords(filters?: {
  ids?: number[];
  flowType?: string;
  status?: string;
  requestedById?: number;
  projectId?: number;
  projectIds?: number[];
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [];
  if (filters?.ids)
    conditions.push(
      filters.ids.length > 0
        ? inArray(supplyFlowRecords.id, filters.ids)
        : sql`false`
    );
  if (filters?.flowType)
    conditions.push(eq(supplyFlowRecords.flowType, filters.flowType as any));
  if (filters?.status)
    conditions.push(eq(supplyFlowRecords.status, filters.status as any));
  if (filters?.requestedById) {
    conditions.push(eq(materialRequests.requestedById, filters.requestedById));
  }
  if (filters?.projectId) {
    conditions.push(eq(materialRequests.projectId, filters.projectId));
  }
  if (filters?.projectIds) {
    applyProjectScope(
      conditions,
      materialRequests.projectId,
      filters.projectIds
    );
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  return db
    .select({
      flow: supplyFlowRecords,
      request: materialRequests,
      project: projects,
    })
    .from(supplyFlowRecords)
    .leftJoin(
      materialRequests,
      eq(supplyFlowRecords.requestId, materialRequests.id)
    )
    .leftJoin(projects, eq(materialRequests.projectId, projects.id))
    .where(where)
    .orderBy(desc(supplyFlowRecords.createdAt), desc(supplyFlowRecords.id));
}

export async function listPendingFlowQueueItems(filters?: {
  flowType?: string;
  requestedById?: number;
  projectId?: number;
  projectIds?: number[];
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [
    isNotNull(requestItems.assignedFlow),
    sql`${materialRequests.status} NOT IN ('borrador', 'flujo_completado', 'cerrada', 'cerrada_incompleta', 'anulada')`,
    sql`${requestItems.approvalStatus} IN ('aprobada', 'no_requiere')`,
  ];

  if (filters?.flowType) {
    conditions.push(eq(requestItems.assignedFlow, filters.flowType as any));
  }
  if (filters?.requestedById) {
    conditions.push(eq(materialRequests.requestedById, filters.requestedById));
  }
  if (filters?.projectId) {
    conditions.push(eq(materialRequests.projectId, filters.projectId));
  }
  if (filters?.projectIds) {
    applyProjectScope(
      conditions,
      materialRequests.projectId,
      filters.projectIds
    );
  }

  const candidateRows = await db
    .select({
      item: requestItems,
      request: materialRequests,
      project: projects,
    })
    .from(requestItems)
    .innerJoin(
      materialRequests,
      eq(requestItems.requestId, materialRequests.id)
    )
    .leftJoin(projects, eq(materialRequests.projectId, projects.id))
    .where(and(...conditions))
    .orderBy(
      asc(requestItems.assignedFlow),
      desc(materialRequests.createdAt),
      asc(materialRequests.requestNumber),
      asc(requestItems.id)
    );

  const requestItemIds = candidateRows
    .map(row => row.item.id)
    .filter((value): value is number => typeof value === "number");

  if (requestItemIds.length === 0) {
    return [];
  }

  const sapCodes = candidateRows
    .map(row => row.item.sapItemCode?.trim())
    .filter((value): value is string => Boolean(value));

  const [activeFlows, procurementInsightsByCode] = await Promise.all([
    db
      .select()
      .from(supplyFlowRecords)
      .where(
        and(
          isNotNull(supplyFlowRecords.requestItemId),
          inArray(supplyFlowRecords.requestItemId, requestItemIds),
          sql`${supplyFlowRecords.status} <> 'cancelado'`
        )
      ),
    getSapProcurementInsightsByCodes(sapCodes),
  ]);

  const activeFlowsByItemId = new Map<number, typeof activeFlows>();
  for (const flow of activeFlows) {
    if (!flow.requestItemId) continue;
    const current = activeFlowsByItemId.get(flow.requestItemId) ?? [];
    current.push(flow);
    activeFlowsByItemId.set(flow.requestItemId, current);
  }

  const filteredRows = candidateRows.filter(row => {
    const assignedFlow = row.item.assignedFlow;
    if (!assignedFlow) return false;

    if (assignedFlow === "despacho_bodega") {
      const hasDraftExit = (activeFlowsByItemId.get(row.item.id) ?? []).some(
        flow =>
          flow.flowType === "despacho_bodega" &&
          flow.status === "pendiente" &&
          Boolean(flow.sapDocumentNumber)
      );
      if (hasDraftExit) return false;

      return (
        parseDecimal(row.item.dispatchedQuantity) <
        parseDecimal(row.item.quantity)
      );
    }

    const activeForSameFlow = (activeFlowsByItemId.get(row.item.id) ?? []).some(
      flow => flow.flowType === assignedFlow
    );

    return !activeForSameFlow;
  });

  const dispatchRowsByProjectId = new Map<number, typeof filteredRows>();
  for (const row of filteredRows) {
    if (row.item.assignedFlow !== "despacho_bodega") continue;
    const projectRows =
      dispatchRowsByProjectId.get(row.request.projectId) ?? [];
    projectRows.push(row);
    dispatchRowsByProjectId.set(row.request.projectId, projectRows);
  }
  const dispatchStockByItemId = new Map<
    number,
    Awaited<ReturnType<typeof listVisibleWarehouseStockForItems>>[number]
  >();
  await Promise.all(
    Array.from(dispatchRowsByProjectId.entries()).map(
      async ([projectId, projectRows]) => {
        const projectWarehouses = await listProjectWarehouses(projectId, {
          isActive: true,
        });
        const stocks = await listVisibleWarehouseStockForItems({
          warehouseIds: projectWarehouses.map(warehouse => warehouse.id),
          items: projectRows.map(row => ({
            id: row.item.id,
            sapItemCode: row.item.sapItemCode?.trim() || null,
            itemName: row.item.itemName,
          })),
        });
        for (const stock of stocks) {
          dispatchStockByItemId.set(stock.itemId, stock);
        }
      }
    )
  );

  return filteredRows.map(row => {
    const sapCode = row.item.sapItemCode?.trim() || null;
    const insight = sapCode ? procurementInsightsByCode[sapCode] : undefined;
    const resolvedSapDescription =
      row.item.sapItemDescription?.trim() || insight?.sapDescription || null;
    const dispatchStock =
      row.item.assignedFlow === "despacho_bodega"
        ? dispatchStockByItemId.get(row.item.id)
        : null;

    return {
      ...row,
      item: {
        ...row.item,
        sapItemDescription: resolvedSapDescription,
        projectStock:
          row.item.assignedFlow === "despacho_bodega"
            ? (dispatchStock?.quantity ?? "0.00")
            : row.item.projectStock,
        projectStockWarehouses:
          row.item.assignedFlow === "despacho_bodega"
            ? (dispatchStock?.warehouses ?? [])
            : [],
        dispatchStock:
          row.item.assignedFlow === "despacho_bodega"
            ? (dispatchStock?.quantity ?? "0.00")
            : null,
        dispatchStockOptions:
          row.item.assignedFlow === "despacho_bodega"
            ? (dispatchStock?.warehouses ?? [])
            : [],
      },
      purchaseInsight: {
        sapDescription: resolvedSapDescription,
        lastPurchase: insight?.lastPurchase ?? null,
        minimumPurchase: insight?.minimumPurchase ?? null,
      },
    };
  });
}

export async function getActiveSupplyFlowForRequestItem(params: {
  requestId: number;
  requestItemId: number;
  flowType:
    | "compra_directa"
    | "despacho_bodega"
    | "traslado_proyecto"
    | "solicitud_compra";
}) {
  const db = await getDb();
  if (!db) return undefined;

  const rows = await db
    .select()
    .from(supplyFlowRecords)
    .where(
      and(
        eq(supplyFlowRecords.requestId, params.requestId),
        eq(supplyFlowRecords.requestItemId, params.requestItemId),
        eq(supplyFlowRecords.flowType, params.flowType),
        sql`${supplyFlowRecords.status} <> 'cancelado'`
      )
    )
    .orderBy(desc(supplyFlowRecords.createdAt))
    .limit(1);

  return rows[0];
}

// ============================================================
// AUTO-NUMBERING: Purchase Orders
// ============================================================
export async function generatePurchaseOrderNumber(
  projectId: number,
  classification: "oc" | "cd" = "oc"
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const project = await getProjectById(projectId);
  if (!project) {
    throw new Error("Proyecto no encontrado para correlativo");
  }

  const projectCode = project.code.trim();
  if (!projectCode) {
    throw new Error("El proyecto no tiene código para correlativo");
  }

  const sequencePrefixes = ["OC", "CD"];
  const [legacyRows, orderRows] = await Promise.all([
    db
      .select({ documentNumber: supplyFlowRecords.purchaseOrderNumber })
      .from(supplyFlowRecords)
      .innerJoin(
        materialRequests,
        eq(supplyFlowRecords.requestId, materialRequests.id)
      )
      .where(
        and(
          isNotNull(supplyFlowRecords.purchaseOrderNumber),
          eq(materialRequests.projectId, projectId)
        )
      ),
    db
      .select({ documentNumber: purchaseOrders.orderNumber })
      .from(purchaseOrders)
      .where(eq(purchaseOrders.projectId, projectId)),
  ]);

  return buildProjectScopedDocumentNumber({
    prefix: classification === "cd" ? "CD" : "OC",
    projectCode,
    existingNumbers: [
      ...legacyRows.map(row => row.documentNumber),
      ...orderRows.map(row => row.documentNumber),
    ],
    sequencePrefixes,
  });
}

export async function generatePurchaseRequestNumber(projectId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return generateProjectScopedDocumentNumber({
    prefix: "SC",
    projectId,
    selectExistingNumbers: async scopedProjectId => {
      const rows = await db
        .select({ documentNumber: purchaseRequests.requestNumber })
        .from(purchaseRequests)
        .where(eq(purchaseRequests.projectId, scopedProjectId));
      return rows.map(row => row.documentNumber);
    },
  });
}

export async function generateTransferRequestNumber(projectId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return generateTransferRequestNumberWithClient(db, projectId);
}

async function generateTransferRequestNumberWithClient(
  client: any,
  projectId: number
) {
  const [project] = await client
    .select({ code: projects.code })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    throw new Error("Proyecto no encontrado para correlativo");
  }

  const projectCode = project.code.trim();
  if (!projectCode) {
    throw new Error("El proyecto no tiene código para correlativo");
  }

  const rows = await client
    .select({ documentNumber: transferRequests.requestNumber })
    .from(transferRequests)
    .where(eq(transferRequests.projectId, projectId));

  return findAvailableProjectScopedDocumentNumber({
    prefix: "ST",
    projectCode,
    existingNumbers: rows.map(
      (row: { documentNumber: string }) => row.documentNumber
    ),
    isDocumentNumberTaken: async documentNumber => {
      const [existing] = await client
        .select({ id: transferRequests.id })
        .from(transferRequests)
        .where(eq(transferRequests.requestNumber, documentNumber))
        .limit(1);
      return Boolean(existing);
    },
  });
}

export async function generateTransferNumber(projectId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return generateProjectScopedDocumentNumber({
    prefix: "TR",
    projectId,
    selectExistingNumbers: async scopedProjectId => {
      const rows = await db
        .select({ documentNumber: transfers.transferNumber })
        .from(transfers)
        .innerJoin(
          transferRequests,
          eq(transfers.transferRequestId, transferRequests.id)
        )
        .where(eq(transferRequests.projectId, scopedProjectId));
      return rows.map(row => row.documentNumber);
    },
  });
}

export async function generateRemissionGuideNumber(projectId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return generateProjectScopedDocumentNumber({
    prefix: "GR",
    projectId,
    selectExistingNumbers: async scopedProjectId => {
      const rows = await db
        .select({ documentNumber: remissionGuides.guideNumber })
        .from(remissionGuides)
        .innerJoin(transfers, eq(remissionGuides.transferId, transfers.id))
        .innerJoin(
          transferRequests,
          eq(transfers.transferRequestId, transferRequests.id)
        )
        .where(eq(transferRequests.projectId, scopedProjectId));
      return rows.map(row => row.documentNumber);
    },
  });
}

export async function generateReceiptNumber(projectId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return generateProjectScopedDocumentNumber({
    prefix: "RE",
    projectId,
    selectExistingNumbers: async scopedProjectId => {
      const rows = await db
        .select({ documentNumber: receipts.receiptNumber })
        .from(receipts)
        .leftJoin(
          purchaseOrders,
          and(
            eq(receipts.sourceType, "purchase_order"),
            eq(receipts.sourceId, purchaseOrders.id)
          )
        )
        .leftJoin(
          transfers,
          and(
            eq(receipts.sourceType, "transfer"),
            eq(receipts.sourceId, transfers.id)
          )
        )
        .leftJoin(
          transferRequests,
          eq(transfers.transferRequestId, transferRequests.id)
        )
        .where(
          or(
            eq(receipts.projectId, scopedProjectId),
            and(
              isNull(receipts.projectId),
              eq(purchaseOrders.projectId, scopedProjectId)
            ),
            and(
              isNull(receipts.projectId),
              eq(transferRequests.projectId, scopedProjectId)
            )
          )
        );
      return rows.map(row => row.documentNumber);
    },
  });
}

export async function generateInvoiceDocumentNumber(projectId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return generateProjectScopedDocumentNumber({
    prefix: "FT",
    projectId,
    selectExistingNumbers: async scopedProjectId => {
      const rows = await db
        .select({ documentNumber: invoices.invoiceDocumentNumber })
        .from(invoices)
        .where(eq(invoices.projectId, scopedProjectId));
      return rows.map(row => row.documentNumber);
    },
  });
}

export async function generateWarehouseExitNumber(projectId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return generateProjectScopedDocumentNumber({
    prefix: "SB",
    projectId,
    selectExistingNumbers: async scopedProjectId => {
      const rows = await db
        .select({ documentNumber: warehouseExits.exitNumber })
        .from(warehouseExits)
        .where(eq(warehouseExits.projectId, scopedProjectId));
      return rows.map(row => row.documentNumber);
    },
  });
}

export async function generateOpeningBalanceNumber(projectId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const project = await getProjectForDiagnostic(projectId);
  if (!project) throw new Error("Proyecto no encontrado para correlativo");
  const rows = await db
    .select({ documentNumber: openingBalances.balanceNumber })
    .from(openingBalances)
    .where(eq(openingBalances.projectId, projectId));

  return findAvailableProjectScopedDocumentNumber({
    prefix: "SI",
    projectCode: project.code,
    existingNumbers: rows.map(row => row.documentNumber),
    isDocumentNumberTaken: async documentNumber => {
      if (isRetiredOpeningBalanceNumber(documentNumber)) return true;
      const [existing] = await db
        .select({ id: openingBalances.id })
        .from(openingBalances)
        .where(eq(openingBalances.balanceNumber, documentNumber))
        .limit(1);
      return Boolean(existing);
    },
  });
}

function buildPurchaseRequestDocument(params: {
  requestNumber: string;
  projectLabel: string;
  purchaseType: string;
  neededBy: Date | string | null | undefined;
  printedAt?: Date | string | null | undefined;
  items: Array<{
    itemName: string;
    partNumber?: string | null;
    quantity: string | number;
    unit?: string | null;
    unitPrice?: string | number | null;
  }>;
}) {
  return buildProcurementPdfBase64({
    title: "Solicitud de Compra",
    documentNumber: params.requestNumber,
    badgeText: "SC",
    primaryFields: [
      {
        label: "Proyecto",
        value: params.projectLabel,
      },
      {
        label: "Tipo de compra",
        value: params.purchaseType,
      },
    ],
    secondaryFields: [
      {
        label: "Fecha necesaria",
        value: formatDateLabel(params.neededBy),
      },
      {
        label: "Generado",
        value: formatDateLabel(params.printedAt ?? new Date()),
      },
      {
        label: "Items",
        value: `${params.items.length} registrados`,
      },
    ],
    items: params.items.map(item => ({
      description: item.itemName,
      quantityLabel: `${item.quantity} ${item.unit ?? ""}`.trim(),
      metaLines: [
        item.partNumber?.trim() ? `No. parte: ${item.partNumber.trim()}` : "",
      ].filter(Boolean),
    })),
    generatedLabel: formatDateLabel(params.printedAt ?? new Date()),
    footerNote: "Solicitud generada automáticamente por BuildReq.",
  });
}

async function getPreferredSupplierSalesContact(params: {
  supplierId?: number | null;
  projectId?: number | null;
}) {
  if (!params.supplierId) return null;

  const projectContacts = params.projectId
    ? await listSupplierContacts({
        supplierId: params.supplierId,
        projectId: params.projectId,
      })
    : [];
  const contactRows =
    projectContacts.length > 0
      ? projectContacts
      : await listSupplierContacts({ supplierId: params.supplierId });

  return (
    contactRows.find(row => row.contact.contactType === "ventas")?.contact ??
    contactRows[0]?.contact ??
    null
  );
}

type SupplierContactReference = {
  id?: number | null;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
};

function buildSupplierContactSnapshot(
  contact: SupplierContactReference | null | undefined
) {
  return {
    supplierContactId: contact?.id ?? null,
    salesAdvisorName: contact?.name?.trim() || null,
    salesAdvisorPhone: contact?.phone?.trim() || null,
    salesAdvisorEmail: contact?.email?.trim() || null,
  };
}

function buildPurchaseOrderSalesAdvisorContact(
  purchaseOrder: typeof purchaseOrders.$inferSelect,
  contact: typeof supplierContacts.$inferSelect | null | undefined
) {
  const name = purchaseOrder.salesAdvisorName?.trim() || contact?.name || "";
  if (!name) return null;

  return {
    id: purchaseOrder.supplierContactId ?? contact?.id ?? null,
    supplierId: contact?.supplierId ?? purchaseOrder.supplierId ?? null,
    projectId: contact?.projectId ?? purchaseOrder.projectId,
    contactType: contact?.contactType ?? "ventas",
    branchName: contact?.branchName ?? null,
    name,
    phone: purchaseOrder.salesAdvisorPhone?.trim() || contact?.phone || null,
    email: purchaseOrder.salesAdvisorEmail?.trim() || contact?.email || null,
    address: contact?.address ?? null,
    isActive: contact?.isActive ?? true,
  };
}

function formatSupplierContactReference(
  contact: SupplierContactReference | null | undefined
) {
  if (!contact) return "-";

  return (
    [contact.name, contact.phone, contact.email]
      .map(value => value?.trim())
      .filter((value): value is string => Boolean(value))
      .join(" / ") || "-"
  );
}

function buildPurchaseOrderItemDestinationLabel(item: {
  target?: {
    type?: "subproyecto" | "activo_fijo" | string | null;
    label?: string | null;
    subProjectId?: number | null;
    fixedAssetSapItemCode?: string | null;
    fixedAssetName?: string | null;
  } | null;
  targetLabel?: string | null;
  targetType?: "subproyecto" | "activo_fijo" | null;
  subProjectId?: number | null;
  fixedAssetSapItemCode?: string | null;
  fixedAssetName?: string | null;
}) {
  const explicitLabel = item.targetLabel?.trim() || item.target?.label?.trim();
  if (explicitLabel) return explicitLabel;

  const targetType = item.target?.type ?? item.targetType;
  if (targetType === "subproyecto") {
    const subProjectId = item.target?.subProjectId ?? item.subProjectId;
    return subProjectId ? `Subproyecto #${subProjectId}` : "-";
  }

  if (targetType === "activo_fijo") {
    const code =
      item.target?.fixedAssetSapItemCode ?? item.fixedAssetSapItemCode;
    const name = item.target?.fixedAssetName ?? item.fixedAssetName;
    if (!code) return "-";
    return name ? `Activo fijo: ${code} - ${name}` : `Activo fijo: ${code}`;
  }

  return "-";
}

function buildPurchaseOrderDocument(params: {
  orderNumber: string;
  orderId?: string | number | null;
  classification: string;
  status?: string | null;
  projectLabel: string;
  supplierLabel: string;
  createdAt?: Date | string | null | undefined;
  neededBy: Date | string | null | undefined;
  printedAt?: Date | string | null | undefined;
  requestedByLabel?: string | null;
  preparedByLabel?: string | null;
  originalRequestLabel?: string | null;
  salesAdvisorLabel?: string | null;
  observations?: string | null;
  paymentMethodLabel?: string | null;
  currency?: PurchaseCurrency | null;
  pricesIncludeTax?: boolean | null;
  quoteLabel?: string | null;
  digitalSeal?: {
    verificationUrl: string;
    verificationCode: string;
    signerName: string;
    signerRole: string;
    signedAt: Date | string;
    sealType: PurchaseOrderSealType;
    payloadHash: string;
  } | null;
  items: Array<{
    itemName: string;
    currentSapItemCode?: string | null;
    originalSapItemCode?: string | null;
    brand?: string | null;
    partNumber?: string | null;
    quantity: string | number;
    unit?: string | null;
    unitPrice?: string | number | null;
    subtotal?: string | number | null;
    taxCode?: string | null;
    additionalTaxCodes?: string[] | string | null;
    taxBreakdown?: PurchaseOrderTaxBreakdownEntry[] | string | null;
    target?: {
      type?: "subproyecto" | "activo_fijo" | string | null;
      label?: string | null;
      subProjectId?: number | null;
      fixedAssetSapItemCode?: string | null;
      fixedAssetName?: string | null;
    } | null;
    targetLabel?: string | null;
    targetType?: "subproyecto" | "activo_fijo" | null;
    subProjectId?: number | null;
    fixedAssetSapItemCode?: string | null;
    fixedAssetName?: string | null;
  }>;
}) {
  const summary = summarizePurchaseOrderLines(
    params.items.map(item => ({
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      subtotal: item.subtotal,
      pricesIncludeTax: params.pricesIncludeTax,
      taxCode: item.taxCode,
      additionalTaxCodes: item.additionalTaxCodes,
      taxBreakdown: item.taxBreakdown,
    }))
  );
  const normalizedStatus = params.status?.trim().toLowerCase() ?? "";
  const isCancelled = ["anulada", "anulado", "cancelada", "cancelado"].includes(
    normalizedStatus
  );
  const watermarkText = isCancelled
    ? "ANULADA"
    : !["emitida", "enviada", "parcialmente_recibida", "recibida"].includes(
          normalizedStatus
        )
      ? "NO OFICIAL"
      : null;

  return buildPurchaseOrderPrintPdfBase64({
    orderNumber: params.orderNumber,
    orderId: String(params.orderId ?? params.orderNumber),
    projectLabel: params.projectLabel,
    supplierLabel: params.supplierLabel,
    createdDateLabel: formatPrintDateLabel(
      params.createdAt ?? params.printedAt ?? new Date()
    ),
    deliveryDateLabel: params.neededBy
      ? formatPrintDateLabel(params.neededBy)
      : "INMEDIATA",
    requestedByLabel: params.requestedByLabel?.trim() || "-",
    preparedByLabel:
      params.preparedByLabel?.trim() || params.requestedByLabel?.trim() || "-",
    originalRequestLabel: params.originalRequestLabel?.trim() || "-",
    salesAdvisorLabel: params.salesAdvisorLabel?.trim() || "-",
    paymentMethodLabel: params.paymentMethodLabel?.trim() || "-",
    currencyLabel: getPurchaseCurrencyLabel(params.currency),
    pricesIncludeTax: params.pricesIncludeTax === true,
    watermarkText,
    observations: params.observations?.trim() || "-",
    quoteLabel: params.quoteLabel?.trim() || "-",
    items: params.items.map((item, index) => {
      const amounts = calculatePurchaseOrderLineAmounts({
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        subtotal: item.subtotal,
        pricesIncludeTax: params.pricesIncludeTax,
        taxCode: item.taxCode,
        additionalTaxCodes: item.additionalTaxCodes,
        taxBreakdown: item.taxBreakdown,
      });

      return {
        itemNumber: String(index + 1),
        description: item.brand
          ? `${item.itemName} | Marca: ${item.brand}`
          : item.itemName,
        destinationLabel: buildPurchaseOrderItemDestinationLabel(item),
        partNumber:
          item.partNumber ||
          item.currentSapItemCode ||
          item.originalSapItemCode ||
          "-",
        quantityLabel: formatPrintNumberLabel(item.quantity),
        unitPriceLabel: formatPurchaseOrderUnitPrice(item.unitPrice, true),
        subtotalLabel: formatPrintMoneyLabel(amounts.subtotal),
      };
    }),
    summaryRows: getPurchaseOrderFiscalSummaryRows(
      summary,
      params.currency ?? "HNL"
    ).map(row => ({
      label: row.label,
      value: formatPrintMoneyLabel(row.value),
      emphasized: row.emphasized,
    })),
    digitalSeal: params.digitalSeal
      ? {
          verificationUrl: params.digitalSeal.verificationUrl,
          verificationCode: params.digitalSeal.verificationCode,
          signerName: params.digitalSeal.signerName,
          signerRole: getBuildReqRoleLabel(params.digitalSeal.signerRole),
          signedDateLabel: `Firmado: ${formatPrintDateTimeLabel(params.digitalSeal.signedAt)}`,
          sealTypeLabel:
            params.digitalSeal.sealType === "approval"
              ? "APROBACIÓN REGISTRADA"
              : "APROBACIÓN NO REQUERIDA",
          payloadHash: params.digitalSeal.payloadHash,
        }
      : null,
  });
}

type OfficialPurchaseOrderSigner = {
  approvalHistoryId: number | null;
  sealType: PurchaseOrderSealType;
  userId: number;
  name: string;
  role: string;
  signedAt: Date;
};

async function buildOfficialPurchaseOrderDocument(
  database: any,
  purchaseOrder: typeof purchaseOrders.$inferSelect,
  signer: OfficialPurchaseOrderSigner,
  sealedAt: Date
) {
  const [header] = await database
    .select({
      purchaseRequest: purchaseRequests,
      project: projects,
      supplier: suppliers,
      createdBy: selectPublicUserColumns(users),
    })
    .from(purchaseOrders)
    .leftJoin(
      purchaseRequests,
      eq(purchaseOrders.purchaseRequestId, purchaseRequests.id)
    )
    .leftJoin(projects, eq(purchaseOrders.projectId, projects.id))
    .leftJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
    .leftJoin(users, eq(purchaseOrders.createdById, users.id))
    .where(eq(purchaseOrders.id, purchaseOrder.id))
    .limit(1);
  if (!header) throw new Error("Orden de compra no encontrada");

  const purchaseRequestItemSubprojects = alias(
    projectSubprojects,
    "po_seal_purchase_request_item_subprojects"
  );
  const sourceItemSubprojects = alias(
    projectSubprojects,
    "po_seal_source_item_subprojects"
  );
  const itemRows = await database
    .select({
      item: purchaseOrderItems,
      purchaseRequestItem: purchaseRequestItems,
      sourceItem: requestItems,
      purchaseRequestItemSubproject: purchaseRequestItemSubprojects,
      sourceItemSubproject: sourceItemSubprojects,
    })
    .from(purchaseOrderItems)
    .leftJoin(
      purchaseRequestItems,
      eq(purchaseOrderItems.purchaseRequestItemId, purchaseRequestItems.id)
    )
    .leftJoin(
      requestItems,
      or(
        eq(purchaseOrderItems.materialRequestItemId, requestItems.id),
        eq(purchaseRequestItems.materialRequestItemId, requestItems.id)
      )
    )
    .leftJoin(
      purchaseRequestItemSubprojects,
      eq(purchaseRequestItems.subProjectId, purchaseRequestItemSubprojects.id)
    )
    .leftJoin(
      sourceItemSubprojects,
      eq(requestItems.subProjectId, sourceItemSubprojects.id)
    )
    .where(eq(purchaseOrderItems.purchaseOrderId, purchaseOrder.id))
    .orderBy(asc(purchaseOrderItems.id));

  const catalogCodes: string[] = Array.from(
    new Set<string>(
      itemRows
        .flatMap((row: any) => [
          row.item.currentSapItemCode,
          row.item.originalSapItemCode,
        ])
        .map((value: string | null | undefined) => value?.trim())
        .filter((value: string | undefined): value is string => Boolean(value))
    )
  );
  const catalogRows =
    catalogCodes.length > 0
      ? await database
          .select({
            itemCode: sapCatalog.itemCode,
            brand: sapCatalog.brand,
            partNumber: sapCatalog.partNumber,
          })
          .from(sapCatalog)
          .where(inArray(sapCatalog.itemCode, catalogCodes))
      : [];
  const catalogByCode = new Map<
    string,
    { itemCode: string; brand: string | null; partNumber: string | null }
  >(catalogRows.map((row: any) => [row.itemCode, row] as const));
  const printableItems = itemRows.map((row: any) => {
    const catalog =
      catalogByCode.get(row.item.currentSapItemCode?.trim() ?? "") ??
      catalogByCode.get(row.item.originalSapItemCode?.trim() ?? "") ??
      null;
    const target =
      (row.purchaseRequestItem
        ? mapMaterialRequestTarget(
            row.purchaseRequestItem,
            row.purchaseRequestItemSubproject
          )
        : null) ??
      (row.sourceItem
        ? mapMaterialRequestTarget(row.sourceItem, row.sourceItemSubproject)
        : null);

    return {
      itemName: row.item.itemName,
      currentSapItemCode: row.item.currentSapItemCode,
      originalSapItemCode: row.item.originalSapItemCode,
      brand: catalog?.brand ?? null,
      partNumber: catalog?.partNumber ?? null,
      quantity: row.item.quantity,
      unit: row.item.unit,
      unitPrice: row.item.unitPrice,
      subtotal: row.item.subtotal,
      taxCode: row.item.taxCode,
      additionalTaxCodes: row.item.additionalTaxCodes,
      taxBreakdown: row.item.taxBreakdown,
      target,
    };
  });

  const sourceMaterialRequestIds = Array.from(
    new Set(
      [
        header.purchaseRequest?.materialRequestId,
        ...itemRows.map((row: any) => row.sourceItem?.requestId),
      ].filter(
        (value): value is number =>
          typeof value === "number" && Number.isInteger(value)
      )
    )
  );
  const sourceRequestRows =
    sourceMaterialRequestIds.length > 0
      ? await database
          .select({
            request: materialRequests,
            requester: selectPublicUserColumns(users),
          })
          .from(materialRequests)
          .leftJoin(users, eq(materialRequests.requestedById, users.id))
          .where(inArray(materialRequests.id, sourceMaterialRequestIds))
      : [];
  const [purchaseRequestCreatedBy] =
    sourceRequestRows.length === 0 && header.purchaseRequest?.createdById
      ? await database
          .select(selectPublicUserColumns(users))
          .from(users)
          .where(eq(users.id, header.purchaseRequest.createdById))
          .limit(1)
      : [];
  const originalRequester =
    sourceRequestRows.find(
      (row: any) => row.requester?.name || row.requester?.email
    )?.requester ??
    purchaseRequestCreatedBy ??
    header.createdBy ??
    null;
  const originalRequestNumbers = Array.from(
    new Set(
      sourceRequestRows
        .map((row: any) => row.request.requestNumber)
        .filter((value: string | null): value is string => Boolean(value))
    )
  );
  const [directPurchasePayment] = await database
    .select({ paymentMethod: supplyFlowRecords.paymentMethod })
    .from(supplyFlowRecords)
    .where(
      and(
        eq(supplyFlowRecords.flowType, "compra_directa"),
        eq(supplyFlowRecords.purchaseOrderNumber, purchaseOrder.orderNumber),
        isNotNull(supplyFlowRecords.paymentMethod),
        sql`${supplyFlowRecords.status} <> 'cancelado'`
      )
    )
    .limit(1);
  const projectLabel = header.project
    ? `${header.project.code ?? ""} ${header.project.name ?? ""}`.trim()
    : `Proyecto ${purchaseOrder.projectId}`;
  const salesAdvisor = buildPurchaseOrderSalesAdvisorContact(
    purchaseOrder,
    null
  );
  const verificationToken = randomBytes(32).toString("base64url");
  const verificationTokenHash = sha256Hex(verificationToken);
  const baseDocument = {
    orderNumber: purchaseOrder.orderNumber,
    orderId: purchaseOrder.id,
    classification: purchaseOrder.classification,
    status: "emitida",
    projectLabel,
    supplierLabel: header.supplier?.name ?? "Proveedor pendiente",
    createdAt: purchaseOrder.createdAt,
    neededBy: purchaseOrder.neededBy,
    printedAt: sealedAt,
    requestedByLabel:
      originalRequester?.name ??
      originalRequester?.email ??
      header.createdBy?.name ??
      "-",
    preparedByLabel: header.createdBy?.name ?? header.createdBy?.email ?? "-",
    originalRequestLabel:
      originalRequestNumbers.length > 0
        ? originalRequestNumbers.join(", ")
        : "-",
    salesAdvisorLabel: formatSupplierContactReference(salesAdvisor),
    paymentMethodLabel: formatPurchaseOrderPaymentMethodPrintLabel(
      purchaseOrder.paymentMethod ?? directPurchasePayment?.paymentMethod
    ),
    currency: purchaseOrder.currency,
    pricesIncludeTax: purchaseOrder.pricesIncludeTax,
    observations: purchaseOrder.notes,
    quoteLabel: header.purchaseRequest?.quoteAttachmentId
      ? String(header.purchaseRequest.quoteAttachmentId)
      : "-",
    items: printableItems,
  };
  const payloadHash = sha256Hex(
    JSON.stringify({
      schemaVersion: 1,
      document: baseDocument,
      signer: {
        userId: signer.userId,
        name: signer.name,
        role: signer.role,
        signedAt: signer.signedAt,
        sealType: signer.sealType,
      },
      sealedAt,
    })
  );
  const verificationCode = `OC-${payloadHash.slice(0, 16).toUpperCase()}`;
  const verificationUrl = `${ENV.siteUrl}/verificar/oc/${verificationToken}`;
  const base64 = buildPurchaseOrderDocument({
    ...baseDocument,
    digitalSeal: {
      verificationUrl,
      verificationCode,
      signerName: signer.name,
      signerRole: signer.role,
      signedAt: signer.signedAt,
      sealType: signer.sealType,
      payloadHash,
    },
  });

  return {
    base64,
    payloadHash,
    officialPdfHash: sha256Hex(Buffer.from(base64, "base64")),
    verificationCode,
    verificationTokenHash,
  };
}

function getPurchaseTypeLabel(purchaseType?: string | null) {
  if (purchaseType === "local") return "Compra Local";
  if (purchaseType === "extranjera") return "Compra Extranjera";
  if (purchaseType === "compra_directa") return "Compra Directa";
  return "—";
}

type PurchaseRequestItemInsertInput = Omit<
  InsertPurchaseRequestItem,
  "purchaseRequestId"
>;

function normalizeOptionalText(value: string | null | undefined) {
  return value?.trim() || null;
}

export type ProcurementApprovalActor = {
  id: number;
  name?: string | null;
  email?: string | null;
  role?: string | null;
  buildreqRole?: string | null;
};

function assertProcurementApprovalWorkflowEnabled(
  documentType: "purchase_request" | "purchase_order"
) {
  const enabled =
    documentType === "purchase_request"
      ? isPurchaseRequestApprovalEnabled()
      : isPurchaseOrderApprovalEnabled();
  if (!enabled) {
    throw new Error(PROCUREMENT_APPROVALS_DISABLED_MESSAGE);
  }
}

function getApprovalActorSnapshot(actor: ProcurementApprovalActor) {
  return {
    actorUserId: actor.id,
    actorName:
      actor.name?.trim() || actor.email?.trim() || `Usuario ${actor.id}`,
    actorRole: actor.buildreqRole?.trim() || actor.role?.trim() || "sin_rol",
  };
}

async function listProcurementApprovalHistoryForDocuments(
  database: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  documentType: "purchase_request" | "purchase_order",
  documentIds: number[]
) {
  if (documentIds.length === 0) return [];

  return database
    .select()
    .from(procurementApprovalHistory)
    .where(
      and(
        eq(procurementApprovalHistory.documentType, documentType),
        inArray(procurementApprovalHistory.documentId, documentIds)
      )
    )
    .orderBy(
      asc(procurementApprovalHistory.createdAt),
      asc(procurementApprovalHistory.id)
    );
}

export async function getProcurementApprovalHistory(
  documentType: "purchase_request" | "purchase_order",
  documentId: number
) {
  const db = await getDb();
  if (!db) return [];
  return listProcurementApprovalHistoryForDocuments(db, documentType, [
    documentId,
  ]);
}

function mapApprovalActorFromHistory(
  history: Awaited<ReturnType<typeof getProcurementApprovalHistory>>
) {
  const approved = [...history]
    .reverse()
    .find(entry => entry.action === "approved");
  if (!approved) return null;

  return {
    id: approved.actorUserId,
    name: approved.actorName,
    email: null,
    buildreqRole: approved.actorRole,
  };
}

function summarizePersistedPurchaseOrder(
  purchaseOrder: Pick<
    typeof purchaseOrders.$inferSelect,
    "pricesIncludeTax" | "currency"
  >,
  items: Array<
    Pick<
      typeof purchaseOrderItems.$inferSelect,
      | "quantity"
      | "unitPrice"
      | "subtotal"
      | "taxCode"
      | "additionalTaxCodes"
      | "taxBreakdown"
    >
  >,
  approvalSettings = getRuntimeProcurementApprovalSettings()
) {
  const summary = summarizePurchaseOrderLines(
    items.map(item => ({
      ...item,
      pricesIncludeTax: purchaseOrder.pricesIncludeTax,
    }))
  );
  const amount = formatApprovalSnapshotAmount(summary.total);
  return {
    summary,
    amount,
    currency: purchaseOrder.currency,
    requiresApproval: purchaseOrderRequiresApproval(
      purchaseOrder.currency,
      amount,
      approvalSettings
    ),
  };
}

async function lockPurchaseOrderForUpdate(database: any, id: number) {
  const [purchaseOrder] = await database
    .select()
    .from(purchaseOrders)
    .where(eq(purchaseOrders.id, id))
    .for("update");
  if (!purchaseOrder) throw new Error("Orden de compra no encontrada");

  if (
    !isPurchaseOrderApprovalEnabled() &&
    isPurchaseOrderDraftLike(
      purchaseOrder.status,
      purchaseOrder.approvalStatus
    ) &&
    (purchaseOrder.status !== "borrador" ||
      purchaseOrder.approvalStatus !== null)
  ) {
    const approvalCondition =
      purchaseOrder.approvalStatus === null
        ? isNull(purchaseOrders.approvalStatus)
        : eq(purchaseOrders.approvalStatus, purchaseOrder.approvalStatus);
    const [normalized] = await database
      .update(purchaseOrders)
      .set({
        status: "borrador",
        approvalStatus: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(purchaseOrders.id, id),
          eq(purchaseOrders.status, purchaseOrder.status),
          approvalCondition
        )
      )
      .returning();
    if (!normalized) {
      throw new Error("La orden cambió mientras se intentaba reabrir");
    }
    return normalized as typeof purchaseOrders.$inferSelect;
  }

  return purchaseOrder as typeof purchaseOrders.$inferSelect;
}

async function normalizePurchaseRequestDraftForDisabledApprovals(
  database: any,
  id: number
) {
  if (isPurchaseRequestApprovalEnabled()) return;

  const [purchaseRequest] = await database
    .select()
    .from(purchaseRequests)
    .where(eq(purchaseRequests.id, id))
    .for("update");
  if (!purchaseRequest) throw new Error("Solicitud de compra no encontrada");
  if (
    purchaseRequest.status === "pendiente" &&
    purchaseRequest.approvalStatus === null
  ) {
    return;
  }
  if (
    !isPurchaseRequestDraftLike(
      purchaseRequest.status,
      purchaseRequest.approvalStatus
    )
  ) {
    return;
  }

  const approvalCondition =
    purchaseRequest.approvalStatus === null
      ? isNull(purchaseRequests.approvalStatus)
      : eq(purchaseRequests.approvalStatus, purchaseRequest.approvalStatus);
  const [normalized] = await database
    .update(purchaseRequests)
    .set({
      status: "pendiente",
      approvalStatus: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(purchaseRequests.id, id),
        eq(purchaseRequests.status, purchaseRequest.status),
        approvalCondition
      )
    )
    .returning({ id: purchaseRequests.id });
  if (!normalized) {
    throw new Error("La solicitud cambió mientras se intentaba reabrir");
  }
}

function assertDraftPurchaseOrderState(
  purchaseOrder: Pick<
    typeof purchaseOrders.$inferSelect,
    "status" | "approvalStatus"
  >
) {
  if (
    purchaseOrder.status !== "borrador" ||
    purchaseOrder.approvalStatus !== null
  ) {
    throw new Error(
      "La orden debe estar en borrador y sin aprobación para modificarse"
    );
  }
}

async function assertPersistedPurchaseOrderApprovalReadiness(
  database: any,
  purchaseOrder: typeof purchaseOrders.$inferSelect,
  items: Array<typeof purchaseOrderItems.$inferSelect>
) {
  const [directPurchasePayment] = await database
    .select({ paymentMethod: supplyFlowRecords.paymentMethod })
    .from(supplyFlowRecords)
    .where(
      and(
        eq(supplyFlowRecords.flowType, "compra_directa"),
        eq(supplyFlowRecords.purchaseOrderNumber, purchaseOrder.orderNumber),
        isNotNull(supplyFlowRecords.paymentMethod),
        sql`${supplyFlowRecords.status} <> 'cancelado'`
      )
    )
    .limit(1);

  const error = getPurchaseOrderApprovalReadinessError({
    ...purchaseOrder,
    directPurchasePaymentMethod: directPurchasePayment?.paymentMethod ?? null,
    items,
  });
  if (error) throw new Error(error);
}

function getPurchaseRequestItemCatalogCodes(
  item: PurchaseRequestItemInsertInput
) {
  return [item.currentSapItemCode, item.originalSapItemCode]
    .map(normalizeOptionalText)
    .filter((value): value is string => Boolean(value));
}

async function resolvePurchaseRequestItemBrands(
  database: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  items: PurchaseRequestItemInsertInput[]
) {
  if (items.length === 0) return items;

  const catalogCodes = Array.from(
    new Set(
      items
        .filter(item => !normalizeOptionalText(item.brand))
        .flatMap(getPurchaseRequestItemCatalogCodes)
    )
  );
  if (catalogCodes.length === 0) {
    return items.map(item => ({
      ...item,
      brand: normalizeOptionalText(item.brand),
    }));
  }

  const catalogRows = await database
    .select({
      itemCode: sapCatalog.itemCode,
      brand: sapCatalog.brand,
    })
    .from(sapCatalog)
    .where(inArray(sapCatalog.itemCode, catalogCodes));
  const brandByItemCode = new Map(
    catalogRows
      .map(row => [row.itemCode, normalizeOptionalText(row.brand)] as const)
      .filter((entry): entry is readonly [string, string] => Boolean(entry[1]))
  );

  return items.map(item => {
    const existingBrand = normalizeOptionalText(item.brand);
    if (existingBrand) return { ...item, brand: existingBrand };

    const resolvedBrand =
      getPurchaseRequestItemCatalogCodes(item)
        .map(code => brandByItemCode.get(code))
        .find((value): value is string => Boolean(value)) ?? null;

    return resolvedBrand ? { ...item, brand: resolvedBrand } : item;
  });
}

export async function createPurchaseRequest(
  data: Omit<InsertPurchaseRequest, "requestNumber">,
  items: PurchaseRequestItemInsertInput[]
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const resolvedItems = await resolvePurchaseRequestItemBrands(db, items);
  const requestNumber = await generatePurchaseRequestNumber(data.projectId);
  const project = await getProjectById(data.projectId);
  const printedDocumentContent = buildPurchaseRequestDocument({
    requestNumber,
    projectLabel: project
      ? `${project.code} - ${project.name}`
      : `Proyecto ${data.projectId}`,
    purchaseType: getPurchaseTypeLabel(data.purchaseType),
    neededBy: data.neededBy,
    printedAt: new Date(),
    items: resolvedItems.map(item => ({
      itemName: item.itemName,
      quantity: item.quantity,
      unit: item.unit,
      unitPrice: item.unitPrice,
    })),
  });

  const [created] = await db
    .insert(purchaseRequests)
    .values({
      ...data,
      requestNumber,
      printedDocumentName: `${requestNumber}.pdf`,
      printedDocumentMimeType: "application/pdf",
      printedDocumentContent,
      printedAt: new Date(),
    })
    .returning({ id: purchaseRequests.id });

  if (resolvedItems.length > 0) {
    await db.insert(purchaseRequestItems).values(
      resolvedItems.map(item => ({
        ...item,
        purchaseRequestId: created.id,
      }))
    );
  }

  return { id: created.id, requestNumber };
}

export async function listPurchaseRequests(filters?: {
  ids?: number[];
  projectId?: number;
  projectIds?: number[];
  status?: string;
  includePrintedDocumentContent?: boolean;
  includeExportItems?: boolean;
}) {
  const db = await getDb();
  if (!db) return [];
  const purchaseRequestCreatedByUsers = alias(
    users,
    "purchase_request_created_by_users"
  );
  const materialRequestRequestedByUsers = alias(
    users,
    "purchase_request_material_request_requested_by_users"
  );
  const conditions = [];
  if (filters?.ids)
    conditions.push(
      filters.ids.length > 0
        ? inArray(purchaseRequests.id, filters.ids)
        : sql`false`
    );
  if (filters?.projectId)
    conditions.push(eq(purchaseRequests.projectId, filters.projectId));
  if (filters?.projectIds) {
    applyProjectScope(
      conditions,
      purchaseRequests.projectId,
      filters.projectIds
    );
  }
  if (filters?.status)
    conditions.push(eq(purchaseRequests.status, filters.status as any));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select({
      purchaseRequest: selectPurchaseRequestColumns(
        filters?.includePrintedDocumentContent !== false
      ),
      project: projects,
      materialRequest: materialRequests,
      requestedBy: selectPublicUserColumns(materialRequestRequestedByUsers),
      createdBy: selectPublicUserColumns(purchaseRequestCreatedByUsers),
    })
    .from(purchaseRequests)
    .leftJoin(projects, eq(purchaseRequests.projectId, projects.id))
    .leftJoin(
      materialRequests,
      eq(purchaseRequests.materialRequestId, materialRequests.id)
    )
    .leftJoin(
      materialRequestRequestedByUsers,
      eq(materialRequests.requestedById, materialRequestRequestedByUsers.id)
    )
    .leftJoin(
      purchaseRequestCreatedByUsers,
      eq(purchaseRequests.createdById, purchaseRequestCreatedByUsers.id)
    )
    .where(where)
    .orderBy(desc(purchaseRequests.createdAt), desc(purchaseRequests.id));

  const purchaseRequestIds = rows
    .map(row => row.purchaseRequest.id)
    .filter((value): value is number => typeof value === "number");

  if (purchaseRequestIds.length === 0) {
    return [];
  }

  const approvalHistoryRows = await listProcurementApprovalHistoryForDocuments(
    db,
    "purchase_request",
    purchaseRequestIds
  );
  const approvalHistoryByPurchaseRequestId = new Map<
    number,
    typeof approvalHistoryRows
  >();
  for (const historyEntry of approvalHistoryRows) {
    const history =
      approvalHistoryByPurchaseRequestId.get(historyEntry.documentId) ?? [];
    history.push(historyEntry);
    approvalHistoryByPurchaseRequestId.set(historyEntry.documentId, history);
  }

  const sourceRows = await db
    .select({
      purchaseRequestItemId: purchaseRequestItems.id,
      purchaseRequestId: purchaseRequestItems.purchaseRequestId,
      requestedQuantity: purchaseRequestItems.quantity,
      convertedQuantity: purchaseRequestItems.convertedQuantity,
      approvalStatus: purchaseRequestItems.approvalStatus,
      requestId: materialRequests.id,
      requestNumber: materialRequests.requestNumber,
      requestedById: materialRequests.requestedById,
      requestApprovedById: materialRequests.approvedById,
      itemApprovedById: requestItems.approvedById,
      projectId: materialRequests.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      ...(filters?.includeExportItems
        ? {
            currentSapItemCode: purchaseRequestItems.currentSapItemCode,
            originalSapItemCode: purchaseRequestItems.originalSapItemCode,
            fixedAssetSapItemCode: purchaseRequestItems.fixedAssetSapItemCode,
            sourceSapItemCode: requestItems.sapItemCode,
            itemName: purchaseRequestItems.itemName,
            sourceDescription: requestItems.sapItemDescription,
            unit: purchaseRequestItems.unit,
          }
        : {}),
    })
    .from(purchaseRequestItems)
    .leftJoin(
      requestItems,
      eq(purchaseRequestItems.materialRequestItemId, requestItems.id)
    )
    .leftJoin(materialRequests, eq(requestItems.requestId, materialRequests.id))
    .leftJoin(projects, eq(materialRequests.projectId, projects.id))
    .where(inArray(purchaseRequestItems.purchaseRequestId, purchaseRequestIds));

  const exportItemsByPurchaseRequestId = new Map<
    number,
    Array<{
      id: number;
      requestNumber: string | null;
      projectCode: string | null;
      projectName: string | null;
      itemCode: string | null;
      description: string | null;
      quantity: string;
      unit: string | null;
    }>
  >();
  const sourceProjectsByPurchaseRequestId = new Map<
    number,
    Array<{ id: number; code: string | null; name: string | null }>
  >();
  const requestNumbersByPurchaseRequestId = new Map<number, string[]>();
  const requestedByIdsByPurchaseRequestId = new Map<number, number[]>();
  const approvedByIdsByPurchaseRequestId = new Map<number, number[]>();
  const pendingConversionByPurchaseRequestId = new Map<
    number,
    { itemCount: number; quantity: number }
  >();
  const approvalItemsByPurchaseRequestId = new Map<
    number,
    Array<{ approvalStatus: string | null }>
  >();
  const itemCountByPurchaseRequestId = new Map<number, number>();
  const addUserId = (
    map: Map<number, number[]>,
    purchaseRequestId: number,
    userId: number | null | undefined,
    prepend = false
  ) => {
    if (typeof userId !== "number") return;
    const current = map.get(purchaseRequestId) ?? [];
    if (!current.includes(userId)) {
      if (prepend) current.unshift(userId);
      else current.push(userId);
    }
    map.set(purchaseRequestId, current);
  };

  for (const row of sourceRows) {
    if (!row.purchaseRequestId) continue;

    if (filters?.includeExportItems) {
      const items =
        exportItemsByPurchaseRequestId.get(row.purchaseRequestId) ?? [];
      items.push({
        id: row.purchaseRequestItemId,
        requestNumber: row.requestNumber,
        projectCode: row.projectCode,
        projectName: row.projectName,
        itemCode:
          row.currentSapItemCode?.trim() ||
          row.originalSapItemCode?.trim() ||
          row.sourceSapItemCode?.trim() ||
          row.fixedAssetSapItemCode?.trim() ||
          null,
        description:
          row.itemName?.trim() || row.sourceDescription?.trim() || null,
        quantity: row.requestedQuantity,
        unit: row.unit?.trim() || null,
      });
      exportItemsByPurchaseRequestId.set(row.purchaseRequestId, items);
    }

    itemCountByPurchaseRequestId.set(
      row.purchaseRequestId,
      (itemCountByPurchaseRequestId.get(row.purchaseRequestId) ?? 0) + 1
    );

    const approvalItems =
      approvalItemsByPurchaseRequestId.get(row.purchaseRequestId) ?? [];
    approvalItems.push({ approvalStatus: row.approvalStatus });
    approvalItemsByPurchaseRequestId.set(row.purchaseRequestId, approvalItems);

    if (row.requestNumber) {
      const current =
        requestNumbersByPurchaseRequestId.get(row.purchaseRequestId) ?? [];
      if (!current.includes(row.requestNumber)) {
        current.push(row.requestNumber);
      }
      requestNumbersByPurchaseRequestId.set(row.purchaseRequestId, current);
    }

    if (row.requestedById) {
      const current =
        requestedByIdsByPurchaseRequestId.get(row.purchaseRequestId) ?? [];
      if (!current.includes(row.requestedById)) {
        current.push(row.requestedById);
      }
      requestedByIdsByPurchaseRequestId.set(row.purchaseRequestId, current);
    }
    addUserId(
      approvedByIdsByPurchaseRequestId,
      row.purchaseRequestId,
      row.itemApprovedById
    );
    addUserId(
      approvedByIdsByPurchaseRequestId,
      row.purchaseRequestId,
      row.requestApprovedById
    );

    const pendingConversionQuantity = getPendingConversionQuantity({
      quantity: row.requestedQuantity,
      convertedQuantity: row.convertedQuantity,
    });
    const pendingSummary = pendingConversionByPurchaseRequestId.get(
      row.purchaseRequestId
    ) ?? {
      itemCount: 0,
      quantity: 0,
    };
    if (pendingConversionQuantity > 0) {
      pendingSummary.itemCount += 1;
      pendingSummary.quantity += pendingConversionQuantity;
    }
    pendingConversionByPurchaseRequestId.set(
      row.purchaseRequestId,
      pendingSummary
    );

    if (row.projectId) {
      const current =
        sourceProjectsByPurchaseRequestId.get(row.purchaseRequestId) ?? [];
      if (!current.some(entry => entry.id === row.projectId)) {
        current.push({
          id: row.projectId,
          code: row.projectCode ?? null,
          name: row.projectName ?? null,
        });
      }
      sourceProjectsByPurchaseRequestId.set(row.purchaseRequestId, current);
    }
  }

  for (const row of rows) {
    if (row.materialRequest?.requestNumber) {
      const current =
        requestNumbersByPurchaseRequestId.get(row.purchaseRequest.id) ?? [];
      if (!current.includes(row.materialRequest.requestNumber)) {
        current.unshift(row.materialRequest.requestNumber);
      }
      requestNumbersByPurchaseRequestId.set(row.purchaseRequest.id, current);
    }
    if (row.materialRequest?.requestedById) {
      const current =
        requestedByIdsByPurchaseRequestId.get(row.purchaseRequest.id) ?? [];
      if (!current.includes(row.materialRequest.requestedById)) {
        current.unshift(row.materialRequest.requestedById);
      }
      requestedByIdsByPurchaseRequestId.set(row.purchaseRequest.id, current);
    }
    addUserId(
      approvedByIdsByPurchaseRequestId,
      row.purchaseRequest.id,
      row.materialRequest?.approvedById,
      true
    );
  }

  const requestedByUserIds = Array.from(
    new Set(
      Array.from(requestedByIdsByPurchaseRequestId.values())
        .flat()
        .filter((value): value is number => typeof value === "number")
    )
  );
  const requestedByUsers =
    requestedByUserIds.length > 0
      ? await db
          .select(selectPublicUserColumns(users))
          .from(users)
          .where(inArray(users.id, requestedByUserIds))
      : [];
  const requestedByUsersById = new Map(
    requestedByUsers.map(user => [user.id, user])
  );
  const approvedByUserIds = Array.from(
    new Set(
      Array.from(approvedByIdsByPurchaseRequestId.values())
        .flat()
        .filter((value): value is number => typeof value === "number")
    )
  );
  const approverUsers =
    approvedByUserIds.length > 0
      ? await db
          .select(selectPublicUserColumns(users))
          .from(users)
          .where(inArray(users.id, approvedByUserIds))
      : [];
  const approvedByUsersById = new Map(
    approverUsers.map(user => [user.id, user])
  );

  return rows.map(row => {
    const sourceProjects =
      sourceProjectsByPurchaseRequestId.get(row.purchaseRequest.id) ?? [];
    const projectSummary =
      sourceProjects.length > 1
        ? {
            isMixed: true,
            label: "Varios proyectos",
          }
        : sourceProjects.length === 1
          ? {
              isMixed: false,
              label:
                `${sourceProjects[0].code ?? ""} — ${sourceProjects[0].name ?? ""}`
                  .replace(/^ — /, "")
                  .trim(),
            }
          : null;
    const requestedByIds =
      requestedByIdsByPurchaseRequestId.get(row.purchaseRequest.id) ?? [];
    const requestedByUsers = requestedByIds
      .map(id => requestedByUsersById.get(id))
      .filter((user): user is PublicUser => Boolean(user));
    const approvedByIds =
      approvedByIdsByPurchaseRequestId.get(row.purchaseRequest.id) ?? [];
    const approvedByUsers = approvedByIds
      .map(id => approvedByUsersById.get(id))
      .filter((user): user is PublicUser => Boolean(user));
    const approvalHistory =
      approvalHistoryByPurchaseRequestId.get(row.purchaseRequest.id) ?? [];
    const approvalActor = mapApprovalActorFromHistory(approvalHistory);

    return {
      ...row,
      requestNumbers:
        requestNumbersByPurchaseRequestId.get(row.purchaseRequest.id) ?? [],
      requestedBy: row.requestedBy ?? requestedByUsers[0] ?? null,
      requestedByUsers,
      approvedBy: approvalActor,
      approvedByUsers: approvalActor ? [approvalActor] : [],
      approvalHistory,
      approvalSummary: summarizePurchaseRequestApprovalItems(
        approvalItemsByPurchaseRequestId.get(row.purchaseRequest.id) ?? []
      ),
      createdBy: row.createdBy,
      projectSummary,
      sourceProjects,
      itemCount: itemCountByPurchaseRequestId.get(row.purchaseRequest.id) ?? 0,
      ...(filters?.includeExportItems
        ? {
            exportItems: (
              exportItemsByPurchaseRequestId.get(row.purchaseRequest.id) ?? []
            ).sort((left, right) => left.id - right.id),
          }
        : {}),
      pendingConversionItemCount:
        pendingConversionByPurchaseRequestId.get(row.purchaseRequest.id)
          ?.itemCount ?? 0,
      pendingConversionQuantity: toDecimalString(
        pendingConversionByPurchaseRequestId.get(row.purchaseRequest.id)
          ?.quantity ?? 0
      ),
    };
  });
}

export async function getPurchaseRequestById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const rows = await db
    .select({
      purchaseRequest: purchaseRequests,
      project: projects,
      materialRequest: materialRequests,
      warehouse: warehouses,
    })
    .from(purchaseRequests)
    .leftJoin(projects, eq(purchaseRequests.projectId, projects.id))
    .leftJoin(
      materialRequests,
      eq(purchaseRequests.materialRequestId, materialRequests.id)
    )
    .leftJoin(warehouses, eq(projects.warehouseId, warehouses.id))
    .where(eq(purchaseRequests.id, id))
    .limit(1);

  if (!rows[0]) return undefined;
  const purchaseRequestItemSubprojects = alias(
    projectSubprojects,
    "purchase_request_item_subprojects"
  );
  const sourceItemSubprojects = alias(
    projectSubprojects,
    "source_item_subprojects"
  );
  const itemRows = await db
    .select({
      item: purchaseRequestItems,
      sourceItem: requestItems,
      sourceRequest: materialRequests,
      sourceProject: projects,
      itemSubproject: purchaseRequestItemSubprojects,
      sourceSubproject: sourceItemSubprojects,
    })
    .from(purchaseRequestItems)
    .leftJoin(
      requestItems,
      eq(purchaseRequestItems.materialRequestItemId, requestItems.id)
    )
    .leftJoin(materialRequests, eq(requestItems.requestId, materialRequests.id))
    .leftJoin(projects, eq(materialRequests.projectId, projects.id))
    .leftJoin(
      purchaseRequestItemSubprojects,
      eq(purchaseRequestItems.subProjectId, purchaseRequestItemSubprojects.id)
    )
    .leftJoin(
      sourceItemSubprojects,
      eq(requestItems.subProjectId, sourceItemSubprojects.id)
    )
    .where(eq(purchaseRequestItems.purchaseRequestId, id));

  const itemCatalogCodes = Array.from(
    new Set(
      itemRows.flatMap(row =>
        [
          row.item.currentSapItemCode,
          row.item.originalSapItemCode,
          row.sourceItem?.sapItemCode,
        ]
          .map(normalizeOptionalText)
          .filter((value): value is string => Boolean(value))
      )
    )
  );
  const itemCatalogRows =
    itemCatalogCodes.length > 0
      ? await db
          .select({
            id: sapCatalog.id,
            itemCode: sapCatalog.itemCode,
            description: sapCatalog.description,
            itemGroup: sapCatalog.itemGroup,
            brand: sapCatalog.brand,
            partNumber: sapCatalog.partNumber,
            tipoArticulo: sapCatalog.tipoArticulo,
          })
          .from(sapCatalog)
          .where(inArray(sapCatalog.itemCode, itemCatalogCodes))
      : [];
  const catalogByItemCode = new Map(
    itemCatalogRows.map(catalog => [catalog.itemCode, catalog] as const)
  );

  const userIds = Array.from(
    new Set(
      [
        rows[0].materialRequest?.requestedById,
        rows[0].purchaseRequest.createdById,
        ...itemRows.map(row => row.sourceRequest?.requestedById),
      ].filter((value): value is number => typeof value === "number")
    )
  );
  const userRows =
    userIds.length > 0
      ? await db
          .select(selectPublicUserColumns(users))
          .from(users)
          .where(inArray(users.id, userIds))
      : [];
  const usersById = new Map(userRows.map(user => [user.id, user]));

  const items = itemRows.map(row => {
    const catalog =
      catalogByItemCode.get(row.item.currentSapItemCode?.trim() ?? "") ??
      catalogByItemCode.get(row.item.originalSapItemCode?.trim() ?? "") ??
      catalogByItemCode.get(row.sourceItem?.sapItemCode?.trim() ?? "") ??
      null;
    const savedBrand = normalizeOptionalText(row.item.brand);

    return {
      ...row.item,
      brand: savedBrand ?? normalizeOptionalText(catalog?.brand),
      partNumber: normalizeOptionalText(catalog?.partNumber),
      catalogItem: catalog,
      requestedItemName: normalizeOptionalText(row.sourceItem?.itemName),
      pendingConversionQuantity: toDecimalString(
        getPendingConversionQuantity(row.item)
      ),
      sourceRequest: row.sourceRequest,
      sourceProject: row.sourceProject,
      target:
        mapMaterialRequestTarget(row.item, row.itemSubproject) ??
        (row.sourceItem
          ? mapMaterialRequestTarget(row.sourceItem, row.sourceSubproject)
          : null),
      sourceTarget: row.sourceItem
        ? mapMaterialRequestTarget(row.sourceItem, row.sourceSubproject)
        : null,
    };
  });

  const sourceProjects = itemRows.reduce<
    Array<{ id: number; code: string | null; name: string | null }>
  >((acc, row) => {
    if (!row.sourceProject?.id) return acc;
    if (acc.some(entry => entry.id === row.sourceProject?.id)) return acc;
    acc.push({
      id: row.sourceProject.id,
      code: row.sourceProject.code ?? null,
      name: row.sourceProject.name ?? null,
    });
    return acc;
  }, []);

  const projectSummary =
    sourceProjects.length > 1
      ? {
          isMixed: true,
          label: "Varios proyectos",
        }
      : sourceProjects.length === 1
        ? {
            isMixed: false,
            label:
              `${sourceProjects[0].code ?? ""} — ${sourceProjects[0].name ?? ""}`
                .replace(/^ — /, "")
                .trim(),
          }
        : null;
  const sourceRequestedById = itemRows.find(
    row => row.sourceRequest?.requestedById
  )?.sourceRequest?.requestedById;

  const printedDocumentContent = buildPurchaseRequestDocument({
    requestNumber: rows[0].purchaseRequest.requestNumber,
    projectLabel: rows[0].project
      ? `${rows[0].project.code} - ${rows[0].project.name}`
      : `Proyecto ${rows[0].purchaseRequest.projectId}`,
    purchaseType: getPurchaseTypeLabel(rows[0].purchaseRequest.purchaseType),
    neededBy: rows[0].purchaseRequest.neededBy,
    printedAt: rows[0].purchaseRequest.printedAt,
    items: items.map(item => ({
      itemName: item.itemName,
      partNumber: item.partNumber ?? item.catalogItem?.partNumber ?? null,
      quantity: item.quantity,
      unit: item.unit,
      unitPrice: item.unitPrice,
    })),
  });
  const approvalHistory = await getProcurementApprovalHistory(
    "purchase_request",
    id
  );

  return {
    ...rows[0],
    purchaseRequest: {
      ...rows[0].purchaseRequest,
      printedDocumentContent,
      printedDocumentMimeType:
        rows[0].purchaseRequest.printedDocumentMimeType ?? "application/pdf",
      printedDocumentName:
        rows[0].purchaseRequest.printedDocumentName ??
        `${rows[0].purchaseRequest.requestNumber}.pdf`,
    },
    projectSummary,
    sourceProjects,
    requestedBy: rows[0].materialRequest?.requestedById
      ? (usersById.get(rows[0].materialRequest.requestedById) ?? null)
      : sourceRequestedById
        ? (usersById.get(sourceRequestedById) ?? null)
        : null,
    createdBy: usersById.get(rows[0].purchaseRequest.createdById) ?? null,
    approvedBy: mapApprovalActorFromHistory(approvalHistory),
    approvalHistory,
    approvalSummary: summarizePurchaseRequestApprovalItems(items),
    items,
  };
}

export async function submitPurchaseRequestForApproval(params: {
  id: number;
  actor: ProcurementApprovalActor;
}) {
  assertProcurementApprovalWorkflowEnabled("purchase_request");
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const [updated] = await tx
      .update(purchaseRequests)
      .set({
        status: "en_revision",
        approvalStatus: "pendiente",
        rejectionReason: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(purchaseRequests.id, params.id),
          eq(purchaseRequests.status, "pendiente"),
          isNull(purchaseRequests.approvalStatus)
        )
      )
      .returning();

    if (!updated) {
      throw new Error(
        "La solicitud debe estar en borrador y no enviada para solicitar aprobación"
      );
    }

    await tx
      .update(purchaseRequestItems)
      .set({
        approvalStatus: "pendiente",
        approvedById: null,
        approvedAt: null,
        rejectionReason: null,
        updatedAt: new Date(),
      })
      .where(eq(purchaseRequestItems.purchaseRequestId, params.id));

    await tx.insert(procurementApprovalHistory).values({
      documentType: "purchase_request",
      documentId: params.id,
      action: "submitted",
      previousStatus: null,
      newStatus: "pendiente",
      ...getApprovalActorSnapshot(params.actor),
      comment: null,
      amount: null,
      currency: null,
    });

    return {
      success: true,
      status: updated.status,
      approvalStatus: updated.approvalStatus,
    };
  });
}

export async function updatePendingPurchaseRequestQuantities(params: {
  id: number;
  items: Array<{ id: number; quantity: string | number }>;
  actor: ProcurementApprovalActor;
}) {
  assertProcurementApprovalWorkflowEnabled("purchase_request");
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const itemIds = params.items.map(item => item.id);
  if (new Set(itemIds).size !== itemIds.length) {
    throw new Error("No se puede enviar el mismo ítem más de una vez");
  }

  return db.transaction(async tx => {
    const [pendingRequest] = await tx
      .update(purchaseRequests)
      .set({ updatedAt: new Date() })
      .where(
        and(
          eq(purchaseRequests.id, params.id),
          eq(purchaseRequests.status, "en_revision"),
          eq(purchaseRequests.approvalStatus, "pendiente")
        )
      )
      .returning({ id: purchaseRequests.id });

    if (!pendingRequest) {
      throw new Error(
        "Solo se pueden corregir cantidades mientras la solicitud está pendiente de aprobación"
      );
    }

    const existingItems = await tx
      .select({
        id: purchaseRequestItems.id,
        itemName: purchaseRequestItems.itemName,
        quantity: purchaseRequestItems.quantity,
        convertedQuantity: purchaseRequestItems.convertedQuantity,
        approvalStatus: purchaseRequestItems.approvalStatus,
      })
      .from(purchaseRequestItems)
      .where(
        and(
          eq(purchaseRequestItems.purchaseRequestId, params.id),
          inArray(purchaseRequestItems.id, itemIds)
        )
      );

    if (existingItems.length !== itemIds.length) {
      throw new Error("Uno de los ítems no pertenece a la solicitud de compra");
    }

    const existingById = new Map(existingItems.map(item => [item.id, item]));
    const changes = params.items.flatMap(item => {
      const existing = existingById.get(item.id)!;
      if (existing.approvalStatus !== "pendiente") {
        throw new Error(
          `El ítem ${existing.itemName} ya no está pendiente de aprobación`
        );
      }
      const quantity = parseDecimal(item.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        throw new Error("La cantidad debe ser un número mayor que cero");
      }
      if (quantity < parseDecimal(existing.convertedQuantity)) {
        throw new Error(
          `La cantidad de ${existing.itemName} no puede ser menor que la cantidad ya convertida`
        );
      }
      const normalizedQuantity = toDecimalString(quantity);
      return normalizedQuantity === toDecimalString(existing.quantity)
        ? []
        : [{ existing, quantity: normalizedQuantity }];
    });

    for (const change of changes) {
      await tx
        .update(purchaseRequestItems)
        .set({ quantity: change.quantity, updatedAt: new Date() })
        .where(
          and(
            eq(purchaseRequestItems.id, change.existing.id),
            eq(purchaseRequestItems.purchaseRequestId, params.id)
          )
        );
    }

    if (changes.length > 0) {
      await tx.insert(procurementApprovalHistory).values({
        documentType: "purchase_request",
        documentId: params.id,
        action: "quantities_updated",
        previousStatus: "pendiente",
        newStatus: "pendiente",
        ...getApprovalActorSnapshot(params.actor),
        comment: changes
          .map(
            change =>
              `${change.existing.itemName}: ${toDecimalString(change.existing.quantity)} → ${change.quantity}`
          )
          .join("; "),
        amount: null,
        currency: null,
      });
    }

    return { success: true, updatedItemCount: changes.length };
  });
}

function getPurchaseRequestStatusFromApprovedItems(
  items: Array<{
    quantity: string | number | null;
    convertedQuantity: string | number | null;
  }>
) {
  if (items.length === 0) return "rechazada" as const;
  const allConverted = items.every(
    item => getPendingConversionQuantity(item) <= 0
  );
  if (allConverted) return "convertida" as const;
  const hasConverted = items.some(
    item => parseDecimal(item.convertedQuantity) > 0
  );
  return hasConverted
    ? ("parcialmente_convertida" as const)
    : ("aprobada" as const);
}

export async function reviewPurchaseRequestApproval(params: {
  id: number;
  decision: "approve" | "reject";
  comment?: string | null;
  approvedItemIds?: number[];
  actor: ProcurementApprovalActor;
}) {
  assertProcurementApprovalWorkflowEnabled("purchase_request");
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const comment = params.comment?.trim() || null;
  if (params.decision === "reject" && (!comment || comment.length < 5)) {
    throw new Error("El motivo de rechazo debe tener al menos 5 caracteres");
  }
  if (
    params.approvedItemIds &&
    new Set(params.approvedItemIds).size !== params.approvedItemIds.length
  ) {
    throw new Error("No se puede seleccionar el mismo ítem más de una vez");
  }

  return db.transaction(async tx => {
    const [pendingRequest] = await tx
      .select({ id: purchaseRequests.id })
      .from(purchaseRequests)
      .where(
        and(
          eq(purchaseRequests.id, params.id),
          eq(purchaseRequests.status, "en_revision"),
          eq(purchaseRequests.approvalStatus, "pendiente")
        )
      )
      .for("update");
    if (!pendingRequest) {
      throw new Error(
        "La solicitud ya no está pendiente o fue decidida por otro aprobador"
      );
    }

    const items = await tx
      .select({
        id: purchaseRequestItems.id,
        itemName: purchaseRequestItems.itemName,
        quantity: purchaseRequestItems.quantity,
        convertedQuantity: purchaseRequestItems.convertedQuantity,
        approvalStatus: purchaseRequestItems.approvalStatus,
      })
      .from(purchaseRequestItems)
      .where(eq(purchaseRequestItems.purchaseRequestId, params.id))
      .orderBy(asc(purchaseRequestItems.id))
      .for("update");
    if (items.length === 0) {
      throw new Error("La solicitud debe tener al menos un ítem");
    }
    const pendingItems = items.filter(
      item => item.approvalStatus === "pendiente"
    );
    if (pendingItems.length === 0) {
      throw new Error("La solicitud no tiene ítems pendientes de aprobación");
    }

    const requestedApprovedItemIds =
      params.decision === "approve"
        ? (params.approvedItemIds ?? pendingItems.map(item => item.id))
        : [];
    if (
      params.decision === "approve" &&
      requestedApprovedItemIds.length === 0
    ) {
      throw new Error("Seleccione al menos un ítem para aprobar");
    }
    const itemById = new Map(pendingItems.map(item => [item.id, item]));
    const unknownApprovedItemId = requestedApprovedItemIds.find(
      itemId => !itemById.has(itemId)
    );
    if (unknownApprovedItemId !== undefined) {
      throw new Error(
        "Uno de los ítems seleccionados no pertenece a la solicitud"
      );
    }
    const approvedItemIdSet = new Set(requestedApprovedItemIds);
    const approvedItems = pendingItems.filter(item =>
      approvedItemIdSet.has(item.id)
    );
    const rejectedItems = pendingItems.filter(
      item => !approvedItemIdSet.has(item.id)
    );
    if (
      params.decision === "approve" &&
      rejectedItems.length > 0 &&
      (!comment || comment.length < 5)
    ) {
      throw new Error(
        "Indique un motivo de rechazo de al menos 5 caracteres para los ítems no seleccionados"
      );
    }
    const approvedItemsAfterDecision = [
      ...items.filter(item => item.approvalStatus === "aprobada"),
      ...approvedItems,
    ];
    const newlyRejectedItemIds = new Set(rejectedItems.map(item => item.id));
    const rejectedItemCountAfterDecision = items.filter(
      item =>
        item.approvalStatus === "rechazada" || newlyRejectedItemIds.has(item.id)
    ).length;
    const nextDocumentStatus = getPurchaseRequestStatusFromApprovedItems(
      approvedItemsAfterDecision
    );
    const nextApprovalStatus =
      approvedItemsAfterDecision.length > 0 ? "aprobada" : "rechazada";
    const [updated] = await tx
      .update(purchaseRequests)
      .set({
        status: nextDocumentStatus,
        approvalStatus: nextApprovalStatus,
        rejectionReason: nextApprovalStatus === "rechazada" ? comment : null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(purchaseRequests.id, params.id),
          eq(purchaseRequests.status, "en_revision"),
          eq(purchaseRequests.approvalStatus, "pendiente")
        )
      )
      .returning();

    if (!updated) {
      throw new Error(
        "La solicitud ya no está pendiente o fue decidida por otro aprobador"
      );
    }

    const decidedAt = new Date();
    if (approvedItems.length > 0) {
      await tx
        .update(purchaseRequestItems)
        .set({
          approvalStatus: "aprobada",
          approvedById: params.actor.id,
          approvedAt: decidedAt,
          rejectionReason: null,
          updatedAt: decidedAt,
        })
        .where(
          and(
            eq(purchaseRequestItems.purchaseRequestId, params.id),
            inArray(
              purchaseRequestItems.id,
              approvedItems.map(item => item.id)
            )
          )
        );
    }
    if (rejectedItems.length > 0) {
      await tx
        .update(purchaseRequestItems)
        .set({
          approvalStatus: "rechazada",
          approvedById: params.actor.id,
          approvedAt: decidedAt,
          rejectionReason:
            comment || "Ítem no seleccionado durante la aprobación",
          updatedAt: decidedAt,
        })
        .where(
          and(
            eq(purchaseRequestItems.purchaseRequestId, params.id),
            inArray(
              purchaseRequestItems.id,
              rejectedItems.map(item => item.id)
            )
          )
        );
    }

    const historyComment =
      approvedItemsAfterDecision.length > 0 && rejectedItems.length > 0
        ? [
            `Aprobados ${approvedItems.length} de ${pendingItems.length} ítems revisados`,
            comment,
          ]
            .filter(Boolean)
            .join(". ")
        : comment;

    await tx.insert(procurementApprovalHistory).values({
      documentType: "purchase_request",
      documentId: params.id,
      action:
        approvedItemsAfterDecision.length > 0 &&
        rejectedItemCountAfterDecision > 0
          ? "partially_approved"
          : approvedItemsAfterDecision.length > 0
            ? "approved"
            : "rejected",
      previousStatus: "pendiente",
      newStatus: nextApprovalStatus,
      ...getApprovalActorSnapshot(params.actor),
      comment: historyComment,
      amount: null,
      currency: null,
    });

    return {
      success: true,
      status: updated.status,
      approvalStatus: updated.approvalStatus,
      approvedItemCount: approvedItems.length,
      rejectedItemCount: rejectedItems.length,
      totalApprovedItemCount: approvedItemsAfterDecision.length,
      remainingRejectedItemCount: rejectedItemCountAfterDecision,
    };
  });
}

export async function resubmitRejectedPurchaseRequestItems(params: {
  id: number;
  itemUpdates: Array<{
    id: number;
    data: Partial<InsertPurchaseRequestItem>;
  }>;
  actor: ProcurementApprovalActor;
}) {
  assertProcurementApprovalWorkflowEnabled("purchase_request");
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const itemIds = params.itemUpdates.map(item => item.id);
  if (itemIds.length === 0) {
    throw new Error("La solicitud no tiene ítems rechazados para reenviar");
  }
  if (new Set(itemIds).size !== itemIds.length) {
    throw new Error("No se puede enviar el mismo ítem más de una vez");
  }

  return db.transaction(async tx => {
    const [purchaseRequest] = await tx
      .select()
      .from(purchaseRequests)
      .where(eq(purchaseRequests.id, params.id))
      .for("update");
    if (!purchaseRequest) {
      throw new Error("Solicitud de compra no encontrada");
    }
    if (
      purchaseRequest.approvalStatus !== "aprobada" ||
      !["aprobada", "parcialmente_convertida", "convertida"].includes(
        purchaseRequest.status
      )
    ) {
      throw new Error(
        "Solo se pueden reenviar ítems de una solicitud aprobada parcialmente"
      );
    }

    const items = await tx
      .select()
      .from(purchaseRequestItems)
      .where(eq(purchaseRequestItems.purchaseRequestId, params.id))
      .orderBy(asc(purchaseRequestItems.id))
      .for("update");
    const rejectedItems = items.filter(
      item => item.approvalStatus === "rechazada"
    );
    const rejectedItemIds = new Set(rejectedItems.map(item => item.id));
    if (
      rejectedItems.length === 0 ||
      itemIds.length !== rejectedItems.length ||
      itemIds.some(itemId => !rejectedItemIds.has(itemId))
    ) {
      throw new Error(
        "Debe corregir y reenviar únicamente todos los ítems rechazados vigentes"
      );
    }

    const updateById = new Map(
      params.itemUpdates.map(item => [item.id, item.data])
    );
    const now = new Date();
    for (const item of rejectedItems) {
      const itemUpdate = updateById.get(item.id);
      if (itemUpdate?.quantity !== undefined) {
        const quantity = parseDecimal(itemUpdate.quantity);
        if (!Number.isFinite(quantity) || quantity <= 0) {
          throw new Error(
            `La cantidad de ${item.itemName} debe ser mayor que cero`
          );
        }
        if (quantity < parseDecimal(item.convertedQuantity)) {
          throw new Error(
            `La cantidad de ${item.itemName} no puede ser menor que la cantidad ya convertida`
          );
        }
      }
      await tx
        .update(purchaseRequestItems)
        .set({
          ...itemUpdate,
          approvalStatus: "pendiente",
          approvedById: null,
          approvedAt: null,
          rejectionReason: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(purchaseRequestItems.id, item.id),
            eq(purchaseRequestItems.purchaseRequestId, params.id),
            eq(purchaseRequestItems.approvalStatus, "rechazada")
          )
        );
    }

    const [updated] = await tx
      .update(purchaseRequests)
      .set({
        status: "en_revision",
        approvalStatus: "pendiente",
        rejectionReason: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(purchaseRequests.id, params.id),
          eq(purchaseRequests.status, purchaseRequest.status),
          eq(purchaseRequests.approvalStatus, "aprobada")
        )
      )
      .returning();
    if (!updated) {
      throw new Error(
        "La solicitud cambió mientras se reenviaban los ítems rechazados"
      );
    }

    await tx.insert(procurementApprovalHistory).values({
      documentType: "purchase_request",
      documentId: params.id,
      action: "rejected_items_resubmitted",
      previousStatus: "aprobada",
      newStatus: "pendiente",
      ...getApprovalActorSnapshot(params.actor),
      comment: `Reenviados para aprobación: ${rejectedItems
        .map(item => item.itemName)
        .join(", ")}`,
      amount: null,
      currency: null,
    });

    return {
      success: true,
      status: updated.status,
      approvalStatus: updated.approvalStatus,
      resubmittedItemCount: rejectedItems.length,
    };
  });
}

export async function discardRejectedPurchaseRequestItems(params: {
  id: number;
  itemIds: number[];
  comment: string;
  actor: ProcurementApprovalActor;
}) {
  assertProcurementApprovalWorkflowEnabled("purchase_request");
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const comment = params.comment.trim();
  if (comment.length < 5) {
    throw new Error("El motivo debe tener al menos 5 caracteres");
  }
  if (params.itemIds.length === 0) {
    throw new Error("Seleccione al menos un ítem rechazado");
  }
  if (new Set(params.itemIds).size !== params.itemIds.length) {
    throw new Error("No se puede descartar el mismo ítem más de una vez");
  }

  return db.transaction(async tx => {
    const [purchaseRequest] = await tx
      .select()
      .from(purchaseRequests)
      .where(eq(purchaseRequests.id, params.id))
      .for("update");
    if (!purchaseRequest) {
      throw new Error("Solicitud de compra no encontrada");
    }
    if (
      purchaseRequest.approvalStatus !== "aprobada" ||
      !["aprobada", "parcialmente_convertida", "convertida"].includes(
        purchaseRequest.status
      )
    ) {
      throw new Error(
        "Solo se pueden descartar ítems de una solicitud aprobada parcialmente"
      );
    }

    const items = await tx
      .select()
      .from(purchaseRequestItems)
      .where(eq(purchaseRequestItems.purchaseRequestId, params.id))
      .orderBy(asc(purchaseRequestItems.id))
      .for("update");
    const itemById = new Map(items.map(item => [item.id, item]));
    const selectedItems = params.itemIds.map(itemId => itemById.get(itemId));
    if (
      selectedItems.some(item => !item || item.approvalStatus !== "rechazada")
    ) {
      throw new Error(
        "Solo se pueden descartar definitivamente ítems rechazados"
      );
    }

    const now = new Date();
    await tx
      .update(purchaseRequestItems)
      .set({
        approvalStatus: "descartada",
        approvedById: params.actor.id,
        approvedAt: now,
        rejectionReason: comment,
        updatedAt: now,
      })
      .where(
        and(
          eq(purchaseRequestItems.purchaseRequestId, params.id),
          inArray(purchaseRequestItems.id, params.itemIds),
          eq(purchaseRequestItems.approvalStatus, "rechazada")
        )
      );

    const discardedItemIdSet = new Set(params.itemIds);
    const remainingRejectedItemCount = items.filter(
      item =>
        item.approvalStatus === "rechazada" && !discardedItemIdSet.has(item.id)
    ).length;
    const approvedItems = items.filter(
      item => item.approvalStatus === "aprobada"
    );
    const nextStatus = getPurchaseRequestStatusFromApprovedItems(approvedItems);
    const nextApprovalStatus =
      approvedItems.length > 0 ? "aprobada" : "rechazada";
    const [updated] = await tx
      .update(purchaseRequests)
      .set({
        status: nextStatus,
        approvalStatus: nextApprovalStatus,
        rejectionReason: nextApprovalStatus === "rechazada" ? comment : null,
        updatedAt: now,
      })
      .where(
        and(
          eq(purchaseRequests.id, params.id),
          eq(purchaseRequests.status, purchaseRequest.status),
          eq(purchaseRequests.approvalStatus, "aprobada")
        )
      )
      .returning();
    if (!updated) {
      throw new Error("La solicitud cambió mientras se descartaban los ítems");
    }

    await tx.insert(procurementApprovalHistory).values({
      documentType: "purchase_request",
      documentId: params.id,
      action: "rejected_items_discarded",
      previousStatus: "aprobada",
      newStatus: updated.approvalStatus,
      ...getApprovalActorSnapshot(params.actor),
      comment: `${comment}. Ítems descartados: ${selectedItems
        .map(item => item!.itemName)
        .join(", ")}`,
      amount: null,
      currency: null,
    });

    return {
      success: true,
      status: updated.status,
      approvalStatus: updated.approvalStatus,
      discardedItemCount: params.itemIds.length,
      remainingRejectedItemCount,
      approvalResolved: remainingRejectedItemCount === 0,
    };
  });
}

export async function reopenRejectedPurchaseRequest(params: {
  id: number;
  actor: ProcurementApprovalActor;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const [updated] = await tx
      .update(purchaseRequests)
      .set({
        status: "pendiente",
        approvalStatus: null,
        rejectionReason: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(purchaseRequests.id, params.id),
          eq(purchaseRequests.status, "rechazada"),
          eq(purchaseRequests.approvalStatus, "rechazada")
        )
      )
      .returning();

    if (!updated) {
      throw new Error("Solo se puede corregir una solicitud rechazada");
    }

    await tx
      .update(purchaseRequestItems)
      .set({
        approvalStatus: "no_requiere",
        approvedById: null,
        approvedAt: null,
        rejectionReason: null,
        updatedAt: new Date(),
      })
      .where(eq(purchaseRequestItems.purchaseRequestId, params.id));

    await tx.insert(procurementApprovalHistory).values({
      documentType: "purchase_request",
      documentId: params.id,
      action: "reopened",
      previousStatus: "rechazada",
      newStatus: null,
      ...getApprovalActorSnapshot(params.actor),
      comment: null,
      amount: null,
      currency: null,
    });

    return {
      success: true,
      status: updated.status,
      approvalStatus: updated.approvalStatus,
    };
  });
}

export async function getActivePurchaseRequestByMaterialRequestItemId(
  materialRequestItemId: number
) {
  const db = await getDb();
  if (!db) return undefined;

  const rows = await db
    .select({
      purchaseRequest: purchaseRequests,
      purchaseRequestItem: purchaseRequestItems,
    })
    .from(purchaseRequestItems)
    .innerJoin(
      purchaseRequests,
      eq(purchaseRequestItems.purchaseRequestId, purchaseRequests.id)
    )
    .where(
      and(
        eq(purchaseRequestItems.materialRequestItemId, materialRequestItemId),
        sql`${purchaseRequests.status} <> 'anulada'`
      )
    )
    .orderBy(desc(purchaseRequests.createdAt))
    .limit(1);

  return rows[0];
}

export async function updatePurchaseRequest(
  id: number,
  data: Partial<InsertPurchaseRequest>
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db
    .update(purchaseRequests)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(purchaseRequests.id, id));
  return { success: true };
}

export async function updatePurchaseRequestItem(
  id: number,
  data: Partial<InsertPurchaseRequestItem>
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db
    .update(purchaseRequestItems)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(purchaseRequestItems.id, id));
  return { success: true };
}

export async function getPurchaseRequestItemById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const rows = await db
    .select()
    .from(purchaseRequestItems)
    .where(eq(purchaseRequestItems.id, id))
    .limit(1);

  return rows[0];
}

export async function adjustPurchaseRequestItemConvertedQuantity(
  id: number,
  delta: string | number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [item] = await db
    .select()
    .from(purchaseRequestItems)
    .where(eq(purchaseRequestItems.id, id))
    .limit(1)
    .for("update");
  if (!item) {
    throw new Error("Ítem de solicitud de compra no encontrado");
  }

  const nextConvertedQuantity = Math.max(
    parseDecimal(item.convertedQuantity) + parseDecimal(delta),
    0
  );
  await updatePurchaseRequestItem(id, {
    convertedQuantity: toDecimalString(nextConvertedQuantity),
  });

  return {
    ...item,
    convertedQuantity: toDecimalString(nextConvertedQuantity),
  };
}

async function syncPurchaseRequestConversionStatusWithDatabase(
  database: any,
  id: number
) {
  const [purchaseRequest] = await database
    .select()
    .from(purchaseRequests)
    .where(eq(purchaseRequests.id, id))
    .limit(1);
  if (!purchaseRequest) {
    throw new Error("Solicitud de compra no encontrada");
  }
  if (
    purchaseRequest.status === "anulada" ||
    (purchaseRequest.status === "rechazada" &&
      (isPurchaseRequestApprovalEnabled() ||
        purchaseRequest.approvalStatus === null))
  ) {
    return purchaseRequest.status;
  }

  const allItems = (await database
    .select()
    .from(purchaseRequestItems)
    .where(eq(purchaseRequestItems.purchaseRequestId, id))) as Array<
    typeof purchaseRequestItems.$inferSelect
  >;
  const items = isPurchaseRequestApprovalEnabled()
    ? allItems.filter(item => item.approvalStatus === "aprobada")
    : allItems;

  if (items.length === 0) {
    return purchaseRequest.status;
  }

  const allConverted = items.every(
    item => getPendingConversionQuantity(item) <= 0
  );
  const hasConverted = items.some(
    item => parseDecimal(item.convertedQuantity) > 0
  );
  const historicalConversionReopened =
    purchaseRequest.status === "convertida" &&
    purchaseRequest.approvalStatus === "no_requiere" &&
    !allConverted;
  const nextStatus = historicalConversionReopened
    ? "pendiente"
    : allConverted
      ? "convertida"
      : hasConverted
        ? "parcialmente_convertida"
        : ["convertida", "parcialmente_convertida"].includes(
              purchaseRequest.status
            )
          ? purchaseRequest.approvalStatus === "aprobada"
            ? "aprobada"
            : "pendiente"
          : purchaseRequest.status;
  const nextApprovalStatus =
    purchaseRequest.approvalStatus === "aprobada"
      ? "aprobada"
      : !isPurchaseRequestApprovalEnabled()
        ? ["convertida", "parcialmente_convertida"].includes(nextStatus)
          ? "no_requiere"
          : null
        : purchaseRequest.approvalStatus;

  if (
    nextStatus !== purchaseRequest.status ||
    historicalConversionReopened ||
    nextApprovalStatus !== purchaseRequest.approvalStatus
  ) {
    await database
      .update(purchaseRequests)
      .set({
        status: nextStatus as any,
        approvalStatus: nextApprovalStatus,
        updatedAt: new Date(),
      })
      .where(eq(purchaseRequests.id, id));
  }

  return nextStatus;
}

export async function syncPurchaseRequestConversionStatus(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  return syncPurchaseRequestConversionStatusWithDatabase(db, id);
}

export async function addPurchaseRequestItems(
  purchaseRequestId: number,
  items: PurchaseRequestItemInsertInput[]
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const resolvedItems = await resolvePurchaseRequestItemBrands(db, items);

  return db.transaction(async tx => {
    await normalizePurchaseRequestDraftForDisabledApprovals(
      tx,
      purchaseRequestId
    );
    const [lockedDraft] = await tx
      .update(purchaseRequests)
      .set({ updatedAt: new Date() })
      .where(
        and(
          eq(purchaseRequests.id, purchaseRequestId),
          eq(purchaseRequests.status, "pendiente"),
          isNull(purchaseRequests.approvalStatus)
        )
      )
      .returning({ id: purchaseRequests.id });

    if (!lockedDraft) {
      throw new Error(
        "Solo se pueden agregar ítems a una solicitud de compra en borrador"
      );
    }

    if (resolvedItems.length > 0) {
      await tx.insert(purchaseRequestItems).values(
        resolvedItems.map(item => ({
          ...item,
          purchaseRequestId,
        }))
      );
    }

    return { success: true };
  });
}

export async function getReusablePurchaseRequestBySourcePurchaseOrderId(
  sourcePurchaseOrderId: number
) {
  const db = await getDb();
  if (!db) return undefined;

  const rows = await db
    .select()
    .from(purchaseRequests)
    .where(
      and(
        eq(purchaseRequests.sourcePurchaseOrderId, sourcePurchaseOrderId),
        eq(purchaseRequests.status, "pendiente"),
        isNull(purchaseRequests.approvalStatus)
      )
    )
    .orderBy(desc(purchaseRequests.createdAt))
    .limit(1);

  return rows[0];
}

export async function rejectPurchaseRequest(
  id: number,
  rejectionReason: string
) {
  return updatePurchaseRequest(id, {
    status: "rechazada",
    rejectionReason,
  });
}

export async function cancelPurchaseRequest(
  id: number,
  cancellationReason: string
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    await normalizePurchaseRequestDraftForDisabledApprovals(tx, id);
    const [updated] = await tx
      .update(purchaseRequests)
      .set({
        status: "anulada",
        rejectionReason: cancellationReason,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(purchaseRequests.id, id),
          eq(purchaseRequests.status, "pendiente"),
          isNull(purchaseRequests.approvalStatus)
        )
      )
      .returning({ id: purchaseRequests.id });

    if (!updated) {
      throw new Error("La solicitud cambió de estado y ya no puede anularse");
    }

    return { success: true };
  });
}

function purchaseOrderLineRequiresAssetRegistration(
  item: Pick<InsertPurchaseOrderItem, "itemName" | "currentSapItemCode" | "originalSapItemCode">,
  purchaseRequestItem: typeof purchaseRequestItems.$inferSelect | undefined | null,
  sourceItem: typeof requestItems.$inferSelect | undefined | null,
  catalogByCode: ReadonlyMap<string, { description: string | null }>
) {
  return (
    isTemporaryFixedAssetPurchaseLine({
      ...item,
      sourceSapItemCode: sourceItem?.sapItemCode,
      sourceDescription: sourceItem?.sapItemDescription,
      catalogItem: catalogByCode.get(item.currentSapItemCode?.trim() ?? ""),
    }) ||
    isTemporaryFixedAssetPurchaseLine({
      ...purchaseRequestItem,
      catalogItem: catalogByCode.get(item.originalSapItemCode?.trim() ?? ""),
    })
  );
}

export async function createPurchaseOrder(
  data: Omit<InsertPurchaseOrder, "orderNumber">,
  items: Omit<InsertPurchaseOrderItem, "purchaseOrderId">[]
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const orderNumber = await generatePurchaseOrderNumber(
    data.projectId,
    data.classification ?? "oc"
  );
  const project = await getProjectById(data.projectId);
  const supplier = data.supplierId
    ? await getSupplierById(data.supplierId)
    : null;
  const selectedSupplierContact = data.supplierContactId
    ? await getSupplierContactById(data.supplierContactId)
    : null;
  const preferredSupplierContact =
    selectedSupplierContact ??
    (await getPreferredSupplierSalesContact({
      supplierId: data.supplierId,
      projectId: data.projectId,
    }));
  const [sourcePurchaseRequest] = data.purchaseRequestId
    ? await db
        .select()
        .from(purchaseRequests)
        .where(eq(purchaseRequests.id, data.purchaseRequestId))
        .limit(1)
    : [null];
  const [createdBy] = await db
    .select(selectPublicUserColumns(users))
    .from(users)
    .where(eq(users.id, data.createdById))
    .limit(1);
  const normalizedItems = await Promise.all(
    items.map(async item => ({
      ...item,
      ...(await preparePurchaseOrderTaxDataForLine({
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        subtotal: item.subtotal,
        pricesIncludeTax: data.pricesIncludeTax,
        taxCode: item.taxCode,
        additionalTaxCodes: item.additionalTaxCodes as any,
      })),
    }))
  );
  const purchaseRequestItemTargetSubprojects = alias(
    projectSubprojects,
    "create_po_purchase_request_item_subprojects"
  );
  const sourceItemTargetSubprojects = alias(
    projectSubprojects,
    "create_po_source_item_subprojects"
  );
  const purchaseRequestItemIds = Array.from(
    new Set(
      normalizedItems
        .map(item => item.purchaseRequestItemId)
        .filter((value): value is number => typeof value === "number")
    )
  );
  const purchaseRequestTargetRows =
    purchaseRequestItemIds.length > 0
      ? await db
          .select({
            item: purchaseRequestItems,
            subproject: purchaseRequestItemTargetSubprojects,
          })
          .from(purchaseRequestItems)
          .leftJoin(
            purchaseRequestItemTargetSubprojects,
            eq(
              purchaseRequestItems.subProjectId,
              purchaseRequestItemTargetSubprojects.id
            )
          )
          .where(inArray(purchaseRequestItems.id, purchaseRequestItemIds))
      : [];
  const materialRequestItemIds = Array.from(
    new Set([
      ...normalizedItems.map(item => item.materialRequestItemId),
      ...purchaseRequestTargetRows.map(row => row.item.materialRequestItemId),
    ].filter((value): value is number => typeof value === "number"))
  );
  const sourceTargetRows =
    materialRequestItemIds.length > 0
      ? await db
          .select({
            item: requestItems,
            subproject: sourceItemTargetSubprojects,
          })
          .from(requestItems)
          .leftJoin(
            sourceItemTargetSubprojects,
            eq(requestItems.subProjectId, sourceItemTargetSubprojects.id)
          )
          .where(inArray(requestItems.id, materialRequestItemIds))
      : [];
  const catalogCodes = Array.from(new Set(
    normalizedItems
      .flatMap(item => [item.currentSapItemCode, item.originalSapItemCode])
      .map(code => code?.trim())
      .filter((code): code is string => Boolean(code))
  ));
  const catalogRows = catalogCodes.length
    ? await db
        .select({ itemCode: sapCatalog.itemCode, description: sapCatalog.description })
        .from(sapCatalog)
        .where(inArray(sapCatalog.itemCode, catalogCodes))
    : [];
  const catalogByCode = new Map(catalogRows.map(row => [row.itemCode, row]));
  const sourceItemsById = new Map(sourceTargetRows.map(({ item }) => [item.id, item]));
  const requestLinesById = new Map(purchaseRequestTargetRows.map(({ item }) => [item.id, item]));
  const targetLabelByPurchaseRequestItemId = new Map(
    purchaseRequestTargetRows.map(row => {
      const target = mapMaterialRequestTarget(row.item, row.subproject);
      return [
        row.item.id,
        target ? buildPurchaseOrderItemDestinationLabel({ target }) : "-",
      ] as const;
    })
  );
  const targetLabelByMaterialRequestItemId = new Map(
    sourceTargetRows.map(row => {
      const target = mapMaterialRequestTarget(row.item, row.subproject);
      return [
        row.item.id,
        target ? buildPurchaseOrderItemDestinationLabel({ target }) : "-",
      ] as const;
    })
  );
  const printedAt = new Date();
  const projectLabel = project
    ? `${project.code ?? ""} ${project.name ?? ""}`.trim()
    : `Proyecto ${data.projectId}`;
  const printedDocumentContent = buildPurchaseOrderDocument({
    orderNumber,
    orderId: orderNumber,
    classification: data.classification ?? "oc",
    status: data.status ?? "borrador",
    projectLabel,
    supplierLabel: supplier?.name ?? "Proveedor pendiente",
    createdAt: printedAt,
    neededBy: data.neededBy,
    printedAt,
    requestedByLabel: createdBy?.name ?? "-",
    preparedByLabel: createdBy?.name ?? createdBy?.email ?? "-",
    salesAdvisorLabel: formatSupplierContactReference(preferredSupplierContact),
    paymentMethodLabel: formatPurchaseOrderPaymentMethodPrintLabel(
      data.paymentMethod
    ),
    currency: data.currency ?? "HNL",
    pricesIncludeTax: data.pricesIncludeTax,
    observations: data.notes,
    quoteLabel: sourcePurchaseRequest?.quoteAttachmentId
      ? String(sourcePurchaseRequest.quoteAttachmentId)
      : "-",
    items: normalizedItems.map(item => ({
      itemName: item.itemName,
      currentSapItemCode: item.currentSapItemCode,
      originalSapItemCode: item.originalSapItemCode,
      quantity: item.quantity,
      unit: item.unit,
      unitPrice: item.unitPrice,
      subtotal: item.subtotal,
      taxCode: item.taxCode,
      additionalTaxCodes: item.additionalTaxCodes,
      taxBreakdown: item.taxBreakdown,
      targetLabel:
        (item.purchaseRequestItemId
          ? targetLabelByPurchaseRequestItemId.get(item.purchaseRequestItemId)
          : null) ||
        (item.materialRequestItemId
          ? targetLabelByMaterialRequestItemId.get(item.materialRequestItemId)
          : null) ||
        null,
    })),
  });
  const [created] = await db
    .insert(purchaseOrders)
    .values({
      ...data,
      orderNumber,
      ...buildSupplierContactSnapshot(preferredSupplierContact),
      printedDocumentName: `${orderNumber}.pdf`,
      printedDocumentMimeType: "application/pdf",
      printedDocumentContent,
      printedAt,
      supplierEmail: data.supplierEmail ?? supplier?.email ?? null,
      status: "borrador",
    })
    .returning({ id: purchaseOrders.id });

  if (normalizedItems.length > 0) {
    await db.insert(purchaseOrderItems).values(
      normalizedItems.map(item => {
        const requestLine = item.purchaseRequestItemId ? requestLinesById.get(item.purchaseRequestItemId) : null;
        const sourceId = item.materialRequestItemId ?? requestLine?.materialRequestItemId;
        const sourceItem = sourceId ? sourceItemsById.get(sourceId) : null;
        const requiresRegistration = purchaseOrderLineRequiresAssetRegistration(
          item, requestLine, sourceItem, catalogByCode
        );
        return {
          ...item,
          ...(requiresRegistration && { isFixedAsset: true, fixedAssetStatus: "pendiente" }),
          purchaseOrderId: created.id,
        };
      })
    );
  }

  return { id: created.id, orderNumber };
}

async function getPurchaseOrderInvoiceCountMap(orderIds: number[]) {
  const db = await getDb();
  if (!db || orderIds.length === 0) return new Map<number, number>();

  const rows = await db
    .select({
      purchaseOrderId: invoices.purchaseOrderId,
      count: count(),
    })
    .from(invoices)
    .where(
      and(
        inArray(invoices.purchaseOrderId, orderIds),
        sql`${invoices.status} <> 'anulada'`
      )
    )
    .groupBy(invoices.purchaseOrderId);

  return new Map(rows.map(row => [row.purchaseOrderId, Number(row.count)]));
}

function buildPurchaseOrderContractSummary(
  purchaseOrder: typeof purchaseOrders.$inferSelect,
  registeredInvoiceCount: number,
  billing?: Awaited<ReturnType<typeof purchaseOrderBilling.getPurchaseOrderBillingMap>>
) {
  return getPurchaseOrderContractSummary({
    appliesContract: purchaseOrder.appliesContract,
    contractPaymentFrequency: purchaseOrder.contractPaymentFrequency,
    contractFirstPaymentDate: purchaseOrder.contractFirstPaymentDate,
    contractEndDate: purchaseOrder.contractEndDate,
    registeredInvoiceCount,
    billingAuthorization: billing?.authorizations.get(purchaseOrder.id) ?? null,
    billingAuthorizationReady: billing?.ready ?? false,
  });
}

export async function listPurchaseOrders(filters?: {
  ids?: number[];
  projectId?: number;
  projectIds?: number[];
  classification?: string;
  status?: string;
  includePrintedDocumentContent?: boolean;
}) {
  const db = await getDb();
  if (!db) return [];
  const purchaseOrderCreatedByUsers = alias(users, "po_list_created_by_users");
  const purchaseOrderMaterialRequests = alias(
    materialRequests,
    "po_list_material_requests"
  );
  const conditions = [];
  if (filters?.ids)
    conditions.push(
      filters.ids.length > 0
        ? inArray(purchaseOrders.id, filters.ids)
        : sql`false`
    );
  if (filters?.projectId)
    conditions.push(eq(purchaseOrders.projectId, filters.projectId));
  if (filters?.projectIds) {
    applyProjectScope(conditions, purchaseOrders.projectId, filters.projectIds);
  }
  if (filters?.classification) {
    conditions.push(
      eq(purchaseOrders.classification, filters.classification as any)
    );
  }
  if (filters?.status)
    conditions.push(eq(purchaseOrders.status, filters.status as any));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select({
      purchaseOrder: selectPurchaseOrderColumns(
        filters?.includePrintedDocumentContent !== false
      ),
      purchaseRequest: selectPurchaseRequestColumns(
        filters?.includePrintedDocumentContent !== false
      ),
      materialRequest: purchaseOrderMaterialRequests,
      project: projects,
      supplier: suppliers,
      createdBy: selectPublicUserColumns(purchaseOrderCreatedByUsers),
    })
    .from(purchaseOrders)
    .leftJoin(
      purchaseRequests,
      eq(purchaseOrders.purchaseRequestId, purchaseRequests.id)
    )
    .leftJoin(
      purchaseOrderMaterialRequests,
      eq(purchaseRequests.materialRequestId, purchaseOrderMaterialRequests.id)
    )
    .leftJoin(projects, eq(purchaseOrders.projectId, projects.id))
    .leftJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
    .leftJoin(
      purchaseOrderCreatedByUsers,
      eq(purchaseOrders.createdById, purchaseOrderCreatedByUsers.id)
    )
    .where(where)
    .orderBy(desc(purchaseOrders.createdAt), desc(purchaseOrders.id));

  const purchaseOrderIds = rows
    .map(row => row.purchaseOrder.id)
    .filter((value): value is number => typeof value === "number");
  const approvalHistoryRows = await listProcurementApprovalHistoryForDocuments(
    db,
    "purchase_order",
    purchaseOrderIds
  );
  const approvalHistoryByPurchaseOrderId = new Map<
    number,
    typeof approvalHistoryRows
  >();
  for (const historyEntry of approvalHistoryRows) {
    const history =
      approvalHistoryByPurchaseOrderId.get(historyEntry.documentId) ?? [];
    history.push(historyEntry);
    approvalHistoryByPurchaseOrderId.set(historyEntry.documentId, history);
  }
  const requestNumbersByOrderId = new Map<number, string[]>();
  const requestedByIdsByOrderId = new Map<number, number[]>();
  const purchaseOrderLinesByOrderId = new Map<
    number,
    Array<{
      quantity: string | number | null;
      unitPrice: string | number | null;
      subtotal: string | number | null;
      taxCode: string | null;
      additionalTaxCodes: string[];
      taxBreakdown: PurchaseOrderTaxBreakdownEntry[];
    }>
  >();
  const addRequestNumber = (
    purchaseOrderId: number,
    requestNumber: string | null | undefined,
    prepend = false
  ) => {
    const normalized = requestNumber?.trim();
    if (!normalized) return;
    const current = requestNumbersByOrderId.get(purchaseOrderId) ?? [];
    if (!current.includes(normalized)) {
      if (prepend) current.unshift(normalized);
      else current.push(normalized);
    }
    requestNumbersByOrderId.set(purchaseOrderId, current);
  };
  const addRequestedById = (
    purchaseOrderId: number,
    userId: number | null | undefined,
    prepend = false
  ) => {
    if (typeof userId !== "number") return;
    const current = requestedByIdsByOrderId.get(purchaseOrderId) ?? [];
    if (!current.includes(userId)) {
      if (prepend) current.unshift(userId);
      else current.push(userId);
    }
    requestedByIdsByOrderId.set(purchaseOrderId, current);
  };

  if (purchaseOrderIds.length > 0) {
    const purchaseRequestSourceItems = alias(
      requestItems,
      "po_list_purchase_request_source_items"
    );
    const purchaseRequestSourceRequests = alias(
      materialRequests,
      "po_list_purchase_request_source_requests"
    );
    const directSourceItems = alias(
      requestItems,
      "po_list_direct_source_items"
    );
    const directSourceRequests = alias(
      materialRequests,
      "po_list_direct_source_requests"
    );
    const sourceRows = await db
      .select({
        purchaseOrderId: purchaseOrderItems.purchaseOrderId,
        quantity: purchaseOrderItems.quantity,
        unitPrice: purchaseOrderItems.unitPrice,
        subtotal: purchaseOrderItems.subtotal,
        taxCode: purchaseOrderItems.taxCode,
        additionalTaxCodes: purchaseOrderItems.additionalTaxCodes,
        taxBreakdown: purchaseOrderItems.taxBreakdown,
        purchaseRequestRequestNumber:
          purchaseRequestSourceRequests.requestNumber,
        purchaseRequestRequestedById:
          purchaseRequestSourceRequests.requestedById,
        directRequestNumber: directSourceRequests.requestNumber,
        directRequestedById: directSourceRequests.requestedById,
      })
      .from(purchaseOrderItems)
      .leftJoin(
        purchaseRequestItems,
        eq(purchaseOrderItems.purchaseRequestItemId, purchaseRequestItems.id)
      )
      .leftJoin(
        purchaseRequestSourceItems,
        eq(
          purchaseRequestItems.materialRequestItemId,
          purchaseRequestSourceItems.id
        )
      )
      .leftJoin(
        purchaseRequestSourceRequests,
        eq(
          purchaseRequestSourceItems.requestId,
          purchaseRequestSourceRequests.id
        )
      )
      .leftJoin(
        directSourceItems,
        eq(purchaseOrderItems.materialRequestItemId, directSourceItems.id)
      )
      .leftJoin(
        directSourceRequests,
        eq(directSourceItems.requestId, directSourceRequests.id)
      )
      .where(inArray(purchaseOrderItems.purchaseOrderId, purchaseOrderIds));

    for (const row of sourceRows) {
      if (!row.purchaseOrderId) continue;
      const lines = purchaseOrderLinesByOrderId.get(row.purchaseOrderId) ?? [];
      lines.push({
        quantity: row.quantity,
        unitPrice: row.unitPrice,
        subtotal: row.subtotal,
        taxCode: row.taxCode,
        additionalTaxCodes: row.additionalTaxCodes,
        taxBreakdown: row.taxBreakdown,
      });
      purchaseOrderLinesByOrderId.set(row.purchaseOrderId, lines);
      addRequestNumber(row.purchaseOrderId, row.purchaseRequestRequestNumber);
      addRequestNumber(row.purchaseOrderId, row.directRequestNumber);
      addRequestedById(row.purchaseOrderId, row.purchaseRequestRequestedById);
      addRequestedById(row.purchaseOrderId, row.directRequestedById);
    }
  }

  for (const row of rows) {
    addRequestNumber(
      row.purchaseOrder.id,
      row.materialRequest?.requestNumber,
      true
    );
    addRequestedById(
      row.purchaseOrder.id,
      row.materialRequest?.requestedById,
      true
    );
    if (!requestedByIdsByOrderId.has(row.purchaseOrder.id)) {
      addRequestedById(row.purchaseOrder.id, row.purchaseRequest?.createdById);
    }
  }

  const requestedByUserIds = Array.from(
    new Set(
      Array.from(requestedByIdsByOrderId.values())
        .flat()
        .filter((value): value is number => typeof value === "number")
    )
  );
  const requestedByUsers =
    requestedByUserIds.length > 0
      ? await db
          .select(selectPublicUserColumns(users))
          .from(users)
          .where(inArray(users.id, requestedByUserIds))
      : [];
  const requestedByUsersById = new Map(
    requestedByUsers.map(user => [user.id, user])
  );
  const invoiceCountMap =
    await getPurchaseOrderInvoiceCountMap(purchaseOrderIds);
  const billingMap = await purchaseOrderBilling.getPurchaseOrderBillingMap(
    db, rows.filter(row => row.purchaseOrder.appliesContract).map(row => row.purchaseOrder.id)
  );

  return rows.map(row => {
    const requestedByIds =
      requestedByIdsByOrderId.get(row.purchaseOrder.id) ?? [];
    const requestedByUsers = requestedByIds
      .map(id => requestedByUsersById.get(id))
      .filter((user): user is PublicUser => Boolean(user));
    const totalAmount = summarizePurchaseOrderLines(
      (purchaseOrderLinesByOrderId.get(row.purchaseOrder.id) ?? []).map(
        item => ({
          ...item,
          pricesIncludeTax: row.purchaseOrder.pricesIncludeTax,
        })
      )
    ).total;
    const approvalHistory =
      approvalHistoryByPurchaseOrderId.get(row.purchaseOrder.id) ?? [];

    return {
      ...row,
      totalAmount,
      hasApprovalHistory: approvalHistory.length > 0,
      approvalHistory,
      originalRequestNumbers:
        requestNumbersByOrderId.get(row.purchaseOrder.id) ?? [],
      originalRequester: requestedByUsers[0] ?? null,
      requestedByUsers,
      contractSummary: buildPurchaseOrderContractSummary(
        row.purchaseOrder,
        invoiceCountMap.get(row.purchaseOrder.id) ?? 0,
        billingMap
      ),
    };
  });
}

async function getPreviouslyReceivedNonAssetQuantities(
  database: Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select">,
  orderId: number,
  lineIds: number[]
) {
  const quantities = new Map<number, number>();
  if (!lineIds.length) return quantities;
  const rows = await database
    .select({ lineId: receiptItems.sourceItemId, quantity: sum(receiptItems.quantityReceived) })
    .from(receiptItems)
    .innerJoin(receipts, eq(receipts.id, receiptItems.receiptId))
    .where(and(
      eq(receipts.sourceType, "purchase_order"),
      eq(receipts.sourceId, orderId),
      notInArray(receipts.status, ["borrador", "anulada"]),
      inArray(receiptItems.sourceItemId, lineIds),
      eq(receiptItems.isFixedAsset, false)
    ))
    .groupBy(receiptItems.sourceItemId);
  for (const row of rows) {
    if (row.lineId !== null) quantities.set(row.lineId, Number(row.quantity));
  }
  return quantities;
}

export async function getPurchaseOrderById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db
    .select({
      purchaseOrder: purchaseOrders,
      purchaseRequest: purchaseRequests,
      project: projects,
      supplier: suppliers,
      createdBy: selectPublicUserColumns(users),
    })
    .from(purchaseOrders)
    .leftJoin(
      purchaseRequests,
      eq(purchaseOrders.purchaseRequestId, purchaseRequests.id)
    )
    .leftJoin(projects, eq(purchaseOrders.projectId, projects.id))
    .leftJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
    .leftJoin(users, eq(purchaseOrders.createdById, users.id))
    .where(eq(purchaseOrders.id, id))
    .limit(1);

  if (!rows[0]) return undefined;
  const [digitalSeal] = await db
    .select()
    .from(purchaseOrderDigitalSeals)
    .where(eq(purchaseOrderDigitalSeals.purchaseOrderId, id))
    .limit(1);
  const purchaseRequestItemSubprojects = alias(
    projectSubprojects,
    "po_purchase_request_item_subprojects"
  );
  const sourceItemSubprojects = alias(
    projectSubprojects,
    "po_source_item_subprojects"
  );
  const itemRows = await db
    .select({
      item: purchaseOrderItems,
      purchaseRequestItem: purchaseRequestItems,
      sourceItem: requestItems,
      purchaseRequestItemSubproject: purchaseRequestItemSubprojects,
      sourceItemSubproject: sourceItemSubprojects,
    })
    .from(purchaseOrderItems)
    .leftJoin(
      purchaseRequestItems,
      eq(purchaseOrderItems.purchaseRequestItemId, purchaseRequestItems.id)
    )
    .leftJoin(
      requestItems,
      or(
        eq(purchaseOrderItems.materialRequestItemId, requestItems.id),
        eq(purchaseRequestItems.materialRequestItemId, requestItems.id)
      )
    )
    .leftJoin(
      purchaseRequestItemSubprojects,
      eq(purchaseRequestItems.subProjectId, purchaseRequestItemSubprojects.id)
    )
    .leftJoin(
      sourceItemSubprojects,
      eq(requestItems.subProjectId, sourceItemSubprojects.id)
    )
    .where(eq(purchaseOrderItems.purchaseOrderId, id))
    .orderBy(asc(purchaseOrderItems.id));
  const itemCatalogCodes = Array.from(
    new Set(
      itemRows
        .flatMap(row => [
          row.item.currentSapItemCode,
          row.item.originalSapItemCode,
        ])
        .map(code => code?.trim())
        .filter((code): code is string => Boolean(code))
    )
  );
  const itemCatalogRows =
    itemCatalogCodes.length > 0
      ? await db
          .select({
            id: sapCatalog.id,
            itemCode: sapCatalog.itemCode,
            description: sapCatalog.description,
            itemGroup: sapCatalog.itemGroup,
            financialGroupCode: sapCatalog.financialGroupCode,
            brand: sapCatalog.brand,
            partNumber: sapCatalog.partNumber,
            tipoArticulo: sapCatalog.tipoArticulo,
            projectId: sapCatalog.projectId,
            allowsTaxWithholding: sapCatalog.allowsTaxWithholding,
            isActive: sapCatalog.isActive,
          })
          .from(sapCatalog)
          .where(inArray(sapCatalog.itemCode, itemCatalogCodes))
      : [];
  const catalogByItemCode = new Map(
    itemCatalogRows.map(catalog => [catalog.itemCode, catalog] as const)
  );
  const itemIds = itemRows.map(row => row.item.id);
  const fixedAssetArticleIds = itemRows
    .map(row => row.item.fixedAssetArticleId)
    .filter((value): value is number => typeof value === "number");
  const draftClassification = ["borrador", "pendiente_aprobacion"].includes(rows[0].purchaseOrder.status)
    ? await getOrderFinancialPreview(db, id)
    : null;
  const fixedAssetArticleRows =
    itemIds.length > 0 || fixedAssetArticleIds.length > 0
      ? await db
          .select()
          .from(sapCatalog)
          .where(
            and(
              eq(sapCatalog.isActive, true),
              or(
                itemIds.length > 0
                  ? inArray(
                      sapCatalog.fixedAssetSourcePurchaseOrderItemId,
                      itemIds
                    )
                  : undefined,
                fixedAssetArticleIds.length > 0
                  ? inArray(sapCatalog.id, fixedAssetArticleIds)
                  : undefined
              )
            )
          )
          .orderBy(
            asc(sapCatalog.fixedAssetSourcePurchaseOrderItemId),
            asc(sapCatalog.id)
          )
      : [];
  const itemIdByPrimaryArticleId = new Map(
    itemRows
      .filter(row => typeof row.item.fixedAssetArticleId === "number")
      .map(row => [row.item.fixedAssetArticleId as number, row.item.id])
  );
  const fixedAssetArticlesByItemId = fixedAssetArticleRows.reduce(
    (map, article) => {
      const itemId =
        article.fixedAssetSourcePurchaseOrderItemId ??
        itemIdByPrimaryArticleId.get(article.id);
      if (!itemId) return map;

      const articles = map.get(itemId) ?? [];
      articles.push(article);
      map.set(itemId, articles);
      return map;
    },
    new Map<number, typeof fixedAssetArticleRows>()
  );
  const temporaryAssetLineIds = new Set(
    itemRows.filter(row => purchaseOrderLineRequiresAssetRegistration(
      row.item, row.purchaseRequestItem, row.sourceItem, catalogByItemCode
    )).map(row => row.item.id)
  );
  const priorOrdinaryQuantities = await getPreviouslyReceivedNonAssetQuantities(
    db, id, itemRows
      .filter(({ item }) => (temporaryAssetLineIds.has(item.id) || item.isFixedAsset) && parseDecimal(item.receivedQuantity) > 0)
      .map(({ item }) => item.id)
  );
  const items = itemRows.map(row => {
    const catalog =
      catalogByItemCode.get(row.item.currentSapItemCode?.trim() ?? "") ??
      catalogByItemCode.get(row.item.originalSapItemCode?.trim() ?? "") ??
      null;
    const canReceiveMore =
      rows[0].purchaseOrder.status !== "anulada" &&
      rows[0].purchaseOrder.status !== "recibida" &&
      getOpenQuantity(row.item) > 0;
    const requiresFixedAssetRegistration =
      temporaryAssetLineIds.has(row.item.id) && (row.item.isFixedAsset || canReceiveMore);
    const receivedQuantity = parseDecimal(row.item.receivedQuantity);
    // Units posted as ordinary items before AF tracking do not need retroactive fichas.
    const previousOrdinary = Math.min(receivedQuantity, priorOrdinaryQuantities.get(row.item.id) ?? 0);
    const fixedAssetReceivedQuantity = receivedQuantity - previousOrdinary;
    const fixedAssetRequiredQuantity = Math.max(0, parseDecimal(row.item.quantity) - previousOrdinary);
    const fixedAssetArticles = (fixedAssetArticlesByItemId.get(row.item.id) ?? []).map((article, unitIndex) => {
      if (canReceiveMore && unitIndex >= fixedAssetReceivedQuantity &&
          article.fixedAssetStatus === "resuelto" && isProvisionalFixedAssetCode(article.itemCode, article.temporaryItemCode)) {
        return { ...article, fixedAssetStatus: "pendiente" };
      }
      return article;
    });
    const computedFixedAssetStatus =
      fixedAssetArticles.length > 0
        ? fixedAssetArticles.length >= fixedAssetRequiredQuantity && fixedAssetArticles.every(
            article => article.fixedAssetStatus === "resuelto"
          )
          ? "resuelto"
          : "pendiente"
        : row.item.fixedAssetStatus ?? (requiresFixedAssetRegistration ? "pendiente" : null);
    const target =
      (row.purchaseRequestItem
        ? mapMaterialRequestTarget(
            row.purchaseRequestItem,
            row.purchaseRequestItemSubproject
          )
        : null) ??
      (row.sourceItem
        ? mapMaterialRequestTarget(row.sourceItem, row.sourceItemSubproject)
        : null);

    return {
      ...row.item,
      financialPreview: draftClassification?.get(row.item.id) ?? null,
      isFixedAsset: row.item.isFixedAsset || requiresFixedAssetRegistration,
      requiresFixedAssetRegistration,
      fixedAssetReceivedQuantity,
      fixedAssetRequiredQuantity,
      fixedAssetArticleId:
        row.item.fixedAssetArticleId ?? fixedAssetArticles[0]?.id ?? null,
      fixedAssetStatus: computedFixedAssetStatus,
      fixedAssetArticles,
      targetType: target?.type ?? null,
      subProjectId: target?.type === "subproyecto" ? target.subProjectId : null,
      fixedAssetSapItemCode:
        target?.type === "activo_fijo" ? target.fixedAssetSapItemCode : null,
      fixedAssetName:
        target?.type === "activo_fijo" ? target.fixedAssetName : null,
      target,
      requestedItemName: normalizeOptionalText(row.sourceItem?.itemName),
      brand: catalog?.brand ?? null,
      partNumber: catalog?.partNumber ?? null,
      catalogItem: catalog,
    };
  });
  const sourceMaterialRequestIds = Array.from(
    new Set(
      [
        rows[0].purchaseRequest?.materialRequestId,
        ...itemRows.map(row => row.sourceItem?.requestId),
      ].filter(
        (value): value is number =>
          typeof value === "number" && Number.isInteger(value)
      )
    )
  );
  const sourceRequestRows =
    sourceMaterialRequestIds.length > 0
      ? await db
          .select({
            request: materialRequests,
            requester: selectPublicUserColumns(users),
          })
          .from(materialRequests)
          .leftJoin(users, eq(materialRequests.requestedById, users.id))
          .where(inArray(materialRequests.id, sourceMaterialRequestIds))
      : [];
  const purchaseRequestCreatedBy =
    sourceRequestRows.length === 0 && rows[0].purchaseRequest?.createdById
      ? await getUserById(rows[0].purchaseRequest.createdById)
      : null;
  const originalRequester =
    sourceRequestRows.find(row => row.requester?.name || row.requester?.email)
      ?.requester ??
    (purchaseRequestCreatedBy
      ? omitUserProfileFields(purchaseRequestCreatedBy)
      : null) ??
    rows[0].createdBy ??
    null;
  const originalRequestNumbers = Array.from(
    new Set(
      sourceRequestRows
        .map(row => row.request.requestNumber)
        .filter((value): value is string => Boolean(value))
    )
  );
  const invoiceCountMap = await getPurchaseOrderInvoiceCountMap([id]);
  const billingMap = await purchaseOrderBilling.getPurchaseOrderBillingMap(db,
    rows[0].purchaseOrder.appliesContract ? [id] : []);
  const auditLogs = await db
    .select({
      log: purchaseOrderAuditLogs,
      changedBy: selectPublicUserColumns(users),
    })
    .from(purchaseOrderAuditLogs)
    .leftJoin(users, eq(purchaseOrderAuditLogs.changedById, users.id))
    .where(eq(purchaseOrderAuditLogs.purchaseOrderId, id))
    .orderBy(desc(purchaseOrderAuditLogs.createdAt));
  const projectLabel = rows[0].project
    ? `${rows[0].project.code ?? ""} ${rows[0].project.name ?? ""}`.trim()
    : `Proyecto ${rows[0].purchaseOrder.projectId}`;
  const storedSupplierContact = rows[0].purchaseOrder.supplierContactId
    ? await getSupplierContactById(rows[0].purchaseOrder.supplierContactId)
    : null;
  const fallbackSupplierContact =
    !storedSupplierContact && !rows[0].purchaseOrder.salesAdvisorName
      ? await getPreferredSupplierSalesContact({
          supplierId: rows[0].purchaseOrder.supplierId,
          projectId: rows[0].purchaseOrder.projectId,
        })
      : null;
  const preferredSupplierContact = buildPurchaseOrderSalesAdvisorContact(
    rows[0].purchaseOrder,
    storedSupplierContact ?? fallbackSupplierContact
  );
  const directPurchasePaymentRows = await db
    .select({ paymentMethod: supplyFlowRecords.paymentMethod })
    .from(supplyFlowRecords)
    .where(
      and(
        eq(supplyFlowRecords.flowType, "compra_directa"),
        eq(
          supplyFlowRecords.purchaseOrderNumber,
          rows[0].purchaseOrder.orderNumber
        ),
        isNotNull(supplyFlowRecords.paymentMethod),
        sql`${supplyFlowRecords.status} <> 'cancelado'`
      )
    )
    .limit(1);
  const directPurchasePaymentMethod =
    rows[0].purchaseOrder.paymentMethod ??
    directPurchasePaymentRows[0]?.paymentMethod ??
    null;
  const isLegacyIssuedDocument =
    !digitalSeal &&
    ["emitida", "enviada", "parcialmente_recibida", "recibida"].includes(
      rows[0].purchaseOrder.status
    );

  const previewDocumentContent = buildPurchaseOrderDocument({
    orderNumber: rows[0].purchaseOrder.orderNumber,
    orderId: rows[0].purchaseOrder.id,
    classification: rows[0].purchaseOrder.classification,
    status: isLegacyIssuedDocument
      ? "legacy_unsealed_preview"
      : rows[0].purchaseOrder.status,
    projectLabel,
    supplierLabel: rows[0].supplier?.name ?? "Proveedor pendiente",
    createdAt: rows[0].purchaseOrder.createdAt,
    neededBy: rows[0].purchaseOrder.neededBy,
    printedAt: rows[0].purchaseOrder.printedAt,
    requestedByLabel:
      originalRequester?.name ??
      originalRequester?.email ??
      rows[0].createdBy?.name ??
      "-",
    preparedByLabel: rows[0].createdBy?.name ?? rows[0].createdBy?.email ?? "-",
    originalRequestLabel:
      originalRequestNumbers.length > 0
        ? originalRequestNumbers.join(", ")
        : "-",
    salesAdvisorLabel: formatSupplierContactReference(preferredSupplierContact),
    paymentMethodLabel: formatPurchaseOrderPaymentMethodPrintLabel(
      directPurchasePaymentMethod
    ),
    currency: rows[0].purchaseOrder.currency,
    pricesIncludeTax: rows[0].purchaseOrder.pricesIncludeTax,
    observations: rows[0].purchaseOrder.notes,
    quoteLabel: rows[0].purchaseRequest?.quoteAttachmentId
      ? String(rows[0].purchaseRequest.quoteAttachmentId)
      : "-",
    items: items.map(item => ({
      itemName: item.itemName,
      currentSapItemCode: item.currentSapItemCode,
      originalSapItemCode: item.originalSapItemCode,
      quantity: item.quantity,
      unit: item.unit,
      unitPrice: item.unitPrice,
      subtotal: item.subtotal,
      pricesIncludeTax: rows[0].purchaseOrder.pricesIncludeTax,
      taxCode: item.taxCode,
      additionalTaxCodes: item.additionalTaxCodes as any,
      taxBreakdown: item.taxBreakdown as any,
      target: item.target,
      targetType: item.targetType,
      subProjectId: item.subProjectId,
      fixedAssetSapItemCode: item.fixedAssetSapItemCode,
      fixedAssetName: item.fixedAssetName,
    })),
  });
  const hasFrozenOfficialDocument = Boolean(
    digitalSeal && rows[0].purchaseOrder.printedDocumentContent
  );
  const hasLegacyStoredDocument = Boolean(
    isLegacyIssuedDocument && rows[0].purchaseOrder.printedDocumentContent
  );
  const printedDocumentContent =
    hasFrozenOfficialDocument || hasLegacyStoredDocument
      ? rows[0].purchaseOrder.printedDocumentContent!
      : previewDocumentContent;
  const sealStatus = digitalSeal
    ? digitalSeal.invalidatedAt || rows[0].purchaseOrder.status === "anulada"
      ? ("annulled" as const)
      : ("valid" as const)
    : null;

  const summary = summarizePurchaseOrderLines(
    items.map(item => ({
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      subtotal: item.subtotal,
      pricesIncludeTax: rows[0].purchaseOrder.pricesIncludeTax,
      taxCode: item.taxCode,
      additionalTaxCodes: item.additionalTaxCodes as any,
      taxBreakdown: item.taxBreakdown as any,
    }))
  );
  const approvalHistory = await getProcurementApprovalHistory(
    "purchase_order",
    id
  );

  return {
    ...rows[0],
    purchaseOrder: {
      ...rows[0].purchaseOrder,
      printedDocumentContent,
      printedDocumentMimeType:
        rows[0].purchaseOrder.printedDocumentMimeType ?? "application/pdf",
      printedDocumentName:
        rows[0].purchaseOrder.printedDocumentName ??
        `${rows[0].purchaseOrder.orderNumber}.pdf`,
    },
    items,
    summary,
    approvalHistory,
    digitalSeal: digitalSeal
      ? {
          sealType: digitalSeal.sealType,
          signerName: digitalSeal.signerName,
          signerRole: getBuildReqRoleLabel(digitalSeal.signerRole),
          totalAmount: digitalSeal.totalAmount,
          currency: digitalSeal.currency,
          signedAt: digitalSeal.signedAt,
          sealedAt: digitalSeal.sealedAt,
          verificationCode: digitalSeal.verificationCode,
          payloadHash: digitalSeal.payloadHash,
          officialPdfHash: digitalSeal.officialPdfHash,
          invalidatedAt: digitalSeal.invalidatedAt,
          invalidationReason: digitalSeal.invalidationReason,
        }
      : null,
    printDocument: {
      base64: printedDocumentContent,
      fileName: `${rows[0].purchaseOrder.orderNumber}.pdf`,
      mimeType: "application/pdf" as const,
      isOfficial: hasFrozenOfficialDocument,
      verificationCode: digitalSeal?.verificationCode ?? null,
      sealStatus,
    },
    contractSummary: buildPurchaseOrderContractSummary(
      rows[0].purchaseOrder,
      invoiceCountMap.get(id) ?? 0,
      billingMap
    ),
    preferredSupplierContact,
    directPurchasePaymentMethod,
    originalRequester,
    originalRequestNumbers,
    auditLogs,
  };
}

export async function submitPurchaseOrderForApproval(params: {
  id: number;
  actor: ProcurementApprovalActor;
}) {
  await getProcurementApprovalSettings();
  assertProcurementApprovalWorkflowEnabled("purchase_order");
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const purchaseOrder = await lockPurchaseOrderForUpdate(tx, params.id);
    const items = await tx
      .select()
      .from(purchaseOrderItems)
      .where(eq(purchaseOrderItems.purchaseOrderId, params.id));
    await assertPersistedPurchaseOrderApprovalReadiness(
      tx,
      purchaseOrder,
      items
    );
    const snapshot = summarizePersistedPurchaseOrder(purchaseOrder, items);
    if (!snapshot.requiresApproval) {
      throw new Error(
        "La orden no alcanza el monto mínimo y puede emitirse sin aprobación"
      );
    }

    const [updated] = await tx
      .update(purchaseOrders)
      .set({
        status: "pendiente_aprobacion",
        approvalStatus: "pendiente",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(purchaseOrders.id, params.id),
          eq(purchaseOrders.status, "borrador"),
          isNull(purchaseOrders.approvalStatus)
        )
      )
      .returning();
    if (!updated) {
      throw new Error(
        "La orden debe estar en borrador y no enviada para solicitar aprobación"
      );
    }

    await tx.insert(procurementApprovalHistory).values({
      documentType: "purchase_order",
      documentId: params.id,
      action: "submitted",
      previousStatus: null,
      newStatus: "pendiente",
      ...getApprovalActorSnapshot(params.actor),
      comment: null,
      amount: snapshot.amount,
      currency: snapshot.currency,
    });

    return {
      success: true,
      status: updated.status,
      approvalStatus: updated.approvalStatus,
      totalAmount: Number(snapshot.amount),
      currency: snapshot.currency,
    };
  });
}

type PurchaseOrderApprovalReviewParams =
  | {
      id: number;
      decision: "approve";
      comment?: string | null;
      actor: ProcurementApprovalActor;
    }
  | {
      id: number;
      decision: "reject";
      comment: string;
      rejectedItemIds: number[];
      actor: ProcurementApprovalActor;
    };

function buildPurchaseOrderApprovalItemAuditSnapshot(
  item: typeof purchaseOrderItems.$inferSelect
) {
  return JSON.stringify({
    id: item.id,
    purchaseRequestItemId: item.purchaseRequestItemId,
    materialRequestItemId: item.materialRequestItemId,
    itemName: item.itemName,
    currentSapItemCode: item.currentSapItemCode,
    originalSapItemCode: item.originalSapItemCode,
    quantity: item.quantity,
    unit: item.unit,
    unitPrice: item.unitPrice,
    subtotal: item.subtotal,
    taxCode: item.taxCode,
    additionalTaxCodes: item.additionalTaxCodes,
    taxBreakdown: item.taxBreakdown,
  });
}

async function releasePurchaseOrderApprovalItems(
  database: any,
  params: {
    purchaseOrder: typeof purchaseOrders.$inferSelect;
    rejectedItems: Array<typeof purchaseOrderItems.$inferSelect>;
    remainingItems: Array<typeof purchaseOrderItems.$inferSelect>;
    actorId: number;
    comment: string;
    deleteRejectedItems: boolean;
  }
) {
  const purchaseRequestReleaseByItemId = new Map<number, number>();
  for (const item of params.rejectedItems) {
    if (!item.purchaseRequestItemId) continue;
    purchaseRequestReleaseByItemId.set(
      item.purchaseRequestItemId,
      (purchaseRequestReleaseByItemId.get(item.purchaseRequestItemId) ?? 0) +
        parseDecimal(item.quantity)
    );
  }

  const purchaseRequestItemIds = Array.from(
    purchaseRequestReleaseByItemId.keys()
  ).sort((left, right) => left - right);
  const candidatePurchaseRequestItems = (
    purchaseRequestItemIds.length > 0
      ? await database
          .select({
            id: purchaseRequestItems.id,
            purchaseRequestId: purchaseRequestItems.purchaseRequestId,
          })
          .from(purchaseRequestItems)
          .where(inArray(purchaseRequestItems.id, purchaseRequestItemIds))
      : []
  ) as Array<{ id: number; purchaseRequestId: number }>;
  const purchaseRequestIds: number[] = Array.from(
    new Set<number>(
      candidatePurchaseRequestItems.map(
        (item: { purchaseRequestId: number }) => item.purchaseRequestId
      )
    )
  ).sort((left, right) => left - right);

  if (purchaseRequestIds.length > 0) {
    await database
      .select({ id: purchaseRequests.id })
      .from(purchaseRequests)
      .where(inArray(purchaseRequests.id, purchaseRequestIds))
      .orderBy(asc(purchaseRequests.id))
      .for("update");
  }

  const lockedPurchaseRequestItems = (
    purchaseRequestItemIds.length > 0
      ? await database
          .select()
          .from(purchaseRequestItems)
          .where(inArray(purchaseRequestItems.id, purchaseRequestItemIds))
          .orderBy(asc(purchaseRequestItems.id))
          .for("update")
      : []
  ) as Array<typeof purchaseRequestItems.$inferSelect>;
  if (lockedPurchaseRequestItems.length !== purchaseRequestItemIds.length) {
    throw new Error(
      "No se encontró uno de los ítems de SC que debe volver a pendiente"
    );
  }

  for (const sourceItem of lockedPurchaseRequestItems) {
    const quantityToRelease =
      purchaseRequestReleaseByItemId.get(sourceItem.id) ?? 0;
    const currentConvertedQuantity = parseDecimal(sourceItem.convertedQuantity);
    if (currentConvertedQuantity + 0.000001 < quantityToRelease) {
      throw new Error(
        `La cantidad convertida de ${sourceItem.itemName} no coincide con la OC`
      );
    }
    await database
      .update(purchaseRequestItems)
      .set({
        convertedQuantity: toDecimalString(
          Math.max(currentConvertedQuantity - quantityToRelease, 0)
        ),
        updatedAt: new Date(),
      })
      .where(eq(purchaseRequestItems.id, sourceItem.id));
  }

  const retainedMaterialRequestItemIds = new Set(
    params.remainingItems
      .map(item => item.materialRequestItemId)
      .filter((id): id is number => typeof id === "number")
  );
  const materialRequestItemIds = Array.from(
    new Set(
      params.rejectedItems
        .map(item => item.materialRequestItemId)
        .filter(
          (id): id is number =>
            typeof id === "number" && !retainedMaterialRequestItemIds.has(id)
        )
    )
  ).sort((left, right) => left - right);
  const candidateRequestItems = (
    materialRequestItemIds.length > 0
      ? await database
          .select({ id: requestItems.id, requestId: requestItems.requestId })
          .from(requestItems)
          .where(inArray(requestItems.id, materialRequestItemIds))
      : []
  ) as Array<{ id: number; requestId: number }>;
  const materialRequestIds: number[] = Array.from(
    new Set<number>(
      candidateRequestItems.map((item: { requestId: number }) => item.requestId)
    )
  ).sort((left, right) => left - right);

  if (materialRequestIds.length > 0) {
    await database
      .select({ id: materialRequests.id })
      .from(materialRequests)
      .where(inArray(materialRequests.id, materialRequestIds))
      .orderBy(asc(materialRequests.id))
      .for("update");
  }

  const lockedRequestItems = (
    materialRequestItemIds.length > 0
      ? await database
          .select()
          .from(requestItems)
          .where(inArray(requestItems.id, materialRequestItemIds))
          .orderBy(asc(requestItems.id))
          .for("update")
      : []
  ) as Array<typeof requestItems.$inferSelect>;
  if (lockedRequestItems.length !== materialRequestItemIds.length) {
    throw new Error(
      "No se encontró uno de los artículos de requisición que debe liberarse"
    );
  }

  const directFlows = (
    materialRequestItemIds.length > 0
      ? await database
          .select()
          .from(supplyFlowRecords)
          .where(
            and(
              eq(supplyFlowRecords.flowType, "compra_directa"),
              inArray(supplyFlowRecords.requestItemId, materialRequestItemIds)
            )
          )
          .orderBy(asc(supplyFlowRecords.id))
          .for("update")
      : []
  ) as Array<typeof supplyFlowRecords.$inferSelect>;
  const activeDirectFlowsForOrder = directFlows.filter(
    (flow: typeof supplyFlowRecords.$inferSelect) =>
      flow.purchaseOrderNumber === params.purchaseOrder.orderNumber &&
      flow.status !== "cancelado"
  );
  const releasedMaterialRequestItemIds = new Set<number>(
    activeDirectFlowsForOrder
      .map((flow: typeof supplyFlowRecords.$inferSelect) => flow.requestItemId)
      .filter((id: number | null): id is number => typeof id === "number")
  );

  if (activeDirectFlowsForOrder.length > 0) {
    await database
      .update(supplyFlowRecords)
      .set({
        status: "cancelado",
        processedById: params.actorId,
        notes: `Flujo cancelado por rechazo de la orden ${params.purchaseOrder.orderNumber}: ${params.comment}`,
        updatedAt: new Date(),
      })
      .where(
        inArray(
          supplyFlowRecords.id,
          activeDirectFlowsForOrder.map(
            (flow: typeof supplyFlowRecords.$inferSelect) => flow.id
          )
        )
      );
  }

  const affectedMaterialRequestIds = new Set<number>();
  for (const sourceItem of lockedRequestItems) {
    const hasAnotherActiveDirectFlow = directFlows.some(
      (flow: typeof supplyFlowRecords.$inferSelect) =>
        flow.requestItemId === sourceItem.id &&
        flow.purchaseOrderNumber !== params.purchaseOrder.orderNumber &&
        flow.status !== "cancelado"
    );
    const shouldReleaseItem =
      !hasAnotherActiveDirectFlow &&
      (sourceItem.assignedFlow === "compra_directa" ||
        releasedMaterialRequestItemIds.has(sourceItem.id) ||
        params.purchaseOrder.classification === "cd");
    if (!shouldReleaseItem) continue;

    await database
      .update(requestItems)
      .set({
        assignedFlow: null,
        status: "pendiente",
        updatedAt: new Date(),
      })
      .where(eq(requestItems.id, sourceItem.id));
    affectedMaterialRequestIds.add(sourceItem.requestId);
  }

  await database.insert(purchaseOrderAuditLogs).values(
    params.rejectedItems.map(item => ({
      purchaseOrderId: params.purchaseOrder.id,
      purchaseOrderItemId: item.id,
      action: params.deleteRejectedItems
        ? "approval_item_rejected"
        : "approval_order_rejected",
      field: "approval_rejection",
      oldValue: buildPurchaseOrderApprovalItemAuditSnapshot(item),
      newValue: params.deleteRejectedItems
        ? null
        : "retained_on_cancelled_order",
      changedById: params.actorId,
      note: params.comment,
    }))
  );

  if (params.deleteRejectedItems) {
    await database.delete(purchaseOrderItems).where(
      inArray(
        purchaseOrderItems.id,
        params.rejectedItems.map(item => item.id)
      )
    );
  }

  for (const purchaseRequestId of purchaseRequestIds) {
    await syncPurchaseRequestConversionStatusWithDatabase(
      database,
      purchaseRequestId
    );
  }
  for (const materialRequestId of Array.from(affectedMaterialRequestIds).sort(
    (left, right) => left - right
  )) {
    await syncMaterialRequestFulfillmentStatusWithDatabase(
      database,
      materialRequestId,
      params.actorId
    );
  }
}

export async function reviewPurchaseOrderApproval(
  params: PurchaseOrderApprovalReviewParams
) {
  await getProcurementApprovalSettings();
  assertProcurementApprovalWorkflowEnabled("purchase_order");
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const comment = params.comment?.trim() || null;
  if (params.decision === "reject" && (!comment || comment.length < 5)) {
    throw new Error("El motivo de rechazo debe tener al menos 5 caracteres");
  }
  if (params.decision === "reject" && params.rejectedItemIds.length === 0) {
    throw new Error("Seleccione al menos un ítem para rechazar");
  }
  if (
    params.decision === "reject" &&
    new Set(params.rejectedItemIds).size !== params.rejectedItemIds.length
  ) {
    throw new Error("No se puede seleccionar el mismo ítem más de una vez");
  }

  return db.transaction(async tx => {
    const purchaseOrder = await lockPurchaseOrderForUpdate(tx, params.id);
    if (
      purchaseOrder.status !== "pendiente_aprobacion" ||
      purchaseOrder.approvalStatus !== "pendiente"
    ) {
      throw new Error(
        "La orden ya no está pendiente o fue decidida por otro aprobador"
      );
    }
    const items = await tx
      .select()
      .from(purchaseOrderItems)
      .where(eq(purchaseOrderItems.purchaseOrderId, params.id))
      .orderBy(asc(purchaseOrderItems.id))
      .for("update");
    const snapshot = summarizePersistedPurchaseOrder(purchaseOrder, items);
    const [submittedSnapshot] = await tx
      .select()
      .from(procurementApprovalHistory)
      .where(
        and(
          eq(procurementApprovalHistory.documentType, "purchase_order"),
          eq(procurementApprovalHistory.documentId, params.id),
          eq(procurementApprovalHistory.action, "submitted")
        )
      )
      .orderBy(
        desc(procurementApprovalHistory.createdAt),
        desc(procurementApprovalHistory.id)
      )
      .limit(1);
    if (
      !submittedSnapshot ||
      submittedSnapshot.currency !== snapshot.currency ||
      formatApprovalSnapshotAmount(submittedSnapshot.amount) !== snapshot.amount
    ) {
      throw new Error(
        "El monto o la moneda cambió después del envío; corrija y reenvíe la orden"
      );
    }

    if (params.decision === "approve") {
      await assertPersistedPurchaseOrderApprovalReadiness(
        tx,
        purchaseOrder,
        items
      );
      if (!snapshot.requiresApproval) {
        throw new Error("La orden ya no supera el límite de aprobación");
      }
    }

    const rejectedItemIdSet =
      params.decision === "reject"
        ? new Set(params.rejectedItemIds)
        : new Set<number>();
    const rejectedItems = items.filter(item => rejectedItemIdSet.has(item.id));
    if (
      params.decision === "reject" &&
      rejectedItems.length !== rejectedItemIdSet.size
    ) {
      throw new Error(
        "Uno de los ítems seleccionados no pertenece a esta orden de compra"
      );
    }
    if (
      rejectedItems.some(
        item =>
          parseDecimal(item.receivedQuantity) > 0 || item.receiptClosed === true
      )
    ) {
      throw new Error(
        "No se puede rechazar un ítem que ya tiene recepciones registradas"
      );
    }

    const remainingItems = items.filter(
      item => !rejectedItemIdSet.has(item.id)
    );
    const isTotalRejection =
      params.decision === "reject" && remainingItems.length === 0;
    if (params.decision === "reject" && !isTotalRejection) {
      await assertPersistedPurchaseOrderApprovalReadiness(
        tx,
        purchaseOrder,
        remainingItems
      );
    }
    const approvedSnapshot =
      params.decision === "reject"
        ? isTotalRejection
          ? { amount: "0.00", currency: snapshot.currency }
          : summarizePersistedPurchaseOrder(purchaseOrder, remainingItems)
        : snapshot;

    if (params.decision === "reject") {
      await releasePurchaseOrderApprovalItems(tx, {
        purchaseOrder,
        rejectedItems,
        remainingItems: isTotalRejection ? [] : remainingItems,
        actorId: params.actor.id,
        comment: comment!,
        deleteRejectedItems: !isTotalRejection,
      });
    }

    const nextApprovalStatus =
      params.decision === "approve" || !isTotalRejection
        ? "aprobada"
        : "rechazada";
    const nextStatus =
      params.decision === "approve" || !isTotalRejection
        ? "aprobada"
        : "anulada";
    const [updated] = await tx
      .update(purchaseOrders)
      .set({
        status: nextStatus,
        approvalStatus: nextApprovalStatus,
        ...(params.decision === "reject" && !isTotalRejection
          ? {
              printedDocumentName: null,
              printedDocumentMimeType: null,
              printedDocumentContent: null,
              printedAt: null,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(purchaseOrders.id, params.id),
          eq(purchaseOrders.status, "pendiente_aprobacion"),
          eq(purchaseOrders.approvalStatus, "pendiente")
        )
      )
      .returning();
    if (!updated) {
      throw new Error(
        "La orden ya no está pendiente o fue decidida por otro aprobador"
      );
    }

    await tx.insert(procurementApprovalHistory).values({
      documentType: "purchase_order",
      documentId: params.id,
      action:
        params.decision === "approve"
          ? "approved"
          : isTotalRejection
            ? "rejected_and_cancelled"
            : "partially_approved",
      previousStatus: "pendiente",
      newStatus: nextApprovalStatus,
      ...getApprovalActorSnapshot(params.actor),
      comment:
        params.decision === "approve"
          ? comment
          : isTotalRejection
            ? `Rechazo total: ${items.length} de ${items.length} ítems devueltos a sus solicitudes. ${comment}`
            : `Aprobados ${remainingItems.length} de ${items.length} ítems; rechazados ${rejectedItems.length}. ${comment}`,
      amount: isTotalRejection ? snapshot.amount : approvedSnapshot.amount,
      currency: snapshot.currency,
    });

    return {
      success: true,
      outcome:
        params.decision === "approve"
          ? ("approved" as const)
          : isTotalRejection
            ? ("cancelled" as const)
            : ("partially_approved" as const),
      status: updated.status,
      approvalStatus: updated.approvalStatus,
      approvedItemCount:
        params.decision === "approve" ? items.length : remainingItems.length,
      rejectedItemCount: rejectedItems.length,
      totalAmount: Number(approvedSnapshot.amount),
      currency: snapshot.currency,
    };
  });
}

export async function reopenRejectedPurchaseOrder(params: {
  id: number;
  actor: ProcurementApprovalActor;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const [updated] = await tx
      .update(purchaseOrders)
      .set({
        status: "borrador",
        approvalStatus: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(purchaseOrders.id, params.id),
          eq(purchaseOrders.status, "rechazada"),
          eq(purchaseOrders.approvalStatus, "rechazada")
        )
      )
      .returning();
    if (!updated) {
      throw new Error("Solo se puede corregir una orden rechazada");
    }

    await tx.insert(procurementApprovalHistory).values({
      documentType: "purchase_order",
      documentId: params.id,
      action: "reopened",
      previousStatus: "rechazada",
      newStatus: null,
      ...getApprovalActorSnapshot(params.actor),
      comment: null,
      amount: null,
      currency: null,
    });

    return {
      success: true,
      status: updated.status,
      approvalStatus: updated.approvalStatus,
    };
  });
}

export async function issuePurchaseOrder(params: {
  id: number;
  actor: ProcurementApprovalActor;
}) {
  await getProcurementApprovalSettings();
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const purchaseOrder = await lockPurchaseOrderForUpdate(tx, params.id);
    const [existingSeal] = await tx
      .select()
      .from(purchaseOrderDigitalSeals)
      .where(eq(purchaseOrderDigitalSeals.purchaseOrderId, params.id))
      .limit(1);
    if (
      existingSeal &&
      ["emitida", "enviada", "parcialmente_recibida", "recibida"].includes(
        purchaseOrder.status
      )
    ) {
      return {
        success: true,
        alreadyIssued: true,
        status: purchaseOrder.status,
        approvalStatus: purchaseOrder.approvalStatus,
        totalAmount: Number(existingSeal.totalAmount),
        currency: existingSeal.currency,
        verificationCode: existingSeal.verificationCode,
        officialPdfHash: existingSeal.officialPdfHash,
      };
    }
    if (existingSeal) {
      throw new Error("La orden ya tiene un sello electrónico registrado");
    }

    const items = await tx
      .select()
      .from(purchaseOrderItems)
      .where(eq(purchaseOrderItems.purchaseOrderId, params.id));
    await assertPersistedPurchaseOrderApprovalReadiness(
      tx,
      purchaseOrder,
      items
    );
    const snapshot = summarizePersistedPurchaseOrder(purchaseOrder, items);
    const sealedAt = new Date();
    let signer: OfficialPurchaseOrderSigner;
    let expectedStatus: "borrador" | "aprobada";
    let nextApprovalStatus: "no_requiere" | "aprobada";

    if (
      purchaseOrder.status === "borrador" &&
      purchaseOrder.approvalStatus === null
    ) {
      if (snapshot.requiresApproval) {
        throw new Error(
          "La orden alcanza el monto mínimo y debe aprobarse antes de emitirse"
        );
      }
      const [issuedHistory] = await tx
        .insert(procurementApprovalHistory)
        .values({
          documentType: "purchase_order",
          documentId: params.id,
          action: "issued_without_approval",
          previousStatus: null,
          newStatus: "no_requiere",
          ...getApprovalActorSnapshot(params.actor),
          comment: null,
          amount: snapshot.amount,
          currency: snapshot.currency,
          createdAt: sealedAt,
        })
        .returning();
      signer = {
        approvalHistoryId: issuedHistory.id,
        sealType: "issued_without_approval",
        userId: issuedHistory.actorUserId,
        name: issuedHistory.actorName,
        role: issuedHistory.actorRole,
        signedAt: issuedHistory.createdAt,
      };
      expectedStatus = "borrador";
      nextApprovalStatus = "no_requiere";
    } else if (
      purchaseOrder.status === "aprobada" &&
      purchaseOrder.approvalStatus === "aprobada"
    ) {
      const [approvedSnapshot] = await tx
        .select()
        .from(procurementApprovalHistory)
        .where(
          and(
            eq(procurementApprovalHistory.documentType, "purchase_order"),
            eq(procurementApprovalHistory.documentId, params.id),
            inArray(
              procurementApprovalHistory.action,
              PURCHASE_ORDER_APPROVED_SNAPSHOT_ACTIONS
            )
          )
        )
        .orderBy(
          desc(procurementApprovalHistory.createdAt),
          desc(procurementApprovalHistory.id)
        )
        .limit(1);
      if (
        !approvedSnapshot ||
        approvedSnapshot.currency !== snapshot.currency ||
        formatApprovalSnapshotAmount(approvedSnapshot.amount) !==
          snapshot.amount
      ) {
        throw new Error(
          "El monto o la moneda no coincide con el snapshot aprobado"
        );
      }
      signer = {
        approvalHistoryId: approvedSnapshot.id,
        sealType: "approval",
        userId: approvedSnapshot.actorUserId,
        name: approvedSnapshot.actorName,
        role: approvedSnapshot.actorRole,
        signedAt: approvedSnapshot.createdAt,
      };
      expectedStatus = "aprobada";
      nextApprovalStatus = "aprobada";
    } else {
      throw new Error(
        "La orden debe estar en borrador sin aprobación o aprobada para emitirse"
      );
    }

    const officialDocument = await buildOfficialPurchaseOrderDocument(
      tx,
      purchaseOrder,
      signer,
      sealedAt
    );
    const approvalCondition =
      expectedStatus === "borrador"
        ? isNull(purchaseOrders.approvalStatus)
        : eq(purchaseOrders.approvalStatus, "aprobada");
    const [updated] = await tx
      .update(purchaseOrders)
      .set({
        status: "emitida",
        approvalStatus: nextApprovalStatus,
        printedDocumentName: `${purchaseOrder.orderNumber}.pdf`,
        printedDocumentMimeType: "application/pdf",
        printedDocumentContent: officialDocument.base64,
        printedAt: sealedAt,
        issuedAt: sealedAt,
        emailStatus: "pendiente",
        emailedAt: null,
        emailError: null,
        updatedAt: sealedAt,
      })
      .where(
        and(
          eq(purchaseOrders.id, params.id),
          eq(purchaseOrders.status, expectedStatus),
          approvalCondition
        )
      )
      .returning();
    if (!updated) {
      throw new Error("La orden cambió mientras se intentaba emitir");
    }

    await tx.insert(purchaseOrderDigitalSeals).values({
      purchaseOrderId: params.id,
      approvalHistoryId: signer.approvalHistoryId,
      sealType: signer.sealType,
      signerUserId: signer.userId,
      signerName: signer.name,
      signerRole: signer.role,
      totalAmount: snapshot.amount,
      currency: snapshot.currency,
      signedAt: signer.signedAt,
      sealedAt,
      verificationTokenHash: officialDocument.verificationTokenHash,
      verificationCode: officialDocument.verificationCode,
      payloadHash: officialDocument.payloadHash,
      officialPdfHash: officialDocument.officialPdfHash,
    });

    if (signer.sealType === "approval") {
      await tx.insert(procurementApprovalHistory).values({
        documentType: "purchase_order",
        documentId: params.id,
        action: "issued",
        previousStatus: "aprobada",
        newStatus: "aprobada",
        ...getApprovalActorSnapshot(params.actor),
        comment: null,
        amount: snapshot.amount,
        currency: snapshot.currency,
        createdAt: sealedAt,
      });
    }

    return {
      success: true,
      alreadyIssued: false,
      status: updated.status,
      approvalStatus: updated.approvalStatus,
      totalAmount: Number(snapshot.amount),
      currency: snapshot.currency,
      verificationCode: officialDocument.verificationCode,
      officialPdfHash: officialDocument.officialPdfHash,
    };
  });
}

export async function updatePurchaseOrder(
  id: number,
  data: Partial<InsertPurchaseOrder>,
  options?: { requireDraft?: boolean }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const nextData: Partial<InsertPurchaseOrder> = {
    ...data,
    updatedAt: new Date(),
  };

  if (data.supplierId !== undefined) {
    const [current] = await db
      .select({
        projectId: purchaseOrders.projectId,
      })
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, id))
      .limit(1);

    const preferredSupplierContact = await getPreferredSupplierSalesContact({
      supplierId: data.supplierId,
      projectId: current?.projectId,
    });

    Object.assign(
      nextData,
      buildSupplierContactSnapshot(preferredSupplierContact)
    );
  }

  if (data.supplierContactId !== undefined) {
    const selectedSupplierContact = data.supplierContactId
      ? await getSupplierContactById(data.supplierContactId)
      : null;
    Object.assign(
      nextData,
      buildSupplierContactSnapshot(selectedSupplierContact)
    );
  }

  if (options?.requireDraft) {
    await db.transaction(async tx => {
      const purchaseOrder = await lockPurchaseOrderForUpdate(tx, id);
      assertDraftPurchaseOrderState(purchaseOrder);
      const [updated] = await tx
        .update(purchaseOrders)
        .set(nextData)
        .where(
          and(
            eq(purchaseOrders.id, id),
            eq(purchaseOrders.status, "borrador"),
            isNull(purchaseOrders.approvalStatus)
          )
        )
        .returning({ id: purchaseOrders.id });
      if (!updated) {
        throw new Error("La orden cambió de estado y ya no puede modificarse");
      }
    });
  } else {
    await db
      .update(purchaseOrders)
      .set(nextData)
      .where(eq(purchaseOrders.id, id));
  }
  return { success: true };
}

export async function cancelPurchaseOrder(id: number, actorId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const purchaseOrder = await lockPurchaseOrderForUpdate(tx, id);
    if (
      ![null, "no_requiere"].includes(purchaseOrder.approvalStatus) ||
      [
        "anulada",
        "pendiente_aprobacion",
        "aprobada",
        "rechazada",
        "recibida",
      ].includes(purchaseOrder.status)
    ) {
      throw new Error(
        "La orden de compra no permite esta operación en su estado actual"
      );
    }

    const items = await tx
      .select({ receivedQuantity: purchaseOrderItems.receivedQuantity })
      .from(purchaseOrderItems)
      .where(eq(purchaseOrderItems.purchaseOrderId, id));
    if (items.some(item => Number(item.receivedQuantity ?? 0) > 0)) {
      throw new Error(
        "No se puede cancelar una orden que ya tiene recepciones registradas"
      );
    }
    const { assertPurchaseOrderCanBeCancelledWithAdvances } = await import(
      "./purchaseOrderAdvances"
    );
    await assertPurchaseOrderCanBeCancelledWithAdvances(tx, id, actorId);

    const approvalCondition =
      purchaseOrder.approvalStatus === null
        ? isNull(purchaseOrders.approvalStatus)
        : eq(purchaseOrders.approvalStatus, purchaseOrder.approvalStatus);
    const [updated] = await tx
      .update(purchaseOrders)
      .set({
        status: "anulada",
        emailStatus: "pendiente",
        emailedAt: null,
        emailError: "Orden anulada manualmente",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(purchaseOrders.id, id),
          eq(purchaseOrders.status, purchaseOrder.status),
          approvalCondition
        )
      )
      .returning({ id: purchaseOrders.id });
    if (!updated)
      throw new Error("La orden cambió mientras se intentaba anular");

    await tx
      .update(purchaseOrderDigitalSeals)
      .set({
        invalidatedAt: new Date(),
        invalidatedByUserId: actorId,
        invalidationReason: "Orden de compra anulada manualmente",
      })
      .where(
        and(
          eq(purchaseOrderDigitalSeals.purchaseOrderId, id),
          isNull(purchaseOrderDigitalSeals.invalidatedAt)
        )
      );

    return { success: true };
  });
}

export async function verifyPurchaseOrderDigitalSeal(token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
  const db = await getDb();
  if (!db) return undefined;

  const [row] = await db
    .select({
      orderNumber: purchaseOrders.orderNumber,
      orderStatus: purchaseOrders.status,
      seal: purchaseOrderDigitalSeals,
    })
    .from(purchaseOrderDigitalSeals)
    .innerJoin(
      purchaseOrders,
      eq(purchaseOrderDigitalSeals.purchaseOrderId, purchaseOrders.id)
    )
    .where(
      eq(purchaseOrderDigitalSeals.verificationTokenHash, sha256Hex(token))
    )
    .limit(1);
  if (!row) return undefined;

  return {
    status:
      row.seal.invalidatedAt || row.orderStatus === "anulada"
        ? ("annulled" as const)
        : ("valid" as const),
    orderNumber: row.orderNumber,
    totalAmount: Number(row.seal.totalAmount),
    currency: row.seal.currency,
    signerName: row.seal.signerName,
    signerRole: getBuildReqRoleLabel(row.seal.signerRole),
    signedAt: row.seal.signedAt,
    sealedAt: row.seal.sealedAt,
    sealType: row.seal.sealType,
    verificationCode: row.seal.verificationCode,
    officialPdfHash: row.seal.officialPdfHash,
  };
}

export async function updatePurchaseOrderItem(
  id: number,
  data: Partial<InsertPurchaseOrderItem>,
  options?: { requireDraft?: boolean }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  if (options?.requireDraft) {
    await db.transaction(async tx => {
      const [item] = await tx
        .select({ purchaseOrderId: purchaseOrderItems.purchaseOrderId })
        .from(purchaseOrderItems)
        .where(eq(purchaseOrderItems.id, id))
        .limit(1);
      if (!item) throw new Error("Item de OC no encontrado");

      const purchaseOrder = await lockPurchaseOrderForUpdate(
        tx,
        item.purchaseOrderId
      );
      assertDraftPurchaseOrderState(purchaseOrder);
      const [updated] = await tx
        .update(purchaseOrderItems)
        .set({ ...data, updatedAt: new Date() })
        .where(
          and(
            eq(purchaseOrderItems.id, id),
            eq(purchaseOrderItems.purchaseOrderId, item.purchaseOrderId)
          )
        )
        .returning({ id: purchaseOrderItems.id });
      if (!updated) throw new Error("Item de OC no encontrado");
    });
  } else {
    await db
      .update(purchaseOrderItems)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(purchaseOrderItems.id, id));
  }
  return { success: true };
}

export async function updateDraftPurchaseRequest(params: {
  id: number;
  data: Partial<InsertPurchaseRequest>;
  itemUpdates?: Array<{
    id: number;
    data: Partial<InsertPurchaseRequestItem>;
  }>;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    await normalizePurchaseRequestDraftForDisabledApprovals(tx, params.id);
    const [updatedRequest] = await tx
      .update(purchaseRequests)
      .set({ ...params.data, updatedAt: new Date() })
      .where(
        and(
          eq(purchaseRequests.id, params.id),
          eq(purchaseRequests.status, "pendiente"),
          isNull(purchaseRequests.approvalStatus)
        )
      )
      .returning({ id: purchaseRequests.id });

    if (!updatedRequest) {
      throw new Error(
        "La solicitud cambió de estado y ya no puede modificarse"
      );
    }

    for (const itemUpdate of params.itemUpdates ?? []) {
      const [updatedItem] = await tx
        .update(purchaseRequestItems)
        .set({ ...itemUpdate.data, updatedAt: new Date() })
        .where(
          and(
            eq(purchaseRequestItems.id, itemUpdate.id),
            eq(purchaseRequestItems.purchaseRequestId, params.id)
          )
        )
        .returning({ id: purchaseRequestItems.id });

      if (!updatedItem) {
        throw new Error(
          "Uno de los ítems ya no pertenece a la solicitud de compra"
        );
      }
    }

    return { success: true };
  });
}

export async function updatePurchaseOrderPricesIncludeTax(params: {
  purchaseOrderId: number;
  pricesIncludeTax: boolean;
  changedById: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const purchaseOrder = await lockPurchaseOrderForUpdate(
      tx,
      params.purchaseOrderId
    );
    assertDraftPurchaseOrderState(purchaseOrder);

    const items = await tx
      .select()
      .from(purchaseOrderItems)
      .where(eq(purchaseOrderItems.purchaseOrderId, params.purchaseOrderId));
    const [existingReceipt] = await tx
      .select({ id: receipts.id })
      .from(receipts)
      .where(
        and(
          eq(receipts.sourceType, "purchase_order"),
          eq(receipts.sourceId, params.purchaseOrderId)
        )
      )
      .limit(1);
    if (
      existingReceipt ||
      items.some(
        item =>
          Number(item.receivedQuantity ?? 0) > 0 || item.receiptClosed === true
      )
    ) {
      throw new Error(
        "No se puede cambiar el tipo de precio porque la OC ya tiene recepciones"
      );
    }

    if (purchaseOrder.pricesIncludeTax === params.pricesIncludeTax) {
      return { success: true };
    }

    for (const item of items) {
      const amounts = calculatePurchaseOrderLineAmounts({
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        pricesIncludeTax: params.pricesIncludeTax,
        taxCode: item.taxCode,
        additionalTaxCodes: item.additionalTaxCodes as any,
        taxBreakdown: item.taxBreakdown as any,
      });
      await tx
        .update(purchaseOrderItems)
        .set({
          subtotal: toMoneyString4(amounts.subtotal),
          taxBreakdown: amounts.taxBreakdown,
          updatedAt: new Date(),
        })
        .where(eq(purchaseOrderItems.id, item.id));
    }

    await tx
      .update(purchaseOrders)
      .set({
        pricesIncludeTax: params.pricesIncludeTax,
        printedDocumentName: null,
        printedDocumentMimeType: null,
        printedDocumentContent: null,
        printedAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(purchaseOrders.id, params.purchaseOrderId),
          eq(purchaseOrders.status, "borrador"),
          isNull(purchaseOrders.approvalStatus)
        )
      );

    await tx.insert(purchaseOrderAuditLogs).values({
      purchaseOrderId: params.purchaseOrderId,
      purchaseOrderItemId: null,
      action: "actualizar_tipo_precio",
      field: "pricesIncludeTax",
      oldValue: String(purchaseOrder.pricesIncludeTax),
      newValue: String(params.pricesIncludeTax),
      changedById: params.changedById,
      note: params.pricesIncludeTax
        ? "Los precios digitados incluyen impuesto"
        : "Los precios digitados no incluyen impuesto",
    });

    return { success: true };
  });
}

export async function createPurchaseOrderAuditLog(
  data: InsertPurchaseOrderAuditLog
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const [created] = await db
    .insert(purchaseOrderAuditLogs)
    .values(data)
    .returning({ id: purchaseOrderAuditLogs.id });
  return created;
}

export async function getPurchaseOrderBillingAuthorization(id: number) {
  const client = await getDb();
  if (!client) throw new Error("DB not available");
  return purchaseOrderBilling.getPurchaseOrderBillingHistory(client, id);
}

export async function authorizePurchaseOrderBilling(
  actor: purchaseOrderBilling.BillingActor,
  input: Parameters<typeof purchaseOrderBilling.grantPurchaseOrderBilling>[2]
) {
  const client = await getDb();
  if (!client) throw new Error("DB not available");
  return client.transaction(tx => purchaseOrderBilling.grantPurchaseOrderBilling(tx, actor, input));
}

export async function revokePurchaseOrderBillingAuthorization(
  actor: purchaseOrderBilling.BillingActor,
  input: Parameters<typeof purchaseOrderBilling.revokePurchaseOrderBilling>[2]
) {
  const client = await getDb();
  if (!client) throw new Error("DB not available");
  return client.transaction(tx => purchaseOrderBilling.revokePurchaseOrderBilling(tx, actor, input));
}

export async function createPurchaseOrderBillingSupportAttachment(data: InsertAttachment, actor: purchaseOrderBilling.BillingActor) {
  const client = await getDb();
  if (!client) throw new Error("DB not available");
  return client.transaction(tx => purchaseOrderBilling.createPurchaseOrderBillingSupportAttachment(tx, data, actor));
}

export async function updatePurchaseOrderContractTerms(params: {
  purchaseOrderId: number;
  changedById: number;
  appliesContract: boolean;
  contractPaymentFrequency?: InsertPurchaseOrder["contractPaymentFrequency"];
  contractFirstPaymentDate?: Date | null;
  contractEndDate?: Date | null;
  note?: string | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const current = await lockPurchaseOrderForUpdate(
      tx,
      params.purchaseOrderId
    );
    assertDraftPurchaseOrderState(current);

    const nextData: Partial<InsertPurchaseOrder> = {
      appliesContract: params.appliesContract,
      contractPaymentFrequency: params.appliesContract
        ? (params.contractPaymentFrequency ?? null)
        : null,
      contractFirstPaymentDate: params.appliesContract
        ? (params.contractFirstPaymentDate ?? null)
        : null,
      contractEndDate: params.appliesContract
        ? (params.contractEndDate ?? null)
        : null,
      updatedAt: new Date(),
    };
    if (
      String(current.contractEndDate ?? "") !==
      String(nextData.contractEndDate ?? "")
    ) {
      nextData.contractExpiryNotifiedAt = null;
    }

    await tx
      .update(purchaseOrders)
      .set(nextData)
      .where(
        and(
          eq(purchaseOrders.id, params.purchaseOrderId),
          eq(purchaseOrders.status, "borrador"),
          isNull(purchaseOrders.approvalStatus)
        )
      );

    const auditFields: Array<keyof typeof nextData> = [
      "appliesContract",
      "contractPaymentFrequency",
      "contractFirstPaymentDate",
      "contractEndDate",
    ];
    const logs = auditFields
      .filter(
        field =>
          String((current as any)[field] ?? "") !==
          String((nextData as any)[field] ?? "")
      )
      .map(field => ({
        purchaseOrderId: params.purchaseOrderId,
        purchaseOrderItemId: null,
        action: "actualizar_contrato",
        field,
        oldValue: formatAuditValue((current as any)[field]),
        newValue: formatAuditValue((nextData as any)[field]),
        changedById: params.changedById,
        note: params.note?.trim() || null,
      }));

    if (logs.length > 0) {
      await tx.insert(purchaseOrderAuditLogs).values(logs);
    }

    return { success: true };
  });
}

function formatAuditValue(value: unknown) {
  if (value instanceof Date) return value.toISOString();
  if (value === null || value === undefined) return null;
  return String(value);
}

export async function syncPurchaseOrderReceiptStatus(purchaseOrderId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [purchaseOrder] = await db
    .select()
    .from(purchaseOrders)
    .where(eq(purchaseOrders.id, purchaseOrderId))
    .limit(1);

  const items = await db
    .select()
    .from(purchaseOrderItems)
    .where(eq(purchaseOrderItems.purchaseOrderId, purchaseOrderId));

  const invoiceCountMap = await getPurchaseOrderInvoiceCountMap([
    purchaseOrderId,
  ]);
  const nextStatus = purchaseOrder?.appliesContract
    ? invoiceCountMap.get(purchaseOrderId)
      ? ("parcialmente_recibida" as const)
      : ("emitida" as const)
    : getPurchaseOrderReceiptStatus(items);

  await updatePurchaseOrder(purchaseOrderId, {
    status: nextStatus,
  });

  return nextStatus;
}

export async function getPurchaseOrderItemById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const rows = await db
    .select({
      item: purchaseOrderItems,
      purchaseOrder: purchaseOrders,
    })
    .from(purchaseOrderItems)
    .leftJoin(
      purchaseOrders,
      eq(purchaseOrderItems.purchaseOrderId, purchaseOrders.id)
    )
    .where(eq(purchaseOrderItems.id, id))
    .limit(1);

  return rows[0];
}

export async function listPurchaseOrderLineSources(purchaseOrderId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db
    .select({
      materialRequestItemId: purchaseOrderItems.materialRequestItemId,
      originalSapItemCode: purchaseOrderItems.originalSapItemCode,
      currentSapItemCode: purchaseOrderItems.currentSapItemCode,
    })
    .from(purchaseOrderItems)
    .where(eq(purchaseOrderItems.purchaseOrderId, purchaseOrderId));
}

export async function findOrderForConvertedRequestItem(
  purchaseRequestItemId: number,
  preferredOrderId: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const [order] = await db
    .select({ orderNumber: purchaseOrders.orderNumber })
    .from(purchaseOrderItems)
    .innerJoin(
      purchaseOrders,
      eq(purchaseOrders.id, purchaseOrderItems.purchaseOrderId)
    )
    .where(
      and(
        eq(purchaseOrderItems.purchaseRequestItemId, purchaseRequestItemId),
        sql`${purchaseOrders.status} <> 'anulada'`
      )
    )
    .orderBy(
      desc(eq(purchaseOrders.id, preferredOrderId)),
      asc(purchaseOrders.id)
    )
    .limit(1);
  return order;
}

export async function countPurchaseOrderItems(purchaseOrderId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [result] = await db
    .select({ count: count() })
    .from(purchaseOrderItems)
    .where(eq(purchaseOrderItems.purchaseOrderId, purchaseOrderId));

  return result?.count ?? 0;
}

export async function deletePurchaseOrderItem(
  id: number,
  options?: { requireDraft?: boolean }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  if (options?.requireDraft) {
    await db.transaction(async tx => {
      const [item] = await tx
        .select({ purchaseOrderId: purchaseOrderItems.purchaseOrderId })
        .from(purchaseOrderItems)
        .where(eq(purchaseOrderItems.id, id))
        .limit(1);
      if (!item) throw new Error("Item de OC no encontrado");

      const purchaseOrder = await lockPurchaseOrderForUpdate(
        tx,
        item.purchaseOrderId
      );
      assertDraftPurchaseOrderState(purchaseOrder);
      const [deleted] = await tx
        .delete(purchaseOrderItems)
        .where(
          and(
            eq(purchaseOrderItems.id, id),
            eq(purchaseOrderItems.purchaseOrderId, item.purchaseOrderId)
          )
        )
        .returning({ id: purchaseOrderItems.id });
      if (!deleted) throw new Error("Item de OC no encontrado");
    });
  } else {
    await db.delete(purchaseOrderItems).where(eq(purchaseOrderItems.id, id));
  }
  return { success: true };
}

export async function sendPurchaseOrderEmail(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const detail = await getPurchaseOrderById(id);
  if (!detail) throw new Error("Orden de compra no encontrada");
  if (detail.purchaseOrder.approvalStatus === "aprobada") {
    throw new Error(
      "Una OC que pasó por aprobación no permite operaciones posteriores a la emisión"
    );
  }
  if (!["emitida", "enviada"].includes(detail.purchaseOrder.status)) {
    throw new Error("Solo se puede enviar por correo una orden ya emitida");
  }

  const supplierEmail =
    detail.purchaseOrder.supplierEmail ?? detail.supplier?.email ?? null;

  if (!supplierEmail) {
    await updatePurchaseOrder(id, {
      emailStatus: "fallido",
      emailError: "Proveedor sin correo configurado",
    });
    return {
      success: false,
      emailData: buildEmailPreview({
        to: null,
        subject: `Orden de Compra ${detail.purchaseOrder.orderNumber}`,
        lines: [
          "Proveedor sin correo configurado.",
          `Orden: ${detail.purchaseOrder.orderNumber}`,
        ],
      }),
    };
  }

  await updatePurchaseOrder(id, {
    emailStatus: "enviado",
    emailedAt: new Date(),
    status: "enviada",
    emailError: null,
  });

  return {
    success: true,
    emailData: buildEmailPreview({
      to: supplierEmail,
      subject: `Orden de Compra ${detail.purchaseOrder.orderNumber}`,
      lines: [
        `Estimado proveedor ${detail.supplier?.name ?? ""}`.trim(),
        "",
        `Adjuntamos la Orden de Compra ${detail.purchaseOrder.orderNumber}.`,
        `Proyecto: ${detail.project?.code ?? ""} ${detail.project?.name ?? ""}`.trim(),
        `Fecha necesaria: ${formatDateLabel(detail.purchaseOrder.neededBy)}`,
        `Total OC: ${formatPurchaseOrderCurrency(
          detail.summary?.total ?? 0,
          detail.purchaseOrder.currency
        )}`,
        "",
        "Saludos,",
        "Equipo BuildReq",
      ],
    }),
  };
}

export async function createTransferRequest(
  data: Omit<InsertTransferRequest, "requestNumber">,
  items: Omit<InsertTransferRequestItem, "transferRequestId">[]
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${"buildreq:transferRequests:requestNumber"}, 0))`
    );

    const requestNumber = await generateTransferRequestNumberWithClient(
      tx,
      data.projectId
    );
    const [created] = await tx
      .insert(transferRequests)
      .values({ ...data, requestNumber })
      .returning({ id: transferRequests.id });

    if (items.length > 0) {
      await tx.insert(transferRequestItems).values(
        items.map(item => ({
          ...item,
          transferRequestId: created.id,
        }))
      );
    }

    return { id: created.id, requestNumber };
  });
}

export async function listTransferRequests(filters?: {
  ids?: number[];
  projectId?: number;
  projectIds?: number[];
  status?: string;
}) {
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  if (filters?.ids)
    conditions.push(
      filters.ids.length > 0
        ? inArray(transferRequests.id, filters.ids)
        : sql`false`
    );
  if (filters?.projectId)
    conditions.push(eq(transferRequests.projectId, filters.projectId));
  if (filters?.projectIds) {
    if (filters.projectIds.length === 0) {
      conditions.push(sql`1 = 0`);
    } else {
      conditions.push(
        or(
          inArray(transferRequests.projectId, filters.projectIds),
          inArray(transferRequests.destinationProjectId, filters.projectIds)
        )!
      );
    }
  }
  if (filters?.status)
    conditions.push(eq(transferRequests.status, filters.status as any));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  return db
    .select({
      transferRequest: transferRequests,
      project: projects,
      materialRequest: materialRequests,
    })
    .from(transferRequests)
    .leftJoin(projects, eq(transferRequests.projectId, projects.id))
    .leftJoin(
      materialRequests,
      eq(transferRequests.materialRequestId, materialRequests.id)
    )
    .where(where)
    .orderBy(desc(transferRequests.createdAt), desc(transferRequests.id));
}

export async function getTransferRequestById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db
    .select({
      transferRequest: transferRequests,
      project: projects,
      materialRequest: materialRequests,
    })
    .from(transferRequests)
    .leftJoin(projects, eq(transferRequests.projectId, projects.id))
    .leftJoin(
      materialRequests,
      eq(transferRequests.materialRequestId, materialRequests.id)
    )
    .where(eq(transferRequests.id, id))
    .limit(1);
  if (!rows[0]) return undefined;
  const items = await db
    .select()
    .from(transferRequestItems)
    .where(eq(transferRequestItems.transferRequestId, id))
    .orderBy(asc(transferRequestItems.id));

  const sourceWarehouseIds = Array.from(
    new Set(
      items
        .map(item => item.sourceWarehouseId)
        .filter((value): value is number => typeof value === "number")
    )
  );
  const sourceWarehouseRows =
    sourceWarehouseIds.length > 0
      ? await db
          .select()
          .from(warehouses)
          .where(inArray(warehouses.id, sourceWarehouseIds))
      : [];
  const sourceWarehouseById = new Map(
    sourceWarehouseRows.map(warehouse => [warehouse.id, warehouse])
  );
  const stockConditions = items
    .filter(item => typeof item.sourceWarehouseId === "number")
    .map(item => {
      const identityCondition = item.sapItemCode?.trim()
        ? eq(inventoryItems.sapItemCode, item.sapItemCode.trim())
        : sql`lower(${inventoryItems.name}) = lower(${item.itemName})`;
      const projectCondition =
        typeof item.sourceProjectId === "number"
          ? eq(inventoryItems.projectId, item.sourceProjectId)
          : isNull(inventoryItems.projectId);
      const storageLocation = normalizeInventoryStorageLocation(
        item.sourceStorageLocation
      );
      const storageCondition = storageLocation
        ? sql`lower(trim(coalesce(${inventoryItems.storageLocation}, ''))) = lower(${storageLocation})`
        : sql`nullif(trim(coalesce(${inventoryItems.storageLocation}, '')), '') is null`;
      return and(
        identityCondition,
        projectCondition,
        eq(inventoryItems.warehouseId, item.sourceWarehouseId!),
        storageCondition
      )!;
    });
  const originStockRows =
    stockConditions.length > 0
      ? await db
          .select({
            sapItemCode: inventoryItems.sapItemCode,
            itemName: inventoryItems.name,
            projectId: inventoryItems.projectId,
            warehouseId: inventoryItems.warehouseId,
            storageLocation: inventoryItems.storageLocation,
            currentStock: inventoryItems.currentStock,
          })
          .from(inventoryItems)
          .where(or(...stockConditions))
      : [];

  const enrichedItems = items.map(item => {
    const sourceWarehouse = item.sourceWarehouseId
      ? sourceWarehouseById.get(item.sourceWarehouseId)
      : undefined;
    const normalizedStorageLocation = normalizeInventoryStorageLocation(
      item.sourceStorageLocation
    );
    const currentOriginStock = item.sourceWarehouseId
      ? originStockRows
          .filter(
            row =>
              row.warehouseId === item.sourceWarehouseId &&
              row.projectId === (item.sourceProjectId ?? null) &&
              normalizeInventoryStorageLocation(row.storageLocation) ===
                normalizedStorageLocation &&
              (item.sapItemCode?.trim()
                ? row.sapItemCode === item.sapItemCode.trim()
                : row.itemName.toLowerCase() === item.itemName.toLowerCase())
          )
          .reduce((sum, row) => sum + parseDecimal(row.currentStock), 0)
      : 0;
    const openQuantity = getTransferOpenQuantity(item);
    const stockAfterTransfer = currentOriginStock - openQuantity;

    return {
      ...item,
      sourceWarehouse: sourceWarehouse ?? null,
      originStockQuantity: toDecimalString(currentOriginStock),
      stockAfterTransfer: toDecimalString(stockAfterTransfer),
    };
  });

  const destinationProject =
    rows[0].transferRequest.destinationType === "proyecto" &&
    rows[0].transferRequest.destinationProjectId
      ? await getProjectById(rows[0].transferRequest.destinationProjectId)
      : null;
  const reverseLogisticDestinationWarehouse = rows[0].transferRequest
    .reverseLogisticId
    ? ((await getReverseLogisticById(rows[0].transferRequest.reverseLogisticId))
        ?.destinationWarehouse ?? null)
    : null;
  const selectedDestinationWarehouse = rows[0].transferRequest
    .destinationWarehouseId
    ? ((await getWarehouseById(
        rows[0].transferRequest.destinationWarehouseId
      )) ?? null)
    : null;

  return {
    ...rows[0],
    destinationProject,
    destinationWarehouse:
      reverseLogisticDestinationWarehouse ??
      selectedDestinationWarehouse ??
      null,
    items: enrichedItems,
  };
}

export async function updateTransferRequest(
  id: number,
  data: Partial<InsertTransferRequest>,
  options?: { requirePending?: boolean }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  if (options?.requirePending) {
    const updated = await db
      .update(transferRequests)
      .set({ ...data, updatedAt: new Date() })
      .where(
        and(
          eq(transferRequests.id, id),
          eq(transferRequests.status, "pendiente")
        )
      )
      .returning({ id: transferRequests.id });
    if (updated.length === 0) {
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "La solicitud ya cambió de estado. Actualice antes de cambiar su destino",
      });
    }
    return { success: true };
  }
  await db
    .update(transferRequests)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(transferRequests.id, id));
  return { success: true };
}

type TransferStockValidationEntry = {
  item: {
    sapItemCode?: string | null;
    itemName: string;
  };
  transferQuantity: number;
  sourceProjectId: number | null;
  sourceWarehouseId: number | null;
  sourceStorageLocation: string | null;
};

type TransferStockLookupParams = {
  sapItemCode?: string | null;
  itemName: string;
  projectId: number | null;
  warehouseId: number | null;
  storageLocation: string | null;
};

export async function assertAggregatedTransferStockAvailability(
  entries: TransferStockValidationEntry[],
  lookupAvailableQuantity: (
    params: TransferStockLookupParams
  ) => Promise<number> = async params =>
    parseDecimal(await getStockByItem(params))
) {
  const stockGroups = new Map<
    string,
    TransferStockLookupParams & {
      requestedQuantity: number;
    }
  >();

  for (const entry of entries) {
    if (entry.transferQuantity <= 0) continue;

    const sapItemCode = entry.item.sapItemCode?.trim() || null;
    const itemName = entry.item.itemName.trim();
    const storageLocation = normalizeInventoryStorageLocation(
      entry.sourceStorageLocation
    );
    const identityKey = sapItemCode
      ? ["sap", sapItemCode.toLowerCase()]
      : ["name", itemName.toLowerCase()];
    const key = JSON.stringify([
      ...identityKey,
      entry.sourceProjectId,
      entry.sourceWarehouseId,
      storageLocation?.toLowerCase() ?? null,
    ]);
    const current = stockGroups.get(key) ?? {
      sapItemCode,
      itemName,
      projectId: entry.sourceProjectId,
      warehouseId: entry.sourceWarehouseId,
      storageLocation,
      requestedQuantity: 0,
    };
    current.requestedQuantity += entry.transferQuantity;
    stockGroups.set(key, current);
  }

  await Promise.all(
    Array.from(stockGroups.values()).map(async group => {
      const availableQuantity = await lookupAvailableQuantity(group);
      if (availableQuantity + 0.0001 >= group.requestedQuantity) return;

      throw new Error(
        "Stock insuficiente para " +
          group.itemName +
          " en " +
          (group.storageLocation ?? "Sin ubicación") +
          ". Disponible: " +
          toDecimalString(availableQuantity) +
          ", solicitado total: " +
          toDecimalString(group.requestedQuantity) +
          "."
      );
    })
  );
}

export async function createTransferFromRequest(
  transferRequestId: number,
  confirmedById: number,
  itemQuantities?: Array<{
    transferRequestItemId: number;
    quantity: string | number;
    sourceProjectId?: number | null;
    sourceWarehouseId?: number | null;
    sourceStorageLocation?: string | null;
  }>,
  options?: { relocationReason?: string }
): Promise<{
  id: number;
  transferNumber: string;
  guideNumber: string;
  sapCorrelative: string;
}> {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  if (!databaseTransactionScope.getStore()) {
    return db.transaction(transactionDb =>
      databaseTransactionScope.run(transactionDb as any, async () => {
        await transactionDb
          .select({ id: transferRequests.id })
          .from(transferRequests)
          .where(eq(transferRequests.id, transferRequestId))
          .for("update");
        return createTransferFromRequest(
          transferRequestId,
          confirmedById,
          itemQuantities,
          options
        );
      })
    );
  }
  const detail = await getTransferRequestById(transferRequestId);
  if (!detail) throw new Error("Solicitud de traslado no encontrada");
  if (detail.transferRequest.status !== "pendiente") {
    throw new TransferConversionValidationError(
      "Solo se puede convertir una solicitud de traslado pendiente"
    );
  }

  assertValidTransferConversionDestination({
    destinationType: detail.transferRequest.destinationType,
    destinationProjectId: detail.transferRequest.destinationProjectId,
    destinationWarehouseId: detail.transferRequest.destinationWarehouseId,
    fallbackSourceProjectId: detail.transferRequest.projectId,
    items: [],
  });

  if (
    detail.transferRequest.destinationType === "proyecto" &&
    detail.transferRequest.destinationProjectId &&
    detail.transferRequest.destinationWarehouseId
  ) {
    const destinationWarehouses = await listProjectWarehouses(
      detail.transferRequest.destinationProjectId,
      { isActive: true }
    );
    const destinationWarehouseIsAssigned = destinationWarehouses.some(
      warehouse =>
        Number(warehouse.id) ===
        Number(detail.transferRequest.destinationWarehouseId)
    );
    if (!destinationWarehouseIsAssigned) {
      throw new TransferConversionValidationError(
        "El almacén destino seleccionado ya no está activo o asignado al proyecto destino"
      );
    }
  }

  const quantityByItemId = new Map<number, number>();
  const sourceByItemId = new Map<
    number,
    {
      sourceProjectId?: number | null;
      sourceWarehouseId?: number | null;
      sourceStorageLocation?: string | null;
    }
  >();
  for (const item of itemQuantities ?? []) {
    quantityByItemId.set(
      item.transferRequestItemId,
      parseDecimal(item.quantity)
    );
    sourceByItemId.set(item.transferRequestItemId, {
      sourceProjectId: item.sourceProjectId ?? null,
      sourceWarehouseId: item.sourceWarehouseId ?? null,
      sourceStorageLocation: normalizeInventoryStorageLocation(
        item.sourceStorageLocation
      ),
    });
  }

  const requestedItems = detail.items || [];
  const transferItems = await Promise.all(
    requestedItems.map(async item => {
      const requestedQuantity = parseDecimal(item.quantity);
      const transferQuantity = itemQuantities
        ? (quantityByItemId.get(item.id) ?? 0)
        : requestedQuantity;
      const pendingQuantity = Math.max(requestedQuantity - transferQuantity, 0);
      const selectedSource = sourceByItemId.get(item.id);
      const sourceProjectId = selectedSource
        ? (selectedSource.sourceProjectId ?? null)
        : item.sourceWarehouseId
          ? (item.sourceProjectId ?? null)
          : detail.transferRequest.projectId;
      const sourceWarehouseId =
        selectedSource?.sourceWarehouseId ?? item.sourceWarehouseId ?? null;
      const sourceStorageLocation = selectedSource
        ? (selectedSource.sourceStorageLocation ?? null)
        : item.sourceWarehouseId
          ? (item.sourceStorageLocation ?? null)
          : null;

      if (transferQuantity < 0) {
        throw new Error("La cantidad a trasladar no puede ser negativa");
      }
      if (transferQuantity - requestedQuantity > 0.000001) {
        throw new Error(
          `La cantidad a trasladar de ${item.itemName} no puede exceder lo solicitado`
        );
      }
      if (transferQuantity > 0 && !sourceWarehouseId) {
        throw new Error(`Seleccione almacén origen para ${item.itemName}`);
      }
      assertValidTransferConversionDestination({
        destinationType: detail.transferRequest.destinationType,
        destinationProjectId: detail.transferRequest.destinationProjectId,
        destinationWarehouseId: detail.transferRequest.destinationWarehouseId,
        fallbackSourceProjectId: detail.transferRequest.projectId,
        materialRequestId: detail.transferRequest.materialRequestId,
        reverseLogisticId: detail.transferRequest.reverseLogisticId,
        notes: detail.transferRequest.notes,
        relocationReason: options?.relocationReason,
        items: [
          {
            itemName: item.itemName,
            materialRequestItemId: item.materialRequestItemId,
            quantity: transferQuantity,
            sourceProjectId,
            sourceWarehouseId,
          },
        ],
      });
      if (transferQuantity > 0) {
        const availableQuantity = parseDecimal(
          await getStockByItem({
            sapItemCode: item.sapItemCode,
            itemName: item.itemName,
            projectId: sourceProjectId ?? null,
            warehouseId: sourceWarehouseId,
            storageLocation: sourceStorageLocation ?? null,
          })
        );
        if (availableQuantity + 0.0001 < transferQuantity) {
          throw new Error(
            `Stock insuficiente para ${item.itemName} en ${
              sourceStorageLocation ?? "Sin ubicación"
            }. Disponible: ${toDecimalString(
              availableQuantity
            )}, solicitado: ${toDecimalString(transferQuantity)}.`
          );
        }
      }
      return {
        item,
        requestedQuantity,
        transferQuantity,
        pendingQuantity,
        sourceProjectId,
        sourceWarehouseId,
        sourceStorageLocation,
      };
    })
  );

  if (!transferItems.some(entry => entry.transferQuantity > 0)) {
    throw new Error("Debe trasladar al menos una cantidad mayor que cero");
  }

  const movementItems = transferItems.map(entry => ({
    ...entry.item,
    quantity: entry.transferQuantity,
    sourceProjectId: entry.sourceProjectId,
    sourceWarehouseId: entry.sourceWarehouseId,
    sourceStorageLocation: entry.sourceStorageLocation,
  }));
  assertValidTransferConversionDestination({
    ...detail.transferRequest,
    fallbackSourceProjectId: detail.transferRequest.projectId,
    relocationReason: options?.relocationReason,
    items: movementItems,
  });
  const internalRelocation =
    getTransferMovementKind(detail.transferRequest, movementItems) ===
    "internal";
  const relocationReason = getInternalRelocationReason(
    detail.transferRequest,
    options?.relocationReason
  );
  if (
    internalRelocation &&
    process.env.INTERNAL_RELOCATIONS_ENABLED === "false"
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Las reubicaciones internas están deshabilitadas temporalmente",
    });
  }

  await assertAggregatedTransferStockAvailability(transferItems);

  const positiveSourceOrigins = Array.from(
    new Set(
      transferItems
        .filter(entry => entry.transferQuantity > 0)
        .map(entry =>
          entry.sourceProjectId === null
            ? "project:unclassified"
            : `project:${entry.sourceProjectId}`
        )
    )
  );
  const hasMultipleSourceProjects = positiveSourceOrigins.length > 1;
  const selectedSourceOrigin = positiveSourceOrigins[0];
  const selectedSourceProjectId =
    !hasMultipleSourceProjects &&
    selectedSourceOrigin !== "project:unclassified"
      ? Number(selectedSourceOrigin.replace("project:", ""))
      : null;
  const documentProjectId =
    selectedSourceProjectId ?? detail.transferRequest.projectId;
  const sourceProjectLabels = await Promise.all(
    positiveSourceOrigins.map(async sourceOrigin => {
      if (sourceOrigin === "project:unclassified") return "Por clasificar";
      const sourceProjectId = Number(sourceOrigin.replace("project:", ""));
      const sourceProject = await getProjectById(sourceProjectId);
      return String(sourceProject?.code ?? sourceProjectId);
    })
  );
  const sourceProjectLabel = sourceProjectLabels.join(", ");

  const affectedRequestIds = new Set<number>();

  for (const entry of transferItems) {
    const item = entry.item;

    if (entry.transferQuantity > 0) {
      await db
        .update(transferRequestItems)
        .set({
          quantity: toDecimalString(entry.transferQuantity),
          sourceProjectId: entry.sourceProjectId,
          sourceWarehouseId: entry.sourceWarehouseId,
          sourceStorageLocation: entry.sourceStorageLocation,
          updatedAt: new Date(),
        })
        .where(eq(transferRequestItems.id, item.id));
    } else {
      await db
        .delete(transferRequestItems)
        .where(eq(transferRequestItems.id, item.id));
    }

    if (!item.materialRequestItemId) continue;

    const [requestItem] = await db
      .select()
      .from(requestItems)
      .where(eq(requestItems.id, item.materialRequestItemId))
      .limit(1);
    if (!requestItem) continue;

    affectedRequestIds.add(requestItem.requestId);

    const activeFlowConditions = and(
      eq(supplyFlowRecords.requestItemId, requestItem.id),
      eq(supplyFlowRecords.flowType, "traslado_proyecto"),
      sql`${supplyFlowRecords.status} <> 'cancelado'`
    );

    if (entry.transferQuantity > 0) {
      await db
        .update(requestItems)
        .set({
          quantity: toDecimalString(entry.transferQuantity),
          deliveredQuantity: toDecimalString(
            Math.min(
              Math.max(parseDecimal(requestItem.deliveredQuantity), 0),
              entry.transferQuantity
            )
          ),
          assignedFlow: "traslado_proyecto",
          status: "pendiente",
          updatedAt: new Date(),
        })
        .where(eq(requestItems.id, requestItem.id));

      await db
        .update(supplyFlowRecords)
        .set({
          status: "completado",
          processedById: confirmedById,
          updatedAt: new Date(),
        })
        .where(activeFlowConditions);
    } else {
      await db
        .update(requestItems)
        .set({
          assignedFlow: null,
          status: "pendiente",
          updatedAt: new Date(),
        })
        .where(eq(requestItems.id, requestItem.id));

      await db
        .update(supplyFlowRecords)
        .set({
          status: "cancelado",
          notes: `Saldo devuelto al flujo por traslado parcial ${detail.transferRequest.requestNumber}`,
          updatedAt: new Date(),
        })
        .where(activeFlowConditions);
    }

    if (entry.pendingQuantity > 0 && entry.transferQuantity > 0) {
      await createRequestItem({
        requestId: requestItem.requestId,
        itemName: requestItem.itemName,
        quantity: toDecimalString(entry.pendingQuantity),
        unit: requestItem.unit,
        approvalStatus: requestItem.approvalStatus,
        approvedById: requestItem.approvedById,
        approvedAt: requestItem.approvedAt,
        rejectionReason: requestItem.rejectionReason,
        sapItemCode: requestItem.sapItemCode,
        sapItemDescription: requestItem.sapItemDescription,
        assignedFlow: null,
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
        committedQuantity: requestItem.committedQuantity ?? "0.00",
        projectStock: requestItem.projectStock ?? "0.00",
        sapStock: requestItem.sapStock ?? "0.00",
        warehouseExitNote: null,
        status: "pendiente",
        notes: [
          requestItem.notes,
          `Saldo pendiente de ${toDecimalString(entry.pendingQuantity)} ${requestItem.unit ?? ""} liberado para elegir otro flujo por traslado parcial ${detail.transferRequest.requestNumber}.`,
        ]
          .filter(Boolean)
          .join("\n"),
      });
    }
  }

  const transferNumber = await generateTransferNumber(documentProjectId);
  const guideNumber = await generateRemissionGuideNumber(documentProjectId);
  const sapCorrelative = `SAP-${guideNumber}`;
  const documentContent = buildSimplePdfBase64(
    `Guía de Remisión ${guideNumber}`,
    [
      `Traslado: ${transferNumber}`,
      `Solicitud de traslado: ${detail.transferRequest.requestNumber}`,
      `Proyecto origen: ${sourceProjectLabel}`,
      `Destino: ${
        detail.transferRequest.destinationType === "bodega_central"
          ? "Proyecto/bodega destino en recepción"
          : `Proyecto ${detail.transferRequest.destinationProjectId ?? ""}`
      }`,
      `Correlativo SAP: ${sapCorrelative}`,
      ...(internalRelocation
        ? [
            "Movimiento: Reubicación interna en el mismo proyecto y bodega",
            `Motivo: ${relocationReason}`,
            ...transferItems
              .filter(entry => entry.transferQuantity > 0)
              .map(
                entry =>
                  `${entry.item.itemName}: ${toDecimalString(entry.transferQuantity)} ${entry.item.unit ?? ""}; ubicación origen ${entry.sourceStorageLocation || "Sin ubicación"}. Destino: se define en recepción.`
              ),
          ]
        : []),
    ]
  );

  const [transfer] = await db
    .insert(transfers)
    .values({
      transferNumber,
      transferRequestId,
      status: "confirmado",
      remissionGuideNumber: guideNumber,
      sapCorrelative,
      confirmedById,
      confirmedAt: new Date(),
    })
    .returning({ id: transfers.id });

  await db.insert(remissionGuides).values({
    guideNumber,
    transferId: transfer.id,
    sapCorrelative,
    documentName: `${guideNumber}.pdf`,
    documentMimeType: "application/pdf",
    documentContent,
  });

  await updateTransferRequest(transferRequestId, {
    projectId: documentProjectId,
    status: "convertida",
    ...(internalRelocation ? { notes: relocationReason } : {}),
  });
  if (detail.transferRequest.reverseLogisticId) {
    await updateReverseLogisticStatus(
      detail.transferRequest.reverseLogisticId,
      "en_transito",
      confirmedById
    );
  }

  for (const requestId of Array.from(affectedRequestIds)) {
    await updateMaterialRequestStatus(requestId, "en_proceso", confirmedById);
  }

  return { id: transfer.id, transferNumber, guideNumber, sapCorrelative };
}

export async function cancelConfirmedTransfer(params: {
  id: number;
  actor: {
    id: number;
    role: string;
    buildreqRole?: string | null;
    email?: string | null;
  };
  reason: string;
}) {
  if (!canCancelConfirmedTransfer(params.actor)) {
    throw new ConfirmedTransferCancellationError(
      "FORBIDDEN",
      "No tiene permisos para anular traslados confirmados"
    );
  }

  const reason = params.reason.trim();
  if (reason.length < 5) {
    throw new ConfirmedTransferCancellationError(
      "INVALID_STATE",
      "Ingrese un motivo de anulación de al menos 5 caracteres"
    );
  }

  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const [transfer] = await tx
      .select()
      .from(transfers)
      .where(eq(transfers.id, params.id))
      .for("update");
    if (!transfer) {
      throw new ConfirmedTransferCancellationError(
        "NOT_FOUND",
        "Traslado no encontrado"
      );
    }

    const [transferRequest] = await tx
      .select()
      .from(transferRequests)
      .where(eq(transferRequests.id, transfer.transferRequestId))
      .for("update");
    if (!transferRequest) {
      throw new ConfirmedTransferCancellationError(
        "INVALID_STATE",
        "El traslado no tiene una solicitud vinculada válida"
      );
    }

    const items = await tx
      .select()
      .from(transferRequestItems)
      .where(eq(transferRequestItems.transferRequestId, transferRequest.id))
      .orderBy(asc(transferRequestItems.id))
      .for("update");
    const activeReceipts = await tx
      .select({ id: receipts.id })
      .from(receipts)
      .where(
        and(
          eq(receipts.sourceType, "transfer"),
          eq(receipts.sourceId, transfer.id),
          sql`${receipts.status} <> 'anulada'`
        )
      )
      .orderBy(asc(receipts.id))
      .for("update");

    const materialRequestItemIds = Array.from(
      new Set(
        items
          .map(item => item.materialRequestItemId)
          .filter((id): id is number => typeof id === "number")
      )
    ).sort((left, right) => left - right);
    const linkedRequestItems = materialRequestItemIds.length
      ? await tx
          .select()
          .from(requestItems)
          .where(inArray(requestItems.id, materialRequestItemIds))
          .orderBy(asc(requestItems.id))
          .for("update")
      : [];

    if (linkedRequestItems.length !== materialRequestItemIds.length) {
      throw new ConfirmedTransferCancellationError(
        "INVALID_STATE",
        "Uno o más ítems vinculados ya no existen en la requisición"
      );
    }

    assertConfirmedTransferCanBeCancelled({
      transferStatus: transfer.status,
      transferRequestStatus: transferRequest.status,
      reverseLogisticId: transferRequest.reverseLogisticId,
      activeReceiptCount: activeReceipts.length,
      items,
      requestItems: linkedRequestItems,
    });

    const now = new Date();
    const actorEmail = params.actor.email!.trim().toLowerCase();
    const auditNote = `Anulación administrativa por ${actorEmail}: ${reason}`;

    const [cancelledTransfer] = await tx
      .update(transfers)
      .set({ status: "anulado", updatedAt: now })
      .where(
        and(eq(transfers.id, transfer.id), eq(transfers.status, "confirmado"))
      )
      .returning({ id: transfers.id });
    if (!cancelledTransfer) {
      throw new ConfirmedTransferCancellationError(
        "INVALID_STATE",
        "El traslado cambió mientras se intentaba anular"
      );
    }

    const [cancelledRequest] = await tx
      .update(transferRequests)
      .set({
        status: "anulada",
        rejectionReason: auditNote,
        updatedAt: now,
      })
      .where(
        and(
          eq(transferRequests.id, transferRequest.id),
          eq(transferRequests.status, "convertida")
        )
      )
      .returning({ id: transferRequests.id });
    if (!cancelledRequest) {
      throw new ConfirmedTransferCancellationError(
        "INVALID_STATE",
        "La solicitud cambió mientras se intentaba anular"
      );
    }

    if (materialRequestItemIds.length > 0) {
      await tx
        .update(requestItems)
        .set({
          assignedFlow: null,
          status: "pendiente",
          updatedAt: now,
        })
        .where(inArray(requestItems.id, materialRequestItemIds));

      await tx
        .update(supplyFlowRecords)
        .set({
          status: "cancelado",
          processedById: params.actor.id,
          notes: auditNote,
          updatedAt: now,
        })
        .where(
          and(
            inArray(supplyFlowRecords.requestItemId, materialRequestItemIds),
            eq(supplyFlowRecords.flowType, "traslado_proyecto"),
            sql`${supplyFlowRecords.status} <> 'cancelado'`
          )
        );
    }

    const affectedRequestIds = Array.from(
      new Set(linkedRequestItems.map(item => item.requestId))
    ).sort((left, right) => left - right);
    for (const requestId of affectedRequestIds) {
      await syncMaterialRequestFulfillmentStatusWithDatabase(
        tx,
        requestId,
        params.actor.id
      );
    }

    return {
      success: true,
      transferId: transfer.id,
      transferRequestId: transferRequest.id,
      releasedItemCount: linkedRequestItems.length,
    };
  });
}

export async function listTransfers(filters?: {
  ids?: number[];
  status?: string;
  receivableOnly?: boolean;
  sourceProjectId?: number;
  destinationProjectId?: number;
  projectIds?: number[];
}) {
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  if (filters?.ids)
    conditions.push(
      filters.ids.length > 0 ? inArray(transfers.id, filters.ids) : sql`false`
    );
  if (filters?.status)
    conditions.push(eq(transfers.status, filters.status as any));
  if (filters?.receivableOnly) {
    conditions.push(
      inArray(transfers.status, [
        "confirmado",
        "en_transito",
        "parcialmente_recibido",
      ])
    );
  }
  if (filters?.sourceProjectId) {
    conditions.push(
      or(
        eq(transferRequests.projectId, filters.sourceProjectId),
        inArray(
          transferRequests.id,
          db
            .select({ id: transferRequestItems.transferRequestId })
            .from(transferRequestItems)
            .where(
              eq(transferRequestItems.sourceProjectId, filters.sourceProjectId)
            )
        )
      )!
    );
  }
  if (filters?.destinationProjectId) {
    conditions.push(
      eq(transferRequests.destinationProjectId, filters.destinationProjectId)
    );
  }
  if (filters?.projectIds) {
    if (filters.projectIds.length === 0) {
      conditions.push(sql`1 = 0`);
    } else {
      conditions.push(
        or(
          inArray(transferRequests.projectId, filters.projectIds),
          inArray(transferRequests.destinationProjectId, filters.projectIds),
          inArray(
            transferRequests.id,
            db
              .select({ id: transferRequestItems.transferRequestId })
              .from(transferRequestItems)
              .where(
                inArray(
                  transferRequestItems.sourceProjectId,
                  filters.projectIds
                )
              )
          )
        )!
      );
    }
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const rows = await db
    .select({
      transfer: transfers,
      transferRequest: transferRequests,
      project: projects,
    })
    .from(transfers)
    .leftJoin(
      transferRequests,
      eq(transfers.transferRequestId, transferRequests.id)
    )
    .leftJoin(projects, eq(transferRequests.projectId, projects.id))
    .where(where)
    .orderBy(desc(transfers.createdAt), desc(transfers.id));

  const destinationProjectIds = Array.from(
    new Set(
      rows
        .map(row =>
          row.transferRequest?.destinationType === "proyecto"
            ? row.transferRequest.destinationProjectId
            : null
        )
        .filter((value): value is number => typeof value === "number")
    )
  );

  const destinationRows =
    destinationProjectIds.length > 0
      ? await db
          .select()
          .from(projects)
          .where(inArray(projects.id, destinationProjectIds))
      : [];
  const destinationProjectsById = new Map(
    destinationRows.map(project => [project.id, project])
  );
  const transferRequestIds = rows
    .map(row => row.transferRequest?.id)
    .filter((value): value is number => typeof value === "number");
  const sourceProjectAlias = alias(projects, "transfer_list_source_projects");
  const sourceProjectRows =
    transferRequestIds.length > 0
      ? await db
          .select({
            transferRequestId: transferRequestItems.transferRequestId,
            sourceProjectId: transferRequestItems.sourceProjectId,
            sourceProject: sourceProjectAlias,
          })
          .from(transferRequestItems)
          .leftJoin(
            sourceProjectAlias,
            eq(transferRequestItems.sourceProjectId, sourceProjectAlias.id)
          )
          .where(
            inArray(transferRequestItems.transferRequestId, transferRequestIds)
          )
      : [];
  const sourceProjectMetadataByRequestId = new Map<
    number,
    {
      sourceProjects: Array<
        (typeof sourceProjectRows)[number]["sourceProject"]
      >;
      hasUnclassifiedSource: boolean;
    }
  >();
  for (const sourceRow of sourceProjectRows) {
    const metadata = sourceProjectMetadataByRequestId.get(
      sourceRow.transferRequestId
    ) ?? {
      sourceProjects: [],
      hasUnclassifiedSource: false,
    };
    if (sourceRow.sourceProject) {
      if (
        !metadata.sourceProjects.some(
          project => project?.id === sourceRow.sourceProject?.id
        )
      ) {
        metadata.sourceProjects.push(sourceRow.sourceProject);
      }
    } else if (sourceRow.sourceProjectId === null) {
      metadata.hasUnclassifiedSource = true;
    }
    sourceProjectMetadataByRequestId.set(sourceRow.transferRequestId, metadata);
  }

  return rows.map(row => ({
    ...row,
    ...(row.transferRequest?.id
      ? (sourceProjectMetadataByRequestId.get(row.transferRequest.id) ?? {
          sourceProjects: [],
          hasUnclassifiedSource: false,
        })
      : {
          sourceProjects: [],
          hasUnclassifiedSource: false,
        }),
    destinationProject:
      row.transferRequest?.destinationType === "proyecto" &&
      row.transferRequest.destinationProjectId
        ? (destinationProjectsById.get(
            row.transferRequest.destinationProjectId
          ) ?? null)
        : null,
  }));
}

export async function getTransferById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const transferRequestCreatedByUsers = alias(
    users,
    "transfer_request_created_by_users"
  );
  const transferConfirmedByUsers = alias(users, "transfer_confirmed_by_users");
  const rows = await db
    .select({
      transfer: transfers,
      transferRequest: transferRequests,
      project: projects,
      remissionGuide: remissionGuides,
      createdBy: selectPublicUserColumns(transferRequestCreatedByUsers),
      confirmedBy: selectPublicUserColumns(transferConfirmedByUsers),
    })
    .from(transfers)
    .leftJoin(
      transferRequests,
      eq(transfers.transferRequestId, transferRequests.id)
    )
    .leftJoin(projects, eq(transferRequests.projectId, projects.id))
    .leftJoin(remissionGuides, eq(remissionGuides.transferId, transfers.id))
    .leftJoin(
      transferRequestCreatedByUsers,
      eq(transferRequests.createdById, transferRequestCreatedByUsers.id)
    )
    .leftJoin(
      transferConfirmedByUsers,
      eq(transfers.confirmedById, transferConfirmedByUsers.id)
    )
    .where(eq(transfers.id, id))
    .limit(1);
  if (!rows[0]) return undefined;

  const destinationProject =
    rows[0].transferRequest?.destinationType === "proyecto" &&
    rows[0].transferRequest.destinationProjectId
      ? await getProjectById(rows[0].transferRequest.destinationProjectId)
      : null;
  const reverseLogisticDestinationWarehouse = rows[0].transferRequest
    ?.reverseLogisticId
    ? ((await getReverseLogisticById(rows[0].transferRequest.reverseLogisticId))
        ?.destinationWarehouse ?? null)
    : null;
  const selectedDestinationWarehouse = rows[0].transferRequest
    ?.destinationWarehouseId
    ? ((await getWarehouseById(
        rows[0].transferRequest.destinationWarehouseId
      )) ?? null)
    : null;
  const originProject = rows[0].transferRequest?.projectId
    ? await getProjectById(rows[0].transferRequest.projectId)
    : null;
  const transferItems = await db
    .select()
    .from(transferRequestItems)
    .where(
      eq(
        transferRequestItems.transferRequestId,
        rows[0].transferRequest?.id ?? 0
      )
    );
  const sourceProjectIds = Array.from(
    new Set(
      transferItems
        .map(item => item.sourceProjectId)
        .filter((value): value is number => typeof value === "number")
    )
  );
  const sourceProjectRows =
    sourceProjectIds.length > 0
      ? await db
          .select()
          .from(projects)
          .where(inArray(projects.id, sourceProjectIds))
      : [];
  const sourceProjectsById = new Map(
    sourceProjectRows.map(sourceProject => [sourceProject.id, sourceProject])
  );
  const materialRequestItemIds = Array.from(
    new Set(
      transferItems
        .map(item => item.materialRequestItemId)
        .filter((value): value is number => typeof value === "number")
    )
  );
  const sourceWarehouseIds = Array.from(
    new Set(
      transferItems
        .map(item => item.sourceWarehouseId)
        .filter((value): value is number => typeof value === "number")
    )
  );
  const [requestItemTargetRows, sourceWarehouseRows] = await Promise.all([
    materialRequestItemIds.length > 0
      ? db
          .select({
            item: requestItems,
            subproject: projectSubprojects,
          })
          .from(requestItems)
          .leftJoin(
            projectSubprojects,
            eq(requestItems.subProjectId, projectSubprojects.id)
          )
          .where(inArray(requestItems.id, materialRequestItemIds))
      : [],
    sourceWarehouseIds.length > 0
      ? db
          .select()
          .from(warehouses)
          .where(inArray(warehouses.id, sourceWarehouseIds))
      : [],
  ]);
  const requestItemTargetById = new Map(
    requestItemTargetRows.map(row => [row.item.id, row])
  );
  const sourceWarehouseById = new Map(
    sourceWarehouseRows.map(warehouse => [warehouse.id, warehouse])
  );
  const costRows = await db.execute(sql`SELECT "requestItemId","unitCostHnl","totalHnl"
    FROM "foreignTransferCosts" WHERE "transferId"=${id}`);
  const byTransferLine = new Map(costRows.rows.map(row => [Number(row.requestItemId), {
    unitCostHnl: String(row.unitCostHnl), totalHnl: String(row.totalHnl),
  }]));
  const items = transferItems.map(item => {
    const requestItemTarget = item.materialRequestItemId
      ? requestItemTargetById.get(item.materialRequestItemId)
      : undefined;
    const target = requestItemTarget
      ? mapMaterialRequestTarget(
          requestItemTarget.item,
          requestItemTarget.subproject
        )
      : null;

    return {
      ...item,
      nationalizedCost: byTransferLine.get(item.id) ?? null,
      sourceProject:
        typeof item.sourceProjectId === "number"
          ? (sourceProjectsById.get(item.sourceProjectId) ?? null)
          : null,
      sourceWarehouse: item.sourceWarehouseId
        ? (sourceWarehouseById.get(item.sourceWarehouseId) ?? null)
        : null,
      target,
      targetLabel: requestItemTarget
        ? buildWarehouseExitTargetLabel({
            targetType: requestItemTarget.item.targetType,
            subProjectId: requestItemTarget.item.subProjectId,
            subproject: requestItemTarget.subproject,
            fixedAssetSapItemCode: requestItemTarget.item.fixedAssetSapItemCode,
            fixedAssetName: requestItemTarget.item.fixedAssetName,
          })
        : null,
    };
  });

  return {
    ...rows[0],
    sourceProjects: sourceProjectRows,
    hasUnclassifiedSource: transferItems.some(
      item => item.sourceProjectId === null
    ),
    originWarehouse: originProject?.warehouse ?? null,
    destinationProject,
    destinationWarehouse:
      reverseLogisticDestinationWarehouse ??
      selectedDestinationWarehouse ??
      null,
    createdBy: rows[0].createdBy
      ? {
          id: rows[0].createdBy.id,
          name: rows[0].createdBy.name,
          email: rows[0].createdBy.email,
        }
      : null,
    confirmedBy: rows[0].confirmedBy
      ? {
          id: rows[0].confirmedBy.id,
          name: rows[0].confirmedBy.name,
          email: rows[0].confirmedBy.email,
        }
      : null,
    items,
  };
}

export async function updateTransferPrintFields(
  id: number,
  data: {
    preparedByName?: string | null;
    deliveredToName?: string | null;
  }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [transfer] = await db
    .update(transfers)
    .set({
      preparedByName: data.preparedByName?.trim() || null,
      deliveredToName: data.deliveredToName?.trim() || null,
      updatedAt: new Date(),
    })
    .where(eq(transfers.id, id))
    .returning();

  return transfer;
}

function hasReceiptItemFinancialSnapshot(
  receiptItem: Pick<InsertReceiptItem, "subtotal" | "taxAmount" | "total">
) {
  return (
    parseDecimal(receiptItem.subtotal) > 0 ||
    parseDecimal(receiptItem.taxAmount) > 0 ||
    parseDecimal(receiptItem.total) > 0
  );
}

function prorateLineSubtotal(params: {
  sourceSubtotal?: string | number | null;
  sourceQuantity?: string | number | null;
  targetQuantity?: string | number | null;
}) {
  const sourceSubtotal = parseDecimal(params.sourceSubtotal);
  const sourceQuantity = parseDecimal(params.sourceQuantity);
  const targetQuantity = parseDecimal(params.targetQuantity);
  if (sourceSubtotal <= 0 || sourceQuantity <= 0 || targetQuantity <= 0) {
    return undefined;
  }
  return toMoneyString4((sourceSubtotal * targetQuantity) / sourceQuantity);
}

type ReceiptOtherChargeInput = {
  concept: string;
  amount: string | number;
};

type InsertedReceiptOtherCharge = ReceiptOtherChargeInput & {
  insertedReceiptOtherChargeId: number;
  createdAt?: Date | null;
};

function normalizeReceiptOtherChargesForInsert(
  charges: ReceiptOtherChargeInput[] | undefined
) {
  return (charges ?? [])
    .map(charge => ({
      concept: String(charge.concept ?? "").trim(),
      amount: toMoneyString4(charge.amount),
    }))
    .filter(charge => charge.concept && parseDecimal(charge.amount) > 0);
}

function sumOtherChargesTotal(
  charges: Array<{ amount: string | number | null | undefined }>
) {
  return roundMoney(
    charges.reduce((sum, charge) => sum + parseDecimal(charge.amount), 0)
  );
}

type FiscalRangeInvoiceSnapshot = Pick<
  Invoice,
  | "id"
  | "supplierId"
  | "isFiscalDocument"
  | "cai"
  | "documentRangeStart"
  | "documentRangeEnd"
  | "emissionDeadline"
>;

function buildSupplierFiscalDocumentRangePayload(
  invoice: FiscalRangeInvoiceSnapshot,
  supplier: Pick<Supplier, "id" | "rtn"> | null | undefined
): InsertSupplierFiscalDocumentRange | null {
  if (invoice.isFiscalDocument !== true) return null;
  if (!invoice.emissionDeadline) return null;

  const supplierRtn = String(supplier?.rtn ?? "").trim();
  const supplierRtnNormalized = normalizeFiscalRtn(supplierRtn);
  if (!supplierRtn || !supplierRtnNormalized) return null;

  const cai = formatCaiInput(invoice.cai);
  const documentRangeStart = formatInvoiceNumberInput(
    invoice.documentRangeStart
  );
  const documentRangeEnd = formatInvoiceNumberInput(invoice.documentRangeEnd);
  if (
    !isValidCai(cai) ||
    !isValidInvoiceNumber(documentRangeStart) ||
    !isValidInvoiceNumber(documentRangeEnd) ||
    !isFiscalInvoiceRangeOrdered({ documentRangeStart, documentRangeEnd })
  ) {
    return null;
  }

  const documentRangeStartKey = getFiscalInvoiceNumberKey(documentRangeStart);
  const documentRangeEndKey = getFiscalInvoiceNumberKey(documentRangeEnd);
  if (!documentRangeStartKey || !documentRangeEndKey) return null;

  return {
    supplierId: supplier?.id ?? invoice.supplierId ?? null,
    supplierRtn,
    supplierRtnNormalized,
    cai,
    documentRangeStart,
    documentRangeEnd,
    documentRangeStartKey,
    documentRangeEndKey,
    emissionDeadline: invoice.emissionDeadline,
    sourceInvoiceId: invoice.id,
    updatedAt: new Date(),
  };
}

async function upsertSupplierFiscalDocumentRange(params: {
  invoice: FiscalRangeInvoiceSnapshot;
  supplier: Pick<Supplier, "id" | "rtn"> | null | undefined;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const payload = buildSupplierFiscalDocumentRangePayload(
    params.invoice,
    params.supplier
  );
  if (!payload) return null;

  const [range] = await db
    .insert(supplierFiscalDocumentRanges)
    .values(payload)
    .onConflictDoUpdate({
      target: [
        supplierFiscalDocumentRanges.supplierRtnNormalized,
        supplierFiscalDocumentRanges.cai,
        supplierFiscalDocumentRanges.documentRangeStartKey,
        supplierFiscalDocumentRanges.documentRangeEndKey,
      ],
      set: {
        supplierId: payload.supplierId,
        supplierRtn: payload.supplierRtn,
        emissionDeadline: payload.emissionDeadline,
        sourceInvoiceId: payload.sourceInvoiceId,
        updatedAt: new Date(),
      },
    })
    .returning();

  return range ?? null;
}

async function upsertSupplierFiscalDocumentRangeForInvoiceId(
  invoiceId: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [row] = await db
    .select({
      invoice: invoices,
      supplier: suppliers,
    })
    .from(invoices)
    .leftJoin(suppliers, eq(invoices.supplierId, suppliers.id))
    .where(eq(invoices.id, invoiceId))
    .limit(1);

  if (!row) return null;
  return upsertSupplierFiscalDocumentRange(row);
}

type RetentionFiscalRangeInvoiceSnapshot = Pick<
  Invoice,
  | "id"
  | "retentionReceiptNumber"
  | "retentionCai"
  | "retentionDocumentRangeStart"
  | "retentionDocumentRangeEnd"
  | "retentionEmissionDeadline"
>;

function buildRetentionFiscalDocumentRangePayload(
  invoice: RetentionFiscalRangeInvoiceSnapshot
): InsertRetentionFiscalDocumentRange | null {
  if (!invoice.retentionReceiptNumber || !invoice.retentionEmissionDeadline) {
    return null;
  }

  const cai = formatCaiInput(invoice.retentionCai);
  const documentRangeStart = formatInvoiceNumberInput(
    invoice.retentionDocumentRangeStart
  );
  const documentRangeEnd = formatInvoiceNumberInput(
    invoice.retentionDocumentRangeEnd
  );
  if (
    !isValidCai(cai) ||
    !isValidInvoiceNumber(documentRangeStart) ||
    !isValidInvoiceNumber(documentRangeEnd) ||
    !isFiscalInvoiceRangeOrdered({ documentRangeStart, documentRangeEnd }) ||
    !isInvoiceNumberWithinFiscalRange({
      invoiceNumber: invoice.retentionReceiptNumber,
      documentRangeStart,
      documentRangeEnd,
    })
  ) {
    return null;
  }

  const documentRangeStartKey = getFiscalInvoiceNumberKey(documentRangeStart);
  const documentRangeEndKey = getFiscalInvoiceNumberKey(documentRangeEnd);
  if (!documentRangeStartKey || !documentRangeEndKey) return null;

  return {
    cai,
    documentRangeStart,
    documentRangeEnd,
    documentRangeStartKey,
    documentRangeEndKey,
    emissionDeadline: invoice.retentionEmissionDeadline,
    sourceInvoiceId: invoice.id,
    updatedAt: new Date(),
  };
}

async function upsertRetentionFiscalDocumentRangeForInvoiceId(
  invoiceId: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [invoice] = await db
    .select({
      id: invoices.id,
      retentionReceiptNumber: invoices.retentionReceiptNumber,
      retentionCai: invoices.retentionCai,
      retentionDocumentRangeStart: invoices.retentionDocumentRangeStart,
      retentionDocumentRangeEnd: invoices.retentionDocumentRangeEnd,
      retentionEmissionDeadline: invoices.retentionEmissionDeadline,
    })
    .from(invoices)
    .where(eq(invoices.id, invoiceId))
    .limit(1);
  if (!invoice) return null;

  const payload = buildRetentionFiscalDocumentRangePayload(invoice);
  if (!payload) return null;

  const [range] = await db
    .insert(retentionFiscalDocumentRanges)
    .values(payload)
    .onConflictDoUpdate({
      target: [
        retentionFiscalDocumentRanges.cai,
        retentionFiscalDocumentRanges.documentRangeStartKey,
        retentionFiscalDocumentRanges.documentRangeEndKey,
      ],
      set: {
        emissionDeadline: payload.emissionDeadline,
        sourceInvoiceId: payload.sourceInvoiceId,
        updatedAt: new Date(),
      },
    })
    .returning();

  return range ?? null;
}

async function createInvoiceFromPurchaseOrderReceipt(params: {
  receiptId: number;
  purchaseOrderDetail: NonNullable<
    Awaited<ReturnType<typeof getPurchaseOrderById>>
  >;
  receiptData: Omit<InsertReceipt, "receiptNumber"> & {
    emissionDeadline?: Date | null;
  };
  receiptItems: Array<
    Omit<InsertReceiptItem, "receiptId"> & {
      insertedReceiptItemId: number;
    }
  >;
  receiptOtherCharges?: InsertedReceiptOtherCharge[];
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const emissionDeadline = params.receiptData.emissionDeadline;
  if (params.receiptData.isFiscalDocument && !emissionDeadline) {
    throw new Error("La fecha límite de emisión es requerida para facturas");
  }
  if (
    params.receiptData.isFiscalDocument &&
    !params.receiptData.documentDueDate
  ) {
    throw new Error(
      "La fecha de vencimiento del documento es requerida para facturas"
    );
  }
  if (params.receiptData.isFiscalDocument) {
    await assertSupplierFiscalInvoiceNumberAvailable({
      supplierId: params.purchaseOrderDetail.purchaseOrder.supplierId,
      invoiceNumber: params.receiptData.invoiceNumber,
    });
  }
  const invoiceEmissionDeadline =
    emissionDeadline ??
    params.receiptData.documentDate ??
    params.receiptData.receiptDate ??
    params.receiptData.postingDate;

  const itemById = new Map(
    (params.purchaseOrderDetail.items ?? []).map((item: any) => [item.id, item])
  );
  const invoiceLines = params.receiptItems
    .map(receiptItem => {
      const sourceItem = itemById.get(receiptItem.sourceItemId);
      const useReceiptFinancials =
        hasReceiptItemFinancialSnapshot(receiptItem) || !sourceItem;
      const amounts = calculatePurchaseOrderLineAmounts({
        quantity: receiptItem.quantityReceived,
        unitPrice: receiptItem.unitPrice ?? sourceItem?.unitPrice ?? "0.00",
        pricesIncludeTax: params.receiptData.pricesIncludeTax,
        subtotal: useReceiptFinancials
          ? receiptItem.subtotal
          : prorateLineSubtotal({
              sourceSubtotal: sourceItem?.subtotal,
              sourceQuantity: sourceItem?.quantity,
              targetQuantity: receiptItem.quantityReceived,
            }),
        taxCode: useReceiptFinancials
          ? receiptItem.taxCode
          : sourceItem.taxCode,
        additionalTaxCodes: useReceiptFinancials
          ? receiptItem.additionalTaxCodes
          : sourceItem.additionalTaxCodes,
        taxBreakdown: useReceiptFinancials
          ? receiptItem.taxBreakdown
          : sourceItem.taxBreakdown,
      });

      return {
        receiptItem,
        sourceItem,
        amounts,
      };
    })
    .filter((line): line is NonNullable<typeof line> => Boolean(line));
  const catalogCodes = Array.from(
    new Set(
      invoiceLines
        .flatMap(({ receiptItem, sourceItem }) => [
          sourceItem?.currentSapItemCode,
          sourceItem?.originalSapItemCode,
          receiptItem.sapItemCode,
        ])
        .filter(
          (value): value is string =>
            typeof value === "string" && value.trim().length > 0
        )
    )
  );
  const catalogRows =
    catalogCodes.length > 0
      ? await db
          .select({
            itemCode: sapCatalog.itemCode,
            allowsTaxWithholding: sapCatalog.allowsTaxWithholding,
            appliesIsvRetention15: sapCatalog.appliesIsvRetention15,
          })
          .from(sapCatalog)
          .where(inArray(sapCatalog.itemCode, catalogCodes))
      : [];
  const catalogByCode = new Map(catalogRows.map(row => [row.itemCode, row]));

  const totals = invoiceLines.reduce(
    (summary, { amounts }) => {
      summary.subtotal += amounts.subtotal;
      summary.taxAmount += amounts.taxAmount;
      summary.total += amounts.total;
      return summary;
    },
    { subtotal: 0, taxAmount: 0, total: 0 }
  );
  const otherChargesTotal = sumOtherChargesTotal(
    params.receiptOtherCharges ?? []
  );
  const invoiceTotal = roundMoney(totals.total + otherChargesTotal);
  const invoiceDocumentNumber = await generateInvoiceDocumentNumber(
    params.purchaseOrderDetail.purchaseOrder.projectId
  );

  const [createdInvoice] = await db
    .insert(invoices)
    .values({
      invoiceDocumentNumber,
      receiptId: params.receiptId,
      purchaseOrderId: params.purchaseOrderDetail.purchaseOrder.id,
      projectId: params.purchaseOrderDetail.purchaseOrder.projectId,
      supplierId: params.purchaseOrderDetail.purchaseOrder.supplierId ?? null,
      currency: params.receiptData.currency ?? "HNL",
      pricesIncludeTax: params.receiptData.pricesIncludeTax ?? false,
      exchangeRate: params.receiptData.exchangeRate ?? null,
      exchangeRateDate: params.receiptData.exchangeRateDate ?? null,
      status: "borrador",
      isFiscalDocument: params.receiptData.isFiscalDocument ?? false,
      cai: params.receiptData.cai ?? null,
      invoiceNumber: params.receiptData.invoiceNumber ?? null,
      documentRangeStart: params.receiptData.documentRangeStart ?? null,
      documentRangeEnd: params.receiptData.documentRangeEnd ?? null,
      documentDate: params.receiptData.documentDate ?? null,
      documentDueDate: params.receiptData.documentDueDate ?? null,
      postingDate: params.receiptData.postingDate,
      receiptDate: params.receiptData.receiptDate,
      emissionDeadline: invoiceEmissionDeadline,
      notes: params.receiptData.notes ?? null,
      subtotal: toMoneyString4(totals.subtotal),
      taxAmount: toMoneyString4(totals.taxAmount),
      total: toMoneyString4(invoiceTotal),
      retentionTotal: "0.0000",
      otherRetentionTotal: "0.0000",
      documentDiscountTotal: "0.0000",
      netPayable: toMoneyString4(invoiceTotal),
    } as any)
    .returning({
      id: invoices.id,
      invoiceDocumentNumber: invoices.invoiceDocumentNumber,
    });

  await upsertSupplierFiscalDocumentRangeForInvoiceId(createdInvoice.id);
  await enrollNewInvoiceSettlement(db, createdInvoice.id, params.receiptData.receivedById);

  if (invoiceLines.length > 0) {
    await db.insert(invoiceItems).values(
      invoiceLines.map(({ receiptItem, sourceItem, amounts }) => {
        const currentSapItemCode =
          receiptItem.sapItemCode ?? sourceItem?.currentSapItemCode ?? null;
        const originalSapItemCode =
          sourceItem?.originalSapItemCode ?? receiptItem.sapItemCode ?? null;
        const catalogItem =
          catalogByCode.get(currentSapItemCode ?? "") ??
          catalogByCode.get(originalSapItemCode ?? "");
        return {
          invoiceId: createdInvoice.id,
          receiptItemId: receiptItem.insertedReceiptItemId,
          purchaseOrderItemId: sourceItem?.id ?? null,
          itemName: receiptItem.itemName,
          currentSapItemCode,
          originalSapItemCode,
          quantity: toDecimalString(receiptItem.quantityReceived),
          unit: receiptItem.unit ?? sourceItem?.unit ?? null,
          unitPrice: toMoneyString8(
            receiptItem.unitPrice ?? sourceItem?.unitPrice ?? "0.00"
          ),
          taxCode: amounts.taxCode,
          additionalTaxCodes: amounts.additionalTaxCodes,
          targetType: receiptItem.targetType ?? sourceItem?.targetType ?? null,
          subProjectId:
            (receiptItem.targetType ?? sourceItem?.targetType) === "subproyecto"
              ? (receiptItem.subProjectId ?? sourceItem?.subProjectId ?? null)
              : null,
          fixedAssetSapItemCode:
            (receiptItem.targetType ?? sourceItem?.targetType) === "activo_fijo"
              ? (receiptItem.fixedAssetSapItemCode ??
                sourceItem?.fixedAssetSapItemCode ??
                null)
              : null,
          fixedAssetName:
            (receiptItem.targetType ?? sourceItem?.targetType) === "activo_fijo"
              ? (receiptItem.fixedAssetName ??
                sourceItem?.fixedAssetName ??
                null)
              : null,
          isFixedAsset: receiptItem.isFixedAsset ?? false,
          isLeasing:
            receiptItem.isFixedAsset === true
              ? (receiptItem.isLeasing ?? false)
              : false,
          assetDetails:
            receiptItem.isFixedAsset === true
              ? (receiptItem.assetDetails ?? [])
              : [],
          lineObservation: receiptItem.notes ?? null,
          allowsTaxWithholding: catalogItem?.allowsTaxWithholding ?? true,
          appliesIsvRetention15: catalogByCode.get(
            currentSapItemCode || originalSapItemCode || ""
          )?.appliesIsvRetention15 === true,
          subtotal: toMoneyString4(amounts.subtotal),
          taxAmount: toMoneyString4(amounts.taxAmount),
          total: toMoneyString4(amounts.total),
          taxBreakdown: amounts.taxBreakdown,
        };
      })
    );
  }

  const invoiceOtherChargeRows = (params.receiptOtherCharges ?? []).map(
    charge =>
      ({
        invoiceId: createdInvoice.id,
        receiptOtherChargeId: charge.insertedReceiptOtherChargeId,
        concept: charge.concept,
        amount: toMoneyString4(charge.amount),
      }) satisfies InsertInvoiceOtherCharge
  );
  if (invoiceOtherChargeRows.length > 0) {
    await db.insert(invoiceOtherCharges).values(invoiceOtherChargeRows);
  }

  return createdInvoice;
}

// Keep the original lock key during rolling deployments so old receipt
// workers and new manual creations serialize against the same sequence.
const SAP_ITEM_SEQUENCE_LOCK_NAMESPACE = "receipt-sap-sequence";

function getReceiptSubstitutionLockData(
  sourceItem: any,
  item: { receivedBrand?: string | null; receivedPartNumber?: string | null }
) {
  const sourceCatalog = sourceItem?.catalogItem ?? null;
  if (
    !sourceItem ||
    sourceCatalog?.tipoArticulo !== 1 ||
    sourceItem.isFixedAsset === true
  ) {
    return null;
  }

  const requestedBrand = normalizeReceiptArticleValue(
    sourceItem.brand ?? sourceCatalog.brand
  );
  const requestedPartNumber = normalizeReceiptArticleValue(
    sourceItem.partNumber ?? sourceCatalog.partNumber
  );
  const receivedBrand = normalizeReceiptArticleValue(
    item.receivedBrand ?? requestedBrand
  );
  const receivedPartNumber = normalizeReceiptArticleValue(
    item.receivedPartNumber ?? requestedPartNumber
  );
  const isSubstitution = isReceiptArticleSubstitution({
    requested: { brand: requestedBrand, partNumber: requestedPartNumber },
    received: { brand: receivedBrand, partNumber: receivedPartNumber },
  });
  if (!isSubstitution) {
    return null;
  }

  return {
    groupCode: extractSapItemGroupCode(sourceCatalog.itemGroup),
    identityLockKey:
      receivedBrand && receivedPartNumber
        ? `receipt-article:${normalizeReceiptArticleIdentity(receivedBrand)}:${normalizeReceiptArticleIdentity(receivedPartNumber)}`
        : null,
  };
}

async function lockSapItemSequenceGroup(client: any, groupCode: string) {
  await client.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${SAP_ITEM_SEQUENCE_LOCK_NAMESPACE}:${groupCode}`}, 0))`
  );
}

async function getLatestSapItemCode(client: any, groupCode: string) {
  const firstCode = `${groupCode}00000`;
  const lastCode = `${groupCode}99999`;
  const codePattern = `^${groupCode}[0-9]{5}$`;
  const [latest] = await client
    .select({
      itemCode: sql<string | null>`max(${sapCatalog.itemCode})`,
    })
    .from(sapCatalog)
    .where(
      and(
        gte(sapCatalog.itemCode, firstCode),
        lte(sapCatalog.itemCode, lastCode),
        sql`${sapCatalog.itemCode} ~ ${codePattern}`
      )
    );

  return latest?.itemCode ?? null;
}

async function resolvePurchaseOrderReceiptArticles(params: {
  client: any;
  purchaseOrderDetail: NonNullable<
    Awaited<ReturnType<typeof getPurchaseOrderById>>
  >;
  receivedById: number;
  items: Array<
    Omit<InsertReceiptItem, "receiptId"> & {
      closeRemaining?: boolean;
      closeReason?: string | null;
      closeNote?: string | null;
      closedById?: number | null;
      isFixedAsset?: boolean;
      isLeasing?: boolean;
      assetDetails?: FixedAssetDetail[];
    }
  >;
}) {
  const sourceItemsById = new Map(
    (params.purchaseOrderDetail.items ?? []).map((item: any) => [item.id, item])
  );

  // Transaction-level group and identity locks are acquired in a stable order
  // before resolving any item. This prevents duplicate reservations and avoids
  // deadlocks when concurrent receipts contain several substitutions.
  const substitutionLockData = params.items
    .map(item => {
      const sourceItem = item.sourceItemId
        ? sourceItemsById.get(item.sourceItemId)
        : null;
      return getReceiptSubstitutionLockData(sourceItem, item);
    })
    .filter(data => data !== null);
  const substitutionGroupCodes = Array.from(
    new Set(
      substitutionLockData
        .map(data => data.groupCode)
        .filter((groupCode): groupCode is string => Boolean(groupCode))
    )
  ).sort();
  for (const groupCode of substitutionGroupCodes) {
    await lockSapItemSequenceGroup(params.client, groupCode);
  }
  const substitutionIdentityLockKeys = Array.from(
    new Set(
      substitutionLockData
        .map(data => data.identityLockKey)
        .filter((lockKey): lockKey is string => Boolean(lockKey))
    )
  ).sort();
  for (const lockKey of substitutionIdentityLockKeys) {
    await params.client.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`
    );
  }

  return params.items.reduce<Promise<typeof params.items>>(
    async (pendingItems, item) => {
      const resolvedItems = await pendingItems;
      const sourceItem = item.sourceItemId
        ? sourceItemsById.get(item.sourceItemId)
        : null;
      const sourceCatalog = sourceItem?.catalogItem ?? null;

      if (
        !sourceItem ||
        sourceCatalog?.tipoArticulo !== 1 ||
        sourceItem.isFixedAsset === true
      ) {
        resolvedItems.push(item);
        return resolvedItems;
      }

      const requestedSapItemCode =
        sourceItem.currentSapItemCode ??
        sourceItem.originalSapItemCode ??
        sourceCatalog.itemCode ??
        null;
      const requestedBrand = normalizeReceiptArticleValue(
        sourceItem.brand ?? sourceCatalog.brand
      );
      const requestedPartNumber = normalizeReceiptArticleValue(
        sourceItem.partNumber ?? sourceCatalog.partNumber
      );
      const receivedBrand = normalizeReceiptArticleValue(
        item.receivedBrand ?? requestedBrand
      );
      const receivedPartNumber = normalizeReceiptArticleValue(
        item.receivedPartNumber ?? requestedPartNumber
      );
      const isSubstitution = isReceiptArticleSubstitution({
        requested: {
          brand: requestedBrand,
          partNumber: requestedPartNumber,
        },
        received: {
          brand: receivedBrand,
          partNumber: receivedPartNumber,
        },
      });

      const snapshot = {
        requestedItemName: sourceItem.itemName,
        requestedSapItemCode,
        requestedBrand: requestedBrand || null,
        requestedPartNumber: requestedPartNumber || null,
        receivedBrand: receivedBrand || null,
        receivedPartNumber: receivedPartNumber || null,
        isSubstitution,
      };

      if (!isSubstitution) {
        resolvedItems.push({
          ...item,
          ...snapshot,
          sapItemCode: requestedSapItemCode,
          receivedArticleId: sourceCatalog.id,
          itemName: sourceCatalog.description || sourceItem.itemName,
        });
        return resolvedItems;
      }

      if (!receivedBrand || !receivedPartNumber) {
        throw new Error(
          `Complete la marca y el número de parte recibidos de ${sourceItem.itemName}`
        );
      }

      const normalizedBrand = normalizeReceiptArticleIdentity(receivedBrand);
      const normalizedPartNumber =
        normalizeReceiptArticleIdentity(receivedPartNumber);

      const matchingArticles = await params.client
        .select()
        .from(sapCatalog)
        .where(
          and(
            sql`lower(regexp_replace(trim(coalesce(${sapCatalog.brand}, '')), '\\s+', ' ', 'g')) = ${normalizedBrand}`,
            sql`lower(regexp_replace(trim(coalesce(${sapCatalog.partNumber}, '')), '\\s+', ' ', 'g')) = ${normalizedPartNumber}`
          )
        )
        .orderBy(asc(sapCatalog.id));
      const activeMatches = matchingArticles.filter(
        (article: any) => article.isActive === true
      );
      const candidateSapItemCode = item.sapItemCode?.trim() || null;
      let receivedArticle =
        activeMatches.find(
          (article: any) =>
            normalizeReceiptArticleIdentity(article.itemCode) ===
            normalizeReceiptArticleIdentity(candidateSapItemCode)
        ) ?? null;

      if (!receivedArticle && activeMatches.length === 1) {
        receivedArticle = activeMatches[0];
      }
      if (!receivedArticle && activeMatches.length > 1) {
        throw new Error(
          `Hay varios artículos activos con marca ${receivedBrand} y parte ${receivedPartNumber}; ingrese el SAP de la coincidencia correcta`
        );
      }
      if (!receivedArticle && matchingArticles.length > 0) {
        throw new Error(
          `El artículo con marca ${receivedBrand} y parte ${receivedPartNumber} está inactivo`
        );
      }

      if (!receivedArticle) {
        const buildArticleValues = (itemCode: string) => ({
          itemCode,
          description: normalizeArticleDescription(
            sourceCatalog.description || sourceItem.itemName
          ),
          itemGroup: sourceCatalog.itemGroup,
          unit:
            normalizeUnitValue(item.unit) ??
            normalizeUnitValue(sourceItem.unit) ??
            normalizeUnitValue(sourceCatalog.unit),
          financialGroupCode: sourceCatalog.financialGroupCode,
          brand: receivedBrand,
          partNumber: receivedPartNumber,
          tipoArticulo: sourceCatalog.tipoArticulo,
          projectId: sourceCatalog.projectId,
          allowsTaxWithholding: sourceCatalog.allowsTaxWithholding,
          isActive: true,
          createdById: params.receivedById,
          updatedById: params.receivedById,
        });

        const groupCode = extractSapItemGroupCode(sourceCatalog.itemGroup);
        if (!groupCode) {
          throw new Error(
            `El grupo SAP de ${sourceItem.itemName} debe iniciar con 4 dígitos para generar el código automáticamente`
          );
        }

        receivedArticle = await allocateNextSapItemCode({
          itemGroup: sourceCatalog.itemGroup,
          // Re-acquiring the transaction lock is intentional defense in
          // depth. All group locks were already taken in sorted order above,
          // and PostgreSQL keeps this lock through the final receipt commit.
          withGroupLock: async (lockedGroupCode, allocate) => {
            await lockSapItemSequenceGroup(params.client, lockedGroupCode);
            return allocate();
          },
          findLatestItemCode: lockedGroupCode =>
            getLatestSapItemCode(params.client, lockedGroupCode),
          tryInsert: async generatedSapItemCode => {
            const [insertedArticle] = await params.client
              .insert(sapCatalog)
              .values(buildArticleValues(generatedSapItemCode))
              .onConflictDoNothing({ target: sapCatalog.itemCode })
              .returning();
            return insertedArticle ?? null;
          },
        });
      }

      if (receivedArticle.tipoArticulo !== 1) {
        throw new Error(
          `El artículo ${receivedArticle.itemCode} no es un artículo normal de inventario`
        );
      }

      resolvedItems.push({
        ...item,
        ...snapshot,
        sapItemCode: receivedArticle.itemCode,
        receivedArticleId: receivedArticle.id,
        itemName: receivedArticle.description,
        receivedBrand: receivedArticle.brand ?? receivedBrand,
        receivedPartNumber: receivedArticle.partNumber ?? receivedPartNumber,
      });
      return resolvedItems;
    },
    Promise.resolve([])
  );
}

async function lockTransferForReceipt(database: any, transferId: number) {
  const [transfer] = await database
    .select({ id: transfers.id, status: transfers.status })
    .from(transfers)
    .where(eq(transfers.id, transferId))
    .for("update");
  if (!transfer) {
    throw new Error("Traslado no encontrado");
  }
  if (
    !["confirmado", "en_transito", "parcialmente_recibido"].includes(
      transfer.status
    )
  ) {
    throw new Error(
      "Solo se pueden recibir traslados confirmados o con saldo pendiente"
    );
  }
  return transfer;
}

export async function registerReceipt(
  data: Omit<InsertReceipt, "receiptNumber"> & {
    emissionDeadline?: Date | null;
  },
  items: Array<
    Omit<InsertReceiptItem, "receiptId"> & {
      closeRemaining?: boolean;
      foreignAllocations?: ForeignReceiptAllocation[];
      expectedReceivedQuantity?: string;
      expectedSourceStorageLocation?: string | null;
      closeReason?: string | null;
      closeNote?: string | null;
      closedById?: number | null;
      isFixedAsset?: boolean;
      isLeasing?: boolean;
      assetDetails?: FixedAssetDetail[];
    }
  >,
  otherCharges?: ReceiptOtherChargeInput[]
): Promise<{
  id: number;
  receiptNumber: string;
  status: "cierre_incompleto" | "pendiente" | "parcial" | "completa";
  invoiceId?: number;
  invoiceDocumentNumber?: string;
}> {
  if (!databaseTransactionScope.getStore()) {
    const rootDb = await getDb();
    if (!rootDb) throw new Error("DB not available");
    return rootDb.transaction(transactionDb =>
      databaseTransactionScope.run(transactionDb as any, () =>
        registerReceipt(data, items, otherCharges)
      )
    );
  }

  const db = await getDb();
  if (!db) throw new Error("DB not available");

  let purchaseOrderDetailForReceipt: Awaited<
    ReturnType<typeof getPurchaseOrderById>
  > = undefined;
  let transferDetailForReceipt: Awaited<ReturnType<typeof getTransferById>>;
  let receiptBillingAuthorizationId: number | null = null;
  if (data.sourceType === "purchase_order") {
    // Count, grant/revoke and consumption share this lock until commit.
    await purchaseOrderBilling.lockPurchaseOrderForBilling(db, data.sourceId);
    purchaseOrderDetailForReceipt = await getPurchaseOrderById(data.sourceId);
    if (!purchaseOrderDetailForReceipt) {
      throw new Error("Orden de compra no encontrada");
    }
    if (purchaseOrderDetailForReceipt.purchaseOrder.appliesContract) {
      if (!["emitida", "enviada", "parcialmente_recibida", "recibida"].includes(purchaseOrderDetailForReceipt.purchaseOrder.status)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Solo se pueden recibir contratos emitidos" });
      }
      const decision = getContractBillingDecision({
        contractSummary: purchaseOrderDetailForReceipt.contractSummary,
        contractEndDate: purchaseOrderDetailForReceipt.purchaseOrder.contractEndDate,
        documentDate: data.documentDate,
      });
      if (!decision.allowed) throw new TRPCError({ code: "BAD_REQUEST", message: decision.error! });
      receiptBillingAuthorizationId = decision.authorizationId;
    }

    if (data.isFiscalDocument) {
      await assertSupplierFiscalInvoiceNumberAvailable({
        supplierId: purchaseOrderDetailForReceipt.purchaseOrder.supplierId,
        invoiceNumber: data.invoiceNumber,
      });
    }

    const purchaseOrderDetailItemsById = new Map(
      (purchaseOrderDetailForReceipt.items ?? []).map((detailItem: any) => [
        detailItem.id,
        detailItem,
      ])
    );
    const isNonInventoryPurchaseOrderItem = async (item: {
      sourceItemId?: number | null;
      sapItemCode?: string | null;
      isFixedAsset?: boolean | null;
    }) => {
      if (item.sourceItemId) {
        const detailItem = purchaseOrderDetailItemsById.get(item.sourceItemId);
        return isPurchaseOrderNonInventoryLine({
          item,
          sourceItem: detailItem,
        });
      }

      const sapItemCode = item.sapItemCode?.trim();
      const catalogItem = sapItemCode
        ? await lookupSapItemByCode(sapItemCode)
        : null;
      return isPurchaseOrderNonInventoryLine({
        item,
        sourceItem: sapItemCode ? { sapItemCode } : null,
        catalogItem,
      });
    };

    const receivedAssetsInBatch = new Map<number, number>();
    for (const item of items) {
      const quantity = parseDecimal(item.quantityReceived);
      if (quantity <= 0) continue;
      const source = item.sourceItemId && purchaseOrderDetailItemsById.get(item.sourceItemId);
      if (source && source.isFixedAsset) {
        const claimed = receivedAssetsInBatch.get(source.id) ?? 0;
        const article = source.fixedAssetArticles[source.fixedAssetReceivedQuantity + claimed];
        // The OC is now locked. A concurrent receipt may have taken the unit
        // selected when the form was submitted, even if another unit remains.
        if (
          source.fixedAssetStatus !== "resuelto" ||
          quantity !== 1 || claimed + quantity > getOpenQuantity(source) ||
          (item.expectedReceivedQuantity !== undefined &&
            parseDecimal(item.expectedReceivedQuantity) !== parseDecimal(source.receivedQuantity)) ||
          (source.fixedAssetArticles.length > 0 &&
            (!article || article.itemCode !== item.sapItemCode))
        ) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Actualice la recepción para comprobar el código y la cantidad disponible de ${source.itemName}.`,
          });
        }
        receivedAssetsInBatch.set(source.id, claimed + quantity);
      }
      if (await isNonInventoryPurchaseOrderItem(item)) continue;
      if (!item.warehouseId) {
        throw new Error(`Seleccione almacén destino para ${item.itemName}`);
      }
    }

    if (purchaseOrderDetailForReceipt.purchaseOrder.purchaseType === "extranjera") {
      const nonStockIds = new Set<number>((purchaseOrderDetailForReceipt.items ?? [])
        .filter((line: any) => isPurchaseOrderNonInventoryLine({ sourceItem: line, item: line, catalogItem: line.catalogItem }))
        .map((line: any) => line.id));
      await checkForeignReceiptAllocations(db, data.sourceId, items, false, nonStockIds);
    } else if (items.some(item => item.foreignAllocations?.length)) {
      throw new Error("El reparto físico requiere una orden extranjera.");
    }
    items = await resolvePurchaseOrderReceiptArticles({
      client: db,
      purchaseOrderDetail: purchaseOrderDetailForReceipt!,
      receivedById: data.receivedById,
      items,
    });
  } else if (data.sourceType === "transfer") {
    if (items.some(item => item.foreignAllocations?.length)) throw new Error("El traslado no admite repartos de compra.");
    await lockTransferForReceipt(db, data.sourceId);

    transferDetailForReceipt = await getTransferById(data.sourceId);
    if (!transferDetailForReceipt?.transferRequest) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Traslado no encontrado",
      });
    }
    const request = transferDetailForReceipt.transferRequest;
    const movementKind = getTransferMovementKind(
      request,
      transferDetailForReceipt.items
    );
    if (movementKind === "mixed") {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "Separe las reubicaciones internas y los traslados entre bodegas o proyectos",
      });
    }
    if (movementKind === "internal") {
      if (process.env.INTERNAL_RELOCATIONS_ENABLED === "false") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Las reubicaciones internas están deshabilitadas temporalmente",
        });
      }
      if (data.projectId !== request.destinationProjectId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "La reubicación debe conservar el proyecto de origen",
        });
      }
      if (getInternalRelocationReason(request).length < 3) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "El traslado interno necesita un motivo",
        });
      }
      // Serialize internal receipts in a warehouse, including creation of a new
      // destination row, before taking stock row locks. Other operations still
      // contend on the existing inventory locks when they consume that stock.
      await db.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`buildreq:internal-relocation:${request.destinationWarehouseId}`}, 0))`
      );
      const sources = new Map(
        transferDetailForReceipt.items.map(line => [line.id, line])
      );
      const seen = new Set<number>();
      const stockEntries: TransferStockValidationEntry[] = [];
      for (const item of items) {
        const source = item.sourceItemId
          ? sources.get(item.sourceItemId)
          : undefined;
        if (!source || seen.has(source.id)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "La recepción incluye una línea inexistente o repetida",
          });
        }
        seen.add(source.id);
        const quantity = Number(item.quantityReceived);
        const pending = getTransferOpenQuantity(source);
        if (
          !/^\d+(?:\.\d{1,2})?$/.test(item.quantityReceived.trim()) ||
          !Number.isFinite(quantity) ||
          quantity < 0 ||
          quantity > pending
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "La cantidad a reubicar supera el saldo pendiente del traslado",
          });
        }
        if (
          source.receiptClosed ||
          (pending <= 0 && (quantity > 0 || item.closeRemaining))
        ) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "La línea de reubicación ya fue recibida o cerrada",
          });
        }
        if (
          item.expectedReceivedQuantity === undefined ||
          !Number.isFinite(Number(item.expectedReceivedQuantity)) ||
          toDecimalString(item.expectedReceivedQuantity) !==
            toDecimalString(source.receivedQuantity) ||
          (item.expectedSourceStorageLocation !== undefined &&
            !sameStorageLocation(
              item.expectedSourceStorageLocation,
              source.sourceStorageLocation
            ))
        ) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "La línea cambió desde que abrió la recepción. Actualice el traslado antes de registrar otra vez",
          });
        }
        if (quantity > 0) {
          const error = getInternalRelocationDestinationError(
            request,
            source,
            item.warehouseId,
            item.storageLocation
          );
          if (error) throw new TRPCError({ code: "BAD_REQUEST", message: error });
          if (item.isFixedAsset || item.isLeasing) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "La reubicación no puede cambiar la clasificación del artículo",
            });
          }
          stockEntries.push({
            item: source,
            transferQuantity: quantity,
            sourceProjectId: source.sourceProjectId ?? null,
            sourceWarehouseId: source.sourceWarehouseId,
            sourceStorageLocation: source.sourceStorageLocation,
          });
        }
        // Persist the source identity, not an editable name/SAP/unit supplied by
        // the browser. Only the received quantity and destination can change.
        item.sapItemCode = source.sapItemCode;
        item.itemName = source.itemName;
        item.unit = source.unit;
        item.quantityExpected = toDecimalString(pending);
        item.storageLocation = normalizeInventoryStorageLocation(
          item.storageLocation
        );
      }
      if (
        !items.some(
          item => Number(item.quantityReceived) > 0 || item.closeRemaining
        )
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Ingrese una cantidad mayor que cero o cierre un saldo pendiente",
        });
      }
      await assertAggregatedTransferStockAvailability(stockEntries);
    } else {
      for (const item of items) {
        const source = transferDetailForReceipt.items.find(
          line => line.id === item.sourceItemId
        );
        if (
          source &&
          Number(item.quantityReceived) > 0 &&
          isSameTransferScope(request, source, item.warehouseId)
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "No se puede ingresar a la misma bodega/proyecto de origen desde una requisición o devolución",
          });
        }
      }
    }

    for (const item of items) {
      if (parseDecimal(item.quantityReceived) <= 0) continue;
      if (!item.warehouseId) {
        throw new Error(`Seleccione almacén destino para ${item.itemName}`);
      }
    }
  }

  let receiptNumberProjectId = data.projectId ?? null;
  if (!receiptNumberProjectId) {
    if (data.sourceType === "purchase_order") {
      receiptNumberProjectId =
        purchaseOrderDetailForReceipt?.purchaseOrder.projectId ?? null;
    } else {
      const transferDetailForNumber = await getTransferById(data.sourceId);
      receiptNumberProjectId =
        transferDetailForNumber?.transferRequest?.projectId ?? null;
    }
  }
  if (!receiptNumberProjectId) {
    throw new Error("No se pudo determinar el correlativo de la recepción");
  }

  const receiptNumber = await generateReceiptNumber(receiptNumberProjectId);
  const totalExpected = items.reduce(
    (sum, item) => sum + parseDecimal(item.quantityExpected),
    0
  );
  const totalReceived = items.reduce(
    (sum, item) => sum + parseDecimal(item.quantityReceived),
    0
  );
  const hasIncompleteClosure = items.some(item => item.closeRemaining);
  const status = hasIncompleteClosure
    ? "cierre_incompleto"
    : totalReceived === 0
      ? "pendiente"
      : totalReceived < totalExpected
        ? "parcial"
        : "completa";
  const receiptData = data;

  const [existingDraft] = await db
    .select({ id: receipts.id, receiptNumber: receipts.receiptNumber })
    .from(receipts)
    .where(
      and(
        eq(receipts.sourceType, data.sourceType),
        eq(receipts.sourceId, data.sourceId),
        data.projectId === null || data.projectId === undefined
          ? isNull(receipts.projectId)
          : eq(receipts.projectId, data.projectId),
        eq(receipts.status, "borrador")
      )
    )
    .limit(1);

  const [created] = existingDraft
    ? await db
        .update(receipts)
        .set({
          ...receiptData,
          status,
          updatedAt: new Date(),
        })
        .where(eq(receipts.id, existingDraft.id))
        .returning({ id: receipts.id })
    : await db
        .insert(receipts)
        .values({
          ...receiptData,
          receiptNumber,
          status,
        })
        .returning({ id: receipts.id });

  if (existingDraft) {
    await db.delete(receiptItems).where(eq(receiptItems.receiptId, created.id));
    await db
      .delete(receiptOtherCharges)
      .where(eq(receiptOtherCharges.receiptId, created.id));
  }

  let insertedReceiptItems: Array<
    Omit<InsertReceiptItem, "receiptId"> & {
      insertedReceiptItemId: number;
    }
  > = [];
  if (items.length > 0) {
    insertedReceiptItems = await db
      .insert(receiptItems)
      .values(
        items.map(item => {
          const {
            foreignAllocations: _foreignAllocations,
            closeRemaining: _closeRemaining,
            expectedReceivedQuantity: _expectedReceivedQuantity,
            expectedSourceStorageLocation: _expectedSourceStorageLocation,
            closeReason: _closeReason,
            closeNote: _closeNote,
            closedById: _closedById,
            ...receiptItem
          } = item;

          return {
            ...receiptItem,
            receiptId: created.id,
          };
        })
      )
      .returning({
        insertedReceiptItemId: receiptItems.id,
        sourceItemId: receiptItems.sourceItemId,
        sapItemCode: receiptItems.sapItemCode,
        warehouseId: receiptItems.warehouseId,
        storageLocation: receiptItems.storageLocation,
        itemName: receiptItems.itemName,
        quantityExpected: receiptItems.quantityExpected,
        quantityReceived: receiptItems.quantityReceived,
        unit: receiptItems.unit,
        unitPrice: receiptItems.unitPrice,
        taxCode: receiptItems.taxCode,
        additionalTaxCodes: receiptItems.additionalTaxCodes,
        taxBreakdown: receiptItems.taxBreakdown,
        subtotal: receiptItems.subtotal,
        taxAmount: receiptItems.taxAmount,
        total: receiptItems.total,
        targetType: receiptItems.targetType,
        subProjectId: receiptItems.subProjectId,
        fixedAssetSapItemCode: receiptItems.fixedAssetSapItemCode,
        fixedAssetName: receiptItems.fixedAssetName,
        isFixedAsset: receiptItems.isFixedAsset,
        isLeasing: receiptItems.isLeasing,
        assetDetails: receiptItems.assetDetails,
        notes: receiptItems.notes,
        createdAt: receiptItems.createdAt,
      });
  }

  if (items.some(item => item.foreignAllocations?.length)) {
    await storeForeignReceiptAllocations(db, items, insertedReceiptItems.map(item => ({
      id: item.insertedReceiptItemId, sourceItemId: item.sourceItemId ?? null,
    })));
  }

  let insertedOtherCharges: InsertedReceiptOtherCharge[] = [];
  const normalizedOtherCharges = normalizeReceiptOtherChargesForInsert(
    data.sourceType === "purchase_order" ? otherCharges : undefined
  );
  if (normalizedOtherCharges.length > 0) {
    insertedOtherCharges = await db
      .insert(receiptOtherCharges)
      .values(
        normalizedOtherCharges.map(charge => ({
          ...charge,
          receiptId: created.id,
        }))
      )
      .returning({
        insertedReceiptOtherChargeId: receiptOtherCharges.id,
        concept: receiptOtherCharges.concept,
        amount: receiptOtherCharges.amount,
        createdAt: receiptOtherCharges.createdAt,
      });
  }

  let createdInvoice: { id: number; invoiceDocumentNumber: string } | undefined;
  if (data.sourceType === "purchase_order") {
    const purchaseOrderDetail = purchaseOrderDetailForReceipt;
    if (!purchaseOrderDetail) {
      throw new Error("Orden de compra no encontrada");
    }

    createdInvoice = await createInvoiceFromPurchaseOrderReceipt({
      receiptId: created.id,
      purchaseOrderDetail,
      receiptData: data,
      receiptItems: insertedReceiptItems,
      receiptOtherCharges: insertedOtherCharges,
    });
    await recordReceiptArticleCosts(db, created.id);
    if (receiptBillingAuthorizationId !== null) {
      await purchaseOrderBilling.recordPurchaseOrderBillingUse(db, {
        authorizationId: receiptBillingAuthorizationId,
        purchaseOrderId: data.sourceId,
        invoiceId: createdInvoice.id,
        receiptId: created.id,
        documentDate: data.documentDate!,
        contractSummary: purchaseOrderDetail.contractSummary,
        contractEndDate: purchaseOrderDetail.purchaseOrder.contractEndDate!,
      });
    }
  }

  if (data.sourceType === "purchase_order") {
    const purchaseOrderDetail = purchaseOrderDetailForReceipt;
    if (!purchaseOrderDetail) {
      throw new Error("Orden de compra no encontrada");
    }
    const purchaseOrderDetailItemsById = new Map(
      (purchaseOrderDetail.items ?? []).map((detailItem: any) => [
        detailItem.id,
        detailItem,
      ])
    );
    const isNonInventoryPurchaseOrderItem = async (item: {
      sourceItemId?: number | null;
      sapItemCode?: string | null;
      isFixedAsset?: boolean | null;
    }) => {
      if (item.sourceItemId) {
        const detailItem = purchaseOrderDetailItemsById.get(item.sourceItemId);
        return isPurchaseOrderNonInventoryLine({
          item,
          sourceItem: detailItem,
        });
      }

      const sapItemCode = item.sapItemCode?.trim();
      const catalogItem = sapItemCode
        ? await lookupSapItemByCode(sapItemCode)
        : null;
      return isPurchaseOrderNonInventoryLine({
        item,
        sourceItem: sapItemCode ? { sapItemCode } : null,
        catalogItem,
      });
    };

    for (const item of items) {
      if (!item.sourceItemId) {
        if (await isNonInventoryPurchaseOrderItem(item)) {
          continue;
        }
        await addInventoryStock({
          sapItemCode: item.sapItemCode ?? null,
          itemName: item.itemName,
          unit: item.unit,
          projectId: data.projectId ?? null,
          warehouseId: item.warehouseId,
          storageLocation: item.storageLocation ?? null,
          quantity: item.quantityReceived,
        });
        continue;
      }

      const [existingItem] = await db
        .select()
        .from(purchaseOrderItems)
        .where(eq(purchaseOrderItems.id, item.sourceItemId))
        .limit(1);
      if (!existingItem) continue;
      const isNonInventoryLine = await isNonInventoryPurchaseOrderItem(item);
      const nextReceived =
        parseDecimal(existingItem.receivedQuantity) +
        parseDecimal(item.quantityReceived);
      await updatePurchaseOrderItem(existingItem.id, {
        receivedQuantity: toDecimalString(nextReceived),
      });

      if (existingItem.purchaseRequestItemId) {
        const [purchaseRequestItem] = await db
          .select()
          .from(purchaseRequestItems)
          .where(
            eq(purchaseRequestItems.id, existingItem.purchaseRequestItemId)
          )
          .limit(1);

        if (purchaseRequestItem) {
          const nextPurchaseRequestReceived =
            parseDecimal(purchaseRequestItem.receivedQuantity) +
            parseDecimal(item.quantityReceived);

          await updatePurchaseRequestItem(purchaseRequestItem.id, {
            receivedQuantity: toDecimalString(nextPurchaseRequestReceived),
          });
        }
      }

      if (existingItem.materialRequestItemId) {
        const [requestItem] = await db
          .select()
          .from(requestItems)
          .where(eq(requestItems.id, existingItem.materialRequestItemId))
          .limit(1);

        if (requestItem) {
          const requestedQuantity = parseDecimal(requestItem.quantity);
          const nextDelivered = Math.min(
            parseDecimal(requestItem.deliveredQuantity) +
              parseDecimal(item.quantityReceived),
            requestedQuantity
          );
          const nextStatus =
            nextDelivered <= 0
              ? "pendiente"
              : nextDelivered < requestedQuantity
                ? "parcial"
                : "completo";

          await db
            .update(requestItems)
            .set({
              deliveredQuantity: toDecimalString(nextDelivered),
              status: nextStatus,
              updatedAt: new Date(),
            })
            .where(eq(requestItems.id, requestItem.id));
        }
      }

      if (!isNonInventoryLine) {
        const allocationParts = item.foreignAllocations;
        const destinations = allocationParts?.length
          ? allocationParts
          : [{ projectId: data.projectId ?? null, quantity: item.quantityReceived }];
        for (const part of destinations) await addInventoryStock({
          sapItemCode:
            item.sapItemCode ??
            existingItem.currentSapItemCode ??
            existingItem.originalSapItemCode,
          itemName: item.itemName,
          unit: item.unit ?? existingItem.unit,
          projectId: part.projectId,
          warehouseId: item.warehouseId,
          storageLocation: item.storageLocation ?? null,
          quantity: part.quantity,
          allowUnlinkedSharedWarehouse: Boolean(allocationParts?.length),
        });
      }
    }
    await syncPurchaseOrderReceiptStatus(data.sourceId);

    const materialRequestIds = Array.from(
      new Set(
        (purchaseOrderDetail.items ?? [])
          .map((orderItem: any) => orderItem.materialRequestItemId)
          .filter(
            (value: unknown): value is number => typeof value === "number"
          )
      )
    );
    if (materialRequestIds.length > 0) {
      const requestRows = await db
        .select({
          requestId: requestItems.requestId,
        })
        .from(requestItems)
        .where(inArray(requestItems.id, materialRequestIds));

      for (const requestId of Array.from(
        new Set(requestRows.map(row => row.requestId))
      )) {
        await syncMaterialRequestFulfillmentStatus(
          requestId,
          data.receivedById
        );
      }
    }
  } else {
    const transferDetail =
      transferDetailForReceipt ?? (await getTransferById(data.sourceId));
    if (transferDetail?.transfer) {
      const destinationProjectId =
        transferDetail.transferRequest?.destinationType === "proyecto"
          ? transferDetail.transferRequest.destinationProjectId
          : null;
      const destinationInventoryProjectId =
        destinationProjectId ?? data.projectId;
      const affectedRequestIds = new Set<number>();
      // A posted import cost identifies stock received through a foreign distribution.
      const nationalizedItemIds = new Set(
        transferDetail.items
          .filter(item => item.nationalizedCost)
          .map(item => item.id)
      );

      for (const item of items) {
        if (!item.sourceItemId) continue;
        const [existingItem] = await db
          .select()
          .from(transferRequestItems)
          .where(eq(transferRequestItems.id, item.sourceItemId))
          .limit(1);
        if (!existingItem) continue;

        const receivedQuantity = parseDecimal(item.quantityReceived);
        const closeQuantity = item.closeRemaining
          ? Math.max(
              getTransferOpenQuantity(existingItem) - receivedQuantity,
              0
            )
          : 0;
        const nextReceived =
          parseDecimal(existingItem.receivedQuantity) + receivedQuantity;
        const nextReturned =
          parseDecimal(existingItem.returnedToOriginQuantity) + closeQuantity;

        const itemUpdate: Partial<InsertTransferRequestItem> = {
          receivedQuantity: toDecimalString(nextReceived),
          updatedAt: new Date(),
        };

        if (closeQuantity > 0) {
          itemUpdate.returnedToOriginQuantity = toDecimalString(nextReturned);
          itemUpdate.receiptClosed = true;
          itemUpdate.receiptClosedAt = new Date();
          itemUpdate.receiptClosedById = item.closedById ?? data.receivedById;
          itemUpdate.receiptCloseReason = item.closeReason?.trim() || null;
          itemUpdate.receiptCloseNote = item.closeNote?.trim() || null;
        }

        await db
          .update(transferRequestItems)
          .set(itemUpdate)
          .where(eq(transferRequestItems.id, existingItem.id));

        if (existingItem.materialRequestItemId) {
          const [requestItem] = await db
            .select()
            .from(requestItems)
            .where(eq(requestItems.id, existingItem.materialRequestItemId))
            .limit(1);

          if (requestItem) {
            const requestedQuantity = parseDecimal(requestItem.quantity);
            const currentDelivered = parseDecimal(
              requestItem.deliveredQuantity
            );
            const nextDelivered = Math.min(
              currentDelivered + receivedQuantity,
              requestedQuantity
            );

            affectedRequestIds.add(requestItem.requestId);

            if (closeQuantity > 0) {
              const closureNote = [
                `Cierre incompleto del traslado ${transferDetail.transfer.transferNumber}:`,
                `${toDecimalString(closeQuantity)} ${existingItem.unit ?? ""}`.trim(),
                "devuelto(s) al proyecto origen y regresado(s) a requisición.",
                item.closeReason ? `Motivo: ${item.closeReason}.` : null,
                item.closeNote ? `Nota: ${item.closeNote}` : null,
              ]
                .filter(Boolean)
                .join(" ");

              if (nextDelivered > 0) {
                await db
                  .update(requestItems)
                  .set({
                    quantity: toDecimalString(nextDelivered),
                    deliveredQuantity: toDecimalString(nextDelivered),
                    status: "completo",
                    updatedAt: new Date(),
                  })
                  .where(eq(requestItems.id, requestItem.id));

                await createRequestItem({
                  requestId: requestItem.requestId,
                  itemName: requestItem.itemName,
                  quantity: toDecimalString(closeQuantity),
                  unit: requestItem.unit,
                  approvalStatus: requestItem.approvalStatus,
                  approvedById: requestItem.approvedById,
                  approvedAt: requestItem.approvedAt,
                  rejectionReason: requestItem.rejectionReason,
                  sapItemCode: requestItem.sapItemCode,
                  sapItemDescription: requestItem.sapItemDescription,
                  assignedFlow: null,
                  deliveredQuantity: "0.00",
                  dispatchedQuantity: "0.00",
                  committedQuantity: requestItem.committedQuantity ?? "0.00",
                  projectStock: requestItem.projectStock ?? "0.00",
                  sapStock: requestItem.sapStock ?? "0.00",
                  warehouseExitNote: null,
                  status: "pendiente",
                  notes: [requestItem.notes, closureNote]
                    .filter(Boolean)
                    .join("\n"),
                });
              } else {
                await db
                  .update(requestItems)
                  .set({
                    quantity: toDecimalString(closeQuantity),
                    deliveredQuantity: "0.00",
                    dispatchedQuantity: "0.00",
                    assignedFlow: null,
                    status: "pendiente",
                    notes: [requestItem.notes, closureNote]
                      .filter(Boolean)
                      .join("\n"),
                    updatedAt: new Date(),
                  })
                  .where(eq(requestItems.id, requestItem.id));

                await db
                  .update(supplyFlowRecords)
                  .set({
                    status: "cancelado",
                    notes: closureNote,
                    updatedAt: new Date(),
                  })
                  .where(
                    and(
                      eq(supplyFlowRecords.requestItemId, requestItem.id),
                      eq(supplyFlowRecords.flowType, "traslado_proyecto"),
                      sql`${supplyFlowRecords.status} <> 'cancelado'`
                    )
                  );
              }
            } else {
              const nextStatus =
                nextDelivered <= 0
                  ? "pendiente"
                  : nextDelivered < requestedQuantity
                    ? "parcial"
                    : "completo";

              await db
                .update(requestItems)
                .set({
                  deliveredQuantity: toDecimalString(nextDelivered),
                  status: nextStatus,
                  updatedAt: new Date(),
                })
                .where(eq(requestItems.id, requestItem.id));
            }
          }
        }

        if (receivedQuantity > 0) {
          if (!existingItem.sourceWarehouseId) {
            throw new Error(
              `El traslado de ${existingItem.itemName} no tiene almacén origen completo`
            );
          }

          await consumeInventoryStock({
            sapItemCode: existingItem.sapItemCode,
            itemName: existingItem.itemName,
            projectId: existingItem.sourceProjectId ?? null,
            warehouseId: existingItem.sourceWarehouseId,
            storageLocation: existingItem.sourceStorageLocation ?? null,
            quantity: toDecimalString(receivedQuantity),
            allowUnlinkedSharedWarehouse: nationalizedItemIds.has(existingItem.id),
          });
        }

        await addInventoryStock({
          sapItemCode: existingItem.sapItemCode,
          itemName: existingItem.itemName,
          unit: existingItem.unit,
          projectId: destinationInventoryProjectId,
          warehouseId: item.warehouseId,
          storageLocation: item.storageLocation ?? null,
          quantity: item.quantityReceived,
        });
      }

      const updatedItems = await db
        .select()
        .from(transferRequestItems)
        .where(
          eq(
            transferRequestItems.transferRequestId,
            transferDetail.transferRequest?.id ?? 0
          )
        );
      const transferStatus = getTransferReceiptStatus(updatedItems);

      await db
        .update(transfers)
        .set({
          status: transferStatus,
          updatedAt: new Date(),
        })
        .where(eq(transfers.id, data.sourceId));

      if (transferDetail.transferRequest?.reverseLogisticId) {
        await updateReverseLogisticStatus(
          transferDetail.transferRequest.reverseLogisticId,
          transferStatus === "recibido" ? "recibida" : "en_transito",
          data.receivedById
        );
      }

      for (const requestId of Array.from(affectedRequestIds)) {
        await syncMaterialRequestFulfillmentStatus(
          requestId,
          data.receivedById
        );
      }
    }
  }

  return {
    id: created.id,
    receiptNumber: existingDraft?.receiptNumber ?? receiptNumber,
    status,
    invoiceId: createdInvoice?.id,
    invoiceDocumentNumber: createdInvoice?.invoiceDocumentNumber,
  };
}

export async function saveReceiptDraft(
  data: Omit<InsertReceipt, "receiptNumber" | "status">,
  items: Array<Omit<InsertReceiptItem, "receiptId"> & { foreignAllocations?: ForeignReceiptAllocation[] }>,
  otherCharges?: ReceiptOtherChargeInput[]
): Promise<{
  id: number;
  receiptNumber: string;
  status: (typeof receipts.$inferSelect)["status"];
  updated: boolean;
}> {
  if (!databaseTransactionScope.getStore()) {
    const rootDb = await getDb();
    if (!rootDb) throw new Error("DB not available");
    return rootDb.transaction(transactionDb =>
      databaseTransactionScope.run(transactionDb as any, () =>
        saveReceiptDraft(data, items, otherCharges)
      )
    );
  }

  const db = await getDb();
  if (!db) throw new Error("DB not available");
  if (data.sourceType === "transfer") {
    await lockTransferForReceipt(db, data.sourceId);
  } else {
    await purchaseOrderBilling.lockPurchaseOrderForBilling(db, data.sourceId);
    if (items.some(item => item.foreignAllocations?.length)) {
      const detail = await getPurchaseOrderById(data.sourceId);
      if (detail?.purchaseOrder.purchaseType !== "extranjera") throw new Error("El reparto físico requiere una orden extranjera.");
      const nonStockIds = new Set<number>((detail.items ?? [])
        .filter((line: any) => isPurchaseOrderNonInventoryLine({ sourceItem: line, item: line, catalogItem: line.catalogItem }))
        .map((line: any) => line.id));
      await checkForeignReceiptAllocations(db, data.sourceId, items, true, nonStockIds);
    }
  }

  const [existingDraft] = await db
    .select({ id: receipts.id, receiptNumber: receipts.receiptNumber })
    .from(receipts)
    .where(
      and(
        eq(receipts.sourceType, data.sourceType),
        eq(receipts.sourceId, data.sourceId),
        data.projectId === null || data.projectId === undefined
          ? isNull(receipts.projectId)
          : eq(receipts.projectId, data.projectId),
        eq(receipts.status, "borrador")
      )
    )
    .limit(1);

  let receiptNumberProjectId = data.projectId ?? null;
  if (!receiptNumberProjectId) {
    if (data.sourceType === "purchase_order") {
      const purchaseOrderDetail = await getPurchaseOrderById(data.sourceId);
      receiptNumberProjectId =
        purchaseOrderDetail?.purchaseOrder.projectId ?? null;
    } else {
      const transferDetail = await getTransferById(data.sourceId);
      receiptNumberProjectId =
        transferDetail?.transferRequest?.projectId ?? null;
    }
  }
  if (!receiptNumberProjectId) {
    throw new Error("No se pudo determinar el correlativo de la recepción");
  }

  const receiptNumber =
    existingDraft?.receiptNumber ??
    (await generateReceiptNumber(receiptNumberProjectId));
  const receiptData = {
    ...data,
    receiptNumber,
    status: "borrador" as const,
    updatedAt: new Date(),
  };

  const [draft] = existingDraft
    ? await db
        .update(receipts)
        .set(receiptData)
        .where(eq(receipts.id, existingDraft.id))
        .returning({
          id: receipts.id,
          receiptNumber: receipts.receiptNumber,
          status: receipts.status,
        })
    : await db.insert(receipts).values(receiptData).returning({
        id: receipts.id,
        receiptNumber: receipts.receiptNumber,
        status: receipts.status,
      });

  await db.delete(receiptItems).where(eq(receiptItems.receiptId, draft.id));
  await db
    .delete(receiptOtherCharges)
    .where(eq(receiptOtherCharges.receiptId, draft.id));

  if (items.length > 0) {
    const saved = await db.insert(receiptItems).values(
      items.map(({ foreignAllocations, ...item }) => ({ ...item, receiptId: draft.id }))
    ).returning({ id: receiptItems.id, sourceItemId: receiptItems.sourceItemId });
    await storeForeignReceiptAllocations(db, items, saved);
  }

  const normalizedOtherCharges = normalizeReceiptOtherChargesForInsert(
    data.sourceType === "purchase_order" ? otherCharges : undefined
  );
  if (normalizedOtherCharges.length > 0) {
    await db.insert(receiptOtherCharges).values(
      normalizedOtherCharges.map(charge => ({
        ...charge,
        receiptId: draft.id,
      }))
    );
  }

  return {
    ...draft,
    updated: Boolean(existingDraft),
  };
}

export async function listReceipts(filters?: {
  ids?: number[];
  projectId?: number;
  projectIds?: number[];
  sourceType?: string;
  status?: string;
}) {
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  if (filters?.ids)
    conditions.push(
      filters.ids.length > 0 ? inArray(receipts.id, filters.ids) : sql`false`
    );
  if (filters?.projectId)
    conditions.push(eq(receipts.projectId, filters.projectId));
  if (filters?.projectIds) {
    applyProjectScope(conditions, receipts.projectId, filters.projectIds);
  }
  if (filters?.sourceType)
    conditions.push(eq(receipts.sourceType, filters.sourceType as any));
  if (filters?.status)
    conditions.push(eq(receipts.status, filters.status as any));
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  return db
    .select({
      receipt: receipts,
      invoice: invoices,
      project: projects,
      purchaseOrder: purchaseOrders,
      supplier: suppliers,
    })
    .from(receipts)
    .leftJoin(projects, eq(receipts.projectId, projects.id))
    .leftJoin(
      purchaseOrders,
      and(
        eq(receipts.sourceType, "purchase_order" as any),
        eq(receipts.sourceId, purchaseOrders.id)
      )
    )
    .leftJoin(invoices, eq(invoices.receiptId, receipts.id))
    .leftJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
    .where(where)
    .orderBy(desc(receipts.createdAt), desc(receipts.id));
}

export async function getReceiptById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const voidedByUsers = alias(users, "receipt_voided_by_users");
  const rows = await db
    .select({
      receipt: receipts,
      invoice: invoices,
      project: projects,
      warehouse: warehouses,
      purchaseOrder: purchaseOrders,
      supplier: suppliers,
      receivedBy: selectPublicUserColumns(users),
      voidedBy: selectPublicUserColumns(voidedByUsers),
    })
    .from(receipts)
    .leftJoin(projects, eq(receipts.projectId, projects.id))
    .leftJoin(warehouses, eq(projects.warehouseId, warehouses.id))
    .leftJoin(
      purchaseOrders,
      and(
        eq(receipts.sourceType, "purchase_order" as any),
        eq(receipts.sourceId, purchaseOrders.id)
      )
    )
    .leftJoin(invoices, eq(invoices.receiptId, receipts.id))
    .leftJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
    .leftJoin(users, eq(receipts.receivedById, users.id))
    .leftJoin(voidedByUsers, eq(receipts.voidedById, voidedByUsers.id))
    .where(eq(receipts.id, id))
    .limit(1);
  if (!rows[0]) return undefined;
  const itemRows = await db
    .select({
      item: receiptItems,
      warehouse: warehouses,
      targetSubproject: projectSubprojects,
    })
    .from(receiptItems)
    .leftJoin(warehouses, eq(receiptItems.warehouseId, warehouses.id))
    .leftJoin(
      projectSubprojects,
      eq(receiptItems.subProjectId, projectSubprojects.id)
    )
    .where(eq(receiptItems.receiptId, id))
    .orderBy(asc(receiptItems.id));
  const otherCharges = await db
    .select()
    .from(receiptOtherCharges)
    .where(eq(receiptOtherCharges.receiptId, id))
    .orderBy(asc(receiptOtherCharges.id));
  const parts = rows[0].purchaseOrder?.purchaseType === "extranjera"
    ? await readForeignReceiptAllocations(db, id) : new Map<number, ForeignReceiptAllocation[]>();
  const items = itemRows.map(({ item, warehouse, targetSubproject }) => ({
    ...item,
    foreignAllocations: parts.get(item.id) ?? [],
    warehouse: warehouse ? mapWarehouseSummary(warehouse) : null,
    target: mapMaterialRequestTarget(item, targetSubproject),
  }));
  return { ...rows[0], items, otherCharges };
}

// ============================================================
// SALES TAXES
// ============================================================
export type SalesTaxListFilters = {
  search?: string;
  isActive?: boolean;
  page?: number;
  pageSize?: number;
};

function normalizeSalesTaxCode(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function defaultSalesTaxRows() {
  return DEFAULT_SALES_TAXES.map((tax, index) => ({
    id: index + 1,
    taxCode: tax.taxCode,
    description: tax.description,
    shortLabel: tax.shortLabel ?? tax.description,
    ratePercent: toRateString(tax.ratePercent),
    taxType: tax.taxType,
    fiscalCategory: tax.fiscalCategory,
    isActive: tax.isActive !== false,
    displayOrder: tax.displayOrder ?? (index + 1) * 10,
    appliesToTaxCodes: parsePurchaseOrderAdditionalTaxCodes(
      tax.appliesToTaxCodes
    ),
    note: null,
    erpCode: null,
    financialGroupCode: null,
    financialGroupDescription: null,
    financialN2: null,
    financialN4: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  }));
}

function salesTaxRowsToCatalog(rows: Array<any>): SalesTaxCatalogItem[] {
  return rows.map(row => ({
    taxCode: row.taxCode,
    description: row.description,
    shortLabel: row.shortLabel,
    ratePercent: row.ratePercent,
    taxType: row.taxType,
    fiscalCategory: row.fiscalCategory,
    isActive: row.isActive,
    displayOrder: row.displayOrder,
    appliesToTaxCodes: parsePurchaseOrderAdditionalTaxCodes(
      row.appliesToTaxCodes
    ),
  }));
}

function buildSalesTaxWhere(filters?: SalesTaxListFilters) {
  const conditions = [];

  if (filters?.search?.trim()) {
    const search = `%${filters.search.trim()}%`;
    conditions.push(
      or(
        ilike(salesTaxes.taxCode, search),
        ilike(salesTaxes.description, search),
        ilike(salesTaxes.shortLabel, search),
        ilike(salesTaxes.erpCode, search),
        ilike(salesTaxes.note, search),
        ilike(salesTaxes.financialGroupCode, search),
        ilike(financialGroups.level4Code, search),
        ilike(financialGroups.codN2, search),
        ilike(financialGroups.financialGroupDescription, search)
      )!
    );
  }

  if (filters?.isActive !== undefined) {
    conditions.push(eq(salesTaxes.isActive, filters.isActive));
  }

  return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function listSalesTaxes(filters?: SalesTaxListFilters) {
  const db = await getDb();
  const requestedPage = Math.max(filters?.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters?.pageSize ?? 25, 10), 200);

  if (!db) {
    const items = defaultSalesTaxRows().filter(
      row =>
        filters?.isActive === undefined || row.isActive === filters.isActive
    );
    return {
      items,
      total: items.length,
      page: 1,
      pageSize,
      totalPages: 1,
    };
  }

  const where = buildSalesTaxWhere(filters);
  const [totalResult] = await db
    .select({ count: count() })
    .from(salesTaxes)
    .leftJoin(financialGroups, eq(financialGroups.financialGroupCode, salesTaxes.financialGroupCode))
    .where(where);
  const total = totalResult?.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const items = await db
    .select({
      ...getTableColumns(salesTaxes), financialGroupDescription: financialGroups.financialGroupDescription,
      financialN2: financialGroups.codN2,
      financialN4: sql<string | null>`coalesce(${financialGroups.level4Code}, ${financialGroups.financialGroupCode})`,
    })
    .from(salesTaxes)
    .leftJoin(financialGroups, eq(financialGroups.financialGroupCode, salesTaxes.financialGroupCode))
    .where(where)
    .orderBy(asc(salesTaxes.displayOrder), asc(salesTaxes.taxCode))
    .limit(pageSize)
    .offset(offset);

  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
  };
}

export async function listActiveSalesTaxes() {
  const db = await getDb();
  if (!db) return defaultSalesTaxRows();

  return db
    .select()
    .from(salesTaxes)
    .where(eq(salesTaxes.isActive, true))
    .orderBy(asc(salesTaxes.displayOrder), asc(salesTaxes.taxCode));
}

export async function getActiveSalesTaxCatalog() {
  return salesTaxRowsToCatalog(await listActiveSalesTaxes());
}

async function validateSalesTaxFinancialGroup(
  tx: Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "execute">,
  code: string | null | undefined,
  currentCode?: string | null
) {
  if (!code) return;
  const result = await tx.execute(sql`select 1 from "financialGroups"
    where "financialGroupCode" = ${code}
      and ("isActive" or "financialGroupCode" = ${currentCode ?? null})
    for share`);
  if (!result.rows.length)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Seleccione un grupo financiero activo",
    });
}

export async function createSalesTax(
  data: Pick<
    InsertSalesTax,
    | "taxCode"
    | "description"
    | "shortLabel"
    | "ratePercent"
    | "taxType"
    | "fiscalCategory"
    | "isActive"
    | "displayOrder"
    | "appliesToTaxCodes"
    | "note"
    | "erpCode"
    | "financialGroupCode"
  >
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    await validateSalesTaxFinancialGroup(tx, data.financialGroupCode);
    const taxCode = normalizeSalesTaxCode(data.taxCode);
    if (!taxCode)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Ingrese un código con letras o números",
      });
    const [created] = await tx
      .insert(salesTaxes)
      .values({
        ...data,
        taxCode: normalizeSalesTaxCode(data.taxCode),
        ratePercent: toRateString(data.ratePercent),
        appliesToTaxCodes: parsePurchaseOrderAdditionalTaxCodes(
          data.appliesToTaxCodes as any
        ),
      })
      .returning();

    return created;
  });
}

export async function updateSalesTax(
  id: number,
  data: Partial<
    Pick<
      InsertSalesTax,
      | "taxCode"
      | "description"
      | "shortLabel"
      | "ratePercent"
      | "taxType"
      | "fiscalCategory"
      | "isActive"
      | "displayOrder"
      | "appliesToTaxCodes"
      | "note"
      | "erpCode"
      | "financialGroupCode"
    >
  >
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const [current] = await tx
      .select()
      .from(salesTaxes)
      .where(eq(salesTaxes.id, id))
      .for("update");
    if (!current)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Impuesto no encontrado",
      });
    if (
      data.taxCode !== undefined &&
      normalizeSalesTaxCode(data.taxCode) !== current.taxCode
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "El código vincula el impuesto con sus documentos y no se puede cambiar. Cree otro impuesto para un código diferente.",
      });
    }
    await validateSalesTaxFinancialGroup(
      tx,
      data.financialGroupCode,
      current.financialGroupCode
    );
    const [updated] = await tx
      .update(salesTaxes)
      .set({
        ...data,
        ...(data.taxCode !== undefined
          ? { taxCode: normalizeSalesTaxCode(data.taxCode) }
          : {}),
        ...(data.ratePercent !== undefined
          ? { ratePercent: toRateString(data.ratePercent) }
          : {}),
        ...(data.appliesToTaxCodes !== undefined
          ? {
              appliesToTaxCodes: parsePurchaseOrderAdditionalTaxCodes(
                data.appliesToTaxCodes as any
              ),
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(salesTaxes.id, id))
      .returning();

    return updated;
  });
}

export async function removeSalesTax(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [tax] = await db
    .select()
    .from(salesTaxes)
    .where(eq(salesTaxes.id, id))
    .limit(1);
  if (!tax) throw new Error("Impuesto no encontrado");

  const codeJson = JSON.stringify([tax.taxCode]);
  const [usage] = await db
    .select({
      purchaseOrderCount: sql<number>`(
        SELECT count(*)::int
        FROM "purchaseOrderItems"
        WHERE "taxCode" = ${tax.taxCode}
          OR "additionalTaxCodes" @> ${codeJson}::jsonb
      )`,
      otherUsageCount: sql<number>`(
        SELECT count(*)::int FROM (
          SELECT 1 FROM "receiptItems" WHERE "taxCode" = ${tax.taxCode}
            OR "additionalTaxCodes" @> ${codeJson}::jsonb
            OR "taxBreakdown" @> ${JSON.stringify([{ taxCode: tax.taxCode }])}::jsonb
          UNION ALL
          SELECT 1 FROM "financialNoteLines" WHERE "taxCode" = ${tax.taxCode}
            OR "taxSnapshot" @> ${JSON.stringify([{ taxCode: tax.taxCode }])}::jsonb
            OR "taxSnapshot" ->> 'taxCode' = ${tax.taxCode}
          UNION ALL
          SELECT 1 FROM "salesTaxes" WHERE "appliesToTaxCodes" @> ${codeJson}::jsonb
        ) used
      )`,
      invoiceCount: sql<number>`(
        SELECT count(*)::int
        FROM "invoiceItems"
        WHERE "taxCode" = ${tax.taxCode}
          OR "additionalTaxCodes" @> ${codeJson}::jsonb
      )`,
    })
    .from(salesTaxes)
    .where(eq(salesTaxes.id, id))
    .limit(1);

  if (
    Number(usage?.purchaseOrderCount ?? 0) > 0 ||
    Number(usage?.invoiceCount ?? 0) > 0 ||
    Number(usage?.otherUsageCount ?? 0) > 0
  ) {
    const [updated] = await db
      .update(salesTaxes)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(salesTaxes.id, id))
      .returning();
    return { action: "deactivated" as const, tax: updated };
  }

  await db.delete(salesTaxes).where(eq(salesTaxes.id, id));
  return { action: "deleted" as const, tax };
}

export async function preparePurchaseOrderTaxDataForLine(params: {
  quantity: string | number | null | undefined;
  unitPrice?: string | number | null | undefined;
  subtotal?: string | number | null | undefined;
  pricesIncludeTax?: boolean | null | undefined;
  taxCode?: string | null | undefined;
  additionalTaxCodes?: string[] | string | null | undefined;
}) {
  const taxes = await getActiveSalesTaxCatalog();
  const requestedTaxCode = String(params.taxCode ?? "").trim();
  const taxCode = normalizePurchaseOrderTaxCode(params.taxCode, taxes);
  const additionalTaxCodes = parsePurchaseOrderAdditionalTaxCodes(
    params.additionalTaxCodes
  );
  const error = getPurchaseOrderTaxSelectionError({
    taxCode: requestedTaxCode || taxCode,
    additionalTaxCodes,
    taxes,
  });
  if (error) throw new Error(error);

  const amounts = calculatePurchaseOrderLineAmounts({
    quantity: params.quantity,
    unitPrice: params.unitPrice,
    subtotal: params.subtotal,
    pricesIncludeTax: params.pricesIncludeTax,
    taxCode,
    additionalTaxCodes,
    taxes,
  });

  return {
    taxCode: amounts.taxCode,
    additionalTaxCodes: amounts.additionalTaxCodes,
    taxBreakdown: amounts.taxBreakdown,
    subtotal: toMoneyString4(amounts.subtotal),
  };
}

export function prepareReceiptItemFinancialDataForLine(params: {
  quantity: string | number | null | undefined;
  unitPrice?: string | number | null | undefined;
  subtotal?: string | number | null | undefined;
  pricesIncludeTax?: boolean | null | undefined;
  taxCode?: string | null | undefined;
  additionalTaxCodes?: string[] | string | null | undefined;
  taxBreakdown?: PurchaseOrderTaxBreakdownEntry[] | string | null | undefined;
  taxes?: SalesTaxCatalogItem[] | null;
}) {
  const snapshotBreakdown = parsePurchaseOrderTaxBreakdown(params.taxBreakdown);
  const useSnapshot = snapshotBreakdown.length > 0 && !params.taxes;
  const taxes = params.taxes?.length ? params.taxes : DEFAULT_SALES_TAXES;
  const requestedTaxCode = String(params.taxCode ?? "").trim();
  const taxCode = useSnapshot
    ? (snapshotBreakdown.find(entry => entry.taxType === "base")?.taxCode ??
      normalizePurchaseOrderTaxCode(params.taxCode, taxes))
    : normalizePurchaseOrderTaxCode(params.taxCode, taxes);
  const additionalTaxCodes = useSnapshot
    ? snapshotBreakdown
        .filter(entry => entry.taxType === "additional")
        .map(entry => entry.taxCode)
    : parsePurchaseOrderAdditionalTaxCodes(params.additionalTaxCodes);
  const error = useSnapshot
    ? null
    : getPurchaseOrderTaxSelectionError({
        taxCode: requestedTaxCode || taxCode,
        additionalTaxCodes,
        taxes,
      });
  if (error) throw new Error(error);

  const amounts = calculatePurchaseOrderLineAmounts({
    quantity: params.quantity,
    unitPrice: params.unitPrice,
    subtotal: params.subtotal,
    pricesIncludeTax: params.pricesIncludeTax,
    taxCode,
    additionalTaxCodes,
    taxBreakdown: params.taxBreakdown,
    ...(useSnapshot ? {} : { taxes }),
  });

  return {
    taxCode: amounts.taxCode,
    additionalTaxCodes: amounts.additionalTaxCodes,
    taxBreakdown: amounts.taxBreakdown,
    subtotal: toMoneyString4(amounts.subtotal),
    taxAmount: toMoneyString4(amounts.taxAmount),
    total: toMoneyString4(amounts.total),
  };
}

// ============================================================
// TAX RETENTIONS
// ============================================================
export type TaxRetentionListFilters = {
  search?: string;
  isActive?: boolean;
  page?: number;
  pageSize?: number;
};

function buildTaxRetentionWhere(filters?: TaxRetentionListFilters) {
  const conditions = [];

  if (filters?.search?.trim()) {
    const search = `%${filters.search.trim()}%`;
    conditions.push(
      or(
        ilike(taxRetentions.taxCode, search),
        ilike(taxRetentions.description, search),
        ilike(taxRetentions.erpCode, search),
        ilike(taxRetentions.note, search),
        ilike(financialNoteConcepts.financialGroupCode, search),
        ilike(financialGroups.level4Code, search),
        ilike(financialGroups.codN2, search),
        ilike(financialGroups.financialGroupDescription, search)
      )!
    );
  }

  if (filters?.isActive !== undefined) {
    conditions.push(eq(taxRetentions.isActive, filters.isActive));
  }

  return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function listTaxRetentions(filters?: TaxRetentionListFilters) {
  const db = await getDb();
  const requestedPage = Math.max(filters?.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters?.pageSize ?? 25, 10), 200);

  if (!db) {
    return {
      items: [],
      total: 0,
      page: 1,
      pageSize,
      totalPages: 1,
    };
  }

  const where = buildTaxRetentionWhere(filters);
  const [totalResult] = await db
    .select({ count: count() })
    .from(taxRetentions)
    .leftJoin(
      financialNoteConcepts,
      eq(financialNoteConcepts.retentionCatalogId, taxRetentions.id)
    )
    .leftJoin(
      financialGroups,
      eq(financialGroups.financialGroupCode, financialNoteConcepts.financialGroupCode)
    )
    .where(where);
  const total = totalResult?.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const items = await db
    .select({
      ...getTableColumns(taxRetentions),
      financialGroupCode: financialNoteConcepts.financialGroupCode,
      financialGroupDescription: financialGroups.financialGroupDescription,
      financialN2: financialGroups.codN2,
      financialN4: sql<string | null>`coalesce(${financialGroups.level4Code}, ${financialGroups.financialGroupCode})`,
    })
    .from(taxRetentions)
    .leftJoin(
      financialNoteConcepts,
      eq(financialNoteConcepts.retentionCatalogId, taxRetentions.id)
    )
    .leftJoin(
      financialGroups,
      eq(financialGroups.financialGroupCode, financialNoteConcepts.financialGroupCode)
    )
    .where(where)
    .orderBy(asc(taxRetentions.taxCode))
    .limit(pageSize)
    .offset(offset);

  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
  };
}

export async function listActiveTaxRetentions() {
  const db = await getDb();
  if (!db) return [];

  return db
    .select()
    .from(taxRetentions)
    .where(eq(taxRetentions.isActive, true))
    .orderBy(asc(taxRetentions.taxCode));
}

export async function createTaxRetention(
  data: Pick<
    InsertTaxRetention,
    "taxCode" | "description" | "ratePercent" | "isActive" | "note" | "erpCode"
  > & { financialGroupCode?: string | null }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const { financialGroupCode, ...retentionData } = data;
  return db.transaction(async tx => {
    const [retention] = await tx
      .insert(taxRetentions)
      .values({
        ...retentionData,
        ratePercent: toRateString(data.ratePercent),
      })
      .returning();

    const { syncRetentionConcept } = await import("./financialNotes");
    await syncRetentionConcept(tx, retention.id, financialGroupCode);
    return retention;
  });
}

export async function updateTaxRetention(
  id: number,
  data: Partial<
    Pick<
      InsertTaxRetention,
      | "taxCode"
      | "description"
      | "ratePercent"
      | "isActive"
      | "note"
      | "erpCode"
    >
  > & { financialGroupCode?: string | null }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const { financialGroupCode, ...retentionData } = data;
  return db.transaction(async tx => {
    const [retention] = await tx
      .update(taxRetentions)
      .set({
        ...retentionData,
        ...(data.ratePercent !== undefined
          ? { ratePercent: toRateString(data.ratePercent) }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(taxRetentions.id, id))
      .returning();

    if (!retention) {
      throw new Error("Retención no encontrada");
    }

    const { syncRetentionConcept } = await import("./financialNotes");
    await syncRetentionConcept(tx, retention.id, financialGroupCode);
    return retention;
  });
}

export async function listInvoices(filters?: {
  ids?: number[];
  projectId?: number;
  projectIds?: number[];
  status?: string;
  statuses?: string[];
  excludeStatus?: string;
  excludeStatuses?: string[];
  supplierId?: number;
  search?: string;
}) {
  const db = await getDb();
  if (!db) return [];
  const invoiceCreatedByUsers = alias(users, "invoice_list_created_by_users");
  const conditions = [];
  if (filters?.ids)
    conditions.push(
      filters.ids.length > 0 ? inArray(invoices.id, filters.ids) : sql`false`
    );
  if (filters?.projectId)
    conditions.push(eq(invoices.projectId, filters.projectId));
  if (filters?.projectIds) {
    applyProjectScope(conditions, invoices.projectId, filters.projectIds);
  }
  if (filters?.status)
    conditions.push(eq(invoices.status, filters.status as any));
  if (filters?.statuses?.length)
    conditions.push(inArray(invoices.status, filters.statuses as any));
  if (filters?.excludeStatus)
    conditions.push(sql`${invoices.status} <> ${filters.excludeStatus}`);
  if (filters?.excludeStatuses?.length)
    conditions.push(
      sql`${invoices.status}::text <> all(${sql.param(filters.excludeStatuses)}::text[])`
    );
  if (filters?.supplierId)
    conditions.push(eq(invoices.supplierId, filters.supplierId));
  const normalizedSearch = filters?.search?.trim();
  if (normalizedSearch) {
    const searchPattern = `%${normalizedSearch}%`;
    const requestSearchRequestedByUsers = alias(
      users,
      "invoice_request_search_requested_by_users"
    );
    const requestSearchRows = await db
      .select({
        invoiceId: invoiceItems.invoiceId,
      })
      .from(invoiceItems)
      .leftJoin(
        purchaseOrderItems,
        eq(invoiceItems.purchaseOrderItemId, purchaseOrderItems.id)
      )
      .leftJoin(
        requestItems,
        eq(purchaseOrderItems.materialRequestItemId, requestItems.id)
      )
      .leftJoin(
        materialRequests,
        eq(requestItems.requestId, materialRequests.id)
      )
      .leftJoin(
        requestSearchRequestedByUsers,
        eq(materialRequests.requestedById, requestSearchRequestedByUsers.id)
      )
      .where(
        or(
          ilike(materialRequests.requestNumber, searchPattern),
          ilike(requestSearchRequestedByUsers.name, searchPattern),
          ilike(requestSearchRequestedByUsers.email, searchPattern)
        )
      );
    const invoiceIdsMatchingRequestSearch = Array.from(
      new Set(requestSearchRows.map(row => row.invoiceId))
    );
    conditions.push(
      or(
        ilike(invoices.invoiceDocumentNumber, searchPattern),
        ilike(invoices.invoiceNumber, searchPattern),
        ilike(invoices.documentRangeStart, searchPattern),
        ilike(invoices.documentRangeEnd, searchPattern),
        ilike(invoices.cai, searchPattern),
        ilike(purchaseOrders.orderNumber, searchPattern),
        ilike(receipts.receiptNumber, searchPattern),
        ilike(suppliers.supplierCode, searchPattern),
        ilike(suppliers.name, searchPattern),
        ilike(projects.code, searchPattern),
        ilike(projects.name, searchPattern),
        ilike(invoiceCreatedByUsers.name, searchPattern),
        ilike(invoiceCreatedByUsers.email, searchPattern),
        invoiceIdsMatchingRequestSearch.length > 0
          ? inArray(invoices.id, invoiceIdsMatchingRequestSearch)
          : sql`false`
      )
    );
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select({
      invoice: invoices,
      receipt: receipts,
      purchaseOrder: purchaseOrders,
      project: projects,
      supplier: suppliers,
      createdBy: selectPublicUserColumns(invoiceCreatedByUsers),
    })
    .from(invoices)
    .leftJoin(receipts, eq(invoices.receiptId, receipts.id))
    .leftJoin(purchaseOrders, eq(invoices.purchaseOrderId, purchaseOrders.id))
    .leftJoin(projects, eq(invoices.projectId, projects.id))
    .leftJoin(suppliers, eq(invoices.supplierId, suppliers.id))
    .leftJoin(
      invoiceCreatedByUsers,
      eq(receipts.receivedById, invoiceCreatedByUsers.id)
    )
    .where(where)
    .orderBy(desc(invoices.createdAt), desc(invoices.id));

  const invoiceIds = rows.map(row => row.invoice.id);
  if (invoiceIds.length === 0) return [];

  const requestRows = await db
    .select({
      invoiceId: invoiceItems.invoiceId,
      requestId: materialRequests.id,
      requestNumber: materialRequests.requestNumber,
      requestedById: materialRequests.requestedById,
    })
    .from(invoiceItems)
    .leftJoin(
      purchaseOrderItems,
      eq(invoiceItems.purchaseOrderItemId, purchaseOrderItems.id)
    )
    .leftJoin(
      requestItems,
      eq(purchaseOrderItems.materialRequestItemId, requestItems.id)
    )
    .leftJoin(materialRequests, eq(requestItems.requestId, materialRequests.id))
    .where(
      and(
        inArray(invoiceItems.invoiceId, invoiceIds),
        isNotNull(materialRequests.id)
      )
    )
    .orderBy(asc(materialRequests.requestNumber));

  const requestsByInvoiceId = new Map<
    number,
    Array<{ id: number; requestNumber: string }>
  >();
  const requestedByIdsByInvoiceId = new Map<number, number[]>();
  const seenRequestIdsByInvoiceId = new Map<number, Set<number>>();
  requestRows.forEach(row => {
    if (!row.requestId || !row.requestNumber) return;
    const seenRequestIds =
      seenRequestIdsByInvoiceId.get(row.invoiceId) ?? new Set<number>();
    if (seenRequestIds.has(row.requestId)) return;
    seenRequestIds.add(row.requestId);
    seenRequestIdsByInvoiceId.set(row.invoiceId, seenRequestIds);

    const currentRows = requestsByInvoiceId.get(row.invoiceId) ?? [];
    currentRows.push({
      id: row.requestId,
      requestNumber: row.requestNumber,
    });
    requestsByInvoiceId.set(row.invoiceId, currentRows);

    if (row.requestedById) {
      const requestedByIds = requestedByIdsByInvoiceId.get(row.invoiceId) ?? [];
      if (!requestedByIds.includes(row.requestedById)) {
        requestedByIds.push(row.requestedById);
      }
      requestedByIdsByInvoiceId.set(row.invoiceId, requestedByIds);
    }
  });

  const requestedByUserIds = Array.from(
    new Set(
      Array.from(requestedByIdsByInvoiceId.values())
        .flat()
        .filter((value): value is number => typeof value === "number")
    )
  );
  const requestedByUsers =
    requestedByUserIds.length > 0
      ? await db
          .select(selectPublicUserColumns(users))
          .from(users)
          .where(inArray(users.id, requestedByUserIds))
      : [];
  const requestedByUsersById = new Map(
    requestedByUsers.map(user => [user.id, user])
  );

  const settlementByInvoice = await getInvoiceSettlementMap(db, invoiceIds);

  return rows.map(row => {
    const requestedByIds = requestedByIdsByInvoiceId.get(row.invoice.id) ?? [];
    const requestedByUsers = requestedByIds
      .map(id => requestedByUsersById.get(id))
      .filter((user): user is PublicUser => Boolean(user));

    return {
      ...row,
      settlement: settlementByInvoice.get(row.invoice.id),
      settlementNetPayable: settlementByInvoice.get(row.invoice.id)?.amount.toFixed(2),
      materialRequests: requestsByInvoiceId.get(row.invoice.id) ?? [],
      requestedBy: requestedByUsers[0] ?? null,
      requestedByUsers,
    };
  });
}

export async function listDmcReportSourceInvoices(filters?: {
  invoiceIds?: number[];
  projectId?: number | null;
  currency?: "HNL" | "USD" | null;
  projectIds?: number[] | null;
  statuses?: string[];
  excludeStatus?: string;
  search?: string | null;
  dateFrom?: Date | null;
  dateTo?: Date | null;
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [];
  if (filters?.currency)
    conditions.push(eq(invoices.currency, filters.currency));
  if (filters?.invoiceIds) {
    if (filters.invoiceIds.length === 0) return [];
    conditions.push(inArray(invoices.id, filters.invoiceIds));
  }
  if (filters?.projectId) {
    conditions.push(eq(invoices.projectId, filters.projectId));
  }
  if (filters?.projectIds) {
    if (filters.projectIds.length === 0) return [];
    conditions.push(inArray(invoices.projectId, filters.projectIds));
  }
  if (filters?.statuses?.length) {
    conditions.push(inArray(invoices.status, filters.statuses as any));
  }
  if (filters?.excludeStatus) {
    conditions.push(sql`${invoices.status} <> ${filters.excludeStatus}`);
  }
  const search = filters?.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(
      or(
        ilike(invoices.invoiceDocumentNumber, pattern),
        ilike(invoices.invoiceNumber, pattern),
        ilike(purchaseOrders.orderNumber, pattern),
        ilike(receipts.receiptNumber, pattern),
        ilike(suppliers.name, pattern),
        ilike(suppliers.rtn, pattern),
        ilike(projects.code, pattern),
        ilike(projects.name, pattern)
      )!
    );
  }
  if (filters?.dateFrom) {
    conditions.push(
      sql`coalesce(${invoices.documentDate}, ${invoices.postingDate}, ${invoices.receiptDate}, ${invoices.createdAt}) >= ${filters.dateFrom}`
    );
  }
  if (filters?.dateTo) {
    conditions.push(
      sql`coalesce(${invoices.documentDate}, ${invoices.postingDate}, ${invoices.receiptDate}, ${invoices.createdAt}) <= ${filters.dateTo}`
    );
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const rows = await db
    .select({
      invoice: invoices,
      receipt: receipts,
      purchaseOrder: purchaseOrders,
      project: projects,
      supplier: suppliers,
    })
    .from(invoices)
    .leftJoin(receipts, eq(invoices.receiptId, receipts.id))
    .leftJoin(purchaseOrders, eq(invoices.purchaseOrderId, purchaseOrders.id))
    .leftJoin(projects, eq(invoices.projectId, projects.id))
    .leftJoin(suppliers, eq(invoices.supplierId, suppliers.id))
    .where(where)
    .orderBy(
      asc(invoices.documentDate),
      asc(invoices.postingDate),
      asc(invoices.id)
    );

  const invoiceIds = rows.map(row => row.invoice.id);
  if (invoiceIds.length === 0) return [];

  const [
    itemRows,
    retentionRows,
    documentAdjustmentRows,
    advanceApplicationRows,
  ] = await Promise.all([
    db
      .select({
        item: invoiceItems,
        articleDescription: sapCatalog.description,
        orderClassification: purchaseOrderItems.financialClassification,
        financialGroupCode: sql<string | null>`coalesce(${financialGroups.level4Code}, ${sapCatalog.financialGroupCode})`,
        financialLevel2Code: financialGroups.codN2,
        financialGroupDescription: financialGroups.financialGroupDescription,
      })
      .from(invoiceItems)
      .leftJoin(purchaseOrderItems, eq(purchaseOrderItems.id, invoiceItems.purchaseOrderItemId))
      .leftJoin(
        sapCatalog,
        eq(
          sapCatalog.itemCode,
          sql<
            string | null
          >`coalesce(${invoiceItems.currentSapItemCode}, ${invoiceItems.originalSapItemCode})`
        )
      )
      .leftJoin(
        financialGroups,
        eq(sapCatalog.financialGroupCode, financialGroups.financialGroupCode)
      )
      .where(inArray(invoiceItems.invoiceId, invoiceIds))
      .orderBy(asc(invoiceItems.invoiceId), asc(invoiceItems.id)),
    db
      .select()
      .from(invoiceRetentions)
      .where(inArray(invoiceRetentions.invoiceId, invoiceIds))
      .orderBy(asc(invoiceRetentions.invoiceId), asc(invoiceRetentions.id)),
    db
      .select()
      .from(invoiceDocumentAdjustments)
      .where(inArray(invoiceDocumentAdjustments.invoiceId, invoiceIds))
      .orderBy(
        asc(invoiceDocumentAdjustments.invoiceId),
        asc(invoiceDocumentAdjustments.id)
      ),
    db
      .select({
        invoiceId: purchaseOrderAdvanceApplications.invoiceId,
        amount: purchaseOrderAdvanceApplications.amount,
      })
      .from(purchaseOrderAdvanceApplications)
      .where(and(inArray(purchaseOrderAdvanceApplications.invoiceId, invoiceIds), eq(purchaseOrderAdvanceApplications.applicationMode, "direct"))),
  ]);

  const itemsByInvoiceId = new Map<number, typeof itemRows>();
  itemRows.forEach(row => {
    const current = itemsByInvoiceId.get(row.item.invoiceId) ?? [];
    current.push(row);
    itemsByInvoiceId.set(row.item.invoiceId, current);
  });

  const retentionsByInvoiceId = new Map<number, typeof retentionRows>();
  retentionRows.forEach(retention => {
    const current = retentionsByInvoiceId.get(retention.invoiceId) ?? [];
    current.push(retention);
    retentionsByInvoiceId.set(retention.invoiceId, current);
  });
  const documentAdjustmentsByInvoiceId = new Map<
    number,
    typeof documentAdjustmentRows
  >();
  documentAdjustmentRows.forEach(adjustment => {
    const current =
      documentAdjustmentsByInvoiceId.get(adjustment.invoiceId) ?? [];
    current.push(adjustment);
    documentAdjustmentsByInvoiceId.set(adjustment.invoiceId, current);
  });
  const appliedAdvanceByInvoiceId = new Map<number, number>();
  advanceApplicationRows.forEach(application => {
    appliedAdvanceByInvoiceId.set(
      application.invoiceId,
      parseDecimal(
        (appliedAdvanceByInvoiceId.get(application.invoiceId) ?? 0) +
          parseDecimal(application.amount)
      )
    );
  });

  const directSourceItems = alias(requestItems, "dmc_direct_request_items");
  const directSourceRequests = alias(
    materialRequests,
    "dmc_direct_material_requests"
  );
  const purchaseRequestSourceItems = alias(
    requestItems,
    "dmc_purchase_request_items"
  );
  const purchaseRequestSourceRequests = alias(
    materialRequests,
    "dmc_purchase_request_material_requests"
  );
  const invoiceItemSubprojects = alias(
    projectSubprojects,
    "dmc_invoice_item_subprojects"
  );
  const directItemSubprojects = alias(
    projectSubprojects,
    "dmc_direct_item_subprojects"
  );
  const purchaseRequestItemSubprojects = alias(
    projectSubprojects,
    "dmc_purchase_request_item_subprojects"
  );

  const purchaseRequestSourceItemSubprojects = alias(
    projectSubprojects,
    "dmc_purchase_request_source_item_subprojects"
  );

  const sourceRows = await db
    .select({
      invoiceId: invoiceItems.invoiceId,
      invoiceItemId: invoiceItems.id,
      invoiceTargetType: invoiceItems.targetType,
      invoiceSubprojectId: invoiceItems.subProjectId,
      directTargetType: directSourceItems.targetType,
      directSubprojectId: directSourceItems.subProjectId,
      purchaseRequestTargetType: purchaseRequestItems.targetType,
      purchaseRequestSubprojectId: purchaseRequestItems.subProjectId,
      purchaseRequestSourceTargetType: purchaseRequestSourceItems.targetType,
      purchaseRequestSourceSubprojectId: purchaseRequestSourceItems.subProjectId,
      purchaseRequestSourceSubprojectCode:
        purchaseRequestSourceItemSubprojects.code,
      purchaseRequestSourceSubprojectName:
        purchaseRequestSourceItemSubprojects.name,
      directRequestId: directSourceRequests.id,
      directRequestNumber: directSourceRequests.requestNumber,
      directItemAssignedFlow: directSourceItems.assignedFlow,
      directRequestAssignedFlow: directSourceRequests.assignedFlow,
      purchaseRequestRequestId: purchaseRequestSourceRequests.id,
      purchaseRequestRequestNumber: purchaseRequestSourceRequests.requestNumber,
      purchaseRequestItemAssignedFlow: purchaseRequestSourceItems.assignedFlow,
      purchaseRequestAssignedFlow: purchaseRequestSourceRequests.assignedFlow,
      invoiceSubprojectCode: invoiceItemSubprojects.code,
      invoiceSubprojectName: invoiceItemSubprojects.name,
      directSubprojectCode: directItemSubprojects.code,
      directSubprojectName: directItemSubprojects.name,
      purchaseRequestSubprojectCode: purchaseRequestItemSubprojects.code,
      purchaseRequestSubprojectName: purchaseRequestItemSubprojects.name,
    })
    .from(invoiceItems)
    .leftJoin(
      invoiceItemSubprojects,
      eq(invoiceItems.subProjectId, invoiceItemSubprojects.id)
    )
    .leftJoin(
      purchaseOrderItems,
      eq(invoiceItems.purchaseOrderItemId, purchaseOrderItems.id)
    )
    .leftJoin(
      directSourceItems,
      eq(purchaseOrderItems.materialRequestItemId, directSourceItems.id)
    )
    .leftJoin(
      directSourceRequests,
      eq(directSourceItems.requestId, directSourceRequests.id)
    )
    .leftJoin(
      directItemSubprojects,
      eq(directSourceItems.subProjectId, directItemSubprojects.id)
    )
    .leftJoin(
      purchaseRequestItems,
      eq(purchaseOrderItems.purchaseRequestItemId, purchaseRequestItems.id)
    )
    .leftJoin(
      purchaseRequestSourceItems,
      eq(
        purchaseRequestItems.materialRequestItemId,
        purchaseRequestSourceItems.id
      )
    )
    .leftJoin(
      purchaseRequestSourceRequests,
      eq(purchaseRequestSourceItems.requestId, purchaseRequestSourceRequests.id)
    )
    .leftJoin(
      purchaseRequestItemSubprojects,
      eq(purchaseRequestItems.subProjectId, purchaseRequestItemSubprojects.id)
    )
    .leftJoin(
      purchaseRequestSourceItemSubprojects,
      eq(
        purchaseRequestSourceItems.subProjectId,
        purchaseRequestSourceItemSubprojects.id
      )
    )
    .where(inArray(invoiceItems.invoiceId, invoiceIds))
    .orderBy(asc(invoiceItems.invoiceId), asc(invoiceItems.id));

  const sourceDataByInvoiceId = new Map<
    number,
    Pick<DmcReportSourceInvoice, "materialRequests" | "subProjectLabels">
  >();
  const seenRequestIdsByInvoiceId = new Map<number, Set<number>>();
  const subprojectLabelsByItemId = new Map<number, string>();

  const getSourceData = (invoiceId: number) => {
    const existing = sourceDataByInvoiceId.get(invoiceId);
    if (existing) return existing;
    const created: Pick<
      DmcReportSourceInvoice,
      "materialRequests" | "subProjectLabels"
    > = {
      materialRequests: [],
      subProjectLabels: [],
    };
    sourceDataByInvoiceId.set(invoiceId, created);
    return created;
  };

  const addMaterialRequest = (
    invoiceId: number,
    requestId: number | null,
    requestNumber: string | null,
    assignedFlow?: string | null
  ) => {
    if (!requestId || !requestNumber) return;
    const seen = seenRequestIdsByInvoiceId.get(invoiceId) ?? new Set<number>();
    if (seen.has(requestId)) return;
    seen.add(requestId);
    seenRequestIdsByInvoiceId.set(invoiceId, seen);
    getSourceData(invoiceId).materialRequests.push({
      id: requestId,
      requestNumber,
      assignedFlow: assignedFlow ?? null,
    });
  };

  const addSubproject = (
    invoiceId: number,
    code: string | null,
    name: string | null
  ) => {
    const label = [code, name].filter(Boolean).join(" - ").trim();
    if (!label) return;
    const data = getSourceData(invoiceId);
    if (!data.subProjectLabels.includes(label)) {
      data.subProjectLabels.push(label);
    }
  };

  sourceRows.forEach(row => {
    const subprojectSource = [
      {
        targetType: row.invoiceTargetType,
        id: row.invoiceSubprojectId,
        code: row.invoiceSubprojectCode,
        name: row.invoiceSubprojectName,
      },
      {
        targetType: row.purchaseRequestTargetType,
        id: row.purchaseRequestSubprojectId,
        code: row.purchaseRequestSubprojectCode,
        name: row.purchaseRequestSubprojectName,
      },
      {
        targetType: row.directTargetType,
        id: row.directSubprojectId,
        code: row.directSubprojectCode,
        name: row.directSubprojectName,
      },
      {
        targetType: row.purchaseRequestSourceTargetType,
        id: row.purchaseRequestSourceSubprojectId,
        code: row.purchaseRequestSourceSubprojectCode,
        name: row.purchaseRequestSourceSubprojectName,
      },
    ].find(
      source =>
        source.targetType === "activo_fijo" ||
        source.id ||
        source.code ||
        source.name
    );
    const subprojectLabel =
      subprojectSource && subprojectSource.targetType !== "activo_fijo"
        ? [subprojectSource.code, subprojectSource.name]
            .filter(Boolean)
            .join(" - ")
            .trim() ||
          (subprojectSource.id ? `Subproyecto #${subprojectSource.id}` : "")
        : "";
    subprojectLabelsByItemId.set(row.invoiceItemId, subprojectLabel);
    addMaterialRequest(
      row.invoiceId,
      row.directRequestId,
      row.directRequestNumber,
      row.directItemAssignedFlow ?? row.directRequestAssignedFlow
    );
    addMaterialRequest(
      row.invoiceId,
      row.purchaseRequestRequestId,
      row.purchaseRequestRequestNumber,
      row.purchaseRequestItemAssignedFlow ?? row.purchaseRequestAssignedFlow
    );
    addSubproject(
      row.invoiceId,
      row.invoiceSubprojectCode,
      row.invoiceSubprojectName
    );
    addSubproject(
      row.invoiceId,
      row.directSubprojectCode,
      row.directSubprojectName
    );
    addSubproject(
      row.invoiceId,
      row.purchaseRequestSubprojectCode,
      row.purchaseRequestSubprojectName
    );
  });

  return rows.map(({ invoice, receipt, purchaseOrder, project, supplier }) => {
    const sourceData = sourceDataByInvoiceId.get(invoice.id) ?? {
      materialRequests: [],
      subProjectLabels: [],
    };

    return {
      invoiceId: invoice.id,
      invoiceDocumentNumber: invoice.invoiceDocumentNumber,
      invoiceNumber: invoice.invoiceNumber,
      notes: invoice.notes,
      status: invoice.status,
      isFiscalDocument: invoice.isFiscalDocument,
      cai: invoice.cai,
      documentDate: invoice.documentDate,
      documentDueDate: invoice.documentDueDate,
      postingDate: invoice.postingDate,
      receiptDate: invoice.receiptDate,
      retentionReceiptNumber: invoice.retentionReceiptNumber,
      retentionCai: invoice.retentionCai,
      retentionDocumentDate: invoice.retentionDocumentDate,
      hasOceExemption: invoice.hasOceExemption,
      oceNumber: invoice.oceNumber,
      oceResolutionNumber: invoice.oceResolutionNumber,
      oceResolutionDate: invoice.oceResolutionDate,
      oceExemptAmount: invoice.oceExemptAmount,
      oceExemptAmount15: invoice.oceExemptAmount15,
      oceExemptAmount18: invoice.oceExemptAmount18,
      dmcForeignSection: invoice.dmcForeignSection,
      dmcForeignIdentification: invoice.dmcForeignIdentification,
      dmcFyducaNumber: invoice.dmcFyducaNumber,
      dmcDuaNumber: invoice.dmcDuaNumber,
      dmcImportOutsideCentralAmerica: invoice.dmcImportOutsideCentralAmerica,
      subtotal: invoice.subtotal,
      taxAmount: invoice.taxAmount,
      total: invoice.total,
      retentionTotal: invoice.retentionTotal,
      otherRetentionTotal: invoice.otherRetentionTotal,
      documentDiscountTotal: invoice.documentDiscountTotal,
      netPayable: invoice.netPayable,
      appliedAdvanceAmount: appliedAdvanceByInvoiceId.get(invoice.id) ?? 0,
      receiptNumber: receipt?.receiptNumber ?? null,
      purchaseOrderNumber: purchaseOrder?.orderNumber ?? null,
      purchaseType: purchaseOrder?.purchaseType ?? null,
      purchaseOrderPaymentMethod: purchaseOrder?.paymentMethod ?? null,
      currency: invoice.currency,
      projectCode: project?.code ?? null,
      projectName: project?.name ?? null,
      supplierCode: supplier?.supplierCode ?? null,
      supplierName: supplier?.name ?? null,
      supplierRtn: supplier?.rtn ?? null,
      items: (itemsByInvoiceId.get(invoice.id) ?? []).map(row => {
        const classification = row.item.financialClassification ?? row.orderClassification;
        return {
          id: row.item.id,
          itemName: row.item.itemName,
          sapItemCode:
            row.item.currentSapItemCode ?? row.item.originalSapItemCode,
          articleDescription: row.articleDescription,
          subProjectLabel: subprojectLabelsByItemId.get(row.item.id) ?? "",
          financialGroupCode: classification ? classification.level4Code : row.financialGroupCode,
          financialGroupLevel2Code: classification ? classification.level2Code : row.financialLevel2Code,
          financialGroupDescription: classification ? classification.description : row.financialGroupDescription,
          taxCode: row.item.taxCode,
          subtotal: row.item.subtotal,
          taxAmount: row.item.taxAmount,
          total: row.item.total,
          taxBreakdown: row.item.taxBreakdown,
          dmcDestination: row.item.dmcDestination,
        };
      }),
      retentions: (retentionsByInvoiceId.get(invoice.id) ?? []).map(
        retention => ({
          id: retention.id,
          retentionCode: retention.retentionCode,
          retentionErpCode: retention.retentionErpCode,
          description: retention.description,
          percentage: retention.percentage,
          baseAmount: retention.baseAmount,
          amount: retention.amount,
          invoiceItemId: retention.invoiceItemId,
        })
      ),
      documentAdjustments: documentAdjustmentsByInvoiceId.get(invoice.id) ?? [],
      materialRequests: sourceData.materialRequests,
      subProjectLabels: sourceData.subProjectLabels,
    } satisfies DmcReportSourceInvoice;
  });
}

export async function listSystemReportPurchaseOrderLines(filters?: {
  projectId?: number | null;
  projectIds?: number[] | null;
  statuses?: string[];
  purchaseType?: string | null;
  search?: string | null;
  dateFrom?: Date | null;
  dateTo?: Date | null;
}): Promise<SystemPurchaseOrderLine[]> {
  const db = await getDb();
  if (!db) return [];

  const conditions = [];
  if (filters?.projectId) {
    conditions.push(eq(purchaseOrders.projectId, filters.projectId));
  }
  if (filters?.projectIds) {
    if (filters.projectIds.length === 0) return [];
    conditions.push(inArray(purchaseOrders.projectId, filters.projectIds));
  }
  if (filters?.statuses?.length) {
    conditions.push(inArray(purchaseOrders.status, filters.statuses as any));
  }
  if (filters?.purchaseType) {
    conditions.push(
      eq(purchaseOrders.purchaseType, filters.purchaseType as any)
    );
  }
  if (filters?.dateFrom) {
    conditions.push(gte(purchaseOrders.issuedAt, filters.dateFrom));
  }
  if (filters?.dateTo) {
    conditions.push(lte(purchaseOrders.issuedAt, filters.dateTo));
  }

  const systemDirectRequestItems = alias(
    requestItems,
    "system_report_direct_request_items"
  );
  const systemDirectRequests = alias(
    materialRequests,
    "system_report_direct_requests"
  );
  const systemPurchaseRequestRequests = alias(
    materialRequests,
    "system_report_purchase_request_requests"
  );
  const systemDirectRequesters = alias(
    users,
    "system_report_direct_requesters"
  );
  const systemPurchaseRequestCreators = alias(
    users,
    "system_report_purchase_request_creators"
  );
  const search = filters?.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(
      or(
        ilike(purchaseOrders.orderNumber, pattern),
        ilike(purchaseOrderItems.itemName, pattern),
        ilike(purchaseOrderItems.currentSapItemCode, pattern),
        ilike(purchaseOrderItems.originalSapItemCode, pattern),
        ilike(suppliers.name, pattern),
        ilike(suppliers.rtn, pattern),
        ilike(projects.code, pattern),
        ilike(projects.name, pattern),
        ilike(purchaseRequests.requestNumber, pattern),
        ilike(systemDirectRequests.requestNumber, pattern),
        ilike(systemPurchaseRequestRequests.requestNumber, pattern),
        ilike(systemDirectRequesters.name, pattern),
        ilike(systemPurchaseRequestCreators.name, pattern)
      )!
    );
  }

  const rows = await db
    .select({
      order: purchaseOrders,
      item: purchaseOrderItems,
      supplier: suppliers,
      project: projects,
      purchaseRequest: purchaseRequests,
      directRequestNumber: systemDirectRequests.requestNumber,
      purchaseRequestNumber: systemPurchaseRequestRequests.requestNumber,
      directRequesterName: systemDirectRequesters.name,
      purchaseRequestCreatorName: systemPurchaseRequestCreators.name,
      financialGroupCode: sql<string | null>`coalesce(${financialGroups.level4Code}, ${sapCatalog.financialGroupCode})`,
      financialLevel2Code: financialGroups.codN2,
    })
    .from(purchaseOrderItems)
    .innerJoin(
      purchaseOrders,
      eq(purchaseOrderItems.purchaseOrderId, purchaseOrders.id)
    )
    .leftJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
    .leftJoin(projects, eq(purchaseOrders.projectId, projects.id))
    .leftJoin(
      purchaseRequests,
      eq(purchaseOrders.purchaseRequestId, purchaseRequests.id)
    )
    .leftJoin(
      systemPurchaseRequestRequests,
      eq(purchaseRequests.materialRequestId, systemPurchaseRequestRequests.id)
    )
    .leftJoin(
      systemPurchaseRequestCreators,
      eq(purchaseRequests.createdById, systemPurchaseRequestCreators.id)
    )
    .leftJoin(
      systemDirectRequestItems,
      eq(purchaseOrderItems.materialRequestItemId, systemDirectRequestItems.id)
    )
    .leftJoin(
      systemDirectRequests,
      eq(systemDirectRequestItems.requestId, systemDirectRequests.id)
    )
    .leftJoin(
      systemDirectRequesters,
      eq(systemDirectRequests.requestedById, systemDirectRequesters.id)
    )
    .leftJoin(
      sapCatalog,
      eq(
        sapCatalog.itemCode,
        sql<string>`coalesce(${purchaseOrderItems.currentSapItemCode}, ${purchaseOrderItems.originalSapItemCode})`
      )
    )
    .leftJoin(financialGroups, eq(financialGroups.financialGroupCode, sapCatalog.financialGroupCode))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(
      asc(purchaseOrders.createdAt),
      asc(purchaseOrders.id),
      asc(purchaseOrderItems.id)
    );

  const itemIndexByOrderId = new Map<number, number>();
  return rows.map(row => {
    const itemNumber = (itemIndexByOrderId.get(row.order.id) ?? 0) + 1;
    itemIndexByOrderId.set(row.order.id, itemNumber);
    const amounts = calculatePurchaseOrderLineAmounts({
      quantity: row.item.quantity,
      unitPrice: row.item.unitPrice,
      subtotal: row.item.subtotal,
      pricesIncludeTax: row.order.pricesIncludeTax,
      taxCode: row.item.taxCode,
      additionalTaxCodes: row.item.additionalTaxCodes,
      taxBreakdown: row.item.taxBreakdown,
    });
    return {
      orderNumber: row.order.orderNumber,
      job:
        row.directRequestNumber ||
        row.purchaseRequestNumber ||
        row.purchaseRequest?.requestNumber ||
        "",
      project: [row.project?.code, row.project?.name]
        .filter(Boolean)
        .join(" — "),
      financialCode: (row.item.financialClassification ? row.item.financialClassification.level4Code : row.financialGroupCode) ?? "",
      financialLevel2Code: (row.item.financialClassification ? row.item.financialClassification.level2Code : row.financialLevel2Code) ?? "",
      date: row.order.issuedAt,
      supplierRtn: row.supplier?.rtn ?? "",
      supplierName: row.supplier?.name ?? "",
      salesAdvisor: row.order.salesAdvisorName ?? "",
      currency: row.order.currency,
      orderId: row.order.id,
      itemNumber,
      partNumber:
        row.item.currentSapItemCode ?? row.item.originalSapItemCode ?? "",
      description: row.item.itemName,
      quantity: Number(row.item.quantity),
      unitPrice: Number(row.item.unitPrice),
      subtotal: amounts.subtotal,
      tax: amounts.taxAmount,
      total: amounts.total,
      purchaseType: row.order.purchaseType ?? "",
      requestedBy:
        row.directRequesterName ?? row.purchaseRequestCreatorName ?? "",
      deliveryDate: row.order.neededBy ?? row.purchaseRequest?.neededBy ?? null,
      destination:
        row.purchaseRequest?.printDestination ||
        row.project?.location ||
        row.project?.name ||
        "",
      quoteReference: row.purchaseRequest?.quoteAttachmentId
        ? String(row.purchaseRequest.quoteAttachmentId)
        : "",
      status: row.order.status,
    };
  });
}

export async function getInvoiceById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const voidedByUsers = alias(users, "invoice_voided_by_users");
  const invoiceCreatedByUsers = alias(users, "invoice_detail_created_by_users");
  const qualityReversalAvailable = await hasInvoiceQualityReversal(db);

  const rows = await db
    .select({
      qualityOnlyReversal: qualityReversalAvailable
        ? sql<boolean>`private.invoice_quality_reversal_active(${invoices.id})`
        : sql<boolean>`false`,
      invoice: invoices,
      receipt: receipts,
      purchaseOrder: purchaseOrders,
      project: projects,
      supplier: suppliers,
      supplierContact: supplierContacts,
      createdBy: selectPublicUserColumns(invoiceCreatedByUsers),
      voidedBy: selectPublicUserColumns(voidedByUsers),
    })
    .from(invoices)
    .leftJoin(receipts, eq(invoices.receiptId, receipts.id))
    .leftJoin(purchaseOrders, eq(invoices.purchaseOrderId, purchaseOrders.id))
    .leftJoin(projects, eq(invoices.projectId, projects.id))
    .leftJoin(suppliers, eq(invoices.supplierId, suppliers.id))
    .leftJoin(
      supplierContacts,
      eq(purchaseOrders.supplierContactId, supplierContacts.id)
    )
    .leftJoin(
      invoiceCreatedByUsers,
      eq(receipts.receivedById, invoiceCreatedByUsers.id)
    )
    .leftJoin(voidedByUsers, eq(invoices.voidedById, voidedByUsers.id))
    .where(eq(invoices.id, id))
    .limit(1);
  if (!rows[0]) return undefined;

  const accountPaymentCertificate = rows[0].supplier?.id
    ? await findSupplierAccountPaymentCertificate(
        db,
        rows[0].supplier.id,
        rows[0].invoice.documentDate ?? new Date()
      )
    : null;
  const retentionPolicy = getSupplierRetentionPolicy({
    certificateStatus: accountPaymentCertificate?.status,
    allowsTaxWithholding: rows[0].supplier?.allowsTaxWithholding,
  });

  const [
    itemRows,
    retentions,
    otherCharges,
    documentAdjustments,
    advanceApplications,
    purchaseOrderAdvanceSummary,
    treasuryPayments,
    treasuryBatchItems,
  ] = await Promise.all([
    db
      .select({
        item: invoiceItems,
        catalogAllowsTaxWithholding: sapCatalog.allowsTaxWithholding,
        catalogAppliesIsvRetention15: sapCatalog.appliesIsvRetention15,
      })
      .from(invoiceItems)
      .leftJoin(
        sapCatalog,
        eq(
          sapCatalog.itemCode,
          sql<string>`coalesce(nullif(${invoiceItems.currentSapItemCode}, ''), nullif(${invoiceItems.originalSapItemCode}, ''))`
        )
      )
      .where(eq(invoiceItems.invoiceId, id))
      .orderBy(asc(invoiceItems.id)),
    db
      .select()
      .from(invoiceRetentions)
      .where(eq(invoiceRetentions.invoiceId, id))
      .orderBy(asc(invoiceRetentions.id)),
    db
      .select()
      .from(invoiceOtherCharges)
      .where(eq(invoiceOtherCharges.invoiceId, id))
      .orderBy(asc(invoiceOtherCharges.id)),
    db
      .select()
      .from(invoiceDocumentAdjustments)
      .where(eq(invoiceDocumentAdjustments.invoiceId, id))
      .orderBy(asc(invoiceDocumentAdjustments.id)),
    db
      .select()
      .from(purchaseOrderAdvanceApplications)
      .where(eq(purchaseOrderAdvanceApplications.invoiceId, id))
      .orderBy(asc(purchaseOrderAdvanceApplications.appliedAt)),
    rows[0].purchaseOrder?.id
      ? import("./purchaseOrderAdvances").then(
          ({ getPurchaseOrderAdvancesSummary }) =>
            getPurchaseOrderAdvancesSummary(db, rows[0].purchaseOrder!.id)
        )
      : Promise.resolve(null),
    db
      .select({
        batchId: treasuryPaymentBatches.id,
        batchNumber: treasuryPaymentBatches.batchNumber,
        paidDate: treasuryPaymentItems.bankPaidDate,
        amount: treasuryPaymentItems.bankPaidAmount,
      })
      .from(treasuryPaymentItems)
      .innerJoin(
        treasuryPaymentBatches,
        eq(treasuryPaymentItems.batchId, treasuryPaymentBatches.id)
      )
      .where(
        and(
          eq(treasuryPaymentItems.sourceType, "invoice"),
          eq(treasuryPaymentItems.invoiceId, id),
          inArray(treasuryPaymentItems.status, [
            "pagada",
            "con_diferencia",
            "contabilizada",
          ])
        )
      )
      .orderBy(
        asc(treasuryPaymentItems.bankPaidDate),
        asc(treasuryPaymentBatches.id)
      ),
    db
      .select({
        batchStatus: treasuryPaymentBatches.status,
        itemStatus: treasuryPaymentItems.status,
        activeReservation: treasuryPaymentItems.activeReservation,
      })
      .from(treasuryPaymentItems)
      .innerJoin(
        treasuryPaymentBatches,
        eq(treasuryPaymentItems.batchId, treasuryPaymentBatches.id)
      )
      .where(
        and(
          eq(treasuryPaymentItems.sourceType, "invoice"),
          eq(treasuryPaymentItems.invoiceId, id)
        )
      ),
  ]);
  const useCatalogForRt15 =
    !rows[0].qualityOnlyReversal &&
    (rows[0].invoice.status === "borrador" || rows[0].invoice.status === "rechazada");
  const items = itemRows.map(({ item, catalogAllowsTaxWithholding, catalogAppliesIsvRetention15 }) => ({
    ...item,
    appliesIsvRetention15: useCatalogForRt15
      ? catalogAppliesIsvRetention15 === true
      : item.appliesIsvRetention15,
    allowsTaxWithholding: resolveInvoiceItemAllowsTaxWithholding({
      invoiceStatus: rows[0].invoice.status,
      snapshotAllowsTaxWithholding: item.allowsTaxWithholding,
      catalogAllowsTaxWithholding,
    }),
  }));

  const purchaseOrderItemIds = Array.from(
    new Set(
      items
        .map(item => item.purchaseOrderItemId)
        .filter((value): value is number => typeof value === "number")
    )
  );
  const fixedAssetArticleRows =
    purchaseOrderItemIds.length > 0
      ? await db
          .select()
          .from(sapCatalog)
          .where(
            and(
              inArray(
                sapCatalog.fixedAssetSourcePurchaseOrderItemId,
                purchaseOrderItemIds
              ),
              eq(sapCatalog.isActive, true)
            )
          )
          .orderBy(
            asc(sapCatalog.fixedAssetSourcePurchaseOrderItemId),
            asc(sapCatalog.temporaryItemCode),
            asc(sapCatalog.id)
          )
      : [];
  const fixedAssetArticlesByItemId = fixedAssetArticleRows.reduce(
    (map, article) => {
      const sourceItemId = article.fixedAssetSourcePurchaseOrderItemId;
      if (!sourceItemId) return map;
      const list = map.get(sourceItemId) ?? [];
      list.push(article);
      map.set(sourceItemId, list);
      return map;
    },
    new Map<number, typeof fixedAssetArticleRows>()
  );
  const itemsWithFixedAssetArticles = items.map(item => ({
    ...item,
    fixedAssetArticles: item.purchaseOrderItemId
      ? (fixedAssetArticlesByItemId.get(item.purchaseOrderItemId) ?? [])
      : [],
  }));

  const settlement = (await getInvoiceSettlementMap(db, [id])).get(id)!;

  return {
    ...rows[0],
    settlement,
    qualityReversalAvailable,
    settlementNetPayable: settlement.amount.toFixed(2),
    items: itemsWithFixedAssetArticles,
    contractualAmortization: await getContractualInvoiceContext(db, id),
    advanceReconciliationReason: (await getInvoiceAdvanceReconciliationMap(db, [id])).get(id) ?? null,
    retentions,
    otherCharges,
    documentAdjustments,
    advanceApplications,
    purchaseOrderAdvanceSummary,
    treasuryPayments,
    hasBlockingTreasuryBatchItems: treasuryBatchItems.some(
      isTreasuryItemBlockingInvoiceReview
    ),
    appliedAdvanceAmount: toMoneyString4(
      advanceApplications.filter(application => application.applicationMode === "direct").reduce(
        (sum, application) => sum + parseDecimal(application.amount),
        0
      )
    ),
    accountPaymentCertificate,
    retentionPolicy,
  };
}

export async function lookupSupplierFiscalDocumentRange(params: {
  invoiceId: number;
  invoiceNumber: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const invoiceNumberKey = getFiscalInvoiceNumberKey(params.invoiceNumber);
  if (!invoiceNumberKey) return null;

  const [invoiceRow] = await db
    .select({
      invoice: invoices,
      supplier: suppliers,
    })
    .from(invoices)
    .leftJoin(suppliers, eq(invoices.supplierId, suppliers.id))
    .where(eq(invoices.id, params.invoiceId))
    .limit(1);

  const supplierRtnNormalized = normalizeFiscalRtn(invoiceRow?.supplier?.rtn);
  if (!invoiceRow || !supplierRtnNormalized) return null;

  const [range] = await db
    .select()
    .from(supplierFiscalDocumentRanges)
    .where(
      and(
        eq(
          supplierFiscalDocumentRanges.supplierRtnNormalized,
          supplierRtnNormalized
        ),
        lte(
          supplierFiscalDocumentRanges.documentRangeStartKey,
          invoiceNumberKey
        ),
        gte(supplierFiscalDocumentRanges.documentRangeEndKey, invoiceNumberKey)
      )
    )
    .orderBy(
      desc(supplierFiscalDocumentRanges.updatedAt),
      desc(supplierFiscalDocumentRanges.id)
    )
    .limit(1);

  return range ?? null;
}

export async function lookupSupplierFiscalDocumentRangeBySupplier(params: {
  supplierRtn: string | null | undefined;
  invoiceNumber: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const invoiceNumberKey = getFiscalInvoiceNumberKey(params.invoiceNumber);
  const supplierRtnNormalized = normalizeFiscalRtn(params.supplierRtn);
  if (!invoiceNumberKey || !supplierRtnNormalized) return null;

  const [range] = await db
    .select()
    .from(supplierFiscalDocumentRanges)
    .where(
      and(
        eq(
          supplierFiscalDocumentRanges.supplierRtnNormalized,
          supplierRtnNormalized
        ),
        lte(
          supplierFiscalDocumentRanges.documentRangeStartKey,
          invoiceNumberKey
        ),
        gte(supplierFiscalDocumentRanges.documentRangeEndKey, invoiceNumberKey)
      )
    )
    .orderBy(
      desc(supplierFiscalDocumentRanges.updatedAt),
      desc(supplierFiscalDocumentRanges.id)
    )
    .limit(1);

  return range ?? null;
}

export async function lookupRetentionFiscalDocumentRange(params: {
  retentionReceiptNumber: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const receiptNumberKey = getFiscalInvoiceNumberKey(
    params.retentionReceiptNumber
  );
  if (!receiptNumberKey) return null;

  const [range] = await db
    .select()
    .from(retentionFiscalDocumentRanges)
    .where(
      and(
        lte(
          retentionFiscalDocumentRanges.documentRangeStartKey,
          receiptNumberKey
        ),
        gte(retentionFiscalDocumentRanges.documentRangeEndKey, receiptNumberKey)
      )
    )
    .orderBy(
      desc(retentionFiscalDocumentRanges.updatedAt),
      desc(retentionFiscalDocumentRanges.id)
    )
    .limit(1);

  return range ?? null;
}

export async function updateInvoice(
  id: number,
  data: Partial<
    Pick<
      InsertInvoice,
      | "cai"
      | "isFiscalDocument"
      | "invoiceNumber"
      | "documentRangeStart"
      | "documentRangeEnd"
      | "documentDate"
      | "documentDueDate"
      | "postingDate"
      | "receiptDate"
      | "emissionDeadline"
      | "retentionReceiptNumber"
      | "retentionCai"
      | "retentionDocumentRangeStart"
      | "retentionDocumentRangeEnd"
      | "retentionEmissionDeadline"
      | "retentionDocumentDate"
      | "hasOceExemption"
      | "oceNumber"
      | "oceResolutionNumber"
      | "oceResolutionDate"
      | "oceExemptAmount"
      | "oceExemptAmount15"
      | "oceExemptAmount18"
      | "dmcForeignSection"
      | "dmcForeignIdentification"
      | "dmcFyducaNumber"
      | "dmcDuaNumber"
      | "dmcImportOutsideCentralAmerica"
      | "notes"
    >
  >,
  options?: { syncReceiptFiscalData?: boolean }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [current] = await db
    .select({
      supplierId: invoices.supplierId,
      isFiscalDocument: invoices.isFiscalDocument,
      invoiceNumber: invoices.invoiceNumber,
    })
    .from(invoices)
    .where(eq(invoices.id, id))
    .limit(1);

  if (current) {
    const isFiscalDocument = data.isFiscalDocument ?? current.isFiscalDocument;
    const invoiceNumber = data.invoiceNumber ?? current.invoiceNumber;
    if (isFiscalDocument) {
      await assertSupplierFiscalInvoiceNumberAvailable({
        supplierId: current.supplierId,
        invoiceNumber,
        excludeInvoiceId: id,
      });
    }
  }

  const updateInvoiceRow = async (executor: Pick<typeof db, "update">) => {
    const [updated] = await executor
      .update(invoices)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(invoices.id, id))
      .returning();
    return updated;
  };

  const updated = await db.transaction(async tx => {
    await tx.execute(
      sql`select ${invoices.id} from ${invoices} where ${invoices.id} = ${id} for update`
    );
    const invoice = await updateInvoiceRow(tx);
    if (!invoice) return invoice;

    if (options?.syncReceiptFiscalData) {
      const [updatedReceipt] = await tx
        .update(receipts)
        .set({
          isFiscalDocument: invoice.isFiscalDocument,
          cai: invoice.cai,
          invoiceNumber: invoice.invoiceNumber,
          documentRangeStart: invoice.documentRangeStart,
          documentRangeEnd: invoice.documentRangeEnd,
          documentDate: invoice.documentDate,
          documentDueDate: invoice.documentDueDate,
          postingDate: invoice.postingDate,
          receiptDate: invoice.receiptDate,
          emissionDeadline: invoice.emissionDeadline,
          updatedAt: new Date(),
        })
        .where(
          and(eq(receipts.id, invoice.receiptId), sql`${receipts.status} <> 'anulada'`)
        )
        .returning({ id: receipts.id });

      if (!updatedReceipt) {
        throw new Error(
          "No se pudo actualizar la recepción vinculada a la factura"
        );
      }
      await refreshReceiptArticleCostDates(tx, invoice.receiptId);
    }
    const { syncInvoiceRetentionDocument } = await import("./retentionDocuments");
    await syncInvoiceRetentionDocument(tx, id);
    return invoice;
  });

  if (updated) {
    await Promise.all([
      upsertSupplierFiscalDocumentRangeForInvoiceId(updated.id),
      upsertRetentionFiscalDocumentRangeForInvoiceId(updated.id),
    ]);
  }

  return updated;
}

export async function updateInvoiceItemAssetDetails(
  invoiceItemId: number,
  data: Pick<
    InsertInvoiceItem,
    | "isFixedAsset"
    | "isLeasing"
    | "assetDetails"
    | "lineObservation"
    | "dmcDestination"
  >
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [updated] = await db
    .update(invoiceItems)
    .set(data)
    .where(eq(invoiceItems.id, invoiceItemId))
    .returning();

  return updated;
}

function buildDraftInvoiceItemTaxWithholdingSync(invoiceId: number) {
  return sql`
    with current_marks as (
      select line.id,
        coalesce(catalog."allowsTaxWithholding", line."allowsTaxWithholding") as general,
        coalesce(catalog."appliesIsvRetention15", false) as rt15
      from "invoiceItems" as line
      join invoices as invoice on invoice.id = line."invoiceId"
      left join "sapCatalog" as catalog on catalog."itemCode" = coalesce(
        nullif(line."currentSapItemCode", ''), nullif(line."originalSapItemCode", '')
      )
      where line."invoiceId" = ${invoiceId} and invoice.status in ('borrador', 'rechazada')
    )
    update "invoiceItems" as item
    set "allowsTaxWithholding" = mark.general, "appliesIsvRetention15" = mark.rt15
    from current_marks as mark
    where item.id = mark.id
      and (item."allowsTaxWithholding", item."appliesIsvRetention15")
          is distinct from (mark.general, mark.rt15)
  `;
}

async function assertSavedArticleRt15(
  db: Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select">,
  invoiceId: number
) {
  const items = await db.select({
    id: invoiceItems.id,
    currentSapItemCode: invoiceItems.currentSapItemCode,
    originalSapItemCode: invoiceItems.originalSapItemCode,
    itemName: invoiceItems.itemName,
    appliesIsvRetention15: invoiceItems.appliesIsvRetention15,
    subtotal: invoiceItems.subtotal,
    taxCode: invoiceItems.taxCode,
    taxBreakdown: invoiceItems.taxBreakdown,
    taxAmount: invoiceItems.taxAmount,
  }).from(invoiceItems).where(eq(invoiceItems.invoiceId, invoiceId));
  if (!items.some(item => item.appliesIsvRetention15 !== null)) return;
  const retentions = await db.select({
    invoiceItemId: invoiceRetentions.invoiceItemId,
    retentionCode: invoiceRetentions.retentionCode,
    percentage: invoiceRetentions.percentage,
    baseAmount: invoiceRetentions.baseAmount,
    amount: invoiceRetentions.amount,
  }).from(invoiceRetentions).where(eq(invoiceRetentions.invoiceId, invoiceId));
  const issue = getArticleRt15Issue(items, retentions);
  if (issue) throw new TRPCError({ code: "BAD_REQUEST", message: issue });
}

export async function reviewInvoice(id: number, reviewedById: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const now = new Date();
  const qualityReversalAvailable = await hasInvoiceQualityReversal(db);
  return db.transaction(async tx => {
    await lockInvoiceAdvanceOrder(tx, id);
    const correction = await tx.execute(sql`
      select ${qualityReversalAvailable ? sql`private.invoice_quality_reversal_active(id)` : sql`false`} as active
      from invoices where id=${id} for update
    `);
    await assertContractualInvoiceReady(tx, id);
    // The original accounting froze the tax treatment on these lines.
    if (!correction.rows[0]?.active) {
      await tx.execute(buildDraftInvoiceItemTaxWithholdingSync(id));
    }
    await assertSavedArticleRt15(tx, id);

    const [updated] = await tx
      .update(invoices)
      .set({
        status: "revisada",
        reviewedById,
        reviewedAt: now,
        submittedForAccountingAt: null,
        submittedForAccountingById: null,
        accountedById: null,
        accountedAt: null,
        accountingComment: null,
        rejectionComment: null,
        rejectedById: null,
        rejectedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(invoices.id, id),
          inArray(invoices.status, ["borrador", "rechazada"])
        )
      )
      .returning();
    if (!updated)
      throw new Error(
        "La factura cambió de estado; actualice e intente nuevamente"
      );

    return updated;
  });
}

export async function submitInvoiceForAccounting(params: {
  id: number;
  submittedById: number;
  accountingComment?: string | null;
}) {
  const database = await getDb();
  if (!database) throw new Error("DB not available");
  const now = new Date();
  // This transition only queues the invoice. Accounting/advances/notes happen later.
  return database.transaction(async tx => {
    await lockInvoiceAdvanceOrder(tx, params.id);
    await tx.execute(
      sql`select id from invoices where id=${params.id} for update`
    );
    await assertContractualInvoiceReady(tx, params.id);
    await assertSavedArticleRt15(tx, params.id);
    const [updated] = await tx
      .update(invoices)
      .set({
        status: "pendiente_contabilizar",
        submittedForAccountingAt: now,
        submittedForAccountingById: params.submittedById,
        accountingComment: params.accountingComment?.trim() || null,
        updatedAt: now,
      })
      .where(and(eq(invoices.id, params.id), eq(invoices.status, "revisada")))
      .returning();
    if (!updated)
      throw new TRPCError({
        code: "CONFLICT",
        message: "La factura cambió de estado; actualice e intente nuevamente",
      });
    return updated;
  });
}

export async function returnAccountedInvoiceToReview(id: number, actorId?: number): Promise<never> {
  throw new TRPCError({ code: "BAD_REQUEST", message: "La factura contabilizada está cerrada y no puede regresar a revisión" });
}

export async function accountInvoice(params: {
  id: number;
  accountedById: number;
  accountingComment?: string | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const qualityReversalAvailable = await hasInvoiceQualityReversal(db);

  return db.transaction(async tx => {
    await lockInvoiceAdvanceOrder(tx, params.id);
    await tx.execute(sql`select id from invoices where id=${params.id} for update`);
    await assertContractualInvoiceReady(tx, params.id);
    await assertSavedArticleRt15(tx, params.id);
    const now = new Date();
    const [currentInvoice] = await tx
      .select({
        purchaseOrderId: invoices.purchaseOrderId,
        qualityOnlyReversal: qualityReversalAvailable
          ? sql<boolean>`private.invoice_quality_reversal_active(${invoices.id})`
          : sql<boolean>`false`,
      })
      .from(invoices)
      .where(eq(invoices.id, params.id))
      .limit(1);
    if (currentInvoice) {
      await tx
        .select({ id: purchaseOrderAdvances.id })
        .from(purchaseOrderAdvances)
        .where(
          eq(
            purchaseOrderAdvances.purchaseOrderId,
            currentInvoice.purchaseOrderId
          )
        )
        .orderBy(asc(purchaseOrderAdvances.id))
        .for("update");
    }
    const [updated] = await tx
      .update(invoices)
      .set({
        status: "registrada",
        accountedById: params.accountedById,
        accountedAt: now,
        accountingComment: params.accountingComment?.trim() || null,
        updatedAt: now,
      })
      .where(
        and(
          eq(invoices.id, params.id),
          eq(invoices.status, "pendiente_contabilizar")
        )
      )
      .returning();
    if (!updated)
      throw new Error(
        "La factura cambió de estado; actualice e intente nuevamente"
      );
    const { createInvoiceRetentionDocument } = await import("./retentionDocuments");
    await createInvoiceRetentionDocument(tx, updated.id);
    const { captureAccountedInvoice } = await import("./erpSync/capture");
    await captureAccountedInvoice(tx, updated.id);
    await confirmInvoiceArticleCosts(tx, updated.id, now);
    // The fully applied advance was retained throughout this correction.
    if (currentInvoice?.qualityOnlyReversal) return updated;
    const { applyAvailableAdvancesForPurchaseOrder } = await import(
      "./purchaseOrderAdvances"
    );
    await applyAvailableAdvancesForPurchaseOrder({
      executor: tx,
      purchaseOrderId: updated.purchaseOrderId,
      actorId: params.accountedById,
    });
    return updated;
  });
}

export async function rejectInvoiceFromAccounting(params: {
  id: number;
  rejectedById: number;
  rejectionComment: string;
  expectedStatus?: "revisada" | "pendiente_contabilizar";
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const now = new Date();
  return db.transaction(async tx => {
    await lockInvoiceAdvanceOrder(tx, params.id);
    const [updated] = await tx
      .update(invoices)
      .set({
        status: "rechazada",
        rejectionComment: params.rejectionComment.trim(),
        rejectedById: params.rejectedById,
        rejectedAt: now,
        reviewedById: null,
        reviewedAt: null,
        accountedById: null,
        accountedAt: null,
        accountingComment: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(invoices.id, params.id),
          // Keep each rejection in its own validation stage, even after a concurrent send.
          eq(invoices.status, params.expectedStatus ?? "pendiente_contabilizar")
        )
      )
      .returning();
    if (!updated)
      throw new TRPCError({
        code: "CONFLICT",
        message: "La factura cambió de estado; actualice e intente nuevamente",
      });

    return updated;
  });
}

export async function correctInvoiceReceiptFromInvoice(params: {
  invoiceId: number;
  correctedById: number;
  reason: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const normalizedReason = params.reason.trim();
  if (normalizedReason.length < 5) {
    throw new Error("Ingrese un motivo de corrección de al menos 5 caracteres");
  }

  const [initialRow] = await db
    .select({
      invoice: invoices,
      receipt: receipts,
    })
    .from(invoices)
    .leftJoin(receipts, eq(invoices.receiptId, receipts.id))
    .where(eq(invoices.id, params.invoiceId))
    .limit(1);

  if (!initialRow?.receipt) {
    throw new Error("Factura o recepción no encontrada");
  }

  const replacementReceiptNumberProjectId =
    initialRow.receipt.projectId ?? initialRow.invoice.projectId;
  const replacementReceiptNumber = await generateReceiptNumber(
    replacementReceiptNumberProjectId
  );
  const affectedRequestIds = new Set<number>();
  let affectedPurchaseOrderId = initialRow.invoice.purchaseOrderId;

  const result = await db.transaction(async tx => {
    await tx.execute(
      sql`select ${invoices.id} from ${invoices} where ${invoices.id} = ${params.invoiceId} for update`
    );

    const [row] = await tx
      .select({
        invoice: invoices,
        receipt: receipts,
        purchaseOrder: purchaseOrders,
      })
      .from(invoices)
      .leftJoin(receipts, eq(invoices.receiptId, receipts.id))
      .leftJoin(purchaseOrders, eq(invoices.purchaseOrderId, purchaseOrders.id))
      .where(eq(invoices.id, params.invoiceId))
      .limit(1);

    if (!row?.receipt) {
      throw new Error("Factura o recepción no encontrada");
    }
    if (row.invoice.status === "registrada") {
      throw new Error("No se puede corregir una factura contabilizada");
    }
    if (row.invoice.status === "anulada") {
      throw new Error("La factura ya está anulada");
    }
    if (row.receipt.status === "anulada") {
      throw new Error("La recepción ya está anulada");
    }
    if (row.receipt.sourceType !== "purchase_order") {
      throw new Error(
        "Solo se pueden corregir recepciones de órdenes de compra"
      );
    }

    affectedPurchaseOrderId = row.invoice.purchaseOrderId;

    const [existingDraft] = await tx
      .select({
        id: receipts.id,
        receiptNumber: receipts.receiptNumber,
      })
      .from(receipts)
      .where(
        and(
          eq(receipts.sourceType, row.receipt.sourceType),
          eq(receipts.sourceId, row.receipt.sourceId),
          row.receipt.projectId === null
            ? isNull(receipts.projectId)
            : eq(receipts.projectId, row.receipt.projectId),
          eq(receipts.status, "borrador"),
          sql`${receipts.id} <> ${row.receipt.id}`
        )
      )
      .limit(1);
    if (existingDraft) {
      throw new Error(
        `Ya existe la recepción borrador ${existingDraft.receiptNumber} para esta OC. Edite o registre ese borrador antes de corregir esta factura.`
      );
    }

    const [items, otherCharges] = await Promise.all([
      tx
        .select()
        .from(receiptItems)
        .where(eq(receiptItems.receiptId, row.receipt.id))
        .orderBy(asc(receiptItems.id)),
      tx
        .select()
        .from(receiptOtherCharges)
        .where(eq(receiptOtherCharges.receiptId, row.receipt.id))
        .orderBy(asc(receiptOtherCharges.id)),
    ]);

    const allocations = row.purchaseOrder?.purchaseType === "extranjera"
      ? await readForeignReceiptAllocations(tx, row.receipt.id)
      : new Map<number, ForeignReceiptAllocation[]>();
    const sourceItemIds = Array.from(
      new Set(
        items
          .map(item => item.sourceItemId)
          .filter((value): value is number => typeof value === "number")
      )
    );
    const sourceItems =
      sourceItemIds.length > 0
        ? await tx
            .select()
            .from(purchaseOrderItems)
            .where(inArray(purchaseOrderItems.id, sourceItemIds))
        : [];
    const sourceItemById = new Map(sourceItems.map(item => [item.id, item]));
    const catalogCodes = Array.from(
      new Set(
        items
          .flatMap(item => {
            const sourceItem = item.sourceItemId
              ? sourceItemById.get(item.sourceItemId)
              : null;
            return [
              sourceItem?.currentSapItemCode,
              sourceItem?.originalSapItemCode,
              item.sapItemCode,
            ];
          })
          .map(code => code?.trim())
          .filter((code): code is string => Boolean(code))
      )
    );
    const catalogRows =
      catalogCodes.length > 0
        ? await tx
            .select({
              itemCode: sapCatalog.itemCode,
              tipoArticulo: sapCatalog.tipoArticulo,
            })
            .from(sapCatalog)
            .where(inArray(sapCatalog.itemCode, catalogCodes))
        : [];
    const catalogByCode = new Map(
      catalogRows.map(catalog => [catalog.itemCode, catalog])
    );

    const now = new Date();

    for (const item of items) {
      const quantityReceived = parseDecimal(item.quantityReceived);
      if (quantityReceived <= 0) continue;

      const sourceItem = item.sourceItemId
        ? sourceItemById.get(item.sourceItemId)
        : null;
      const sapItemCode =
        item.sapItemCode ??
        sourceItem?.currentSapItemCode ??
        sourceItem?.originalSapItemCode ??
        null;
      const catalogItem =
        catalogByCode.get(item.sapItemCode?.trim() ?? "") ??
        catalogByCode.get(sapItemCode?.trim() ?? "");
      const isNonInventoryLine = isPurchaseOrderNonInventoryLine({
        item,
        sourceItem: sourceItem
          ? {
              ...sourceItem,
              sapItemCode,
            }
          : {
              sapItemCode,
            },
        catalogItem,
      });

      if (!isNonInventoryLine) {
        const allocationParts = allocations.get(item.id);
        const destinations = allocationParts ?? [{
          projectId: row.receipt.projectId, quantity: item.quantityReceived,
        }];
        for (const part of destinations) await consumeInventoryStockWithClient(tx, {
          sapItemCode,
          itemName: item.itemName,
          projectId: part.projectId,
          warehouseId: item.warehouseId,
          storageLocation: item.storageLocation ?? null,
          quantity: part.quantity,
          allowUnlinkedSharedWarehouse: Boolean(allocationParts),
        });
      }

      if (!sourceItem) continue;

      const nextOrderReceived = Math.max(
        parseDecimal(sourceItem.receivedQuantity) - quantityReceived,
        0
      );
      await tx
        .update(purchaseOrderItems)
        .set({
          receivedQuantity: toDecimalString(nextOrderReceived),
          updatedAt: now,
        })
        .where(eq(purchaseOrderItems.id, sourceItem.id));
      sourceItemById.set(sourceItem.id, {
        ...sourceItem,
        receivedQuantity: toDecimalString(nextOrderReceived),
      });

      if (sourceItem.purchaseRequestItemId) {
        const [purchaseRequestItem] = await tx
          .select()
          .from(purchaseRequestItems)
          .where(eq(purchaseRequestItems.id, sourceItem.purchaseRequestItemId))
          .limit(1);
        if (purchaseRequestItem) {
          const nextPurchaseRequestReceived = Math.max(
            parseDecimal(purchaseRequestItem.receivedQuantity) -
              quantityReceived,
            0
          );
          await tx
            .update(purchaseRequestItems)
            .set({
              receivedQuantity: toDecimalString(nextPurchaseRequestReceived),
              updatedAt: now,
            })
            .where(eq(purchaseRequestItems.id, purchaseRequestItem.id));
        }
      }

      if (sourceItem.materialRequestItemId) {
        const [requestItem] = await tx
          .select()
          .from(requestItems)
          .where(eq(requestItems.id, sourceItem.materialRequestItemId))
          .limit(1);
        if (requestItem) {
          const requestedQuantity = parseDecimal(requestItem.quantity);
          const nextDelivered = Math.max(
            parseDecimal(requestItem.deliveredQuantity) - quantityReceived,
            0
          );
          const nextStatus =
            nextDelivered <= 0
              ? "pendiente"
              : nextDelivered < requestedQuantity
                ? "parcial"
                : "completo";
          affectedRequestIds.add(requestItem.requestId);

          await tx
            .update(requestItems)
            .set({
              deliveredQuantity: toDecimalString(nextDelivered),
              status: nextStatus,
              updatedAt: now,
            })
            .where(eq(requestItems.id, requestItem.id));
        }
      }
    }

    const [replacementReceipt] = await tx
      .insert(receipts)
      .values({
        receiptNumber: replacementReceiptNumber,
        sourceType: row.receipt.sourceType,
        sourceId: row.receipt.sourceId,
        projectId: row.receipt.projectId,
        currency: row.receipt.currency,
        pricesIncludeTax: row.receipt.pricesIncludeTax,
        exchangeRate: row.receipt.exchangeRate,
        exchangeRateDate: row.receipt.exchangeRateDate,
        receivedById: params.correctedById,
        status: "borrador",
        isFiscalDocument: row.receipt.isFiscalDocument,
        cai: row.receipt.cai,
        invoiceNumber: row.receipt.invoiceNumber,
        documentRangeStart: row.receipt.documentRangeStart,
        documentRangeEnd: row.receipt.documentRangeEnd,
        documentDate: row.receipt.documentDate,
        documentDueDate: row.receipt.documentDueDate,
        postingDate: row.receipt.postingDate,
        receiptDate: row.receipt.receiptDate,
        emissionDeadline:
          row.receipt.emissionDeadline ?? row.invoice.emissionDeadline,
        notes: row.receipt.notes,
        correctsReceiptId: row.receipt.id,
        updatedAt: now,
      })
      .returning();

    if (items.length > 0) {
      const saved = await tx.insert(receiptItems).values(
        items.map(item => ({
          receiptId: replacementReceipt.id,
          sourceItemId: item.sourceItemId,
          sapItemCode: item.sapItemCode,
          requestedItemName: item.requestedItemName,
          requestedSapItemCode: item.requestedSapItemCode,
          requestedBrand: item.requestedBrand,
          requestedPartNumber: item.requestedPartNumber,
          receivedArticleId: item.receivedArticleId,
          receivedBrand: item.receivedBrand,
          receivedPartNumber: item.receivedPartNumber,
          isSubstitution: item.isSubstitution,
          warehouseId: item.warehouseId,
          storageLocation: item.storageLocation,
          itemName: item.itemName,
          quantityExpected: item.quantityExpected,
          quantityReceived: item.quantityReceived,
          unit: item.unit,
          unitPrice: item.unitPrice,
          taxCode: item.taxCode,
          additionalTaxCodes: item.additionalTaxCodes,
          taxBreakdown: item.taxBreakdown,
          subtotal: item.subtotal,
          taxAmount: item.taxAmount,
          total: item.total,
          targetType: item.targetType,
          subProjectId: item.subProjectId,
          fixedAssetSapItemCode: item.fixedAssetSapItemCode,
          fixedAssetName: item.fixedAssetName,
          isFixedAsset: item.isFixedAsset,
          isLeasing: item.isLeasing,
          assetDetails: item.assetDetails,
          notes: item.notes,
        }))
      ).returning({ id: receiptItems.id, sourceItemId: receiptItems.sourceItemId });
      await storeForeignReceiptAllocations(tx, items.map(item => ({
        ...item, foreignAllocations: allocations.get(item.id),
      })), saved);
    }

    if (otherCharges.length > 0) {
      await tx.insert(receiptOtherCharges).values(
        otherCharges.map(charge => ({
          receiptId: replacementReceipt.id,
          concept: charge.concept,
          amount: charge.amount,
        }))
      );
    }

    const [updatedReceipt] = await tx
      .update(receipts)
      .set({
        status: "anulada",
        voidedAt: now,
        voidedById: params.correctedById,
        voidReason: normalizedReason,
        replacementReceiptId: replacementReceipt.id,
        updatedAt: now,
      })
      .where(eq(receipts.id, row.receipt.id))
      .returning();
    await voidReceiptArticleCosts(tx, row.receipt.id, now);

    const [updatedInvoice] = await tx
      .update(invoices)
      .set({
        status: "anulada",
        voidedAt: now,
        voidedById: params.correctedById,
        voidReason: normalizedReason,
        updatedAt: now,
      })
      .where(eq(invoices.id, row.invoice.id))
      .returning();

    const { syncInvoiceRetentionDocument } = await import("./retentionDocuments");
    await syncInvoiceRetentionDocument(tx, row.invoice.id);
    return {
      invoice: updatedInvoice,
      receipt: updatedReceipt,
      replacementReceipt,
    };
  });

  await syncPurchaseOrderReceiptStatus(affectedPurchaseOrderId);
  for (const requestId of Array.from(affectedRequestIds)) {
    await syncMaterialRequestFulfillmentStatus(requestId, params.correctedById);
  }

  return result;
}

export async function replaceInvoiceRetentions(
  invoiceId: number,
  retentions: Array<{
    invoiceItemId?: number | null;
    retentionCatalogId: number;
    baseAmount?: string | number | null;
  }>,
  retentionReceiptNumber?: string | null,
  retentionFiscalData?: {
    retentionCai?: string | null;
    retentionDocumentRangeStart?: string | null;
    retentionDocumentRangeEnd?: string | null;
    retentionEmissionDeadline?: Date | null;
    retentionDocumentDate?: Date | null;
  },
  actorId?: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const updatedInvoice = await db.transaction(async tx => {
    await tx.execute(
      sql`select ${invoices.id} from ${invoices} where ${invoices.id} = ${invoiceId} for update`
    );
    const [invoiceRow] = await tx
      .select({
        invoice: invoices,
        supplier: suppliers,
      })
      .from(invoices)
      .leftJoin(suppliers, eq(invoices.supplierId, suppliers.id))
      .where(eq(invoices.id, invoiceId))
      .limit(1);
    if (!invoiceRow) {
      throw new Error("Factura no encontrada");
    }
    const invoice = invoiceRow.invoice;
    if (invoice.status !== "borrador" && invoice.status !== "rechazada") {
      throw new Error("Solo se pueden editar retenciones en facturas en borrador o rechazadas");
    }
    const hasRetentions = retentions.length > 0;
    const accountPaymentCertificate = invoiceRow.supplier?.id
      ? await findSupplierAccountPaymentCertificate(
          tx,
          invoiceRow.supplier.id,
          invoice.documentDate ?? new Date()
        )
      : null;
    const hasValidAccountPaymentCertificate =
      accountPaymentCertificate?.status === "vigente";
    const retentionPolicy = getSupplierRetentionPolicy({
      certificateStatus: accountPaymentCertificate?.status,
      allowsTaxWithholding: invoiceRow.supplier?.allowsTaxWithholding,
    });
    const normalizedRetentionReceiptNumber =
      retentionReceiptNumber?.trim() ||
      invoice.retentionReceiptNumber?.trim() ||
      null;
    if (hasRetentions && !normalizedRetentionReceiptNumber) {
      throw new Error(
        "Ingrese el número de comprobante de retención antes de guardar retenciones"
      );
    }
    const normalizedRetentionCai =
      retentionFiscalData?.retentionCai?.trim() ||
      invoice.retentionCai?.trim() ||
      null;
    const normalizedRetentionRangeStart =
      retentionFiscalData?.retentionDocumentRangeStart?.trim() ||
      invoice.retentionDocumentRangeStart?.trim() ||
      null;
    const normalizedRetentionRangeEnd =
      retentionFiscalData?.retentionDocumentRangeEnd?.trim() ||
      invoice.retentionDocumentRangeEnd?.trim() ||
      null;
    const normalizedRetentionEmissionDeadline =
      retentionFiscalData?.retentionEmissionDeadline ??
      invoice.retentionEmissionDeadline ??
      null;
    const normalizedRetentionDocumentDate =
      retentionFiscalData?.retentionDocumentDate ??
      invoice.retentionDocumentDate ??
      invoice.documentDate ??
      invoice.postingDate ??
      invoice.receiptDate ??
      null;
    if (
      hasRetentions &&
      (!normalizedRetentionCai ||
        !normalizedRetentionRangeStart ||
        !normalizedRetentionRangeEnd ||
        !normalizedRetentionEmissionDeadline ||
        !normalizedRetentionDocumentDate)
    ) {
      throw new Error(
        "Complete los datos fiscales del comprobante de retención antes de guardar retenciones"
      );
    }
    const itemRows = await tx
      .select({
        item: invoiceItems,
        catalogAllowsTaxWithholding: sapCatalog.allowsTaxWithholding,
        catalogAppliesIsvRetention15: sapCatalog.appliesIsvRetention15,
      })
      .from(invoiceItems)
      .leftJoin(
        sapCatalog,
        eq(
          sapCatalog.itemCode,
          sql<string>`coalesce(nullif(${invoiceItems.currentSapItemCode}, ''), nullif(${invoiceItems.originalSapItemCode}, ''))`
        )
      )
      .where(eq(invoiceItems.invoiceId, invoiceId));
    const items = itemRows.map(({ item, catalogAllowsTaxWithholding, catalogAppliesIsvRetention15 }) => ({
      ...item,
      appliesIsvRetention15: catalogAppliesIsvRetention15 === true,
      allowsTaxWithholding: resolveInvoiceItemAllowsTaxWithholding({
        invoiceStatus: invoice.status,
        snapshotAllowsTaxWithholding: item.allowsTaxWithholding,
        catalogAllowsTaxWithholding,
      }),
    }));
    const itemsById = new Map(items.map(item => [item.id, item]));
    const withholdingBase = roundMoney(
      items
        .filter(item => item.allowsTaxWithholding !== false)
        .reduce((sum, item) => sum + parseDecimal(item.subtotal), 0)
    );

    const totalEligibleBase = roundMoney(
      items
        .filter(item => item.allowsTaxWithholding !== false || requiresArticleRt15(item))
        .reduce((sum, item) => sum + parseDecimal(item.subtotal), 0)
    );

    const lineRetentionCounts = new Map<number, number>();
    const lineRetentionCatalogs = new Set<string>();
    for (const retention of retentions) {
      const invoiceItemId = retention.invoiceItemId ?? null;
      if (!invoiceItemId) continue;

      const currentCount = (lineRetentionCounts.get(invoiceItemId) ?? 0) + 1;
      lineRetentionCounts.set(invoiceItemId, currentCount);
      if (currentCount > 2) {
        throw new Error("Cada producto puede tener máximo dos retenciones");
      }

      const duplicateKey = `${invoiceItemId}:${retention.retentionCatalogId}`;
      if (lineRetentionCatalogs.has(duplicateKey)) {
        throw new Error(
          "No se puede repetir la misma retención en el mismo producto"
        );
      }
      lineRetentionCatalogs.add(duplicateKey);
    }

    const requestedRetentionIds = Array.from(
      new Set(retentions.map(retention => retention.retentionCatalogId))
    );
    const [catalogRows, existingRows] = await Promise.all([
      requestedRetentionIds.length > 0
        ? tx
            .select()
            .from(taxRetentions)
            .where(inArray(taxRetentions.id, requestedRetentionIds))
        : Promise.resolve([]),
      tx
        .select({
          retentionCatalogId: invoiceRetentions.retentionCatalogId,
        })
        .from(invoiceRetentions)
        .where(eq(invoiceRetentions.invoiceId, invoiceId)),
    ]);
    const catalogById = new Map(
      catalogRows.map(retention => [retention.id, retention])
    );
    const existingCatalogIds = new Set(
      existingRows
        .map(retention => retention.retentionCatalogId)
        .filter((value): value is number => typeof value === "number")
    );

    const normalizedRetentions = retentions.map(retention => {
      const invoiceItemId = retention.invoiceItemId ?? null;
      const invoiceItem = invoiceItemId
        ? itemsById.get(invoiceItemId)
        : undefined;
      if (invoiceItemId && !invoiceItem) {
        throw new Error("La línea de factura seleccionada no existe");
      }
      const catalogRetention = catalogById.get(retention.retentionCatalogId);
      if (
        !catalogRetention ||
        (!catalogRetention.isActive &&
          !existingCatalogIds.has(retention.retentionCatalogId))
      ) {
        throw new Error("La retención seleccionada no existe o está inactiva");
      }
      const isRt15 = isRt15Code(catalogRetention.taxCode);
      if (isRt15) {
        if (!catalogRetention.isActive || !isArticleRt15Retention(catalogRetention)) {
          throw new Error("Configure la retención RT15 activa con una tasa del 15 % en el catálogo.");
        }
        if (!invoiceItem) {
          throw new Error("Asigne RT15 a la línea del artículo que corresponda.");
        }
        if (!requiresArticleRt15(invoiceItem)) {
          throw new Error(`El artículo ${invoiceItem.currentSapItemCode || invoiceItem.itemName} no admite RT15 en esta línea.`);
        }
      } else {
        if (hasValidAccountPaymentCertificate) {
          throw new Error("La constancia de pagos a cuenta vigente excluye las retenciones de renta.");
        }
        if (retentionPolicy !== "manual") {
          throw new Error("El proveedor no permite retenciones de renta.");
        }
        if (invoiceItem?.allowsTaxWithholding === false || withholdingBase <= 0) {
          throw new Error("La línea o la factura no permite esta retención de renta.");
        }
      }

      const allowedBase = invoiceItem
        ? roundMoney(parseDecimal(invoiceItem.subtotal))
        : withholdingBase;
      const baseAmount = parseDecimal(retention.baseAmount ?? allowedBase);
      if (isRt15 && baseAmount !== allowedBase) {
        throw new Error("La base de RT15 debe coincidir con el subtotal de la línea.");
      }
      if (baseAmount <= 0) {
        throw new Error("La base de retención debe ser mayor que cero");
      }
      if (baseAmount - allowedBase > 0.000001) {
        throw new Error(
          invoiceItem
            ? "La base de retención no puede exceder el subtotal de la línea"
            : "La base de retención no puede exceder la base imponible de la factura"
        );
      }
      const percentage = parseDecimal(catalogRetention.ratePercent);
      const amount = isRt15
        ? articleRt15Amount(allowedBase)
        : roundMoney((baseAmount * percentage) / 100);
      if (amount <= 0) {
        throw new Error("El monto de la retención debe ser mayor que cero");
      }

      return {
        invoiceId,
        invoiceItemId,
        retentionCatalogId: catalogRetention.id,
        retentionCode: catalogRetention.taxCode,
        retentionErpCode: catalogRetention.erpCode,
        retentionType: "percentage" as const,
        description: catalogRetention.description,
        baseAmount: toMoneyString4(baseAmount),
        percentage: toRateString(percentage),
        amount: toMoneyString4(amount),
      };
    });

    const rt15Issue = getArticleRt15Issue(items, normalizedRetentions);
    if (rt15Issue) throw new Error(rt15Issue);
    const retentionTotal = roundMoney(
      normalizedRetentions.reduce(
        (sum, retention) => sum + parseDecimal(retention.amount),
        0
      )
    );
    const total = parseDecimal(invoice.total);
    if (retentionTotal - total > 0.000001) {
      throw new Error("El total de retenciones no puede exceder la factura");
    }
    if (retentionTotal - totalEligibleBase > 0.000001) {
      throw new Error(
        "El total de retenciones no puede exceder la base imponible de la factura"
      );
    }
    const netPayable = calculateInvoiceNetPayable({
      total,
      fiscalRetentionTotal: retentionTotal,
      creditNoteTotal: invoice.creditNoteTotal,
      debitNoteTotal: invoice.debitNoteTotal,
      otherRetentionTotal: invoice.otherRetentionTotal,
      documentDiscountTotal: invoice.documentDiscountTotal,
    });
    if (netPayable < -0.000001) {
      throw new Error(
        "Las retenciones y descuentos no pueden exceder el total de la factura"
      );
    }

    await tx
      .delete(invoiceRetentions)
      .where(eq(invoiceRetentions.invoiceId, invoiceId));
    if (normalizedRetentions.length > 0) {
      await tx.insert(invoiceRetentions).values(normalizedRetentions);
    }

    const [updatedInvoice] = await tx
      .update(invoices)
      .set({
        retentionTotal: toMoneyString4(retentionTotal),
        netPayable: toMoneyString4(Math.max(0, netPayable)),
        retentionReceiptNumber: hasRetentions
          ? normalizedRetentionReceiptNumber
          : retentionReceiptNumber?.trim() || invoice.retentionReceiptNumber,
        retentionCai: hasRetentions
          ? normalizedRetentionCai
          : invoice.retentionCai,
        retentionDocumentRangeStart: hasRetentions
          ? normalizedRetentionRangeStart
          : invoice.retentionDocumentRangeStart,
        retentionDocumentRangeEnd: hasRetentions
          ? normalizedRetentionRangeEnd
          : invoice.retentionDocumentRangeEnd,
        retentionEmissionDeadline: hasRetentions
          ? normalizedRetentionEmissionDeadline
          : invoice.retentionEmissionDeadline,
        retentionDocumentDate: hasRetentions
          ? normalizedRetentionDocumentDate
          : invoice.retentionDocumentDate,
        updatedAt: new Date(),
      })
      .where(eq(invoices.id, invoiceId))
      .returning();

    const { syncInvoiceRetentionDocument } = await import("./retentionDocuments");
    await syncInvoiceRetentionDocument(tx, invoiceId);
    return updatedInvoice;
  });

  if (updatedInvoice) {
    await upsertRetentionFiscalDocumentRangeForInvoiceId(updatedInvoice.id);
  }
  return updatedInvoice;
}

export async function replaceInvoiceDocumentAdjustments(
  invoiceId: number,
  input: InvoiceDocumentAdjustmentInput,
  actorId?: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    await lockInvoiceAdvanceOrder(tx, invoiceId);
    await tx.execute(
      sql`select ${invoices.id} from ${invoices} where ${invoices.id} = ${invoiceId} for update`
    );

    const [invoice] = await tx
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoiceId))
      .limit(1);
    if (!invoice) throw new Error("Factura no encontrada");
    if (!["borrador", "rechazada"].includes(invoice.status))
      throw new Error("Las retenciones solo pueden editarse en una factura borrador o rechazada");

    if (!["borrador", "rechazada", "revisada"].includes(invoice.status)) {
      throw new Error(
        "Las retenciones y descuentos no se pueden editar en este estado"
      );
    }

    const contractual = await prepareContractualAmortization(tx, invoiceId, input);
    const percentageInputs = [
      input.qualityRetentionPercent,
      input.advanceAmortizationPercent,
      input.promptPaymentPercent,
    ];
    for (const rawValue of percentageInputs) {
      const value = Number(rawValue ?? 0);
      if (!Number.isFinite(value) || value < 0 || value > 100) {
        throw new Error("Los porcentajes deben estar entre 0 y 100");
      }
      if (Math.abs(value * 100 - Math.round(value * 100)) > 0.000001) {
        throw new Error("Los porcentajes aceptan como máximo dos decimales");
      }
    }

    const subtotal = parseDecimal(invoice.subtotal);
    const amountInputs = [
      { value: input.qualityRetentionAmount, base: subtotal },
      { value: input.advanceAmortizationAmount, base: contractual?.context.baseAmount ?? subtotal },
      { value: input.promptPaymentAmount, base: subtotal },
    ];
    for (const { value: rawValue, base: amountBase } of amountInputs) {
      if (
        rawValue === undefined ||
        rawValue === null ||
        String(rawValue).trim() === ""
      ) {
        continue;
      }
      const value = Number(rawValue);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error("Los montos deben ser mayores o iguales a cero");
      }
      if (Math.abs(value * 10000 - Math.round(value * 10000)) > 0.000001) {
        throw new Error("Los montos aceptan como máximo cuatro decimales");
      }
      if (value - amountBase > 0.000001) {
        throw new Error("El monto no puede exceder el subtotal de la factura");
      }
    }

    const items = await tx
      .select({
        taxCode: invoiceItems.taxCode,
        taxAmount: invoiceItems.taxAmount,
        taxBreakdown: invoiceItems.taxBreakdown,
      })
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, invoiceId));
    const baseIsvAmount = getInvoiceBaseIsvAmount(items);
    const calculated = calculateInvoiceDocumentAdjustments({
      subtotal: invoice.subtotal,
      baseIsvAmount,
      input: contractual ? { ...input, advanceAmortizationAmount: contractual.snapshot.amount, advanceAmortizationPercent: undefined } : input,
      advanceAmortizationBaseAmount: contractual?.context.baseAmount,
    });
    const netPayable = calculateInvoiceNetPayable({
      total: invoice.total,
      fiscalRetentionTotal: invoice.retentionTotal,
      otherRetentionTotal: calculated.otherRetentionTotal,
      documentDiscountTotal: calculated.documentDiscountTotal,
      creditNoteTotal: invoice.creditNoteTotal,
      debitNoteTotal: invoice.debitNoteTotal,
    });
    if (netPayable < -0.000001) {
      throw new Error(
        "Las retenciones y descuentos no pueden exceder el total de la factura"
      );
    }

    const values: InsertInvoiceDocumentAdjustment[] =
      calculated.calculations.map(calculation => ({
        invoiceId,
        adjustmentType: calculation.adjustmentType,
        inputMode: calculation.adjustmentType === "advance_amortization" && contractual?.snapshot.treatment === "legacy_manual"
          ? contractual.snapshot.inputMode : calculation.inputMode,
        percentage: (calculation.adjustmentType === "advance_amortization" && contractual?.snapshot.treatment === "legacy_manual" && contractual.snapshot.inputMode === "percentage"
          ? Number(contractual.snapshot.inputValue) : calculation.percentage).toFixed(8),
        baseAmount: toMoneyString4(calculation.baseAmount),
        amount: toMoneyString4(calculation.amount),
        updatedAt: new Date(),
      }));

    await tx
      .delete(invoiceDocumentAdjustments)
      .where(eq(invoiceDocumentAdjustments.invoiceId, invoiceId));
    const documentAdjustments =
      values.length > 0
        ? await tx.insert(invoiceDocumentAdjustments).values(values).returning()
        : [];
    if (contractual) await saveContractualSnapshot(tx, contractual, documentAdjustments.find(a => a.adjustmentType === "advance_amortization")?.id ?? null, actorId);
    const [updatedInvoice] = await tx
      .update(invoices)
      .set({
        otherRetentionTotal: toMoneyString4(calculated.otherRetentionTotal),
        documentDiscountTotal: toMoneyString4(calculated.documentDiscountTotal),
        netPayable: toMoneyString4(Math.max(0, netPayable)),
        updatedAt: new Date(),
      })
      .where(eq(invoices.id, invoiceId))
      .returning();

    return { invoice: updatedInvoice, documentAdjustments };
  });
}

// ============================================================
// WAREHOUSE EXITS
// ============================================================
function buildWarehouseExitDocument(params: {
  exitNumber: string;
  projectLabel: string;
  warehouseLabel: string;
  exitDate: Date | string | null | undefined;
  printedAt?: Date | string | null | undefined;
  receivedByName?: string | null;
  notes?: string | null;
  items: Array<{
    sapItemCode: string;
    itemName: string;
    warehouseLabel?: string | null;
    storageLocation?: string | null;
    quantity: string | number;
    unit?: string | null;
    targetLabel?: string | null;
    notes?: string | null;
  }>;
}) {
  return buildProcurementPdfBase64({
    title: "Salida de Inventario",
    documentNumber: params.exitNumber,
    badgeText: "SB",
    primaryFields: [
      {
        label: "Proyecto",
        value: params.projectLabel,
      },
      {
        label: "Bodega",
        value: params.warehouseLabel,
      },
    ],
    secondaryFields: [
      {
        label: "Fecha salida",
        value: formatDateLabel(params.exitDate),
      },
      {
        label: "Generado",
        value: formatDateLabel(params.printedAt ?? new Date()),
      },
      {
        label: "Items",
        value: `${params.items.length} registrados`,
      },
      {
        label: "Recibido por",
        value: params.receivedByName?.trim() || "-",
      },
    ],
    items: params.items.map(item => ({
      description: item.itemName,
      quantityLabel: `${item.quantity} ${item.unit ?? ""}`.trim(),
      metaLines: [
        ...(item.sapItemCode ? [`SAP: ${item.sapItemCode}`] : []),
        ...(item.warehouseLabel ? [`Bodega: ${item.warehouseLabel}`] : []),
        `Ubicación: ${normalizeInventoryStorageLocation(item.storageLocation) ?? "Sin ubicación"}`,
        ...(item.targetLabel ? [`Destino: ${item.targetLabel}`] : []),
        ...((item.notes ?? params.notes)
          ? [`Notas: ${item.notes ?? params.notes}`]
          : []),
      ],
    })),
    generatedLabel: formatDateLabel(params.printedAt ?? new Date()),
    footerNote: "Salida de bodega emitida automáticamente por BuildReq.",
    detailTitle: "Detalle de la salida",
    detailDescription: "Resumen de artículos despachados desde la bodega.",
  });
}

function buildWarehouseExitTargetLabel(item: {
  targetType?: "subproyecto" | "activo_fijo" | null;
  subProjectId?: number | null;
  subproject?: { code?: string | null; name?: string | null } | null;
  fixedAssetSapItemCode?: string | null;
  fixedAssetName?: string | null;
}) {
  if (item.targetType === "subproyecto") {
    if (item.subproject) {
      return `${item.subproject.code ?? ""} - ${item.subproject.name ?? ""}`.trim();
    }
    return item.subProjectId ? `Subproyecto #${item.subProjectId}` : null;
  }
  if (item.targetType === "activo_fijo") {
    const code = item.fixedAssetSapItemCode?.trim();
    const name = item.fixedAssetName?.trim();
    if (code && name) return `${code} - ${name}`;
    return code || name || null;
  }
  return null;
}

function buildWarehouseExitWarehouseLabel(params: {
  warehouse?: { displayName?: string | null; name?: string | null } | null;
  items?: Array<{
    warehouse?: { displayName?: string | null; name?: string | null } | null;
  }>;
}) {
  const itemLabels = Array.from(
    new Set(
      (params.items ?? [])
        .map(
          item =>
            item.warehouse?.displayName?.trim() || item.warehouse?.name?.trim()
        )
        .filter((label): label is string => Boolean(label))
    )
  );

  if (itemLabels.length === 1) return itemLabels[0];
  if (itemLabels.length > 1) return "Varios almacenes";

  const directLabel =
    params.warehouse?.displayName?.trim() || params.warehouse?.name?.trim();
  if (directLabel) return directLabel;

  return "Bodega del proyecto";
}

export async function listWarehouseExits(filters?: {
  ids?: number[];
  projectId?: number;
  projectIds?: number[];
  status?: string;
  includePrintedDocumentContent?: boolean;
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [];
  if (filters?.ids) {
    conditions.push(
      filters.ids.length > 0
        ? inArray(warehouseExits.id, filters.ids)
        : sql`false`
    );
  }
  if (filters?.projectId) {
    conditions.push(eq(warehouseExits.projectId, filters.projectId));
  }
  if (filters?.projectIds) {
    applyProjectScope(conditions, warehouseExits.projectId, filters.projectIds);
  }
  if (filters?.status) {
    conditions.push(eq(warehouseExits.status, filters.status as any));
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select({
      warehouseExit: selectWarehouseExitColumns(
        filters?.includePrintedDocumentContent !== false
      ),
      project: projects,
      warehouse: warehouses,
      createdBy: selectPublicUserColumns(users),
      itemCount: count(warehouseExitItems.id),
      totalQuantity: sql<string>`coalesce(sum(${warehouseExitItems.quantity}), 0)`,
    })
    .from(warehouseExits)
    .leftJoin(projects, eq(warehouseExits.projectId, projects.id))
    .leftJoin(warehouses, eq(warehouseExits.warehouseId, warehouses.id))
    .leftJoin(users, eq(warehouseExits.createdById, users.id))
    .leftJoin(
      warehouseExitItems,
      eq(warehouseExitItems.warehouseExitId, warehouseExits.id)
    )
    .where(where)
    .groupBy(
      warehouseExits.id,
      warehouseExits.exitNumber,
      warehouseExits.projectId,
      warehouseExits.warehouseId,
      warehouseExits.destinationProjectId,
      warehouseExits.destinationWarehouseId,
      warehouseExits.materialRequestId,
      warehouseExits.createdById,
      warehouseExits.emittedById,
      warehouseExits.cancelledById,
      warehouseExits.status,
      warehouseExits.exitDate,
      warehouseExits.emittedAt,
      warehouseExits.cancelledAt,
      warehouseExits.cancellationReason,
      warehouseExits.notes,
      warehouseExits.printedDocumentName,
      warehouseExits.printedDocumentMimeType,
      warehouseExits.printedDocumentContent,
      warehouseExits.printedAt,
      warehouseExits.createdAt,
      warehouseExits.updatedAt,
      projects.id,
      projects.code,
      projects.name,
      projects.description,
      projects.location,
      projects.status,
      projects.warehouseId,
      projects.sapProjectCode,
      projects.demoBatchKey,
      projects.createdAt,
      projects.updatedAt,
      warehouses.id,
      warehouses.code,
      warehouses.localCode,
      warehouses.name,
      warehouses.displayName,
      warehouses.description,
      warehouses.isDefault,
      warehouses.isCentralWarehouse,
      warehouses.isSharedWarehouse,
      warehouses.isActive,
      warehouses.createdAt,
      warehouses.updatedAt,
      users.id,
      users.openId,
      users.name,
      users.email,
      users.loginMethod,
      users.role,
      users.buildreqRole,
      users.assignedProjectId,
      users.createdAt,
      users.updatedAt,
      users.lastSignedIn
    )
    .orderBy(desc(warehouseExits.createdAt), desc(warehouseExits.id));

  return rows.map(
    ({
      warehouseExit,
      project,
      warehouse,
      createdBy,
      itemCount,
      totalQuantity,
    }) => ({
      warehouseExit,
      project,
      warehouse,
      createdBy: createdBy
        ? {
            id: createdBy.id,
            name: createdBy.name,
            email: createdBy.email,
          }
        : null,
      itemCount: Number(itemCount ?? 0),
      totalQuantity: toDecimalString(totalQuantity),
    })
  );
}

export async function getWarehouseExitById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const destinationProjects = alias(
    projects,
    "warehouse_exit_destination_projects"
  );
  const destinationWarehouses = alias(
    warehouses,
    "warehouse_exit_destination_warehouses"
  );
  const itemDestinationProjects = alias(
    projects,
    "warehouse_exit_item_destination_projects"
  );
  const itemDestinationWarehouses = alias(
    warehouses,
    "warehouse_exit_item_destination_warehouses"
  );
  const requestProjects = alias(projects, "warehouse_exit_request_projects");
  const rows = await db
    .select({
      warehouseExit: warehouseExits,
      project: projects,
      warehouse: warehouses,
      destinationProject: destinationProjects,
      destinationWarehouse: destinationWarehouses,
      createdBy: selectPublicUserColumns(users),
    })
    .from(warehouseExits)
    .leftJoin(projects, eq(warehouseExits.projectId, projects.id))
    .leftJoin(warehouses, eq(warehouseExits.warehouseId, warehouses.id))
    .leftJoin(
      destinationProjects,
      eq(warehouseExits.destinationProjectId, destinationProjects.id)
    )
    .leftJoin(
      destinationWarehouses,
      eq(warehouseExits.destinationWarehouseId, destinationWarehouses.id)
    )
    .leftJoin(users, eq(warehouseExits.createdById, users.id))
    .where(eq(warehouseExits.id, id))
    .limit(1);

  if (!rows[0]) return undefined;

  const itemRows = await db
    .select({
      item: warehouseExitItems,
      warehouse: warehouses,
      destinationProject: itemDestinationProjects,
      destinationWarehouse: itemDestinationWarehouses,
      subproject: projectSubprojects,
    })
    .from(warehouseExitItems)
    .leftJoin(warehouses, eq(warehouseExitItems.warehouseId, warehouses.id))
    .leftJoin(
      itemDestinationProjects,
      eq(warehouseExitItems.destinationProjectId, itemDestinationProjects.id)
    )
    .leftJoin(
      itemDestinationWarehouses,
      eq(
        warehouseExitItems.destinationWarehouseId,
        itemDestinationWarehouses.id
      )
    )
    .leftJoin(
      projectSubprojects,
      eq(warehouseExitItems.subProjectId, projectSubprojects.id)
    )
    .where(eq(warehouseExitItems.warehouseExitId, id))
    .orderBy(asc(warehouseExitItems.id));
  const items = itemRows.map(
    ({
      item,
      warehouse,
      destinationProject,
      destinationWarehouse,
      subproject,
    }) => ({
      ...item,
      warehouse: warehouse ? mapWarehouseSummary(warehouse) : null,
      destinationProject: destinationProject
        ? {
            id: destinationProject.id,
            code: destinationProject.code,
            name: destinationProject.name,
          }
        : null,
      destinationWarehouse: destinationWarehouse
        ? mapWarehouseSummary(destinationWarehouse)
        : null,
      subproject: subproject
        ? {
            id: subproject.id,
            code: subproject.code,
            name: subproject.name,
            description: subproject.description,
          }
        : null,
    })
  );

  const returnedQuantityByExitItemId = new Map<number, number>();
  const warehouseExitItemIds = items.map(item => item.id);
  if (warehouseExitItemIds.length > 0) {
    const returnedRows = await db
      .select({
        sourceWarehouseExitItemId:
          reverseLogisticsItems.sourceWarehouseExitItemId,
        quantity: reverseLogisticsItems.quantity,
      })
      .from(reverseLogisticsItems)
      .innerJoin(
        reverseLogistics,
        eq(reverseLogisticsItems.reverseLogisticId, reverseLogistics.id)
      )
      .where(
        and(
          inArray(
            reverseLogisticsItems.sourceWarehouseExitItemId,
            warehouseExitItemIds
          ),
          sql`${reverseLogistics.status} <> 'rechazada'`
        )
      );

    for (const row of returnedRows) {
      if (!row.sourceWarehouseExitItemId) continue;
      returnedQuantityByExitItemId.set(
        row.sourceWarehouseExitItemId,
        (returnedQuantityByExitItemId.get(row.sourceWarehouseExitItemId) ?? 0) +
          parseDecimal(row.quantity)
      );
    }
  }

  const inventoryConditions = items.map(item => {
    const identityCondition = item.sapItemCode?.trim()
      ? eq(inventoryItems.sapItemCode, item.sapItemCode.trim())
      : sql`lower(${inventoryItems.name}) = lower(${item.itemName})`;
    const warehouseId = item.warehouseId ?? rows[0].warehouseExit.warehouseId;
    return and(
      identityCondition,
      typeof warehouseId === "number"
        ? eq(inventoryItems.warehouseId, warehouseId)
        : sql`true`,
      or(
        eq(inventoryItems.projectId, rows[0].warehouseExit.projectId),
        isNull(inventoryItems.projectId)
      )
    )!;
  });
  const inventoryRowsForExitItems =
    inventoryConditions.length > 0
      ? await db
          .select()
          .from(inventoryItems)
          .where(or(...inventoryConditions))
      : [];

  const enrichedItems = items.map(item => {
    const warehouseId = item.warehouseId ?? rows[0].warehouseExit.warehouseId;
    const allLocationStockRows = inventoryRowsForExitItems.filter(
      row =>
        (typeof warehouseId !== "number" || row.warehouseId === warehouseId) &&
        (row.projectId === rows[0].warehouseExit.projectId ||
          row.projectId === null) &&
        (item.sapItemCode?.trim()
          ? row.sapItemCode === item.sapItemCode.trim()
          : row.name.toLowerCase() === item.itemName.toLowerCase())
    );
    const itemStorageLocation = normalizeInventoryStorageLocation(
      item.storageLocation
    );
    const stockRows = item.storageLocation
      ? allLocationStockRows.filter(
          row =>
            normalizeInventoryStorageLocation(row.storageLocation) ===
            itemStorageLocation
        )
      : allLocationStockRows;
    const availableQuantity = stockRows.reduce(
      (sum, row) => sum + parseDecimal(row.currentStock),
      0
    );
    const storageLocationOptionsByKey = new Map<
      string,
      { storageLocation: string | null; label: string; quantity: string }
    >();
    for (const row of allLocationStockRows) {
      const storageLocation = normalizeInventoryStorageLocation(
        row.storageLocation
      );
      const key = storageLocation?.toLowerCase() ?? "";
      const current = storageLocationOptionsByKey.get(key);
      storageLocationOptionsByKey.set(key, {
        storageLocation,
        label: storageLocation ?? "Sin ubicación",
        quantity: toDecimalString(
          parseDecimal(current?.quantity) + parseDecimal(row.currentStock)
        ),
      });
    }
    const currentStorageLocation = normalizeInventoryStorageLocation(
      item.storageLocation
    );
    const currentStorageLocationKey =
      currentStorageLocation?.toLowerCase() ?? "";
    if (!storageLocationOptionsByKey.has(currentStorageLocationKey)) {
      storageLocationOptionsByKey.set(currentStorageLocationKey, {
        storageLocation: currentStorageLocation,
        label: currentStorageLocation ?? "Sin ubicación",
        quantity: "0.00",
      });
    }
    const exitQuantity = parseDecimal(item.quantity);
    const returnedQuantity = returnedQuantityByExitItemId.get(item.id) ?? 0;
    const stockAfterExit =
      rows[0].warehouseExit.status === "emitida"
        ? availableQuantity
        : availableQuantity - exitQuantity;

    return {
      ...item,
      availableQuantity: toDecimalString(availableQuantity),
      storageLocationOptions: Array.from(
        storageLocationOptionsByKey.values()
      ).sort((left, right) => {
        if (left.storageLocation && !right.storageLocation) return -1;
        if (!left.storageLocation && right.storageLocation) return 1;
        return left.label.localeCompare(right.label);
      }),
      stockAfterExit: toDecimalString(stockAfterExit),
      returnedQuantity: toDecimalString(returnedQuantity),
      returnableQuantity: toDecimalString(
        Math.max(exitQuantity - returnedQuantity, 0)
      ),
    };
  });

  let materialRequestSummary: {
    id: number;
    requestNumber: string;
    requestedById: number | null;
    projectId: number;
    project: {
      id: number;
      code: string;
      name: string;
    } | null;
  } | null = null;
  let requestedBySummary: {
    id: number;
    name: string | null;
    email: string | null;
  } | null = null;

  if (rows[0].warehouseExit.materialRequestId) {
    const [requestRow] = await db
      .select({
        request: materialRequests,
        requestedBy: selectPublicUserColumns(users),
        requestProject: requestProjects,
      })
      .from(materialRequests)
      .leftJoin(users, eq(materialRequests.requestedById, users.id))
      .leftJoin(
        requestProjects,
        eq(materialRequests.projectId, requestProjects.id)
      )
      .where(eq(materialRequests.id, rows[0].warehouseExit.materialRequestId))
      .limit(1);

    if (requestRow?.request) {
      materialRequestSummary = {
        id: requestRow.request.id,
        requestNumber: requestRow.request.requestNumber,
        requestedById: requestRow.request.requestedById,
        projectId: requestRow.request.projectId,
        project: requestRow.requestProject
          ? {
              id: requestRow.requestProject.id,
              code: requestRow.requestProject.code,
              name: requestRow.requestProject.name,
            }
          : null,
      };
    }
    if (requestRow?.requestedBy) {
      requestedBySummary = {
        id: requestRow.requestedBy.id,
        name: requestRow.requestedBy.name,
        email: requestRow.requestedBy.email,
      };
    }
  }

  const warehouseExit =
    rows[0].warehouseExit.status === "emitida"
      ? {
          ...rows[0].warehouseExit,
          printedDocumentName: `${rows[0].warehouseExit.exitNumber}.pdf`,
          printedDocumentMimeType: "application/pdf",
          printedDocumentContent: buildWarehouseExitDocument({
            exitNumber: rows[0].warehouseExit.exitNumber,
            projectLabel: rows[0].project
              ? `${rows[0].project.code} - ${rows[0].project.name}`
              : `Proyecto ${rows[0].warehouseExit.projectId}`,
            warehouseLabel: buildWarehouseExitWarehouseLabel({
              warehouse: rows[0].warehouse,
              items: enrichedItems,
            }),
            exitDate: rows[0].warehouseExit.exitDate,
            receivedByName: rows[0].warehouseExit.receivedByName,
            printedAt:
              rows[0].warehouseExit.printedAt ??
              rows[0].warehouseExit.emittedAt ??
              new Date(),
            notes: rows[0].warehouseExit.notes,
            items: enrichedItems.map(item => ({
              sapItemCode: item.sapItemCode,
              itemName: item.itemName,
              warehouseLabel:
                item.warehouse?.displayName || item.warehouse?.name || null,
              storageLocation: item.storageLocation ?? null,
              quantity: item.quantity,
              unit: item.unit,
              targetLabel: [
                item.destinationProject || item.destinationWarehouse
                  ? [
                      item.destinationProject
                        ? `${item.destinationProject.code} - ${item.destinationProject.name}`
                        : item.destinationProjectId
                          ? `Proyecto ${item.destinationProjectId}`
                          : null,
                      item.destinationWarehouse?.displayName ||
                        item.destinationWarehouse?.name ||
                        (item.destinationWarehouseId
                          ? `Almacén ${item.destinationWarehouseId}`
                          : null),
                    ]
                      .filter(Boolean)
                      .join(" / ")
                  : null,
                buildWarehouseExitTargetLabel(item),
              ]
                .filter(Boolean)
                .join(" | "),
              notes: item.notes,
            })),
          }),
        }
      : rows[0].warehouseExit;

  return {
    ...rows[0],
    warehouseExit,
    createdBy: rows[0].createdBy
      ? {
          id: rows[0].createdBy.id,
          name: rows[0].createdBy.name,
          email: rows[0].createdBy.email,
        }
      : null,
    materialRequest: materialRequestSummary,
    requestedBy: requestedBySummary,
    items: enrichedItems,
  };
}

async function resolveWarehouseExitItemTarget(params: {
  projectId: number;
  requestNumber?: string | null;
  itemName: string;
  targetType?: "subproyecto" | "activo_fijo" | null;
  subProjectId?: number | null;
  fixedAssetSapItemCode?: string | null;
  fixedAssetName?: string | null;
}) {
  if (!params.targetType) {
    return {
      targetType: null,
      subProjectId: null,
      fixedAssetSapItemCode: null,
      fixedAssetName: null,
    };
  }

  if (params.targetType === "subproyecto") {
    if (!params.subProjectId) {
      throw new Error(
        `Seleccione un subproyecto válido para ${params.itemName}`
      );
    }

    const subproject = await getProjectSubprojectById(params.subProjectId);
    if (
      !subproject ||
      subproject.projectId !== params.projectId ||
      subproject.isActive === false
    ) {
      throw new Error(
        `El subproyecto de ${params.itemName} no pertenece al proyecto o está inactivo`
      );
    }

    return {
      targetType: "subproyecto" as const,
      subProjectId: subproject.id,
      fixedAssetSapItemCode: null,
      fixedAssetName: null,
    };
  }

  const fixedAssetSapItemCode = params.fixedAssetSapItemCode?.trim();
  if (!fixedAssetSapItemCode) {
    throw new Error(
      `Seleccione un activo fijo válido para ${params.itemName}; no hay código de activo fijo destino guardado`
    );
  }

  const fixedAsset = await getActiveFixedAssetByCode(
    fixedAssetSapItemCode,
    params.projectId
  );
  if (!fixedAsset) {
    throw new Error(
      await buildFixedAssetTargetDiagnostic({
        itemCode: fixedAssetSapItemCode,
        itemName: params.itemName,
        projectId: params.projectId,
        requestNumber: params.requestNumber,
      })
    );
  }

  return {
    targetType: "activo_fijo" as const,
    subProjectId: null,
    fixedAssetSapItemCode: fixedAsset.itemCode,
    fixedAssetName: params.fixedAssetName?.trim() || fixedAsset.description,
  };
}

export async function createWarehouseExit(
  data: Omit<
    InsertWarehouseExit,
    | "exitNumber"
    | "warehouseId"
    | "emittedAt"
    | "emittedById"
    | "cancelledAt"
    | "cancelledById"
    | "cancellationReason"
    | "printedDocumentName"
    | "printedDocumentMimeType"
    | "printedDocumentContent"
    | "printedAt"
  >,
  items: Omit<InsertWarehouseExitItem, "warehouseExitId">[]
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  if (items.length === 0) {
    throw new Error("Debe registrar al menos un ítem");
  }

  const project = await getProjectForDiagnostic(data.projectId);
  if (!project) {
    throw new Error("El proyecto seleccionado no existe");
  }
  const [materialRequestTarget] = data.materialRequestId
    ? await db
        .select({
          projectId: materialRequests.projectId,
          requestNumber: materialRequests.requestNumber,
        })
        .from(materialRequests)
        .where(eq(materialRequests.id, data.materialRequestId))
        .limit(1)
    : [null];
  const targetProjectId = materialRequestTarget?.projectId ?? project.id;
  const targetRequestNumber = materialRequestTarget?.requestNumber ?? null;
  const hasDestinationScope =
    data.destinationProjectId != null || data.destinationWarehouseId != null;
  const destinationAssignment = hasDestinationScope
    ? await resolveProjectAssignment(
        data.destinationProjectId ?? null,
        data.destinationWarehouseId ?? null
      )
    : null;
  if (hasDestinationScope && !destinationAssignment) {
    throw new Error("Seleccione almacén destino y proyecto/bodega destino");
  }

  const exitNumber = await generateWarehouseExitNumber(data.projectId);
  const normalizedItems = await Promise.all(
    items.map(async item => {
      const sapItemCode = item.sapItemCode?.trim();
      if (!sapItemCode) {
        throw new Error("Todos los ítems deben tener código SAP");
      }
      const quantity = parseDecimal(item.quantity);
      if (quantity <= 0) {
        throw new Error("Todas las cantidades deben ser mayores que cero");
      }

      const assignment = await resolveProjectAssignment(
        project.id,
        item.warehouseId
      );
      if (!assignment) {
        throw new Error("Debe seleccionar almacén para todos los ítems");
      }
      const hasItemDestinationScope =
        item.destinationProjectId != null ||
        item.destinationWarehouseId != null;
      const itemDestinationAssignment = hasItemDestinationScope
        ? await resolveProjectAssignment(
            item.destinationProjectId ?? null,
            item.destinationWarehouseId ?? null
          )
        : null;
      if (hasItemDestinationScope && !itemDestinationAssignment) {
        throw new Error(
          `Seleccione almacén destino y bodega/proyecto destino para ${item.itemName}`
        );
      }
      const target = await resolveWarehouseExitItemTarget({
        projectId: targetProjectId,
        requestNumber: targetRequestNumber,
        itemName: item.itemName,
        targetType: item.targetType,
        subProjectId: item.subProjectId,
        fixedAssetSapItemCode: item.fixedAssetSapItemCode,
        fixedAssetName: item.fixedAssetName,
      });

      return {
        warehouseId: assignment.warehouseId,
        destinationProjectId: itemDestinationAssignment?.projectId ?? null,
        destinationWarehouseId: itemDestinationAssignment?.warehouseId ?? null,
        materialRequestItemId: item.materialRequestItemId ?? null,
        sapItemCode,
        itemName: item.itemName.trim(),
        quantity: toDecimalString(quantity),
        unit: item.unit?.trim() || null,
        storageLocation: normalizeInventoryStorageLocation(
          item.storageLocation
        ),
        ...target,
        notes: item.notes?.trim() || null,
      };
    })
  );
  const itemWarehouseIds = Array.from(
    new Set(normalizedItems.map(item => item.warehouseId))
  );
  const headerWarehouseId =
    itemWarehouseIds.length === 1 ? itemWarehouseIds[0] : null;
  const itemDestinationProjectIds = Array.from(
    new Set(
      normalizedItems
        .map(item => item.destinationProjectId)
        .filter((projectId): projectId is number => projectId != null)
    )
  );
  const itemDestinationWarehouseIds = Array.from(
    new Set(
      normalizedItems
        .map(item => item.destinationWarehouseId)
        .filter((warehouseId): warehouseId is number => warehouseId != null)
    )
  );
  const headerDestinationProjectId =
    itemDestinationProjectIds.length === 1
      ? itemDestinationProjectIds[0]
      : (destinationAssignment?.projectId ?? null);
  const headerDestinationWarehouseId =
    itemDestinationWarehouseIds.length === 1
      ? itemDestinationWarehouseIds[0]
      : (destinationAssignment?.warehouseId ?? null);
  const [created] = await db
    .insert(warehouseExits)
    .values({
      ...data,
      exitNumber,
      warehouseId: headerWarehouseId,
      destinationProjectId: headerDestinationProjectId,
      destinationWarehouseId: headerDestinationWarehouseId,
      status: data.status ?? "borrador",
      exitDate: data.exitDate ?? new Date(),
    })
    .returning({ id: warehouseExits.id });

  await db.insert(warehouseExitItems).values(
    normalizedItems.map(item => ({
      ...item,
      warehouseExitId: created.id,
    }))
  );

  return {
    id: created.id,
    exitNumber,
    warehouseId: headerWarehouseId,
  };
}

async function applyWarehouseExitToRequestItem(params: {
  exitNumber: string;
  requestItemId: number;
  quantity: string | number;
  note?: string | null;
  processedById: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [item] = await db
    .select()
    .from(requestItems)
    .where(eq(requestItems.id, params.requestItemId))
    .limit(1);
  if (!item) {
    throw new Error("Ítem de requisición no encontrado");
  }

  const requested = parseDecimal(item.quantity);
  const alreadyDispatched = parseDecimal(item.dispatchedQuantity);
  const dispatchedIncrement = parseDecimal(params.quantity);
  const pendingForExit = getWarehouseExitPendingQuantityForRequestItem(item);
  const nextDispatched = alreadyDispatched + dispatchedIncrement;
  const nextDelivered = Math.max(
    parseDecimal(item.deliveredQuantity),
    nextDispatched
  );
  const nextFulfilled = Math.max(nextDelivered, nextDispatched);
  const nextStatus =
    nextFulfilled <= 0
      ? "pendiente"
      : nextFulfilled < requested
        ? "parcial"
        : "completo";

  if (dispatchedIncrement <= 0) {
    throw new Error("La cantidad despachada debe ser mayor que cero");
  }

  if (dispatchedIncrement - pendingForExit > 0.000001) {
    throw new Error(
      "La cantidad despachada no puede exceder la cantidad recibida disponible para salida"
    );
  }

  await db
    .update(requestItems)
    .set({
      dispatchedQuantity: toDecimalString(nextDispatched),
      deliveredQuantity: toDecimalString(nextDelivered),
      warehouseExitNote: params.note ?? null,
      status: nextStatus,
      updatedAt: new Date(),
    })
    .where(eq(requestItems.id, params.requestItemId));

  const [existingFlow] = await db
    .select()
    .from(supplyFlowRecords)
    .where(
      and(
        eq(supplyFlowRecords.requestId, item.requestId),
        eq(supplyFlowRecords.requestItemId, params.requestItemId),
        eq(supplyFlowRecords.flowType, "despacho_bodega"),
        eq(supplyFlowRecords.sapDocumentNumber, params.exitNumber)
      )
    )
    .limit(1);

  if (existingFlow) {
    await db
      .update(supplyFlowRecords)
      .set({
        notes: params.note ?? existingFlow.notes,
        sapDocumentNumber: params.exitNumber,
        status: nextDispatched < requested ? "en_proceso" : "completado",
        updatedAt: new Date(),
      })
      .where(eq(supplyFlowRecords.id, existingFlow.id));
  } else {
    await db.insert(supplyFlowRecords).values({
      requestId: item.requestId,
      requestItemId: params.requestItemId,
      flowType: "despacho_bodega",
      sourceWarehouse: "Bodega del Proyecto",
      sapDocumentType: "salida_inventario",
      sapDocumentNumber: params.exitNumber,
      processedById: params.processedById,
      notes: params.note ?? null,
      status: nextDispatched < requested ? "en_proceso" : "completado",
    });
  }

  return { status: nextStatus, requestId: item.requestId };
}

export async function updateWarehouseExitDraft(
  id: number,
  params: {
    receivedByName?: string | null;
    notes?: string | null;
    items: Array<{
      id: number;
      quantity: string | number;
      storageLocation?: string | null;
      notes?: string | null;
    }>;
  }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const detail = await getWarehouseExitById(id);
  if (!detail) {
    throw new Error("Salida de bodega no encontrada");
  }
  if (detail.warehouseExit.status !== "borrador") {
    throw new Error("Solo se pueden editar salidas en borrador");
  }
  if (params.items.length === 0) {
    throw new Error("Debe registrar al menos un ítem");
  }

  const inputByItemId = new Map(params.items.map(item => [item.id, item]));
  if (inputByItemId.size !== params.items.length) {
    throw new Error("No se puede repetir un ítem en la edición");
  }

  const detailItemIds = new Set(detail.items.map(item => item.id));
  const includesAllItems =
    inputByItemId.size === detailItemIds.size &&
    Array.from(inputByItemId.keys()).every(itemId => detailItemIds.has(itemId));
  if (!includesAllItems) {
    throw new Error("La edición debe incluir todos los ítems del borrador");
  }

  const requestItemIds = Array.from(
    new Set(
      detail.items
        .map(item => item.materialRequestItemId)
        .filter((itemId): itemId is number => typeof itemId === "number")
    )
  );
  const requestItemRows =
    requestItemIds.length > 0
      ? await db
          .select()
          .from(requestItems)
          .where(inArray(requestItems.id, requestItemIds))
      : [];
  const requestItemById = new Map(requestItemRows.map(item => [item.id, item]));

  const requestedByStockKey = new Map<
    string,
    {
      sapItemCode: string | null;
      itemName: string;
      warehouseId: number;
      storageLocation: string | null;
      quantity: number;
    }
  >();
  const normalizedItems = detail.items.map(item => {
    const input = inputByItemId.get(item.id)!;
    const quantity = parseDecimal(input.quantity);
    const returnedQuantity = parseDecimal(item.returnedQuantity);
    if (quantity <= 0) {
      throw new Error(
        `La cantidad de ${item.itemName} debe ser mayor que cero`
      );
    }
    if (returnedQuantity - quantity > 0.000001) {
      throw new Error(
        `La cantidad de ${item.itemName} no puede ser menor a lo ya devuelto`
      );
    }

    if (item.materialRequestItemId) {
      const requestItem = requestItemById.get(item.materialRequestItemId);
      if (!requestItem) {
        throw new Error(
          `Ítem de requisición no encontrado para ${item.itemName}`
        );
      }
      const pendingQuantity =
        getWarehouseExitPendingQuantityForRequestItem(requestItem);
      if (quantity - pendingQuantity > 0.000001) {
        throw new Error(
          `La cantidad de ${item.itemName} no puede exceder la cantidad pendiente para salida`
        );
      }
    }

    const warehouseId = item.warehouseId ?? detail.warehouseExit.warehouseId;
    if (!warehouseId) {
      throw new Error(`El ítem ${item.itemName} no tiene bodega asignada`);
    }

    const sapItemCode = item.sapItemCode?.trim() || null;
    const storageLocation = normalizeInventoryStorageLocation(
      input.storageLocation
    );
    const stockKey = `${
      sapItemCode || item.itemName.trim().toLowerCase()
    }::${warehouseId}::${storageLocation ?? ""}`;
    const current = requestedByStockKey.get(stockKey) ?? {
      sapItemCode,
      itemName: item.itemName,
      warehouseId,
      storageLocation,
      quantity: 0,
    };
    current.quantity += quantity;
    requestedByStockKey.set(stockKey, current);

    return {
      id: item.id,
      quantity: toDecimalString(quantity),
      storageLocation,
      notes: input.notes?.trim() || null,
    };
  });

  for (const requested of Array.from(requestedByStockKey.values())) {
    const stockRows = await listInventoryRowsForStock({
      sapItemCode: requested.sapItemCode,
      itemName: requested.itemName,
      projectId: detail.warehouseExit.projectId,
      warehouseId: requested.warehouseId,
      ...(requested.storageLocation
        ? { storageLocation: requested.storageLocation }
        : {}),
      includeUnclassifiedProjectStock: true,
    });
    const availableQuantity = stockRows.reduce(
      (sum, row) => sum + parseDecimal(row.currentStock),
      0
    );
    if (requested.quantity - availableQuantity > 0.000001) {
      throw new Error(
        `Stock insuficiente para ${requested.itemName}${
          requested.storageLocation
            ? ` en ${requested.storageLocation}`
            : " en el almacén seleccionado"
        }. Disponible: ${toDecimalString(
          availableQuantity
        )}, solicitado para salida: ${toDecimalString(requested.quantity)}.`
      );
    }
  }

  const normalizedNotes = params.notes?.trim() || null;
  const normalizedReceivedByName = params.receivedByName?.trim() || null;
  await db.transaction(async tx => {
    await tx
      .update(warehouseExits)
      .set({
        receivedByName: normalizedReceivedByName,
        notes: normalizedNotes,
        updatedAt: new Date(),
      })
      .where(eq(warehouseExits.id, id));

    for (const item of normalizedItems) {
      await tx
        .update(warehouseExitItems)
        .set({
          quantity: item.quantity,
          storageLocation: item.storageLocation,
          notes: item.notes,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(warehouseExitItems.id, item.id),
            eq(warehouseExitItems.warehouseExitId, id)
          )
        );
    }

    await tx
      .update(supplyFlowRecords)
      .set({
        notes: normalizedNotes,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(
            supplyFlowRecords.sapDocumentNumber,
            detail.warehouseExit.exitNumber
          ),
          eq(supplyFlowRecords.flowType, "despacho_bodega"),
          eq(supplyFlowRecords.status, "pendiente")
        )
      );
  });

  return getWarehouseExitById(id);
}

export async function emitWarehouseExit(id: number, emittedById: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const detail = await getWarehouseExitById(id);
  if (!detail) {
    throw new Error("Salida de bodega no encontrada");
  }
  if (detail.warehouseExit.status !== "borrador") {
    throw new Error("Solo se pueden emitir salidas en borrador");
  }
  if (!detail.items.length) {
    throw new Error("La salida de bodega no tiene ítems");
  }
  if (!detail.warehouseExit.receivedByName?.trim()) {
    throw new Error("Recibido por es obligatorio para emitir la salida");
  }

  const affectedRequestIds = new Set<number>();
  for (const item of detail.items) {
    await consumeInventoryStock({
      sapItemCode: item.sapItemCode,
      itemName: item.itemName,
      projectId: detail.warehouseExit.projectId,
      warehouseId: item.warehouseId ?? detail.warehouseExit.warehouseId,
      ...(item.storageLocation
        ? { storageLocation: item.storageLocation }
        : {}),
      quantity: item.quantity,
      includeUnclassifiedProjectStock: true,
    });

    if (item.materialRequestItemId) {
      const result = await applyWarehouseExitToRequestItem({
        exitNumber: detail.warehouseExit.exitNumber,
        requestItemId: item.materialRequestItemId,
        quantity: item.quantity,
        note: item.notes ?? detail.warehouseExit.notes,
        processedById: emittedById,
      });
      affectedRequestIds.add(result.requestId);
    }
  }

  const printedAt = new Date();
  const printedDocumentContent = buildWarehouseExitDocument({
    exitNumber: detail.warehouseExit.exitNumber,
    projectLabel: detail.project
      ? `${detail.project.code} - ${detail.project.name}`
      : `Proyecto ${detail.warehouseExit.projectId}`,
    warehouseLabel: buildWarehouseExitWarehouseLabel({
      warehouse: detail.warehouse,
      items: detail.items,
    }),
    exitDate: detail.warehouseExit.exitDate,
    receivedByName: detail.warehouseExit.receivedByName,
    printedAt,
    notes: detail.warehouseExit.notes,
    items: detail.items.map(item => ({
      sapItemCode: item.sapItemCode,
      itemName: item.itemName,
      warehouseLabel:
        item.warehouse?.displayName || item.warehouse?.name || null,
      storageLocation: item.storageLocation ?? null,
      quantity: item.quantity,
      unit: item.unit,
      targetLabel: buildWarehouseExitTargetLabel(item),
      notes: item.notes,
    })),
  });

  await db
    .update(warehouseExits)
    .set({
      status: "emitida",
      emittedById,
      emittedAt: printedAt,
      printedDocumentName: `${detail.warehouseExit.exitNumber}.pdf`,
      printedDocumentMimeType: "application/pdf",
      printedDocumentContent,
      printedAt,
      updatedAt: new Date(),
    })
    .where(eq(warehouseExits.id, id));

  return {
    success: true,
    exitNumber: detail.warehouseExit.exitNumber,
    materialRequestIds: Array.from(affectedRequestIds),
  };
}

export async function cancelWarehouseExitDraft(
  id: number,
  cancelledById: number,
  reason?: string | null
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const detail = await getWarehouseExitById(id);
  if (!detail) {
    throw new Error("Salida de bodega no encontrada");
  }
  if (detail.warehouseExit.status !== "borrador") {
    throw new Error("Solo se pueden anular borradores de salida");
  }

  await db
    .update(warehouseExits)
    .set({
      status: "anulada",
      cancelledById,
      cancelledAt: new Date(),
      cancellationReason: reason ?? null,
      updatedAt: new Date(),
    })
    .where(eq(warehouseExits.id, id));

  await db
    .update(supplyFlowRecords)
    .set({
      status: "cancelado",
      notes: reason ?? detail.warehouseExit.notes,
      updatedAt: new Date(),
    })
    .where(
      eq(supplyFlowRecords.sapDocumentNumber, detail.warehouseExit.exitNumber)
    );

  return { success: true };
}

// ============================================================
// OPENING BALANCES
// ============================================================
export async function listOpeningBalances(filters?: {
  projectId?: number;
  projectIds?: number[];
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [];
  const itemProjectId = sql<number>`coalesce(${openingBalanceItems.projectId}, ${openingBalances.projectId})`;
  if (filters?.projectId) {
    conditions.push(eq(itemProjectId, filters.projectId));
  }
  if (filters?.projectIds) {
    applyProjectScope(conditions, itemProjectId, filters.projectIds);
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select({
      openingBalance: openingBalances,
      project: projects,
      warehouse: warehouses,
      createdBy: selectPublicUserColumns(users),
      itemCount: count(openingBalanceItems.id),
      totalQuantity: sql<string>`coalesce(sum(${openingBalanceItems.quantity}), 0)`,
    })
    .from(openingBalances)
    .leftJoin(projects, eq(openingBalances.projectId, projects.id))
    .leftJoin(warehouses, eq(openingBalances.warehouseId, warehouses.id))
    .leftJoin(users, eq(openingBalances.createdById, users.id))
    .leftJoin(
      openingBalanceItems,
      eq(openingBalanceItems.openingBalanceId, openingBalances.id)
    )
    .where(where)
    .groupBy(
      openingBalances.id,
      openingBalances.balanceNumber,
      openingBalances.projectId,
      openingBalances.warehouseId,
      openingBalances.createdById,
      openingBalances.openingDate,
      openingBalances.notes,
      openingBalances.createdAt,
      openingBalances.updatedAt,
      projects.id,
      projects.code,
      projects.name,
      projects.description,
      projects.location,
      projects.status,
      projects.warehouseId,
      projects.sapProjectCode,
      projects.demoBatchKey,
      projects.createdAt,
      projects.updatedAt,
      warehouses.id,
      warehouses.code,
      warehouses.localCode,
      warehouses.name,
      warehouses.displayName,
      warehouses.description,
      warehouses.isDefault,
      warehouses.isCentralWarehouse,
      warehouses.isSharedWarehouse,
      warehouses.isActive,
      warehouses.createdAt,
      warehouses.updatedAt,
      users.id,
      users.openId,
      users.name,
      users.email,
      users.loginMethod,
      users.role,
      users.buildreqRole,
      users.assignedProjectId,
      users.createdAt,
      users.updatedAt,
      users.lastSignedIn
    )
    .orderBy(desc(openingBalances.createdAt));

  return rows.map(
    ({
      openingBalance,
      project,
      warehouse,
      createdBy,
      itemCount,
      totalQuantity,
    }) => ({
      openingBalance,
      project,
      warehouse,
      createdBy: createdBy
        ? {
            id: createdBy.id,
            name: createdBy.name,
            email: createdBy.email,
          }
        : null,
      itemCount: Number(itemCount ?? 0),
      totalQuantity: toDecimalString(totalQuantity),
    })
  );
}

export async function getOpeningBalanceById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const rows = await db
    .select({
      openingBalance: openingBalances,
      project: projects,
      warehouse: warehouses,
      createdBy: selectPublicUserColumns(users),
    })
    .from(openingBalances)
    .leftJoin(projects, eq(openingBalances.projectId, projects.id))
    .leftJoin(warehouses, eq(openingBalances.warehouseId, warehouses.id))
    .leftJoin(users, eq(openingBalances.createdById, users.id))
    .where(eq(openingBalances.id, id))
    .limit(1);

  if (!rows[0]) return undefined;

  const items = await db
    .select({
      ...getTableColumns(openingBalanceItems),
      project: { id: projects.id, code: projects.code, name: projects.name },
    })
    .from(openingBalanceItems)
    .leftJoin(
      projects,
      eq(
        projects.id,
        sql<number>`coalesce(${openingBalanceItems.projectId}, ${rows[0].openingBalance.projectId})`
      )
    )
    .where(eq(openingBalanceItems.openingBalanceId, id))
    .orderBy(asc(openingBalanceItems.id));

  return {
    ...rows[0],
    createdBy: rows[0].createdBy
      ? {
          id: rows[0].createdBy.id,
          name: rows[0].createdBy.name,
          email: rows[0].createdBy.email,
        }
      : null,
    items,
  };
}

async function validateOpeningBalanceProjects(
  projectIds: number[],
  warehouseId: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const distinctIds = Array.from(new Set(projectIds));
  const activeProjects = await db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(inArray(projects.id, distinctIds), eq(projects.status, "activo"))
    );
  if (activeProjects.length !== distinctIds.length) {
    throw new Error(
      "Seleccione un proyecto activo para cada ítem del saldo inicial"
    );
  }
  for (const projectId of distinctIds) {
    await resolveProjectAssignment(projectId, warehouseId);
  }
}

export async function listOpeningBalanceStorageLocations(params: {
  warehouseId: number;
  projectId: number;
  search?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await validateOpeningBalanceProjects([params.projectId], params.warehouseId);
  const location = sql<string>`nullif(btrim(${inventoryItems.storageLocation}), '')`;
  const conditions = [
    eq(inventoryItems.warehouseId, params.warehouseId),
    eq(inventoryItems.projectId, params.projectId),
    eq(inventoryItems.isActive, true),
    sql`${location} IS NOT NULL`,
  ];
  if (params.search?.trim())
    conditions.push(ilike(location, `%${params.search.trim()}%`));
  const rows = await db
    .selectDistinct({ storageLocation: location })
    .from(inventoryItems)
    .where(and(...conditions))
    .orderBy(location)
    .limit(50);
  return rows.map(row => row.storageLocation);
}

export async function createOpeningBalance(
  data: Omit<InsertOpeningBalance, "balanceNumber">,
  items: OpeningBalanceItemInput[]
): Promise<{ id: number; balanceNumber: string; warehouseId: number }> {
  if (!Number.isSafeInteger(data.projectId) || data.projectId <= 0) {
    throw new Error("Seleccione el proyecto de apertura del saldo inicial");
  }
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  if (!databaseTransactionScope.getStore()) {
    return db.transaction(tx =>
      databaseTransactionScope.run(tx as any, () =>
        createOpeningBalance(data, items)
      )
    );
  }

  const [warehouse] = await db
    .select()
    .from(warehouses)
    .where(
      and(eq(warehouses.id, data.warehouseId), eq(warehouses.isActive, true))
    )
    .limit(1)
    .for("update");
  if (!warehouse)
    throw new Error(
      "Seleccione un almacén activo para registrar el saldo inicial"
    );

  // Serialize numbering for a project even when it has several warehouses.
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, data.projectId))
    .limit(1)
    .for("update");
  if (!project || project.status !== "activo") {
    throw new Error("Seleccione un proyecto de apertura activo");
  }
  const normalized = normalizeOpeningBalanceItems(items, project.id);
  await validateOpeningBalanceProjects(
    [project.id, ...normalized.map(item => item.projectId)],
    warehouse.id
  );

  const [existingBalance] = await db
    .select({ id: openingBalances.id })
    .from(openingBalances)
    .where(eq(openingBalances.warehouseId, warehouse.id))
    .limit(1);
  if (existingBalance)
    throw new Error(
      `La bodega ${warehouse.displayName} ya tiene un saldo inicial registrado.`
    );

  const balanceNumber = await generateOpeningBalanceNumber(project.id);
  const [created] = await db
    .insert(openingBalances)
    .values({
      ...data,
      projectId: project.id,
      balanceNumber,
      warehouseId: warehouse.id,
      openingDate: data.openingDate ?? new Date(),
    })
    .returning({ id: openingBalances.id });
  const normalizedItems = normalized.map(item => ({
    ...item,
    openingBalanceId: created.id,
  }));
  await db.insert(openingBalanceItems).values(normalizedItems);
  for (const item of normalizedItems) {
    await addInventoryStock({
      sapItemCode: item.sapItemCode,
      itemName: item.itemName,
      unit: item.unit,
      projectId: item.projectId,
      quantity: item.quantity,
      warehouseId: warehouse.id,
      warehouseLocation: warehouse.displayName,
      storageLocation: item.storageLocation,
    });
  }
  return { id: created.id, balanceNumber, warehouseId: warehouse.id };
}

export async function addOpeningBalanceItems(
  openingBalanceId: number,
  items: OpeningBalanceItemInput[]
): Promise<{ success: boolean; addedItems: number }> {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  if (!databaseTransactionScope.getStore()) {
    return db.transaction(tx =>
      databaseTransactionScope.run(tx as any, () =>
        addOpeningBalanceItems(openingBalanceId, items)
      )
    );
  }
  const [balance] = await db
    .select()
    .from(openingBalances)
    .where(eq(openingBalances.id, openingBalanceId))
    .limit(1);
  if (!balance) throw new Error("Saldo inicial no encontrado");
  const [warehouse] = await db
    .select()
    .from(warehouses)
    .where(
      and(eq(warehouses.id, balance.warehouseId), eq(warehouses.isActive, true))
    )
    .limit(1)
    .for("update");
  if (!warehouse)
    throw new Error("El saldo inicial no tiene una bodega activa asignada");

  const normalized = normalizeOpeningBalanceItems(items, balance.projectId);
  await validateOpeningBalanceProjects(
    normalized.map(item => item.projectId),
    warehouse.id
  );
  const normalizedItems = normalized.map(item => ({
    ...item,
    openingBalanceId,
  }));
  await db.insert(openingBalanceItems).values(normalizedItems);
  for (const item of normalizedItems) {
    await addInventoryStock({
      sapItemCode: item.sapItemCode,
      itemName: item.itemName,
      unit: item.unit,
      projectId: item.projectId,
      quantity: item.quantity,
      warehouseId: warehouse.id,
      warehouseLocation: warehouse.displayName,
      storageLocation: item.storageLocation,
    });
  }
  await db
    .update(openingBalances)
    .set({ updatedAt: new Date() })
    .where(eq(openingBalances.id, openingBalanceId));
  return { success: true, addedItems: normalizedItems.length };
}

// ============================================================
// REVERSE LOGISTICS
// ============================================================
export async function generateReturnNumber(projectId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return generateProjectScopedDocumentNumber({
    prefix: "DEV",
    projectId,
    selectExistingNumbers: async scopedProjectId => {
      const rows = await db
        .select({ documentNumber: reverseLogistics.returnNumber })
        .from(reverseLogistics)
        .where(eq(reverseLogistics.sourceProjectId, scopedProjectId));
      return rows.map(row => row.documentNumber);
    },
  });
}

function reverseLogisticReasonReopensRequest(reasonCategory: string) {
  return reasonCategory !== "excedente";
}

async function reopenMaterialRequestForWarehouseDispatch(
  requestId: number,
  processedById: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  await db
    .update(materialRequests)
    .set({
      status: "en_proceso",
      workflowStage: "bodega_proyecto",
      closedAt: null,
      processedById,
      processedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(materialRequests.id, requestId));
}

async function reopenRequestItemAfterWarehouseReturn(params: {
  requestItemId: number;
  quantity: string | number;
  processedById: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [item] = await db
    .select()
    .from(requestItems)
    .where(eq(requestItems.id, params.requestItemId))
    .limit(1);
  if (!item) return null;

  const returnedQuantity = parseDecimal(params.quantity);
  if (returnedQuantity <= 0) return item.requestId;

  const requested = parseDecimal(item.quantity);
  const nextDispatched = Math.max(
    parseDecimal(item.dispatchedQuantity) - returnedQuantity,
    0
  );
  const nextDelivered = Math.max(
    parseDecimal(item.deliveredQuantity) - returnedQuantity,
    0
  );
  const nextFulfilled = Math.max(nextDispatched, nextDelivered);
  const nextStatus =
    nextFulfilled <= 0
      ? "pendiente"
      : nextFulfilled < requested
        ? "parcial"
        : "completo";

  await db
    .update(requestItems)
    .set({
      dispatchedQuantity: toDecimalString(nextDispatched),
      deliveredQuantity: toDecimalString(nextDelivered),
      status: nextStatus,
      assignedFlow: "despacho_bodega",
      updatedAt: new Date(),
    })
    .where(eq(requestItems.id, item.id));

  return item.requestId;
}

export async function createWarehouseExitProjectReturn(params: {
  sourceWarehouseExitId: number;
  reasonCategory:
    | "material_defectuoso"
    | "excedente"
    | "error_pedido"
    | "cambio_especificacion"
    | "otro";
  justification: string;
  receivedByName: string;
  createdById: number;
  items: Array<{
    sourceWarehouseExitItemId: number;
    quantity: string;
    condition: "nuevo" | "usado_buen_estado" | "defectuoso" | "danado";
    notes?: string | null;
  }>;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  if (params.items.length === 0) {
    throw new Error("Debe incluir al menos un ítem");
  }

  const detail = await getWarehouseExitById(params.sourceWarehouseExitId);
  if (!detail) {
    throw new Error("Salida de bodega no encontrada");
  }
  if (detail.warehouseExit.status !== "emitida") {
    throw new Error("Solo se pueden devolver materiales de salidas emitidas");
  }

  const sourceItemById = new Map(detail.items.map(item => [item.id, item]));
  const normalizedItems = params.items.map(item => {
    const sourceItem = sourceItemById.get(item.sourceWarehouseExitItemId);
    if (!sourceItem) {
      throw new Error(
        "La devolución incluye un ítem que no pertenece a la salida"
      );
    }

    const quantity = parseDecimal(item.quantity);
    const returnableQuantity = parseDecimal(sourceItem.returnableQuantity);
    if (quantity <= 0) {
      throw new Error(
        `La cantidad de ${sourceItem.itemName} debe ser mayor que cero`
      );
    }
    if (quantity - returnableQuantity > 0.000001) {
      throw new Error(
        `La cantidad de ${sourceItem.itemName} excede lo disponible para devolución`
      );
    }

    return {
      sourceItem,
      quantity: toDecimalString(quantity),
      condition: item.condition,
      notes: item.notes?.trim() || null,
    };
  });

  const returnNumber = await generateReturnNumber(
    detail.warehouseExit.projectId
  );
  const shouldReopenRequest = reverseLogisticReasonReopensRequest(
    params.reasonCategory
  );
  const [reverseLogistic] = await db
    .insert(reverseLogistics)
    .values({
      returnNumber,
      returnType: "devolucion_bodega_proyecto",
      reasonCategory: params.reasonCategory,
      justification: params.justification,
      sourceProjectId: detail.warehouseExit.projectId,
      sourceWarehouseExitId: params.sourceWarehouseExitId,
      originalRequestId: detail.warehouseExit.materialRequestId,
      receivedByName: params.receivedByName.trim(),
      status: "recibida",
      createdById: params.createdById,
      processedById: params.createdById,
      processedAt: new Date(),
    })
    .returning({ id: reverseLogistics.id });

  await db.insert(reverseLogisticsItems).values(
    normalizedItems.map(({ sourceItem, quantity, condition, notes }) => ({
      reverseLogisticId: reverseLogistic.id,
      sourceWarehouseExitItemId: sourceItem.id,
      warehouseId: sourceItem.warehouseId,
      itemName: sourceItem.itemName,
      sapItemCode: sourceItem.sapItemCode,
      quantity,
      unit: sourceItem.unit,
      condition,
      notes,
    }))
  );

  const reopenedRequestIds = new Set<number>();
  for (const { sourceItem, quantity } of normalizedItems) {
    await addInventoryStock({
      sapItemCode: sourceItem.sapItemCode,
      itemName: sourceItem.itemName,
      unit: sourceItem.unit,
      projectId: detail.warehouseExit.projectId,
      warehouseId: sourceItem.warehouseId ?? detail.warehouseExit.warehouseId,
      storageLocation: sourceItem.storageLocation ?? null,
      quantity,
    });

    if (shouldReopenRequest && sourceItem.materialRequestItemId) {
      const requestId = await reopenRequestItemAfterWarehouseReturn({
        requestItemId: sourceItem.materialRequestItemId,
        quantity,
        processedById: params.createdById,
      });
      if (requestId) reopenedRequestIds.add(requestId);
    }
  }

  for (const requestId of Array.from(reopenedRequestIds)) {
    await reopenMaterialRequestForWarehouseDispatch(
      requestId,
      params.createdById
    );
  }

  return {
    id: reverseLogistic.id,
    returnNumber,
    reopenedRequestIds: Array.from(reopenedRequestIds),
  };
}

export async function createReverseLogistic(
  data: Omit<InsertReverseLogistic, "returnNumber">,
  items: Omit<InsertReverseLogisticItem, "reverseLogisticId">[]
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const returnNumber = await generateReturnNumber(data.sourceProjectId);
  const isProjectWarehouseReturn =
    data.returnType === "devolucion_bodega_proyecto";
  const [reverseLogistic] = await db
    .insert(reverseLogistics)
    .values({
      ...data,
      returnNumber,
      status: isProjectWarehouseReturn ? "recibida" : data.status,
      processedById: isProjectWarehouseReturn
        ? data.createdById
        : data.processedById,
      processedAt: isProjectWarehouseReturn ? new Date() : data.processedAt,
    })
    .returning({ id: reverseLogistics.id });
  const reverseLogisticId = reverseLogistic.id;

  if (items.length > 0) {
    await db
      .insert(reverseLogisticsItems)
      .values(items.map(item => ({ ...item, reverseLogisticId })));
  }

  if (isProjectWarehouseReturn) {
    for (const item of items) {
      await addInventoryStock({
        sapItemCode: item.sapItemCode,
        itemName: item.itemName,
        unit: item.unit,
        projectId: data.sourceProjectId,
        warehouseId: item.warehouseId,
        quantity: item.quantity,
      });
    }
  }

  return { id: reverseLogisticId, returnNumber };
}

export async function listReverseLogistics(filters?: {
  returnType?: string;
  status?: string;
  sourceProjectId?: number;
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [];
  if (filters?.returnType)
    conditions.push(eq(reverseLogistics.returnType, filters.returnType as any));
  if (filters?.status)
    conditions.push(eq(reverseLogistics.status, filters.status as any));
  if (filters?.sourceProjectId)
    conditions.push(
      eq(reverseLogistics.sourceProjectId, filters.sourceProjectId)
    );

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const destinationProjects = alias(
    projects,
    "reverse_logistics_destination_projects"
  );
  const destinationWarehouses = alias(
    warehouses,
    "reverse_logistics_destination_warehouses"
  );

  return db
    .select({
      return: reverseLogistics,
      sourceProject: projects,
      destinationProject: destinationProjects,
      destinationWarehouse: destinationWarehouses,
    })
    .from(reverseLogistics)
    .leftJoin(projects, eq(reverseLogistics.sourceProjectId, projects.id))
    .leftJoin(
      destinationProjects,
      eq(reverseLogistics.destinationProjectId, destinationProjects.id)
    )
    .leftJoin(
      destinationWarehouses,
      eq(reverseLogistics.destinationWarehouseId, destinationWarehouses.id)
    )
    .where(where)
    .orderBy(desc(reverseLogistics.createdAt));
}

export async function getReverseLogisticById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const itemWarehouses = alias(warehouses, "reverse_logistics_item_warehouses");
  const destinationProjects = alias(
    projects,
    "reverse_logistics_destination_projects"
  );
  const destinationWarehouses = alias(
    warehouses,
    "reverse_logistics_destination_warehouses"
  );
  const rows = await db
    .select({
      return: reverseLogistics,
      sourceProject: projects,
      destinationProject: destinationProjects,
      destinationWarehouse: destinationWarehouses,
      sourceWarehouseExit: warehouseExits,
      sourceReceipt: receipts,
      sourceWarehouse: warehouses,
      createdBy: selectPublicUserColumns(users),
    })
    .from(reverseLogistics)
    .leftJoin(projects, eq(reverseLogistics.sourceProjectId, projects.id))
    .leftJoin(
      destinationProjects,
      eq(reverseLogistics.destinationProjectId, destinationProjects.id)
    )
    .leftJoin(
      destinationWarehouses,
      eq(reverseLogistics.destinationWarehouseId, destinationWarehouses.id)
    )
    .leftJoin(warehouses, eq(projects.warehouseId, warehouses.id))
    .leftJoin(users, eq(reverseLogistics.createdById, users.id))
    .leftJoin(
      warehouseExits,
      eq(reverseLogistics.sourceWarehouseExitId, warehouseExits.id)
    )
    .leftJoin(receipts, eq(reverseLogistics.sourceReceiptId, receipts.id))
    .where(eq(reverseLogistics.id, id))
    .limit(1);

  if (!rows[0]) return undefined;

  const itemRows = await db
    .select({
      item: reverseLogisticsItems,
      warehouse: itemWarehouses,
    })
    .from(reverseLogisticsItems)
    .leftJoin(
      itemWarehouses,
      eq(reverseLogisticsItems.warehouseId, itemWarehouses.id)
    )
    .where(eq(reverseLogisticsItems.reverseLogisticId, id));
  const items = itemRows.map(({ item, warehouse }) => ({ ...item, warehouse }));
  const linkedTransfers = await db
    .select({
      transferRequest: transferRequests,
      transfer: transfers,
      receipt: receipts,
    })
    .from(transferRequests)
    .leftJoin(transfers, eq(transfers.transferRequestId, transferRequests.id))
    .leftJoin(
      receipts,
      and(
        eq(receipts.sourceType, "transfer" as any),
        eq(receipts.sourceId, transfers.id)
      )
    )
    .where(eq(transferRequests.reverseLogisticId, id))
    .orderBy(
      desc(transferRequests.createdAt),
      desc(transfers.createdAt),
      desc(receipts.createdAt)
    );

  const noteResult = rows[0].return.returnType === "devolucion_proveedor"
    ? await db.execute(sql`select n.id,n."documentNumber" from "financialNotes" n
        where n."sourceReturnId"=${id} or n.id=(select "noteId" from "supplierNoteReturnLinks" where "returnId"=${id}) limit 1`)
    : undefined;
  const linkedCreditNote = (noteResult?.rows[0] as {id:number;documentNumber:string} | undefined) ?? null;
  return { ...rows[0], items, linkedTransfers, linkedCreditNote };
}

export async function createCentralWarehouseTransferFromReverseLogistic(
  id: number,
  createdById: number
) {
  return createTransferFromReverseLogistic(id, createdById);
}

export async function createTransferFromReverseLogistic(
  id: number,
  createdById: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const detail = await getReverseLogisticById(id);
  if (!detail) {
    throw new Error("Devolución no encontrada");
  }

  const isCentralWarehouseReturn =
    detail.return.returnType === "devolucion_bodega_central";
  const isProjectTransferReturn =
    detail.return.returnType === "devolucion_entre_proyectos";

  if (!isCentralWarehouseReturn && !isProjectTransferReturn) {
    throw new Error(
      "Solo las devoluciones a Bodega Central o entre proyectos pueden generar traslado"
    );
  }

  if (detail.return.status !== "pendiente") {
    throw new Error(
      "Solo se puede crear traslado para devoluciones pendientes"
    );
  }

  const [activeTransferRequest] = await db
    .select({
      id: transferRequests.id,
      requestNumber: transferRequests.requestNumber,
    })
    .from(transferRequests)
    .where(
      and(
        eq(transferRequests.reverseLogisticId, id),
        inArray(transferRequests.status, [
          "pendiente",
          "aprobada",
          "convertida",
        ] as any)
      )
    )
    .limit(1);

  if (activeTransferRequest) {
    throw new Error(
      `Ya existe la solicitud de traslado ${activeTransferRequest.requestNumber} para esta devolución`
    );
  }

  if (detail.items.length === 0) {
    throw new Error("La devolución no tiene ítems para trasladar");
  }

  if (isProjectTransferReturn) {
    if (!detail.return.destinationProjectId) {
      throw new Error("La devolución no tiene proyecto destino");
    }

    if (!detail.return.destinationWarehouseId) {
      throw new Error("La devolución no tiene bodega destino");
    }

    const destinationWarehouses = await listProjectWarehouses(
      detail.return.destinationProjectId,
      {
        isActive: true,
      }
    );
    const validDestinationWarehouse = destinationWarehouses.some(
      warehouse => warehouse.id === detail.return.destinationWarehouseId
    );
    if (!validDestinationWarehouse) {
      throw new Error(
        "La bodega destino ya no pertenece al proyecto destino o no está activa"
      );
    }
  }

  const activeWarehouses = await listProjectWarehouses(
    detail.return.sourceProjectId,
    {
      isActive: true,
    }
  );
  const activeWarehouseIds = new Set(
    activeWarehouses.map(warehouse => warehouse.id)
  );

  const quantityByItem = new Map<
    string,
    {
      sapItemCode?: string | null;
      itemName: string;
      warehouseId: number;
      quantity: number;
    }
  >();

  for (const item of detail.items) {
    const quantity = parseDecimal(item.quantity);
    if (quantity <= 0) {
      throw new Error(
        `La cantidad de ${item.itemName} debe ser mayor que cero`
      );
    }

    if (!item.warehouseId || !activeWarehouseIds.has(item.warehouseId)) {
      throw new Error(
        `El almacén origen de ${item.itemName} no pertenece al proyecto origen o no está activo`
      );
    }
    if (
      isProjectTransferReturn &&
      detail.return.destinationWarehouseId &&
      item.warehouseId === detail.return.destinationWarehouseId
    ) {
      throw new Error(
        `${item.itemName}: la bodega destino no puede ser la misma bodega origen`
      );
    }

    const key = item.sapItemCode?.trim()
      ? `sap:${item.sapItemCode.trim()}::wh:${item.warehouseId}`
      : `name:${item.itemName.trim().toLowerCase()}::wh:${item.warehouseId}`;
    const current = quantityByItem.get(key);
    quantityByItem.set(key, {
      sapItemCode: item.sapItemCode,
      itemName: item.itemName,
      warehouseId: item.warehouseId,
      quantity: (current?.quantity ?? 0) + quantity,
    });
  }

  for (const groupedItem of Array.from(quantityByItem.values())) {
    const rows = await listInventoryRowsForStock({
      sapItemCode: groupedItem.sapItemCode,
      itemName: groupedItem.itemName,
      projectId: detail.return.sourceProjectId,
      warehouseId: groupedItem.warehouseId,
    });
    const available = rows.reduce(
      (total, row) => total + parseDecimal(row.currentStock),
      0
    );

    if (available + 0.0001 < groupedItem.quantity) {
      throw new Error(
        `Stock insuficiente para ${groupedItem.itemName}. Disponible: ${toDecimalString(
          available
        )}, solicitado: ${toDecimalString(groupedItem.quantity)}.`
      );
    }
  }

  const transferRequest = await createTransferRequest(
    {
      materialRequestId: null,
      projectId: detail.return.sourceProjectId,
      destinationType: isCentralWarehouseReturn ? "bodega_central" : "proyecto",
      destinationProjectId: isProjectTransferReturn
        ? detail.return.destinationProjectId
        : null,
      reverseLogisticId: detail.return.id,
      createdById,
      status: "pendiente",
      neededBy: null,
      notes: [
        `Devolución ${detail.return.returnNumber}`,
        isProjectTransferReturn && detail.destinationWarehouse
          ? `Bodega destino: ${
              detail.destinationWarehouse.displayName ??
              detail.destinationWarehouse.name ??
              `#${detail.return.destinationWarehouseId}`
            }`
          : null,
        detail.return.justification,
      ]
        .filter(Boolean)
        .join("\n"),
      rejectionReason: null,
    },
    detail.items.map(item => ({
      materialRequestItemId: null,
      sourceWarehouseId: item.warehouseId,
      itemName: item.itemName,
      sapItemCode: item.sapItemCode,
      quantity: item.quantity,
      receivedQuantity: "0.00",
      unit: item.unit,
      notes: item.notes,
    }))
  );

  await updateReverseLogisticStatus(id, "aprobada", createdById);

  return transferRequest;
}

export async function updateReverseLogisticStatus(
  id: number,
  status: "pendiente" | "aprobada" | "en_transito" | "recibida" | "rechazada",
  processedById?: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const { setSupplierReturnStatus } = await import("./supplierNoteReturns");
  if (await db.transaction(tx => setSupplierReturnStatus(tx, id, status, processedById))) {
    return { success: true };
  }

  const detail =
    status === "recibida" ? await getReverseLogisticById(id) : undefined;
  if (
    detail?.return.returnType === "devolucion_bodega_proyecto" &&
    detail.return.status !== "recibida"
  ) {
    for (const item of detail.items) {
      await addInventoryStock({
        sapItemCode: item.sapItemCode,
        itemName: item.itemName,
        unit: item.unit,
        projectId: detail.return.sourceProjectId,
        warehouseId: item.warehouseId,
        quantity: item.quantity,
      });
    }
  }

  const updateData: Record<string, unknown> = { status, updatedAt: new Date() };
  if (processedById) {
    updateData.processedById = processedById;
    updateData.processedAt = new Date();
  }

  await db
    .update(reverseLogistics)
    .set(updateData)
    .where(eq(reverseLogistics.id, id));
  return { success: true };
}

export async function generateSupplierReturnCreditNote(
  id: number,
  processedById: number,
  foreignParts: import("./foreignSupplierReturnAllocations").ForeignReturnPart[] = [],
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  return db.transaction(async (tx) => {
    const [source] = await tx
      .select()
      .from(reverseLogistics)
      .where(eq(reverseLogistics.id, id))
      .for("update");
    if (!source || source.returnType !== "devolucion_proveedor")
      throw new Error("Devolución a proveedor no encontrada");
    const { noteRows, createSupplierReturnNote } = await import(
      "./financialNotes"
    );
    if (source.sapDocumentNumber) {
      const [note] = await noteRows(
        tx,
        sql`select id from "financialNotes" where "sourceReturnId"=${id}`,
      );
      return {
        success: true,
        alreadyProcessed: true,
        status: source.status,
        sapDocumentNumber: source.sapDocumentNumber,
        noteId: note?.id as number | undefined,
      };
    }
    if (source.status !== "pendiente")
      throw new Error("Solo se procesan devoluciones pendientes");
    const rows = await noteRows(
      tx,
      sql`select r.id,r.quantity,r."sourceReceiptItemId",i."itemName",coalesce(i."currentSapItemCode",i."originalSapItemCode") "sapItemCode",ri."warehouseId",i.quantity "receivedQuantity",exists(select 1 from receipts rec join "purchaseOrders" po on rec."sourceType"='purchase_order' and po.id=rec."sourceId" where rec.id=ri."receiptId" and po."purchaseType"='extranjera') as "isForeign" from "reverseLogisticsItems" r left join "receiptItems" ri on ri.id=r."sourceReceiptItemId" and ri."receiptId"=${source.sourceReceiptId} left join "invoiceItems" i on i."receiptItemId"=ri.id where r."reverseLogisticId"=${id} order by r.id`,
    );
    if (
      !rows.length ||
      rows.some(
        (row) =>
          !row.sourceReceiptItemId || !row.receivedQuantity || !row.warehouseId,
      )
    )
      throw new Error(
        "Seleccione el renglón de recepción de cada material antes de generar la nota",
      );
    const { adoptRequestedReturnNote } = await import("./supplierNoteReturns");
    const note = (await adoptRequestedReturnNote(tx, id, processedById)) ??
      (await createSupplierReturnNote(tx, id, processedById));
    // Both paths hold the invoice lock before checking previously processed or reserved quantities.
    const exceeded = await noteRows(
      tx,
      sql`select r."sourceReceiptItemId" from "reverseLogisticsItems" r
        join "reverseLogistics" parent on parent.id=r."reverseLogisticId"
        join "invoiceItems" i on i."receiptItemId"=r."sourceReceiptItemId"
        where parent."sourceReceiptId"=${source.sourceReceiptId} and parent."returnType"='devolucion_proveedor'
        and (parent.id=${id} or parent.status='aprobada' or parent."sapDocumentNumber" is not null
          or (parent.status='pendiente' and exists(select 1 from "supplierNoteReturnLinks" l where l."returnId"=parent.id)))
        group by r."sourceReceiptItemId",i.quantity having sum(r.quantity)>i.quantity`,
    );
    if (exceeded.length)
      throw new Error(
        "La cantidad acumulada devuelta supera la cantidad recibida",
      );
    const { storeForeignReturnParts } = await import("./foreignSupplierReturnAllocations");
    const partsByItem = rows.some(row => row.isForeign) || foreignParts.length
      ? await storeForeignReturnParts(tx, id, foreignParts)
      : new Map<number, typeof foreignParts>();
    for (const row of rows.sort(
      (a, b) =>
        a.warehouseId - b.warehouseId ||
        String(a.sapItemCode || a.itemName).localeCompare(
          String(b.sapItemCode || b.itemName),
        ),
    )) {
      const allocationParts = partsByItem.get(row.id);
      const parts = allocationParts ?? [{ projectId: source.sourceProjectId, quantity: row.quantity }];
      for (const part of parts.sort((a,b) => a.projectId-b.projectId)) {
        await consumeInventoryStockWithClient(tx, {
          sapItemCode: row.sapItemCode,
          itemName: row.itemName,
          projectId: part.projectId,
          warehouseId: row.warehouseId,
          quantity: part.quantity,
          allowUnlinkedSharedWarehouse: Boolean(allocationParts),
        });
      }
      await tx
        .update(reverseLogisticsItems)
        .set({
          sapItemCode: row.sapItemCode,
          itemName: row.itemName,
          warehouseId: row.warehouseId,
        })
        .where(eq(reverseLogisticsItems.id, row.id));
    }
    await tx
      .update(reverseLogistics)
      .set({
        status: "aprobada",
        sapDocumentType: "nota_credito",
        sapDocumentNumber: note.documentNumber,
        sapSynced: false,
        processedById,
        processedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(reverseLogistics.id, id));
    await tx.execute(sql`insert into notifications ("userId",title,message,type,"relatedEntityType","relatedEntityId")
      select recipients.id,'Devolución confirmada',${`Bodega confirmó ${source.returnNumber} para la nota ${note.documentNumber}.`},
        'devolucion','reverse_logistic',${id}
      from (select ${source.createdById}::int id union select "requestedById" from "supplierNoteReturnLinks" where "returnId"=${id}) recipients`);
    return {
      success: true,
      status: "aprobada" as const,
      alreadyProcessed: false,
      sapDocumentNumber: note.documentNumber,
      noteId: note.id,
    };
  });
}

// ============================================================
// ATTACHMENTS
// ============================================================
type ProcurementAttachmentEntityType = "purchase_request" | "purchase_order";

export class ProcurementAttachmentMutationError extends Error {
  constructor(
    public readonly reason: "not_found" | "locked",
    message: string
  ) {
    super(message);
    this.name = "ProcurementAttachmentMutationError";
  }
}

export class InvoiceAttachmentReplacementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvoiceAttachmentReplacementError";
  }
}

const LOCKED_PURCHASE_ORDER_ATTACHMENT_STATUSES = new Set<string>([
  "pendiente_aprobacion",
  "aprobada",
  "rechazada",
  "recibida",
  "anulada",
]);

async function lockMutableProcurementAttachmentDocument(
  tx: any,
  entityType: ProcurementAttachmentEntityType,
  entityId: number
) {
  if (entityType === "purchase_request") {
    const [purchaseRequest] = await tx
      .select({
        id: purchaseRequests.id,
        status: purchaseRequests.status,
        approvalStatus: purchaseRequests.approvalStatus,
      })
      .from(purchaseRequests)
      .where(eq(purchaseRequests.id, entityId))
      .for("update");

    if (!purchaseRequest) {
      throw new ProcurementAttachmentMutationError(
        "not_found",
        "Solicitud de compra no encontrada"
      );
    }
    if (
      !isPurchaseRequestDraftLike(
        purchaseRequest.status,
        purchaseRequest.approvalStatus
      )
    ) {
      throw new ProcurementAttachmentMutationError(
        "locked",
        "La solicitud de compra ya no permite modificar adjuntos"
      );
    }
    return;
  }

  const [purchaseOrder] = await tx
    .select({
      id: purchaseOrders.id,
      status: purchaseOrders.status,
      approvalStatus: purchaseOrders.approvalStatus,
    })
    .from(purchaseOrders)
    .where(eq(purchaseOrders.id, entityId))
    .for("update");

  if (!purchaseOrder) {
    throw new ProcurementAttachmentMutationError(
      "not_found",
      "Orden de compra no encontrada"
    );
  }
  if (
    !isPurchaseOrderDraftLike(
      purchaseOrder.status,
      purchaseOrder.approvalStatus
    ) &&
    (purchaseOrder.approvalStatus === "aprobada" ||
      LOCKED_PURCHASE_ORDER_ATTACHMENT_STATUSES.has(purchaseOrder.status))
  ) {
    throw new ProcurementAttachmentMutationError(
      "locked",
      "La orden ya no permite modificar adjuntos"
    );
  }
}

export async function createAttachment(data: InsertAttachment) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const [attachment] = await db
    .insert(attachments)
    .values(data)
    .returning({ id: attachments.id });
  return { id: attachment.id };
}

type WarehouseExitAttachmentQuery = Pick<
  NonNullable<Awaited<ReturnType<typeof getDb>>>,
  "select"
>;

function selectWarehouseExitAttachmentTarget(
  database: WarehouseExitAttachmentQuery,
  id: number
) {
  return database
    .select({
      projectId: warehouseExits.projectId,
      status: warehouseExits.status,
    })
    .from(warehouseExits)
    .where(eq(warehouseExits.id, id));
}

export async function getWarehouseExitAttachmentTarget(id: number) {
  const database = await getDb();
  if (!database) return undefined;
  const [warehouseExit] = await selectWarehouseExitAttachmentTarget(
    database,
    id
  );
  return warehouseExit;
}

async function lockWarehouseExitForAttachments(
  tx: WarehouseExitAttachmentQuery,
  id: number
) {
  const [warehouseExit] = await selectWarehouseExitAttachmentTarget(tx, id).for(
    "update"
  );
  if (!warehouseExit) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Salida de bodega no encontrada",
    });
  }
  assertWarehouseExitAttachmentsMutable(warehouseExit.status);
}

export async function createWarehouseExitAttachmentIfMutable(
  data: InsertAttachment & { entityType: "warehouse_exit" }
) {
  const database = await getDb();
  if (!database) throw new Error("DB not available");
  return database.transaction(async tx => {
    await lockWarehouseExitForAttachments(tx, data.entityId);
    const [attachment] = await tx
      .insert(attachments)
      .values(data)
      .returning({ id: attachments.id });
    if (!attachment) throw new Error("No se pudo registrar el adjunto");
    return attachment;
  });
}

export async function deleteWarehouseExitAttachmentIfMutable(
  id: number,
  warehouseExitId: number
) {
  const database = await getDb();
  if (!database) throw new Error("DB not available");
  return database.transaction(async tx => {
    await lockWarehouseExitForAttachments(tx, warehouseExitId);
    const [attachment] = await tx
      .delete(attachments)
      .where(
        and(
          eq(attachments.id, id),
          eq(attachments.entityType, "warehouse_exit"),
          eq(attachments.entityId, warehouseExitId)
        )
      )
      .returning({ fileKey: attachments.fileKey });

    if (!attachment) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Adjunto no encontrado" });
    }
    return attachment;
  });
}

export async function replaceInvoiceAttachments(
  data: InsertAttachment & { entityType: "invoice" }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const [invoice] = await tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(eq(invoices.id, data.entityId))
      .for("update");
    if (!invoice) {
      throw new InvoiceAttachmentReplacementError("Factura no encontrada");
    }

    const replacedAttachments = await tx
      .select()
      .from(attachments)
      .where(
        and(
          eq(attachments.entityType, "invoice"),
          eq(attachments.entityId, data.entityId)
        )
      )
      .orderBy(desc(attachments.createdAt));

    if (replacedAttachments.length > 0) {
      await tx
        .delete(attachments)
        .where(
          and(
            eq(attachments.entityType, "invoice"),
            eq(attachments.entityId, data.entityId)
          )
        );
    }

    const [attachment] = await tx
      .insert(attachments)
      .values(data)
      .returning({ id: attachments.id });
    if (!attachment) throw new Error("No se pudo registrar el adjunto");

    return {
      id: attachment.id,
      replacedAttachments,
    };
  });
}

export async function createProcurementDocumentAttachmentIfMutable(
  data: InsertAttachment & { entityType: ProcurementAttachmentEntityType }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    await lockMutableProcurementAttachmentDocument(
      tx,
      data.entityType,
      data.entityId
    );
    const [attachment] = await tx
      .insert(attachments)
      .values(data)
      .returning({ id: attachments.id });
    if (!attachment) throw new Error("No se pudo registrar el adjunto");
    return { id: attachment.id };
  });
}

export async function getAttachmentsByEntity(
  entityType: AttachmentEntityType,
  entityId: number
) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(attachments)
    .where(
      and(
        eq(attachments.entityType, entityType),
        eq(attachments.entityId, entityId)
      )
    )
    .orderBy(desc(attachments.createdAt));
}

export async function getAttachmentById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const [attachment] = await db
    .select()
    .from(attachments)
    .where(eq(attachments.id, id))
    .limit(1);
  return attachment;
}

export async function deleteAttachment(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db.delete(attachments).where(eq(attachments.id, id));
  return { success: true };
}

export async function deleteProcurementDocumentAttachmentIfMutable(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const [attachment] = await tx
      .select()
      .from(attachments)
      .where(eq(attachments.id, id))
      .for("update");
    if (!attachment) {
      throw new ProcurementAttachmentMutationError(
        "not_found",
        "Adjunto no encontrado"
      );
    }
    if (
      attachment.entityType !== "purchase_request" &&
      attachment.entityType !== "purchase_order"
    ) {
      throw new Error("El adjunto no pertenece a un documento de compras");
    }

    await lockMutableProcurementAttachmentDocument(
      tx,
      attachment.entityType,
      attachment.entityId
    );
    await tx.delete(attachments).where(eq(attachments.id, id));
    return { success: true as const, attachment };
  });
}

// ============================================================
// NOTIFICATIONS
// ============================================================
export async function createNotification(data: InsertNotification) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const [notification] = await db
    .insert(notifications)
    .values(data)
    .returning({ id: notifications.id });
  return { id: notification.id };
}

export async function getUserNotifications(userId: number, limit = 50) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt))
    .limit(limit);
}

export async function getUnreadNotificationCount(userId: number) {
  const db = await getDb();
  if (!db) return 0;
  const result = await db
    .select({ count: count() })
    .from(notifications)
    .where(
      and(eq(notifications.userId, userId), eq(notifications.isRead, false))
    );
  return result[0]?.count ?? 0;
}

export async function markNotificationAsRead(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db
    .update(notifications)
    .set({ isRead: true })
    .where(eq(notifications.id, id));
  return { success: true };
}

export async function markAllNotificationsAsRead(userId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db
    .update(notifications)
    .set({ isRead: true })
    .where(
      and(eq(notifications.userId, userId), eq(notifications.isRead, false))
    );
  return { success: true };
}

export async function notifyExpiringPurchaseOrderContracts(now = new Date()) {
  const db = await getDb();
  if (!db) return { notifiedContracts: 0, notificationsCreated: 0 };

  const rows = await db
    .select({
      purchaseOrder: purchaseOrders,
      project: projects,
    })
    .from(purchaseOrders)
    .leftJoin(projects, eq(purchaseOrders.projectId, projects.id))
    .where(
      and(
        eq(purchaseOrders.appliesContract, true),
        sql`${purchaseOrders.contractExpiryNotifiedAt} IS NULL`,
        sql`${purchaseOrders.approvalStatus} IS DISTINCT FROM 'aprobada'`,
        sql`${purchaseOrders.status} IN ('emitida', 'enviada', 'parcialmente_recibida', 'recibida')`
      )
    );

  const invoiceCountMap = await getPurchaseOrderInvoiceCountMap(
    rows.map(row => row.purchaseOrder.id)
  );
  let notifiedContracts = 0;
  let notificationsCreated = 0;

  for (const row of rows) {
    const summary = getPurchaseOrderContractSummary({
      appliesContract: row.purchaseOrder.appliesContract,
      contractPaymentFrequency: row.purchaseOrder.contractPaymentFrequency,
      contractFirstPaymentDate: row.purchaseOrder.contractFirstPaymentDate,
      contractEndDate: row.purchaseOrder.contractEndDate,
      registeredInvoiceCount: invoiceCountMap.get(row.purchaseOrder.id) ?? 0,
      now,
    });
    if (!summary.expiresSoon || summary.isFullyInvoiced) continue;

    const [centralAdmins, projectAdmins] = await Promise.all([
      getUsersByBuildreqRole("administracion_central"),
      getUsersByBuildreqRoleAndProject(
        "administrador_proyecto",
        row.purchaseOrder.projectId
      ),
    ]);
    const recipients = new Map(
      [...centralAdmins, ...projectAdmins].map(user => [user.id, user])
    );
    const endDateLabel = formatDateLabel(row.purchaseOrder.contractEndDate);
    const projectLabel = row.project
      ? `${row.project.code} — ${row.project.name}`
      : `Proyecto ${row.purchaseOrder.projectId}`;

    for (const recipient of Array.from(recipients.values())) {
      await createNotification({
        userId: recipient.id,
        title: "Contrato próximo a vencer",
        message: `La OC ${row.purchaseOrder.orderNumber} del ${projectLabel} vence el ${endDateLabel}. ${summary.statusLabel}.`,
        type: "orden_compra",
        relatedEntityType: "purchase_order",
        relatedEntityId: row.purchaseOrder.id,
      });
      notificationsCreated += 1;
    }

    await db
      .update(purchaseOrders)
      .set({ contractExpiryNotifiedAt: now, updatedAt: new Date() })
      .where(eq(purchaseOrders.id, row.purchaseOrder.id));
    notifiedContracts += 1;
  }

  return { notifiedContracts, notificationsCreated };
}

// ============================================================
// WAREHOUSES
// ============================================================
type WarehouseSeedInput = {
  code: string;
  name: string;
  description?: string;
};

function normalizeWarehouseCode(code: string) {
  return code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeWarehouseName(name: string) {
  return name.trim().replace(/\s+/g, " ");
}

function normalizeWarehouseLocationKey(value?: string | null) {
  return (value ?? "").trim().replace(/\s+/g, " ").toUpperCase();
}

function buildWarehouseDisplayName(code: string, name: string) {
  return `${normalizeWarehouseCode(code)} - ${normalizeWarehouseName(name).toUpperCase()}`;
}

function parseWarehouseLocation(value?: string | null) {
  const normalized = normalizeWarehouseLocationKey(value);
  if (!normalized) return null;

  const separatorIndex = normalized.indexOf(" - ");
  if (separatorIndex === -1) return null;

  const code = normalized.slice(0, separatorIndex).trim();
  const name = normalized.slice(separatorIndex + 3).trim();

  if (!code || !name) return null;

  return {
    code,
    name,
  };
}

async function getWarehouseById(id: number) {
  return memoizeDatabaseRequest(`warehouse:${id}`, () => loadWarehouseById(id));
}

async function loadWarehouseById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db
    .select()
    .from(warehouses)
    .where(eq(warehouses.id, id))
    .limit(1);
  return rows[0];
}

async function getProjectAssignedWarehouseByProjectId(projectId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) return undefined;
  const warehousesByProjectId = await getProjectWarehousesByProjectId(db, [
    project,
  ]);
  return warehousesByProjectId.get(projectId)?.[0];
}

export async function listProjectWarehouses(
  projectId: number,
  filters?: { isActive?: boolean }
) {
  return memoizeDatabaseRequest(
    `project-warehouses:${projectId}:${filters?.isActive ?? "all"}`,
    () => loadProjectWarehouses(projectId, filters)
  );
}

async function loadProjectWarehouses(
  projectId: number,
  filters?: { isActive?: boolean }
) {
  const db = await getDb();
  if (!db) return [] as Warehouse[];
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) return [] as Warehouse[];

  const warehousesByProjectId = await getProjectWarehousesByProjectId(db, [
    project,
  ]);
  const projectWarehouses = warehousesByProjectId.get(projectId) ?? [];
  if (filters?.isActive === undefined) return projectWarehouses;
  return projectWarehouses.filter(
    warehouse => warehouse.isActive === filters.isActive
  );
}

async function getWarehouseAssignedUsersByWarehouseIds(warehouseIds: number[]) {
  const db = await getDb();
  if (!db || warehouseIds.length === 0) {
    return new Map<number, ReturnType<typeof mapWarehouseAssignedUser>[]>();
  }

  const rows = await db
    .select({
      warehouseId: warehouseUserAssignments.warehouseId,
      assignment: warehouseUserAssignments,
      user: selectPublicUserColumns(users),
    })
    .from(warehouseUserAssignments)
    .innerJoin(users, eq(warehouseUserAssignments.userId, users.id))
    .where(inArray(warehouseUserAssignments.warehouseId, warehouseIds))
    .orderBy(
      asc(warehouseUserAssignments.warehouseId),
      desc(warehouseUserAssignments.isResponsible),
      asc(users.name),
      asc(users.email)
    );

  const assignedUsersByWarehouseId = new Map<
    number,
    ReturnType<typeof mapWarehouseAssignedUser>[]
  >();
  for (const row of rows) {
    const current = assignedUsersByWarehouseId.get(row.warehouseId) ?? [];
    current.push(mapWarehouseAssignedUser(row));
    assignedUsersByWarehouseId.set(row.warehouseId, current);
  }

  return assignedUsersByWarehouseId;
}

export function normalizeInventoryStorageLocation(
  value: string | null | undefined
) {
  const normalized = String(value ?? "").trim();
  return normalized || null;
}

async function listInventoryRowsForStock(params: {
  sapItemCode?: string | null;
  itemName: string;
  projectId?: number | null;
  warehouseId?: number | null;
  warehouseLocation?: string | null;
  storageLocation?: string | null;
  includeUnclassifiedProjectStock?: boolean;
  lockRows?: boolean;
}) {
  const db = await getDb();
  if (!db) return [] as InventoryItem[];

  const conditions = [];
  const normalizedSapItemCode = params.sapItemCode?.trim();

  if (normalizedSapItemCode) {
    conditions.push(eq(inventoryItems.sapItemCode, normalizedSapItemCode));
  } else {
    conditions.push(
      sql`lower(${inventoryItems.name}) = lower(${params.itemName})`
    );
  }

  if (params.warehouseId) {
    conditions.push(eq(inventoryItems.warehouseId, params.warehouseId));
  } else if (params.warehouseLocation?.trim()) {
    conditions.push(
      eq(inventoryItems.warehouseLocation, params.warehouseLocation.trim())
    );
  }

  if (params.projectId === null || params.projectId === undefined) {
    conditions.push(sql`${inventoryItems.projectId} IS NULL`);
  } else if (params.includeUnclassifiedProjectStock) {
    conditions.push(
      or(
        eq(inventoryItems.projectId, params.projectId),
        isNull(inventoryItems.projectId)
      )!
    );
  } else {
    conditions.push(eq(inventoryItems.projectId, params.projectId));
  }

  if ("storageLocation" in params) {
    const normalizedStorageLocation = normalizeInventoryStorageLocation(
      params.storageLocation
    );
    if (normalizedStorageLocation) {
      conditions.push(
        sql`lower(trim(coalesce(${inventoryItems.storageLocation}, ''))) = lower(${normalizedStorageLocation})`
      );
    } else {
      conditions.push(
        sql`nullif(trim(coalesce(${inventoryItems.storageLocation}, '')), '') IS NULL`
      );
    }
  }

  const query = db
    .select()
    .from(inventoryItems)
    .where(and(...conditions))
    .orderBy(asc(inventoryItems.id));
  return params.lockRows ? query.for("update") : query;
}

async function consumeInventoryStock(params: {
  sapItemCode?: string | null;
  itemName: string;
  projectId?: number | null;
  quantity: string | number;
  warehouseId?: number | null;
  warehouseLocation?: string | null;
  storageLocation?: string | null;
  includeUnclassifiedProjectStock?: boolean;
  allowUnlinkedSharedWarehouse?: boolean;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const quantityToConsume = parseDecimal(params.quantity);
  if (quantityToConsume <= 0) {
    return { consumedQuantity: 0 };
  }
  await resolveProjectAssignment(params.projectId, params.warehouseId, {
    allowUnlinkedSharedWarehouse: params.allowUnlinkedSharedWarehouse,
  });

  const rows = await listInventoryRowsForStock({ ...params, lockRows: true });
  const consumptionRows =
    params.includeUnclassifiedProjectStock &&
    params.projectId !== null &&
    params.projectId !== undefined
      ? [...rows].sort((left, right) => {
          const leftRank = left.projectId === params.projectId ? 0 : 1;
          const rightRank = right.projectId === params.projectId ? 0 : 1;
          return leftRank - rightRank || left.id - right.id;
        })
      : rows;
  const available = consumptionRows.reduce(
    (total, row) => total + parseDecimal(row.currentStock),
    0
  );

  if (available + 0.0001 < quantityToConsume) {
    throw new Error(
      `Stock insuficiente para ${params.itemName}${
        "storageLocation" in params
          ? ` en ${normalizeInventoryStorageLocation(params.storageLocation) ?? "Sin ubicación"}`
          : ""
      }. Disponible: ${toDecimalString(
        available
      )}, solicitado: ${toDecimalString(quantityToConsume)}.`
    );
  }

  let pending = quantityToConsume;

  for (const row of consumptionRows) {
    if (pending <= 0) break;

    const currentStock = parseDecimal(row.currentStock);
    if (currentStock <= 0) continue;

    const discount = Math.min(currentStock, pending);
    await db
      .update(inventoryItems)
      .set({
        currentStock: toDecimalString(currentStock - discount),
        updatedAt: new Date(),
      })
      .where(eq(inventoryItems.id, row.id));

    pending -= discount;
  }

  return {
    consumedQuantity: quantityToConsume,
  };
}

async function consumeInventoryStockWithClient(
  client: any,
  params: {
    sapItemCode?: string | null;
    itemName: string;
    projectId?: number | null;
    quantity: string | number;
    warehouseId?: number | null;
    warehouseLocation?: string | null;
    storageLocation?: string | null;
    allowUnlinkedSharedWarehouse?: boolean;
  }
) {
  const quantityToConsume = parseDecimal(params.quantity);
  if (quantityToConsume <= 0) {
    return { consumedQuantity: 0 };
  }

  const conditions = [];
  const normalizedSapItemCode = params.sapItemCode?.trim();

  if (normalizedSapItemCode) {
    conditions.push(eq(inventoryItems.sapItemCode, normalizedSapItemCode));
  } else {
    conditions.push(
      sql`lower(${inventoryItems.name}) = lower(${params.itemName})`
    );
  }

  if (params.warehouseId) {
    conditions.push(eq(inventoryItems.warehouseId, params.warehouseId));
  } else if (params.warehouseLocation?.trim()) {
    conditions.push(
      eq(inventoryItems.warehouseLocation, params.warehouseLocation.trim())
    );
  }

  if (params.projectId === null || params.projectId === undefined) {
    throw new Error("Seleccione proyecto/bodega para afectar inventario");
  }
  const [projectAssignment] = await client
    .select({
      projectId: projectWarehouseAssignments.projectId,
      warehouseId: projectWarehouseAssignments.warehouseId,
    })
    .from(projectWarehouseAssignments)
    .innerJoin(
      warehouses,
      eq(projectWarehouseAssignments.warehouseId, warehouses.id)
    )
    .where(
      and(
        eq(projectWarehouseAssignments.projectId, params.projectId),
        params.warehouseId
          ? eq(projectWarehouseAssignments.warehouseId, params.warehouseId)
          : sql`true`,
        eq(warehouses.isActive, true)
      )
    )
    .limit(1);
  const sharedWarehouse =
    !projectAssignment && params.allowUnlinkedSharedWarehouse
      ? await getActiveSharedWarehouse(client, params.warehouseId)
      : undefined;
  if (!projectAssignment && !sharedWarehouse) {
    throw new Error("El almacén seleccionado no está asignado al proyecto");
  }
  conditions.push(eq(inventoryItems.projectId, params.projectId));
  if ("storageLocation" in params) {
    const normalizedStorageLocation = normalizeInventoryStorageLocation(
      params.storageLocation
    );
    if (normalizedStorageLocation) {
      conditions.push(
        sql`lower(trim(coalesce(${inventoryItems.storageLocation}, ''))) = lower(${normalizedStorageLocation})`
      );
    } else {
      conditions.push(
        sql`nullif(trim(coalesce(${inventoryItems.storageLocation}, '')), '') IS NULL`
      );
    }
  }

  const rows = await client
    .select()
    .from(inventoryItems)
    .where(and(...conditions))
    .orderBy(asc(inventoryItems.id))
    .for("update");

  const available = rows.reduce(
    (total: number, row: InventoryItem) =>
      total + parseDecimal(row.currentStock),
    0
  );

  if (available + 0.0001 < quantityToConsume) {
    throw new Error(
      `Stock insuficiente para ${params.itemName}. Disponible: ${toDecimalString(
        available
      )}, necesario para corregir: ${toDecimalString(quantityToConsume)}.`
    );
  }

  let pending = quantityToConsume;

  for (const row of rows as InventoryItem[]) {
    if (pending <= 0) break;

    const currentStock = parseDecimal(row.currentStock);
    if (currentStock <= 0) continue;

    const discount = Math.min(currentStock, pending);
    await client
      .update(inventoryItems)
      .set({
        currentStock: toDecimalString(currentStock - discount),
        updatedAt: new Date(),
      })
      .where(eq(inventoryItems.id, row.id));

    pending -= discount;
  }

  return {
    consumedQuantity: quantityToConsume,
  };
}

async function addInventoryStock(params: {
  sapItemCode?: string | null;
  itemName: string;
  description?: string | null;
  unit?: string | null;
  projectId?: number | null;
  quantity: string | number;
  warehouseId?: number | null;
  warehouseLocation?: string | null;
  storageLocation?: string | null;
  allowUnlinkedSharedWarehouse?: boolean;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const quantityToAdd = parseDecimal(params.quantity);
  if (quantityToAdd <= 0) {
    return { addedQuantity: 0, inventoryItemId: null };
  }

  const normalizedSapItemCode = params.sapItemCode?.trim() || null;
  const hasStorageLocationFilter = "storageLocation" in params;
  const normalizedStorageLocation = normalizeInventoryStorageLocation(
    params.storageLocation
  );
  let warehouseAssignment: {
    warehouseId?: number | null;
    warehouseLocation?: string | null;
  };
  let inventoryProjectId: number | null;

  if (params.projectId === null || params.projectId === undefined) {
    if (!params.warehouseId) {
      throw new Error(
        "Seleccione almacén físico para registrar inventario directo"
      );
    }

    const [warehouse] = await db
      .select()
      .from(warehouses)
      .where(
        and(
          eq(warehouses.id, params.warehouseId),
          eq(warehouses.isActive, true)
        )
      )
      .limit(1);

    if (!warehouse) {
      throw new Error("Seleccione un almacén activo para registrar inventario");
    }

    warehouseAssignment = {
      warehouseId: warehouse.id,
      warehouseLocation: warehouse.displayName,
    };
    inventoryProjectId = null;
  } else {
    const projectAssignment = await resolveProjectAssignment(
      params.projectId,
      params.warehouseId,
      { allowUnlinkedSharedWarehouse: params.allowUnlinkedSharedWarehouse }
    );
    if (!projectAssignment) {
      throw new Error("Seleccione proyecto/bodega para registrar inventario");
    }
    warehouseAssignment = {
      warehouseId: projectAssignment.warehouseId,
      warehouseLocation: projectAssignment.warehouseLocation,
    };
    inventoryProjectId = getInventoryProjectIdForAssignment(projectAssignment);
  }

  const rows = await listInventoryRowsForStock({
    sapItemCode: normalizedSapItemCode,
    itemName: params.itemName,
    projectId: inventoryProjectId,
    warehouseId: warehouseAssignment.warehouseId,
    warehouseLocation: warehouseAssignment.warehouseLocation,
    ...(hasStorageLocationFilter
      ? { storageLocation: normalizedStorageLocation }
      : {}),
  });
  const existingRow = rows[0];

  if (existingRow) {
    const existingStorageLocation =
      normalizeInventoryStorageLocation(existingRow.storageLocation) ??
      normalizedStorageLocation;
    await db
      .update(inventoryItems)
      .set({
        name: normalizeArticleDescription(existingRow.name || params.itemName),
        description: normalizeOptionalArticleDescription(
          existingRow.description ?? params.description ?? null
        ),
        unit:
          normalizeInventoryUnitValue(existingRow.unit) ??
          normalizeInventoryUnitValue(params.unit),
        projectId: inventoryProjectId,
        warehouseId: warehouseAssignment.warehouseId,
        warehouseLocation: warehouseAssignment.warehouseLocation,
        ...(hasStorageLocationFilter
          ? { storageLocation: existingStorageLocation }
          : {}),
        currentStock: sql`${inventoryItems.currentStock} + ${toDecimalString(quantityToAdd)}::numeric`,
        isActive: true,
        updatedAt: new Date(),
      })
      .where(eq(inventoryItems.id, existingRow.id));

    return {
      addedQuantity: quantityToAdd,
      inventoryItemId: existingRow.id,
    };
  }

  if (!normalizedSapItemCode) {
    throw new Error(
      `El ítem ${params.itemName} debe tener código SAP para registrarse en inventario.`
    );
  }

  const [created] = await db
    .insert(inventoryItems)
    .values({
      sapItemCode: normalizedSapItemCode,
      name: normalizeArticleDescription(params.itemName),
      description: normalizeOptionalArticleDescription(
        params.description ?? null
      ),
      unit: normalizeInventoryUnitValue(params.unit),
      currentStock: toDecimalString(quantityToAdd),
      projectId: inventoryProjectId,
      warehouseId: warehouseAssignment.warehouseId,
      warehouseLocation: warehouseAssignment.warehouseLocation,
      ...(hasStorageLocationFilter
        ? { storageLocation: normalizedStorageLocation }
        : {}),
      isActive: true,
    })
    .returning({ id: inventoryItems.id });

  return {
    addedQuantity: quantityToAdd,
    inventoryItemId: created.id,
  };
}

async function syncInventoryItemsToAssignedWarehouse(
  projectId: number,
  warehouse: Warehouse | null
) {
  const db = await getDb();
  if (!db) return { linkedRows: 0 };

  const result = await db
    .update(inventoryItems)
    .set({
      warehouseId: warehouse?.id ?? null,
      warehouseLocation: warehouse?.displayName ?? null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inventoryItems.projectId, projectId),
        or(
          sql`${inventoryItems.warehouseId} IS DISTINCT FROM ${warehouse?.id ?? null}`,
          sql`${inventoryItems.warehouseLocation} IS DISTINCT FROM ${warehouse?.displayName ?? null}`
        )
      )
    )
    .returning({ id: inventoryItems.id });

  return {
    linkedRows: result.length,
  };
}

async function ensureWarehouses(seedInputs: WarehouseSeedInput[]) {
  const db = await getDb();
  if (!db || seedInputs.length === 0) return [] as Warehouse[];

  const uniqueInputs = Array.from(
    new Map(
      seedInputs
        .filter(input => input.code.trim() && input.name.trim())
        .map(input => {
          const code = normalizeWarehouseCode(input.code);
          const name = normalizeWarehouseName(input.name);
          return [
            code,
            {
              code,
              name,
              displayName: buildWarehouseDisplayName(code, name),
              description: input.description?.trim() || null,
              isActive: true,
              updatedAt: new Date(),
            } satisfies InsertWarehouse,
          ];
        })
    ).values()
  );

  if (uniqueInputs.length === 0) return [] as Warehouse[];

  const codes = uniqueInputs.map(input => input.code);
  const existingWarehouses = await db
    .select()
    .from(warehouses)
    .where(inArray(warehouses.code, codes));

  const existingCodes = new Set(
    existingWarehouses.map(warehouse => warehouse.code)
  );
  const warehousesToInsert = uniqueInputs.filter(
    input => !existingCodes.has(input.code)
  );

  if (warehousesToInsert.length > 0) {
    await db
      .insert(warehouses)
      .values(warehousesToInsert)
      .onConflictDoNothing();
  }

  return db
    .select()
    .from(warehouses)
    .where(inArray(warehouses.code, codes))
    .orderBy(asc(warehouses.code));
}

async function linkInventoryItemsToWarehousesByLocation(
  targetWarehouses?: Warehouse[]
) {
  const db = await getDb();
  if (!db) return { linkedRows: 0 };

  const warehouseRows =
    targetWarehouses && targetWarehouses.length > 0
      ? targetWarehouses
      : await db.select().from(warehouses).where(eq(warehouses.isActive, true));

  if (warehouseRows.length === 0) {
    return { linkedRows: 0 };
  }

  const inventoryRows = await db
    .select({
      id: inventoryItems.id,
      warehouseId: inventoryItems.warehouseId,
      warehouseLocation: inventoryItems.warehouseLocation,
    })
    .from(inventoryItems)
    .where(isNotNull(inventoryItems.warehouseLocation));

  const warehouseMap = new Map(
    warehouseRows.map(warehouse => [
      normalizeWarehouseLocationKey(warehouse.displayName),
      warehouse,
    ])
  );

  const updatesByWarehouse = new Map<
    number,
    { warehouse: Warehouse; ids: number[] }
  >();

  for (const row of inventoryRows) {
    const locationKey = normalizeWarehouseLocationKey(row.warehouseLocation);
    if (!locationKey) continue;

    const matchedWarehouse = warehouseMap.get(locationKey);
    if (!matchedWarehouse || row.warehouseId === matchedWarehouse.id) continue;

    const updateBucket = updatesByWarehouse.get(matchedWarehouse.id);
    if (updateBucket) {
      updateBucket.ids.push(row.id);
      continue;
    }

    updatesByWarehouse.set(matchedWarehouse.id, {
      warehouse: matchedWarehouse,
      ids: [row.id],
    });
  }

  let linkedRows = 0;

  for (const { warehouse, ids } of Array.from(updatesByWarehouse.values())) {
    for (const idChunk of chunkItems<number>(ids, DEMO_IMPORT_BATCH_SIZE)) {
      await db
        .update(inventoryItems)
        .set({
          warehouseId: warehouse.id,
          warehouseLocation: warehouse.displayName,
          updatedAt: new Date(),
        })
        .where(inArray(inventoryItems.id, idChunk));
      linkedRows += idChunk.length;
    }
  }

  return { linkedRows };
}

async function resolveWarehouseAssignment(
  warehouseId?: number | null,
  warehouseLocation?: string | null
) {
  const db = await getDb();
  if (!db) {
    return {
      warehouseId: warehouseId ?? null,
      warehouseLocation: warehouseLocation?.trim() || null,
      isSharedWarehouse: false,
    };
  }

  if (warehouseId) {
    const [warehouse] = await db
      .select()
      .from(warehouses)
      .where(eq(warehouses.id, warehouseId))
      .limit(1);

    if (!warehouse) {
      throw new Error("El almacén seleccionado no existe");
    }

    return {
      warehouseId: warehouse.id,
      warehouseLocation: warehouse.displayName,
      isSharedWarehouse: warehouse.isSharedWarehouse,
    };
  }

  const parsedLocation = parseWarehouseLocation(warehouseLocation);
  if (!parsedLocation) {
    return {
      warehouseId: null,
      warehouseLocation: warehouseLocation?.trim() || null,
      isSharedWarehouse: false,
    };
  }

  const [warehouse] = await db
    .select()
    .from(warehouses)
    .where(eq(warehouses.code, parsedLocation.code))
    .limit(1);

  if (!warehouse) {
    return {
      warehouseId: null,
      warehouseLocation: buildWarehouseDisplayName(
        parsedLocation.code,
        parsedLocation.name
      ),
      isSharedWarehouse: false,
    };
  }

  return {
    warehouseId: warehouse.id,
    warehouseLocation: warehouse.displayName,
    isSharedWarehouse: warehouse.isSharedWarehouse,
  };
}

export async function listWarehouses(filters?: {
  isActive?: boolean;
  projectId?: number;
  projectIds?: number[];
  assignedUserId?: number;
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [];
  if (filters?.isActive !== undefined) {
    conditions.push(eq(warehouses.isActive, filters.isActive));
  }
  const scopedProjectIds = filters?.projectId
    ? [filters.projectId]
    : filters?.projectIds;
  if (scopedProjectIds) {
    if (scopedProjectIds.length === 0) return [];
    const [assignmentRows, legacyRows] = await Promise.all([
      db
        .select({ warehouseId: projectWarehouseAssignments.warehouseId })
        .from(projectWarehouseAssignments)
        .where(
          inArray(projectWarehouseAssignments.projectId, scopedProjectIds)
        ),
      db
        .select({ warehouseId: projects.warehouseId })
        .from(projects)
        .where(inArray(projects.id, scopedProjectIds)),
    ]);
    const assignedWarehouseIds = Array.from(
      new Set(
        [...assignmentRows, ...legacyRows]
          .map(row => row.warehouseId)
          .filter((id): id is number => typeof id === "number")
      )
    );
    if (assignedWarehouseIds.length === 0) return [];
    conditions.push(inArray(warehouses.id, assignedWarehouseIds));
  }
  if (filters?.assignedUserId) {
    const assignedRows = await db
      .select({ warehouseId: warehouseUserAssignments.warehouseId })
      .from(warehouseUserAssignments)
      .where(eq(warehouseUserAssignments.userId, filters.assignedUserId));
    const assignedWarehouseIds = Array.from(
      new Set(assignedRows.map(row => row.warehouseId))
    );
    if (assignedWarehouseIds.length === 0) return [];
    conditions.push(inArray(warehouses.id, assignedWarehouseIds));
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select({
      warehouse: warehouses,
      projectCount: sql<number>`(
        select count(distinct ${projectWarehouseAssignments.projectId})::int
        from ${projectWarehouseAssignments}
        where ${projectWarehouseAssignments.warehouseId} = ${warehouses.id}
      )`,
      inventoryRows: sql<number>`count(distinct ${inventoryItems.id})`,
      uniqueItems: sql<number>`count(distinct ${inventoryItems.sapItemCode})`,
      totalStock: sql<string>`coalesce(sum(${inventoryItems.currentStock}), 0)`,
    })
    .from(warehouses)
    .leftJoin(inventoryItems, eq(inventoryItems.warehouseId, warehouses.id))
    .where(where)
    .groupBy(
      warehouses.id,
      warehouses.code,
      warehouses.localCode,
      warehouses.name,
      warehouses.displayName,
      warehouses.description,
      warehouses.isDefault,
      warehouses.isCentralWarehouse,
      warehouses.isSharedWarehouse,
      warehouses.isActive,
      warehouses.createdAt,
      warehouses.updatedAt
    )
    .orderBy(asc(warehouses.name), asc(warehouses.code));

  const assignedUsersByWarehouseId =
    await getWarehouseAssignedUsersByWarehouseIds(
      rows.map(row => row.warehouse.id)
    );

  return rows.map(
    ({ warehouse, projectCount, inventoryRows, uniqueItems, totalStock }) => {
      const assignedUsers = assignedUsersByWarehouseId.get(warehouse.id) ?? [];
      return {
        ...warehouse,
        warehouseType: "padre",
        project: null,
        responsibleUser: assignedUsers.find(user => user.isResponsible) ?? null,
        assignedUsersCount: assignedUsers.length,
        projectCount: Number(projectCount ?? 0),
        assignedProjectsCount: Number(projectCount ?? 0),
        inventoryRows: Number(inventoryRows ?? 0),
        uniqueItems: Number(uniqueItems ?? 0),
        totalStock: toDecimalString(totalStock),
      };
    }
  );
}

export async function createWarehouse(data: {
  code: string;
  localCode?: string | null;
  name: string;
  description?: string | null;
  isCentralWarehouse?: boolean;
  isSharedWarehouse?: boolean;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const code = normalizeWarehouseCode(data.code);
  const name = normalizeWarehouseName(data.name);
  if (!code || !name) {
    throw new Error("Código y nombre del almacén son obligatorios");
  }

  const existingRows = await db
    .select({ id: warehouses.id })
    .from(warehouses)
    .where(
      or(
        eq(warehouses.code, code),
        eq(warehouses.displayName, buildWarehouseDisplayName(code, name))
      )
    )
    .limit(1);

  if (existingRows[0]) {
    throw new Error("Ya existe un almacén con ese código o etiqueta");
  }

  const warehousePayload = {
    code,
    localCode: data.localCode
      ? normalizeWarehouseCode(data.localCode).slice(0, 20)
      : code.slice(0, 20),
    name,
    displayName: buildWarehouseDisplayName(code, name),
    description: data.description?.trim() || null,
    isDefault: false,
    isCentralWarehouse: Boolean(data.isCentralWarehouse),
    isSharedWarehouse: Boolean(data.isSharedWarehouse),
    isActive: true,
  } satisfies InsertWarehouse;

  const warehouse = warehousePayload.isCentralWarehouse
    ? await db.transaction(async tx => {
        await tx
          .update(warehouses)
          .set({ isCentralWarehouse: false, updatedAt: new Date() })
          .where(eq(warehouses.isCentralWarehouse, true));
        const [createdWarehouse] = await tx
          .insert(warehouses)
          .values(warehousePayload)
          .returning();
        return createdWarehouse;
      })
    : await db
        .insert(warehouses)
        .values(warehousePayload)
        .returning()
        .then(rows => rows[0]);

  invalidateDatabaseRequestCache("warehouse:");
  invalidateDatabaseRequestCache("project-warehouses:");

  return {
    warehouse,
    linkedRows: 0,
  };
}

export async function getWarehouseDetailById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db
    .select({
      warehouse: warehouses,
      projectCount: sql<number>`(
        select count(distinct ${projectWarehouseAssignments.projectId})::int
        from ${projectWarehouseAssignments}
        where ${projectWarehouseAssignments.warehouseId} = ${warehouses.id}
      )`,
      inventoryRows: count(inventoryItems.id),
      totalStock: sql<string>`coalesce(sum(${inventoryItems.currentStock}), 0)`,
      uniqueItems: sql<number>`count(distinct ${inventoryItems.sapItemCode})`,
    })
    .from(warehouses)
    .leftJoin(inventoryItems, eq(inventoryItems.warehouseId, warehouses.id))
    .where(eq(warehouses.id, id))
    .groupBy(
      warehouses.id,
      warehouses.code,
      warehouses.localCode,
      warehouses.name,
      warehouses.displayName,
      warehouses.description,
      warehouses.isDefault,
      warehouses.isCentralWarehouse,
      warehouses.isSharedWarehouse,
      warehouses.isActive,
      warehouses.createdAt,
      warehouses.updatedAt
    )
    .limit(1);

  if (!rows[0]) return undefined;
  const assignedProjects = await db
    .select({
      project: projects,
      isPrimary: projectWarehouseAssignments.isPrimary,
    })
    .from(projectWarehouseAssignments)
    .innerJoin(projects, eq(projectWarehouseAssignments.projectId, projects.id))
    .where(eq(projectWarehouseAssignments.warehouseId, id))
    .orderBy(asc(projects.code), asc(projects.name));
  const assignedUsersByWarehouseId =
    await getWarehouseAssignedUsersByWarehouseIds([id]);
  const assignedUsers = assignedUsersByWarehouseId.get(id) ?? [];
  return {
    ...rows[0].warehouse,
    project: null,
    projects: assignedProjects.map(row => ({
      id: row.project.id,
      code: row.project.code,
      name: row.project.name,
      status: row.project.status,
      location: row.project.location,
      sapProjectCode: row.project.sapProjectCode,
      isPrimary: row.isPrimary,
    })),
    responsibleUser: assignedUsers.find(user => user.isResponsible) ?? null,
    assignedUsers,
    assignedUsersCount: assignedUsers.length,
    projectCount: Number(rows[0].projectCount ?? 0),
    assignedProjectsCount: Number(rows[0].projectCount ?? 0),
    inventoryRows: Number(rows[0].inventoryRows ?? 0),
    uniqueItems: Number(rows[0].uniqueItems ?? 0),
    totalStock: toDecimalString(rows[0].totalStock),
  };
}

export async function updateWarehouse(
  id: number,
  data: {
    code?: string | null;
    localCode?: string | null;
    name?: string | null;
    description?: string | null;
    isActive?: boolean;
    isCentralWarehouse?: boolean;
    isSharedWarehouse?: boolean;
  }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const warehouse = await getWarehouseById(id);
  if (!warehouse) throw new Error("Almacén no encontrado");

  const nextCode =
    data.code !== undefined && data.code !== null && data.code.trim()
      ? normalizeWarehouseCode(data.code)
      : warehouse.code;
  const nextLocalCode =
    data.localCode !== undefined
      ? data.localCode
        ? normalizeWarehouseCode(data.localCode).slice(0, 20)
        : null
      : warehouse.localCode;
  const nextName =
    data.name !== undefined && data.name !== null && data.name.trim()
      ? normalizeWarehouseName(data.name)
      : warehouse.name;
  const nextIsActive = data.isActive ?? warehouse.isActive;
  const nextIsCentralWarehouse =
    data.isCentralWarehouse ?? warehouse.isCentralWarehouse;
  const nextIsSharedWarehouse =
    data.isSharedWarehouse ?? warehouse.isSharedWarehouse;
  const nextDisplayName = buildWarehouseDisplayName(nextCode, nextName);

  if (
    nextCode !== warehouse.code ||
    nextDisplayName !== warehouse.displayName
  ) {
    const duplicateRows = await db
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(
        and(
          or(
            eq(warehouses.code, nextCode),
            eq(warehouses.displayName, nextDisplayName)
          )!,
          sql`${warehouses.id} <> ${warehouse.id}`
        )
      )
      .limit(1);
    if (duplicateRows[0]) {
      throw new Error("Ya existe un almacén con ese código o etiqueta");
    }
  }

  const now = new Date();
  await db.transaction(async tx => {
    if (data.isCentralWarehouse === true) {
      await tx
        .update(warehouses)
        .set({ isCentralWarehouse: false, updatedAt: now })
        .where(
          and(
            eq(warehouses.isCentralWarehouse, true),
            sql`${warehouses.id} <> ${id}`
          )
        );
    }

    await tx
      .update(warehouses)
      .set({
        code: nextCode,
        localCode: nextLocalCode,
        name: nextName,
        displayName: nextDisplayName,
        description:
          data.description !== undefined
            ? data.description?.trim() || null
            : warehouse.description,
        isActive: nextIsActive,
        isCentralWarehouse: nextIsCentralWarehouse,
        isSharedWarehouse: nextIsSharedWarehouse,
        updatedAt: now,
      })
      .where(eq(warehouses.id, id));

    if (nextDisplayName !== warehouse.displayName) {
      await tx
        .update(inventoryItems)
        .set({ warehouseLocation: nextDisplayName, updatedAt: now })
        .where(eq(inventoryItems.warehouseId, id));
    }
  });

  invalidateDatabaseRequestCache(`warehouse:${id}`);
  invalidateDatabaseRequestCache("project-warehouses:");

  return { success: true };
}

export async function assignProjectToWarehouse(params: {
  projectId: number;
  warehouseId: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const project = await getProjectById(params.projectId);
  if (!project) throw new Error("Proyecto no encontrado");

  const warehouse = await getWarehouseById(params.warehouseId);
  if (!warehouse) throw new Error("Almacén no encontrado");
  if (!warehouse.isActive) {
    throw new Error("No se puede asignar un almacén inactivo");
  }

  const shouldSetPrimary = !project.warehouseId;
  await db.transaction(async tx => {
    if (shouldSetPrimary) {
      await tx
        .update(projectWarehouseAssignments)
        .set({ isPrimary: false, updatedAt: new Date() })
        .where(eq(projectWarehouseAssignments.projectId, params.projectId));
    }

    const [existing] = await tx
      .select()
      .from(projectWarehouseAssignments)
      .where(
        and(
          eq(projectWarehouseAssignments.projectId, params.projectId),
          eq(projectWarehouseAssignments.warehouseId, warehouse.id)
        )
      )
      .limit(1);

    if (existing) {
      await tx
        .update(projectWarehouseAssignments)
        .set({
          isPrimary: shouldSetPrimary ? true : existing.isPrimary,
          updatedAt: new Date(),
        })
        .where(eq(projectWarehouseAssignments.id, existing.id));
    } else {
      await tx.insert(projectWarehouseAssignments).values({
        projectId: params.projectId,
        warehouseId: warehouse.id,
        isPrimary: shouldSetPrimary,
      });
    }

    if (shouldSetPrimary) {
      await tx
        .update(projects)
        .set({ warehouseId: warehouse.id, updatedAt: new Date() })
        .where(eq(projects.id, params.projectId));
    }
  });

  const syncResult = shouldSetPrimary
    ? await syncInventoryItemsToAssignedWarehouse(params.projectId, warehouse)
    : { linkedRows: 0 };

  invalidateDatabaseRequestCache(`project:${params.projectId}`);
  invalidateDatabaseRequestCache(`project-warehouses:${params.projectId}:`);
  invalidateDatabaseRequestCache(`warehouse:${params.warehouseId}`);

  return { success: true, linkedRows: syncResult.linkedRows };
}

export async function setProjectPrimaryWarehouse(params: {
  projectId: number;
  warehouseId: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const project = await getProjectById(params.projectId);
  if (!project) throw new Error("Proyecto no encontrado");

  const warehouse = await getWarehouseById(params.warehouseId);
  if (!warehouse) throw new Error("Almacén no encontrado");
  if (!warehouse.isActive) {
    throw new Error("No se puede marcar como principal un almacén inactivo");
  }

  const [assignment] = await db
    .select()
    .from(projectWarehouseAssignments)
    .where(
      and(
        eq(projectWarehouseAssignments.projectId, params.projectId),
        eq(projectWarehouseAssignments.warehouseId, params.warehouseId)
      )
    )
    .limit(1);

  if (!assignment) {
    throw new Error(
      "La bodega debe estar asignada al proyecto antes de marcarla como principal"
    );
  }

  await db.transaction(async tx => {
    await tx
      .update(projectWarehouseAssignments)
      .set({ isPrimary: false, updatedAt: new Date() })
      .where(eq(projectWarehouseAssignments.projectId, params.projectId));

    await tx
      .update(projectWarehouseAssignments)
      .set({ isPrimary: true, updatedAt: new Date() })
      .where(eq(projectWarehouseAssignments.id, assignment.id));

    await tx
      .update(projects)
      .set({ warehouseId: params.warehouseId, updatedAt: new Date() })
      .where(eq(projects.id, params.projectId));
  });

  invalidateDatabaseRequestCache(`project:${params.projectId}`);
  invalidateDatabaseRequestCache(`project-warehouses:${params.projectId}:`);
  invalidateDatabaseRequestCache(`warehouse:${params.warehouseId}`);

  return { success: true };
}

export async function unassignProjectFromWarehouse(params: {
  projectId: number;
  warehouseId?: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const project = await getProjectById(params.projectId);
  if (!project) throw new Error("Proyecto no encontrado");
  const assignedWarehouses = await listProjectWarehouses(params.projectId);
  if (assignedWarehouses.length === 0) {
    return { success: true, linkedRows: 0 };
  }
  if (
    params.warehouseId &&
    !assignedWarehouses.some(warehouse => warehouse.id === params.warehouseId)
  ) {
    throw new Error("El proyecto no está asignado a ese almacén");
  }

  const inventoryConditions = [
    eq(inventoryItems.projectId, params.projectId),
    eq(inventoryItems.isActive, true),
    sql`${inventoryItems.currentStock}::numeric > 0`,
  ];
  if (params.warehouseId) {
    inventoryConditions.push(
      eq(inventoryItems.warehouseId, params.warehouseId)
    );
  }

  const [stockRow] = await db
    .select({ totalRows: count() })
    .from(inventoryItems)
    .where(and(...inventoryConditions));
  if (Number(stockRow?.totalRows ?? 0) > 0) {
    throw new Error(
      "No se puede quitar la bodega porque el proyecto tiene inventario activo"
    );
  }

  let nextPrimaryWarehouseId: number | null = project.warehouseId ?? null;
  await db.transaction(async tx => {
    if (params.warehouseId) {
      await tx
        .delete(projectWarehouseAssignments)
        .where(
          and(
            eq(projectWarehouseAssignments.projectId, params.projectId),
            eq(projectWarehouseAssignments.warehouseId, params.warehouseId)
          )
        );
    } else {
      await tx
        .delete(projectWarehouseAssignments)
        .where(eq(projectWarehouseAssignments.projectId, params.projectId));
    }

    const removedPrimary =
      !params.warehouseId || params.warehouseId === project.warehouseId;
    if (removedPrimary) {
      const [nextAssignment] = await tx
        .select()
        .from(projectWarehouseAssignments)
        .where(eq(projectWarehouseAssignments.projectId, params.projectId))
        .orderBy(asc(projectWarehouseAssignments.id))
        .limit(1);

      nextPrimaryWarehouseId = nextAssignment?.warehouseId ?? null;
      if (nextPrimaryWarehouseId) {
        await tx
          .update(projectWarehouseAssignments)
          .set({ isPrimary: false, updatedAt: new Date() })
          .where(eq(projectWarehouseAssignments.projectId, params.projectId));
        await tx
          .update(projectWarehouseAssignments)
          .set({ isPrimary: true, updatedAt: new Date() })
          .where(eq(projectWarehouseAssignments.id, nextAssignment.id));
      }
      await tx
        .update(projects)
        .set({ warehouseId: nextPrimaryWarehouseId, updatedAt: new Date() })
        .where(eq(projects.id, params.projectId));
    }
  });

  const syncResult =
    !nextPrimaryWarehouseId && !params.warehouseId
      ? await syncInventoryItemsToAssignedWarehouse(params.projectId, null)
      : { linkedRows: 0 };

  invalidateDatabaseRequestCache(`project:${params.projectId}`);
  invalidateDatabaseRequestCache(`project-warehouses:${params.projectId}:`);
  if (params.warehouseId) {
    invalidateDatabaseRequestCache(`warehouse:${params.warehouseId}`);
  }

  return { success: true, linkedRows: syncResult.linkedRows };
}

export async function listUnassignedProjects(statusFilter = "activo") {
  const db = await getDb();
  if (!db) return [];

  const conditions = [
    sql`not exists (
      select 1
      from ${projectWarehouseAssignments}
      where ${projectWarehouseAssignments.projectId} = ${projects.id}
    )`,
  ];
  if (statusFilter) {
    conditions.push(eq(projects.status, statusFilter as any));
  }

  return db
    .select()
    .from(projects)
    .where(and(...conditions))
    .orderBy(asc(projects.code), asc(projects.name));
}

export async function listWarehouseAssignableUsers() {
  const db = await getDb();
  if (!db) return [];

  const rows = await db
    .select(selectPublicUserColumns(users))
    .from(users)
    .where(inArray(users.buildreqRole, WAREHOUSE_ASSIGNABLE_ROLES))
    .orderBy(asc(users.name), asc(users.email));
  const hydratedRows = await hydrateUsersWithAssignedProjects(rows);

  return hydratedRows.map(user => ({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    buildreqRole: user.buildreqRole,
    assignedProjectId: user.assignedProjectId,
    assignedProjectIds: user.assignedProjectIds,
    assignedProjects: user.assignedProjects,
  }));
}

export async function assignUserToWarehouse(params: {
  warehouseId: number;
  userId: number;
  isResponsible?: boolean;
  assignedById?: number | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const warehouse = await getWarehouseById(params.warehouseId);
  if (!warehouse) throw new Error("Almacén no encontrado");
  if (!warehouse.isActive) {
    throw new Error("No se puede asignar usuarios a una bodega inactiva");
  }

  const [targetUser] = await db
    .select(selectPublicUserColumns(users))
    .from(users)
    .where(eq(users.id, params.userId))
    .limit(1);

  if (!targetUser) throw new Error("Usuario no encontrado");
  if (!isWarehouseAssignableUser(targetUser)) {
    throw new Error(
      "Solo usuarios de Administración Central, Bodega Central, Administración Proyecto o Bodega Proyecto pueden asignarse a bodegas"
    );
  }

  await db.transaction(async tx => {
    if (params.isResponsible) {
      await tx
        .update(warehouseUserAssignments)
        .set({ isResponsible: false, updatedAt: new Date() })
        .where(eq(warehouseUserAssignments.warehouseId, params.warehouseId));
    }

    const [existing] = await tx
      .select()
      .from(warehouseUserAssignments)
      .where(
        and(
          eq(warehouseUserAssignments.warehouseId, params.warehouseId),
          eq(warehouseUserAssignments.userId, params.userId)
        )
      )
      .limit(1);

    if (existing) {
      await tx
        .update(warehouseUserAssignments)
        .set({
          isResponsible: params.isResponsible ? true : existing.isResponsible,
          assignmentSource: WAREHOUSE_ASSIGNMENT_SOURCE_MANUAL,
          assignedById: params.assignedById ?? existing.assignedById,
          updatedAt: new Date(),
        })
        .where(eq(warehouseUserAssignments.id, existing.id));
      return;
    }

    await tx.insert(warehouseUserAssignments).values({
      warehouseId: params.warehouseId,
      userId: params.userId,
      isResponsible: Boolean(params.isResponsible),
      assignmentSource: WAREHOUSE_ASSIGNMENT_SOURCE_MANUAL,
      assignedById: params.assignedById ?? null,
    });
  });

  return { success: true };
}

export async function setWarehouseResponsible(params: {
  warehouseId: number;
  userId: number;
  assignedById?: number | null;
}) {
  return assignUserToWarehouse({
    ...params,
    isResponsible: true,
  });
}

export async function unassignUserFromWarehouse(params: {
  warehouseId: number;
  userId: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  await db
    .delete(warehouseUserAssignments)
    .where(
      and(
        eq(warehouseUserAssignments.warehouseId, params.warehouseId),
        eq(warehouseUserAssignments.userId, params.userId)
      )
    );

  return { success: true };
}

// ============================================================
// INVENTORY ITEMS
// ============================================================
export type InventorySortField =
  | "sapItemCode"
  | "name"
  | "brand"
  | "partNumber"
  | "category"
  | "unit"
  | "currentStock"
  | "minimumStock"
  | "warehouseLocation"
  | "storageLocation"
  | "projectName";

export type InventoryListFilters = {
  category?: string;
  search?: string;
  isActive?: boolean;
  warehouseId?: number;
  warehouseIds?: number[];
  projectId?: number;
  projectIds?: number[];
  includeUnclassified?: boolean;
  unclassifiedOnly?: boolean;
  page?: number;
  pageSize?: number;
  includePendingQuantities?: boolean;
  sortBy?: InventorySortField;
  sortDir?: "asc" | "desc";
};

const effectiveInventoryCategory = sql<string | null>`coalesce(
  nullif(btrim(${sapCatalog.itemGroup}), ''),
  nullif(btrim(${inventoryItems.category}), '')
)`;

function buildInventorySearchTerms(search: string) {
  const trimmedSearch = search.trim();
  const terms = new Set<string>();
  if (trimmedSearch) terms.add(trimmedSearch);

  if (trimmedSearch.length >= 5 && !/^\d+$/.test(trimmedSearch)) {
    terms.add(trimmedSearch.slice(0, -1));
  }

  return Array.from(terms);
}

function buildInventoryWhere(filters?: InventoryListFilters) {
  const conditions = [];
  if (filters?.category)
    conditions.push(eq(effectiveInventoryCategory, filters.category));
  if (filters?.isActive !== undefined)
    conditions.push(eq(inventoryItems.isActive, filters.isActive));
  if (filters?.warehouseId)
    conditions.push(eq(inventoryItems.warehouseId, filters.warehouseId));
  if (filters?.warehouseIds) {
    conditions.push(
      filters.warehouseIds.length > 0
        ? inArray(inventoryItems.warehouseId, filters.warehouseIds)
        : sql`false`
    );
  }
  if (filters?.projectId)
    conditions.push(eq(inventoryItems.projectId, filters.projectId));
  if (filters?.projectIds) {
    applyProjectScope(conditions, inventoryItems.projectId, filters.projectIds);
  }
  if (filters?.unclassifiedOnly) {
    conditions.push(sql`${inventoryItems.projectId} IS NULL`);
    conditions.push(sql`${inventoryItems.currentStock}::numeric > 0`);
  } else if (!filters?.includeUnclassified) {
    conditions.push(sql`${inventoryItems.projectId} IS NOT NULL`);
  }
  if (filters?.search) {
    const searchConditions = buildInventorySearchTerms(filters.search).flatMap(
      search => [
        ilike(inventoryItems.name, `%${search}%`),
        ilike(inventoryItems.sapItemCode, `%${search}%`),
        ilike(inventoryItems.description, `%${search}%`),
        ilike(effectiveInventoryCategory, `%${search}%`),
        ilike(inventoryItems.unit, `%${search}%`),
        ilike(sapCatalog.description, `%${search}%`),
        ilike(inventoryItems.warehouseLocation, `%${search}%`),
        ilike(inventoryItems.storageLocation, `%${search}%`),
        ilike(sapCatalog.brand, `%${search}%`),
        ilike(sapCatalog.partNumber, `%${search}%`),
        ilike(warehouses.code, `%${search}%`),
        ilike(warehouses.name, `%${search}%`),
        ilike(warehouses.displayName, `%${search}%`),
        ilike(projects.code, `%${search}%`),
        ilike(projects.name, `%${search}%`),
      ]
    );

    conditions.push(or(...searchConditions)!);
  }

  return conditions.length > 0 ? and(...conditions) : undefined;
}

async function getInventoryIdsByFilters(filters?: InventoryListFilters) {
  const db = await getDb();
  if (!db) return [];

  const rows = await db
    .select({ id: inventoryItems.id })
    .from(inventoryItems)
    .leftJoin(sapCatalog, eq(inventoryItems.sapItemCode, sapCatalog.itemCode))
    .leftJoin(warehouses, eq(inventoryItems.warehouseId, warehouses.id))
    .leftJoin(projects, eq(inventoryItems.projectId, projects.id))
    .where(buildInventoryWhere(filters));

  return rows.map(row => row.id);
}

async function getPendingQuantitiesForInventoryItems(items: any[]) {
  return loadInventoryPendingQuantitiesByScope(items, item =>
    getInventoryPendingProcessQuantities({
      sapItemCode: item.sapItemCode?.trim() ?? "",
      projectId: item.project?.id ?? item.projectId ?? null,
      warehouseId: item.warehouse?.id ?? item.warehouseId ?? null,
      warehouseLocation: item.warehouseLocation ?? null,
    })
  );
}

export async function getInventoryPendingQuantitiesByItemIds(
  ids: number[],
  filters?: Pick<
    InventoryListFilters,
    "projectId" | "projectIds" | "warehouseId" | "warehouseIds"
  >
) {
  const db = await getDb();
  if (!db || ids.length === 0) return [];

  const uniqueIds = Array.from(
    new Set(ids.filter(id => Number.isInteger(id) && id > 0))
  );
  if (uniqueIds.length === 0) return [];

  const conditions = [inArray(inventoryItems.id, uniqueIds)];
  if (filters?.warehouseId) {
    conditions.push(eq(inventoryItems.warehouseId, filters.warehouseId));
  }
  if (filters?.warehouseIds !== undefined) {
    conditions.push(
      filters.warehouseIds.length > 0
        ? inArray(inventoryItems.warehouseId, filters.warehouseIds)
        : sql`false`
    );
  }
  if (filters?.projectId) {
    conditions.push(eq(inventoryItems.projectId, filters.projectId));
  }
  if (filters?.projectIds !== undefined) {
    applyProjectScope(conditions, inventoryItems.projectId, filters.projectIds);
  }

  const rows = await db
    .select({
      item: inventoryItems,
      warehouse: warehouses,
      project: projects,
    })
    .from(inventoryItems)
    .leftJoin(warehouses, eq(inventoryItems.warehouseId, warehouses.id))
    .leftJoin(projects, eq(inventoryItems.projectId, projects.id))
    .where(and(...conditions));

  const items = rows.map(({ item, warehouse, project }) => ({
    ...item,
    warehouse: warehouse
      ? {
          id: warehouse.id,
          code: warehouse.code,
          name: warehouse.name,
          displayName: warehouse.displayName,
        }
      : null,
    project: project
      ? {
          id: project.id,
          code: project.code,
          name: project.name,
          status: project.status,
        }
      : null,
    warehouseLocation: warehouse?.displayName ?? item.warehouseLocation,
  }));

  const pendingQuantityByScope =
    await getPendingQuantitiesForInventoryItems(items);

  return items.map(item => {
    const pendingQuantity = pendingQuantityByScope.get(
      getInventoryPendingScopeKey(item)
    );
    return {
      id: item.id,
      pendingScopeKey: getInventoryPendingScopeKey(item),
      totalRequiredQuantity: pendingQuantity?.totalRequiredQuantity ?? "0.00",
      pendingReceiptQuantity: pendingQuantity?.pendingReceiptQuantity ?? "0.00",
    };
  });
}

export async function listInventoryItems(filters?: InventoryListFilters) {
  const db = await getDb();
  const requestedPage = Math.max(filters?.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters?.pageSize ?? 25, 10), 200);
  const includePendingQuantities = filters?.includePendingQuantities ?? true;
  const sortBy = filters?.sortBy ?? "name";
  const sortDir = filters?.sortDir ?? "asc";

  if (!db) {
    return {
      items: [],
      total: 0,
      page: 1,
      pageSize,
      totalPages: 1,
      sortBy,
      sortDir,
    };
  }

  const where = buildInventoryWhere(filters);
  const [totalResult] = await db
    .select({ count: count() })
    .from(inventoryItems)
    .leftJoin(sapCatalog, eq(inventoryItems.sapItemCode, sapCatalog.itemCode))
    .leftJoin(warehouses, eq(inventoryItems.warehouseId, warehouses.id))
    .leftJoin(projects, eq(inventoryItems.projectId, projects.id))
    .where(where);

  const total = totalResult?.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const sortColumn = (() => {
    switch (sortBy) {
      case "sapItemCode":
        return inventoryItems.sapItemCode;
      case "category":
        return effectiveInventoryCategory;
      case "brand":
        return sapCatalog.brand;
      case "partNumber":
        return sapCatalog.partNumber;
      case "unit":
        return inventoryItems.unit;
      case "currentStock":
        return inventoryItems.currentStock;
      case "minimumStock":
        return inventoryItems.minimumStock;
      case "warehouseLocation":
        return sql<string>`coalesce(${warehouses.displayName}, ${inventoryItems.warehouseLocation})`;
      case "storageLocation":
        return inventoryItems.storageLocation;
      case "projectName":
        return sql<string>`coalesce(${projects.name}, 'Por clasificar')`;
      case "name":
      default:
        return inventoryItems.name;
    }
  })();
  const primaryOrder = sortDir === "desc" ? desc(sortColumn) : asc(sortColumn);
  const secondaryOrder =
    sortBy === "name" && sortDir === "asc"
      ? asc(inventoryItems.id)
      : desc(inventoryItems.id);

  const rows = await db
    .select({
      item: inventoryItems,
      catalog: sapCatalog,
      effectiveCategory: effectiveInventoryCategory,
      warehouse: warehouses,
      project: projects,
    })
    .from(inventoryItems)
    .leftJoin(sapCatalog, eq(inventoryItems.sapItemCode, sapCatalog.itemCode))
    .leftJoin(warehouses, eq(inventoryItems.warehouseId, warehouses.id))
    .leftJoin(projects, eq(inventoryItems.projectId, projects.id))
    .where(where)
    .orderBy(primaryOrder, secondaryOrder)
    .limit(pageSize)
    .offset(offset);

  const items = rows.map(
    ({ item, catalog, effectiveCategory, warehouse, project }) => ({
      ...item,
      category: effectiveCategory,
      brand: catalog?.brand ?? null,
      partNumber: catalog?.partNumber ?? null,
      catalogItem: catalog
        ? {
            id: catalog.id,
            itemCode: catalog.itemCode,
            description: catalog.description,
            itemGroup: catalog.itemGroup,
            brand: catalog.brand,
            partNumber: catalog.partNumber,
            tipoArticulo: catalog.tipoArticulo,
          }
        : null,
      warehouse: warehouse
        ? {
            id: warehouse.id,
            code: warehouse.code,
            name: warehouse.name,
            displayName: warehouse.displayName,
          }
        : null,
      project: project
        ? {
            id: project.id,
            code: project.code,
            name: project.name,
            status: project.status,
          }
        : null,
      warehouseLocation: warehouse?.displayName ?? item.warehouseLocation,
    })
  );

  const pendingQuantityByScope = includePendingQuantities
    ? await getPendingQuantitiesForInventoryItems(items)
    : new Map<
        string,
        { totalRequiredQuantity: string; pendingReceiptQuantity: string }
      >();

  return {
    items: items.map(item => ({
      ...item,
      pendingScopeKey: getInventoryPendingScopeKey(item),
      totalRequiredQuantity:
        pendingQuantityByScope.get(getInventoryPendingScopeKey(item))
          ?.totalRequiredQuantity ?? "0.00",
      pendingReceiptQuantity:
        pendingQuantityByScope.get(getInventoryPendingScopeKey(item))
          ?.pendingReceiptQuantity ?? "0.00",
    })),
    total,
    page,
    pageSize,
    totalPages,
    sortBy,
    sortDir,
  };
}

export async function searchGlobalInventoryAvailability(params?: {
  search?: string | null;
  limit?: number | null;
}) {
  const db = await getDb();
  if (!db) return [];

  const search = params?.search?.trim() ?? "";
  if (search.length < 2) return [];

  const limit = Math.min(Math.max(params?.limit ?? 75, 1), 150);
  const conditions = [
    eq(inventoryItems.isActive, true),
    sql`${inventoryItems.projectId} IS NOT NULL`,
    sql`${inventoryItems.currentStock}::numeric > 0`,
    or(
      ilike(inventoryItems.sapItemCode, `%${search}%`),
      ilike(inventoryItems.name, `%${search}%`),
      ilike(inventoryItems.description, `%${search}%`),
      ilike(effectiveInventoryCategory, `%${search}%`),
      ilike(inventoryItems.storageLocation, `%${search}%`),
      ilike(sapCatalog.description, `%${search}%`),
      ilike(sapCatalog.brand, `%${search}%`),
      ilike(sapCatalog.partNumber, `%${search}%`),
      ilike(warehouses.code, `%${search}%`),
      ilike(warehouses.name, `%${search}%`),
      ilike(warehouses.displayName, `%${search}%`),
      ilike(projects.code, `%${search}%`),
      ilike(projects.name, `%${search}%`)
    )!,
  ];

  const rows = await db
    .select({
      sapItemCode: inventoryItems.sapItemCode,
      itemName: inventoryItems.name,
      unit: inventoryItems.unit,
      category: effectiveInventoryCategory,
      brand: sapCatalog.brand,
      partNumber: sapCatalog.partNumber,
      warehouseId: warehouses.id,
      warehouseCode: warehouses.code,
      warehouseName: warehouses.name,
      warehouseDisplayName: warehouses.displayName,
      projectId: projects.id,
      projectCode: projects.code,
      projectName: projects.name,
      quantity: sql<string>`coalesce(sum(${inventoryItems.currentStock}), 0)`,
    })
    .from(inventoryItems)
    .leftJoin(sapCatalog, eq(inventoryItems.sapItemCode, sapCatalog.itemCode))
    .leftJoin(warehouses, eq(inventoryItems.warehouseId, warehouses.id))
    .leftJoin(projects, eq(inventoryItems.projectId, projects.id))
    .where(and(...conditions))
    .groupBy(
      inventoryItems.sapItemCode,
      inventoryItems.name,
      inventoryItems.unit,
      effectiveInventoryCategory,
      sapCatalog.brand,
      sapCatalog.partNumber,
      warehouses.id,
      warehouses.code,
      warehouses.name,
      warehouses.displayName,
      projects.id,
      projects.code,
      projects.name
    )
    .orderBy(asc(inventoryItems.name), asc(warehouses.displayName))
    .limit(limit);

  return rows.map(row => ({
    sapItemCode: row.sapItemCode,
    itemName: row.itemName,
    unit: row.unit,
    category: row.category,
    brand: row.brand,
    partNumber: row.partNumber,
    quantity: toDecimalString(row.quantity),
    warehouse: row.warehouseId
      ? {
          id: row.warehouseId,
          code: row.warehouseCode,
          name: row.warehouseName,
          displayName: row.warehouseDisplayName,
        }
      : null,
    project: row.projectId
      ? {
          id: row.projectId,
          code: row.projectCode,
          name: row.projectName,
        }
      : null,
  }));
}

async function resolveInventoryScopeProjectIds(params: {
  projectId?: number | null;
  projectIds?: number[] | null;
  warehouseId?: number | null;
  warehouseLocation?: string | null;
}) {
  const db = await getDb();
  if (!db) return null;
  if (Array.isArray(params.projectIds)) return params.projectIds;
  if (params.projectId) return [params.projectId];

  const conditions = [];
  if (params.warehouseId) {
    conditions.push(eq(warehouses.id, params.warehouseId));
  } else if (params.warehouseLocation?.trim()) {
    const warehouseLocation = params.warehouseLocation.trim();
    conditions.push(
      or(
        eq(warehouses.displayName, warehouseLocation),
        eq(warehouses.name, warehouseLocation)
      )!
    );
  } else {
    return null;
  }

  const warehouseRows = await db
    .select({ id: warehouses.id })
    .from(warehouses)
    .where(and(...conditions));
  const warehouseIds = warehouseRows.map(row => row.id);
  if (warehouseIds.length === 0) return [];

  const rows = await db
    .select({ projectId: projectWarehouseAssignments.projectId })
    .from(projectWarehouseAssignments)
    .where(inArray(projectWarehouseAssignments.warehouseId, warehouseIds));

  return rows
    .map(row => row.projectId)
    .filter((projectId): projectId is number => typeof projectId === "number");
}

function applyProjectScope(
  conditions: any[],
  projectColumn: any,
  projectIds: number[] | null
) {
  if (projectIds === null) return;
  if (projectIds.length === 0) {
    conditions.push(sql`1 = 0`);
    return;
  }
  conditions.push(inArray(projectColumn, projectIds));
}

async function getInventoryPendingProcessQuantities(params: {
  sapItemCode: string;
  projectId?: number | null;
  warehouseId?: number | null;
  warehouseLocation?: string | null;
}) {
  const db = await getDb();
  const sapItemCode = params.sapItemCode.trim();
  if (!db || !sapItemCode) {
    return {
      totalRequiredQuantity: "0.00",
      pendingReceiptQuantity: "0.00",
    };
  }
  const scopeProjectIds = await resolveInventoryScopeProjectIds(params);

  const materialConditions = [
    eq(requestItems.sapItemCode, sapItemCode),
    sql`${materialRequests.status}::text IN ('pendiente_aprobar', 'en_espera', 'en_proceso', 'parcialmente_atendida')`,
    sql`${requestItems.status} <> 'completo'`,
  ];
  applyProjectScope(
    materialConditions,
    materialRequests.projectId,
    scopeProjectIds
  );

  const purchaseRequestConditions = [
    or(
      eq(purchaseRequestItems.currentSapItemCode, sapItemCode),
      eq(purchaseRequestItems.originalSapItemCode, sapItemCode)
    )!,
    inArray(purchaseRequests.status, [
      "pendiente",
      "en_revision",
      "aprobada",
      "parcialmente_convertida",
    ]),
  ];
  applyProjectScope(
    purchaseRequestConditions,
    purchaseRequests.projectId,
    scopeProjectIds
  );

  const purchaseOrderConditions = [
    or(
      eq(purchaseOrderItems.currentSapItemCode, sapItemCode),
      eq(purchaseOrderItems.originalSapItemCode, sapItemCode)
    )!,
    inArray(purchaseOrders.status, [
      "borrador",
      "emitida",
      "enviada",
      "parcialmente_recibida",
    ]),
    eq(purchaseOrderItems.receiptClosed, false),
  ];
  applyProjectScope(
    purchaseOrderConditions,
    purchaseOrders.projectId,
    scopeProjectIds
  );

  const [materialRows, purchaseRequestRows, purchaseOrderRows] =
    await Promise.all([
      db
        .select({
          quantity: requestItems.quantity,
          deliveredQuantity: requestItems.deliveredQuantity,
        })
        .from(requestItems)
        .innerJoin(
          materialRequests,
          eq(requestItems.requestId, materialRequests.id)
        )
        .where(and(...materialConditions)),
      db
        .select({
          quantity: purchaseRequestItems.quantity,
          receivedQuantity: purchaseRequestItems.receivedQuantity,
        })
        .from(purchaseRequestItems)
        .innerJoin(
          purchaseRequests,
          eq(purchaseRequestItems.purchaseRequestId, purchaseRequests.id)
        )
        .where(and(...purchaseRequestConditions)),
      db
        .select({
          quantity: purchaseOrderItems.quantity,
          receivedQuantity: purchaseOrderItems.receivedQuantity,
        })
        .from(purchaseOrderItems)
        .innerJoin(
          purchaseOrders,
          eq(purchaseOrderItems.purchaseOrderId, purchaseOrders.id)
        )
        .where(and(...purchaseOrderConditions)),
    ]);

  const totalRequiredQuantity = materialRows
    .map(row =>
      Math.max(
        parseDecimal(row.quantity) - parseDecimal(row.deliveredQuantity),
        0
      )
    )
    .reduce((sum, value) => sum + value, 0);
  const pendingReceiptQuantity = [
    ...purchaseRequestRows.map(row =>
      Math.max(
        parseDecimal(row.quantity) - parseDecimal(row.receivedQuantity),
        0
      )
    ),
    ...purchaseOrderRows.map(row =>
      Math.max(
        parseDecimal(row.quantity) - parseDecimal(row.receivedQuantity),
        0
      )
    ),
  ].reduce((sum, value) => sum + value, 0);

  return {
    totalRequiredQuantity: toDecimalString(totalRequiredQuantity),
    pendingReceiptQuantity: toDecimalString(pendingReceiptQuantity),
  };
}

export async function getInventoryTracking(params: {
  sapItemCode: string;
  projectId?: number | null;
  projectIds?: number[] | null;
  warehouseId?: number | null;
  warehouseLocation?: string | null;
}) {
  const db = await getDb();
  const sapItemCode = params.sapItemCode.trim();
  if (!db || !sapItemCode) {
    return {
      materialRequests: [],
      purchaseRequests: [],
      purchaseOrders: [],
    };
  }
  const scopeProjectIds = await resolveInventoryScopeProjectIds(params);

  const materialConditions = [
    eq(requestItems.sapItemCode, sapItemCode),
    sql`${materialRequests.status}::text IN ('pendiente_aprobar', 'en_espera', 'en_proceso', 'parcialmente_atendida')`,
    sql`${requestItems.status} <> 'completo'`,
  ];
  applyProjectScope(
    materialConditions,
    materialRequests.projectId,
    scopeProjectIds
  );

  const purchaseRequestConditions = [
    or(
      eq(purchaseRequestItems.currentSapItemCode, sapItemCode),
      eq(purchaseRequestItems.originalSapItemCode, sapItemCode)
    )!,
    inArray(purchaseRequests.status, [
      "pendiente",
      "en_revision",
      "aprobada",
      "parcialmente_convertida",
    ]),
  ];
  applyProjectScope(
    purchaseRequestConditions,
    purchaseRequests.projectId,
    scopeProjectIds
  );

  const purchaseOrderConditions = [
    or(
      eq(purchaseOrderItems.currentSapItemCode, sapItemCode),
      eq(purchaseOrderItems.originalSapItemCode, sapItemCode)
    )!,
    inArray(purchaseOrders.status, [
      "borrador",
      "emitida",
      "enviada",
      "parcialmente_recibida",
    ]),
    eq(purchaseOrderItems.receiptClosed, false),
  ];
  applyProjectScope(
    purchaseOrderConditions,
    purchaseOrders.projectId,
    scopeProjectIds
  );

  const [materialRows, purchaseRequestRows, purchaseOrderRows] =
    await Promise.all([
      db
        .select({
          request: materialRequests,
          item: requestItems,
          project: projects,
        })
        .from(requestItems)
        .innerJoin(
          materialRequests,
          eq(requestItems.requestId, materialRequests.id)
        )
        .leftJoin(projects, eq(materialRequests.projectId, projects.id))
        .where(and(...materialConditions))
        .orderBy(desc(materialRequests.createdAt), desc(requestItems.id))
        .limit(50),
      db
        .select({
          purchaseRequest: purchaseRequests,
          item: purchaseRequestItems,
          project: projects,
        })
        .from(purchaseRequestItems)
        .innerJoin(
          purchaseRequests,
          eq(purchaseRequestItems.purchaseRequestId, purchaseRequests.id)
        )
        .leftJoin(projects, eq(purchaseRequests.projectId, projects.id))
        .where(and(...purchaseRequestConditions))
        .orderBy(
          desc(purchaseRequests.createdAt),
          desc(purchaseRequestItems.id)
        )
        .limit(50),
      db
        .select({
          purchaseOrder: purchaseOrders,
          item: purchaseOrderItems,
          project: projects,
          supplier: suppliers,
        })
        .from(purchaseOrderItems)
        .innerJoin(
          purchaseOrders,
          eq(purchaseOrderItems.purchaseOrderId, purchaseOrders.id)
        )
        .leftJoin(projects, eq(purchaseOrders.projectId, projects.id))
        .leftJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
        .where(and(...purchaseOrderConditions))
        .orderBy(desc(purchaseOrders.createdAt), desc(purchaseOrderItems.id))
        .limit(50),
    ]);

  return {
    materialRequests: materialRows.map(({ request, item, project }) => {
      const pendingQuantity = Math.max(
        parseDecimal(item.quantity) - parseDecimal(item.deliveredQuantity),
        0
      );
      return {
        id: item.id,
        documentId: request.id,
        documentNumber: request.requestNumber,
        status: request.status,
        workflowStage: request.workflowStage,
        project,
        itemName: item.sapItemDescription || item.itemName,
        quantity: toDecimalString(item.quantity),
        pendingQuantity: toDecimalString(pendingQuantity),
        unit: item.unit,
        neededBy: request.neededBy,
        updatedAt: item.updatedAt,
      };
    }),
    purchaseRequests: purchaseRequestRows.map(
      ({ purchaseRequest, item, project }) => {
        const pendingQuantity = Math.max(
          parseDecimal(item.quantity) - parseDecimal(item.receivedQuantity),
          0
        );
        return {
          id: item.id,
          documentId: purchaseRequest.id,
          documentNumber: purchaseRequest.requestNumber,
          status: purchaseRequest.status,
          project,
          itemName: item.itemName,
          quantity: toDecimalString(item.quantity),
          pendingQuantity: toDecimalString(pendingQuantity),
          unit: item.unit,
          neededBy: purchaseRequest.neededBy,
          updatedAt: item.updatedAt,
        };
      }
    ),
    purchaseOrders: purchaseOrderRows.map(
      ({ purchaseOrder, item, project, supplier }) => {
        const pendingQuantity = Math.max(
          parseDecimal(item.quantity) - parseDecimal(item.receivedQuantity),
          0
        );
        return {
          id: item.id,
          documentId: purchaseOrder.id,
          documentNumber: purchaseOrder.orderNumber,
          status: purchaseOrder.status,
          classification: purchaseOrder.classification,
          project,
          supplierName: supplier?.name ?? null,
          itemName: item.itemName,
          quantity: toDecimalString(item.quantity),
          receivedQuantity: toDecimalString(item.receivedQuantity),
          pendingQuantity: toDecimalString(pendingQuantity),
          unit: item.unit,
          neededBy: purchaseOrder.neededBy,
          updatedAt: item.updatedAt,
        };
      }
    ),
  };
}

export async function getInventoryKardex(params: {
  sapItemCode: string;
  projectId?: number | null;
  projectIds?: number[] | null;
  warehouseId?: number | null;
  warehouseLocation?: string | null;
}) {
  const db = await getDb();
  const sapItemCode = params.sapItemCode.trim();
  if (!db || !sapItemCode) {
    return {
      balances: [],
      movements: [],
    };
  }
  const scopeProjectIds = await resolveInventoryScopeProjectIds(params);

  const balanceConditions = [eq(inventoryItems.sapItemCode, sapItemCode)];
  applyProjectScope(
    balanceConditions,
    inventoryItems.projectId,
    scopeProjectIds
  );
  if (params.warehouseId) {
    balanceConditions.push(eq(inventoryItems.warehouseId, params.warehouseId));
  }

  const openingItemProjectId = sql<number>`coalesce(${openingBalanceItems.projectId}, ${openingBalances.projectId})`;
  const openingConditions = [eq(openingBalanceItems.sapItemCode, sapItemCode)];
  applyProjectScope(openingConditions, openingItemProjectId, scopeProjectIds);
  if (params.warehouseId) {
    openingConditions.push(eq(openingBalances.warehouseId, params.warehouseId));
  }

  const purchaseReceiptConditions = [
    eq(receipts.sourceType, "purchase_order"),
    inArray(receipts.status, [...INVENTORY_POSTED_RECEIPT_STATUSES]),
    or(
      eq(purchaseOrderItems.currentSapItemCode, sapItemCode),
      eq(purchaseOrderItems.originalSapItemCode, sapItemCode)
    )!,
  ];
  applyProjectScope(
    purchaseReceiptConditions,
    receipts.projectId,
    scopeProjectIds
  );
  if (params.warehouseId) {
    purchaseReceiptConditions.push(
      eq(receiptItems.warehouseId, params.warehouseId)
    );
  }

  const transferReceiptConditions = [
    eq(receipts.sourceType, "transfer"),
    inArray(receipts.status, [...INVENTORY_POSTED_RECEIPT_STATUSES]),
    eq(transferRequestItems.sapItemCode, sapItemCode),
  ];
  applyProjectScope(
    transferReceiptConditions,
    receipts.projectId,
    scopeProjectIds
  );
  if (params.warehouseId) {
    transferReceiptConditions.push(
      eq(receiptItems.warehouseId, params.warehouseId)
    );
  }

  const warehouseExitConditions = [
    eq(warehouseExitItems.sapItemCode, sapItemCode),
    eq(warehouseExits.status, "emitida"),
  ];
  applyProjectScope(
    warehouseExitConditions,
    warehouseExits.projectId,
    scopeProjectIds
  );
  if (params.warehouseId) {
    warehouseExitConditions.push(
      eq(warehouseExits.warehouseId, params.warehouseId)
    );
  }

  const transferExitConditions = [
    eq(transferRequestItems.sapItemCode, sapItemCode),
    sql`${transfers.status} <> 'anulado'`,
  ];
  applyProjectScope(
    transferExitConditions,
    transferRequestItems.sourceProjectId,
    scopeProjectIds
  );
  if (params.warehouseId) {
    transferExitConditions.push(
      eq(transferRequestItems.sourceWarehouseId, params.warehouseId)
    );
  }

  const [
    balanceRows,
    openingRows,
    purchaseReceiptRows,
    transferReceiptRows,
    warehouseExitRows,
    transferExitRows,
  ] = await Promise.all([
    db
      .select({
        item: inventoryItems,
        warehouse: warehouses,
        project: projects,
      })
      .from(inventoryItems)
      .leftJoin(warehouses, eq(inventoryItems.warehouseId, warehouses.id))
      .leftJoin(projects, eq(inventoryItems.projectId, projects.id))
      .where(and(...balanceConditions))
      .orderBy(
        asc(projects.code),
        asc(warehouses.displayName),
        asc(inventoryItems.id)
      ),
    db
      .select({
        openingBalance: openingBalances,
        item: openingBalanceItems,
        project: projects,
        warehouse: warehouses,
      })
      .from(openingBalanceItems)
      .innerJoin(
        openingBalances,
        eq(openingBalanceItems.openingBalanceId, openingBalances.id)
      )
      .leftJoin(projects, eq(openingItemProjectId, projects.id))
      .leftJoin(warehouses, eq(openingBalances.warehouseId, warehouses.id))
      .where(and(...openingConditions))
      .orderBy(desc(openingBalances.openingDate), desc(openingBalanceItems.id))
      .limit(50),
    db
      .select({
        receipt: receipts,
        receiptItem: receiptItems,
        sourceItem: purchaseOrderItems,
        purchaseOrder: purchaseOrders,
        project: projects,
        warehouse: warehouses,
      })
      .from(receiptItems)
      .innerJoin(receipts, eq(receiptItems.receiptId, receipts.id))
      .innerJoin(
        purchaseOrderItems,
        eq(receiptItems.sourceItemId, purchaseOrderItems.id)
      )
      .leftJoin(purchaseOrders, eq(receipts.sourceId, purchaseOrders.id))
      .leftJoin(projects, eq(receipts.projectId, projects.id))
      .leftJoin(warehouses, eq(receiptItems.warehouseId, warehouses.id))
      .where(and(...purchaseReceiptConditions))
      .orderBy(desc(receipts.receiptDate), desc(receiptItems.id))
      .limit(75),
    db
      .select({
        receipt: receipts,
        receiptItem: receiptItems,
        sourceItem: transferRequestItems,
        transfer: transfers,
        transferRequest: transferRequests,
        project: projects,
        warehouse: warehouses,
      })
      .from(receiptItems)
      .innerJoin(receipts, eq(receiptItems.receiptId, receipts.id))
      .innerJoin(
        transferRequestItems,
        eq(receiptItems.sourceItemId, transferRequestItems.id)
      )
      .leftJoin(transfers, eq(receipts.sourceId, transfers.id))
      .leftJoin(
        transferRequests,
        eq(transferRequestItems.transferRequestId, transferRequests.id)
      )
      .leftJoin(projects, eq(receipts.projectId, projects.id))
      .leftJoin(warehouses, eq(receiptItems.warehouseId, warehouses.id))
      .where(and(...transferReceiptConditions))
      .orderBy(desc(receipts.receiptDate), desc(receiptItems.id))
      .limit(75),
    db
      .select({
        warehouseExit: warehouseExits,
        item: warehouseExitItems,
        project: projects,
        warehouse: warehouses,
      })
      .from(warehouseExitItems)
      .innerJoin(
        warehouseExits,
        eq(warehouseExitItems.warehouseExitId, warehouseExits.id)
      )
      .leftJoin(projects, eq(warehouseExits.projectId, projects.id))
      .leftJoin(warehouses, eq(warehouseExits.warehouseId, warehouses.id))
      .where(and(...warehouseExitConditions))
      .orderBy(desc(warehouseExits.exitDate), desc(warehouseExitItems.id))
      .limit(75),
    db
      .select({
        transfer: transfers,
        transferRequest: transferRequests,
        item: transferRequestItems,
        project: projects,
        warehouse: warehouses,
      })
      .from(transferRequestItems)
      .innerJoin(
        transferRequests,
        eq(transferRequestItems.transferRequestId, transferRequests.id)
      )
      .innerJoin(
        transfers,
        eq(transfers.transferRequestId, transferRequests.id)
      )
      .leftJoin(projects, eq(transferRequestItems.sourceProjectId, projects.id))
      .leftJoin(
        warehouses,
        eq(transferRequestItems.sourceWarehouseId, warehouses.id)
      )
      .where(and(...transferExitConditions))
      .orderBy(desc(transfers.createdAt), desc(transferRequestItems.id))
      .limit(75),
  ]);

  const balances = balanceRows.map(({ item, warehouse, project }) => ({
    id: item.id,
    sapItemCode: item.sapItemCode,
    itemName: item.name,
    unit: normalizeInventoryUnitValue(item.unit),
    currentStock: toDecimalString(item.currentStock),
    project,
    warehouse: warehouse
      ? {
          id: warehouse.id,
          code: warehouse.code,
          name: warehouse.name,
          displayName: warehouse.displayName,
        }
      : null,
    warehouseLocation: warehouse?.displayName ?? item.warehouseLocation,
    storageLocation: item.storageLocation,
    updatedAt: item.updatedAt,
  }));

  const internalRelocationMovements = transferReceiptRows.flatMap(
    ({
      receipt,
      receiptItem,
      sourceItem,
      transfer,
      transferRequest,
      project,
      warehouse,
    }) => {
      if (
        !transferRequest ||
        !isInternalRelocationLine(transferRequest, sourceItem) ||
        parseDecimal(receiptItem.quantityReceived) <= 0
      )
        return [];
      const common = {
        documentNumber: receipt.receiptNumber,
        sourceNumber: transfer?.transferNumber ?? null,
        date: receipt.receiptDate,
        project,
        warehouse: warehouse ? mapWarehouseSummary(warehouse) : null,
        itemName: sourceItem.itemName,
        quantity: toDecimalString(receiptItem.quantityReceived),
        unit: sourceItem.unit ?? receiptItem.unit,
        sourceStorageLocation: sourceItem.sourceStorageLocation,
        destinationStorageLocation: receiptItem.storageLocation,
        notes: transferRequest.notes ?? receipt.notes,
      };
      return [
        {
          ...common,
          id: `relocation-out-${receiptItem.id}`,
          type: "reubicacion_salida" as const,
          direction: "salida" as const,
          storageLocation: sourceItem.sourceStorageLocation,
        },
        {
          ...common,
          id: `relocation-in-${receiptItem.id}`,
          type: "reubicacion_entrada" as const,
          direction: "entrada" as const,
          storageLocation: receiptItem.storageLocation,
        },
      ];
    }
  );

  const movements = [
    ...internalRelocationMovements,
    ...openingRows.map(({ openingBalance, item, project, warehouse }) => ({
      id: `opening-${item.id}`,
      type: "saldo_inicial" as const,
      direction: "entrada" as const,
      documentNumber: openingBalance.balanceNumber,
      sourceNumber: null as string | null,
      date: openingBalance.openingDate,
      project,
      warehouse: warehouse
        ? {
            id: warehouse.id,
            code: warehouse.code,
            name: warehouse.name,
            displayName: warehouse.displayName,
          }
        : null,
      itemName: item.itemName,
      quantity: toDecimalString(item.quantity),
      unit: item.unit,
      notes: item.notes,
    })),
    ...purchaseReceiptRows.map(
      ({
        receipt,
        receiptItem,
        sourceItem,
        purchaseOrder,
        project,
        warehouse,
      }) => ({
        id: `receipt-po-${receiptItem.id}`,
        type: "recepcion_oc" as const,
        direction: "entrada" as const,
        documentNumber: receipt.receiptNumber,
        sourceNumber: purchaseOrder?.orderNumber ?? null,
        date: receipt.receiptDate,
        project,
        warehouse: warehouse ? mapWarehouseSummary(warehouse) : null,
        itemName: sourceItem.itemName,
        quantity: toDecimalString(receiptItem.quantityReceived),
        unit: sourceItem.unit ?? receiptItem.unit,
        notes: receipt.notes,
      })
    ),
    ...transferReceiptRows
      .filter(
        ({ transferRequest, sourceItem }) =>
          !transferRequest ||
          !isInternalRelocationLine(transferRequest, sourceItem)
      )
      .map(
        ({
          receipt,
          receiptItem,
          sourceItem,
          transfer,
          project,
          warehouse,
        }) => ({
          id: `receipt-transfer-${receiptItem.id}`,
          type: "recepcion_traslado" as const,
          direction: "entrada" as const,
          documentNumber: receipt.receiptNumber,
          sourceNumber: transfer?.transferNumber ?? null,
          date: receipt.receiptDate,
          project,
          warehouse: warehouse ? mapWarehouseSummary(warehouse) : null,
          itemName: sourceItem.itemName,
          quantity: toDecimalString(receiptItem.quantityReceived),
          unit: sourceItem.unit ?? receiptItem.unit,
          notes: receipt.notes,
        })
      ),
    ...warehouseExitRows.map(({ warehouseExit, item, project, warehouse }) => ({
      id: `warehouse-exit-${item.id}`,
      type: "despacho_bodega" as const,
      direction: "salida" as const,
      documentNumber: warehouseExit.exitNumber,
      sourceNumber: null as string | null,
      date: warehouseExit.exitDate,
      project,
      warehouse: warehouse
        ? {
            id: warehouse.id,
            code: warehouse.code,
            name: warehouse.name,
            displayName: warehouse.displayName,
          }
        : null,
      itemName: item.itemName,
      quantity: toDecimalString(item.quantity),
      unit: item.unit,
      notes: item.notes ?? warehouseExit.notes,
    })),
    ...transferExitRows
      .filter(
        ({ transferRequest, item }) =>
          !isInternalRelocationLine(transferRequest, item)
      )
      .map(({ transfer, transferRequest, item, project, warehouse }) => ({
        id: `transfer-exit-${item.id}`,
        type: "salida_traslado" as const,
        direction: "salida" as const,
        documentNumber: transfer.transferNumber,
        sourceNumber: transferRequest.requestNumber,
        date: transfer.createdAt,
        project,
        warehouse: warehouse ? mapWarehouseSummary(warehouse) : null,
        itemName: item.itemName,
        quantity: toDecimalString(item.quantity),
        unit: item.unit,
        notes: transferRequest.notes,
      })),
  ].sort((left, right) => {
    const leftTime = left.date ? new Date(left.date).getTime() : 0;
    const rightTime = right.date ? new Date(right.date).getTime() : 0;
    return rightTime - leftTime;
  });

  return {
    balances,
    movements: movements.map(movement => ({
      ...movement,
      unit: normalizeInventoryUnitValue(movement.unit),
    })),
  };
}

async function getActiveSharedWarehouse(
  client: Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select">,
  warehouseId?: number | null
) {
  if (!warehouseId) return undefined;
  const [warehouse] = await client
    .select()
    .from(warehouses)
    .where(
      and(
        eq(warehouses.id, warehouseId),
        eq(warehouses.isActive, true),
        eq(warehouses.isSharedWarehouse, true)
      )
    )
    .limit(1);
  return warehouse;
}

async function resolveProjectAssignment(
  projectId?: number | null,
  warehouseId?: number | null,
  options?: { allowUnlinkedSharedWarehouse?: boolean }
) {
  if (!projectId) return null;

  const project = await getProjectForDiagnostic(projectId);
  if (!project) {
    throw new Error("El proyecto seleccionado no existe");
  }

  const activeProjectWarehouses = await listProjectWarehouses(project.id, {
    isActive: true,
  });
  const selectedWarehouseId =
    warehouseId ?? project.warehouseId ?? activeProjectWarehouses[0]?.id;
  let warehouse = activeProjectWarehouses.find(
    projectWarehouse => projectWarehouse.id === selectedWarehouseId
  );
  if (!warehouse && options?.allowUnlinkedSharedWarehouse && warehouseId) {
    const db = await getDb();
    if (db) warehouse = await getActiveSharedWarehouse(db, warehouseId);
  }
  if (!warehouse) {
    if (activeProjectWarehouses.length === 0) {
      throw new Error("El proyecto no tiene bodega asignada");
    }
    throw new Error("El almacén seleccionado no está asignado al proyecto");
  }

  return {
    projectId: project.id,
    warehouseId: warehouse.id,
    warehouseLocation: warehouse.displayName,
    warehouse,
  };
}

function getInventoryProjectIdForAssignment(
  projectAssignment:
    | Awaited<ReturnType<typeof resolveProjectAssignment>>
    | undefined
) {
  if (!projectAssignment) return null;
  return projectAssignment.projectId;
}

export async function createInventoryItem(data: InsertInventoryItem) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  if (!data.projectId) {
    throw new Error("Seleccione proyecto/bodega para crear inventario");
  }
  const projectAssignment = await resolveProjectAssignment(
    data.projectId,
    data.warehouseId
  );
  const warehouseAssignment = projectAssignment
    ? {
        warehouseId: projectAssignment.warehouseId,
        warehouseLocation: projectAssignment.warehouseLocation,
      }
    : await resolveWarehouseAssignment(
        data.warehouseId,
        data.warehouseLocation
      );
  const inventoryProjectId =
    getInventoryProjectIdForAssignment(projectAssignment);
  const normalizedData: InsertInventoryItem = {
    ...data,
    name: normalizeArticleDescription(data.name),
    description: normalizeOptionalArticleDescription(data.description),
    unit: normalizeInventoryUnitValue(data.unit),
  };
  const [inventoryItem] = await db
    .insert(inventoryItems)
    .values({
      ...normalizedData,
      projectId: inventoryProjectId,
      warehouseId: warehouseAssignment.warehouseId,
      warehouseLocation: warehouseAssignment.warehouseLocation,
    })
    .returning({ id: inventoryItems.id });
  return { id: inventoryItem.id };
}

export async function updateInventoryItem(
  id: number,
  data: Partial<InsertInventoryItem>
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const [currentItem] = await db
    .select()
    .from(inventoryItems)
    .where(eq(inventoryItems.id, id))
    .limit(1);
  if (!currentItem) {
    throw new Error("Ítem de inventario no encontrado");
  }
  const projectAssignment =
    data.projectId === undefined
      ? undefined
      : await resolveProjectAssignment(data.projectId, data.warehouseId);

  const nextData: Partial<InsertInventoryItem> = {
    ...data,
    ...(data.unit !== undefined
      ? { unit: normalizeInventoryUnitValue(data.unit) }
      : {}),
    ...(data.name !== undefined
      ? { name: normalizeArticleDescription(data.name) }
      : {}),
    ...(data.description !== undefined
      ? {
          description: normalizeOptionalArticleDescription(data.description),
        }
      : {}),
  };
  if (data.projectId !== undefined) {
    nextData.projectId = getInventoryProjectIdForAssignment(projectAssignment);
    if (projectAssignment) {
      nextData.warehouseId = projectAssignment.warehouseId;
      nextData.warehouseLocation = projectAssignment.warehouseLocation;
    } else if (
      data.warehouseId === undefined &&
      data.warehouseLocation === undefined
    ) {
      nextData.warehouseId = null;
      nextData.warehouseLocation = null;
    }
  }
  if (
    data.projectId === undefined &&
    (data.warehouseId !== undefined || data.warehouseLocation !== undefined)
  ) {
    if (!currentItem.projectId) {
      throw new Error(
        "Clasifique el inventario en proyecto/bodega antes de cambiar su almacén"
      );
    }
    const warehouseAssignment = await resolveProjectAssignment(
      currentItem.projectId,
      data.warehouseId
    );
    nextData.projectId =
      warehouseAssignment?.projectId ?? currentItem.projectId;
    nextData.warehouseId = warehouseAssignment?.warehouseId ?? null;
    nextData.warehouseLocation = warehouseAssignment?.warehouseLocation ?? null;
  }

  await db
    .update(inventoryItems)
    .set(nextData)
    .where(eq(inventoryItems.id, id));
  return { success: true };
}

export async function bulkAssignInventoryProject(
  ids: number[],
  projectId: number,
  warehouseId: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  if (ids.length === 0) {
    throw new Error("Debe seleccionar al menos un ítem");
  }

  const projectAssignment = await resolveProjectAssignment(
    projectId,
    warehouseId
  );
  if (!projectAssignment) {
    throw new Error("Seleccione proyecto/bodega destino");
  }

  const result = await db
    .update(inventoryItems)
    .set({
      projectId: projectAssignment.projectId,
      warehouseId: projectAssignment.warehouseId,
      warehouseLocation: projectAssignment.warehouseLocation,
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(inventoryItems.id, ids),
        sql`${inventoryItems.projectId} IS NULL`
      )
    )
    .returning({ id: inventoryItems.id });

  return {
    success: true,
    updatedCount: result.length,
  };
}

export async function bulkAssignInventoryProjectByFilters(
  filters: InventoryListFilters,
  projectId: number,
  warehouseId: number
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const ids = await getInventoryIdsByFilters({
    ...filters,
    unclassifiedOnly: true,
  });
  if (ids.length === 0) {
    return {
      success: true,
      updatedCount: 0,
    };
  }

  const projectAssignment = await resolveProjectAssignment(
    projectId,
    warehouseId
  );
  if (!projectAssignment) {
    throw new Error("Seleccione proyecto/bodega destino");
  }
  let updatedCount = 0;

  for (const idChunk of chunkItems(ids, DEMO_IMPORT_BATCH_SIZE)) {
    const result = await db
      .update(inventoryItems)
      .set({
        projectId: projectAssignment.projectId,
        warehouseId: projectAssignment.warehouseId,
        warehouseLocation: projectAssignment.warehouseLocation,
        updatedAt: new Date(),
      })
      .where(
        and(
          inArray(inventoryItems.id, idChunk),
          sql`${inventoryItems.projectId} IS NULL`
        )
      )
      .returning({ id: inventoryItems.id });

    updatedCount += result.length;
  }

  return {
    success: true,
    updatedCount,
  };
}

export async function getInventoryItemBySapCode(sapItemCode: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(inventoryItems)
    .where(eq(inventoryItems.sapItemCode, sapItemCode))
    .limit(1);
  return result[0];
}

export async function lookupSapItemByCode(sapItemCode: string) {
  const db = await getDb();
  if (!db) return null;

  const normalizedSapItemCode = sapItemCode.trim();
  if (!normalizedSapItemCode) return null;

  const catalogTypeMatch = await db
    .select({
      tipoArticulo: sapCatalog.tipoArticulo,
      unit: sapCatalog.unit,
      brand: sapCatalog.brand,
      partNumber: sapCatalog.partNumber,
    })
    .from(sapCatalog)
    .where(
      and(
        eq(sapCatalog.isActive, true),
        eq(sapCatalog.itemCode, normalizedSapItemCode)
      )
    )
    .limit(1);

  const inventoryMatch = await db
    .select({
      sapItemCode: inventoryItems.sapItemCode,
      itemName: inventoryItems.name,
      unit: inventoryItems.unit,
      brand: sapCatalog.brand,
      partNumber: sapCatalog.partNumber,
    })
    .from(inventoryItems)
    .leftJoin(sapCatalog, eq(inventoryItems.sapItemCode, sapCatalog.itemCode))
    .where(eq(inventoryItems.sapItemCode, normalizedSapItemCode))
    .orderBy(desc(inventoryItems.updatedAt))
    .limit(1);

  if (inventoryMatch[0]) {
    return {
      sapItemCode: inventoryMatch[0].sapItemCode,
      itemName: inventoryMatch[0].itemName,
      unit:
        normalizeUnitValue(inventoryMatch[0].unit) ??
        catalogTypeMatch[0]?.unit ??
        null,
      tipoArticulo: catalogTypeMatch[0]?.tipoArticulo ?? 1,
      brand: inventoryMatch[0].brand ?? catalogTypeMatch[0]?.brand ?? null,
      partNumber:
        inventoryMatch[0].partNumber ?? catalogTypeMatch[0]?.partNumber ?? null,
      source: "inventory" as const,
    };
  }

  const catalogMatch = await db
    .select({
      itemCode: sapCatalog.itemCode,
      description: sapCatalog.description,
      tipoArticulo: sapCatalog.tipoArticulo,
      unit: sapCatalog.unit,
      brand: sapCatalog.brand,
      partNumber: sapCatalog.partNumber,
    })
    .from(sapCatalog)
    .where(
      and(
        eq(sapCatalog.isActive, true),
        eq(sapCatalog.itemCode, normalizedSapItemCode)
      )
    )
    .limit(1);

  if (catalogMatch[0]) {
    return {
      sapItemCode: catalogMatch[0].itemCode,
      itemName: catalogMatch[0].description,
      unit: catalogMatch[0].unit,
      tipoArticulo: catalogMatch[0].tipoArticulo,
      brand: catalogMatch[0].brand,
      partNumber: catalogMatch[0].partNumber,
      source: "catalog" as const,
    };
  }

  const fuzzyMatches = await searchSapCatalog(normalizedSapItemCode);
  if (fuzzyMatches.length === 1) {
    return {
      sapItemCode: fuzzyMatches[0].itemCode,
      itemName: fuzzyMatches[0].description,
      unit: fuzzyMatches[0].unit,
      tipoArticulo: fuzzyMatches[0].tipoArticulo,
      brand: fuzzyMatches[0].brand,
      partNumber: fuzzyMatches[0].partNumber,
      source: "catalog" as const,
    };
  }

  return null;
}

// ============================================================
// SAP SYNC LOG
// ============================================================
export async function createSapSyncLog(data: InsertSapSyncLogEntry) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const [syncLog] = await db
    .insert(sapSyncLog)
    .values(data)
    .returning({ id: sapSyncLog.id });
  return { id: syncLog.id };
}

export async function getSapSyncLogByEntity(
  entityType: "supply_flow" | "reverse_logistic" | "inventory",
  entityId: number
) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(sapSyncLog)
    .where(
      and(
        eq(sapSyncLog.entityType, entityType),
        eq(sapSyncLog.entityId, entityId)
      )
    )
    .orderBy(desc(sapSyncLog.createdAt));
}

// ============================================================
// DASHBOARD QUERIES
// ============================================================
export async function getDashboardSidebarCounts(params: {
  requestedById?: number;
  projectIds?: number[];
  purchaseProjectIds?: number[];
  visibleFlowTypes?: string[] | null;
  includeMaterialRequests: boolean;
  includeSupplyFlows: boolean;
  includePurchaseRequests: boolean;
  purchaseRequestStatus: "pendiente" | "en_revision";
  includePurchaseOrders: boolean;
  purchaseOrderStatus: "emitida" | "pendiente_aprobacion";
  includeTransferRequests: boolean;
  includeFixedAssets: boolean;
  includeInvoices: boolean;
  includeReviewedInvoices: boolean;
}) {
  const db = await getDb();
  if (!db) {
    return {
      materialRequestsPendingApproval: 0,
      supplyFlowsPending: 0,
      purchaseRequestsPending: 0,
      purchaseOrdersEmitted: 0,
      transferRequestsPending: 0,
      fixedAssetsPending: 0,
      invoicesPendingAttention: 0,
      invoicesReviewed: 0,
    };
  }

  const projectScope = (column: any, projectIds?: number[]) => {
    if (projectIds === undefined) return sql`true`;
    if (projectIds.length === 0) return sql`false`;
    return inArray(column, projectIds);
  };
  const requestedByScope = params.requestedById
    ? eq(materialRequests.requestedById, params.requestedById)
    : sql`true`;
  const flowTypeScope =
    params.visibleFlowTypes === null || params.visibleFlowTypes === undefined
      ? sql`true`
      : params.visibleFlowTypes.length > 0
        ? inArray(requestItems.assignedFlow, params.visibleFlowTypes as any)
        : sql`false`;

  const result = await db.execute(sql`
    select
      (
        select count(*)::integer
        from ${materialRequests}
        where ${params.includeMaterialRequests}
          and ${materialRequests.status} = 'pendiente_aprobar'
          and ${requestedByScope}
          and ${projectScope(materialRequests.projectId, params.projectIds)}
      ) as "materialRequestsPendingApproval",
      (
        select count(*)::integer
        from ${requestItems}
        inner join ${materialRequests}
          on ${requestItems.requestId} = ${materialRequests.id}
        where ${params.includeSupplyFlows}
          and ${requestItems.assignedFlow} is not null
          and ${materialRequests.status} not in (
            'borrador',
            'flujo_completado',
            'cerrada',
            'cerrada_incompleta',
            'anulada'
          )
          and ${requestItems.approvalStatus} in ('aprobada', 'no_requiere')
          and ${requestedByScope}
          and ${projectScope(materialRequests.projectId, params.projectIds)}
          and ${flowTypeScope}
          and (
            (
              ${requestItems.assignedFlow} = 'despacho_bodega'
              and coalesce(${requestItems.dispatchedQuantity}, 0) < ${requestItems.quantity}
              and not exists (
                select 1
                from ${supplyFlowRecords}
                where ${supplyFlowRecords.requestItemId} = ${requestItems.id}
                  and ${supplyFlowRecords.flowType} = 'despacho_bodega'
                  and ${supplyFlowRecords.status} = 'pendiente'
                  and ${supplyFlowRecords.sapDocumentNumber} is not null
              )
            )
            or (
              ${requestItems.assignedFlow} <> 'despacho_bodega'
              and not exists (
                select 1
                from ${supplyFlowRecords}
                where ${supplyFlowRecords.requestItemId} = ${requestItems.id}
                  and ${supplyFlowRecords.flowType} = ${requestItems.assignedFlow}
                  and ${supplyFlowRecords.status} <> 'cancelado'
              )
            )
          )
      ) as "supplyFlowsPending",
      (
        select count(*)::integer
        from ${purchaseRequests}
        where ${params.includePurchaseRequests}
          and ${purchaseRequests.status} = ${params.purchaseRequestStatus}
          and ${projectScope(purchaseRequests.projectId, params.purchaseProjectIds)}
      ) as "purchaseRequestsPending",
      (
        select count(*)::integer
        from ${purchaseOrders}
        where ${params.includePurchaseOrders}
          and ${purchaseOrders.status} = ${params.purchaseOrderStatus}
          and ${projectScope(purchaseOrders.projectId, params.purchaseProjectIds)}
      ) as "purchaseOrdersEmitted",
      (
        select count(*)::integer
        from ${transferRequests}
        where ${params.includeTransferRequests}
          and ${transferRequests.status} = 'pendiente'
          and (
            ${projectScope(transferRequests.projectId, params.projectIds)}
            or ${projectScope(transferRequests.destinationProjectId, params.projectIds)}
          )
      ) as "transferRequestsPending",
      (
        select count(*)::integer
        from ${sapCatalog}
        where ${params.includeFixedAssets}
          and ${sapCatalog.tipoArticulo} = 3
          and ${effectiveCatalogFixedAssetStatus()} = 'pendiente'
          and ${sapCatalog.temporaryItemCode} is not null
          and ${sapCatalog.isActive} = true
      ) as "fixedAssetsPending",
      (
        select count(*)::integer
        from ${invoices}
        where ${params.includeInvoices}
          and ${invoices.status} in ('borrador', 'rechazada')
          and ${projectScope(invoices.projectId, params.projectIds)}
      ) as "invoicesPendingAttention",
      (
        select count(*)::integer
        from ${invoices}
        where ${params.includeReviewedInvoices}
          and ${invoices.status} in ('revisada', 'pendiente_contabilizar')
          and ${projectScope(invoices.projectId, params.projectIds)}
      ) as "invoicesReviewed"
  `);
  const row = (result as any).rows?.[0] ?? (result as any)[0] ?? {};

  return {
    materialRequestsPendingApproval: Number(
      row.materialRequestsPendingApproval ?? 0
    ),
    supplyFlowsPending: Number(row.supplyFlowsPending ?? 0),
    purchaseRequestsPending: Number(row.purchaseRequestsPending ?? 0),
    purchaseOrdersEmitted: Number(row.purchaseOrdersEmitted ?? 0),
    transferRequestsPending: Number(row.transferRequestsPending ?? 0),
    fixedAssetsPending: Number(row.fixedAssetsPending ?? 0),
    invoicesPendingAttention: Number(row.invoicesPendingAttention ?? 0),
    invoicesReviewed: Number(row.invoicesReviewed ?? 0),
  };
}

export async function getDashboardStats(filters?: {
  requestedById?: number;
  projectId?: number;
  projectIds?: number[];
}) {
  const db = await getDb();
  if (!db) return null;

  const requestConditions = [];
  if (filters?.requestedById) {
    requestConditions.push(
      eq(materialRequests.requestedById, filters.requestedById)
    );
  }
  if (filters?.projectId) {
    requestConditions.push(eq(materialRequests.projectId, filters.projectId));
  }
  if (filters?.projectIds) {
    applyProjectScope(
      requestConditions,
      materialRequests.projectId,
      filters.projectIds
    );
  }
  const requestWhere =
    requestConditions.length > 0 ? and(...requestConditions) : undefined;

  const returnConditions = [];
  if (filters?.requestedById) {
    returnConditions.push(
      eq(reverseLogistics.createdById, filters.requestedById)
    );
  }
  if (filters?.projectId) {
    returnConditions.push(
      eq(reverseLogistics.sourceProjectId, filters.projectId)
    );
  }
  if (filters?.projectIds) {
    applyProjectScope(
      returnConditions,
      reverseLogistics.sourceProjectId,
      filters.projectIds
    );
  }
  const returnWhere =
    returnConditions.length > 0 ? and(...returnConditions) : undefined;
  const pendingReturnWhere =
    returnConditions.length > 0
      ? and(...returnConditions, eq(reverseLogistics.status, "pendiente"))
      : eq(reverseLogistics.status, "pendiente");

  const [requestsByStatus] = await Promise.all([
    db
      .select({
        status: materialRequests.status,
        count: count(),
      })
      .from(materialRequests)
      .where(requestWhere)
      .groupBy(materialRequests.status),
  ]);

  const [totalRequests] = await db
    .select({ count: count() })
    .from(materialRequests)
    .where(requestWhere);
  const [totalProjects] = filters?.projectIds
    ? filters.projectIds.length === 0
      ? [{ count: 0 }]
      : await db
          .select({ count: count() })
          .from(projects)
          .where(
            and(
              eq(projects.status, "activo"),
              inArray(projects.id, filters.projectIds)
            )
          )
    : filters?.projectId
      ? await db
          .select({ count: count() })
          .from(projects)
          .where(
            and(
              eq(projects.status, "activo"),
              eq(projects.id, filters.projectId)
            )
          )
      : filters?.requestedById
        ? await db
            .select({
              count: sql<number>`count(distinct ${materialRequests.projectId})`,
            })
            .from(materialRequests)
            .leftJoin(projects, eq(materialRequests.projectId, projects.id))
            .where(
              and(
                eq(projects.status, "activo"),
                eq(materialRequests.requestedById, filters.requestedById)
              )
            )
        : await db
            .select({ count: count() })
            .from(projects)
            .where(eq(projects.status, "activo"));
  const [totalReturns] = await db
    .select({ count: count() })
    .from(reverseLogistics)
    .where(returnWhere);
  const [pendingReturns] = await db
    .select({ count: count() })
    .from(reverseLogistics)
    .where(pendingReturnWhere);

  const requestsByProject = await db
    .select({
      projectId: materialRequests.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      count: count(),
    })
    .from(materialRequests)
    .leftJoin(projects, eq(materialRequests.projectId, projects.id))
    .where(requestWhere)
    .groupBy(materialRequests.projectId, projects.code, projects.name);

  const requestsByFlow = await db
    .select({
      flowType: supplyFlowRecords.flowType,
      count: count(),
    })
    .from(supplyFlowRecords)
    .leftJoin(
      materialRequests,
      eq(supplyFlowRecords.requestId, materialRequests.id)
    )
    .where(requestWhere)
    .groupBy(supplyFlowRecords.flowType);

  const recentRequests = await db
    .select({
      request: materialRequests,
      project: projects,
    })
    .from(materialRequests)
    .leftJoin(projects, eq(materialRequests.projectId, projects.id))
    .where(requestWhere)
    .orderBy(desc(materialRequests.createdAt))
    .limit(10);

  return {
    totalRequests: totalRequests?.count ?? 0,
    totalActiveProjects: totalProjects?.count ?? 0,
    totalReturns: totalReturns?.count ?? 0,
    pendingReturns: pendingReturns?.count ?? 0,
    requestsByStatus,
    requestsByProject,
    requestsByFlow,
    recentRequests,
  };
}

export async function getDashboardFinancialReport(filters?: {
  projectIds?: number[];
  dateFrom?: Date | null;
  dateTo?: Date | null;
}) {
  const db = await getDb();
  if (!db) {
    return {
      projects: [],
      totals: {
        purchaseOrdersHnl: 0,
        invoicesHnl: 0,
        purchaseOrderCount: 0,
        invoiceCount: 0,
      },
    };
  }

  const purchaseOrderConditions = [
    eq(procurementApprovalHistory.documentType, "purchase_order"),
    inArray(
      procurementApprovalHistory.action,
      PURCHASE_ORDER_APPROVED_SNAPSHOT_ACTIONS
    ),
    eq(purchaseOrders.approvalStatus, "aprobada"),
    sql`${purchaseOrders.status}::text <> 'anulada'`,
  ];
  const invoiceConditions = [
    eq(invoices.status, "registrada"),
    isNotNull(invoices.accountedAt),
  ];

  if (filters?.projectIds !== undefined) {
    applyProjectScope(
      purchaseOrderConditions,
      purchaseOrders.projectId,
      filters.projectIds
    );
    applyProjectScope(
      invoiceConditions,
      invoices.projectId,
      filters.projectIds
    );
  }
  if (filters?.dateFrom) {
    purchaseOrderConditions.push(
      gte(procurementApprovalHistory.createdAt, filters.dateFrom)
    );
    invoiceConditions.push(gte(invoices.accountedAt, filters.dateFrom));
  }
  if (filters?.dateTo) {
    purchaseOrderConditions.push(
      lte(procurementApprovalHistory.createdAt, filters.dateTo)
    );
    invoiceConditions.push(lte(invoices.accountedAt, filters.dateTo));
  }

  const [purchaseOrderRows, invoiceRows] = await Promise.all([
    db
      .select({
        projectId: purchaseOrders.projectId,
        projectCode: projects.code,
        projectName: projects.name,
        amountHnl: sql<number>`coalesce(sum(
          case
            when ${procurementApprovalHistory.currency} = 'USD'
              then coalesce(${procurementApprovalHistory.amount}, 0)::numeric
                * coalesce(${purchaseOrders.exchangeRate}, 0)::numeric
            else coalesce(${procurementApprovalHistory.amount}, 0)::numeric
          end
        ), 0)::double precision`,
        documentCount: sql<number>`count(distinct ${purchaseOrders.id})::integer`,
      })
      .from(procurementApprovalHistory)
      .innerJoin(
        purchaseOrders,
        eq(procurementApprovalHistory.documentId, purchaseOrders.id)
      )
      .leftJoin(projects, eq(purchaseOrders.projectId, projects.id))
      .where(and(...purchaseOrderConditions))
      .groupBy(purchaseOrders.projectId, projects.code, projects.name),
    db
      .select({
        projectId: invoices.projectId,
        projectCode: projects.code,
        projectName: projects.name,
        amountHnl: sql<number>`coalesce(sum(
          case
            when ${invoices.currency} = 'USD'
              then ${invoices.total}::numeric
                * coalesce(${invoices.exchangeRate}, 0)::numeric
            else ${invoices.total}::numeric
          end
        ), 0)::double precision`,
        documentCount: sql<number>`count(${invoices.id})::integer`,
      })
      .from(invoices)
      .leftJoin(projects, eq(invoices.projectId, projects.id))
      .where(and(...invoiceConditions))
      .groupBy(invoices.projectId, projects.code, projects.name),
  ]);

  const byProject = new Map<
    number,
    {
      projectId: number;
      projectCode: string;
      projectName: string;
      purchaseOrdersHnl: number;
      invoicesHnl: number;
      purchaseOrderCount: number;
      invoiceCount: number;
    }
  >();
  const getProjectRow = (row: {
    projectId: number;
    projectCode: string | null;
    projectName: string | null;
  }) => {
    const existing = byProject.get(row.projectId);
    if (existing) return existing;
    const created = {
      projectId: row.projectId,
      projectCode: row.projectCode ?? `P-${row.projectId}`,
      projectName: row.projectName ?? "Proyecto sin nombre",
      purchaseOrdersHnl: 0,
      invoicesHnl: 0,
      purchaseOrderCount: 0,
      invoiceCount: 0,
    };
    byProject.set(row.projectId, created);
    return created;
  };

  for (const row of purchaseOrderRows) {
    const project = getProjectRow(row);
    project.purchaseOrdersHnl = Number(row.amountHnl) || 0;
    project.purchaseOrderCount = Number(row.documentCount) || 0;
  }
  for (const row of invoiceRows) {
    const project = getProjectRow(row);
    project.invoicesHnl = Number(row.amountHnl) || 0;
    project.invoiceCount = Number(row.documentCount) || 0;
  }

  const projectRows = Array.from(byProject.values()).sort(
    (left, right) =>
      right.purchaseOrdersHnl +
      right.invoicesHnl -
      (left.purchaseOrdersHnl + left.invoicesHnl)
  );

  return {
    projects: projectRows,
    totals: projectRows.reduce(
      (totals, project) => ({
        purchaseOrdersHnl: totals.purchaseOrdersHnl + project.purchaseOrdersHnl,
        invoicesHnl: totals.invoicesHnl + project.invoicesHnl,
        purchaseOrderCount:
          totals.purchaseOrderCount + project.purchaseOrderCount,
        invoiceCount: totals.invoiceCount + project.invoiceCount,
      }),
      {
        purchaseOrdersHnl: 0,
        invoicesHnl: 0,
        purchaseOrderCount: 0,
        invoiceCount: 0,
      }
    ),
  };
}

// Helper: notify users by role
export async function getUsersByBuildreqRole(role: BuildReqRole) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(users).where(eq(users.buildreqRole, role));
}

export async function getUsersByBuildreqRoleAndProject(
  role: BuildReqRole,
  projectId: number
) {
  const db = await getDb();
  if (!db) return [];
  const roleUsers = await db
    .select()
    .from(users)
    .where(eq(users.buildreqRole, role));
  const hydratedUsers = await hydrateUsersWithAssignedProjects(roleUsers);
  return hydratedUsers.filter(user => {
    if (
      role === "administrador_proyecto" &&
      user.assignedProjectIds.length === 0
    ) {
      return true;
    }
    return user.assignedProjectIds.includes(projectId);
  });
}

// ============================================================
// INVITATIONS
// ============================================================
export async function createInvitation(
  data: InsertInvitation & { assignedProjectIds?: number[] | null }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const { assignedProjectIds, ...invitationData } = data;
  const [invitation] = await db
    .insert(invitations)
    .values(invitationData)
    .returning({ id: invitations.id });
  if (assignedProjectIds !== undefined) {
    await replaceInvitationProjectAssignmentsForInvitation(
      invitation.id,
      assignedProjectIds
    );
  }
  return { id: invitation.id };
}

export async function getInvitationByToken(token: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(invitations)
    .where(eq(invitations.token, token))
    .limit(1);
  if (!result[0]) return undefined;
  const [invitation] = await hydrateInvitationsWithAssignedProjects(result);
  return invitation;
}

export async function getInvitationByEmail(email: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(invitations)
    .where(
      and(eq(invitations.email, email), eq(invitations.status, "pendiente"))
    )
    .limit(1);
  if (!result[0]) return undefined;
  const [invitation] = await hydrateInvitationsWithAssignedProjects(result);
  return invitation;
}

export async function listInvitations() {
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select()
    .from(invitations)
    .orderBy(desc(invitations.createdAt));
  const hydrated = await hydrateInvitationsWithAssignedProjects(rows);
  return hydrated.map(invitation => ({
    invitation,
    project: invitation.assignedProjects[0] ?? null,
    assignedProjects: invitation.assignedProjects,
  }));
}

export async function acceptInvitation(invitationId: number, userId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db
    .update(invitations)
    .set({
      status: "aceptada",
      acceptedAt: new Date(),
      acceptedUserId: userId,
    })
    .where(eq(invitations.id, invitationId));
  return { success: true };
}

export async function cancelInvitation(invitationId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db
    .update(invitations)
    .set({ status: "cancelada" })
    .where(eq(invitations.id, invitationId));
  return { success: true };
}

/** Apply invitation role/project to user after OAuth login */
export async function applyInvitationToUser(
  userId: number,
  invitation: {
    buildreqRole: BuildReqRole;
    assignedProjectId: number | null;
    assignedProjectIds?: number[] | null;
  }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const normalizedProjectIds =
    invitation.assignedProjectIds !== undefined
      ? normalizeProjectIds(invitation.assignedProjectIds)
      : invitation.assignedProjectId
        ? [invitation.assignedProjectId]
        : [];
  await db
    .update(users)
    .set({
      buildreqRole: invitation.buildreqRole,
      assignedProjectId: normalizedProjectIds[0] ?? null,
    })
    .where(eq(users.id, userId));
  await replaceUserProjectAssignmentsForUser(userId, normalizedProjectIds);
  return { success: true };
}

export async function getUserByEmail(email: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = lower(${email})`)
    .limit(1);
  return result[0];
}

// ============================================================
// FINANCIAL GROUPS
// ============================================================
export type FinancialGroupListFilters = {
  search?: string;
  isActive?: boolean;
  page?: number;
  pageSize?: number;
};

function buildFinancialGroupWhere(filters?: FinancialGroupListFilters) {
  const conditions = [];

  if (filters?.search?.trim()) {
    const search = `%${filters.search.trim()}%`;
    conditions.push(
      or(
        ilike(financialGroups.financialGroupCode, search),
        ilike(financialGroups.level4Code, search),
        ilike(financialGroups.financialGroupDescription, search),
        ilike(financialGroups.codN2, search),
        ilike(financialGroups.nivel2, search)
      )!
    );
  }

  if (filters?.isActive !== undefined) {
    conditions.push(eq(financialGroups.isActive, filters.isActive));
  }

  return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function listFinancialGroups(filters?: FinancialGroupListFilters) {
  const db = await getDb();
  const requestedPage = Math.max(filters?.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters?.pageSize ?? 25, 10), 200);

  if (!db) {
    return {
      items: [],
      total: 0,
      page: 1,
      pageSize,
      totalPages: 1,
    };
  }

  const where = buildFinancialGroupWhere(filters);
  const [totalResult] = await db
    .select({ count: count() })
    .from(financialGroups)
    .where(where);
  const total = totalResult?.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const secondary = alias(financialGroups, "secondary_group");
  const items = await db
    .select({
      ...getTableColumns(financialGroups),
      secondaryN2: secondary.codN2,
      secondaryN4: sql<string | null>`coalesce(${secondary.level4Code}, ${secondary.financialGroupCode})`,
    })
    .from(financialGroups)
    .leftJoin(secondary, eq(secondary.financialGroupCode, financialGroups.secondaryFinancialGroupCode))
    .where(where)
    .orderBy(asc(financialGroups.financialGroupCode))
    .limit(pageSize)
    .offset(offset);

  return { items, total, page, pageSize, totalPages };
}

export async function listActiveFinancialGroups() {
  const db = await getDb();
  if (!db) return [];

  return db
    .select()
    .from(financialGroups)
    .where(eq(financialGroups.isActive, true))
    .orderBy(asc(financialGroups.financialGroupDescription));
}

export async function listSecondaryFinancialGroupOptions() {
  const db = await getDb();
  if (!db) throw new Error("No se pudo consultar el catálogo de grupos financieros.");
  return db.select({
    financialGroupCode: financialGroups.financialGroupCode,
    level4Code: sql<string>`coalesce(${financialGroups.level4Code}, ${financialGroups.financialGroupCode})`,
    codN2: financialGroups.codN2,
    nivel2: financialGroups.nivel2,
    financialGroupDescription: financialGroups.financialGroupDescription,
  }).from(financialGroups).where(and(
    eq(financialGroups.isActive, true),
    sql`exists (
      select 1 from "costMatrixEntries" m where m."isActive"
        and m.n2 = ${financialGroups.codN2} and m.n4 = coalesce(${financialGroups.level4Code}, ${financialGroups.financialGroupCode})
      group by m.n2, m.n4 having count(distinct (m.n1,m.n3,m."nivel1",m."nivel2",m."nivel3",m."nivel4")) = 1
    )`
  )).orderBy(asc(financialGroups.codN2), asc(financialGroups.financialGroupDescription));
}

export async function listFinancialGroupMatrixOptions() {
  const db = await getDb();
  if (!db) throw new Error("No se pudo consultar la matriz de costos.");
  const result = await db.execute(sql`
    select n2, min("nivel2") as "nivel2", n4, min("nivel4") as "nivel4"
    from "costMatrixEntries" where "isActive" group by n2, n4
    having count(distinct (n1,n3,"nivel1","nivel2","nivel3","nivel4")) = 1 order by n2, n4
  `);
  return result.rows as Array<{ n2: string; nivel2: string; n4: string; nivel4: string }>;
}

export async function getFinancialGroupByCode(financialGroupCode: string) {
  const db = await getDb();
  if (!db) return undefined;

  const [financialGroup] = await db
    .select()
    .from(financialGroups)
    .where(eq(financialGroups.financialGroupCode, financialGroupCode.trim()))
    .limit(1);
  return financialGroup;
}

type GroupWriteFields = Pick<InsertFinancialGroup,
  "financialGroupDescription" | "codN2" | "nivel2" | "isActive" | "sapAccountCode" | "secondaryFinancialGroupCode">;
type GroupReadConnection = Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "execute" | "select">;

async function requireActiveMatrixPair(db: GroupReadConnection, n2: string, n4: string) {
  const result = await db.execute(sql`
    select distinct n1, n3, "nivel1", "nivel2", "nivel3", "nivel4"
    from "costMatrixEntries" where "isActive" and n2 = ${n2} and n4 = ${n4} limit 2
  `);
  if (result.rows.length !== 1) {
    throw new Error("La combinación de niveles 2 y 4 debe identificar una clasificación activa única en la matriz de costos.");
  }
}

async function validateSecondaryGroup(db: GroupReadConnection, primary: string, secondary?: string | null) {
  if (!secondary) return;
  const [target] = await db.select().from(financialGroups)
    .where(eq(financialGroups.financialGroupCode, secondary));
  if (!target?.isActive) throw new Error("Seleccione un grupo secundario activo.");
  if (secondary === primary) throw new Error("El grupo no puede asignarse como su propio secundario.");
  await requireActiveMatrixPair(db, target.codN2, target.level4Code ?? target.financialGroupCode);
}

export async function createFinancialGroup(
  data: GroupWriteFields & { financialGroupCode: string }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const n4 = data.financialGroupCode.trim();
  const n2 = data.codN2.trim();
  return db.transaction(async tx => {
    await tx.execute(sql`lock table "financialGroups" in share row exclusive mode`);
    const matches = await tx.select().from(financialGroups)
      .where(sql`coalesce(${financialGroups.level4Code}, ${financialGroups.financialGroupCode}) = ${n4}`);
    if (matches.some(group => group.codN2 === n2)) {
      throw new Error("Ya existe un grupo con esta combinación de niveles 2 y 4.");
    }
    const variant = matches.length > 0;
    await requireActiveMatrixPair(tx, n2, n4);
    const key = variant ? `G-${randomBytes(9).toString("hex")}` : n4;
    await validateSecondaryGroup(tx, key, data.secondaryFinancialGroupCode);
    const [created] = await tx.insert(financialGroups).values({
      ...data, financialGroupCode: key, level4Code: variant ? n4 : null,
      codN2: n2, nivel2: data.nivel2.trim(),
      financialGroupDescription: data.financialGroupDescription.trim(),
    }).returning();
    return created;
  });
}

export async function updateFinancialGroup(
  financialGroupCode: string,
  data: GroupWriteFields
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    await tx.execute(sql`lock table "financialGroups" in share row exclusive mode`);
    const [current] = await tx.select().from(financialGroups)
      .where(eq(financialGroups.financialGroupCode, financialGroupCode.trim()));
    if (!current) throw new Error("Grupo financiero no encontrado");
    if (current.codN2 !== data.codN2.trim()) {
      const level4 = current.level4Code ?? current.financialGroupCode;
      await requireActiveMatrixPair(tx, data.codN2.trim(), level4);
      const [duplicate] = await tx.select({ code: financialGroups.financialGroupCode }).from(financialGroups)
        .where(and(eq(financialGroups.codN2, data.codN2.trim()),
          sql`coalesce(${financialGroups.level4Code}, ${financialGroups.financialGroupCode}) = ${level4}`)).limit(1);
      if (duplicate) throw new Error("Ya existe un grupo con esta combinación de niveles 2 y 4.");
    }
    if (data.isActive === false || current.codN2 !== data.codN2.trim()) {
      const [linked] = await tx.select({ code: financialGroups.financialGroupCode }).from(financialGroups)
        .where(eq(financialGroups.secondaryFinancialGroupCode, current.financialGroupCode)).limit(1);
      if (linked) throw new Error("Quite primero las asignaciones que utilizan este grupo como secundario.");
    }
    if (data.secondaryFinancialGroupCode !== current.secondaryFinancialGroupCode) {
      await validateSecondaryGroup(tx, current.financialGroupCode, data.secondaryFinancialGroupCode);
    }
    const [updated] = await tx.update(financialGroups).set({
      ...data,
      financialGroupDescription: data.financialGroupDescription.trim(),
      codN2: data.codN2.trim(),
      nivel2: data.nivel2.trim(),
      updatedAt: new Date(),
    })
    .where(eq(financialGroups.financialGroupCode, financialGroupCode.trim()))
    .returning();
    return updated;
  });
}

export async function removeFinancialGroup(financialGroupCode: string) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    await tx.execute(sql`lock table "financialGroups" in share row exclusive mode`);
    const code = financialGroupCode.trim();
    const [linked] = await tx.select({ code: financialGroups.financialGroupCode }).from(financialGroups)
      .where(eq(financialGroups.secondaryFinancialGroupCode, code)).limit(1);
    if (linked) throw new Error("Quite primero las asignaciones que utilizan este grupo como secundario.");
    const [removed] = await tx.delete(financialGroups).where(eq(financialGroups.financialGroupCode, code)).returning();
    if (!removed) throw new Error("Grupo financiero no encontrado");
    return removed;
  });
}

// ============================================================
// SAP CATALOG
// ============================================================
export type ArticleType = 1 | 2 | 3;

export type ArticleListFilters = {
  search?: string;
  tipoArticulo?: ArticleType;
  isActive?: boolean;
  allowsTaxWithholding?: boolean;
  appliesIsvRetention15?: boolean;
  fixedAssetStatus?: "pendiente" | "resuelto";
  projectId?: number;
  temporaryOnly?: boolean;
  page?: number;
  pageSize?: number;
};

export const ARTICLE_SEARCH_FIELD_NAMES = [
  "itemCode",
  "temporaryItemCode",
  "description",
  "itemGroup",
  "unit",
  "financialGroupCode",
  "brand",
  "partNumber",
  "fixedAssetSerialNumber",
  "fixedAssetCondition",
  "fixedAssetColor",
  "fixedAssetModel",
  "fixedAssetBrand",
  "fixedAssetChassisSeries",
  "fixedAssetMotorSeries",
  "fixedAssetPlateOrCode",
  "fixedAssetObservation",
] as const;

export const ARTICLE_COMPACT_SEARCH_FIELD_NAMES = [
  "itemCode",
  "temporaryItemCode",
  "brand",
  "partNumber",
  "fixedAssetSerialNumber",
  "fixedAssetModel",
  "fixedAssetBrand",
  "fixedAssetChassisSeries",
  "fixedAssetMotorSeries",
  "fixedAssetPlateOrCode",
] as const;

function buildArticleFieldSearchCondition(
  fieldName: (typeof ARTICLE_SEARCH_FIELD_NAMES)[number],
  term: string
) {
  if (fieldName === "fixedAssetCondition") {
    return sql`${sapCatalog.fixedAssetCondition}::text ilike ${`%${term}%`}`;
  }
  return ilike(sapCatalog[fieldName], `%${term}%`);
}

function effectiveCatalogFixedAssetStatus() {
  // Earlier releases could accept the provisional code as definitive. Surface
  // those units for correction only while their original order line is open.
  const code = sql`upper(regexp_replace(trim(${sapCatalog.itemCode}), '[[:space:]]+', ' ', 'g'))`;
  const earlierUnit = alias(sapCatalog, "earlier_asset_unit");
  const earlierUnits = sql`(select count(*) from ${sapCatalog} as "earlier_asset_unit"
    where ${earlierUnit.isActive} and ${earlierUnit.id} < ${sapCatalog.id}
      and (${earlierUnit.fixedAssetSourcePurchaseOrderItemId} = ${purchaseOrderItems.id}
        or ${earlierUnit.id} = ${purchaseOrderItems.fixedAssetArticleId}))`;
  const receivedAsOrdinary = sql`(select coalesce(sum(${receiptItems.quantityReceived}), 0)
    from ${receiptItems} join ${receipts} on ${receipts.id} = ${receiptItems.receiptId}
    where ${receipts.sourceType} = 'purchase_order' and ${receipts.sourceId} = ${purchaseOrders.id}
      and ${receipts.status} not in ('borrador', 'anulada')
      and ${receiptItems.sourceItemId} = ${purchaseOrderItems.id} and not ${receiptItems.isFixedAsset})`;
  return sql<string | null>`case
    when ${sapCatalog.fixedAssetStatus} = 'resuelto'
      and ${sapCatalog.isActive} and ${sapCatalog.tipoArticulo} = 3
      and ${sapCatalog.temporaryItemCode} is not null
      and (${code} = upper(regexp_replace(trim(${sapCatalog.temporaryItemCode}), '[[:space:]]+', ' ', 'g'))
           or ${code} = 'ACTIVO FIJO TEMPORAL' or ${code} ~ '^OC-.+-[0-9]{4,}$')
      and exists (
        select 1 from ${purchaseOrderItems}
        join ${purchaseOrders} on ${purchaseOrders.id} = ${purchaseOrderItems.purchaseOrderId}
        where (${purchaseOrderItems.id} = ${sapCatalog.fixedAssetSourcePurchaseOrderItemId}
               or (${sapCatalog.fixedAssetSourcePurchaseOrderItemId} is null
                   and ${purchaseOrderItems.fixedAssetArticleId} = ${sapCatalog.id}))
          and ${purchaseOrders.status} not in ('recibida', 'anulada')
          and not ${purchaseOrderItems.receiptClosed}
          and ${purchaseOrderItems.quantity} > coalesce(${purchaseOrderItems.receivedQuantity}, 0)
          and (coalesce(${purchaseOrderItems.receivedQuantity}, 0) = 0
            or ${earlierUnits} + ${receivedAsOrdinary} >= ${purchaseOrderItems.receivedQuantity})
      ) then 'pendiente'
    else ${sapCatalog.fixedAssetStatus} end`;
}

function buildArticleWhere(filters?: ArticleListFilters) {
  const conditions = [];

  if (filters?.search?.trim()) {
    const search = filters.search.trim();
    const compactSearch = search.replace(/[\s\-_/\\.]+/g, "");
    const normalizedSearchTerms = Array.from(
      new Set([search, compactSearch].filter(Boolean))
    );
    const compactSearchColumns = ARTICLE_COMPACT_SEARCH_FIELD_NAMES.map(
      fieldName => sapCatalog[fieldName]
    );
    const compactAssetIdentifierConditions = compactSearch
      ? compactSearchColumns.map(
          column =>
            sql`regexp_replace(coalesce(${column}, ''), '[[:space:]\\-_/\\.]', '', 'g') ilike ${`%${compactSearch}%`}`
        )
      : [];

    conditions.push(
      or(
        ...normalizedSearchTerms.flatMap(term =>
          ARTICLE_SEARCH_FIELD_NAMES.map(fieldName =>
            buildArticleFieldSearchCondition(fieldName, term)
          )
        ),
        ...compactAssetIdentifierConditions
      )!
    );
  }

  if (filters?.tipoArticulo) {
    conditions.push(eq(sapCatalog.tipoArticulo, filters.tipoArticulo));
  }

  if (filters?.isActive !== undefined) {
    conditions.push(eq(sapCatalog.isActive, filters.isActive));
  }

  if (filters?.allowsTaxWithholding !== undefined) {
    conditions.push(
      eq(sapCatalog.allowsTaxWithholding, filters.allowsTaxWithholding)
    );
  }

  if (filters?.appliesIsvRetention15 !== undefined) {
    conditions.push(eq(sapCatalog.appliesIsvRetention15, filters.appliesIsvRetention15));
  }

  if (filters?.fixedAssetStatus) {
    conditions.push(eq(effectiveCatalogFixedAssetStatus(), filters.fixedAssetStatus));
  }

  if (filters?.projectId) {
    conditions.push(eq(sapCatalog.projectId, filters.projectId));
  }

  if (filters?.temporaryOnly) {
    conditions.push(isNotNull(sapCatalog.temporaryItemCode));
  }

  return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function listArticles(filters?: ArticleListFilters) {
  const db = await getDb();
  const requestedPage = Math.max(filters?.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters?.pageSize ?? 25, 10), 200);

  if (!db) {
    return {
      items: [],
      total: 0,
      page: 1,
      pageSize,
      totalPages: 1,
    };
  }

  const where = buildArticleWhere(filters);
  const [totalResult] = await db
    .select({ count: count() })
    .from(sapCatalog)
    .where(where);

  const total = totalResult?.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const articleCreatedByUsers = alias(users, "article_created_by_users");
  const articleUpdatedByUsers = alias(users, "article_updated_by_users");

  const rows = await db
    .select({
      article: sapCatalog,
      fixedAssetStatus: effectiveCatalogFixedAssetStatus(),
      financialGroupDescription: financialGroups.financialGroupDescription,
      financialN2: financialGroups.codN2,
      financialN4: sql<string | null>`coalesce(${financialGroups.level4Code}, ${financialGroups.financialGroupCode})`,
      projectCode: projects.code,
      projectName: projects.name,
      createdBy: selectPublicUserColumns(articleCreatedByUsers),
      updatedBy: selectPublicUserColumns(articleUpdatedByUsers),
    })
    .from(sapCatalog)
    .leftJoin(
      financialGroups,
      eq(sapCatalog.financialGroupCode, financialGroups.financialGroupCode)
    )
    .leftJoin(projects, eq(sapCatalog.projectId, projects.id))
    .leftJoin(
      articleCreatedByUsers,
      eq(sapCatalog.createdById, articleCreatedByUsers.id)
    )
    .leftJoin(
      articleUpdatedByUsers,
      eq(sapCatalog.updatedById, articleUpdatedByUsers.id)
    )
    .where(where)
    .orderBy(asc(sapCatalog.itemCode))
    .limit(pageSize)
    .offset(offset);
  const items = rows.map(row => ({
    ...row.article,
    fixedAssetStatus: row.fixedAssetStatus,
    fixedAssetExportDescription:
      row.article.tipoArticulo === 3
        ? getFixedAssetExportDescription(row.article)
        : undefined,
    financialGroupDescription: row.financialGroupDescription,
    financialN2: row.financialN2,
    financialN4: row.financialN4,
    projectCode: row.projectCode,
    projectName: row.projectName,
    createdBy: toAuditUser(row.createdBy),
    updatedBy: toAuditUser(row.updatedBy),
  }));

  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
  };
}

export async function updateArticle(
  id: number,
  data: {
    itemCode?: string;
    description?: string;
    itemGroup?: string | null;
    unit?: string | null;
    financialGroupCode?: string | null;
    brand?: string | null;
    partNumber?: string | null;
    tipoArticulo?: ArticleType;
    projectId?: number | null;
    isActive?: boolean;
    allowsTaxWithholding?: boolean;
    appliesIsvRetention15?: boolean;
    updatedById?: number | null;
  }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const normalizedData = {
    ...data,
    ...(data.description !== undefined
      ? { description: normalizeArticleDescription(data.description) }
      : {}),
    ...(data.unit !== undefined ? { unit: normalizeUnitValue(data.unit) } : {}),
  };

  const [article] = await db
    .update(sapCatalog)
    .set({ ...normalizedData, updatedAt: new Date() })
    .where(eq(sapCatalog.id, id))
    .returning();

  if (!article) {
    throw new Error("Artículo no encontrado");
  }

  return article;
}

export async function getArticleFinancialGroupCode(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const [article] = await db
    .select({ financialGroupCode: sapCatalog.financialGroupCode })
    .from(sapCatalog)
    .where(eq(sapCatalog.id, id))
    .limit(1);
  return article?.financialGroupCode;
}

export async function getArticleItemCode(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const [article] = await db
    .select({ itemCode: sapCatalog.itemCode })
    .from(sapCatalog)
    .where(eq(sapCatalog.id, id))
    .limit(1);
  return article?.itemCode;
}

export async function getArticleIdByItemCode(itemCode: string) {
  const db = await getDb();
  if (!db) return undefined;

  const normalizedItemCode = itemCode.trim();
  if (!normalizedItemCode) return undefined;

  const [article] = await db
    .select({ id: sapCatalog.id })
    .from(sapCatalog)
    .where(eq(sapCatalog.itemCode, normalizedItemCode))
    .limit(1);
  return article?.id;
}

export async function articleCodeHasUsage(itemCode: string) {
  const db = await getDb();
  if (!db) return false;

  const normalizedItemCode = itemCode.trim();
  if (!normalizedItemCode) return false;

  const usageQueries = [
    db
      .select({ id: requestItems.id })
      .from(requestItems)
      .where(
        or(
          eq(requestItems.sapItemCode, normalizedItemCode),
          eq(requestItems.fixedAssetSapItemCode, normalizedItemCode)
        )
      )
      .limit(1),
    db
      .select({ id: purchaseRequestItems.id })
      .from(purchaseRequestItems)
      .where(
        or(
          eq(purchaseRequestItems.originalSapItemCode, normalizedItemCode),
          eq(purchaseRequestItems.currentSapItemCode, normalizedItemCode),
          eq(purchaseRequestItems.fixedAssetSapItemCode, normalizedItemCode)
        )
      )
      .limit(1),
    db
      .select({ id: purchaseOrderItems.id })
      .from(purchaseOrderItems)
      .where(
        or(
          eq(purchaseOrderItems.originalSapItemCode, normalizedItemCode),
          eq(purchaseOrderItems.currentSapItemCode, normalizedItemCode)
        )
      )
      .limit(1),
    db
      .select({ id: transferRequestItems.id })
      .from(transferRequestItems)
      .where(eq(transferRequestItems.sapItemCode, normalizedItemCode))
      .limit(1),
    db
      .select({ id: receiptItems.id })
      .from(receiptItems)
      .where(
        or(
          eq(receiptItems.sapItemCode, normalizedItemCode),
          eq(receiptItems.fixedAssetSapItemCode, normalizedItemCode)
        )
      )
      .limit(1),
    db
      .select({ id: warehouseExitItems.id })
      .from(warehouseExitItems)
      .where(
        or(
          eq(warehouseExitItems.sapItemCode, normalizedItemCode),
          eq(warehouseExitItems.fixedAssetSapItemCode, normalizedItemCode)
        )
      )
      .limit(1),
    db
      .select({ id: openingBalanceItems.id })
      .from(openingBalanceItems)
      .where(eq(openingBalanceItems.sapItemCode, normalizedItemCode))
      .limit(1),
    db
      .select({ id: reverseLogisticsItems.id })
      .from(reverseLogisticsItems)
      .where(eq(reverseLogisticsItems.sapItemCode, normalizedItemCode))
      .limit(1),
    db
      .select({ id: inventoryItems.id })
      .from(inventoryItems)
      .where(eq(inventoryItems.sapItemCode, normalizedItemCode))
      .limit(1),
  ];

  for (const usageQuery of usageQueries) {
    const rows = await usageQuery;
    if (rows.length > 0) return true;
  }

  return false;
}

export async function createArticle(data: {
  description: string;
  itemGroup?: string | null;
  unit: string;
  financialGroupCode?: string | null;
  brand?: string | null;
  partNumber?: string | null;
  tipoArticulo: ArticleType;
  projectId?: number | null;
  allowsTaxWithholding?: boolean;
  appliesIsvRetention15?: boolean;
  isActive?: boolean;
  createdById?: number | null;
  updatedById?: number | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const description = normalizeArticleDescription(data.description);
  const itemGroup = data.itemGroup?.trim() || "";
  const unit = normalizeUnitValue(data.unit);
  if (!itemGroup || !description || !unit) {
    throw new Error(
      "El grupo SAP, la descripción y la unidad base son obligatorios"
    );
  }

  const buildArticleValues = (itemCode: string) => ({
    itemCode,
    description,
    itemGroup,
    unit,
    financialGroupCode: data.financialGroupCode?.trim() || null,
    brand: data.brand?.trim() || null,
    partNumber: data.partNumber?.trim() || null,
    tipoArticulo: data.tipoArticulo,
    projectId: data.tipoArticulo === 3 ? (data.projectId ?? null) : null,
    allowsTaxWithholding: data.allowsTaxWithholding ?? true,
    appliesIsvRetention15: data.appliesIsvRetention15 ?? false,
    isActive: data.isActive ?? true,
    createdById: data.createdById ?? null,
    updatedById: data.updatedById ?? data.createdById ?? null,
  });

  return db.transaction(tx =>
    allocateNextSapItemCode({
      itemGroup,
      withGroupLock: async (groupCode, allocate) => {
        await lockSapItemSequenceGroup(tx, groupCode);
        return allocate();
      },
      findLatestItemCode: groupCode => getLatestSapItemCode(tx, groupCode),
      tryInsert: async itemCode => {
        const [article] = await tx
          .insert(sapCatalog)
          .values(buildArticleValues(itemCode))
          .onConflictDoNothing({ target: sapCatalog.itemCode })
          .returning();
        return article ?? null;
      },
    })
  );
}

function normalizeTemporaryProjectCode(projectCode: string) {
  const normalized = projectCode.trim().replace(/\s+/g, "");
  if (!normalized) {
    throw new Error("El proyecto no tiene código para generar activo fijo");
  }
  return normalized;
}

export function buildTemporaryFixedAssetItemCode(params: {
  projectCode: string;
  existingCodes: Array<string | null | undefined>;
}) {
  const projectCode = normalizeTemporaryProjectCode(params.projectCode);
  const prefix = `OC-${projectCode}-`;
  const sequencePattern = new RegExp(`^${escapeRegExp(prefix)}(\\d{4,})$`, "i");
  const maxSequence = params.existingCodes.reduce((max, value) => {
    const match = String(value ?? "").match(sequencePattern);
    if (!match) return max;

    const parsed = Number(match[1]);
    return Number.isFinite(parsed) ? Math.max(max, parsed) : max;
  }, 0);

  return `${prefix}${String(maxSequence + 1).padStart(4, "0")}`;
}

async function generateTemporaryFixedAssetCodes(params: {
  projectId: number;
  count: number;
  tx: Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select" | "execute">;
}) {
  const database = params.tx;
  const countToGenerate = Math.max(Math.trunc(params.count), 0);
  if (countToGenerate === 0) return [];

  const [project] = await database
    .select({ code: projects.code })
    .from(projects)
    .where(eq(projects.id, params.projectId));
  if (!project) {
    throw new Error("Proyecto no encontrado");
  }

  const projectCode = normalizeTemporaryProjectCode(project.code);
  const prefix = `OC-${projectCode}-`;
  await lockSapItemSequenceGroup(database, prefix);
  const rows = await database
    .select({
      itemCode: sapCatalog.itemCode,
      temporaryItemCode: sapCatalog.temporaryItemCode,
    })
    .from(sapCatalog)
    .where(
      or(
        ilike(sapCatalog.itemCode, `${prefix}%`),
        ilike(sapCatalog.temporaryItemCode, `${prefix}%`)
      )
    );
  const existingNumbers = rows.flatMap(row => [
    row.itemCode,
    row.temporaryItemCode,
  ]);

  const nextCodes: string[] = [];
  for (let index = 0; index < countToGenerate; index += 1) {
    const nextCode = buildTemporaryFixedAssetItemCode({
      projectCode,
      existingCodes: [...existingNumbers, ...nextCodes],
    });
    nextCodes.push(nextCode);
  }

  return nextCodes;
}

function getFixedAssetDetailFromArticle(article: {
  fixedAssetSerialNumber: string | null;
  fixedAssetCondition: FixedAssetDetail["condition"] | null;
  fixedAssetColor: string | null;
  fixedAssetModel: string | null;
  fixedAssetBrand: string | null;
  fixedAssetChassisSeries: string | null;
  fixedAssetMotorSeries: string | null;
  fixedAssetPlateOrCode: string | null;
}): FixedAssetDetail {
  return {
    serialNumber: article.fixedAssetSerialNumber ?? "",
    condition: article.fixedAssetCondition ?? "nuevo",
    color: article.fixedAssetColor ?? "",
    model: article.fixedAssetModel ?? "",
    brand: article.fixedAssetBrand ?? "",
    chassisSeries: article.fixedAssetChassisSeries ?? "",
    motorSeries: article.fixedAssetMotorSeries ?? "",
    plateOrCode: article.fixedAssetPlateOrCode ?? "",
  };
}

function hasDefinitiveFixedAssetCode(article: {
  fixedAssetStatus: string | null;
  itemCode: string;
  temporaryItemCode: string | null;
}) {
  return (
    article.fixedAssetStatus === "resuelto" &&
    !isProvisionalFixedAssetCode(article.itemCode, article.temporaryItemCode)
  );
}

async function assertFixedAssetPurchaseOrderUnlocked(
  tx: Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select">,
  params: {
    purchaseOrderItemId?: number | null;
    fixedAssetArticleId?: number | null;
    receiptTracking?: boolean;
  }
) {
  const itemCondition = params.purchaseOrderItemId
    ? eq(purchaseOrderItems.id, params.purchaseOrderItemId)
    : params.fixedAssetArticleId
      ? eq(purchaseOrderItems.fixedAssetArticleId, params.fixedAssetArticleId)
      : null;

  if (!itemCondition) return;

  const linkedPurchaseOrders = await tx
    .select({
      id: purchaseOrderItems.id,
      purchaseOrderId: purchaseOrders.id,
      projectId: purchaseOrders.projectId,
      status: purchaseOrders.status,
      approvalStatus: purchaseOrders.approvalStatus,
      itemName: purchaseOrderItems.itemName,
      unit: purchaseOrderItems.unit,
      quantity: purchaseOrderItems.quantity,
      receivedQuantity: purchaseOrderItems.receivedQuantity,
      receiptClosed: purchaseOrderItems.receiptClosed,
      fixedAssetArticleId: purchaseOrderItems.fixedAssetArticleId,
      fixedAssetStatus: purchaseOrderItems.fixedAssetStatus,
      originalSapItemCode: purchaseOrderItems.originalSapItemCode,
      purchaseRequestItemId: purchaseOrderItems.purchaseRequestItemId,
      materialRequestItemId: purchaseOrderItems.materialRequestItemId,
    })
    .from(purchaseOrderItems)
    .innerJoin(
      purchaseOrders,
      eq(purchaseOrderItems.purchaseOrderId, purchaseOrders.id)
    )
    .where(itemCondition)
    .for("update");

  if (
    linkedPurchaseOrders.some(
      line =>
        (params.receiptTracking &&
          (line.receiptClosed || Number(line.receivedQuantity) >= Number(line.quantity))) ||
        line.approvalStatus === "pendiente" ||
        (line.approvalStatus === "aprobada" &&
          !(params.receiptTracking && isIssuedFixedAssetOrder(line))) ||
        line.approvalStatus === "rechazada" ||
        [
          "pendiente_aprobacion",
          "aprobada",
          "rechazada",
          "recibida",
          "anulada",
        ].includes(line.status)
    )
  ) {
    throw new Error(
      "La OC no permite modificar activos fijos en su estado actual"
    );
  }
  return linkedPurchaseOrders[0];
}

async function isSourcePlaceholderCode(
  tx: Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select">,
  line: NonNullable<Awaited<ReturnType<typeof assertFixedAssetPurchaseOrderUnlocked>>>,
  code: string
) {
  const matches = (value: string | null) =>
    value?.trim().toUpperCase() === code.trim().toUpperCase();
  if (
    matches(line.originalSapItemCode) &&
    isTemporaryFixedAssetPurchaseLine({ itemName: line.itemName })
  ) return true;
  if (!line.materialRequestItemId && !line.purchaseRequestItemId) return false;

  const [source] = await tx
    .select({
      scName: purchaseRequestItems.itemName,
      scOriginalCode: purchaseRequestItems.originalSapItemCode,
      scCurrentCode: purchaseRequestItems.currentSapItemCode,
      reqCode: requestItems.sapItemCode,
      reqDescription: requestItems.sapItemDescription,
    })
    .from(purchaseOrderItems)
    .leftJoin(purchaseRequestItems, eq(purchaseOrderItems.purchaseRequestItemId, purchaseRequestItems.id))
    .leftJoin(
      requestItems,
      eq(requestItems.id, sql`coalesce(${purchaseOrderItems.materialRequestItemId}, ${purchaseRequestItems.materialRequestItemId})`)
    )
    .where(eq(purchaseOrderItems.id, line.id));
  if (!source) return false;
  // The original SKU may have disappeared from the catalogue. Only reject it when
  // the requisition or SC actually labelled that SKU as a temporary asset.
  return (
    (matches(source.reqCode) &&
      isTemporaryFixedAssetPurchaseLine({ sourceDescription: source.reqDescription })) ||
    ((matches(source.scOriginalCode) || matches(source.scCurrentCode)) &&
      isTemporaryFixedAssetPurchaseLine({ itemName: source.scName }))
  );
}

async function getFixedAssetLineUnitCounts(
  tx: Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select">,
  line: { id: number; purchaseOrderId: number; quantity: string; receivedQuantity: string | null }
) {
  const receivedQuantity = Number(line.receivedQuantity);
  if (!receivedQuantity) return { required: Number(line.quantity), received: 0 };
  const previous = await getPreviouslyReceivedNonAssetQuantities(tx, line.purchaseOrderId, [line.id]);
  const ordinary = Math.min(previous.get(line.id) ?? 0, receivedQuantity);
  return { required: Number(line.quantity) - ordinary, received: receivedQuantity - ordinary };
}

function listFixedAssetLineArticles(
  tx: Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select">,
  line: { id: number; fixedAssetArticleId: number | null }
) {
  return tx
    .select()
    .from(sapCatalog)
    .where(and(
      or(
        eq(sapCatalog.fixedAssetSourcePurchaseOrderItemId, line.id),
        line.fixedAssetArticleId ? eq(sapCatalog.id, line.fixedAssetArticleId) : undefined
      ),
      eq(sapCatalog.isActive, true)
    ))
    .orderBy(asc(sapCatalog.id));
}

export async function savePurchaseOrderFixedAssetDraftLine(params: {
  purchaseOrderItemId: number;
  isLeasing?: boolean;
  lineObservation?: string | null;
  assetDetails: FixedAssetDetail[];
  createdById?: number | null;
  updatedById?: number | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const line = await assertFixedAssetPurchaseOrderUnlocked(tx, {
      purchaseOrderItemId: params.purchaseOrderItemId,
      receiptTracking: true,
    });
    if (!line) {
      throw new Error("Línea de OC no encontrada");
    }
    const { required: requiredUnits, received } = await getFixedAssetLineUnitCounts(tx, line);
    if (!Number.isSafeInteger(requiredUnits) || requiredUnits <= 0 || params.assetDetails.length !== requiredUnits) {
      throw new Error(`Complete una ficha por cada unidad del activo fijo (cantidad: ${requiredUnits})`);
    }

    const normalizedDetails: FixedAssetDetail[] = normalizeFixedAssetDetails(
      params.assetDetails,
      params.assetDetails.length
    );
    const missingIndex = normalizedDetails.findIndex(
      detail => !detail.serialNumber.trim() || !detail.condition
    );
    if (missingIndex >= 0) {
      throw new Error(
        `Complete serie y condición de la unidad ${missingIndex + 1}`
      );
    }

    const existingArticles = await listFixedAssetLineArticles(tx, line);
    if (existingArticles.length < received) {
      throw new Error("No se encontraron las fichas de todas las unidades ya recibidas");
    }
    if (
      (existingArticles.length >= requiredUnits &&
        existingArticles.slice(received).every(hasDefinitiveFixedAssetCode)) ||
      existingArticles.slice(requiredUnits).some(hasDefinitiveFixedAssetCode) ||
      (existingArticles.length === 0 && line.fixedAssetStatus === "resuelto")
    ) {
      throw new Error("El activo fijo ya fue resuelto por Contabilidad");
    }

    const newTemporaryCodes = await generateTemporaryFixedAssetCodes({
      projectId: line.projectId,
      count: Math.max(normalizedDetails.length - existingArticles.length, 0),
      tx,
    });
    let newTemporaryCodeIndex = 0;
    const articles = [];
    const now = new Date();

    for (let index = 0; index < normalizedDetails.length; index += 1) {
      const detail = normalizedDetails[index];
      const existingArticle = existingArticles[index];
      if (existingArticle && (index < received || hasDefinitiveFixedAssetCode(existingArticle))) {
        // A draft can complete missing siblings, but an already identified unit is immutable.
        normalizedDetails[index] = getFixedAssetDetailFromArticle(existingArticle);
        articles.push(existingArticle);
        continue;
      }
      const temporaryCode =
        existingArticle?.temporaryItemCode ??
        existingArticle?.itemCode ??
        newTemporaryCodes[newTemporaryCodeIndex++];
      if (!temporaryCode) {
        throw new Error("No se pudo generar el código temporal del activo");
      }

      const auditUserId = params.updatedById ?? params.createdById ?? null;
      const articleValues = {
        itemCode: temporaryCode,
        temporaryItemCode: temporaryCode,
        description: normalizeArticleDescription(line.itemName),
        itemGroup: "Activo fijo temporal",
        unit: normalizeUnitValue(line.unit),
        tipoArticulo: 3 as const,
        projectId: line.projectId,
        fixedAssetStatus: "pendiente",
        fixedAssetSourcePurchaseOrderId: line.purchaseOrderId,
        fixedAssetSourcePurchaseOrderItemId: line.id,
        fixedAssetSerialNumber: detail.serialNumber,
        fixedAssetCondition: detail.condition,
        fixedAssetColor: detail.color || null,
        fixedAssetModel: detail.model || null,
        fixedAssetBrand: detail.brand || null,
        fixedAssetChassisSeries: detail.chassisSeries || null,
        fixedAssetMotorSeries: detail.motorSeries || null,
        fixedAssetPlateOrCode: detail.plateOrCode || null,
        fixedAssetIsLeasing: params.isLeasing === true,
        fixedAssetObservation: params.lineObservation?.trim() || null,
        allowsTaxWithholding: true,
        isActive: true,
        updatedAt: now,
      };
      const articleUpdateValues =
        auditUserId !== null
          ? { ...articleValues, updatedById: auditUserId }
          : articleValues;

      const [article] = existingArticle
        ? await tx
            .update(sapCatalog)
            .set(articleUpdateValues)
            .where(eq(sapCatalog.id, existingArticle.id))
            .returning()
        : await tx
            .insert(sapCatalog)
            .values({
              ...articleValues,
              createdById: auditUserId,
              updatedById: auditUserId,
            })
            .returning();
      if (!article) {
        throw new Error("No se pudo crear el artículo temporal");
      }
      articles.push(article);
    }

    const extraArticleIds = existingArticles
      .slice(normalizedDetails.length)
      .filter(article => article.fixedAssetStatus !== "resuelto")
      .map(article => article.id);
    if (extraArticleIds.length > 0) {
      const auditUserId = params.updatedById ?? params.createdById ?? null;
      await tx
        .update(sapCatalog)
        .set(
          auditUserId !== null
            ? { isActive: false, updatedAt: now, updatedById: auditUserId }
            : { isActive: false, updatedAt: now }
        )
        .where(inArray(sapCatalog.id, extraArticleIds));
    }

    const primaryArticle = articles[0];
    if (!primaryArticle) {
      throw new Error("No se pudo crear el artículo temporal");
    }

    const [updatedItem] = await tx
      .update(purchaseOrderItems)
      .set({
        isFixedAsset: true,
        isLeasing: params.isLeasing === true,
        assetDetails: normalizedDetails,
        lineObservation: params.lineObservation?.trim() || null,
        fixedAssetArticleId: primaryArticle.id,
        fixedAssetStatus: "pendiente",
        currentSapItemCode: primaryArticle.itemCode,
        updatedAt: now,
      })
      .where(eq(purchaseOrderItems.id, line.id))
      .returning();

    return { article: primaryArticle, articles, item: updatedItem };
  });
}

export async function resolveFixedAssetArticleCode(params: {
  id: number;
  itemCode: string;
  updatedById?: number | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const nextItemCode = params.itemCode.trim();
  if (!nextItemCode) {
    throw new Error("Ingrese el código real del activo fijo");
  }

  return db.transaction(async tx => {
    const [article] = await tx
      .select()
      .from(sapCatalog)
      .where(eq(sapCatalog.id, params.id))
      .limit(1);
    if (!article) {
      throw new Error("Artículo no encontrado");
    }
    if (article.tipoArticulo !== 3 || !article.temporaryItemCode) {
      throw new Error("El artículo no es un activo fijo temporal");
    }
    if (isProvisionalFixedAssetCode(nextItemCode, article.temporaryItemCode)) {
      throw new Error("Ingrese el código SAP definitivo del activo fijo. El código temporal no es válido.");
    }

    const line = await assertFixedAssetPurchaseOrderUnlocked(tx, {
      purchaseOrderItemId: article.fixedAssetSourcePurchaseOrderItemId,
      fixedAssetArticleId: article.id,
      receiptTracking: true,
    });
    if (line && await isSourcePlaceholderCode(tx, line, nextItemCode)) {
      throw new Error("Ingrese el código SAP definitivo de la unidad. Ese código corresponde al artículo temporal de la requisición.");
    }
    const incorrectPreviousResolution = line && article.fixedAssetStatus === "resuelto" &&
      isProvisionalFixedAssetCode(article.itemCode, article.temporaryItemCode);
    if (!article.isActive || (article.fixedAssetStatus !== "pendiente" && !incorrectPreviousResolution)) {
      throw new Error("Este activo fijo ya no está pendiente de código");
    }

    const siblings = line ? await listFixedAssetLineArticles(tx, line) : [];
    const counts = line ? await getFixedAssetLineUnitCounts(tx, line) : null;
    if (counts && siblings.findIndex(sibling => sibling.id === article.id) < counts.received) {
      throw new Error("Ya se recibió esta unidad del activo fijo");
    }
    await lockSapItemSequenceGroup(tx, `fixed-asset-code:${nextItemCode}`);
    const [duplicate] = await tx
      .select({ id: sapCatalog.id })
      .from(sapCatalog)
      .where(
        and(
          eq(sapCatalog.itemCode, nextItemCode),
          sql`${sapCatalog.id} <> ${article.id}`
        )
      )
      .limit(1);
    if (duplicate) {
      throw new Error("Ya existe un artículo con ese código");
    }

    const [updatedArticle] = await tx
      .update(sapCatalog)
      .set({
        itemCode: nextItemCode,
        fixedAssetStatus: "resuelto",
        updatedAt: new Date(),
        ...(params.updatedById !== undefined && params.updatedById !== null
          ? { updatedById: params.updatedById }
          : {}),
      })
      .where(and(
        eq(sapCatalog.id, article.id),
        eq(sapCatalog.fixedAssetStatus, article.fixedAssetStatus!),
        eq(sapCatalog.itemCode, article.itemCode),
        eq(sapCatalog.isActive, true)
      ))
      .returning();
    if (!updatedArticle) throw new Error("El activo fijo ya no está pendiente de código");

    if (line && counts) {
      const complete = siblings.length >= counts.required && siblings.every((sibling, index) =>
        index < counts.received || sibling.id === article.id || hasDefinitiveFixedAssetCode(sibling)
      );
      await tx
        .update(purchaseOrderItems)
        .set({
          ...(line.fixedAssetArticleId === article.id
            ? { currentSapItemCode: nextItemCode }
            : {}),
          fixedAssetStatus: complete ? "resuelto" : "pendiente",
          updatedAt: new Date(),
        })
        .where(eq(purchaseOrderItems.id, line.id));
    }

    return updatedArticle;
  });
}

export async function updateFixedAssetArticleDetails(params: {
  id: number;
  isLeasing?: boolean;
  observation?: string | null;
  assetDetail: FixedAssetDetail;
  updatedById?: number | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  if (!params.assetDetail.serialNumber.trim()) {
    throw new Error("Ingrese el número de serie del activo");
  }
  if (!params.assetDetail.condition) {
    throw new Error("Seleccione la condición del activo");
  }

  const normalizedDetail: FixedAssetDetail = {
    serialNumber: params.assetDetail.serialNumber.trim(),
    condition: params.assetDetail.condition,
    color: params.assetDetail.color?.trim() || "",
    model: params.assetDetail.model?.trim() || "",
    brand: params.assetDetail.brand?.trim() || "",
    chassisSeries: params.assetDetail.chassisSeries?.trim() || "",
    motorSeries: params.assetDetail.motorSeries?.trim() || "",
    plateOrCode: params.assetDetail.plateOrCode?.trim() || "",
  };
  const observation = params.observation?.trim() || null;
  const isLeasing = params.isLeasing === true;

  return db.transaction(async tx => {
    const [article] = await tx
      .select()
      .from(sapCatalog)
      .where(eq(sapCatalog.id, params.id))
      .limit(1);
    if (!article) {
      throw new Error("Artículo no encontrado");
    }
    if (article.tipoArticulo !== 3) {
      throw new Error("El artículo no es un activo fijo");
    }

    await assertFixedAssetPurchaseOrderUnlocked(tx, {
      purchaseOrderItemId: article.fixedAssetSourcePurchaseOrderItemId,
      fixedAssetArticleId: article.id,
    });

    const [updatedArticle] = await tx
      .update(sapCatalog)
      .set({
        fixedAssetSerialNumber: normalizedDetail.serialNumber,
        fixedAssetCondition: normalizedDetail.condition,
        fixedAssetColor: normalizedDetail.color || null,
        fixedAssetModel: normalizedDetail.model || null,
        fixedAssetBrand: normalizedDetail.brand || null,
        fixedAssetChassisSeries: normalizedDetail.chassisSeries || null,
        fixedAssetMotorSeries: normalizedDetail.motorSeries || null,
        fixedAssetPlateOrCode: normalizedDetail.plateOrCode || null,
        fixedAssetIsLeasing: isLeasing,
        fixedAssetObservation: observation,
        updatedAt: new Date(),
        ...(params.updatedById !== undefined && params.updatedById !== null
          ? { updatedById: params.updatedById }
          : {}),
      })
      .where(eq(sapCatalog.id, article.id))
      .returning();

    if (article.fixedAssetSourcePurchaseOrderItemId) {
      const siblingArticles = await tx
        .select()
        .from(sapCatalog)
        .where(
          and(
            eq(
              sapCatalog.fixedAssetSourcePurchaseOrderItemId,
              article.fixedAssetSourcePurchaseOrderItemId
            ),
            eq(sapCatalog.isActive, true)
          )
        )
        .orderBy(asc(sapCatalog.id));
      await tx
        .update(purchaseOrderItems)
        .set({
          isFixedAsset: true,
          isLeasing,
          assetDetails: siblingArticles.map(getFixedAssetDetailFromArticle),
          lineObservation: observation,
          updatedAt: new Date(),
        })
        .where(
          eq(purchaseOrderItems.id, article.fixedAssetSourcePurchaseOrderItemId)
        );
    } else {
      await tx
        .update(purchaseOrderItems)
        .set({
          isFixedAsset: true,
          isLeasing,
          assetDetails: [normalizedDetail],
          lineObservation: observation,
          updatedAt: new Date(),
        })
        .where(eq(purchaseOrderItems.fixedAssetArticleId, article.id));
    }

    return updatedArticle;
  });
}

const SEARCH_ACCENTED_CHARACTERS = "áàâäãåéèêëíìîïóòôöõúùûüñç";
const SEARCH_UNACCENTED_CHARACTERS = "aaaaaaeeeeiiiiooooouuuunc";

function normalizeSearchInput(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

function getSearchTokens(value: string) {
  return normalizeSearchInput(value).split(" ").filter(Boolean).slice(0, 8);
}

function escapeLikePattern(value: string) {
  return value.replace(/[\\%_]/g, match => `\\${match}`);
}

function containsSearchPattern(value: string) {
  return `%${escapeLikePattern(value)}%`;
}

function prefixSearchPattern(value: string) {
  return `${escapeLikePattern(value)}%`;
}

function normalizedSearchSql(column: any) {
  return sql`translate(lower(coalesce(${column}, '')), ${SEARCH_ACCENTED_CHARACTERS}, ${SEARCH_UNACCENTED_CHARACTERS})`;
}

function normalizedLike(column: any, pattern: string) {
  return sql`${normalizedSearchSql(column)} like ${pattern} escape ${"\\"}`;
}

function buildSearchTokenConditions(search: string, columns: any[]) {
  const tokens = getSearchTokens(search);
  return tokens.map(
    token =>
      or(
        ...columns.map(column =>
          normalizedLike(column, containsSearchPattern(token))
        )
      )!
  );
}

export async function searchSapCatalog(search: string) {
  const db = await getDb();
  if (!db) return [];
  const normalizedSearch = normalizeSearchInput(search);
  if (!normalizedSearch) return [];

  const codeSearch = normalizedSearchSql(sapCatalog.itemCode);
  const descriptionSearch = normalizedSearchSql(sapCatalog.description);
  const partNumberSearch = normalizedSearchSql(sapCatalog.partNumber);

  return db
    .select()
    .from(sapCatalog)
    .where(
      and(
        eq(sapCatalog.isActive, true),
        ...buildSearchTokenConditions(search, [
          sapCatalog.itemCode,
          sapCatalog.description,
          sapCatalog.brand,
          sapCatalog.partNumber,
        ])
      )
    )
    .orderBy(
      sql`case
        when ${codeSearch} = ${normalizedSearch} then 0
        when ${codeSearch} like ${prefixSearchPattern(normalizedSearch)} escape ${"\\"} then 1
        when ${descriptionSearch} = ${normalizedSearch} then 2
        when ${descriptionSearch} like ${prefixSearchPattern(normalizedSearch)} escape ${"\\"} then 3
        when ${partNumberSearch} = ${normalizedSearch} then 4
        when ${partNumberSearch} like ${prefixSearchPattern(normalizedSearch)} escape ${"\\"} then 5
        when ${descriptionSearch} like ${containsSearchPattern(normalizedSearch)} escape ${"\\"} then 6
        else 7
      end`,
      asc(sapCatalog.itemCode)
    )
    .limit(20);
}

export async function listSapCatalog() {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(sapCatalog)
    .where(eq(sapCatalog.isActive, true))
    .orderBy(sapCatalog.itemCode);
}

// ============================================================
// SUPPLIERS
// ============================================================
const SUPPLIER_OPTIONS_TTL_MS = 2 * 60 * 1000;
const SUPPLIER_OPTIONS_MAX_KEYS = 100;
const supplierOptionsCache = new Map<
  string,
  { expiresAt: number; value: Supplier[] }
>();
const supplierOptionsPending = new Map<string, Promise<Supplier[]>>();
let supplierOptionsGeneration = 0;

function invalidateSupplierOptionsCache() {
  supplierOptionsGeneration++;
  supplierOptionsCache.clear();
  supplierOptionsPending.clear();
}

function rememberSupplierOptions(key: string, value: Supplier[]) {
  supplierOptionsCache.delete(key);
  supplierOptionsCache.set(key, {
    value,
    expiresAt: Date.now() + SUPPLIER_OPTIONS_TTL_MS,
  });
  while (supplierOptionsCache.size > SUPPLIER_OPTIONS_MAX_KEYS) {
    const oldestKey = supplierOptionsCache.keys().next().value;
    if (!oldestKey) break;
    supplierOptionsCache.delete(oldestKey);
  }
  return value;
}

export async function getSupplierById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(suppliers)
    .where(eq(suppliers.id, id))
    .limit(1);
  return result[0];
}

export async function listSuppliers() {
  return listSupplierOptions({ limit: 2_000, cacheKey: "legacy-all" });
}

export async function listSupplierOptions(params?: {
  search?: string;
  limit?: number;
  cacheKey?: string;
}): Promise<Supplier[]> {
  const normalizedSearch = normalizeSearchInput(params?.search ?? "");
  const limit = Math.min(Math.max(params?.limit ?? 30, 1), 2_000);
  const cacheKey =
    params?.cacheKey ?? `${normalizedSearch.toLowerCase()}:${limit}`;
  const cached = supplierOptionsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    supplierOptionsCache.delete(cacheKey);
    supplierOptionsCache.set(cacheKey, cached);
    return cached.value;
  }
  const pending = supplierOptionsPending.get(cacheKey);
  if (pending) return pending;

  const generation = supplierOptionsGeneration;
  const load = (async () => {
    const db = await getDb();
    if (!db) return [];
    const supplierCodeSearch = normalizedSearchSql(suppliers.supplierCode);
    const supplierNameSearch = normalizedSearchSql(suppliers.name);
    const conditions = [eq(suppliers.isActive, true)];
    if (normalizedSearch) {
      conditions.push(
        ...buildSearchTokenConditions(params?.search ?? "", [
          suppliers.supplierCode,
          suppliers.name,
          suppliers.rtn,
          suppliers.address,
        ])
      );
    }

    const rows = await db
      .select()
      .from(suppliers)
      .where(and(...conditions))
      .orderBy(
        normalizedSearch
          ? sql`case
              when ${supplierCodeSearch} = ${normalizedSearch} then 0
              when ${supplierCodeSearch} like ${prefixSearchPattern(normalizedSearch)} escape ${"\\"} then 1
              when ${supplierNameSearch} like ${prefixSearchPattern(normalizedSearch)} escape ${"\\"} then 2
              when ${supplierNameSearch} like ${containsSearchPattern(normalizedSearch)} escape ${"\\"} then 3
              else 4
            end`
          : asc(suppliers.name),
        asc(suppliers.name)
      )
      .limit(limit);
    return generation === supplierOptionsGeneration
      ? rememberSupplierOptions(cacheKey, rows)
      : listSupplierOptions(params);
  })();
  supplierOptionsPending.set(cacheKey, load);
  try {
    return await load;
  } finally {
    if (supplierOptionsPending.get(cacheKey) === load) {
      supplierOptionsPending.delete(cacheKey);
    }
  }
}

export async function searchSuppliers(search: string) {
  if (!normalizeSearchInput(search)) return [];
  return listSupplierOptions({ search, limit: 20 });
}

export type SupplierListFilters = {
  search?: string;
  isActive?: boolean;
  page?: number;
  pageSize?: number;
};

function buildSupplierWhere(filters?: SupplierListFilters) {
  const conditions = [];

  if (filters?.search?.trim()) {
    const search = filters.search.trim();
    conditions.push(
      or(
        ilike(suppliers.supplierCode, `%${search}%`),
        ilike(suppliers.name, `%${search}%`),
        ilike(suppliers.email, `%${search}%`),
        ilike(suppliers.rtn, `%${search}%`),
        ilike(suppliers.address, `%${search}%`)
      )!
    );
  }

  if (filters?.isActive !== undefined) {
    conditions.push(eq(suppliers.isActive, filters.isActive));
  }

  return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function listSupplierCatalog(filters?: SupplierListFilters) {
  const db = await getDb();
  const requestedPage = Math.max(filters?.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters?.pageSize ?? 25, 10), 200);

  if (!db) {
    return {
      items: [],
      total: 0,
      page: 1,
      pageSize,
      totalPages: 1,
    };
  }

  const where = buildSupplierWhere(filters);
  const [totalResult] = await db
    .select({ count: count() })
    .from(suppliers)
    .where(where);

  const total = totalResult?.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const supplierCreatedByUsers = alias(users, "supplier_created_by_users");
  const supplierUpdatedByUsers = alias(users, "supplier_updated_by_users");

  const rows = await db
    .select({
      supplier: suppliers,
      createdBy: selectPublicUserColumns(supplierCreatedByUsers),
      updatedBy: selectPublicUserColumns(supplierUpdatedByUsers),
    })
    .from(suppliers)
    .leftJoin(
      supplierCreatedByUsers,
      eq(suppliers.createdById, supplierCreatedByUsers.id)
    )
    .leftJoin(
      supplierUpdatedByUsers,
      eq(suppliers.updatedById, supplierUpdatedByUsers.id)
    )
    .where(where)
    .orderBy(asc(suppliers.name))
    .limit(pageSize)
    .offset(offset);
  const supplierIds = rows.map(row => row.supplier.id);
  const validAccountPaymentSupplierIds = new Set<number>();
  if (supplierIds.length > 0) {
    const certificateRows = await db
      .select({
        supplierId: supplierDocuments.supplierId,
        documentDate: supplierDocuments.documentDate,
        expirationDate: supplierDocuments.expirationDate,
      })
      .from(supplierDocuments)
      .innerJoin(
        supplierDocumentTypes,
        eq(supplierDocuments.documentTypeId, supplierDocumentTypes.id)
      )
      .where(
        and(
          inArray(supplierDocuments.supplierId, supplierIds),
          inArray(supplierDocumentTypes.code, [
            ...SUPPLIER_ACCOUNT_PAYMENT_CERTIFICATE_CODES,
          ])
        )
      );
    const referenceDate = new Date();
    for (const certificate of certificateRows) {
      if (
        getSupplierAccountPaymentCertificateStatus(
          certificate,
          referenceDate
        ) === "vigente"
      ) {
        validAccountPaymentSupplierIds.add(certificate.supplierId);
      }
    }
  }
  const items = rows.map(row => {
    const fiscalProfile = getEffectiveSupplierFiscalProfile({
      certificateStatus: validAccountPaymentSupplierIds.has(row.supplier.id)
        ? "vigente"
        : null,
      allowsTaxWithholding: row.supplier.allowsTaxWithholding,
      subjectToAccountPayments: row.supplier.subjectToAccountPayments,
    });
    return {
      ...row.supplier,
      ...fiscalProfile,
      createdBy: toAuditUser(row.createdBy),
      updatedBy: toAuditUser(row.updatedBy),
    };
  });

  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
  };
}

export async function createSupplier(data: InsertSupplier) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const supplierCode = data.supplierCode.trim();
  const [existingSupplier] = await db
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(eq(suppliers.supplierCode, supplierCode))
    .limit(1);

  if (existingSupplier) {
    throw new Error("Ya existe un proveedor con ese código");
  }

  const now = new Date();
  const [supplier] = await db
    .insert(suppliers)
    .values({
      ...data,
      supplierCode,
      updatedAt: now,
    })
    .returning();

  invalidateSupplierOptionsCache();

  return supplier;
}

export async function updateSupplier(
  id: number,
  data: {
    isActive?: boolean;
    isLocal?: boolean | null;
    name?: string;
    email?: string | null;
    rtn?: string | null;
    address?: string | null;
    allowsTaxWithholding?: boolean;
    subjectToAccountPayments?: boolean;
    updatedById?: number | null;
  }
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [supplier] = await db
    .update(suppliers)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(suppliers.id, id))
    .returning();

  if (!supplier) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Proveedor no encontrado" });
  }

  invalidateSupplierOptionsCache();

  return supplier;
}

async function buildSupplierExcelImportAnalysisFromDb(
  input: SupplierExcelFileInput
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const parsed = parseSupplierExcelWorkbook(input);
  const existingSuppliers = await db
    .select({
      id: suppliers.id,
      supplierCode: suppliers.supplierCode,
      rtn: suppliers.rtn,
      allowsTaxWithholding: suppliers.allowsTaxWithholding,
      subjectToAccountPayments: suppliers.subjectToAccountPayments,
    })
    .from(suppliers);

  return {
    db,
    analysis: buildSupplierExcelImportAnalysis(parsed, existingSuppliers),
  };
}

export async function analyzeSupplierExcelImport(
  input: SupplierExcelFileInput
) {
  const { analysis } = await buildSupplierExcelImportAnalysisFromDb(input);
  return summarizeSupplierExcelImportAnalysis(analysis);
}

export async function importSupplierExcel(
  input: SupplierExcelFileInput,
  options?: { userId?: number | null }
) {
  const { db, analysis } = await buildSupplierExcelImportAnalysisFromDb(input);

  if (analysis.errors.length > 0) {
    throw new Error(
      analysis.errors[0]?.message ?? "El archivo contiene errores"
    );
  }

  const now = new Date();
  const auditUserId = options?.userId ?? null;
  const supplierConflictUpdateSet = {
    name: sql`excluded."name"`,
    email: sql`excluded."email"`,
    rtn: sql`excluded."rtn"`,
    address: sql`excluded."address"`,
    allowsTaxWithholding: sql`excluded."allowsTaxWithholding"`,
    subjectToAccountPayments: sql`excluded."subjectToAccountPayments"`,
    demoBatchKey: sql`excluded."demoBatchKey"`,
    updatedAt: sql`excluded."updatedAt"`,
    ...(auditUserId !== null
      ? { updatedById: sql`excluded."updatedById"` }
      : {}),
  };

  for (const supplierChunk of chunkItems(
    analysis.rows,
    DEMO_IMPORT_BATCH_SIZE
  )) {
    if (supplierChunk.length === 0) continue;

    await db
      .insert(suppliers)
      .values(
        supplierChunk.map(row => ({
          supplierCode: row.supplierCode,
          name: row.name,
          email: row.email,
          rtn: row.rtn,
          address: row.address,
          allowsTaxWithholding: row.allowsTaxWithholding,
          subjectToAccountPayments: row.subjectToAccountPayments,
          isActive: true,
          demoBatchKey: null,
          updatedAt: now,
          createdById: auditUserId,
          updatedById: auditUserId,
        }))
      )
      .onConflictDoUpdate({
        target: suppliers.supplierCode,
        set: supplierConflictUpdateSet,
      });
  }

  invalidateSupplierOptionsCache();

  return {
    ...summarizeSupplierExcelImportAnalysis(analysis),
    inserted: analysis.insertCount,
    updated: analysis.updateCount,
  };
}

export async function listSupplierContacts(params: {
  supplierId: number;
  projectId?: number;
  projectIds?: number[];
  includeInactive?: boolean;
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [eq(supplierContacts.supplierId, params.supplierId)];
  if (params.projectId) {
    conditions.push(eq(supplierContacts.projectId, params.projectId));
  }
  if (params.projectIds) {
    applyProjectScope(
      conditions,
      supplierContacts.projectId,
      params.projectIds
    );
  }
  if (!params.includeInactive) {
    conditions.push(eq(supplierContacts.isActive, true));
  }

  return db
    .select({
      contact: supplierContacts,
      project: projects,
    })
    .from(supplierContacts)
    .leftJoin(projects, eq(supplierContacts.projectId, projects.id))
    .where(and(...conditions))
    .orderBy(
      asc(projects.code),
      desc(supplierContacts.isActive),
      asc(supplierContacts.name)
    );
}

export async function getSupplierContactById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const [contact] = await db
    .select()
    .from(supplierContacts)
    .where(eq(supplierContacts.id, id))
    .limit(1);

  return contact;
}

export async function createSupplierContact(data: InsertSupplierContact) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [contact] = await db.insert(supplierContacts).values(data).returning();

  return contact;
}

export async function updateSupplierContact(
  id: number,
  data: Partial<
    Pick<
      InsertSupplierContact,
      | "projectId"
      | "contactType"
      | "branchName"
      | "name"
      | "phone"
      | "email"
      | "address"
      | "isActive"
    >
  >
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [contact] = await db
    .update(supplierContacts)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(supplierContacts.id, id))
    .returning();

  if (!contact) {
    throw new Error("Contacto no encontrado");
  }

  return contact;
}

export type SupplierDocumentListRow = {
  document: SupplierDocument;
  documentType: SupplierDocumentType;
  attachment: Attachment;
  createdBy: Pick<User, "id" | "name" | "email"> | null;
};

export async function listSupplierDocumentTypes(params?: {
  includeInactive?: boolean;
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [];
  if (!params?.includeInactive) {
    conditions.push(eq(supplierDocumentTypes.isActive, true));
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;
  return db
    .select()
    .from(supplierDocumentTypes)
    .where(where)
    .orderBy(
      desc(supplierDocumentTypes.isActive),
      asc(supplierDocumentTypes.name)
    );
}

export async function getSupplierDocumentTypeById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const [documentType] = await db
    .select()
    .from(supplierDocumentTypes)
    .where(eq(supplierDocumentTypes.id, id))
    .limit(1);

  return documentType;
}

export async function createSupplierDocumentType(
  data: InsertSupplierDocumentType
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [documentType] = await db
    .insert(supplierDocumentTypes)
    .values(data)
    .returning();

  return documentType;
}

export async function updateSupplierDocumentType(
  id: number,
  data: Partial<
    Pick<
      InsertSupplierDocumentType,
      "code" | "name" | "description" | "expirationMode" | "isActive"
    >
  >
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [documentType] = await db
    .update(supplierDocumentTypes)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(supplierDocumentTypes.id, id))
    .returning();

  if (!documentType) {
    throw new Error("Tipo de documento no encontrado");
  }

  return documentType;
}

export async function listSupplierDocuments(supplierId: number) {
  const db = await getDb();
  if (!db) return [] as SupplierDocumentListRow[];

  return db
    .select({
      document: supplierDocuments,
      documentType: supplierDocumentTypes,
      attachment: attachments,
      createdBy: {
        id: users.id,
        name: users.name,
        email: users.email,
      },
    })
    .from(supplierDocuments)
    .innerJoin(
      supplierDocumentTypes,
      eq(supplierDocuments.documentTypeId, supplierDocumentTypes.id)
    )
    .innerJoin(attachments, eq(supplierDocuments.attachmentId, attachments.id))
    .leftJoin(users, eq(supplierDocuments.createdById, users.id))
    .where(eq(supplierDocuments.supplierId, supplierId))
    .orderBy(
      desc(supplierDocuments.documentDate),
      desc(supplierDocuments.createdAt)
    );
}

async function findSupplierAccountPaymentCertificate(
  database: any,
  supplierId: number,
  referenceDate = new Date()
) {
  const rows = await database
    .select({
      id: supplierDocuments.id,
      documentDate: supplierDocuments.documentDate,
      expirationDate: supplierDocuments.expirationDate,
      createdAt: supplierDocuments.createdAt,
    })
    .from(supplierDocuments)
    .innerJoin(
      supplierDocumentTypes,
      eq(supplierDocuments.documentTypeId, supplierDocumentTypes.id)
    )
    .where(
      and(
        eq(supplierDocuments.supplierId, supplierId),
        inArray(supplierDocumentTypes.code, [
          ...SUPPLIER_ACCOUNT_PAYMENT_CERTIFICATE_CODES,
        ])
      )
    )
    .orderBy(
      desc(supplierDocuments.documentDate),
      desc(supplierDocuments.createdAt)
    );

  const certificates = rows.map((document: any) => ({
    id: document.id as number,
    documentDate: document.documentDate as Date,
    expirationDate: (document.expirationDate ?? null) as Date | null,
    status: getSupplierAccountPaymentCertificateStatus(
      {
        documentDate: document.documentDate,
        expirationDate: document.expirationDate,
      },
      referenceDate
    ),
  }));

  return (
    certificates.find((certificate: any) => certificate.status === "vigente") ??
    certificates[0] ??
    null
  );
}

export async function getSupplierAccountPaymentCertificate(
  supplierId: number,
  referenceDate = new Date()
) {
  const db = await getDb();
  if (!db) return null;
  return findSupplierAccountPaymentCertificate(db, supplierId, referenceDate);
}

export async function hasValidSupplierAccountPaymentCertificate(
  supplierId: number,
  referenceDate = new Date()
) {
  const certificate = await getSupplierAccountPaymentCertificate(
    supplierId,
    referenceDate
  );

  return certificate?.status === "vigente";
}

export async function getSupplierDocumentById(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  const [document] = await db
    .select({
      document: supplierDocuments,
      documentType: supplierDocumentTypes,
      attachment: attachments,
      createdBy: {
        id: users.id,
        name: users.name,
        email: users.email,
      },
    })
    .from(supplierDocuments)
    .innerJoin(
      supplierDocumentTypes,
      eq(supplierDocuments.documentTypeId, supplierDocumentTypes.id)
    )
    .innerJoin(attachments, eq(supplierDocuments.attachmentId, attachments.id))
    .leftJoin(users, eq(supplierDocuments.createdById, users.id))
    .where(eq(supplierDocuments.id, id))
    .limit(1);

  return document;
}

export async function createSupplierDocument(data: InsertSupplierDocument) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [document] = await db
    .insert(supplierDocuments)
    .values(data)
    .returning();

  return document;
}

export async function updateSupplierDocument(
  id: number,
  data: Partial<
    Pick<
      InsertSupplierDocument,
      "documentTypeId" | "documentDate" | "expirationDate" | "description"
    >
  >
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const [document] = await db
    .update(supplierDocuments)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(supplierDocuments.id, id))
    .returning();

  if (!document) {
    throw new Error("Documento del proveedor no encontrado");
  }

  return document;
}

export type DemoImportCounters = {
  totalInput: number;
  inserted: number;
  updated: number;
  skipped: number;
};

export type DemoImportResult = {
  batchKey: string;
  projects: DemoImportCounters;
  articles: DemoImportCounters;
  inventoryRows: DemoImportCounters;
  suppliers: DemoImportCounters;
};

export type DemoImportProgressSnapshot = {
  stage: "projects" | "articles" | "inventory" | "suppliers";
  stageLabel: string;
  totalRows: number;
  processedRows: number;
  currentStageTotal: number;
  currentStageProcessed: number;
  percent: number;
};

type DemoImportOptions = {
  onProgress?: (snapshot: DemoImportProgressSnapshot) => void | Promise<void>;
};

const DEMO_IMPORT_BATCH_SIZE = 300;

function createDemoImportCounters(totalInput = 0): DemoImportCounters {
  return {
    totalInput,
    inserted: 0,
    updated: 0,
    skipped: 0,
  };
}

function chunkItems<T>(items: T[], chunkSize: number) {
  const chunks: T[][] = [];

  for (let index = 0; index < items.length; index += chunkSize) {
    chunks.push(items.slice(index, index + chunkSize));
  }

  return chunks;
}

function createProgressReporter(
  totalRows: number,
  onProgress?: DemoImportOptions["onProgress"]
) {
  let processedRows = 0;

  return async ({
    stage,
    stageLabel,
    currentStageProcessed,
    currentStageTotal,
    increment = 0,
  }: {
    stage: DemoImportProgressSnapshot["stage"];
    stageLabel: string;
    currentStageProcessed: number;
    currentStageTotal: number;
    increment?: number;
  }) => {
    processedRows += increment;

    if (!onProgress) return;

    const boundedProcessed = Math.min(processedRows, totalRows);
    const percent =
      totalRows <= 0
        ? 100
        : Math.min(100, Math.round((boundedProcessed / totalRows) * 100));

    await onProgress({
      stage,
      stageLabel,
      totalRows,
      processedRows: boundedProcessed,
      currentStageProcessed,
      currentStageTotal,
      percent,
    });
  };
}

export async function getDemoDataSummary() {
  const db = await getDb();
  if (!db) {
    return {
      projects: 0,
      articles: 0,
      inventoryRows: 0,
      suppliers: 0,
      hasDemoData: false,
    };
  }

  const [projectCount, articleCount, inventoryCount, supplierCount] =
    await Promise.all([
      db
        .select({ count: count() })
        .from(projects)
        .where(isNotNull(projects.demoBatchKey)),
      db
        .select({ count: count() })
        .from(sapCatalog)
        .where(isNotNull(sapCatalog.demoBatchKey)),
      db
        .select({ count: count() })
        .from(inventoryItems)
        .where(isNotNull(inventoryItems.demoBatchKey)),
      db
        .select({ count: count() })
        .from(suppliers)
        .where(isNotNull(suppliers.demoBatchKey)),
    ]);

  const projectsTotal = projectCount[0]?.count ?? 0;
  const articlesTotal = articleCount[0]?.count ?? 0;
  const inventoryTotal = inventoryCount[0]?.count ?? 0;
  const suppliersTotal = supplierCount[0]?.count ?? 0;

  return {
    projects: projectsTotal,
    articles: articlesTotal,
    inventoryRows: inventoryTotal,
    suppliers: suppliersTotal,
    hasDemoData:
      projectsTotal + articlesTotal + inventoryTotal + suppliersTotal > 0,
  };
}

export async function importDemoData(
  payload: ParsedDemoImportPayload,
  importedById: number,
  options?: DemoImportOptions
) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  const batchKey = `demo-${importedById}-${Date.now()}`;
  const projectSummary = createDemoImportCounters(payload.projects.length);
  const inventorySummary = createDemoImportCounters(payload.articles.length);
  const supplierSummary = createDemoImportCounters(payload.suppliers.length);
  const catalogArticles = Array.from(
    new Map(
      payload.articles.map(article => [article.itemCode, article])
    ).values()
  );
  const articleSummary = createDemoImportCounters(catalogArticles.length);
  const importedWarehouses = await ensureWarehouses(
    payload.articles
      .map(article => {
        const code = article.warehouseCode?.trim();
        const name = article.warehouseName?.trim();
        if (code && name) {
          return { code, name } satisfies WarehouseSeedInput;
        }

        const parsedLocation = parseWarehouseLocation(
          article.warehouseLocation
        );
        if (!parsedLocation) return null;

        return {
          code: parsedLocation.code,
          name: parsedLocation.name,
        } satisfies WarehouseSeedInput;
      })
      .filter((warehouse): warehouse is WarehouseSeedInput =>
        Boolean(warehouse)
      )
  );
  const importedWarehouseMap = new Map(
    importedWarehouses.map(warehouse => [
      normalizeWarehouseLocationKey(warehouse.displayName),
      warehouse,
    ])
  );
  const workload = getDemoImportWorkload(payload);
  const reportProgress = createProgressReporter(
    workload.totalRows,
    options?.onProgress
  );

  let projectStageProcessed = 0;
  await reportProgress({
    stage: "projects",
    stageLabel: "Procesando proyectos",
    currentStageProcessed: 0,
    currentStageTotal: payload.projects.length,
  });

  for (const projectChunk of chunkItems(
    payload.projects,
    DEMO_IMPORT_BATCH_SIZE
  )) {
    if (projectChunk.length === 0) continue;

    const projectCodes = projectChunk.map(project => project.code);
    const existingProjects = await db
      .select()
      .from(projects)
      .where(inArray(projects.code, projectCodes));

    const existingProjectMap = new Map(
      existingProjects.map(project => [project.code, project])
    );

    const projectsToPersist: InsertProject[] = [];

    for (const project of projectChunk) {
      const existingProject = existingProjectMap.get(project.code);
      const insertPayload: InsertProject = {
        code: project.code,
        name: project.name,
        description: project.description,
        location: project.location,
        sapProjectCode: project.sapProjectCode,
        status: "activo",
        demoBatchKey: batchKey,
        updatedAt: new Date(),
      };

      if (existingProject && !existingProject.demoBatchKey) {
        projectSummary.skipped += 1;
        continue;
      }

      if (existingProject) {
        projectSummary.updated += 1;
      } else {
        projectSummary.inserted += 1;
      }

      projectsToPersist.push(insertPayload);
    }

    if (projectsToPersist.length > 0) {
      await db
        .insert(projects)
        .values(projectsToPersist)
        .onConflictDoUpdate({
          target: projects.code,
          set: {
            name: sql`excluded."name"`,
            description: sql`excluded."description"`,
            location: sql`excluded."location"`,
            sapProjectCode: sql`excluded."sapProjectCode"`,
            status: sql`excluded."status"`,
            demoBatchKey: sql`excluded."demoBatchKey"`,
            updatedAt: sql`excluded."updatedAt"`,
          },
          where: isNotNull(projects.demoBatchKey),
        });
    }

    projectStageProcessed += projectChunk.length;
    await reportProgress({
      stage: "projects",
      stageLabel: "Procesando proyectos",
      currentStageProcessed: projectStageProcessed,
      currentStageTotal: payload.projects.length,
      increment: projectChunk.length,
    });
  }

  let articleStageProcessed = 0;
  await reportProgress({
    stage: "articles",
    stageLabel: "Actualizando catalogo SAP",
    currentStageProcessed: 0,
    currentStageTotal: catalogArticles.length,
  });

  for (const articleChunk of chunkItems(
    catalogArticles,
    DEMO_IMPORT_BATCH_SIZE
  )) {
    if (articleChunk.length === 0) continue;

    const articleCodes = articleChunk.map(article => article.itemCode);
    const existingCatalog = await db
      .select()
      .from(sapCatalog)
      .where(inArray(sapCatalog.itemCode, articleCodes));

    const existingCatalogMap = new Map(
      existingCatalog.map(article => [article.itemCode, article])
    );

    const articlesToPersist: InsertSapCatalogItem[] = [];

    for (const article of articleChunk) {
      const existingArticle = existingCatalogMap.get(article.itemCode);
      const insertPayload: InsertSapCatalogItem = {
        itemCode: article.itemCode,
        description: normalizeArticleDescription(
          article.fullDescription ?? article.description
        ),
        isActive: true,
        demoBatchKey: batchKey,
        updatedAt: new Date(),
      };

      if (existingArticle && !existingArticle.demoBatchKey) {
        articleSummary.skipped += 1;
        continue;
      }

      if (existingArticle) {
        articleSummary.updated += 1;
      } else {
        articleSummary.inserted += 1;
      }

      articlesToPersist.push(insertPayload);
    }

    if (articlesToPersist.length > 0) {
      await db
        .insert(sapCatalog)
        .values(articlesToPersist)
        .onConflictDoUpdate({
          target: sapCatalog.itemCode,
          set: {
            description: sql`excluded."description"`,
            isActive: sql`excluded."isActive"`,
            demoBatchKey: sql`excluded."demoBatchKey"`,
            updatedAt: sql`excluded."updatedAt"`,
          },
          where: isNotNull(sapCatalog.demoBatchKey),
        });
    }

    articleStageProcessed += articleChunk.length;
    await reportProgress({
      stage: "articles",
      stageLabel: "Actualizando catalogo SAP",
      currentStageProcessed: articleStageProcessed,
      currentStageTotal: catalogArticles.length,
      increment: articleChunk.length,
    });
  }

  let inventoryStageProcessed = 0;
  await reportProgress({
    stage: "inventory",
    stageLabel: "Cargando inventario por almacen",
    currentStageProcessed: 0,
    currentStageTotal: payload.articles.length,
  });

  for (const inventoryChunk of chunkItems(
    payload.articles,
    DEMO_IMPORT_BATCH_SIZE
  )) {
    if (inventoryChunk.length === 0) continue;

    const articleCodes = Array.from(
      new Set(inventoryChunk.map(article => article.itemCode))
    );
    const existingInventory = await db
      .select()
      .from(inventoryItems)
      .where(inArray(inventoryItems.sapItemCode, articleCodes));

    const existingInventoryMap = new Map(
      existingInventory.map(item => [
        `${item.sapItemCode}::${item.warehouseLocation ?? ""}`,
        item,
      ])
    );

    const inventoryToInsert: InsertInventoryItem[] = [];

    for (const article of inventoryChunk) {
      const matchedWarehouse = article.warehouseLocation
        ? importedWarehouseMap.get(
            normalizeWarehouseLocationKey(article.warehouseLocation)
          )
        : undefined;
      const resolvedWarehouseLocation =
        matchedWarehouse?.displayName ?? article.warehouseLocation;
      const inventoryKey = `${article.itemCode}::${resolvedWarehouseLocation ?? ""}`;
      const existingItem = existingInventoryMap.get(inventoryKey);

      if (existingItem && !existingItem.demoBatchKey) {
        inventorySummary.skipped += 1;
        continue;
      }

      if (existingItem) {
        const updateData: Partial<InsertInventoryItem> = {
          name: normalizeArticleDescription(article.description),
          description: normalizeArticleDescription(
            article.fullDescription ?? article.description
          ),
          warehouseId: matchedWarehouse?.id ?? null,
          warehouseLocation: resolvedWarehouseLocation,
          isActive: true,
          demoBatchKey: batchKey,
          updatedAt: new Date(),
        };

        if (article.stock !== undefined) {
          updateData.currentStock = article.stock;
        }

        await db
          .update(inventoryItems)
          .set(updateData)
          .where(eq(inventoryItems.id, existingItem.id));
        inventorySummary.updated += 1;
        continue;
      }

      inventoryToInsert.push({
        sapItemCode: article.itemCode,
        name: normalizeArticleDescription(article.description),
        description: normalizeArticleDescription(
          article.fullDescription ?? article.description
        ),
        currentStock: article.stock ?? "0",
        warehouseId: matchedWarehouse?.id ?? null,
        warehouseLocation: resolvedWarehouseLocation,
        isActive: true,
        demoBatchKey: batchKey,
      });
      inventorySummary.inserted += 1;
    }

    if (inventoryToInsert.length > 0) {
      await db.insert(inventoryItems).values(inventoryToInsert);
    }

    inventoryStageProcessed += inventoryChunk.length;
    await reportProgress({
      stage: "inventory",
      stageLabel: "Cargando inventario por almacen",
      currentStageProcessed: inventoryStageProcessed,
      currentStageTotal: payload.articles.length,
      increment: inventoryChunk.length,
    });
  }

  let supplierStageProcessed = 0;
  await reportProgress({
    stage: "suppliers",
    stageLabel: "Actualizando proveedores",
    currentStageProcessed: 0,
    currentStageTotal: payload.suppliers.length,
  });

  for (const supplierChunk of chunkItems(
    payload.suppliers,
    DEMO_IMPORT_BATCH_SIZE
  )) {
    if (supplierChunk.length === 0) continue;

    const supplierCodes = supplierChunk.map(supplier => supplier.supplierCode);
    const existingSuppliers = await db
      .select()
      .from(suppliers)
      .where(inArray(suppliers.supplierCode, supplierCodes));

    const existingSuppliersMap = new Map(
      existingSuppliers.map(supplier => [supplier.supplierCode, supplier])
    );

    const suppliersToPersist: InsertSupplier[] = [];

    for (const supplier of supplierChunk) {
      const existingSupplier = existingSuppliersMap.get(supplier.supplierCode);
      const insertPayload: InsertSupplier = {
        supplierCode: supplier.supplierCode,
        name: supplier.name,
        isActive: true,
        demoBatchKey: batchKey,
        updatedAt: new Date(),
      };

      if (existingSupplier && !existingSupplier.demoBatchKey) {
        supplierSummary.skipped += 1;
        continue;
      }

      if (existingSupplier) {
        supplierSummary.updated += 1;
      } else {
        supplierSummary.inserted += 1;
      }

      suppliersToPersist.push(insertPayload);
    }

    if (suppliersToPersist.length > 0) {
      await db
        .insert(suppliers)
        .values(suppliersToPersist)
        .onConflictDoUpdate({
          target: suppliers.supplierCode,
          set: {
            name: sql`excluded."name"`,
            demoBatchKey: sql`excluded."demoBatchKey"`,
            updatedAt: sql`excluded."updatedAt"`,
          },
          where: isNotNull(suppliers.demoBatchKey),
        });
    }

    supplierStageProcessed += supplierChunk.length;
    await reportProgress({
      stage: "suppliers",
      stageLabel: "Actualizando proveedores",
      currentStageProcessed: supplierStageProcessed,
      currentStageTotal: payload.suppliers.length,
      increment: supplierChunk.length,
    });
  }

  return {
    batchKey,
    projects: projectSummary,
    articles: articleSummary,
    inventoryRows: inventorySummary,
    suppliers: supplierSummary,
  };
}

export async function clearDemoData() {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  return db.transaction(async tx => {
    const demoProjects = await tx
      .select()
      .from(projects)
      .where(isNotNull(projects.demoBatchKey));

    const projectIds = demoProjects.map(project => project.id);

    if (projectIds.length > 0) {
      await tx
        .delete(userProjectAssignments)
        .where(inArray(userProjectAssignments.projectId, projectIds));

      await tx
        .delete(invitationProjectAssignments)
        .where(inArray(invitationProjectAssignments.projectId, projectIds));

      await tx
        .update(users)
        .set({ assignedProjectId: null })
        .where(inArray(users.assignedProjectId, projectIds));

      await tx
        .update(invitations)
        .set({ assignedProjectId: null })
        .where(inArray(invitations.assignedProjectId, projectIds));
    }

    const deletedProjects = await tx
      .delete(projects)
      .where(isNotNull(projects.demoBatchKey))
      .returning({ id: projects.id });

    const deletedArticles = await tx
      .delete(sapCatalog)
      .where(isNotNull(sapCatalog.demoBatchKey))
      .returning({ id: sapCatalog.id });

    const deletedInventory = await tx
      .delete(inventoryItems)
      .where(isNotNull(inventoryItems.demoBatchKey))
      .returning({ id: inventoryItems.id });

    const deletedSuppliers = await tx
      .delete(suppliers)
      .where(isNotNull(suppliers.demoBatchKey))
      .returning({ id: suppliers.id });

    return {
      projects: deletedProjects.length,
      articles: deletedArticles.length,
      inventoryRows: deletedInventory.length,
      suppliers: deletedSuppliers.length,
    };
  });
}
