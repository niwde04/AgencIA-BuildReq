import { TRPCError } from "@trpc/server";
import { nanoid } from "nanoid";
import { z } from "zod";
import {
  procurementProcedure,
  publicProcedure,
  router,
} from "../_core/trpc";
import * as db from "../db";
import { assertUnrestrictedInvoiceEdit } from "../invoiceAccountingValidation";
import { storageDelete, storageGet, storagePut } from "../storage";
import { canAccessProject } from "../projectAccess";
import {
  assertWarehouseExitAttachmentsMutable,
  assertWarehouseExitProjectAccess,
  canManageWarehouseExits,
} from "../warehouseExitAccess";
import {
  isProcurementApproverRole,
  isProjectScopedRole,
  isSuperintendentFamilyRole,
} from "@shared/buildreq-roles";
import {
  isPurchaseOrderDraftLike,
  isPurchaseRequestDraftLike,
  purchaseOrderRequiresApproval,
} from "@shared/procurement-approvals";
import { listPurchaseOrderAdvances } from "../purchaseOrderAdvances";
import { getQualityRetentionReleaseById } from "../qualityRetentionReleases";
import { canAuthorizePurchaseOrderBilling } from "@shared/purchase-order-billing";

import {
  getFinancialNote,
  assertFinancialNoteAccess,
  createFinancialNoteAttachment,
  deleteFinancialNoteAttachment,
} from "../financialNotes";

const PDF_MAX_BYTES = 10 * 1000 * 1000;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

const attachmentEntityTypeSchema = z.enum([
  "material_request",
  "supply_flow",
  "reverse_logistic",
  "purchase_request",
  "purchase_order",
  "purchase_order_advance",
  "quality_retention_release",
  "transfer_request",
  "transfer",
  "receipt",
  "warehouse_exit",
  "invoice",
  "financial_note",
  "supplier",
]);

const documentAttachmentEntityTypeSchema = z.enum([
  "material_request",
  "purchase_request",
  "purchase_order",
  "purchase_order_advance",
  "quality_retention_release",
  "transfer_request",
  "receipt",
  "warehouse_exit",
  "invoice",
  "financial_note",
  "supplier",
]);

const attachmentCategorySchema = z.enum([
  "factura",
  "orden_compra",
  "comprobante_entrega",
  "foto_material",
  "documento_proveedor",
  "supplier_refund",
  "otro",
]);

type AttachmentEntityType = z.infer<typeof attachmentEntityTypeSchema>;
type DocumentAttachmentEntityType = z.infer<
  typeof documentAttachmentEntityTypeSchema
>;

type BuildReqUser = {
  id: number;
  role: string;
  buildreqRole?: string | null;
  assignedProjectId?: number | null;
  assignedProjectIds?: number[] | null;
};

const DOCUMENT_ATTACHMENT_ENTITY_TYPES = new Set<AttachmentEntityType>(
  documentAttachmentEntityTypeSchema.options
);

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

function isDocumentAttachmentEntityType(
  entityType: AttachmentEntityType
): entityType is DocumentAttachmentEntityType {
  return DOCUMENT_ATTACHMENT_ENTITY_TYPES.has(entityType);
}

function isProcurementDocumentAttachmentEntityType(
  entityType: AttachmentEntityType
): entityType is "purchase_request" | "purchase_order" {
  return entityType === "purchase_request" || entityType === "purchase_order";
}

function throwProcurementAttachmentMutationError(error: unknown): never {
  if (error instanceof db.ProcurementAttachmentMutationError) {
    throw new TRPCError({
      code: error.reason === "not_found" ? "NOT_FOUND" : "BAD_REQUEST",
      message: error.message,
    });
  }
  throw error;
}

function throwInvoiceAttachmentReplacementError(error: unknown): never {
  if (error instanceof db.InvoiceAttachmentReplacementError) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: error.message,
    });
  }
  throw error;
}

async function deleteReplacedInvoiceFiles(
  replacedAttachments: Array<{ fileKey: string }>
) {
  await Promise.all(
    replacedAttachments.map(attachment =>
      storageDelete(attachment.fileKey).catch(error => {
        console.error(
          `[Attachments] No se pudo eliminar el adjunto reemplazado ${attachment.fileKey}`,
          error
        );
      })
    )
  );
}

function normalizeMimeType(value: string) {
  return value.split(";")[0]?.trim().toLowerCase() ?? "";
}

