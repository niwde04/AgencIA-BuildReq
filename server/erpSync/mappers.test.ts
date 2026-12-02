import { describe, expect, it } from "vitest";
import {
  compareRetentionTotal,
  diffSupplier,
  mapCreditNote,
  mapFinancialGroupItem,
  mapInvoice,
  mapPayment,
  mapReconciliation,
  mapRetention,
  mapSupplier,
  summarizeLines,
  type BrDocumentLine,
  type BrFiscalData,
} from "./mappers";

const SUP = "3f2b8c1e-5a6d-4e7f-9a0b-1c2d3e4f5a6b";
const INV = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const PAY = "0a1b2c3d-4e5f-4a7b-8c9d-0e1f2a3b4c5d";
const NC = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const TAX = { isv_15: "ISV15", exe: "EXE" };
const noFiscal: BrFiscalData = {
  fiscalNumber: null,
  authorizationCode: null,
  rangeStart: null,
  rangeEnd: null,
  issuanceDeadline: null,
};
const fullFiscal: BrFiscalData = {
  fiscalNumber: "000-001-01-00001234",
  authorizationCode: "CAI-ABC",
  rangeStart: "000-001-01-00001000",
  rangeEnd: "000-001-01-00002000",
  issuanceDeadline: "2027-01-31",
};
const line = (
  itemCode: string,
  group: string | null,
  taxCode: string,
  total: string,
  description: string | null = group ? `${group}-Desc` : null
): BrDocumentLine => ({
  itemCode,
  financialGroupCode: group,
  financialGroupDescription: description,
  taxCode,
  total,
});
const errorsOf = (r: { ok: boolean; errors?: string[] }) => (r.ok ? [] : r.errors);

describe("mapSupplier", () => {
  it("arma el proveedor", () => {
    expect(
      mapSupplier({ supplierCode: " PROV-1 ", name: " Ferretería ", rtn: " 0801 ", isActive: true, isLocal: false })
    ).toEqual({
      ok: true,
      payload: { code: "PROV-1", name: "Ferretería", is_active: true, is_local: false, federal_tax_id: "0801" },
    });
    const r = mapSupplier({ supplierCode: "P", name: "N", rtn: "  ", isActive: false, isLocal: true });
    expect(r.ok && r.payload.federal_tax_id).toBeNull();
  });
  it("junta todos los errores", () => {
    expect(errorsOf(mapSupplier({ supplierCode: null, name: "", rtn: null, isActive: true, isLocal: null }))).toEqual([
      "El proveedor no tiene código.",
      "El proveedor sin código no tiene nombre.",
      "Falta indicar si el proveedor sin código es local o extranjero.",
    ]);
    expect(errorsOf(mapSupplier({ supplierCode: "PROV-9", name: "X", rtn: null, isActive: true, isLocal: null }))).toEqual([
      "Falta indicar si el proveedor PROV-9 es local o extranjero.",
    ]);
  });
});

describe("diffSupplier", () => {
  it("lista los campos distintos en orden fijo", () => {
    const local = { code: "P", name: "Nuevo", is_active: true, is_local: true, federal_tax_id: null };
    const remote = {
      id: SUP, code: "P", name: "Viejo", is_active: false, is_local: true,
      federal_tax_id: "", created_at: "2026-12-01", sap_card_code: null,
    };
    expect(diffSupplier(local, remote)).toEqual(["name", "is_active"]);
    expect(diffSupplier({ ...local, name: "Viejo", is_active: false }, remote)).toEqual([]);
    expect(diffSupplier({ ...local, federal_tax_id: "0801" }, remote)).toEqual(["name", "is_active", "federal_tax_id"]);
  });
});

