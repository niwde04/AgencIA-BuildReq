import {
  check,
  serial,
  pgEnum,
  pgTable,
  text,
  timestamp,
  date,
  varchar,
  decimal,
  boolean,
  integer,
  bigint,
  uuid,
  jsonb,
  index,
  uniqueIndex,
  foreignKey,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type {
  PurchaseCurrency,
  PurchaseOrderTaxBreakdownEntry,
} from "../shared/purchase-orders";
import type { PurchaseOrderSealType } from "../shared/purchase-order-seals";
import type { OrderFinancialClassification } from "../shared/order-financial-classification";
import type { FixedAssetDetail } from "../shared/fixed-assets";
import type { InvoiceDocumentAdjustmentType } from "../shared/invoice-document-adjustments";
import type { QualityRetentionReleaseStatus } from "../shared/quality-retention-releases";
import type {
  TreasuryBatchStatus,
  TreasuryItemStatus,
  TreasuryPaymentKind,
  TreasuryPaymentSourceType,
} from "../shared/treasury";

// ============================================================
// ENUMS
// ============================================================
export const roleEnum = pgEnum("role", ["user", "admin"]);
export const buildreqRoleEnum = pgEnum("buildreq_role", [
  "ingeniero_residente",
  "jefe_bodega_central",
  "administracion_central",
  "administrador_proyecto",
  "bodeguero_proyecto",
  "superintendente",
  "superintendente_aprobador",
  "gerente",
  "contable",
  "financiero",
]);
export const projectStatusEnum = pgEnum("project_status", [
  "activo",
  "inactivo",
  "completado",
]);
export const recipientEnum = pgEnum("recipient", [
  "bodega_central",
  "bodega_proyecto",
  "administrador_proyecto",
  "oficina_central",
  "solicitud_compra",
]);
export const requestTypeEnum = pgEnum("request_type", ["bienes", "servicios"]);
export const requestStatusEnum = pgEnum("request_status", [
  "borrador",
  "pendiente_aprobar",
  "en_espera",
  "en_proceso",
  "parcialmente_atendida",
  "flujo_completado",
  "cerrada",
  "cerrada_incompleta",
  "anulada",
]);
export const requestWorkflowStageEnum = pgEnum("request_workflow_stage", [
  "bodega_proyecto",
  "administrador_proyecto",
  "oficina_central",
  "compra_local",
  "compra_internacional",
  "traslado",
  "recepcion",
  "cerrada",
  "rechazada",
]);
export const approvalStatusEnum = pgEnum("approval_status", [
  "pendiente",
  "aprobada",
  "rechazada",
  "descartada",
  "no_requiere",
]);
export const purchaseUrgencyEnum = pgEnum("purchase_urgency", [
  "urgente",
  "no_urgente",
]);
export const materialRequestTargetTypeEnum = pgEnum(
  "material_request_target_type",
  ["subproyecto", "activo_fijo"]
);
export const flowTypeEnum = pgEnum("flow_type", [
  "compra_directa",
  "despacho_bodega",
  "traslado_proyecto",
  "solicitud_compra",
]);
export const requestItemStatusEnum = pgEnum("request_item_status", [
  "pendiente",
  "parcial",
  "completo",
]);
export const paymentMethodEnum = pgEnum("payment_method", [
  "linea_credito",
  "fondo_proyecto",
  "caja_chica",
  "contado",
]);
export const purchaseTypeEnum = pgEnum("purchase_type", [
  "local",
  "extranjera",
  "compra_directa",
]);
export const sapDocumentTypeEnum = pgEnum("sap_document_type", [
  "entrada_mercancia",
  "salida_inventario",
  "transferencia_inventario",
  "solicitud_compra",
  "orden_compra",
]);
export const supplyFlowStatusEnum = pgEnum("supply_flow_status", [
  "pendiente",
  "en_proceso",
  "completado",
  "cancelado",
]);
export const returnTypeEnum = pgEnum("return_type", [
  "devolucion_bodega_central",
  "devolucion_bodega_proyecto",
  "devolucion_entre_proyectos",
  "devolucion_proveedor",
]);
export const reasonCategoryEnum = pgEnum("reason_category", [
  "material_defectuoso",
  "excedente",
  "error_pedido",
  "cambio_especificacion",
  "otro",
]);
export const returnStatusEnum = pgEnum("return_status", [
  "pendiente",
  "aprobada",
  "en_transito",
  "recibida",
  "rechazada",
]);
export const purchaseRequestStatusEnum = pgEnum("purchase_request_status", [
  "pendiente",
  "en_revision",
  "aprobada",
  "rechazada",
  "parcialmente_convertida",
  "convertida",
  "anulada",
]);
export const purchaseOrderClassificationEnum = pgEnum(
  "purchase_order_classification",
  ["oc", "cd"]
);
export const contractPaymentFrequencyEnum = pgEnum(
  "contract_payment_frequency",
  ["semanal", "quincenal", "mensual", "trimestral", "semestral", "anual"]
);
export const purchaseOrderStatusEnum = pgEnum("purchase_order_status", [
  "borrador",
  "pendiente_aprobacion",
  "aprobada",
  "rechazada",
  "emitida",
  "enviada",
  "parcialmente_recibida",
  "recibida",
  "anulada",
]);
export const documentDeliveryStatusEnum = pgEnum("document_delivery_status", [
  "pendiente",
  "enviado",
  "fallido",
]);
export const salesTaxTypeEnum = pgEnum("sales_tax_type", [
  "base",
  "additional",
]);
export const salesTaxFiscalCategoryEnum = pgEnum("sales_tax_fiscal_category", [
  "exento",
  "exonerado",
  "gravado",
]);
export const transferDestinationTypeEnum = pgEnum("transfer_destination_type", [
  "proyecto",
  "bodega_central",
]);
export const transferRequestStatusEnum = pgEnum("transfer_request_status", [
  "pendiente",
  "aprobada",
  "rechazada",
  "convertida",
  "anulada",
]);
export const transferStatusEnum = pgEnum("transfer_status", [
  "pendiente",
  "confirmado",
  "en_transito",
  "parcialmente_recibido",
  "recibido",
  "cerrado_incompleto",
  "anulado",
]);
export const receiptStatusEnum = pgEnum("receipt_status", [
  "borrador",
  "pendiente",
  "parcial",
  "completa",
  "cierre_incompleto",
  "anulada",
]);
export const warehouseExitStatusEnum = pgEnum("warehouse_exit_status", [
  "borrador",
  "emitida",
  "anulada",
]);
export const receiptSourceTypeEnum = pgEnum("receipt_source_type", [
  "purchase_order",
  "transfer",
]);
export const invoiceStatusEnum = pgEnum("invoice_status", [
  "borrador",
  "revisada",
  "pendiente_contabilizar",
  "rechazada",
  "registrada",
  "anulada",
]);
export const treasuryBatchStatusEnum = pgEnum("treasury_batch_status", [
  "borrador",
  "enviado_depuracion",
  "pendiente_aprobacion",
  "aprobado",
  "enviado_banco",
  "conciliacion",
  "pendiente_contabilizacion",
  "rechazado_contabilidad",
  "cerrado",
  "devuelto",
  "rechazado",
  "anulado",
  "consolidado",
]);
export const treasuryItemStatusEnum = pgEnum("treasury_item_status", [
  "incluida",
  "excluida",
  "aprobada",
  "pagada",
  "rechazada_banco",
  "con_diferencia",
  "contabilizada",
  "revertida",
]);
export const treasuryPaymentKindEnum = pgEnum("treasury_payment_kind", [
  "invoice",
  "purchase_order_advance",
  "quality_retention_release",
]);
export const treasuryPaymentSourceTypeEnum = pgEnum(
  "treasury_payment_source_type",
  ["invoice", "purchase_order_advance", "quality_retention_release"]
);
export const supplierContactTypeEnum = pgEnum("supplier_contact_type", [
  "ventas",
  "compras",
  "cobros",
  "logistica",
  "administracion",
  "otro",
]);
export const invoiceRetentionTypeEnum = pgEnum("invoice_retention_type", [
  "percentage",
  "amount",
]);
export const itemConditionEnum = pgEnum("item_condition", [
  "nuevo",
  "usado_buen_estado",
  "defectuoso",
  "danado",
]);
export const attachmentEntityTypeEnum = pgEnum("attachment_entity_type", [
  "financial_note",
  "material_request",
  "supply_flow",
  "reverse_logistic",
  "purchase_request",
  "purchase_order",
  "transfer_request",
  "transfer",
  "receipt",
  "invoice",
  "purchase_order_advance",
  "quality_retention_release",
  "supplier",
  "treasury_payment_batch",
  "warehouse_exit",
]);
export const attachmentCategoryEnum = pgEnum("attachment_category", [
  "factura",
  "orden_compra",
  "comprobante_entrega",
  "foto_material",
  "documento_proveedor",
  "archivo_bancario",
  "comprobante_pago",
  "comprobante_reversion_pago",
  "supplier_refund",
  "otro",
]);
export const notificationTypeEnum = pgEnum("notification_type", [
  "nueva_solicitud",
  "cambio_estatus",
  "solicitud_compra",
  "orden_compra",
  "traslado",
  "recepcion",
  "devolucion",
  "tesoreria",
  "sistema",
]);
export const sapSyncEntityTypeEnum = pgEnum("sap_sync_entity_type", [
  "supply_flow",
  "reverse_logistic",
  "inventory",
]);
export const sapSyncStatusEnum = pgEnum("sap_sync_status", [
  "success",
  "error",
  "pending",
]);
export const invitationStatusEnum = pgEnum("invitation_status", [
  "pendiente",
  "aceptada",
  "expirada",
  "cancelada",
]);
export const supplierDocumentExpirationModeEnum = pgEnum(
  "supplier_document_expiration_mode",
  ["required", "optional", "none"]
);

// ============================================================
// USERS - Extended with BuildReq roles
// ============================================================
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  phone: varchar("phone", { length: 50 }),
  jobTitle: varchar("jobTitle", { length: 150 }),
  identityNumber: varchar("identityNumber", { length: 50 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: roleEnum("role").default("user").notNull(),
  isActive: boolean("isActive").default(true).notNull(),
  /** BuildReq-specific role for business logic */
  buildreqRole: buildreqRoleEnum("buildreqRole"),
  /** If Ing. Residente, which project they are assigned to */
  assignedProjectId: integer("assignedProjectId"),
  mustChangePassword: boolean("mustChangePassword").default(false).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

// ============================================================
// SYSTEM SETTINGS - server-managed global application switches
// ============================================================
export const systemSettings = pgTable("systemSettings", {
  id: integer("id").primaryKey().default(1),
  purchaseRequestApprovalsEnabled: boolean("purchaseRequestApprovalsEnabled")
    .default(false)
    .notNull(),
  purchaseOrderApprovalsEnabled: boolean("purchaseOrderApprovalsEnabled")
    .default(false)
    .notNull(),
  purchaseOrderApprovalMinimumHnl: decimal("purchaseOrderApprovalMinimumHnl", {
    precision: 18,
    scale: 2,
  }).notNull(),
  purchaseOrderApprovalMinimumUsd: decimal("purchaseOrderApprovalMinimumUsd", {
    precision: 18,
    scale: 2,
  }).notNull(),
  treasuryEnabled: boolean("treasuryEnabled").default(false).notNull(),
  treasuryBatchApprovalsEnabled: boolean("treasuryBatchApprovalsEnabled")
    .default(false)
    .notNull(),
  updatedByUserId: integer("updatedByUserId").references(() => users.id, {
    onDelete: "set null",
  }),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});

export type SystemSettings = typeof systemSettings.$inferSelect;
export type InsertSystemSettings = typeof systemSettings.$inferInsert;

// ============================================================
// PROJECTS - Construction projects (up to 20 active)
// ============================================================
export const projects = pgTable(
  "projects",
  {
    id: serial("id").primaryKey(),
    code: varchar("code", { length: 50 }).notNull().unique(),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    location: varchar("location", { length: 255 }),
    status: projectStatusEnum("status").default("activo").notNull(),
    startDate: timestamp("startDate"),
    endDate: timestamp("endDate"),
    warehouseId: integer("warehouseId").references(() => warehouses.id, {
      onDelete: "set null",
    }),
    useSecondaryFinancialGroup: boolean("useSecondaryFinancialGroup").default(false).notNull(),
    /** SAP B1 project code for future integration */
    sapProjectCode: varchar("sapProjectCode", { length: 50 }),
    demoBatchKey: varchar("demoBatchKey", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    demoBatchIdx: index("proj_demo_batch_idx").on(table.demoBatchKey),
    warehouseIdx: index("proj_warehouse_idx").on(table.warehouseId),
  })
);

export type Project = typeof projects.$inferSelect;
export type InsertProject = typeof projects.$inferInsert;

export const userProjectAssignments = pgTable(
  "userProjectAssignments",
  {
    id: serial("id").primaryKey(),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    userIdx: index("upa_user_idx").on(table.userId),
    projectIdx: index("upa_project_idx").on(table.projectId),
    userProjectUnique: uniqueIndex("upa_user_project_unique").on(
      table.userId,
      table.projectId
    ),
  })
);

export type UserProjectAssignment = typeof userProjectAssignments.$inferSelect;
export type InsertUserProjectAssignment =
  typeof userProjectAssignments.$inferInsert;

// ============================================================
// PROJECT SUBPROJECTS - Informational child phases/work fronts
// ============================================================
export const projectSubprojects = pgTable(
  "projectSubprojects",
  {
    id: serial("id").primaryKey(),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id, {
        onDelete: "cascade",
      }),
    code: varchar("code", { length: 50 }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    startDate: timestamp("startDate"),
    endDate: timestamp("endDate"),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    projectIdx: index("psp_project_idx").on(table.projectId),
    activeIdx: index("psp_active_idx").on(table.isActive),
    projectCodeUnique: uniqueIndex("psp_project_code_unique").on(
      table.projectId,
      table.code
    ),
  })
);

export type ProjectSubproject = typeof projectSubprojects.$inferSelect;
export type InsertProjectSubproject = typeof projectSubprojects.$inferInsert;

// ============================================================
// MATERIAL REQUESTS - Main request header
// ============================================================
export const materialRequests = pgTable(
  "materialRequests",
  {
    id: serial("id").primaryKey(),
    /** Auto-generated request number: REQ-PROJECT-00000001 */
    requestNumber: varchar("requestNumber", { length: 64 }).notNull().unique(),
    projectId: integer("projectId").notNull(),
    requestedById: integer("requestedById").notNull(),
    /** Who receives: bodega_central, administrador_proyecto, or solicitud_compra */
    recipient: recipientEnum("recipient").default("bodega_proyecto").notNull(),
    requestType: requestTypeEnum("requestType").default("bienes").notNull(),
    status: requestStatusEnum("status").default("en_espera").notNull(),
    workflowStage: requestWorkflowStageEnum("workflowStage")
      .default("bodega_proyecto")
      .notNull(),
    approvalStatus: approvalStatusEnum("approvalStatus")
      .default("no_requiere")
      .notNull(),
    rejectionReason: text("rejectionReason"),
    approvedById: integer("approvedById"),
    approvedAt: timestamp("approvedAt"),
    /** Urgent vs standard procurement planning */
    purchaseUrgency: purchaseUrgencyEnum("purchaseUrgency")
      .default("no_urgente")
      .notNull(),
    /** Requested date by which the requisition is needed */
    neededBy: timestamp("neededBy"),
    notes: text("notes"),
    /** Which supply flow was assigned */
    assignedFlow: flowTypeEnum("assignedFlow"),
    /** User who processed/assigned the flow */
    processedById: integer("processedById"),
    processedAt: timestamp("processedAt"),
    closedAt: timestamp("closedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    projectIdx: index("mr_project_idx").on(table.projectId),
    statusIdx: index("mr_status_idx").on(table.status),
    requestedByIdx: index("mr_requested_by_idx").on(table.requestedById),
    createdPageIdx: index("mr_created_page_idx").on(
      table.createdAt.desc(),
      table.id.desc()
    ),
  })
);

export type MaterialRequest = typeof materialRequests.$inferSelect;
export type InsertMaterialRequest = typeof materialRequests.$inferInsert;

// ============================================================
// REQUEST ITEMS - Line items for each material request
// ============================================================
export const requestItems = pgTable(
  "requestItems",
  {
    id: serial("id").primaryKey(),
    requestId: integer("requestId").notNull(),
    /** Free-text item name as entered by Ing. Residente */
    itemName: varchar("itemName", { length: 500 }).notNull(),
    quantity: decimal("quantity", { precision: 12, scale: 2 }).notNull(),
    unit: varchar("unit", { length: 50 }),
    /** Per-item authorization by Project Administrator before SAP/flow */
    approvalStatus: approvalStatusEnum("approvalStatus")
      .default("no_requiere")
      .notNull(),
    approvedById: integer("approvedById"),
    approvedAt: timestamp("approvedAt"),
    rejectionReason: text("rejectionReason"),
    /** SAP item code - filled by Jefe de Bodega when translating */
    sapItemCode: varchar("sapItemCode", { length: 50 }),
    /** SAP item description after translation */
    sapItemDescription: varchar("sapItemDescription", { length: 500 }),
    targetType: materialRequestTargetTypeEnum("targetType"),
    subProjectId: integer("subProjectId").references(
      () => projectSubprojects.id,
      {
        onDelete: "set null",
      }
    ),
    fixedAssetSapItemCode: varchar("fixedAssetSapItemCode", { length: 50 }),
    fixedAssetName: varchar("fixedAssetName", { length: 500 }),
    /** Which supply flow was assigned to this specific item */
    assignedFlow: flowTypeEnum("assignedFlow"),
    /** Warehouse selected as the source when the item is queued for inventory exit */
    warehouseId: integer("warehouseId").references(() => warehouses.id, {
      onDelete: "set null",
    }),
    /** Quantity actually delivered/fulfilled */
    deliveredQuantity: decimal("deliveredQuantity", {
      precision: 12,
      scale: 2,
    }),
    dispatchedQuantity: decimal("dispatchedQuantity", {
      precision: 12,
      scale: 2,
    }),
    committedQuantity: decimal("committedQuantity", {
      precision: 12,
      scale: 2,
    }),
    projectStock: decimal("projectStock", { precision: 12, scale: 2 }),
    sapStock: decimal("sapStock", { precision: 12, scale: 2 }),
    warehouseExitNote: text("warehouseExitNote"),
    status: requestItemStatusEnum("status").default("pendiente").notNull(),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    requestIdx: index("ri_request_idx").on(table.requestId),
    subProjectIdx: index("ri_subproject_idx").on(table.subProjectId),
    fixedAssetIdx: index("ri_fixed_asset_idx").on(table.fixedAssetSapItemCode),
    warehouseIdx: index("ri_warehouse_idx").on(table.warehouseId),
  })
);

