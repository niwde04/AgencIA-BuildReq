import { describe, expect, it, vi } from "vitest";
import {
  PENDING_REMOTE_ID,
  assembleFinancialGroupBuild,
  assembleInvoiceBuild,
  assemblePaymentBuild,
  assembleRetentionBuild,
  assembleSupplierBuild,
  toBrDate,
  unsupportedBuild,
  type InvoiceSource,
  type LinkLookup,
  type PaymentSource,
  type RetentionSource,
} from "./assemble";
import { buildInvoiceClassificationPreview, invoiceErpGroup } from "./invoiceClassificationPreview";
import { captureAccountedInvoice, captureAccountedPayment } from "./capture";

const SUP = "3f2b8c1e-5a6d-4e7f-9a0b-1c2d3e4f5a6b";
const INV = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const GRP = "0a1b2c3d-4e5f-4a7b-8c9d-0e1f2a3b4c5d";

const linksFrom =
  (map: Record<string, string>): LinkLookup =>
  (type, id) =>
    map[`${type}:${id}`] ?? null;

const supplier = { id: 15, supplierCode: "PROV-15", name: "Ferretería", rtn: "0801", isActive: true, isLocal: true };
const noFiscal = { fiscalNumber: null, authorizationCode: null, rangeStart: null, rangeEnd: null, issuanceDeadline: null };

const invoice = (overrides: Partial<InvoiceSource> = {}): InvoiceSource => ({
  id: 30,
  code: "FT-023-00000030",
  currency: "HNL",
  cancelled: false,
  supplier,
  projectCode: "P-001",
  postingDate: new Date("2026-12-01T00:00:00.000Z"),
  dueDate: new Date("2026-12-31T00:00:00.000Z"),
  isFiscalDocument: true,
  fiscal: {
    fiscalNumber: "000-001-01-00001234",
    authorizationCode: "CAI",
    rangeStart: "000-001-01-00001000",
    rangeEnd: "000-001-01-00002000",
    issuanceDeadline: new Date("2027-01-31T00:00:00.000Z"),
  },
  lines: [
    { itemCode: "A1", financialGroupCode: "02030105", financialGroupDescription: "Asfalto", taxCode: "isv_15", total: "1150.0000" },
    { itemCode: "A2", financialGroupCode: "02020601", financialGroupDescription: "Alquiler", taxCode: "exe", total: "500.0000" },
  ],
  taxErpCodes: { isv_15: "ISV15", exe: "EXE" },
  ...overrides,
});

const allLinks = linksFrom({
  "supplier:15": SUP,
  "financial_group:02030105": GRP,
  "financial_group:02020601": GRP,
  "invoice:30": INV,
  "financial_group:07010201": GRP,
});

describe("toBrDate", () => {
  it("usa la parte UTC como la pantalla de facturas", () => {
    expect(toBrDate(new Date("2026-12-01T00:00:00.000Z"))).toBe("2026-12-01");
    expect(toBrDate(new Date("2026-12-01T23:30:00.000Z"))).toBe("2026-12-01");
    expect(toBrDate(null)).toBeNull();
  });
});

describe("assembleSupplierBuild y assembleFinancialGroupBuild", () => {
  it("arma o bloquea maestros", () => {
    expect(assembleSupplierBuild(supplier)).toEqual({
      kind: "ready",
      body: { code: "PROV-15", name: "Ferretería", is_active: true, is_local: true, federal_tax_id: "0801" },
      lookupCode: "PROV-15",
      review: { warnings: [] },
    });
    expect(assembleSupplierBuild(null)).toEqual({ kind: "invalid", errors: ["El proveedor ya no existe en BuildReq."] });
    expect(assembleSupplierBuild({ ...supplier, isLocal: null })).toEqual({
      kind: "invalid",
      errors: ["Falta indicar si el proveedor PROV-15 es local o extranjero."],
    });
    expect(
      assembleFinancialGroupBuild({ financialGroupCode: "07010201", financialGroupDescription: "Ret 1%", isActive: true, sapAccountCode: "2105" })
    ).toMatchObject({ kind: "ready", lookupCode: "07010201", body: { code: "07010201", sap_account_code: "2105" } });
    expect(assembleFinancialGroupBuild(null)).toEqual({ kind: "invalid", errors: ["El grupo financiero ya no existe en BuildReq."] });
  });
});

