export const ERP_SYNC_STATUS_LABELS: Record<string, string> = {
  awaiting_approval: "Por aprobar",
  cancelled: "Anulada",
  fix_in_sap: "Corregir en SAP",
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
      /\b(?:awaiting_approval|cancelled|fix_in_sap|pending|waiting_dependency|blocked|uncertain|accepted|synced|review|dead)\b/g,
      erpSyncStatusLabel
    )
    .replace(/\b(?:ISV15|ISV18|ISV4|EXE)\b/g, erpTaxLabel)
    .replace(/\bremote_id\b/g, "Identificador en ERP Sync")
    .replace(/\bERP_SYNC_[A-Z0-9_]+\b/g, "configuración de la integración");
}

export const ERP_SYNC_GROUPS = [
  { key: "approval", label: "Por aprobar", statuses: ["awaiting_approval"] },
  {
    key: "problems",
    label: "Con problemas",
    statuses: ["blocked", "dead", "review", "uncertain"],
  },
  {
    key: "progress",
    label: "En proceso",
    statuses: ["pending", "waiting_dependency", "accepted"],
  },
  { key: "sap", label: "En SAP", statuses: ["synced"] },
  { key: "fix", label: "Corregir en SAP", statuses: ["fix_in_sap"] },
  { key: "cancelled", label: "Anuladas", statuses: ["cancelled"] },
] satisfies Array<{
  key: string;
  label: string;
  statuses: Array<
    | "awaiting_approval"
    | "blocked"
    | "dead"
    | "review"
    | "uncertain"
    | "pending"
    | "waiting_dependency"
    | "accepted"
    | "synced"
    | "fix_in_sap"
    | "cancelled"
  >;
}>;

export function erpTaxLabel(code: string): string {
  const labels: Record<string, string> = {
    ISV15: "ISV 15 %",
    ISV18: "ISV 18 %",
    ISV4: "ISV 4 %",
    EXE: "Exento",
  };
  return Object.hasOwn(labels, code) ? labels[code] : "Otro impuesto";
}

export function formatLempiras(amount: string | null | undefined): string {
  if (!amount?.trim() || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(amount.trim()))
    return "—";
  const value = Number(amount);
  return Number.isFinite(value)
    ? "L " +
        value.toLocaleString("es-HN", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })
    : "—";
}