function getFileExtension(fileName: string) {
  const match = fileName
    .trim()
    .toLowerCase()
    .match(/\.([a-z0-9]+)$/);
  return match?.[1] ?? "";
}

function sanitizeFileName(fileName: string) {
  const trimmed = fileName.trim() || "adjunto";
  const cleaned = trimmed
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return cleaned.slice(0, 140) || "adjunto";
}

function hasPdfSignature(buffer: Buffer) {
  return (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  );
}

function hasJpegSignature(buffer: Buffer) {
  return (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  );
}

function hasPngSignature(buffer: Buffer) {
  return (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  );
}

function hasWebpSignature(buffer: Buffer) {
  return (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  );
}

export function validateDocumentAttachmentFile(input: {
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}) {
  const mimeType = normalizeMimeType(input.mimeType);
  const extension = getFileExtension(input.fileName);
  const size = input.buffer.byteLength;

  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Solo se permiten archivos PDF o imagenes JPG, PNG y WebP",
    });
  }

  if (mimeType === "application/pdf") {
    if (extension !== "pdf" || !hasPdfSignature(input.buffer)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "El archivo no parece ser un PDF valido",
      });
    }
    if (size > PDF_MAX_BYTES) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "El PDF no puede superar 10 MB",
      });
    }
  }

  if (mimeType === "image/jpeg") {
    if (
      !["jpg", "jpeg"].includes(extension) ||
      !hasJpegSignature(input.buffer)
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "El archivo no parece ser una imagen JPG valida",
      });
    }
  }

  if (mimeType === "image/png") {
    if (extension !== "png" || !hasPngSignature(input.buffer)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "El archivo no parece ser una imagen PNG valida",
      });
    }
  }

  if (mimeType === "image/webp") {
    if (extension !== "webp" || !hasWebpSignature(input.buffer)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "El archivo no parece ser una imagen WebP valida",
      });
    }
  }

  if (mimeType.startsWith("image/") && size > IMAGE_MAX_BYTES) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "La imagen comprimida no puede superar 5 MB",
    });
  }

  return {
    fileName: sanitizeFileName(input.fileName),
    mimeType,
    fileSize: size,
  };
}

function assertProjectScopedAccess(
  user: BuildReqUser,
  projectId: number,
  message: string
) {
  if (
    isProjectScopedRole(user.buildreqRole) &&
    !canAccessProject(user, projectId)
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message,
    });
  }
}

function canManageInvoiceAttachments(user: BuildReqUser) {
  if (isProcurementApproverRole(user.buildreqRole)) return false;

  return (
    user.role === "admin" ||
    user.buildreqRole === "administracion_central" ||
    user.buildreqRole === "administrador_proyecto"
  );
}

function canReadSuppliers(user: BuildReqUser) {
  return (
    user.role === "admin" ||
    user.buildreqRole === "jefe_bodega_central" ||
    user.buildreqRole === "administracion_central" ||
    user.buildreqRole === "administrador_proyecto" ||
    user.buildreqRole === "bodeguero_proyecto" ||
    user.buildreqRole === "contable"
  );
}

function canManageSupplierAttachments(user: BuildReqUser) {
  if (isProcurementApproverRole(user.buildreqRole)) return false;

  return (
    user.role === "admin" ||
    user.buildreqRole === "jefe_bodega_central" ||
    user.buildreqRole === "administracion_central"
  );
}

async function assertInvoiceAttachmentAccess(
  id: number,
  user: BuildReqUser,
  action: "view" | "manage"
) {
  const detail = await db.getInvoiceById(id);
  if (!detail) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Factura no encontrada",
    });
  }

  assertProjectScopedAccess(
    user,
    detail.invoice.projectId,
    "No tiene acceso a adjuntos de facturas de otro proyecto"
  );
  if (action === "manage") {
    if (!canManageInvoiceAttachments(user)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "No tiene permisos para administrar adjuntos de facturas",
      });
    }
    assertUnrestrictedInvoiceEdit(detail);
    if (
      detail.invoice.status !== "borrador" &&
      detail.invoice.status !== "rechazada"
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "Solo se pueden modificar adjuntos de facturas en borrador o rechazadas",
      });
    }
  }
}

function canAccessPurchaseOrders(user: BuildReqUser) {
  return (
    isProcurementApproverRole(user.buildreqRole) ||
    user.role === "admin" ||
    user.buildreqRole === "administracion_central" ||
    user.buildreqRole === "administrador_proyecto" ||
    user.buildreqRole === "bodeguero_proyecto" ||
    user.buildreqRole === "jefe_bodega_central"
  );
}