describe("mapFinancialGroupItem", () => {
  it("usa el grupo financiero como ítem", () => {
    expect(
      mapFinancialGroupItem({
        financialGroupCode: "07010201",
        financialGroupDescription: " 07010201-Impuestos corrientes-Retención ISR 1% ",
        isActive: true,
        sapAccountCode: "2105-01",
      })
    ).toEqual({
      ok: true,
      payload: {
        code: "07010201",
        description: "07010201-Impuestos corrientes-Retención ISR 1%",
        is_active: true,
        sap_account_code: "2105-01",
        invoice_eligible: true,
        credit_note_eligible: true,
      },
    });
  });
  it("bloquea sin cuenta SAP", () => {
    expect(
      errorsOf(mapFinancialGroupItem({ financialGroupCode: "02020601", financialGroupDescription: "X", isActive: true, sapAccountCode: " " }))
    ).toEqual(["El grupo financiero 02020601 no tiene cuenta SAP."]);
  });
});

describe("summarizeLines", () => {
  it("agrupa por grupo e impuesto, en orden de aparición, redondeando solo la suma", () => {
    const r = summarizeLines(
      [
        line("A1", "02030105", "isv_15", "100.0025"),
        line("A2", "02020601", "exe", "50.0000"),
        line("A3", "02030105", "isv_15", "100.0025"),
        line("A4", "02030105", "exe", "10.0000"),
      ],
      TAX
    );
    expect(r).toEqual({
      ok: true,
      payload: [
        { item_code: "02030105", item_description: "02030105-Desc", quantity: "1", tax_code: "ISV15", gross_total: "200.01" },
        { item_code: "02020601", item_description: "02020601-Desc", quantity: "1", tax_code: "EXE", gross_total: "50.00" },
        { item_code: "02030105", item_description: "02030105-Desc", quantity: "1", tax_code: "EXE", gross_total: "10.00" },
      ],
    });
    // Si se redondeara cada línea: 100.00 + 100.00 = 200.00. La suma exacta 200.005 redondea a 200.01.
  });
  it("usa el código como descripción si falta y omite grupos en cero", () => {
    const r = summarizeLines(
      [line("A1", "01", "exe", "10", null), line("A2", "02", "exe", "0.0040")],
      TAX
    );
    expect(r).toEqual({
      ok: true,
      payload: [{ item_code: "01", item_description: "01", quantity: "1", tax_code: "EXE", gross_total: "10.00" }],
    });
    expect(r.ok && "line_total" in r.payload[0]).toBe(false);
  });
  it("reporta artículos sin grupo una sola vez, impuestos sin código y montos inválidos", () => {
    expect(
      errorsOf(
        summarizeLines(
          [
            line("A1", null, "isv_15", "1"),
            line("A1", null, "isv_15", "2"),
            line("A2", "01", "isv_18", "1"),
            line("A3", "01", "exe", "1,5"),
          ],
          TAX
        )
      )
    ).toEqual([
      "El artículo A1 no tiene grupo financiero.",
      "El impuesto isv_18 no tiene código ERP.",
      "El total del artículo A3 no es un monto válido.",
    ]);
  });
  it("bloquea sumas negativas, documentos vacíos y montos en cero", () => {
    expect(errorsOf(summarizeLines([], TAX))).toEqual(["El documento no tiene líneas."]);
    expect(errorsOf(summarizeLines([line("A1", "01", "exe", "-5"), line("A2", "01", "exe", "2")], TAX))).toEqual([
      "El grupo 01 con impuesto EXE suma un total negativo (-3.00).",
    ]);
    expect(errorsOf(summarizeLines([line("A1", "01", "exe", "0")], TAX))).toEqual([
      "El documento no tiene montos que enviar.",
    ]);
  });
});

const invoiceInput = () => ({
  code: "FT-023-00000030",
  currency: "HNL",
  supplierErpId: SUP,
  supplierName: " Ferretería ",
  supplierRtn: "0801",
  projectCode: "P-001",
  postingDate: "2026-12-01",
  dueDate: "2026-12-31",
  fiscal: fullFiscal,
  lines: [line("A1", "02030105", "isv_15", "1150.0000")],
  taxErpCodes: TAX,
});

