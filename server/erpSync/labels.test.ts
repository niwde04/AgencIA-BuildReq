import { describe, expect, it } from "vitest";
import {
  ERP_SYNC_KIND_LABELS,
  ERP_SYNC_STATUS_LABELS,
  erpSyncKindLabel,
  erpSyncStatusLabel,
} from "../../client/src/lib/erp-sync-labels";

const STATUSES = ["pending", "waiting_dependency", "blocked", "uncertain", "accepted", "synced", "review", "dead"];
const KINDS = ["supplier.upsert", "item.upsert", "invoice.create", "retention.create", "credit_note.create", "payment.create", "reconciliation.create"];

describe("etiquetas de la integración SAP", () => {
  it("cada estado y tipo tiene una etiqueta en español distinta del código", () => {
    expect(Object.keys(ERP_SYNC_STATUS_LABELS).sort()).toEqual([...STATUSES].sort());
    expect(Object.keys(ERP_SYNC_KIND_LABELS).sort()).toEqual([...KINDS].sort());
    for (const s of STATUSES) expect(erpSyncStatusLabel(s)).not.toBe(s);
    for (const k of KINDS) expect(erpSyncKindLabel(k)).not.toBe(k);
    expect(erpSyncStatusLabel("blocked")).toBe("Bloqueada");
    expect(erpSyncKindLabel("invoice.create")).toBe("Factura");
  });
  it("valores desconocidos no muestran el código interno", () => {
    expect(erpSyncStatusLabel("otro_estado")).toBe("Desconocido");
    expect(erpSyncKindLabel("x.y")).toBe("Otro");
  });
});