function canReadPurchaseOrders(user: BuildReqUser) {
  return canAccessPurchaseOrders(user) || user.buildreqRole === "contable";
}

function canManagePurchaseOrderAttachments(user: BuildReqUser) {
  if (isProcurementApproverRole(user.buildreqRole)) return false;
  return (
    user.role === "admin" ||
    user.buildreqRole === "administracion_central" ||
    user.buildreqRole === "administrador_proyecto"
  );
}

async function assertPurchaseOrderAttachmentAccess(
  id: number,
  user: BuildReqUser,
  action: "view" | "manage"
) {
  const detail = await db.getPurchaseOrderById(id);
  if (!detail) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Orden de compra no encontrada",
    });
  }

  if (!canReadPurchaseOrders(user)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene acceso a órdenes de compra",
    });
  }
  assertProjectScopedAccess(
    user,
    detail.purchaseOrder.projectId,
    "No tiene acceso a adjuntos de órdenes de compra de otro proyecto"
  );
  if (
    isProcurementApproverRole(user.buildreqRole) &&
    detail.approvalHistory.length === 0 &&
    !purchaseOrderRequiresApproval(
      detail.purchaseOrder.currency,
      detail.summary.total
    )
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Esta orden no requiere aprobación",
    });
  }

  if (action === "manage") {
    if (!canManagePurchaseOrderAttachments(user)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "No tiene permisos para administrar adjuntos de órdenes de compra",
      });
    }
    if (
      !isPurchaseOrderDraftLike(
        detail.purchaseOrder.status,
        detail.purchaseOrder.approvalStatus
      ) &&
      (detail.purchaseOrder.approvalStatus === "aprobada" ||
        [
          "pendiente_aprobacion",
          "aprobada",
          "rechazada",
          "recibida",
          "anulada",
        ].includes(detail.purchaseOrder.status))
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "La orden ya no permite modificar adjuntos",
      });
    }
  }
  return detail;
}

async function assertPurchaseOrderAdvanceAttachmentAccess(
  id: number,
  user: BuildReqUser,
  action: "view" | "manage"
) {
  const [detail] = await listPurchaseOrderAdvances({
    advanceId: id,
    includeCancelled: true,
  });
  if (!detail) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Anticipo a proveedor no encontrado",
    });
  }
  assertProjectScopedAccess(
    user,
    detail.advance.projectId,
    "No tiene acceso a adjuntos de anticipos de otro proyecto"
  );
  const canUseTreasury =
    user.role === "admin" ||
    [
      "administracion_central",
      "administrador_proyecto",
      "financiero",
      "contable",
    ].includes(user.buildreqRole ?? "");
  if (!canUseTreasury) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene acceso a anticipos de órdenes de compra",
    });
  }
  if (
    action === "manage" &&
    !(
      user.role === "admin" ||
      ["administracion_central", "administrador_proyecto"].includes(
        user.buildreqRole ?? ""
      )
    )
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene permisos para administrar este soporte",
    });
  }
}

function canAccessReceipts(user: BuildReqUser) {
  if (isProcurementApproverRole(user.buildreqRole)) return false;

  return (
    user.role === "admin" ||
    user.buildreqRole === "jefe_bodega_central" ||
    user.buildreqRole === "administracion_central" ||
    user.buildreqRole === "administrador_proyecto" ||
    user.buildreqRole === "bodeguero_proyecto"
  );
}

function canReadReceipts(user: BuildReqUser) {
  return canAccessReceipts(user) || user.buildreqRole === "contable";
}

function canManageReceiptAttachments(user: BuildReqUser) {
  return canAccessReceipts(user);
}

async function assertReceiptAttachmentAccess(
  id: number,
  user: BuildReqUser,
  action: "view" | "manage"
) {
  const detail = await db.getReceiptById(id);
  if (!detail) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Recepcion no encontrada",
    });
  }

  if (!canReadReceipts(user)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene acceso a recepciones",
    });
  }
  if (detail.receipt.projectId) {
    assertProjectScopedAccess(
      user,
      detail.receipt.projectId,
      "No tiene acceso a adjuntos de recepciones de otro proyecto"
    );
  }

  if (action === "manage" && !canManageReceiptAttachments(user)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene permisos para administrar adjuntos de recepciones",
    });
  }
}