describe("mapInvoice", () => {
  it("arma la factura con datos fiscales", () => {
    expect(mapInvoice(invoiceInput())).toEqual({
      ok: true,
      payload: {
        code: "FT-023-00000030",
        supplier_id: SUP,
        supplier_name: "Ferretería",
        supplier_federal_tax_id: "0801",
        project: "P-001",
        posting_date: "2026-12-01",
        due_date: "2026-12-31",
        fiscal_info: {
          fiscal_number: "000-001-01-00001234",
          authorization_code: "CAI-ABC",
          fiscal_range_start: "000-001-01-00001000",
          fiscal_range_end: "000-001-01-00002000",
          issuance_deadline: "2027-01-31",
        },
        lines: [{ item_code: "02030105", item_description: "02030105-Desc", quantity: "1", tax_code: "ISV15", gross_total: "1150.00" }],
      },
    });
  });
  it("sin datos fiscales envía null", () => {
    const r = mapInvoice({ ...invoiceInput(), fiscal: noFiscal, supplierRtn: null });
    expect(r.ok && r.payload.fiscal_info).toBeNull();
    expect(r.ok && r.payload.supplier_federal_tax_id).toBeNull();
  });
  it("junta los errores en el orden de la especificación", () => {
    expect(
      errorsOf(
        mapInvoice({
          ...invoiceInput(),
          code: " ",
          currency: "USD",
          supplierErpId: "",
          projectCode: null,
          postingDate: "01/12/2026",
          dueDate: null,
          fiscal: { ...fullFiscal, authorizationCode: null, rangeEnd: "" },
          lines: [line("A9", null, "exe", "1")],
        })
      )
    ).toEqual([
      "La factura no tiene número BuildReq.",
      "Las facturas en USD todavía no se pueden enviar: ERP Sync no tiene campo de moneda.",
      "El proveedor todavía no está registrado en ERP Sync.",
      "La factura no tiene código de proyecto SAP.",
      "Falta la fecha de contabilización.",
      "Falta la fecha de vencimiento.",
      "Los datos fiscales están incompletos: faltan authorizationCode, rangeEnd.",
      "El artículo A9 no tiene grupo financiero.",
    ]);
  });
  it("valida la fecha límite de emisión", () => {
    expect(errorsOf(mapInvoice({ ...invoiceInput(), fiscal: { ...fullFiscal, issuanceDeadline: "31/01/2027" } }))).toEqual([
      "La fecha límite de emisión no es válida.",
    ]);
  });
});

describe("mapCreditNote", () => {
  it("arma la nota con su factura y sin datos del proveedor", () => {
    const r = mapCreditNote({
      code: "NC-1",
      currency: "HNL",
      supplierErpId: SUP,
      invoiceErpId: INV,
      projectCode: "P-001",
      postingDate: "2026-12-02",
      dueDate: "2026-12-02",
      fiscal: noFiscal,
      lines: [line("A1", "02030105", "isv_15", "115")],
      taxErpCodes: TAX,
    });
    expect(r).toEqual({
      ok: true,
      payload: {
        code: "NC-1",
        supplier_id: SUP,
        invoice_id: INV,
        project: "P-001",
        posting_date: "2026-12-02",
        due_date: "2026-12-02",
        fiscal_info: null,
        lines: [{ item_code: "02030105", item_description: "02030105-Desc", quantity: "1", tax_code: "ISV15", gross_total: "115.00" }],
      },
    });
  });
  it("usa textos de nota de crédito", () => {
    expect(
      errorsOf(
        mapCreditNote({
          code: null, currency: "USD", supplierErpId: SUP, invoiceErpId: null, projectCode: null,
          postingDate: "2026-12-02", dueDate: "2026-12-02", fiscal: noFiscal,
          lines: [line("A1", "01", "exe", "1")], taxErpCodes: TAX,
        })
      )
    ).toEqual([
      "La nota de crédito no tiene número BuildReq.",
      "Las notas de crédito en USD todavía no se pueden enviar: ERP Sync no tiene campo de moneda.",
      "La nota de crédito no tiene código de proyecto SAP.",
    ]);
  });
});

const GROUPS = {
  RT01: { code: "07010201", description: "Retención ISR 1%" },
  RT15: { code: "07010102", description: "Retenciones ISV" },
};