export type RequestItem = typeof requestItems.$inferSelect;
export type InsertRequestItem = typeof requestItems.$inferInsert;

// ============================================================
// SUPPLY FLOW RECORDS - Tracks which flow path was executed
// ============================================================
export const supplyFlowRecords = pgTable(
  "supplyFlowRecords",
  {
    id: serial("id").primaryKey(),
    requestId: integer("requestId").notNull(),
    /** Link to specific request item for item-level flow assignment */
    requestItemId: integer("requestItemId"),
    flowType: flowTypeEnum("flowType").notNull(),

    // --- Flow 1: Compra directa ---
    paymentMethod: paymentMethodEnum("paymentMethod"),
    supplierId: integer("supplierId"),

    // --- Flow 2: Despacho bodega ---
    sourceWarehouse: varchar("sourceWarehouse", { length: 100 }),

    // --- Flow 3: Traslado entre proyectos ---
    sourceProjectId: integer("sourceProjectId"),
    destinationProjectId: integer("destinationProjectId"),

    // --- Flow 4: Solicitud de compra ---
    purchaseType: purchaseTypeEnum("purchaseType"),
    purchaseOrderNumber: varchar("purchaseOrderNumber", { length: 64 }),

    // --- SAP Integration fields ---
    sapDocumentType: sapDocumentTypeEnum("sapDocumentType"),
    sapDocumentNumber: varchar("sapDocumentNumber", { length: 64 }),
    sapSynced: boolean("sapSynced").default(false).notNull(),
    sapSyncedAt: timestamp("sapSyncedAt"),
    sapSyncError: text("sapSyncError"),

    status: supplyFlowStatusEnum("status").default("pendiente").notNull(),
    processedById: integer("processedById"),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    requestIdx: index("sfr_request_idx").on(table.requestId),
    flowTypeIdx: index("sfr_flow_type_idx").on(table.flowType),
    statusIdx: index("sfr_status_idx").on(table.status),
    createdPageIdx: index("sfr_created_page_idx").on(
      table.createdAt.desc(),
      table.id.desc()
    ),
  })
);

export type SupplyFlowRecord = typeof supplyFlowRecords.$inferSelect;
export type InsertSupplyFlowRecord = typeof supplyFlowRecords.$inferInsert;

// ============================================================
// PURCHASE REQUESTS - Formal purchase request module
// ============================================================
export const purchaseRequests = pgTable(
  "purchaseRequests",
  {
    id: serial("id").primaryKey(),
    requestNumber: varchar("requestNumber", { length: 64 }).notNull().unique(),
    materialRequestId: integer("materialRequestId"),
    sourcePurchaseOrderId: integer("sourcePurchaseOrderId"),
    projectId: integer("projectId").notNull(),
    createdById: integer("createdById").notNull(),
    purchaseType: purchaseTypeEnum("purchaseType").notNull(),
    status: purchaseRequestStatusEnum("status").default("pendiente").notNull(),
    approvalStatus: approvalStatusEnum("approvalStatus"),
    neededBy: timestamp("neededBy"),
    sapDocumentNumber: varchar("sapDocumentNumber", { length: 64 }),
    printDestination: varchar("printDestination", { length: 500 }),
    notes: text("notes"),
    rejectionReason: text("rejectionReason"),
    printedDocumentName: varchar("printedDocumentName", { length: 255 }),
    printedDocumentMimeType: varchar("printedDocumentMimeType", {
      length: 100,
    }),
    printedDocumentContent: text("printedDocumentContent"),
    printedAt: timestamp("printedAt"),
    quoteAttachmentId: integer("quoteAttachmentId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    projectIdx: index("pr_project_idx").on(table.projectId),
    materialRequestIdx: index("pr_material_request_idx").on(
      table.materialRequestId
    ),
    sourcePurchaseOrderIdx: index("pr_source_purchase_order_idx").on(
      table.sourcePurchaseOrderId
    ),
    statusIdx: index("pr_status_idx").on(table.status),
    createdPageIdx: index("pr_created_page_idx").on(
      table.createdAt.desc(),
      table.id.desc()
    ),
  })
);

export type PurchaseRequest = typeof purchaseRequests.$inferSelect;
export type InsertPurchaseRequest = typeof purchaseRequests.$inferInsert;

export const purchaseRequestItems = pgTable(
  "purchaseRequestItems",
  {
    id: serial("id").primaryKey(),
    purchaseRequestId: integer("purchaseRequestId").notNull(),
    materialRequestItemId: integer("materialRequestItemId"),
    sourcePurchaseOrderItemId: integer("sourcePurchaseOrderItemId"),
    originalSapItemCode: varchar("originalSapItemCode", { length: 50 }),
    currentSapItemCode: varchar("currentSapItemCode", { length: 50 }),
    itemName: varchar("itemName", { length: 500 }).notNull(),
    quantity: decimal("quantity", { precision: 12, scale: 2 }).notNull(),
    convertedQuantity: decimal("convertedQuantity", { precision: 12, scale: 2 })
      .default("0.00")
      .notNull(),
    approvalStatus: approvalStatusEnum("approvalStatus")
      .default("no_requiere")
      .notNull(),
    approvedById: integer("approvedById"),
    approvedAt: timestamp("approvedAt"),
    rejectionReason: text("rejectionReason"),
    receivedQuantity: decimal("receivedQuantity", { precision: 12, scale: 2 }),
    unit: varchar("unit", { length: 50 }),
    unitPrice: decimal("unitPrice", { precision: 12, scale: 2 })
      .default("0.00")
      .notNull(),
    brand: varchar("brand", { length: 255 }),
    costResponsible: varchar("costResponsible", { length: 255 }),
    targetType: materialRequestTargetTypeEnum("targetType"),
    subProjectId: integer("subProjectId").references(
      () => projectSubprojects.id,
      {
        onDelete: "set null",
      }
    ),
    fixedAssetSapItemCode: varchar("fixedAssetSapItemCode", { length: 50 }),
    fixedAssetName: varchar("fixedAssetName", { length: 500 }),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    purchaseRequestIdx: index("pri_purchase_request_idx").on(
      table.purchaseRequestId
    ),
    approvalStatusIdx: index("pri_approval_status_idx").on(
      table.approvalStatus
    ),
    subProjectIdx: index("pri_subproject_idx").on(table.subProjectId),
    fixedAssetIdx: index("pri_fixed_asset_idx").on(table.fixedAssetSapItemCode),
  })
);

export type PurchaseRequestItem = typeof purchaseRequestItems.$inferSelect;
export type InsertPurchaseRequestItem =
  typeof purchaseRequestItems.$inferInsert;

// ============================================================
// PURCHASE ORDERS - Formal order module
// ============================================================
export const purchaseOrders = pgTable(
  "purchaseOrders",
  {
    id: serial("id").primaryKey(),
    orderNumber: varchar("orderNumber", { length: 64 }).notNull().unique(),
    purchaseRequestId: integer("purchaseRequestId"),
    projectId: integer("projectId").notNull(),
    classification: purchaseOrderClassificationEnum("classification")
      .default("oc")
      .notNull(),
    purchaseType: purchaseTypeEnum("purchaseType"),
    currency: varchar("currency", { length: 3 })
      .$type<PurchaseCurrency>()
      .default("HNL")
      .notNull(),
    pricesIncludeTax: boolean("pricesIncludeTax").default(false).notNull(),
    exchangeRate: decimal("exchangeRate", { precision: 18, scale: 8 }),
    exchangeRateDate: date("exchangeRateDate", { mode: "date" }),
    paymentMethod: paymentMethodEnum("paymentMethod"),
    supplierId: integer("supplierId"),
    supplierEmail: varchar("supplierEmail", { length: 320 }),
    supplierContactId: integer("supplierContactId").references(
      () => supplierContacts.id,
      { onDelete: "set null" }
    ),
    salesAdvisorName: varchar("salesAdvisorName", { length: 255 }),
    salesAdvisorPhone: varchar("salesAdvisorPhone", { length: 80 }),
    salesAdvisorEmail: varchar("salesAdvisorEmail", { length: 320 }),
    status: purchaseOrderStatusEnum("status").default("borrador").notNull(),
    approvalStatus: approvalStatusEnum("approvalStatus"),
    neededBy: timestamp("neededBy"),
    sapDocumentNumber: varchar("sapDocumentNumber", { length: 64 }),
    notes: text("notes"),
    printedDocumentName: varchar("printedDocumentName", { length: 255 }),
    printedDocumentMimeType: varchar("printedDocumentMimeType", {
      length: 100,
    }),
    printedDocumentContent: text("printedDocumentContent"),
    printedAt: timestamp("printedAt"),
    issuedAt: timestamp("issuedAt"),
    emailStatus: documentDeliveryStatusEnum("emailStatus")
      .default("pendiente")
      .notNull(),
    emailedAt: timestamp("emailedAt"),
    emailError: text("emailError"),
    appliesContract: boolean("appliesContract").default(false).notNull(),
    contractPaymentFrequency: contractPaymentFrequencyEnum(
      "contractPaymentFrequency"
    ),
    contractFirstPaymentDate: timestamp("contractFirstPaymentDate"),
    contractEndDate: timestamp("contractEndDate"),
    contractExpiryNotifiedAt: timestamp("contractExpiryNotifiedAt"),
    createdById: integer("createdById").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    purchaseRequestIdx: index("po_purchase_request_idx").on(
      table.purchaseRequestId
    ),
    projectIdx: index("po_project_idx").on(table.projectId),
    supplierContactIdx: index("po_supplier_contact_idx").on(
      table.supplierContactId
    ),
    statusIdx: index("po_status_idx").on(table.status),
    createdPageIdx: index("po_created_page_idx").on(
      table.createdAt.desc(),
      table.id.desc()
    ),
    issuedAtIdx: index("po_issued_at_idx")
      .on(table.issuedAt)
      .where(sql`${table.issuedAt} is not null`),
    currencyCheck: check(
      "po_currency_check",
      sql`${table.currency} in ('HNL', 'USD')`
    ),
    exchangeRateCheck: check(
      "po_exchange_rate_check",
      sql`(
        (${table.currency} = 'HNL' and ${table.exchangeRate} is null and ${table.exchangeRateDate} is null)
        or
        (${table.currency} = 'USD' and ${table.exchangeRate} > 0 and ${table.exchangeRateDate} is not null)
      )`
    ),
  })
);

export type PurchaseOrder = typeof purchaseOrders.$inferSelect;
export type InsertPurchaseOrder = typeof purchaseOrders.$inferInsert;

// ============================================================
// PROCUREMENT APPROVAL HISTORY - Append-only SC/OC decisions
// ============================================================
export const procurementApprovalHistory = pgTable(
  "procurementApprovalHistory",
  {
    id: serial("id").primaryKey(),
    documentType: varchar("documentType", { length: 32 })
      .$type<"purchase_request" | "purchase_order">()
      .notNull(),
    documentId: integer("documentId").notNull(),
    action: varchar("action", { length: 50 }).notNull(),
    previousStatus: approvalStatusEnum("previousStatus"),
    newStatus: approvalStatusEnum("newStatus"),
    actorUserId: integer("actorUserId").notNull(),
    actorName: varchar("actorName", { length: 255 }).notNull(),
    actorRole: varchar("actorRole", { length: 80 }).notNull(),
    comment: text("comment"),
    amount: decimal("amount", { precision: 18, scale: 2 }),
    currency: varchar("currency", { length: 3 }).$type<PurchaseCurrency>(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    documentDateIdx: index("proc_approval_document_date_idx").on(
      table.documentType,
      table.documentId,
      table.createdAt
    ),
    actorIdx: index("proc_approval_actor_idx").on(table.actorUserId),
    documentTypeCheck: check(
      "proc_approval_document_type_check",
      sql`${table.documentType} in ('purchase_request', 'purchase_order')`
    ),
    currencyCheck: check(
      "proc_approval_currency_check",
      sql`${table.currency} is null or ${table.currency} in ('HNL', 'USD')`
    ),
  })
);

export type ProcurementApprovalHistory =
  typeof procurementApprovalHistory.$inferSelect;
export type InsertProcurementApprovalHistory =
  typeof procurementApprovalHistory.$inferInsert;