async function assertWarehouseExitAttachmentAccess(
  id: number,
  user: BuildReqUser,
  action: "view" | "manage"
) {
  if (!canManageWarehouseExits(user)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene acceso a salidas de bodega",
    });
  }
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Identificador de salida de bodega inválido",
    });
  }

  const warehouseExit = await db.getWarehouseExitAttachmentTarget(id);
  if (!warehouseExit) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Salida de bodega no encontrada",
    });
  }
  assertWarehouseExitProjectAccess(user, warehouseExit.projectId);
  if (action === "manage") {
    assertWarehouseExitAttachmentsMutable(warehouseExit.status);
  }
}

async function mirrorReceiptAttachmentToInvoice(params: {
  receiptId: number;
  fileName: string;
  buffer: Buffer;
  mimeType: string;
  fileSize: number;
  uploadedById: number;
}) {
  const detail = await db.getReceiptById(params.receiptId);
  const invoice = detail?.invoice;
  if (!invoice || !["borrador", "rechazada"].includes(invoice.status)) return;

  const fileKey = `buildreq/invoice/${invoice.id}/${nanoid()}-${params.fileName}`;
  const { url } = await storagePut(fileKey, params.buffer, params.mimeType);

  try {
    const result = await db.replaceInvoiceAttachments({
      entityType: "invoice",
      entityId: invoice.id,
      fileName: params.fileName,
      fileKey,
      fileUrl: url,
      mimeType: params.mimeType,
      fileSize: params.fileSize,
      category: "factura",
      uploadedById: params.uploadedById,
    });
    await deleteReplacedInvoiceFiles(result.replacedAttachments);
  } catch (error) {
    await storageDelete(fileKey).catch(() => undefined);
    if (error instanceof db.InvoiceAttachmentReplacementError) {
      return;
    }
    throw error;
  }
}

function canAccessPurchaseRequests(user: BuildReqUser) {
  return (
    isProcurementApproverRole(user.buildreqRole) ||
    user.role === "admin" ||
    user.buildreqRole === "jefe_bodega_central" ||
    user.buildreqRole === "administracion_central" ||
    user.buildreqRole === "administrador_proyecto" ||
    user.buildreqRole === "bodeguero_proyecto"
  );
}

function canManagePurchaseRequestAttachments(user: BuildReqUser) {
  if (isProcurementApproverRole(user.buildreqRole)) return false;
  return canAccessPurchaseRequests(user);
}

async function assertPurchaseRequestAttachmentAccess(
  id: number,
  user: BuildReqUser,
  action: "view" | "manage"
) {
  const detail = await db.getPurchaseRequestById(id);
  if (!detail) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Solicitud de compra no encontrada",
    });
  }

  if (!canAccessPurchaseRequests(user)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene acceso a solicitudes de compra",
    });
  }
  const purchaseRequestProjectIds = Array.from(
    new Set([
      detail.purchaseRequest.projectId,
      ...(detail.sourceProjects ?? []).map((project: any) => project?.id),
      ...(detail.items ?? []).map((item: any) => item?.sourceProject?.id),
    ])
  ).filter(
    (projectId): projectId is number =>
      Number.isInteger(projectId) && Number(projectId) > 0
  );
  for (const projectId of purchaseRequestProjectIds) {
    assertProjectScopedAccess(
      user,
      projectId,
      "No tiene acceso a adjuntos de solicitudes de compra de otro proyecto"
    );
  }

  if (action === "manage") {
    if (!canManagePurchaseRequestAttachments(user)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "No tiene permisos para administrar adjuntos de solicitudes de compra",
      });
    }
    if (
      !isPurchaseRequestDraftLike(
        detail.purchaseRequest.status,
        detail.purchaseRequest.approvalStatus
      )
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "La solicitud de compra ya no permite modificar adjuntos",
      });
    }
  }
}

function canAccessMaterialRequest(user: BuildReqUser, request: any) {
  if (user.buildreqRole === "ingeniero_residente") {
    return request.requestedById === user.id;
  }
  if (
    isSuperintendentFamilyRole(user.buildreqRole) ||
    user.buildreqRole === "administrador_proyecto" ||
    user.buildreqRole === "bodeguero_proyecto"
  ) {
    return canAccessProject(user, request.projectId);
  }
  if (user.role === "admin") return true;
  return (
    user.buildreqRole === "jefe_bodega_central" ||
    user.buildreqRole === "administracion_central"
  );
}

