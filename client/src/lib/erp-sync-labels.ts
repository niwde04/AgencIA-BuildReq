export const ERP_SYNC_STATUS_LABELS: Record<string, string> = {
  pending: "Pendiente",
  waiting_dependency: "Esperando datos previos",
  blocked: "Bloqueada",
  uncertain: "Por verificar",
  accepted: "Recibida por ERP Sync",
  synced: "Confirmada en SAP",
  review: "Requiere revisión",
  dead: "Reintentos agotados",
};

export const ERP_SYNC_KIND_LABELS: Record<string, string> = {
  "supplier.upsert": "Proveedor",
  "item.upsert": "Grupo financiero",
  "invoice.create": "Factura",
  "retention.create": "Retención",
  "credit_note.create": "Nota de crédito",
  "payment.create": "Pago",
  "reconciliation.create": "Conciliación",
};

export function erpSyncStatusLabel(status: string): string {
  return Object.hasOwn(ERP_SYNC_STATUS_LABELS, status)
    ? ERP_SYNC_STATUS_LABELS[status]
    : "Desconocido";
}

export function erpSyncKindLabel(kind: string): string {
  return Object.hasOwn(ERP_SYNC_KIND_LABELS, kind)
    ? ERP_SYNC_KIND_LABELS[kind]
    : "Otro";
}

// Los mensajes del servidor también pueden incluir referencias técnicas.
export function erpSyncMessageLabel(
  message: string | null | undefined
): string {
  return (message || "Sin mensaje.")
    .replace(
      /\b(?:supplier\.upsert|item\.upsert|invoice\.create|retention\.create|credit_note\.create|payment\.create|reconciliation\.create)\b/g,
      erpSyncKindLabel
    )
    .replace(
      /\b(?:pending|waiting_dependency|blocked|uncertain|accepted|synced|review|dead)\b/g,
      erpSyncStatusLabel
    )
    .replace(/\bremote_id\b/g, "Identificador en ERP Sync")
    .replace(/\bERP_SYNC_[A-Z0-9_]+\b/g, "configuración de la integración");
}