describe("assembleInvoiceBuild", () => {
  it("mantiene la compra de obra del piloto en vista previa aunque aplique el principal", () => {
    const data = invoice();
    const lines = data.lines.map(line => ({ ...line, classificationSource: "principal" as const, hasSecondaryMapping: true }));
    const result = assembleInvoiceBuild({ ...data, lines }, allLinks);
    expect(result.kind).toBe("invalid");
    if (result.kind === "invalid") expect(result.errors.join(" ")).toContain("piloto");
  });
  it("completa solo la cuenta SAP faltante desde la identidad aplicada, sin reclasificar el artículo", () => {
    const captured = { projectId: 1, articleCode: "A", principalGroupCode: "P", appliedGroupCode: "S",
      level2Code: "02", level4Code: "004", description: "Secundario", sapAccountCode: null, source: "secondary" as const };
    const principal = { code: "P", description: "Principal", level2Code: "01", level4Code: "004", account: "P-111" };
    const secondary = { code: "S", account: "S-200", level2Code: "02", level4Code: "004" };
    expect(invoiceErpGroup(captured, principal, secondary)).toMatchObject({ financialGroupCode: "S", level2Code: "02", sapAccountCode: "S-200" });
    expect(invoiceErpGroup({ ...captured, sapAccountCode: "S-100" }, principal, secondary).sapAccountCode).toBe("S-100");
    expect(invoiceErpGroup(captured, principal, principal).sapAccountCode).toBeNull();
    expect(invoiceErpGroup(captured, principal, { ...secondary, level2Code: "03" }).sapAccountCode).toBeNull();
    expect(invoiceErpGroup({ ...captured, appliedGroupCode: null }, principal, null).financialGroupCode).toBeNull();
  });
  it("previsualiza el mismo N4 e impuesto por identidad y bloquea envíos del piloto aun con vínculos", () => {
    const common = { ...invoice().lines[0], level4Code: "11060101", total: "10.0000" };
    const first = { ...common, financialGroupCode: "11060101", level2Code: "0106", sapAccountCode: "6000" };
    const second = { ...common, financialGroupCode: "1106-11060101", level2Code: "1106", sapAccountCode: null, classificationSource: "secondary" as const };
    const data = invoice({ lines: [first, second, first] });
    const preview = buildInvoiceClassificationPreview(data.lines);
    expect(preview.pilot).toBe(true);
    expect(preview.groups.map(group => [group.level2Code, group.level4Code, group.sapAccountCode, group.total])).toEqual([
      ["0106", "11060101", "6000", "20.00"], ["1106", "11060101", null, "10.00"],
    ]);
    expect(preview.messages).toEqual([expect.stringContaining("N2 1106, N4 11060101")]);
    expect(assembleInvoiceBuild(data, () => GRP)).toMatchObject({ kind: "invalid", errors: [expect.stringContaining("piloto")] });
    expect(assembleFinancialGroupBuild({ financialGroupCode: "1106-11060101", level4Code: "11060101",
      financialGroupDescription: "Inventario", sapAccountCode: "6001", isActive: true })).toMatchObject({ kind: "invalid" });
  });

  it("con todo vinculado queda lista", () => {
    const r = assembleInvoiceBuild(invoice(), allLinks);
    expect(r.kind).toBe("ready");
    if (r.kind !== "ready") return;
    expect(r.lookupCode).toBe("FT-023-00000030");
    expect(r.body).toMatchObject({
      code: "FT-023-00000030",
      supplier_id: SUP,
      posting_date: "2026-12-01",
      due_date: "2026-12-31",
      fiscal_info: { issuance_deadline: "2027-01-31", authorization_code: "CAI" },
    });
    expect(JSON.stringify(r.body)).not.toContain(PENDING_REMOTE_ID);
  });

  it("una factura no fiscal va sin datos fiscales aunque tenga campos", () => {
    const r = assembleInvoiceBuild(invoice({ isFiscalDocument: false }), allLinks);
    expect(r.kind === "ready" && (r.body as { fiscal_info: unknown }).fiscal_info).toBeNull();
  });

  it("espera al proveedor y a los grupos sin vínculo, en orden", () => {
    const r = assembleInvoiceBuild(invoice(), linksFrom({ "financial_group:02020601": GRP }));
    expect(r).toEqual({
      kind: "waiting",
      message: "El proveedor PROV-15 todavía no está registrado en ERP Sync. Faltan grupos financieros en ERP Sync: 02030105.",
      dependencies: [
        { kind: "supplier.upsert", entityType: "supplier", entityId: "15" },
        { kind: "item.upsert", entityType: "financial_group", entityId: "02030105" },
      ],
    });
  });

  it("los datos inválidos ganan sobre las dependencias", () => {
    const r = assembleInvoiceBuild(invoice({ currency: "USD" }), linksFrom({}));
    expect(r).toEqual({
      kind: "invalid",
      errors: ["Las facturas en USD todavía no se pueden enviar: ERP Sync no tiene campo de moneda."],
    });
  });

  it("factura inexistente, anulada o sin proveedor", () => {
    expect(assembleInvoiceBuild(null, allLinks)).toEqual({ kind: "invalid", errors: ["La factura ya no existe en BuildReq."] });
    expect(assembleInvoiceBuild(invoice({ cancelled: true }), allLinks)).toEqual({ kind: "invalid", errors: ["La factura está anulada en BuildReq."] });
    expect(assembleInvoiceBuild(invoice({ supplier: null }), allLinks)).toEqual({ kind: "invalid", errors: ["La factura no tiene proveedor."] });
  });
});