function canManageMaterialRequestAttachment(user: BuildReqUser, request: any) {
  if (isProcurementApproverRole(user.buildreqRole)) return false;
  if (!canAccessMaterialRequest(user, request)) return false;
  return ![
    "anulada",
    "cerrada",
    "cerrada_incompleta",
    "flujo_completado",
    "rechazada",
  ].includes(String(request.status ?? ""));
}

async function assertMaterialRequestAttachmentAccess(
  id: number,
  user: BuildReqUser,
  action: "view" | "manage"
) {
  const detail = await db.getMaterialRequestById(id);
  if (!detail) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Requisicion no encontrada",
    });
  }

  if (!canAccessMaterialRequest(user, detail.request)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene acceso a adjuntos de esta requisicion",
    });
  }

  if (
    action === "manage" &&
    !canManageMaterialRequestAttachment(user, detail.request)
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "No tiene permisos para administrar adjuntos de esta requisicion",
    });
  }
}

async function assertTransferRequestAttachmentAccess(
  id: number,
  user: BuildReqUser,
  action: "view" | "manage"
) {
  const detail = await db.getTransferRequestById(id);
  if (!detail) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Solicitud de traslado no encontrada",
    });
  }
  if (action === "manage" && isProcurementApproverRole(user.buildreqRole)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "No tiene permisos para administrar adjuntos de solicitudes de traslado",
    });
  }
}

async function assertSupplierAttachmentAccess(
  id: number,
  user: BuildReqUser,
  action: "view" | "manage"
) {
  const supplier = await db.getSupplierById(id);
  if (!supplier) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Proveedor no encontrado",
    });
  }

  if (!canReadSuppliers(user)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene acceso a documentos del proveedor",
    });
  }

  if (action === "manage" && !canManageSupplierAttachments(user)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene permisos para administrar documentos del proveedor",
    });
  }
}

async function assertDocumentAttachmentAccess(
  entityType: DocumentAttachmentEntityType,
  entityId: number,
  user: BuildReqUser,
  action: "view" | "manage"
) {
  switch (entityType) {
    case "financial_note": {
      const detail = await getFinancialNote(entityId, user);
      assertFinancialNoteAccess(
        detail.note,
        user,
        action === "manage" ? "prepare" : "view"
      );
      if (
        action === "manage" &&
        !["borrador", "rechazada"].includes(detail.note.status)
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Solo se modifican adjuntos en borrador o rechazados",
        });
      return;
    }
    case "invoice":
      return assertInvoiceAttachmentAccess(entityId, user, action);
    case "purchase_order":
      return assertPurchaseOrderAttachmentAccess(entityId, user, action);
    case "purchase_order_advance":
      return assertPurchaseOrderAdvanceAttachmentAccess(entityId, user, action);
    case "quality_retention_release": {
      const detail = await getQualityRetentionReleaseById(entityId);
      if (!detail) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Liberación de retención no encontrada",
        });
      }
      if (!canAccessProject(user, detail.invoice.projectId)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "No tiene acceso al proyecto de esta liberación",
        });
      }
      if (
        action === "manage" &&
        user.role !== "admin" &&
        user.buildreqRole !== "administracion_central" &&
        !(
          user.buildreqRole === "administrador_proyecto" &&
          detail.release.status === "pending_approval"
        )
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "No puede administrar adjuntos de esta liberación",
        });
      }
      return;
    }
    case "receipt":
      return assertReceiptAttachmentAccess(entityId, user, action);
    case "warehouse_exit":
      return assertWarehouseExitAttachmentAccess(entityId, user, action);
    case "purchase_request":
      return assertPurchaseRequestAttachmentAccess(entityId, user, action);
    case "material_request":
      return assertMaterialRequestAttachmentAccess(entityId, user, action);
    case "transfer_request":
      return assertTransferRequestAttachmentAccess(entityId, user, action);
    case "supplier":
      return assertSupplierAttachmentAccess(entityId, user, action);
    default:
      return undefined;
  }
}