describe("mapRetention", () => {
  it("una línea por retención, porcentaje normalizado y total esperado", () => {
    const r = mapRetention({
      code: "RT-000123",
      invoiceErpId: INV,
      projectCode: "P-001",
      postingDate: "2026-12-01",
      dueDate: "2026-12-01",
      fiscal: noFiscal,
      lines: [
        { retentionTaxCode: "RT01", ratePercent: "1.0000", amount: "160.0000" },
        { retentionTaxCode: "RT15", ratePercent: "15.0000", amount: "360.0050" },
      ],
      retentionGroups: GROUPS,
    });
    expect(r).toEqual({
      ok: true,
      payload: {
        body: {
          code: "RT-000123",
          invoice_id: INV,
          project: "P-001",
          posting_date: "2026-12-01",
          due_date: "2026-12-01",
          fiscal_info: null,
          lines: [
            { item_code: "07010201", item_description: "Retención ISR 1%", percentage: "1" },
            { item_code: "07010102", item_description: "Retenciones ISV", percentage: "15" },
          ],
        },
        expectedTotal: "520.01",
      },
    });
  });
  it("bloquea retenciones sin grupo, porcentajes y montos inválidos", () => {
    expect(
      errorsOf(
        mapRetention({
          code: null,
          invoiceErpId: "",
          projectCode: null,
          postingDate: null,
          dueDate: "2026-12-01",
          fiscal: noFiscal,
          lines: [
            { retentionTaxCode: "RT10", ratePercent: "10", amount: "1" },
            { retentionTaxCode: "RT01", ratePercent: "0", amount: "x" },
          ],
          retentionGroups: GROUPS,
        })
      )
    ).toEqual([
      "La retención no tiene número de comprobante.",
      "La factura de la retención todavía no está registrada en ERP Sync.",
      "La retención no tiene código de proyecto SAP.",
      "Falta la fecha de contabilización.",
      "La retención RT10 no tiene grupo financiero asignado.",
      "El porcentaje de la retención RT01 no es válido.",
      "El monto de la retención RT01 no es válido.",
    ]);
    expect(
      errorsOf(
        mapRetention({
          code: "RT-1", invoiceErpId: INV, projectCode: "P", postingDate: "2026-12-01",
          dueDate: "2026-12-01", fiscal: noFiscal, lines: [], retentionGroups: GROUPS,
        })
      )
    ).toEqual(["La retención no tiene líneas."]);
  });
});

describe("compareRetentionTotal", () => {
  it("tolera un centavo", () => {
    expect(compareRetentionTotal("160.00", "160.00")).toEqual({ matches: true, difference: "0.00" });
    expect(compareRetentionTotal("160.00", "160.01")).toEqual({ matches: true, difference: "0.01" });
    expect(compareRetentionTotal("160.00", "184.00")).toEqual({ matches: false, difference: "24.00" });
    expect(compareRetentionTotal("160.00", "159.98")).toEqual({ matches: false, difference: "-0.02" });
  });
});

const paymentInput = () => ({
  code: "PAG-1",
  supplierErpId: SUP,
  projectCode: "P-001",
  currency: "HNL",
  postingDate: "2026-12-03",
  transferDate: "2026-12-03",
  bankReference: "TRX-99",
  transferAccount: "1101-02",
  total: "1000.0000",
  allocations: [
    { invoiceErpId: INV, amount: "990.0000" },
    { invoiceErpId: NC, amount: "0.0040" },
  ],
});