const retention = (overrides: Partial<RetentionSource> = {}): RetentionSource => ({
  invoiceId: 30,
  code: "RT-000123",
  cancelled: false,
  projectCode: "P-001",
  documentDate: new Date("2026-12-02T00:00:00.000Z"),
  fiscal: noFiscal,
  lines: [
    { retentionCode: "RT01", percentage: "1.0000", amount: "100.0000" },
    { retentionCode: "RT01", percentage: "1.0000", amount: "60.0050" },
  ],
  retentionGroups: { RT01: { code: "07010201", description: "Retención ISR 1%" } },
  ...overrides,
});

describe("assembleRetentionBuild", () => {
  it("agrupa por código, suma exacto y conserva el total esperado", () => {
    expect(assembleRetentionBuild(retention(), allLinks)).toEqual({
      kind: "ready",
      body: {
        code: "RT-000123",
        invoice_id: INV,
        project: "P-001",
        posting_date: "2026-12-02",
        due_date: "2026-12-02",
        fiscal_info: null,
        lines: [{ item_code: "07010201", item_description: "Retención ISR 1%", percentage: "1" }],
      },
      lookupCode: "RT-000123",
      expectedTotal: "160.01",
      review: {
        brTotal: "160.01",
        sendTotal: "160.01",
        warnings: ["ERP Sync calcula el monto con el porcentaje; se comparará con L 160.01 cuando SAP lo confirme."],
      },
    });
  });

  it("espera a la factura y al grupo de la retención", () => {
    expect(assembleRetentionBuild(retention(), linksFrom({}))).toEqual({
      kind: "waiting",
      message: "La factura todavía no está registrada en ERP Sync. Faltan grupos financieros en ERP Sync: 07010201.",
      dependencies: [
        { kind: "invoice.create", entityType: "invoice", entityId: "30" },
        { kind: "item.upsert", entityType: "financial_group", entityId: "07010201" },
      ],
    });
  });

  it("bloquea porcentajes distintos del mismo código y retenciones sin grupo", () => {
    expect(
      assembleRetentionBuild(
        retention({ lines: [
          { retentionCode: "RT01", percentage: "1.0000", amount: "1" },
          { retentionCode: "RT01", percentage: "2.0000", amount: "1" },
        ] }),
        allLinks
      )
    ).toEqual({ kind: "invalid", errors: ["La retención RT01 tiene porcentajes distintos en la misma factura."] });
    expect(
      assembleRetentionBuild(retention({ lines: [{ retentionCode: "RT10", percentage: "10", amount: "1" }] }), allLinks)
    ).toEqual({ kind: "invalid", errors: ["La retención RT10 no tiene grupo financiero asignado."] });
    expect(assembleRetentionBuild(retention({ cancelled: true }), allLinks)).toEqual({
      kind: "invalid",
      errors: ["La retención está anulada en BuildReq."],
    });
    expect(assembleRetentionBuild(null, allLinks)).toEqual({ kind: "invalid", errors: ["La retención ya no existe en BuildReq."] });
  });
});