async function assertAttachmentRecordAccess(
  attachmentId: number,
  user: BuildReqUser,
  action: "view" | "manage"
) {
  const attachment = await db.getAttachmentById(attachmentId);
  if (!attachment) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Adjunto no encontrado",
    });
  }

  if (
    isDocumentAttachmentEntityType(
      attachment.entityType as AttachmentEntityType
    )
  ) {
    await assertDocumentAttachmentAccess(
      attachment.entityType as DocumentAttachmentEntityType,
      attachment.entityId,
      user,
      action
    );
  } else if (
    action === "manage" &&
    isProcurementApproverRole(user.buildreqRole)
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene permisos para administrar este adjunto",
    });
  }
  if (
    action === "manage" &&
    attachment.entityType === "transfer_request" &&
    user.role !== "admin" &&
    attachment.uploadedById !== user.id
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Solo puede eliminar adjuntos de traslado subidos por su usuario",
    });
  }

  return attachment;
}

function attachmentProcedure(message: string) {
  return publicProcedure
    .use(async ({ next, path }) => {
      const result = await next();
      if (result.ok || result.error.code !== "INTERNAL_SERVER_ERROR") {
        return result;
      }

      const cause = result.error.cause as
        | { code?: unknown; cause?: { code?: unknown } }
        | undefined;
      const code = cause?.cause?.code ?? cause?.code;
      console.error("[Attachments] Operation failed", {
        path,
        sqlState:
          typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)
            ? code
            : undefined,
      });
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message });
    })
    .concat(procurementProcedure);
}