describe("mapPayment", () => {
  it("arma el pago y omite asignaciones en cero", () => {
    expect(mapPayment(paymentInput())).toEqual({
      ok: true,
      payload: {
        code: "PAG-1",
        supplier_id: SUP,
        project: "P-001",
        currency: "HNL",
        posting_date: "2026-12-03",
        transfer_date: "2026-12-03",
        bank_transfer_reference: "TRX-99",
        transfer_account: "1101-02",
        total: "1000.00",
        allocations: [{ invoice_id: INV, amount: "990.00" }],
      },
    });
  });
  it("un anticipo no lleva asignaciones", () => {
    const r = mapPayment({ ...paymentInput(), allocations: [], projectCode: null });
    expect(r.ok && r.payload.allocations).toEqual([]);
    expect(r.ok && r.payload.project).toBeNull();
  });
  it("bloquea sin cuenta de origen y con asignaciones de más", () => {
    expect(
      errorsOf(
        mapPayment({
          ...paymentInput(),
          code: null,
          transferDate: null,
          bankReference: " ",
          transferAccount: null,
          allocations: [
            { invoiceErpId: INV, amount: "900" },
            { invoiceErpId: NC, amount: "200" },
          ],
        })
      )
    ).toEqual([
      "El pago no tiene número BuildReq.",
      "Falta la fecha de la transferencia.",
      "El pago no tiene referencia bancaria.",
      "Falta la cuenta bancaria de origen del pago.",
      "Las asignaciones (1100.00) superan el total del pago (1000.00).",
    ]);
    expect(errorsOf(mapPayment({ ...paymentInput(), total: "0", allocations: [] }))).toEqual([
      "El total del pago no es válido.",
    ]);
    expect(errorsOf(mapPayment({ ...paymentInput(), allocations: [{ invoiceErpId: INV, amount: "-1" }] }))).toEqual([
      "Una asignación del pago no tiene un monto válido.",
    ]);
  });
});

describe("redondeo a centavos antes de comparar", () => {
  it("la conciliación se balancea con los montos que realmente se envían", () => {
    expect(
      errorsOf(
        mapReconciliation({
          externalReference: "R-1", supplierErpId: SUP, projectCode: "P", currency: "HNL", reconDate: null,
          documents: [
            { type: "invoice", erpId: INV, amount: "100.0050" },
            { type: "payment", erpId: PAY, amount: "50.0025" },
            { type: "credit_note", erpId: NC, amount: "50.0025" },
          ],
        })
      )
    ).toEqual(["La conciliación no está balanceada: diferencia 0.01."]);
  });
  it("las asignaciones del pago se comparan ya redondeadas", () => {
    expect(
      errorsOf(
        mapPayment({
          ...paymentInput(),
          total: "100.0100",
          allocations: [
            { invoiceErpId: INV, amount: "50.0050" },
            { invoiceErpId: NC, amount: "50.0050" },
          ],
        })
      )
    ).toEqual(["Las asignaciones (100.02) superan el total del pago (100.01)."]);
  });
});

describe("mapReconciliation", () => {
  const base = () => ({
    externalReference: "ANT-7-FT-30",
    supplierErpId: SUP,
    projectCode: "P-001",
    currency: "HNL",
    reconDate: null as string | null,
    documents: [
      { type: "invoice" as const, erpId: INV, amount: "1000" },
      { type: "payment" as const, erpId: PAY, amount: "600" },
      { type: "credit_note" as const, erpId: NC, amount: "400.0000" },
    ],
  });
  it("pone el signo y verifica el balance", () => {
    expect(mapReconciliation(base())).toEqual({
      ok: true,
      payload: {
        external_reference: "ANT-7-FT-30",
        supplier_id: SUP,
        project: "P-001",
        currency: "HNL",
        recon_date: null,
        documents: [
          { document_type: "invoice", document_id: INV, amount: "1000.00" },
          { document_type: "payment", document_id: PAY, amount: "-600.00" },
          { document_type: "credit_note", document_id: NC, amount: "-400.00" },
        ],
      },
    });
  });
  it("bloquea desbalances y documentos faltantes", () => {
    const unbalanced = base();
    unbalanced.documents[1].amount = "500";
    expect(errorsOf(mapReconciliation(unbalanced))).toEqual([
      "La conciliación no está balanceada: diferencia 100.00.",
    ]);
    expect(
      errorsOf(
        mapReconciliation({
          ...base(),
          externalReference: null,
          projectCode: " ",
          reconDate: "2026/12/01",
          documents: [{ type: "invoice", erpId: INV, amount: "0" }],
        })
      )
    ).toEqual([
      "La conciliación no tiene referencia.",
      "La conciliación no tiene código de proyecto SAP.",
      "La fecha de la conciliación no es válida.",
      "Un documento de la conciliación no tiene un monto válido.",
      "La conciliación necesita al menos una factura y un pago o nota de crédito.",
    ]);
  });
});
