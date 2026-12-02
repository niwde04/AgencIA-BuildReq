import { describe, expect, it } from "vitest";
import {
  ERP_SYNC_GROUPS,
  ERP_SYNC_KIND_LABELS,
  ERP_SYNC_STATUS_LABELS,
  erpSyncKindLabel,
  erpSyncStatusLabel,
  erpTaxLabel,
  formatLempiras,
} from "../../client/src/lib/erp-sync-labels";

const STATUSES = [
  "pending", "waiting_dependency", "blocked", "uncertain", "accepted", "synced", "review", "dead",
  "awaiting_approval", "cancelled", "fix_in_sap",
];
const KINDS = ["supplier.upsert", "item.upsert", "invoice.create", "retention.create", "credit_note.create", "payment.create", "reconciliation.create"];

describe("etiquetas de la integración SAP", () => {
  it("cada estado y tipo tiene una etiqueta en español distinta del código", () => {
    expect(Object.keys(ERP_SYNC_STATUS_LABELS).sort()).toEqual([...STATUSES].sort());
    expect(Object.keys(ERP_SYNC_KIND_LABELS).sort()).toEqual([...KINDS].sort());
    for (const s of STATUSES) expect(erpSyncStatusLabel(s)).not.toBe(s);
    for (const k of KINDS) expect(erpSyncKindLabel(k)).not.toBe(k);
    expect(erpSyncStatusLabel("blocked")).toBe("Bloqueada");
    expect(erpSyncStatusLabel("awaiting_approval")).toBe("Por aprobar");
    expect(erpSyncStatusLabel("cancelled")).toBe("Anulada");
    expect(erpSyncStatusLabel("fix_in_sap")).toBe("Corregir en SAP");
    expect(erpSyncKindLabel("invoice.create")).toBe("Factura");
  });

  it("valores desconocidos no muestran el código interno", () => {
    expect(erpSyncStatusLabel("otro_estado")).toBe("Desconocido");
    expect(erpSyncKindLabel("x.y")).toBe("Otro");
    expect(erpTaxLabel("RARO")).toBe("Otro impuesto");
  });

  it("impuestos y montos legibles", () => {
    expect(erpTaxLabel("ISV15")).toBe("ISV 15 %");
    expect(erpTaxLabel("ISV18")).toBe("ISV 18 %");
    expect(erpTaxLabel("ISV4")).toBe("ISV 4 %");
    expect(erpTaxLabel("EXE")).toBe("Exento");
    expect(formatLempiras("18400.00")).toBe("L 18,400.00");
    expect(formatLempiras("160")).toBe("L 160.00");
    expect(formatLempiras(null)).toBe("—");
    expect(formatLempiras("abc")).toBe("—");
  });

  it("los grupos del monitor cubren cada estado una sola vez y empiezan por aprobar", () => {
    expect(ERP_SYNC_GROUPS[0]).toEqual({ key: "approval", label: "Por aprobar", statuses: ["awaiting_approval"] });
    const all = ERP_SYNC_GROUPS.flatMap(g => g.statuses);
    expect([...all].sort()).toEqual([...STATUSES].sort());
    expect(new Set(all).size).toBe(all.length);
  });
});