export const attachmentsRouter = router({
  getByEntity: attachmentProcedure(
    "No se pudieron cargar los documentos adjuntos. Vuelva a intentarlo."
  )
    .input(
      z.object({
        entityType: attachmentEntityTypeSchema,
        entityId: z.number(),
      })
    )
    .query(async ({ ctx, input }) => {
      if (isDocumentAttachmentEntityType(input.entityType)) {
        await assertDocumentAttachmentAccess(
          input.entityType,
          input.entityId,
          ctx.user,
          "view"
        );
      }
      const attachments = await db.getAttachmentsByEntity(
        input.entityType,
        input.entityId
      );
      return Promise.all(
        attachments.map(async attachment => {
          const { url } = await storageGet(attachment.fileKey);
          return { ...attachment, fileUrl: url };
        })
      );
    }),

  getDownloadUrl: attachmentProcedure("No se pudo abrir el documento adjunto.")
    .input(z.object({ id: z.number() }))
    .query(async ({ ctx, input }) => {
      const attachment = await assertAttachmentRecordAccess(
        input.id,
        ctx.user,
        "view"
      );
      const result = await storageGet(attachment.fileKey);
      return { url: result.url };
    }),

  upload: attachmentProcedure(
    "No se pudo guardar el documento adjunto. Vuelva a intentarlo."
  )
    .input(
      z.object({
        entityType: attachmentEntityTypeSchema,
        entityId: z.number(),
        fileName: z.string().trim().min(1).max(255),
        fileData: z.string().min(1),
        mimeType: z.string().trim().min(1).max(100),
        fileSize: z.number().int().positive(),
        category: attachmentCategorySchema.optional(),
        billingSupport: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.entityType === "supplier") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Use la seccion de documentos del proveedor para subir este adjunto",
        });
      }

      if (!isDocumentAttachmentEntityType(input.entityType)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Este tipo de adjunto no esta habilitado para documentos",
        });
      }

      if (input.category === "supplier_refund") {
        if (input.entityType !== "financial_note" || input.billingSupport ||
          (ctx.user.role !== "admin" && ctx.user.buildreqRole !== "administracion_central"))
          throw new TRPCError({code:"FORBIDDEN", message:"Solo Administración Central puede adjuntar el soporte del reembolso."});
        const { note } = await getFinancialNote(input.entityId,ctx.user);
        if (!note.supplierCreditEnabled || note.status !== "registrada")
          throw new TRPCError({code:"BAD_REQUEST", message:"Seleccione una nota contabilizada con crédito de proveedor."});
      } else if (input.billingSupport) {
        if (
          input.entityType !== "purchase_order" ||
          (input.category !== undefined && input.category !== "otro")
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "El respaldo de autorización debe pertenecer a una orden de compra",
          });
        }
        if (!canAuthorizePurchaseOrderBilling(ctx.user)) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Solo Administración Central puede adjuntar el respaldo de esta autorización",
          });
        }
        const detail = await assertPurchaseOrderAttachmentAccess(
          input.entityId,
          ctx.user,
          "view"
        );
        if (
          !detail.purchaseOrder.appliesContract ||
          !["emitida", "enviada", "parcialmente_recibida", "recibida"].includes(
            detail.purchaseOrder.status
          )
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "El respaldo requiere una OC con contrato emitida",
          });
        }
      } else {
        await assertDocumentAttachmentAccess(
          input.entityType,
          input.entityId,
          ctx.user,
          "manage"
        );
      }

      const buffer = Buffer.from(input.fileData, "base64");
      const validated = validateDocumentAttachmentFile({
        fileName: input.fileName,
        mimeType: input.mimeType,
        buffer,
      });
      const fileKey = `buildreq/${input.entityType}/${input.entityId}/${nanoid()}-${validated.fileName}`;

      const { url } = await storagePut(fileKey, buffer, validated.mimeType);
      const attachmentData = {
        entityType: input.entityType,
        entityId: input.entityId,
        fileName: validated.fileName,
        fileKey,
        fileUrl: url,
        mimeType: validated.mimeType,
        fileSize: validated.fileSize,
        category: input.billingSupport ? ("otro" as const) : input.category,
        uploadedById: ctx.user.id,
      };
      let result: { id: number };
      let replacedInvoiceAttachments: Array<{ fileKey: string }> = [];
      try {
        if (input.billingSupport) {
          result = await db.createPurchaseOrderBillingSupportAttachment(
            { ...attachmentData, entityType: "purchase_order" },
            ctx.user
          );
        } else if (input.entityType === "financial_note") {
          result = await createFinancialNoteAttachment(
            attachmentData,
            ctx.user
          );
        } else if (input.entityType === "invoice") {
          const replacement = await db.replaceInvoiceAttachments({
            ...attachmentData,
            entityType: "invoice",
          });
          result = replacement;
          replacedInvoiceAttachments = replacement.replacedAttachments;
        } else if (input.entityType === "warehouse_exit") {
          result = await db.createWarehouseExitAttachmentIfMutable({
            ...attachmentData,
            entityType: input.entityType,
          });
        } else if (
          isProcurementDocumentAttachmentEntityType(input.entityType)
        ) {
          result = await db.createProcurementDocumentAttachmentIfMutable({
            ...attachmentData,
            entityType: input.entityType,
          });
        } else {
          result = await db.createAttachment(attachmentData);
        }
      } catch (error) {
        try {
          await storageDelete(fileKey);
        } catch (cleanupError) {
          console.error(
            `[Attachments] No se pudo limpiar el objeto ${fileKey} tras fallar el registro`,
            cleanupError
          );
        }
        if (error instanceof db.ProcurementAttachmentMutationError) {
          throwProcurementAttachmentMutationError(error);
        }
        if (error instanceof db.InvoiceAttachmentReplacementError) {
          throwInvoiceAttachmentReplacementError(error);
        }
        throw error;
      }
      await deleteReplacedInvoiceFiles(replacedInvoiceAttachments);

      if (input.entityType === "receipt") {
        await mirrorReceiptAttachmentToInvoice({
          receiptId: input.entityId,
          fileName: validated.fileName,
          buffer,
          mimeType: validated.mimeType,
          fileSize: validated.fileSize,
          uploadedById: ctx.user.id,
        });
      }

      return { id: result.id, url, fileKey };
    }),

  delete: attachmentProcedure("No se pudo eliminar el documento adjunto.")
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const attachment = await assertAttachmentRecordAccess(
        input.id,
        ctx.user,
        "manage"
      );
      if (
        isProcurementDocumentAttachmentEntityType(
          attachment.entityType as AttachmentEntityType
        )
      ) {
        try {
          const deleted = await db.deleteProcurementDocumentAttachmentIfMutable(
            input.id
          );
          await storageDelete(deleted.attachment.fileKey);
          return { success: true };
        } catch (error) {
          throwProcurementAttachmentMutationError(error);
        }
      }
      if (attachment.entityType === "financial_note") {
        const deleted = await deleteFinancialNoteAttachment(input.id, ctx.user);
        await storageDelete(deleted.fileKey);
        return { success: true };
      }
      if (attachment.entityType === "warehouse_exit") {
        const deleted = await db.deleteWarehouseExitAttachmentIfMutable(
          attachment.id,
          attachment.entityId
        );
        await storageDelete(deleted.fileKey);
        return { success: true };
      }
      const deleted = await db.deleteAttachment(input.id);
      await storageDelete(attachment.fileKey);
      return deleted;
    }),
});