// ============================================================
// PURCHASE ORDER DIGITAL SEALS - Immutable official PDF identity
// ============================================================
export const purchaseOrderDigitalSeals = pgTable(
  "purchaseOrderDigitalSeals",
  {
    id: serial("id").primaryKey(),
    purchaseOrderId: integer("purchaseOrderId")
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: "restrict" }),
    approvalHistoryId: integer("approvalHistoryId").references(
      () => procurementApprovalHistory.id,
      { onDelete: "restrict" }
    ),
    sealType: varchar("sealType", { length: 40 })
      .$type<PurchaseOrderSealType>()
      .notNull(),
    signerUserId: integer("signerUserId").references(() => users.id, {
      onDelete: "restrict",
    }),
    signerName: varchar("signerName", { length: 255 }).notNull(),
    signerRole: varchar("signerRole", { length: 80 }).notNull(),
    totalAmount: decimal("totalAmount", { precision: 18, scale: 2 }).notNull(),
    currency: varchar("currency", { length: 3 })
      .$type<PurchaseCurrency>()
      .notNull(),
    signedAt: timestamp("signedAt").notNull(),
    sealedAt: timestamp("sealedAt").defaultNow().notNull(),
    verificationTokenHash: varchar("verificationTokenHash", {
      length: 64,
    }).notNull(),
    verificationCode: varchar("verificationCode", { length: 20 }).notNull(),
    payloadHash: varchar("payloadHash", { length: 64 }).notNull(),
    officialPdfHash: varchar("officialPdfHash", { length: 64 }).notNull(),
    invalidatedAt: timestamp("invalidatedAt"),
    invalidatedByUserId: integer("invalidatedByUserId").references(
      () => users.id,
      { onDelete: "restrict" }
    ),
    invalidationReason: text("invalidationReason"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    purchaseOrderUnique: uniqueIndex("po_digital_seal_order_uidx").on(
      table.purchaseOrderId
    ),
    tokenHashUnique: uniqueIndex("po_digital_seal_token_hash_uidx").on(
      table.verificationTokenHash
    ),
    verificationCodeUnique: uniqueIndex(
      "po_digital_seal_verification_code_uidx"
    ).on(table.verificationCode),
    approvalHistoryIdx: index("po_digital_seal_approval_history_idx").on(
      table.approvalHistoryId
    ),
    signerUserIdx: index("po_digital_seal_signer_user_idx").on(
      table.signerUserId
    ),
    invalidatedByUserIdx: index("po_digital_seal_invalidated_by_idx").on(
      table.invalidatedByUserId
    ),
    sealTypeCheck: check(
      "po_digital_seal_type_check",
      sql`${table.sealType} in ('approval', 'issued_without_approval')`
    ),
    currencyCheck: check(
      "po_digital_seal_currency_check",
      sql`${table.currency} in ('HNL', 'USD')`
    ),
    tokenHashCheck: check(
      "po_digital_seal_token_hash_check",
      sql`${table.verificationTokenHash} ~ '^[0-9a-f]{64}$'`
    ),
    payloadHashCheck: check(
      "po_digital_seal_payload_hash_check",
      sql`${table.payloadHash} ~ '^[0-9a-f]{64}$'`
    ),
    pdfHashCheck: check(
      "po_digital_seal_pdf_hash_check",
      sql`${table.officialPdfHash} ~ '^[0-9a-f]{64}$'`
    ),
  })
);

export type PurchaseOrderDigitalSeal =
  typeof purchaseOrderDigitalSeals.$inferSelect;
export type InsertPurchaseOrderDigitalSeal =
  typeof purchaseOrderDigitalSeals.$inferInsert;

export const purchaseOrderAuditLogs = pgTable(
  "purchaseOrderAuditLogs",
  {
    id: serial("id").primaryKey(),
    purchaseOrderId: integer("purchaseOrderId").notNull(),
    purchaseOrderItemId: integer("purchaseOrderItemId"),
    action: varchar("action", { length: 80 }).notNull(),
    field: varchar("field", { length: 100 }).notNull(),
    oldValue: text("oldValue"),
    newValue: text("newValue"),
    changedById: integer("changedById").notNull(),
    note: text("note"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    purchaseOrderIdx: index("po_audit_order_idx").on(table.purchaseOrderId),
    purchaseOrderItemIdx: index("po_audit_item_idx").on(
      table.purchaseOrderItemId
    ),
    changedByIdx: index("po_audit_changed_by_idx").on(table.changedById),
  })
);

export type PurchaseOrderAuditLog = typeof purchaseOrderAuditLogs.$inferSelect;
export type InsertPurchaseOrderAuditLog =
  typeof purchaseOrderAuditLogs.$inferInsert;

export const purchaseOrderItems = pgTable(
  "purchaseOrderItems",
  {
    id: serial("id").primaryKey(),
    financialClassification: jsonb("financialClassification").$type<OrderFinancialClassification>(),
    purchaseOrderId: integer("purchaseOrderId").notNull(),
    purchaseRequestItemId: integer("purchaseRequestItemId"),
    materialRequestItemId: integer("materialRequestItemId"),
    originalSapItemCode: varchar("originalSapItemCode", { length: 50 }),
    currentSapItemCode: varchar("currentSapItemCode", { length: 50 }),
    itemName: varchar("itemName", { length: 500 }).notNull(),
    quantity: decimal("quantity", { precision: 12, scale: 2 }).notNull(),
    receivedQuantity: decimal("receivedQuantity", { precision: 12, scale: 2 }),
    unit: varchar("unit", { length: 50 }),
    unitPrice: decimal("unitPrice", { precision: 16, scale: 8 })
      .default("0.00000000")
      .notNull(),
    subtotal: decimal("subtotal", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    purchaseQuantity: decimal("purchaseQuantity", {
      precision: 12,
      scale: 4,
    }),
    purchaseUnit: varchar("purchaseUnit", { length: 50 }),
    purchaseUnitPrice: decimal("purchaseUnitPrice", {
      precision: 14,
      scale: 4,
    }),
    unitConversionFactor: decimal("unitConversionFactor", {
      precision: 14,
      scale: 6,
    }),
    taxCode: varchar("taxCode", { length: 50 }).default("exe").notNull(),
    additionalTaxCodes: jsonb("additionalTaxCodes")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    taxBreakdown: jsonb("taxBreakdown")
      .$type<PurchaseOrderTaxBreakdownEntry[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    isFixedAsset: boolean("isFixedAsset").default(false).notNull(),
    isLeasing: boolean("isLeasing").default(false).notNull(),
    assetDetails: jsonb("assetDetails")
      .$type<FixedAssetDetail[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    lineObservation: text("lineObservation"),
    fixedAssetArticleId: integer("fixedAssetArticleId"),
    fixedAssetStatus: varchar("fixedAssetStatus", { length: 20 }),
    receiptClosed: boolean("receiptClosed").default(false).notNull(),
    receiptClosedAt: timestamp("receiptClosedAt"),
    receiptClosedById: integer("receiptClosedById"),
    receiptCloseNote: text("receiptCloseNote"),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    purchaseOrderIdx: index("poi_purchase_order_idx").on(table.purchaseOrderId),
    fixedAssetStatusIdx: index("poi_fixed_asset_status_idx").on(
      table.fixedAssetStatus
    ),
  })
);

export type PurchaseOrderItem = typeof purchaseOrderItems.$inferSelect;
export type InsertPurchaseOrderItem = typeof purchaseOrderItems.$inferInsert;

// ============================================================
// PURCHASE ORDER ADVANCES
// ============================================================
export const purchaseOrderAdvances = pgTable(
  "purchaseOrderAdvances",
  {
    id: serial("id").primaryKey(),
    advanceNumber: varchar("advanceNumber", { length: 64 }).notNull().unique(),
    purchaseOrderId: integer("purchaseOrderId")
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: "restrict" }),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    supplierId: integer("supplierId")
      .notNull()
      .references(() => suppliers.id, { onDelete: "restrict" }),
    currency: varchar("currency", { length: 3 })
      .$type<PurchaseCurrency>()
      .notNull(),
    requestedAmount: decimal("requestedAmount", {
      precision: 14,
      scale: 4,
    }).notNull(),
    applicationMode: varchar("applicationMode", { length: 20 }).$type<"direct" | "contractual" | "legacy_manual">().default("direct").notNull(),
    requestedPercentage: decimal("requestedPercentage", { precision: 5, scale: 2 }),
    amortizationMode: varchar("amortizationMode", { length: 20 }).$type<"percentage" | "amount">(),
    amortizationValue: decimal("amortizationValue", { precision: 14, scale: 4 }),
    amortizationBase: varchar("amortizationBase", { length: 20 }).$type<"subtotal" | "total">(),
    requestedPaymentDate: date("requestedPaymentDate", {
      mode: "date",
    }).notNull(),
    notes: text("notes"),
    createdById: integer("createdById")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    cancelledById: integer("cancelledById").references(() => users.id, {
      onDelete: "set null",
    }),
    cancelledAt: timestamp("cancelledAt"),
    cancellationReason: text("cancellationReason"),
    reversalHoldId: integer("reversalHoldId").references(
      (): AnyPgColumn => treasuryPaymentReversals.id,
      { onDelete: "restrict" }
    ),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    purchaseOrderIdx: index("po_advance_purchase_order_idx").on(
      table.purchaseOrderId
    ),
    purchaseOrderStateIdx: index("po_advance_purchase_order_state_idx").on(
      table.purchaseOrderId,
      table.cancelledAt
    ),
    projectIdx: index("po_advance_project_idx").on(table.projectId),
    supplierIdx: index("po_advance_supplier_idx").on(table.supplierId),
    reversalHoldIdx: index("po_advance_reversal_hold_idx")
      .on(table.reversalHoldId)
      .where(sql`${table.reversalHoldId} is not null`),
    createdIdx: index("po_advance_created_idx").on(
      table.createdAt.desc(),
      table.id.desc()
    ),
    currencyCheck: check(
      "po_advance_currency_check",
      sql`${table.currency} in ('HNL', 'USD')`
    ),
    treatmentCheck: check("po_advance_treatment_check", sql`(${table.applicationMode} in ('direct','legacy_manual') and ${table.amortizationMode} is null and ${table.amortizationValue} is null and ${table.amortizationBase} is null) or (${table.applicationMode} = 'contractual' and ${table.amortizationMode} is not null and ${table.amortizationMode} in ('percentage','amount') and ${table.amortizationValue} is not null and ${table.amortizationValue} > 0 and ${table.amortizationBase} is not null and ${table.amortizationBase} in ('subtotal','total') and (${table.amortizationMode} <> 'percentage' or ${table.amortizationValue} <= 100))`),
    amountCheck: check(
      "po_advance_amount_check",
      sql`${table.requestedAmount} > 0`
    ),
    cancellationCheck: check(
      "po_advance_cancellation_check",
      sql`(
        (${table.cancelledAt} is null and ${table.cancelledById} is null and ${table.cancellationReason} is null)
        or
        (${table.cancelledAt} is not null and ${table.cancelledById} is not null and length(btrim(${table.cancellationReason})) >= 5)
      )`
    ),
  })
);

export type PurchaseOrderAdvance = typeof purchaseOrderAdvances.$inferSelect;
export type InsertPurchaseOrderAdvance =
  typeof purchaseOrderAdvances.$inferInsert;

// ============================================================
// TRANSFER REQUESTS / TRANSFERS
// ============================================================
export const transferRequests = pgTable(
  "transferRequests",
  {
    id: serial("id").primaryKey(),
    requestNumber: varchar("requestNumber", { length: 64 }).notNull().unique(),
    materialRequestId: integer("materialRequestId"),
    projectId: integer("projectId").notNull(),
    destinationType: transferDestinationTypeEnum("destinationType").notNull(),
    destinationProjectId: integer("destinationProjectId"),
    destinationWarehouseId: integer("destinationWarehouseId").references(
      () => warehouses.id,
      { onDelete: "set null" }
    ),
    reverseLogisticId: integer("reverseLogisticId"),
    createdById: integer("createdById").notNull(),
    status: transferRequestStatusEnum("status").default("pendiente").notNull(),
    neededBy: timestamp("neededBy"),
    notes: text("notes"),
    rejectionReason: text("rejectionReason"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    projectIdx: index("tr_project_idx").on(table.projectId),
    materialRequestIdx: index("tr_material_request_idx").on(
      table.materialRequestId
    ),
    reverseLogisticIdx: index("tr_reverse_logistic_idx").on(
      table.reverseLogisticId
    ),
    destinationWarehouseIdx: index("tr_destination_warehouse_idx").on(
      table.destinationWarehouseId
    ),
    statusIdx: index("tr_status_idx").on(table.status),
    createdPageIdx: index("tr_created_page_idx").on(
      table.createdAt.desc(),
      table.id.desc()
    ),
  })
);

export type TransferRequest = typeof transferRequests.$inferSelect;
export type InsertTransferRequest = typeof transferRequests.$inferInsert;

export const transferRequestItems = pgTable(
  "transferRequestItems",
  {
    id: serial("id").primaryKey(),
    transferRequestId: integer("transferRequestId").notNull(),
    materialRequestItemId: integer("materialRequestItemId"),
    sourceProjectId: integer("sourceProjectId"),
    sourceWarehouseId: integer("sourceWarehouseId").references(
      () => warehouses.id,
      {
        onDelete: "set null",
      }
    ),
    sourceStorageLocation: varchar("sourceStorageLocation", { length: 255 }),
    itemName: varchar("itemName", { length: 500 }).notNull(),
    sapItemCode: varchar("sapItemCode", { length: 50 }),
    quantity: decimal("quantity", { precision: 12, scale: 2 }).notNull(),
    receivedQuantity: decimal("receivedQuantity", { precision: 12, scale: 2 }),
    returnedToOriginQuantity: decimal("returnedToOriginQuantity", {
      precision: 12,
      scale: 2,
    })
      .default("0")
      .notNull(),
    receiptClosed: boolean("receiptClosed").default(false).notNull(),
    receiptClosedAt: timestamp("receiptClosedAt"),
    receiptClosedById: integer("receiptClosedById"),
    receiptCloseReason: varchar("receiptCloseReason", { length: 120 }),
    receiptCloseNote: text("receiptCloseNote"),
    unit: varchar("unit", { length: 50 }),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    transferRequestIdx: index("tri_transfer_request_idx").on(
      table.transferRequestId
    ),
    sourceProjectIdx: index("tri_source_project_idx").on(table.sourceProjectId),
    sourceWarehouseIdx: index("tri_source_warehouse_idx").on(
      table.sourceWarehouseId
    ),
  })
);

export type TransferRequestItem = typeof transferRequestItems.$inferSelect;
export type InsertTransferRequestItem =
  typeof transferRequestItems.$inferInsert;

export const transfers = pgTable(
  "transfers",
  {
    id: serial("id").primaryKey(),
    transferNumber: varchar("transferNumber", { length: 64 })
      .notNull()
      .unique(),
    transferRequestId: integer("transferRequestId").notNull(),
    status: transferStatusEnum("status").default("pendiente").notNull(),
    remissionGuideNumber: varchar("remissionGuideNumber", { length: 64 }),
    sapCorrelative: varchar("sapCorrelative", { length: 80 }),
    preparedByName: varchar("preparedByName", { length: 160 }),
    deliveredToName: varchar("deliveredToName", { length: 160 }),
    confirmedById: integer("confirmedById"),
    confirmedAt: timestamp("confirmedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    transferRequestIdx: index("tf_transfer_request_idx").on(
      table.transferRequestId
    ),
    statusIdx: index("tf_status_idx").on(table.status),
    createdPageIdx: index("tf_created_page_idx").on(
      table.createdAt.desc(),
      table.id.desc()
    ),
  })
);

export type Transfer = typeof transfers.$inferSelect;
export type InsertTransfer = typeof transfers.$inferInsert;

export const remissionGuides = pgTable(
  "remissionGuides",
  {
    id: serial("id").primaryKey(),
    guideNumber: varchar("guideNumber", { length: 64 }).notNull().unique(),
    transferId: integer("transferId").notNull(),
    sapCorrelative: varchar("sapCorrelative", { length: 80 }).notNull(),
    documentName: varchar("documentName", { length: 255 }),
    documentMimeType: varchar("documentMimeType", { length: 100 }),
    documentContent: text("documentContent"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    transferIdx: index("rg_transfer_idx").on(table.transferId),
  })
);

export type RemissionGuide = typeof remissionGuides.$inferSelect;
export type InsertRemissionGuide = typeof remissionGuides.$inferInsert;