const payment = (overrides: Partial<PaymentSource> = {}): PaymentSource => ({
  id: 42,
  code: "PAG-00000042",
  currency: "HNL",
  cancelled: false,
  supplier,
  projectCode: "P-001",
  postingDate: new Date("2026-12-03T00:00:00.000Z"),
  transferDate: new Date("2026-12-03T00:00:00.000Z"),
  bankReference: "TRX-1",
  transferAccount: "1101-02",
  total: "1000.0000",
  allocations: [{ invoiceId: 30, amount: "1000.0000" }],
  ...overrides,
});

describe("assemblePaymentBuild", () => {
  it("con todo vinculado queda listo", () => {
    expect(assemblePaymentBuild(payment(), allLinks)).toMatchObject({
      kind: "ready",
      lookupCode: "PAG-00000042",
      body: { supplier_id: SUP, allocations: [{ invoice_id: INV, amount: "1000.00" }], transfer_date: "2026-12-03" },
    });
  });
  it("sin cuenta de origen se bloquea", () => {
    expect(assemblePaymentBuild(payment({ transferAccount: null }), allLinks)).toEqual({
      kind: "invalid",
      errors: ["Falta la cuenta bancaria de origen del pago."],
    });
  });
  it("espera al proveedor y a las facturas", () => {
    expect(assemblePaymentBuild(payment(), linksFrom({}))).toEqual({
      kind: "waiting",
      message: "El proveedor PROV-15 todavía no está registrado en ERP Sync. Faltan facturas en ERP Sync: 30.",
      dependencies: [
        { kind: "supplier.upsert", entityType: "supplier", entityId: "15" },
        { kind: "invoice.create", entityType: "invoice", entityId: "30" },
      ],
    });
  });
  it("inexistente, anulado o sin proveedor", () => {
    expect(assemblePaymentBuild(null, allLinks)).toEqual({ kind: "invalid", errors: ["El pago ya no existe en BuildReq."] });
    expect(assemblePaymentBuild(payment({ cancelled: true }), allLinks)).toEqual({ kind: "invalid", errors: ["El pago está anulado en BuildReq."] });
    expect(assemblePaymentBuild(payment({ supplier: null }), allLinks)).toEqual({ kind: "invalid", errors: ["El pago no tiene proveedor."] });
  });
});

describe("unsupportedBuild", () => {
  it("explica que todavía no está conectado", () => {
    expect(unsupportedBuild("credit_note.create")).toEqual({
      kind: "invalid",
      errors: ["El envío de notas de crédito todavía no está conectado en BuildReq."],
    });
    expect(unsupportedBuild("reconciliation.create")).toEqual({
      kind: "invalid",
      errors: ["El envío de conciliaciones todavía no está conectado en BuildReq."],
    });
  });
});

describe("captura al contabilizar", () => {
  it("con la integración apagada no ejecuta ninguna consulta", async () => {
    const tx = { execute: vi.fn(async () => ({ rows: [] })) };
    await captureAccountedInvoice(tx, 30, {});
    await captureAccountedPayment(tx, 42, { ERP_SYNC_ENABLED: "false" });
    expect(tx.execute).not.toHaveBeenCalled();
  });
  it("con la integración encendida encola dentro de la transacción recibida", async () => {
    const tx = { execute: vi.fn(async () => ({ rows: [] })) };
    await captureAccountedPayment(tx, 42, { ERP_SYNC_ENABLED: "true" });
    expect(tx.execute).toHaveBeenCalled();
    const before = tx.execute.mock.calls.length;
    await captureAccountedInvoice(tx, 30, { ERP_SYNC_ENABLED: "true" });
    expect(tx.execute.mock.calls.length).toBeGreaterThan(before);
  });
});