// ============================================================
// RECEIPTS
// ============================================================
export const receipts = pgTable(
  "receipts",
  {
    id: serial("id").primaryKey(),
    receiptNumber: varchar("receiptNumber", { length: 64 }).notNull().unique(),
    sourceType: receiptSourceTypeEnum("sourceType").notNull(),
    sourceId: integer("sourceId").notNull(),
    projectId: integer("projectId"),
    currency: varchar("currency", { length: 3 })
      .$type<PurchaseCurrency>()
      .default("HNL")
      .notNull(),
    pricesIncludeTax: boolean("pricesIncludeTax").default(false).notNull(),
    exchangeRate: decimal("exchangeRate", { precision: 18, scale: 8 }),
    exchangeRateDate: date("exchangeRateDate", { mode: "date" }),
    receivedById: integer("receivedById").notNull(),
    status: receiptStatusEnum("status").default("pendiente").notNull(),
    isFiscalDocument: boolean("isFiscalDocument").default(false).notNull(),
    cai: varchar("cai", { length: 100 }),
    invoiceNumber: varchar("invoiceNumber", { length: 100 }),
    documentRangeStart: varchar("documentRangeStart", { length: 100 }),
    documentRangeEnd: varchar("documentRangeEnd", { length: 100 }),
    documentDate: timestamp("documentDate"),
    documentDueDate: timestamp("documentDueDate"),
    postingDate: timestamp("postingDate").defaultNow().notNull(),
    receiptDate: timestamp("receiptDate").defaultNow().notNull(),
    emissionDeadline: timestamp("emissionDeadline"),
    notes: text("notes"),
    voidedAt: timestamp("voidedAt"),
    voidedById: integer("voidedById"),
    voidReason: text("voidReason"),
    replacementReceiptId: integer("replacementReceiptId"),
    correctsReceiptId: integer("correctsReceiptId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    sourceIdx: index("rec_source_idx").on(table.sourceType, table.sourceId),
    draftSourceIdx: index("rec_draft_source_idx").on(
      table.sourceType,
      table.sourceId,
      table.projectId,
      table.status
    ),
    projectIdx: index("rec_project_idx").on(table.projectId),
    statusIdx: index("rec_status_idx").on(table.status),
    createdPageIdx: index("rec_created_page_idx").on(
      table.createdAt.desc(),
      table.id.desc()
    ),
    currencyCheck: check(
      "receipt_currency_check",
      sql`${table.currency} in ('HNL', 'USD')`
    ),
    exchangeRateCheck: check(
      "receipt_exchange_rate_check",
      sql`(
        (${table.currency} = 'HNL' and ${table.exchangeRate} is null and ${table.exchangeRateDate} is null)
        or
        (${table.currency} = 'USD' and ${table.exchangeRate} > 0 and ${table.exchangeRateDate} is not null)
      )`
    ),
  })
);

export type Receipt = typeof receipts.$inferSelect;
export type InsertReceipt = typeof receipts.$inferInsert;

export const receiptItems = pgTable(
  "receiptItems",
  {
    id: serial("id").primaryKey(),
    financialClassification: jsonb("financialClassification").$type<OrderFinancialClassification>(),
    receiptId: integer("receiptId").notNull(),
    sourceItemId: integer("sourceItemId"),
    sapItemCode: varchar("sapItemCode", { length: 50 }),
    requestedItemName: varchar("requestedItemName", { length: 500 }),
    requestedSapItemCode: varchar("requestedSapItemCode", { length: 50 }),
    requestedBrand: varchar("requestedBrand", { length: 120 }),
    requestedPartNumber: varchar("requestedPartNumber", { length: 120 }),
    receivedArticleId: integer("receivedArticleId").references(
      () => sapCatalog.id,
      { onDelete: "set null" }
    ),
    receivedBrand: varchar("receivedBrand", { length: 120 }),
    receivedPartNumber: varchar("receivedPartNumber", { length: 120 }),
    isSubstitution: boolean("isSubstitution").default(false).notNull(),
    warehouseId: integer("warehouseId").references(() => warehouses.id, {
      onDelete: "set null",
    }),
    storageLocation: varchar("storageLocation", { length: 255 }),
    itemName: varchar("itemName", { length: 500 }).notNull(),
    quantityExpected: decimal("quantityExpected", {
      precision: 12,
      scale: 2,
    }).notNull(),
    quantityReceived: decimal("quantityReceived", {
      precision: 12,
      scale: 2,
    }).notNull(),
    unit: varchar("unit", { length: 50 }),
    unitPrice: decimal("unitPrice", { precision: 16, scale: 8 })
      .default("0.00000000")
      .notNull(),
    taxCode: varchar("taxCode", { length: 50 }).default("exe").notNull(),
    additionalTaxCodes: jsonb("additionalTaxCodes")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    taxBreakdown: jsonb("taxBreakdown")
      .$type<PurchaseOrderTaxBreakdownEntry[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    subtotal: decimal("subtotal", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    taxAmount: decimal("taxAmount", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    total: decimal("total", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    targetType: materialRequestTargetTypeEnum("targetType"),
    subProjectId: integer("subProjectId").references(
      () => projectSubprojects.id,
      {
        onDelete: "set null",
      }
    ),
    fixedAssetSapItemCode: varchar("fixedAssetSapItemCode", { length: 50 }),
    fixedAssetName: varchar("fixedAssetName", { length: 500 }),
    isFixedAsset: boolean("isFixedAsset").default(false).notNull(),
    isLeasing: boolean("isLeasing").default(false).notNull(),
    assetDetails: jsonb("assetDetails")
      .$type<FixedAssetDetail[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    receiptIdx: index("reci_receipt_idx").on(table.receiptId),
    sapItemIdx: index("reci_sap_item_idx").on(table.sapItemCode),
    receivedArticleIdx: index("reci_received_article_idx").on(
      table.receivedArticleId
    ),
    warehouseIdx: index("reci_warehouse_idx").on(table.warehouseId),
    subProjectIdx: index("reci_subproject_idx").on(table.subProjectId),
    fixedAssetIdx: index("reci_fixed_asset_idx").on(
      table.fixedAssetSapItemCode
    ),
  })
);

export type ReceiptItem = typeof receiptItems.$inferSelect;
export type InsertReceiptItem = typeof receiptItems.$inferInsert;

export const receiptOtherCharges = pgTable(
  "receiptOtherCharges",
  {
    id: serial("id").primaryKey(),
    receiptId: integer("receiptId").notNull(),
    concept: varchar("concept", { length: 255 }).notNull(),
    amount: decimal("amount", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    receiptIdx: index("recoc_receipt_idx").on(table.receiptId),
  })
);

export type ReceiptOtherCharge = typeof receiptOtherCharges.$inferSelect;
export type InsertReceiptOtherCharge = typeof receiptOtherCharges.$inferInsert;

// ============================================================
// INVOICES
// ============================================================
export const invoices = pgTable(
  "invoices",
  {
    id: serial("id").primaryKey(),
    invoiceDocumentNumber: varchar("invoiceDocumentNumber", {
      length: 64,
    })
      .notNull()
      .unique(),
    receiptId: integer("receiptId").notNull().unique(),
    purchaseOrderId: integer("purchaseOrderId").notNull(),
    projectId: integer("projectId").notNull(),
    supplierId: integer("supplierId"),
    currency: varchar("currency", { length: 3 })
      .$type<PurchaseCurrency>()
      .default("HNL")
      .notNull(),
    pricesIncludeTax: boolean("pricesIncludeTax").default(false).notNull(),
    exchangeRate: decimal("exchangeRate", { precision: 18, scale: 8 }),
    exchangeRateDate: date("exchangeRateDate", { mode: "date" }),
    status: invoiceStatusEnum("status").default("borrador").notNull(),
    isFiscalDocument: boolean("isFiscalDocument").default(false).notNull(),
    cai: varchar("cai", { length: 100 }),
    invoiceNumber: varchar("invoiceNumber", { length: 100 }),
    documentRangeStart: varchar("documentRangeStart", { length: 100 }),
    documentRangeEnd: varchar("documentRangeEnd", { length: 100 }),
    documentDate: timestamp("documentDate"),
    documentDueDate: timestamp("documentDueDate"),
    postingDate: timestamp("postingDate").notNull(),
    receiptDate: timestamp("receiptDate").notNull(),
    emissionDeadline: timestamp("emissionDeadline").notNull(),
    retentionReceiptNumber: varchar("retentionReceiptNumber", { length: 100 }),
    retentionCai: varchar("retentionCai", { length: 100 }),
    retentionDocumentRangeStart: varchar("retentionDocumentRangeStart", {
      length: 100,
    }),
    retentionDocumentRangeEnd: varchar("retentionDocumentRangeEnd", {
      length: 100,
    }),
    retentionEmissionDeadline: timestamp("retentionEmissionDeadline"),
    retentionDocumentDate: timestamp("retentionDocumentDate"),
    hasOceExemption: boolean("hasOceExemption").default(false).notNull(),
    oceNumber: varchar("oceNumber", { length: 100 }),
    oceResolutionNumber: varchar("oceResolutionNumber", { length: 100 }),
    oceResolutionDate: timestamp("oceResolutionDate"),
    oceExemptAmount: decimal("oceExemptAmount", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    oceExemptAmount15: decimal("oceExemptAmount15", {
      precision: 14,
      scale: 4,
    }),
    oceExemptAmount18: decimal("oceExemptAmount18", {
      precision: 14,
      scale: 4,
    }),
    dmcForeignSection: varchar("dmcForeignSection", { length: 20 }).$type<
      "fyduca" | "importacion"
    >(),
    dmcForeignIdentification: varchar("dmcForeignIdentification", {
      length: 100,
    }),
    dmcFyducaNumber: varchar("dmcFyducaNumber", { length: 100 }),
    dmcDuaNumber: varchar("dmcDuaNumber", { length: 100 }),
    dmcImportOutsideCentralAmerica: boolean("dmcImportOutsideCentralAmerica"),
    notes: text("notes"),
    subtotal: decimal("subtotal", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    taxAmount: decimal("taxAmount", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    total: decimal("total", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    retentionTotal: decimal("retentionTotal", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    otherRetentionTotal: decimal("otherRetentionTotal", {
      precision: 14,
      scale: 4,
    })
      .default("0.0000")
      .notNull(),
    documentDiscountTotal: decimal("documentDiscountTotal", {
      precision: 14,
      scale: 4,
    })
      .default("0.0000")
      .notNull(),
    creditNoteTotal: decimal("creditNoteTotal", { precision: 14, scale: 4 }).default("0.0000").notNull(),
    debitNoteTotal: decimal("debitNoteTotal", { precision: 14, scale: 4 }).default("0.0000").notNull(),
    netPayable: decimal("netPayable", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    reviewedById: integer("reviewedById"),
    reviewedAt: timestamp("reviewedAt"),
    submittedForAccountingAt: timestamp("submittedForAccountingAt"),
    submittedForAccountingById: integer("submittedForAccountingById"),
    accountedById: integer("accountedById"),
    accountedAt: timestamp("accountedAt"),
    accountingComment: text("accountingComment"),
    rejectionComment: text("rejectionComment"),
    rejectedById: integer("rejectedById"),
    rejectedAt: timestamp("rejectedAt"),
    voidedAt: timestamp("voidedAt"),
    voidedById: integer("voidedById"),
    voidReason: text("voidReason"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    receiptIdx: uniqueIndex("inv_receipt_idx").on(table.receiptId),
    purchaseOrderIdx: index("inv_purchase_order_idx").on(table.purchaseOrderId),
    projectIdx: index("invoice_project_idx").on(table.projectId),
    supplierIdx: index("inv_supplier_idx").on(table.supplierId),
    statusIdx: index("invoice_status_idx").on(table.status),
    createdPageIdx: index("inv_created_page_idx").on(
      table.createdAt.desc(),
      table.id.desc()
    ),
    currencyCheck: check(
      "invoice_currency_check",
      sql`${table.currency} in ('HNL', 'USD')`
    ),
    exchangeRateCheck: check(
      "invoice_exchange_rate_check",
      sql`(
        (${table.currency} = 'HNL' and ${table.exchangeRate} is null and ${table.exchangeRateDate} is null)
        or
        (${table.currency} = 'USD' and ${table.exchangeRate} > 0 and ${table.exchangeRateDate} is not null)
      )`
    ),
    dmcForeignSectionCheck: check(
      "invoice_dmc_foreign_section_check",
      sql`${table.dmcForeignSection} is null or ${table.dmcForeignSection} in ('fyduca', 'importacion')`
    ),
    oceSplitAmountsCheck: check(
      "invoice_oce_split_amounts_check",
      sql`(
        (${table.oceExemptAmount15} is null or ${table.oceExemptAmount15} >= 0)
        and
        (${table.oceExemptAmount18} is null or ${table.oceExemptAmount18} >= 0)
      )`
    ),
  })
);

export type Invoice = typeof invoices.$inferSelect;
export type InsertInvoice = typeof invoices.$inferInsert;

export const purchaseOrderAdvanceApplications = pgTable(
  "purchaseOrderAdvanceApplications",
  {
    id: serial("id").primaryKey(),
    purchaseOrderAdvanceId: integer("purchaseOrderAdvanceId")
      .notNull()
      .references(() => purchaseOrderAdvances.id, { onDelete: "restrict" }),
    invoiceId: integer("invoiceId")
      .notNull()
      .references(() => invoices.id, { onDelete: "restrict" }),
    amount: decimal("amount", { precision: 14, scale: 4 }).notNull(),
    applicationMode: varchar("applicationMode", { length: 20 }).$type<"direct" | "contractual" | "legacy_manual">().default("direct").notNull(),
    invoiceDocumentAdjustmentId: integer("invoiceDocumentAdjustmentId").references(() => invoiceDocumentAdjustments.id, { onDelete: "restrict" }),
    appliedById: integer("appliedById")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    appliedAt: timestamp("appliedAt").defaultNow().notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    advanceIdx: index("po_advance_application_advance_idx").on(
      table.purchaseOrderAdvanceId
    ),
    invoiceIdx: index("po_advance_application_invoice_idx").on(table.invoiceId),
    advanceInvoiceUnique: uniqueIndex(
      "po_advance_application_advance_invoice_unique"
    ).on(table.purchaseOrderAdvanceId, table.invoiceId),
    treatmentCheck: check("po_advance_application_treatment_check", sql`(${table.applicationMode} = 'direct' and ${table.invoiceDocumentAdjustmentId} is null) or (${table.applicationMode} in ('contractual','legacy_manual') and ${table.invoiceDocumentAdjustmentId} is not null)`),
    amountCheck: check(
      "po_advance_application_amount_check",
      sql`${table.amount} > 0`
    ),
  })
);

export type PurchaseOrderAdvanceApplication =
  typeof purchaseOrderAdvanceApplications.$inferSelect;
export type InsertPurchaseOrderAdvanceApplication =
  typeof purchaseOrderAdvanceApplications.$inferInsert;

// ============================================================
// TREASURY - Supplier payment batches and partial payments
// ============================================================
export const treasuryApproverAssignments = pgTable(
  "treasuryApproverAssignments",
  {
    id: serial("id").primaryKey(),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    isActive: boolean("isActive").default(true).notNull(),
    assignedById: integer("assignedById").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    userUnique: uniqueIndex("treasury_approver_user_unique").on(table.userId),
    activeIdx: index("treasury_approver_active_idx").on(table.isActive),
  })
);

export type TreasuryApproverAssignment =
  typeof treasuryApproverAssignments.$inferSelect;
export type InsertTreasuryApproverAssignment =
  typeof treasuryApproverAssignments.$inferInsert;

export const treasuryPaymentBatches = pgTable(
  "treasuryPaymentBatches",
  {
    id: serial("id").primaryKey(),
    batchNumber: varchar("batchNumber", { length: 64 }).notNull().unique(),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    currency: varchar("currency", { length: 3 })
      .$type<PurchaseCurrency>()
      .notNull(),
    requestedPaymentDate: date("requestedPaymentDate", {
      mode: "date",
    }).notNull(),
    paymentKind: treasuryPaymentKindEnum("paymentKind")
      .$type<TreasuryPaymentKind>()
      .default("invoice")
      .notNull(),
    status: treasuryBatchStatusEnum("status")
      .$type<TreasuryBatchStatus>()
      .default("borrador")
      .notNull(),
    consolidatedIntoBatchId: integer("consolidatedIntoBatchId"),
    consolidatedById: integer("consolidatedById").references(() => users.id, {
      onDelete: "set null",
    }),
    consolidatedAt: timestamp("consolidatedAt"),
    version: integer("version").default(1).notNull(),
    notes: text("notes"),
    createdById: integer("createdById")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    submittedById: integer("submittedById").references(() => users.id, {
      onDelete: "set null",
    }),
    submittedAt: timestamp("submittedAt"),
    purifiedById: integer("purifiedById").references(() => users.id, {
      onDelete: "set null",
    }),
    purifiedAt: timestamp("purifiedAt"),
    approvedById: integer("approvedById").references(() => users.id, {
      onDelete: "set null",
    }),
    approvedAt: timestamp("approvedAt"),
    approvalBypassed: boolean("approvalBypassed").default(false).notNull(),
    exportedById: integer("exportedById").references(() => users.id, {
      onDelete: "set null",
    }),
    exportedAt: timestamp("exportedAt"),
    reconciledById: integer("reconciledById").references(() => users.id, {
      onDelete: "set null",
    }),
    reconciledAt: timestamp("reconciledAt"),
    accountedById: integer("accountedById").references(() => users.id, {
      onDelete: "set null",
    }),
    accountedAt: timestamp("accountedAt"),
    returnedById: integer("returnedById").references(() => users.id, {
      onDelete: "set null",
    }),
    returnedAt: timestamp("returnedAt"),
    returnReason: text("returnReason"),
    cancelledById: integer("cancelledById").references(() => users.id, {
      onDelete: "set null",
    }),
    cancelledAt: timestamp("cancelledAt"),
    cancellationReason: text("cancellationReason"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    projectIdx: index("treasury_batch_project_idx").on(table.projectId),
    statusIdx: index("treasury_batch_status_idx").on(table.status),
    consolidatedIntoIdx: index("treasury_batch_consolidated_into_idx").on(
      table.consolidatedIntoBatchId
    ),
    createdIdx: index("treasury_batch_created_idx").on(
      table.createdAt.desc(),
      table.id.desc()
    ),
    currencyCheck: check(
      "treasury_batch_currency_check",
      sql`${table.currency} in ('HNL', 'USD')`
    ),
    versionCheck: check(
      "treasury_batch_version_check",
      sql`${table.version} > 0`
    ),
  })
);

export type TreasuryPaymentBatch = typeof treasuryPaymentBatches.$inferSelect;
export type InsertTreasuryPaymentBatch =
  typeof treasuryPaymentBatches.$inferInsert;

export const treasuryPaymentItems = pgTable(
  "treasuryPaymentItems",
  {
    id: serial("id").primaryKey(),
    batchId: integer("batchId")
      .notNull()
      .references(() => treasuryPaymentBatches.id, { onDelete: "cascade" }),
    sourceType: treasuryPaymentSourceTypeEnum("sourceType")
      .$type<TreasuryPaymentSourceType>()
      .default("invoice")
      .notNull(),
    invoiceId: integer("invoiceId").references(() => invoices.id, {
      onDelete: "restrict",
    }),
    purchaseOrderAdvanceId: integer("purchaseOrderAdvanceId").references(
      () => purchaseOrderAdvances.id,
      { onDelete: "restrict" }
    ),
    qualityRetentionReleaseId: integer("qualityRetentionReleaseId"),
    supplierId: integer("supplierId").references(() => suppliers.id, {
      onDelete: "set null",
    }),
    supplierCode: varchar("supplierCode", { length: 50 }).notNull(),
    supplierName: varchar("supplierName", { length: 500 }).notNull(),
    invoiceDocumentNumber: varchar("invoiceDocumentNumber", {
      length: 64,
    }).notNull(),
    invoiceNumber: varchar("invoiceNumber", { length: 100 }),
    currency: varchar("currency", { length: 3 })
      .$type<PurchaseCurrency>()
      .notNull(),
    supplierCreditApplied: decimal("supplierCreditApplied", { precision: 14, scale: 4 }).notNull().default("0"),
    cashAfterSupplierCredit: decimal("cashAfterSupplierCredit", { precision: 14, scale: 2 }),
    invoiceNetPayable: decimal("invoiceNetPayable", {
      precision: 14,
      scale: 4,
    }).notNull(),
    previousPaidAmount: decimal("previousPaidAmount", {
      precision: 14,
      scale: 4,
    })
      .default("0.0000")
      .notNull(),
    appliedAdvanceAmount: decimal("appliedAdvanceAmount", {
      precision: 14,
      scale: 4,
    })
      .default("0.0000")
      .notNull(),
    requestedAmount: decimal("requestedAmount", {
      precision: 14,
      scale: 4,
    }).notNull(),
    contractualAmortizationAmount: decimal("contractualAmortizationAmount", { precision: 14, scale: 4 }).default("0").notNull(),
    approvedAmount: decimal("approvedAmount", { precision: 14, scale: 4 }),
    bankPaidAmount: decimal("bankPaidAmount", { precision: 14, scale: 4 }),
    status: treasuryItemStatusEnum("status")
      .$type<TreasuryItemStatus>()
      .default("incluida")
      .notNull(),
    activeReservation: boolean("activeReservation").default(true).notNull(),
    bankPaidDate: date("bankPaidDate", { mode: "date" }),
    bankReference: varchar("bankReference", { length: 255 }),
    bankComment: text("bankComment"),
    exclusionReason: text("exclusionReason"),
    excludedById: integer("excludedById").references(() => users.id, {
      onDelete: "set null",
    }),
    excludedAt: timestamp("excludedAt"),
    differenceResolutionComment: text("differenceResolutionComment"),
    accountingComment: text("accountingComment"),
    accountedById: integer("accountedById").references(() => users.id, {
      onDelete: "set null",
    }),
    accountedAt: timestamp("accountedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    batchIdx: index("treasury_item_batch_idx").on(table.batchId),
    invoiceIdx: index("treasury_item_invoice_idx").on(table.invoiceId),
    advanceIdx: index("treasury_item_advance_idx").on(
      table.purchaseOrderAdvanceId
    ),
    qualityReleaseIdx: index("treasury_item_quality_release_idx").on(
      table.qualityRetentionReleaseId
    ),
    statusIdx: index("treasury_item_status_idx").on(table.status),
    batchInvoiceUnique: uniqueIndex("treasury_item_batch_invoice_unique").on(
      table.batchId,
      table.invoiceId
    ),
    batchAdvanceUnique: uniqueIndex("treasury_item_batch_advance_unique").on(
      table.batchId,
      table.purchaseOrderAdvanceId
    ),
    batchQualityReleaseUnique: uniqueIndex(
      "treasury_item_batch_quality_release_unique"
    ).on(table.batchId, table.qualityRetentionReleaseId),
    activeInvoiceUnique: uniqueIndex("treasury_item_active_invoice_unique")
      .on(table.invoiceId)
      .where(
        sql`${table.activeReservation} = true and ${table.sourceType} = 'invoice'`
      ),
    activeAdvanceUnique: uniqueIndex("treasury_item_active_advance_unique")
      .on(table.purchaseOrderAdvanceId)
      .where(
        sql`${table.activeReservation} = true and ${table.sourceType} = 'purchase_order_advance'`
      ),
    activeQualityReleaseUnique: uniqueIndex(
      "treasury_item_active_quality_release_unique"
    )
      .on(table.qualityRetentionReleaseId)
      .where(
        sql`${table.activeReservation} = true and ${table.sourceType} = 'quality_retention_release'`
      ),
    currencyCheck: check(
      "treasury_item_currency_check",
      sql`${table.currency} in ('HNL', 'USD')`
    ),
    amountCheck: check(
      "treasury_item_amount_check",
      sql`${table.requestedAmount} > 0 and ${table.invoiceNetPayable} > 0 and ${table.previousPaidAmount} >= 0 and ${table.appliedAdvanceAmount} >= 0`
    ),
    reversalCheck: check(
      "treasury_item_reversal_check",
      sql`${table.status} <> 'revertida' or (
        ${table.sourceType} = 'purchase_order_advance'
        and not ${table.activeReservation}
        and ${table.bankPaidAmount} is not null
        and ${table.bankPaidAmount} > 0
        and ${table.accountedAt} is null
        and ${table.accountedById} is null
      )`
    ),
    sourceCheck: check(
      "treasury_item_source_check",
      sql`(
        (${table.sourceType} = 'invoice' and ${table.invoiceId} is not null and ${table.purchaseOrderAdvanceId} is null and ${table.qualityRetentionReleaseId} is null)
        or
        (${table.sourceType} = 'purchase_order_advance' and ${table.invoiceId} is null and ${table.purchaseOrderAdvanceId} is not null and ${table.qualityRetentionReleaseId} is null)
        or
        (${table.sourceType} = 'quality_retention_release' and ${table.invoiceId} is not null and ${table.purchaseOrderAdvanceId} is null and ${table.qualityRetentionReleaseId} is not null)
      )`
    ),
  })
);

export type TreasuryPaymentItem = typeof treasuryPaymentItems.$inferSelect;
export type InsertTreasuryPaymentItem =
  typeof treasuryPaymentItems.$inferInsert;

export const treasuryPaymentEvents = pgTable(
  "treasuryPaymentEvents",
  {
    id: serial("id").primaryKey(),
    batchId: integer("batchId")
      .notNull()
      .references(() => treasuryPaymentBatches.id, { onDelete: "cascade" }),
    itemId: integer("itemId").references(() => treasuryPaymentItems.id, {
      onDelete: "cascade",
    }),
    action: varchar("action", { length: 80 }).notNull(),
    previousStatus: varchar("previousStatus", { length: 50 }),
    newStatus: varchar("newStatus", { length: 50 }),
    actorUserId: integer("actorUserId")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    actorName: varchar("actorName", { length: 255 }).notNull(),
    actorRole: varchar("actorRole", { length: 80 }).notNull(),
    comment: text("comment"),
    metadata: jsonb("metadata").$type<Record<string, unknown> | null>(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    batchDateIdx: index("treasury_event_batch_date_idx").on(
      table.batchId,
      table.createdAt
    ),
    itemIdx: index("treasury_event_item_idx").on(table.itemId),
    actorIdx: index("treasury_event_actor_idx").on(table.actorUserId),
  })
);

export type TreasuryPaymentEvent = typeof treasuryPaymentEvents.$inferSelect;
export type InsertTreasuryPaymentEvent =
  typeof treasuryPaymentEvents.$inferInsert;

export type TreasuryPaymentReversalStatus = "pending" | "approved" | "rejected";
export type TreasuryPaymentReversalCause = "no_disbursement" | "bank_return";

export const treasuryPaymentReversals = pgTable(
  "treasuryPaymentReversals",
  {
    id: serial("id").primaryKey(),
    clientRequestId: uuid("clientRequestId").notNull(),
    batchId: integer("batchId")
      .notNull()
      .references(() => treasuryPaymentBatches.id, { onDelete: "restrict" }),
    status: text("status")
      .$type<TreasuryPaymentReversalStatus>()
      .notNull()
      .default("pending"),
    requestFingerprint: text("requestFingerprint").notNull(),
    requestedById: integer("requestedById")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    decidedById: integer("decidedById").references(() => users.id, {
      onDelete: "restrict",
    }),
    decisionComment: text("decisionComment"),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .defaultNow()
      .notNull(),
    decidedAt: timestamp("decidedAt", { withTimezone: true }),
    evidenceAttachmentId: integer("evidenceAttachmentId")
      .notNull()
      .references(() => attachments.id, { onDelete: "restrict" }),
    cause: text("cause").$type<TreasuryPaymentReversalCause>().notNull(),
    amountCents: bigint("amountCents", { mode: "number" }).notNull(),
  },
  table => ({
    clientRequestUnique: uniqueIndex("tpr_client_request_unique").on(
      table.clientRequestId
    ),
    pendingBatchUnique: uniqueIndex("tpr_pending_batch_unique")
      .on(table.batchId)
      .where(sql`${table.status} = 'pending'`),
    batchHistoryIdx: index("tpr_batch_history_idx").on(
      table.batchId,
      table.id.desc()
    ),
    causeCheck: check(
      "tpr_cause_check",
      sql`${table.cause} in ('no_disbursement', 'bank_return')`
    ),
    amountCheck: check(
      "tpr_amount_check",
      sql`${table.amountCents} between 1 and 9007199254740991`
    ),
    decisionCheck: check(
      "tpr_decision_check",
      sql`(
        (${table.status} = 'pending' and ${table.decidedAt} is null and ${table.decidedById} is null and ${table.decisionComment} is null)
        or
        (${table.status} in ('approved', 'rejected') and ${table.decidedAt} is not null and ${table.decidedById} is not null and ${table.decidedById} <> ${table.requestedById})
      )`
    ),
  })
);

export type TreasuryPaymentReversal = typeof treasuryPaymentReversals.$inferSelect;
export type InsertTreasuryPaymentReversal =
  typeof treasuryPaymentReversals.$inferInsert;

export const treasuryPaymentReversalItems = pgTable(
  "treasuryPaymentReversalItems",
  {
    id: serial("id").primaryKey(),
    reversalId: integer("reversalId")
      .notNull()
      .references(() => treasuryPaymentReversals.id, { onDelete: "restrict" }),
    paymentItemId: integer("paymentItemId")
      .notNull()
      .references(() => treasuryPaymentItems.id, { onDelete: "restrict" }),
    reason: text("reason").notNull(),
    amountCents: bigint("amountCents", { mode: "number" }).notNull(),
    appliedAt: timestamp("appliedAt", { withTimezone: true }),
  },
  table => ({
    reversalItemUnique: uniqueIndex("tpri_reversal_item_unique").on(
      table.reversalId,
      table.paymentItemId
    ),
    appliedItemUnique: uniqueIndex("tpri_applied_item_unique")
      .on(table.paymentItemId)
      .where(sql`${table.appliedAt} is not null`),
    reasonCheck: check(
      "tpri_reason_check",
      sql`length(btrim(${table.reason})) between 5 and 2000`
    ),
    amountCheck: check(
      "tpri_amount_check",
      sql`${table.amountCents} between 1 and 9007199254740991`
    ),
  })
);

export type TreasuryPaymentReversalItem =
  typeof treasuryPaymentReversalItems.$inferSelect;
export type InsertTreasuryPaymentReversalItem =
  typeof treasuryPaymentReversalItems.$inferInsert;

export const invoiceItems = pgTable(
  "invoiceItems",
  {
    id: serial("id").primaryKey(),
    financialClassification: jsonb("financialClassification").$type<OrderFinancialClassification>(),
    invoiceId: integer("invoiceId").notNull(),
    receiptItemId: integer("receiptItemId").notNull(),
    purchaseOrderItemId: integer("purchaseOrderItemId"),
    itemName: varchar("itemName", { length: 500 }).notNull(),
    currentSapItemCode: varchar("currentSapItemCode", { length: 50 }),
    originalSapItemCode: varchar("originalSapItemCode", { length: 50 }),
    quantity: decimal("quantity", { precision: 12, scale: 2 }).notNull(),
    unit: varchar("unit", { length: 50 }),
    unitPrice: decimal("unitPrice", { precision: 16, scale: 8 })
      .default("0.00000000")
      .notNull(),
    taxCode: varchar("taxCode", { length: 50 }).default("exe").notNull(),
    additionalTaxCodes: jsonb("additionalTaxCodes")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    isFixedAsset: boolean("isFixedAsset").default(false).notNull(),
    isLeasing: boolean("isLeasing").default(false).notNull(),
    assetDetails: jsonb("assetDetails")
      .$type<FixedAssetDetail[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    lineObservation: text("lineObservation"),
    appliesIsvRetention15: boolean("appliesIsvRetention15"),
    allowsTaxWithholding: boolean("allowsTaxWithholding")
      .default(true)
      .notNull(),
    subtotal: decimal("subtotal", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    taxAmount: decimal("taxAmount", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    total: decimal("total", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    taxBreakdown: jsonb("taxBreakdown")
      .$type<PurchaseOrderTaxBreakdownEntry[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    targetType: materialRequestTargetTypeEnum("targetType"),
    subProjectId: integer("subProjectId").references(
      () => projectSubprojects.id,
      {
        onDelete: "set null",
      }
    ),
    fixedAssetSapItemCode: varchar("fixedAssetSapItemCode", { length: 50 }),
    fixedAssetName: varchar("fixedAssetName", { length: 500 }),
    dmcDestination: varchar("dmcDestination", { length: 20 }).$type<
      "costo" | "gasto" | "no_deducible"
    >(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    invoiceIdx: index("invi_invoice_idx").on(table.invoiceId),
    receiptItemIdx: uniqueIndex("invi_receipt_item_idx").on(
      table.receiptItemId
    ),
    purchaseOrderItemIdx: index("invi_purchase_order_item_idx").on(
      table.purchaseOrderItemId
    ),
    subProjectIdx: index("invi_subproject_idx").on(table.subProjectId),
    fixedAssetIdx: index("invi_fixed_asset_idx").on(
      table.fixedAssetSapItemCode
    ),
    dmcDestinationCheck: check(
      "invoice_item_dmc_destination_check",
      sql`${table.dmcDestination} is null or ${table.dmcDestination} in ('costo', 'gasto', 'no_deducible')`
    ),
  })
);

export type InvoiceItem = typeof invoiceItems.$inferSelect;
export type InsertInvoiceItem = typeof invoiceItems.$inferInsert;

export const invoiceOtherCharges = pgTable(
  "invoiceOtherCharges",
  {
    id: serial("id").primaryKey(),
    invoiceId: integer("invoiceId").notNull(),
    receiptOtherChargeId: integer("receiptOtherChargeId"),
    concept: varchar("concept", { length: 255 }).notNull(),
    amount: decimal("amount", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    invoiceIdx: index("invoc_invoice_idx").on(table.invoiceId),
    receiptOtherChargeIdx: index("invoc_receipt_other_charge_idx").on(
      table.receiptOtherChargeId
    ),
  })
);

export type InvoiceOtherCharge = typeof invoiceOtherCharges.$inferSelect;
export type InsertInvoiceOtherCharge = typeof invoiceOtherCharges.$inferInsert;

export const invoiceDocumentAdjustments = pgTable(
  "invoiceDocumentAdjustments",
  {
    id: serial("id").primaryKey(),
    invoiceId: integer("invoiceId")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    adjustmentType: varchar("adjustmentType", { length: 40 })
      .$type<InvoiceDocumentAdjustmentType>()
      .notNull(),
    inputMode: varchar("inputMode", { length: 20 })
      .$type<"percentage" | "amount">()
      .default("percentage")
      .notNull(),
    percentage: decimal("percentage", { precision: 11, scale: 8 }).notNull(),
    baseAmount: decimal("baseAmount", { precision: 14, scale: 4 }).notNull(),
    amount: decimal("amount", { precision: 14, scale: 4 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    invoiceIdx: index("invda_invoice_idx").on(table.invoiceId),
    invoiceTypeUnique: uniqueIndex("invda_invoice_type_unique").on(
      table.invoiceId,
      table.adjustmentType
    ),
    adjustmentTypeCheck: check(
      "invda_adjustment_type_check",
      sql`${table.adjustmentType} in ('quality_retention', 'advance_amortization', 'prompt_payment_discount', 'tc_discount')`
    ),
    percentageCheck: check(
      "invda_percentage_check",
      sql`${table.percentage} > 0 and ${table.percentage} <= 100`
    ),
    inputModeCheck: check(
      "invda_input_mode_check",
      sql`${table.inputMode} in ('percentage', 'amount') and (${table.adjustmentType} <> 'tc_discount' or ${table.inputMode} = 'percentage')`
    ),
    amountCheck: check(
      "invda_amount_check",
      sql`${table.baseAmount} >= 0 and ${table.amount} >= 0`
    ),
    amountWithinBaseCheck: check(
      "invda_amount_within_base_check",
      sql`${table.amount} <= ${table.baseAmount}`
    ),
  })
);

export type InvoiceDocumentAdjustment =
  typeof invoiceDocumentAdjustments.$inferSelect;
export type InsertInvoiceDocumentAdjustment =
  typeof invoiceDocumentAdjustments.$inferInsert;

export const qualityRetentionReleases = pgTable(
  "qualityRetentionReleases",
  {
    id: serial("id").primaryKey(),
    invoiceDocumentAdjustmentId: integer("invoiceDocumentAdjustmentId")
      .notNull()
      .references(() => invoiceDocumentAdjustments.id, {
        onDelete: "restrict",
      }),
    requestedAmount: decimal("requestedAmount", {
      precision: 14,
      scale: 4,
    }).notNull(),
    approvedAmount: decimal("approvedAmount", {
      precision: 14,
      scale: 4,
    }),
    justification: text("justification").notNull(),
    status: varchar("status", { length: 40 })
      .$type<QualityRetentionReleaseStatus>()
      .default("pending_approval")
      .notNull(),
    requestedById: integer("requestedById")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    requestedAt: timestamp("requestedAt").defaultNow().notNull(),
    decidedById: integer("decidedById").references(() => users.id, {
      onDelete: "set null",
    }),
    decidedAt: timestamp("decidedAt"),
    decisionComment: text("decisionComment"),
    cancelledById: integer("cancelledById").references(() => users.id, {
      onDelete: "set null",
    }),
    cancelledAt: timestamp("cancelledAt"),
    cancellationReason: text("cancellationReason"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    adjustmentIdx: index("qrr_adjustment_idx").on(
      table.invoiceDocumentAdjustmentId
    ),
    requesterIdx: index("qrr_requester_idx").on(table.requestedById),
    deciderIdx: index("qrr_decider_idx").on(table.decidedById),
    cancellerIdx: index("qrr_canceller_idx").on(table.cancelledById),
    statusCreatedIdx: index("qrr_status_created_idx").on(
      table.status,
      table.createdAt.desc()
    ),
    pendingUnique: uniqueIndex("qrr_pending_adjustment_unique")
      .on(table.invoiceDocumentAdjustmentId)
      .where(sql`${table.status} = 'pending_approval'`),
    amountCheck: check(
      "qrr_amount_check",
      sql`${table.requestedAmount} > 0 and (${table.approvedAmount} is null or (${table.approvedAmount} > 0 and ${table.approvedAmount} <= ${table.requestedAmount}))`
    ),
    statusCheck: check(
      "qrr_status_check",
      sql`${table.status} in ('pending_approval', 'approved', 'partially_paid', 'paid', 'rejected', 'cancelled')`
    ),
    justificationCheck: check(
      "qrr_justification_check",
      sql`length(btrim(${table.justification})) >= 5`
    ),
  })
);

export type QualityRetentionRelease =
  typeof qualityRetentionReleases.$inferSelect;
export type InsertQualityRetentionRelease =
  typeof qualityRetentionReleases.$inferInsert;

export const salesTaxes = pgTable(
  "salesTaxes",
  {
    id: serial("id").primaryKey(),
    taxCode: varchar("taxCode", { length: 50 }).notNull(),
    description: varchar("description", { length: 200 }).notNull(),
    shortLabel: varchar("shortLabel", { length: 80 }).notNull(),
    ratePercent: decimal("ratePercent", { precision: 8, scale: 4 }).notNull(),
    taxType: salesTaxTypeEnum("taxType").default("base").notNull(),
    fiscalCategory: salesTaxFiscalCategoryEnum("fiscalCategory")
      .default("gravado")
      .notNull(),
    isActive: boolean("isActive").default(true).notNull(),
    displayOrder: integer("displayOrder").default(100).notNull(),
    appliesToTaxCodes: jsonb("appliesToTaxCodes")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    note: text("note"),
    erpCode: varchar("erpCode", { length: 50 }),
    financialGroupCode: varchar("financialGroupCode", { length: 20 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    financialGroupFk: foreignKey({
      name: "sales_tax_financial_group_fk",
      columns: [table.financialGroupCode],
      foreignColumns: [financialGroups.financialGroupCode],
    }).onUpdate("cascade").onDelete("restrict"),
    taxCodeIdx: uniqueIndex("sales_tax_code_idx").on(table.taxCode),
    activeIdx: index("sales_tax_active_idx").on(table.isActive),
    typeIdx: index("sales_tax_type_idx").on(table.taxType),
  })
);

export type SalesTax = typeof salesTaxes.$inferSelect;
export type InsertSalesTax = typeof salesTaxes.$inferInsert;

export const taxRetentions = pgTable(
  "taxRetentions",
  {
    id: serial("id").primaryKey(),
    taxCode: varchar("taxCode", { length: 50 }).notNull(),
    description: varchar("description", { length: 200 }).notNull(),
    ratePercent: decimal("ratePercent", { precision: 8, scale: 4 }).notNull(),
    isActive: boolean("isActive").default(true).notNull(),
    note: text("note"),
    erpCode: varchar("erpCode", { length: 50 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    taxCodeIdx: uniqueIndex("tax_ret_tax_code_idx").on(table.taxCode),
    activeIdx: index("tax_ret_active_idx").on(table.isActive),
  })
);

export type TaxRetention = typeof taxRetentions.$inferSelect;
export type InsertTaxRetention = typeof taxRetentions.$inferInsert;

export const invoiceRetentions = pgTable(
  "invoiceRetentions",
  {
    id: serial("id").primaryKey(),
    invoiceId: integer("invoiceId").notNull(),
    invoiceItemId: integer("invoiceItemId").references(() => invoiceItems.id, {
      onDelete: "cascade",
    }),
    retentionCatalogId: integer("retentionCatalogId").references(
      () => taxRetentions.id,
      { onDelete: "set null" }
    ),
    retentionCode: varchar("retentionCode", { length: 50 }),
    retentionErpCode: varchar("retentionErpCode", { length: 50 }),
    retentionType: invoiceRetentionTypeEnum("retentionType").notNull(),
    description: varchar("description", { length: 200 }).notNull(),
    baseAmount: decimal("baseAmount", { precision: 14, scale: 4 })
      .default("0.0000")
      .notNull(),
    percentage: decimal("percentage", { precision: 8, scale: 4 }),
    amount: decimal("amount", { precision: 14, scale: 4 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    invoiceIdx: index("invr_invoice_idx").on(table.invoiceId),
    invoiceItemIdx: index("invr_invoice_item_idx").on(table.invoiceItemId),
    retentionCatalogIdx: index("invr_retention_catalog_idx").on(
      table.retentionCatalogId
    ),
  })
);

export type InvoiceRetention = typeof invoiceRetentions.$inferSelect;
export type InsertInvoiceRetention = typeof invoiceRetentions.$inferInsert;

// ============================================================
// WAREHOUSE EXITS - Formal outbound inventory transactions
// ============================================================
export const warehouseExits = pgTable(
  "warehouseExits",
  {
    id: serial("id").primaryKey(),
    exitNumber: varchar("exitNumber", { length: 64 }).notNull().unique(),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    warehouseId: integer("warehouseId").references(() => warehouses.id, {
      onDelete: "set null",
    }),
    destinationProjectId: integer("destinationProjectId"),
    destinationWarehouseId: integer("destinationWarehouseId").references(
      () => warehouses.id,
      {
        onDelete: "set null",
      }
    ),
    materialRequestId: integer("materialRequestId"),
    createdById: integer("createdById")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    emittedById: integer("emittedById"),
    cancelledById: integer("cancelledById"),
    status: warehouseExitStatusEnum("status").default("borrador").notNull(),
    exitDate: timestamp("exitDate").defaultNow().notNull(),
    emittedAt: timestamp("emittedAt"),
    cancelledAt: timestamp("cancelledAt"),
    cancellationReason: text("cancellationReason"),
    receivedByName: varchar("receivedByName", { length: 255 }),
    notes: text("notes"),
    printedDocumentName: varchar("printedDocumentName", { length: 255 }),
    printedDocumentMimeType: varchar("printedDocumentMimeType", {
      length: 100,
    }),
    printedDocumentContent: text("printedDocumentContent"),
    printedAt: timestamp("printedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    projectIdx: index("we_project_idx").on(table.projectId),
    warehouseIdx: index("we_warehouse_idx").on(table.warehouseId),
    destinationProjectIdx: index("we_destination_project_idx").on(
      table.destinationProjectId
    ),
    destinationWarehouseIdx: index("we_destination_warehouse_idx").on(
      table.destinationWarehouseId
    ),
    materialRequestIdx: index("we_material_request_idx").on(
      table.materialRequestId
    ),
    statusIdx: index("we_status_idx").on(table.status),
    createdByIdx: index("we_created_by_idx").on(table.createdById),
    createdPageIdx: index("we_created_page_idx").on(
      table.createdAt.desc(),
      table.id.desc()
    ),
  })
);

export type WarehouseExit = typeof warehouseExits.$inferSelect;
export type InsertWarehouseExit = typeof warehouseExits.$inferInsert;

export const warehouseExitItems = pgTable(
  "warehouseExitItems",
  {
    id: serial("id").primaryKey(),
    warehouseExitId: integer("warehouseExitId")
      .notNull()
      .references(() => warehouseExits.id, { onDelete: "cascade" }),
    warehouseId: integer("warehouseId").references(() => warehouses.id, {
      onDelete: "set null",
    }),
    destinationProjectId: integer("destinationProjectId"),
    destinationWarehouseId: integer("destinationWarehouseId").references(
      () => warehouses.id,
      {
        onDelete: "set null",
      }
    ),
    materialRequestItemId: integer("materialRequestItemId"),
    sapItemCode: varchar("sapItemCode", { length: 50 }).notNull(),
    itemName: varchar("itemName", { length: 500 }).notNull(),
    quantity: decimal("quantity", { precision: 12, scale: 2 }).notNull(),
    unit: varchar("unit", { length: 50 }),
    storageLocation: varchar("storageLocation", { length: 255 }),
    targetType: materialRequestTargetTypeEnum("targetType"),
    subProjectId: integer("subProjectId").references(
      () => projectSubprojects.id,
      {
        onDelete: "set null",
      }
    ),
    fixedAssetSapItemCode: varchar("fixedAssetSapItemCode", { length: 50 }),
    fixedAssetName: varchar("fixedAssetName", { length: 500 }),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    warehouseExitIdx: index("wei_warehouse_exit_idx").on(table.warehouseExitId),
    warehouseIdx: index("wei_warehouse_idx").on(table.warehouseId),
    destinationProjectIdx: index("wei_destination_project_idx").on(
      table.destinationProjectId
    ),
    destinationWarehouseIdx: index("wei_destination_warehouse_idx").on(
      table.destinationWarehouseId
    ),
    subProjectIdx: index("wei_sub_project_idx").on(table.subProjectId),
    requestItemIdx: index("wei_request_item_idx").on(
      table.materialRequestItemId
    ),
    sapCodeIdx: index("wei_sap_code_idx").on(table.sapItemCode),
  })
);

export type WarehouseExitItem = typeof warehouseExitItems.$inferSelect;
export type InsertWarehouseExitItem = typeof warehouseExitItems.$inferInsert;

// ============================================================
// OPENING BALANCES - Initial stock load for project warehouses
// ============================================================
export const openingBalances = pgTable(
  "openingBalances",
  {
    id: serial("id").primaryKey(),
    balanceNumber: varchar("balanceNumber", { length: 64 }).notNull().unique(),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    warehouseId: integer("warehouseId")
      .notNull()
      .references(() => warehouses.id, { onDelete: "restrict" }),
    createdById: integer("createdById")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    openingDate: timestamp("openingDate").defaultNow().notNull(),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    projectIdx: index("ob_project_idx").on(table.projectId),
    warehouseIdx: index("ob_warehouse_idx").on(table.warehouseId),
    createdByIdx: index("ob_created_by_idx").on(table.createdById),
    projectWarehouseUnique: uniqueIndex("ob_project_warehouse_unique").on(
      table.projectId,
      table.warehouseId
    ),
    retiredNumberCheck: check(
      "ob_no_retired_balance_number",
      sql`${table.balanceNumber} <> 'SI-024-00000001'`
    ),
  })
);

export type OpeningBalance = typeof openingBalances.$inferSelect;
export type InsertOpeningBalance = typeof openingBalances.$inferInsert;

export const openingBalanceItems = pgTable(
  "openingBalanceItems",
  {
    id: serial("id").primaryKey(),
    openingBalanceId: integer("openingBalanceId")
      .notNull()
      .references(() => openingBalances.id, { onDelete: "cascade" }),
    projectId: integer("projectId").references(() => projects.id, {
      onDelete: "restrict",
    }),
    storageLocation: varchar("storageLocation", { length: 255 }),
    sapItemCode: varchar("sapItemCode", { length: 50 }).notNull(),
    itemName: varchar("itemName", { length: 500 }).notNull(),
    quantity: decimal("quantity", { precision: 12, scale: 2 }).notNull(),
    unit: varchar("unit", { length: 50 }),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    openingBalanceIdx: index("obi_opening_balance_idx").on(
      table.openingBalanceId
    ),
    sapCodeIdx: index("obi_sap_code_idx").on(table.sapItemCode),
  })
);

export type OpeningBalanceItem = typeof openingBalanceItems.$inferSelect;
export type InsertOpeningBalanceItem = typeof openingBalanceItems.$inferInsert;

// ============================================================
// REVERSE LOGISTICS - Returns and defects
// ============================================================
export const reverseLogistics = pgTable(
  "reverseLogistics",
  {
    id: serial("id").primaryKey(),
    /** Auto-generated: DEV-PROJECT-00000001 */
    returnNumber: varchar("returnNumber", { length: 64 }).notNull().unique(),
    returnType: returnTypeEnum("returnType").notNull(),
    reasonCategory: reasonCategoryEnum("reasonCategory").notNull(),
    /** MANDATORY justification text */
    justification: text("justification").notNull(),
    sourceProjectId: integer("sourceProjectId").notNull(),
    destinationProjectId: integer("destinationProjectId"),
    destinationWarehouseId: integer("destinationWarehouseId").references(
      () => warehouses.id,
      {
        onDelete: "set null",
      }
    ),
    sourceWarehouseExitId: integer("sourceWarehouseExitId"),
    sourceReceiptId: integer("sourceReceiptId"),
    supplierName: varchar("supplierName", { length: 255 }),
    receivedByName: varchar("receivedByName", { length: 255 }),
    originalRequestId: integer("originalRequestId"),
    status: returnStatusEnum("status").default("pendiente").notNull(),
    sapDocumentType: varchar("sapDocumentType", { length: 50 }),
    sapDocumentNumber: varchar("sapDocumentNumber", { length: 64 }),
    sapSynced: boolean("sapSynced").default(false).notNull(),
    createdById: integer("createdById").notNull(),
    processedById: integer("processedById"),
    processedAt: timestamp("processedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    sourceProjectIdx: index("rl_source_project_idx").on(table.sourceProjectId),
    destinationWarehouseIdx: index("rl_destination_warehouse_idx").on(
      table.destinationWarehouseId
    ),
    sourceReceiptIdx: index("rl_source_receipt_idx").on(table.sourceReceiptId),
    returnTypeIdx: index("rl_return_type_idx").on(table.returnType),
    statusIdx: index("rl_status_idx").on(table.status),
  })
);

export type ReverseLogistic = typeof reverseLogistics.$inferSelect;
export type InsertReverseLogistic = typeof reverseLogistics.$inferInsert;

// ============================================================
// REVERSE LOGISTICS ITEMS - Items being returned
// ============================================================
export const reverseLogisticsItems = pgTable(
  "reverseLogisticsItems",
  {
    id: serial("id").primaryKey(),
    reverseLogisticId: integer("reverseLogisticId").notNull(),
    sourceWarehouseExitItemId: integer("sourceWarehouseExitItemId"),
    sourceReceiptItemId: integer("sourceReceiptItemId").references(() => receiptItems.id, { onDelete: "restrict" }),
    warehouseId: integer("warehouseId").references(() => warehouses.id, {
      onDelete: "set null",
    }),
    itemName: varchar("itemName", { length: 500 }).notNull(),
    sapItemCode: varchar("sapItemCode", { length: 50 }),
    quantity: decimal("quantity", { precision: 12, scale: 2 }).notNull(),
    unit: varchar("unit", { length: 50 }),
    condition: itemConditionEnum("condition").default("nuevo").notNull(),
    notes: text("notes"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    reverseLogisticIdx: index("rli_reverse_logistic_idx").on(
      table.reverseLogisticId
    ),
    sourceWarehouseExitItemIdx: index("rli_source_warehouse_exit_item_idx").on(
      table.sourceWarehouseExitItemId
    ),
    warehouseIdx: index("rli_warehouse_idx").on(table.warehouseId),
  })
);

export type ReverseLogisticItem = typeof reverseLogisticsItems.$inferSelect;
export type InsertReverseLogisticItem =
  typeof reverseLogisticsItems.$inferInsert;

// ============================================================
// ATTACHMENTS - S3-stored files
// ============================================================
export const attachments = pgTable(
  "attachments",
  {
    id: serial("id").primaryKey(),
    entityType: attachmentEntityTypeEnum("entityType").notNull(),
    entityId: integer("entityId").notNull(),
    fileName: varchar("fileName", { length: 255 }).notNull(),
    fileKey: varchar("fileKey", { length: 500 }).notNull(),
    fileUrl: varchar("fileUrl", { length: 1000 }).notNull(),
    mimeType: varchar("mimeType", { length: 100 }),
    fileSize: integer("fileSize"),
    category: attachmentCategoryEnum("category"),
    uploadedById: integer("uploadedById").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    entityIdx: index("att_entity_idx").on(table.entityType, table.entityId),
  })
);

export type Attachment = typeof attachments.$inferSelect;
export type InsertAttachment = typeof attachments.$inferInsert;

// ============================================================
// NOTIFICATIONS - In-app notifications
// ============================================================
export const notifications = pgTable(
  "notifications",
  {
    id: serial("id").primaryKey(),
    userId: integer("userId").notNull(),
    title: varchar("title", { length: 255 }).notNull(),
    message: text("message").notNull(),
    type: notificationTypeEnum("type").notNull(),
    relatedEntityType: varchar("relatedEntityType", { length: 50 }),
    relatedEntityId: integer("relatedEntityId"),
    isRead: boolean("isRead").default(false).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    userIdx: index("notif_user_idx").on(table.userId),
    readIdx: index("notif_read_idx").on(table.userId, table.isRead),
  })
);

export type Notification = typeof notifications.$inferSelect;
export type InsertNotification = typeof notifications.$inferInsert;

// ============================================================
// WAREHOUSES - Physical warehouse locations
// ============================================================
export const warehouses = pgTable(
  "warehouses",
  {
    id: serial("id").primaryKey(),
    code: varchar("code", { length: 20 }).notNull().unique(),
    localCode: varchar("localCode", { length: 20 }),
    name: varchar("name", { length: 255 }).notNull(),
    displayName: varchar("displayName", { length: 300 }).notNull().unique(),
    description: text("description"),
    isDefault: boolean("isDefault").default(false).notNull(),
    isCentralWarehouse: boolean("isCentralWarehouse").default(false).notNull(),
    isSharedWarehouse: boolean("isSharedWarehouse").default(false).notNull(),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    codeIdx: index("wh_code_idx").on(table.code),
    displayNameIdx: index("wh_display_name_idx").on(table.displayName),
    centralWarehouseUnique: uniqueIndex("wh_central_warehouse_unique")
      .on(table.isCentralWarehouse)
      .where(sql`${table.isCentralWarehouse} = true`),
  })
);

export type Warehouse = typeof warehouses.$inferSelect;
export type InsertWarehouse = typeof warehouses.$inferInsert;

export const projectWarehouseAssignments = pgTable(
  "projectWarehouseAssignments",
  {
    id: serial("id").primaryKey(),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    warehouseId: integer("warehouseId")
      .notNull()
      .references(() => warehouses.id, { onDelete: "cascade" }),
    isPrimary: boolean("isPrimary").default(false).notNull(),
    assignedById: integer("assignedById").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    projectIdx: index("pwa_project_idx").on(table.projectId),
    warehouseIdx: index("pwa_warehouse_idx").on(table.warehouseId),
    projectWarehouseUnique: uniqueIndex("pwa_project_warehouse_unique").on(
      table.projectId,
      table.warehouseId
    ),
    primaryProjectUnique: uniqueIndex("pwa_primary_project_unique")
      .on(table.projectId)
      .where(sql`${table.isPrimary} = true`),
  })
);

export type ProjectWarehouseAssignment =
  typeof projectWarehouseAssignments.$inferSelect;
export type InsertProjectWarehouseAssignment =
  typeof projectWarehouseAssignments.$inferInsert;

export const warehouseUserAssignments = pgTable(
  "warehouseUserAssignments",
  {
    id: serial("id").primaryKey(),
    warehouseId: integer("warehouseId")
      .notNull()
      .references(() => warehouses.id, { onDelete: "cascade" }),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    isResponsible: boolean("isResponsible").default(false).notNull(),
    assignmentSource: varchar("assignmentSource", { length: 30 })
      .default("manual")
      .notNull(),
    assignedById: integer("assignedById").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    warehouseIdx: index("wua_warehouse_idx").on(table.warehouseId),
    userIdx: index("wua_user_idx").on(table.userId),
    assignmentSourceIdx: index("wua_assignment_source_idx").on(
      table.assignmentSource
    ),
    userWarehouseUnique: uniqueIndex("wua_user_warehouse_unique").on(
      table.userId,
      table.warehouseId
    ),
    responsibleUnique: uniqueIndex("wua_responsible_unique")
      .on(table.warehouseId)
      .where(sql`${table.isResponsible} = true`),
  })
);

export type WarehouseUserAssignment =
  typeof warehouseUserAssignments.$inferSelect;
export type InsertWarehouseUserAssignment =
  typeof warehouseUserAssignments.$inferInsert;

// ============================================================
// INVENTORY ITEMS - For tracking stock (Bodega Central view)
// ============================================================
export const inventoryItems = pgTable(
  "inventoryItems",
  {
    id: serial("id").primaryKey(),
    sapItemCode: varchar("sapItemCode", { length: 50 }).notNull(),
    name: varchar("name", { length: 500 }).notNull(),
    description: text("description"),
    unit: varchar("unit", { length: 50 }),
    category: varchar("category", { length: 100 }),
    currentStock: decimal("currentStock", { precision: 12, scale: 2 })
      .default("0")
      .notNull(),
    minimumStock: decimal("minimumStock", { precision: 12, scale: 2 }),
    projectId: integer("projectId"),
    warehouseId: integer("warehouseId").references(() => warehouses.id, {
      onDelete: "set null",
    }),
    warehouseLocation: varchar("warehouseLocation", { length: 100 }),
    storageLocation: varchar("storageLocation", { length: 255 }),
    isActive: boolean("isActive").default(true).notNull(),
    demoBatchKey: varchar("demoBatchKey", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    sapCodeIdx: index("inv_sap_code_idx").on(table.sapItemCode),
    categoryIdx: index("inv_category_idx").on(table.category),
    projectIdx: index("inv_project_idx").on(table.projectId),
    warehouseIdx: index("inv_warehouse_idx").on(table.warehouseId),
    demoBatchIdx: index("inv_demo_batch_idx").on(table.demoBatchKey),
  })
);

export type InventoryItem = typeof inventoryItems.$inferSelect;
export type InsertInventoryItem = typeof inventoryItems.$inferInsert;

// ============================================================
// SAP SYNC LOG - Audit trail for SAP integration
// ============================================================
export const sapSyncLog = pgTable(
  "sapSyncLog",
  {
    id: serial("id").primaryKey(),
    entityType: sapSyncEntityTypeEnum("entityType").notNull(),
    entityId: integer("entityId").notNull(),
    sapDocumentType: varchar("sapDocumentType", { length: 50 }).notNull(),
    sapDocumentNumber: varchar("sapDocumentNumber", { length: 64 }),
    requestPayload: text("requestPayload"),
    responsePayload: text("responsePayload"),
    status: sapSyncStatusEnum("status").default("pending").notNull(),
    errorMessage: text("errorMessage"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    entityIdx: index("sap_entity_idx").on(table.entityType, table.entityId),
  })
);

export type SapSyncLogEntry = typeof sapSyncLog.$inferSelect;
export type InsertSapSyncLogEntry = typeof sapSyncLog.$inferInsert;

// ============================================================
// INVITATIONS - User invitations by admin
// ============================================================
export const invitations = pgTable(
  "invitations",
  {
    id: serial("id").primaryKey(),
    email: varchar("email", { length: 320 }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    token: varchar("token", { length: 64 }).notNull().unique(),
    buildreqRole: buildreqRoleEnum("buildreqRole").notNull(),
    assignedProjectId: integer("assignedProjectId"),
    status: invitationStatusEnum("status").default("pendiente").notNull(),
    invitedById: integer("invitedById").notNull(),
    acceptedAt: timestamp("acceptedAt"),
    acceptedUserId: integer("acceptedUserId"),
    expiresAt: timestamp("expiresAt").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    emailIdx: index("inv_email_idx").on(table.email),
    tokenIdx: index("inv_token_idx").on(table.token),
    statusIdx: index("inv_status_idx").on(table.status),
  })
);

export type Invitation = typeof invitations.$inferSelect;
export type InsertInvitation = typeof invitations.$inferInsert;

export const invitationProjectAssignments = pgTable(
  "invitationProjectAssignments",
  {
    id: serial("id").primaryKey(),
    invitationId: integer("invitationId")
      .notNull()
      .references(() => invitations.id, { onDelete: "cascade" }),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => ({
    invitationIdx: index("ipa_invitation_idx").on(table.invitationId),
    projectIdx: index("ipa_project_idx").on(table.projectId),
    invitationProjectUnique: uniqueIndex("ipa_invitation_project_unique").on(
      table.invitationId,
      table.projectId
    ),
  })
);

export type InvitationProjectAssignment =
  typeof invitationProjectAssignments.$inferSelect;
export type InsertInvitationProjectAssignment =
  typeof invitationProjectAssignments.$inferInsert;

// ============================================================
// FINANCIAL GROUPS - Financial classification for articles
// ============================================================
export const financialGroups = pgTable(
  "financialGroups",
  {
    financialGroupCode: varchar("financialGroupCode", {
      length: 20,
    }).primaryKey(),
    level4Code: varchar("level4Code", { length: 20 }),
    secondaryFinancialGroupCode: varchar("secondaryFinancialGroupCode", { length: 20 }),
    financialGroupDescription: varchar("financialGroupDescription", {
      length: 500,
    }).notNull(),
    codN2: varchar("codN2", { length: 20 }).notNull(),
    nivel2: varchar("nivel2", { length: 255 }).notNull(),
    sapAccountCode: varchar("sapAccountCode", { length: 50 }),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    descriptionIdx: index("financial_group_description_idx").on(
      table.financialGroupDescription
    ),
    classification: uniqueIndex("financial_group_n2_n4_unique").on(
      table.codN2, sql`coalesce(${table.level4Code}, ${table.financialGroupCode})`
    ),
    secondaryFk: foreignKey({
      name: "financial_group_secondary_fk",
      columns: [table.secondaryFinancialGroupCode],
      foreignColumns: [table.financialGroupCode],
    }).onDelete("restrict"),
    secondaryNotSelf: check("financial_group_secondary_not_self",
      sql`${table.secondaryFinancialGroupCode} <> ${table.financialGroupCode}`),
    codN2Idx: index("financial_group_cod_n2_idx").on(table.codN2),
    activeIdx: index("financial_group_active_idx").on(table.isActive),
  })
);

export type FinancialGroup = typeof financialGroups.$inferSelect;
export type InsertFinancialGroup = typeof financialGroups.$inferInsert;

// ============================================================
// SAP CATALOG - Master catalog of SAP items for autocomplete
// ============================================================
export const sapCatalog = pgTable(
  "sapCatalog",
  {
    id: serial("id").primaryKey(),
    itemCode: varchar("itemCode", { length: 50 }).notNull().unique(),
    description: varchar("description", { length: 500 }).notNull(),
    itemGroup: varchar("itemGroup", { length: 255 }),
    unit: varchar("unit", { length: 50 }),
    financialGroupCode: varchar("financialGroupCode", {
      length: 20,
    }).references(() => financialGroups.financialGroupCode, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    brand: varchar("brand", { length: 120 }),
    partNumber: varchar("partNumber", { length: 120 }),
    tipoArticulo: integer("tipoArticulo").default(1).notNull(),
    projectId: integer("projectId").references(() => projects.id, {
      onDelete: "set null",
    }),
    temporaryItemCode: varchar("temporaryItemCode", { length: 50 }),
    fixedAssetStatus: varchar("fixedAssetStatus", { length: 20 }),
    fixedAssetSourcePurchaseOrderId: integer("fixedAssetSourcePurchaseOrderId"),
    fixedAssetSourcePurchaseOrderItemId: integer(
      "fixedAssetSourcePurchaseOrderItemId"
    ),
    fixedAssetSerialNumber: varchar("fixedAssetSerialNumber", { length: 120 }),
    fixedAssetCondition: itemConditionEnum("fixedAssetCondition"),
    fixedAssetColor: varchar("fixedAssetColor", { length: 120 }),
    fixedAssetModel: varchar("fixedAssetModel", { length: 120 }),
    fixedAssetBrand: varchar("fixedAssetBrand", { length: 120 }),
    fixedAssetChassisSeries: varchar("fixedAssetChassisSeries", {
      length: 120,
    }),
    fixedAssetMotorSeries: varchar("fixedAssetMotorSeries", { length: 120 }),
    fixedAssetPlateOrCode: varchar("fixedAssetPlateOrCode", { length: 120 }),
    fixedAssetIsLeasing: boolean("fixedAssetIsLeasing")
      .default(false)
      .notNull(),
    fixedAssetObservation: text("fixedAssetObservation"),
    appliesIsvRetention15: boolean("appliesIsvRetention15").default(false).notNull(),
    allowsTaxWithholding: boolean("allowsTaxWithholding")
      .default(true)
      .notNull(),
    isActive: boolean("isActive").default(true).notNull(),
    demoBatchKey: varchar("demoBatchKey", { length: 64 }),
    createdById: integer("createdById").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedById: integer("updatedById").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    codeIdx: index("sap_cat_code_idx").on(table.itemCode),
    descIdx: index("sap_cat_desc_idx").on(table.description),
    financialGroupIdx: index("sap_cat_financial_group_idx").on(
      table.financialGroupCode
    ),
    brandIdx: index("sap_cat_brand_idx").on(table.brand),
    partNumberIdx: index("sap_cat_part_number_idx").on(table.partNumber),
    tipoArticuloIdx: index("sap_cat_tipo_articulo_idx").on(table.tipoArticulo),
    projectIdx: index("sap_cat_project_idx").on(table.projectId),
    createdByIdx: index("sap_cat_created_by_idx").on(table.createdById),
    updatedByIdx: index("sap_cat_updated_by_idx").on(table.updatedById),
    fixedAssetStatusIdx: index("sap_cat_fixed_asset_status_idx").on(
      table.fixedAssetStatus
    ),
    demoBatchIdx: index("sap_cat_demo_batch_idx").on(table.demoBatchKey),
    tipoArticuloCheck: check(
      "sapCatalog_tipoArticulo_check",
      sql`${table.tipoArticulo} in (1, 2, 3)`
    ),
  })
);

export type SapCatalogItem = typeof sapCatalog.$inferSelect;
export type InsertSapCatalogItem = typeof sapCatalog.$inferInsert;

// ============================================================
// SUPPLIERS - Vendor/supplier catalog
// ============================================================
export const suppliers = pgTable(
  "suppliers",
  {
    id: serial("id").primaryKey(),
    supplierCode: varchar("supplierCode", { length: 50 }).notNull().unique(),
    name: varchar("name", { length: 500 }).notNull(),
    email: varchar("email", { length: 320 }),
    rtn: varchar("rtn", { length: 50 }),
    isLocal: boolean("isLocal"),
    address: text("address"),
    allowsTaxWithholding: boolean("allowsTaxWithholding")
      .default(true)
      .notNull(),
    subjectToAccountPayments: boolean("subjectToAccountPayments")
      .default(true)
      .notNull(),
    isActive: boolean("isActive").default(true).notNull(),
    demoBatchKey: varchar("demoBatchKey", { length: 64 }),
    createdById: integer("createdById").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedById: integer("updatedById").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    codeIdx: index("sup_code_idx").on(table.supplierCode),
    demoBatchIdx: index("sup_demo_batch_idx").on(table.demoBatchKey),
    createdByIdx: index("sup_created_by_idx").on(table.createdById),
    updatedByIdx: index("sup_updated_by_idx").on(table.updatedById),
  })
);

export type Supplier = typeof suppliers.$inferSelect;
export type InsertSupplier = typeof suppliers.$inferInsert;

export const supplierFiscalDocumentRanges = pgTable(
  "supplierFiscalDocumentRanges",
  {
    id: serial("id").primaryKey(),
    supplierId: integer("supplierId").references(() => suppliers.id, {
      onDelete: "set null",
    }),
    supplierRtn: varchar("supplierRtn", { length: 50 }).notNull(),
    supplierRtnNormalized: varchar("supplierRtnNormalized", {
      length: 50,
    }).notNull(),
    cai: varchar("cai", { length: 100 }).notNull(),
    documentRangeStart: varchar("documentRangeStart", {
      length: 100,
    }).notNull(),
    documentRangeEnd: varchar("documentRangeEnd", { length: 100 }).notNull(),
    documentRangeStartKey: varchar("documentRangeStartKey", {
      length: 32,
    }).notNull(),
    documentRangeEndKey: varchar("documentRangeEndKey", {
      length: 32,
    }).notNull(),
    emissionDeadline: timestamp("emissionDeadline").notNull(),
    sourceInvoiceId: integer("sourceInvoiceId").references(() => invoices.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    supplierIdx: index("sup_fiscal_range_supplier_idx").on(table.supplierId),
    lookupIdx: index("sup_fiscal_range_lookup_idx").on(
      table.supplierRtnNormalized,
      table.documentRangeStartKey,
      table.documentRangeEndKey
    ),
    sourceInvoiceIdx: index("sup_fiscal_range_source_invoice_idx").on(
      table.sourceInvoiceId
    ),
    uniqueRangeIdx: uniqueIndex("sup_fiscal_range_unique_idx").on(
      table.supplierRtnNormalized,
      table.cai,
      table.documentRangeStartKey,
      table.documentRangeEndKey
    ),
  })
);

export type SupplierFiscalDocumentRange =
  typeof supplierFiscalDocumentRanges.$inferSelect;
export type InsertSupplierFiscalDocumentRange =
  typeof supplierFiscalDocumentRanges.$inferInsert;

export const retentionFiscalDocumentRanges = pgTable(
  "retentionFiscalDocumentRanges",
  {
    id: serial("id").primaryKey(),
    cai: varchar("cai", { length: 100 }).notNull(),
    documentRangeStart: varchar("documentRangeStart", {
      length: 100,
    }).notNull(),
    documentRangeEnd: varchar("documentRangeEnd", {
      length: 100,
    }).notNull(),
    documentRangeStartKey: varchar("documentRangeStartKey", {
      length: 32,
    }).notNull(),
    documentRangeEndKey: varchar("documentRangeEndKey", {
      length: 32,
    }).notNull(),
    emissionDeadline: timestamp("emissionDeadline").notNull(),
    sourceInvoiceId: integer("sourceInvoiceId").references(() => invoices.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    lookupIdx: index("ret_fiscal_range_lookup_idx").on(
      table.documentRangeStartKey,
      table.documentRangeEndKey
    ),
    sourceInvoiceIdx: index("ret_fiscal_range_source_invoice_idx").on(
      table.sourceInvoiceId
    ),
    uniqueRangeIdx: uniqueIndex("ret_fiscal_range_unique_idx").on(
      table.cai,
      table.documentRangeStartKey,
      table.documentRangeEndKey
    ),
    rangeOrderCheck: check(
      "ret_fiscal_range_order_check",
      sql`${table.documentRangeStartKey} <= ${table.documentRangeEndKey}`
    ),
  })
);

export type RetentionFiscalDocumentRange =
  typeof retentionFiscalDocumentRanges.$inferSelect;
export type InsertRetentionFiscalDocumentRange =
  typeof retentionFiscalDocumentRanges.$inferInsert;

export const supplierContacts = pgTable(
  "supplierContacts",
  {
    id: serial("id").primaryKey(),
    supplierId: integer("supplierId")
      .notNull()
      .references(() => suppliers.id, { onDelete: "cascade" }),
    projectId: integer("projectId")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    contactType: supplierContactTypeEnum("contactType")
      .default("ventas")
      .notNull(),
    branchName: varchar("branchName", { length: 255 }),
    name: varchar("name", { length: 255 }).notNull(),
    phone: varchar("phone", { length: 80 }),
    email: varchar("email", { length: 320 }),
    address: text("address"),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    supplierProjectIdx: index("sup_contact_supplier_project_idx").on(
      table.supplierId,
      table.projectId
    ),
    activeIdx: index("sup_contact_active_idx").on(table.isActive),
  })
);

export type SupplierContact = typeof supplierContacts.$inferSelect;
export type InsertSupplierContact = typeof supplierContacts.$inferInsert;

export const supplierDocumentTypes = pgTable(
  "supplierDocumentTypes",
  {
    id: serial("id").primaryKey(),
    code: varchar("code", { length: 80 }).notNull().unique(),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    expirationMode: supplierDocumentExpirationModeEnum("expirationMode")
      .default("optional")
      .notNull(),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    codeIdx: uniqueIndex("sup_doc_type_code_idx").on(table.code),
    activeIdx: index("sup_doc_type_active_idx").on(table.isActive),
  })
);

export type SupplierDocumentType = typeof supplierDocumentTypes.$inferSelect;
export type InsertSupplierDocumentType =
  typeof supplierDocumentTypes.$inferInsert;

export const supplierDocuments = pgTable(
  "supplierDocuments",
  {
    id: serial("id").primaryKey(),
    supplierId: integer("supplierId")
      .notNull()
      .references(() => suppliers.id, { onDelete: "cascade" }),
    documentTypeId: integer("documentTypeId")
      .notNull()
      .references(() => supplierDocumentTypes.id),
    attachmentId: integer("attachmentId")
      .notNull()
      .unique()
      .references(() => attachments.id, { onDelete: "cascade" }),
    documentDate: timestamp("documentDate").notNull(),
    expirationDate: timestamp("expirationDate"),
    description: text("description"),
    createdById: integer("createdById").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  table => ({
    supplierIdx: index("sup_doc_supplier_idx").on(table.supplierId),
    typeIdx: index("sup_doc_type_idx").on(table.documentTypeId),
    attachmentIdx: uniqueIndex("sup_doc_attachment_idx").on(table.attachmentId),
  })
);

export type SupplierDocument = typeof supplierDocuments.$inferSelect;
export type InsertSupplierDocument = typeof supplierDocuments.$inferInsert;

// Contractual snapshots also preserve an explicitly approved zero amortization.
export const invoiceContractualAmortizations = pgTable("invoiceContractualAmortizations", {
  invoiceId: integer("invoiceId").primaryKey().references(() => invoices.id, { onDelete: "restrict" }),
  purchaseOrderId: integer("purchaseOrderId").notNull().references(() => purchaseOrders.id, { onDelete: "restrict" }),
  treatment: varchar("treatment", { length: 20 }).$type<"contractual" | "legacy_manual">().default("contractual").notNull(),
  invoiceDocumentAdjustmentId: integer("invoiceDocumentAdjustmentId").references(() => invoiceDocumentAdjustments.id, { onDelete: "set null" }),
  inputMode: varchar("inputMode", { length: 20 }).$type<"percentage" | "amount">().notNull(),
  inputValue: decimal("inputValue", { precision: 14, scale: 4 }).notNull(),
  baseKind: varchar("baseKind", { length: 20 }).$type<"subtotal" | "total">().notNull(),
  baseAmount: decimal("baseAmount", { precision: 14, scale: 4 }).notNull(),
  proposedAmount: decimal("proposedAmount", { precision: 14, scale: 4 }).notNull(),
  amount: decimal("amount", { precision: 14, scale: 4 }).notNull(),
  overrideReason: text("overrideReason"),
  updatedById: integer("updatedById").references(() => users.id, { onDelete: "restrict" }),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).defaultNow().notNull(),
}, t => ({
  orderIdx: index("invoice_contractual_order_idx").on(t.purchaseOrderId),
  amountCheck: check("invoice_contractual_amount_check", sql`${t.amount} >= 0 and ${t.amount} <= ${t.baseAmount} and ${t.inputValue} >= 0 and ${t.proposedAmount} >= 0`),
  modeCheck: check("invoice_contractual_mode_check", sql`${t.inputMode} in ('percentage','amount') and ${t.baseKind} in ('subtotal','total') and (${t.inputMode} <> 'percentage' or ${t.inputValue} <= 100)`),
  treatmentCheck: check("invoice_amortization_treatment_check", sql`${t.treatment} = 'contractual' or (${t.treatment} = 'legacy_manual' and ${t.baseKind} = 'subtotal' and ${t.proposedAmount} = 0 and ${t.overrideReason} is null)`),
}));

export const advanceFinancialEvents = pgTable("advanceFinancialEvents", {
  id: serial("id").primaryKey(),
  purchaseOrderId: integer("purchaseOrderId").notNull().references(() => purchaseOrders.id, { onDelete: "restrict" }),
  invoiceId: integer("invoiceId").references(() => invoices.id, { onDelete: "restrict" }),
  actorId: integer("actorId").references(() => users.id, { onDelete: "restrict" }),
  actorLabel: varchar("actorLabel", { length: 200 }).notNull(),
  action: varchar("action", { length: 60 }).notNull(),
  reason: text("reason").notNull(),
  before: jsonb("before"),
  after: jsonb("after"),
  operationKey: varchar("operationKey", { length: 200 }).unique(),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
}, t => ({ orderIdx: index("advance_events_order_idx").on(t.purchaseOrderId, t.id) }));

// Foreign-key callbacks in the separate module are lazy, as with the notes schema.
export {
  invoiceSettlementActivations,
  invoiceSettlementPolicies,
  invoiceSettlementSettings,
} from "./invoice-settlement-schema";
export { articleCostHistory } from "./article-cost-history-schema";
