import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DMC_COLUMNS,
  buildDmcReportPayload,
  type DmcReportSourceInvoice,
} from "@shared/dmc-report";
import { buildDmcSarReportPayload } from "@shared/dmc-sar-report";
import {
  buildDmc527Workbook,
  buildRetentionSarWorkbook,
  buildSystemInvoicesWorkbook,
  buildSystemPurchaseOrdersWorkbook,
  buildSystemWorkbook,
  buildTreasuryInvoiceSummaryWorkbook,
} from "../client/src/lib/dmc-export";
import {
  buildRetentionSarPayload,
  type RetentionSarPayload,
} from "@shared/retention-sar-report";
import {
  SYSTEM_INVOICE_HEADERS,
  buildSystemWorkbookPayload,
  buildTreasuryInvoiceSummaryPayload,
} from "@shared/system-workbook-report";
import * as XLSX from "xlsx";
import { appRouter } from "./routers";
import * as db from "./db";
import * as invoiceReportPayments from "./invoiceReportPayments";
import * as settlement from "./invoiceSettlement";
import { decimalToMinorUnits } from "@shared/money";
import type { TrpcContext } from "./_core/context";

type AuthenticatedUser = NonNullable<TrpcContext["user"]>;

function createUserContext(overrides: Partial<AuthenticatedUser> = {}) {
  const user: AuthenticatedUser = {
    id: 1,
    openId: "test-user-001",
    email: "test@buildreq.com",
    name: "Test User",
    loginMethod: "manus",
    role: "admin",
    buildreqRole: "administracion_central",
    assignedProjectId: null,
    mustChangePassword: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
    assignedProjectIds: [],
    assignedProjects: [],
    ...overrides,
  };

  return {
    user,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  } satisfies TrpcContext;
}

const validInvoiceUpdateInput = {
  id: 1,
  isFiscalDocument: true,
  cai: "338827-15203E-A419E0-63BE03-0909A6-53",
  invoiceNumber: "000-001-01-00010571",
  documentRangeStart: "000-001-01-00010000",
  documentRangeEnd: "000-001-01-00020000",
  documentDate: "2026-07-01",
  documentDueDate: "2026-07-31",
  postingDate: "2026-07-01",
  receiptDate: "2026-07-02",
  emissionDeadline: "2026-08-31",
  retentionReceiptNumber: "",
  notes: "",
};

function mockEditableInvoice(subtotal = "1000.0000") {
  vi.spyOn(db, "getInvoiceById").mockResolvedValue({
    invoice: {
      id: 1,
      projectId: 1,
      status: "borrador",
      subtotal,
      isFiscalDocument: true,
    },
    retentions: [],
    items: [],
  } as any);
  return vi.spyOn(db, "updateInvoice").mockResolvedValue({ id: 1 } as any);
}

function sarInvoice(
  overrides: Partial<DmcReportSourceInvoice> = {}
): DmcReportSourceInvoice {
  return {
    invoiceId: overrides.invoiceId ?? 100,
    invoiceDocumentNumber: overrides.invoiceDocumentNumber ?? "FT-2026-0001",
    invoiceNumber: overrides.invoiceNumber ?? "000-001-01-00000001",
    notes: overrides.notes,
    status: overrides.status ?? "borrador",
    isFiscalDocument: overrides.isFiscalDocument ?? true,
    cai: overrides.cai ?? "338827-15203E-A419E0-63BE03-0909A6-53",
    documentDate: overrides.documentDate ?? new Date("2026-07-01T12:00:00.000"),
    documentDueDate: overrides.documentDueDate ?? null,
    postingDate: overrides.postingDate ?? new Date("2026-07-02T12:00:00.000"),
    receiptDate: overrides.receiptDate ?? null,
    retentionReceiptNumber: overrides.retentionReceiptNumber ?? null,
    retentionCai: overrides.retentionCai ?? null,
    retentionDocumentDate: overrides.retentionDocumentDate ?? null,
    hasOceExemption: overrides.hasOceExemption ?? false,
    oceNumber: overrides.oceNumber ?? null,
    oceResolutionNumber: overrides.oceResolutionNumber ?? null,
    oceResolutionDate: overrides.oceResolutionDate ?? null,
    oceExemptAmount: overrides.oceExemptAmount ?? "0.0000",
    oceExemptAmount15: overrides.oceExemptAmount15 ?? null,
    oceExemptAmount18: overrides.oceExemptAmount18 ?? null,
    dmcForeignSection: overrides.dmcForeignSection ?? null,
    dmcForeignIdentification: overrides.dmcForeignIdentification ?? null,
    dmcFyducaNumber: overrides.dmcFyducaNumber ?? null,
    dmcDuaNumber: overrides.dmcDuaNumber ?? null,
    dmcImportOutsideCentralAmerica:
      overrides.dmcImportOutsideCentralAmerica ?? null,
    subtotal: overrides.subtotal ?? "100.0000",
    taxAmount: overrides.taxAmount ?? "15.0000",
    total: overrides.total ?? "115.0000",
    retentionTotal: overrides.retentionTotal ?? "0.0000",
    otherRetentionTotal: overrides.otherRetentionTotal ?? "0.0000",
    documentDiscountTotal: overrides.documentDiscountTotal ?? "0.0000",
    netPayable: overrides.netPayable ?? "115.0000",
    receiptNumber: overrides.receiptNumber ?? null,
    purchaseOrderNumber: overrides.purchaseOrderNumber ?? "OC-2026-0001",
    purchaseType: overrides.purchaseType ?? "local",
    purchaseOrderPaymentMethod: overrides.purchaseOrderPaymentMethod ?? null,
    currency: overrides.currency ?? "HNL",
    projectCode: overrides.projectCode ?? "HID",
    projectName: overrides.projectName ?? "Hidalgo",
    supplierCode: overrides.supplierCode ?? "PROV-001",
    supplierName: overrides.supplierName ?? "Proveedor Demo",
    supplierRtn: overrides.supplierRtn ?? "08019002274414",
    items: overrides.items ?? [
      {
        id: 1,
        itemName: "Compra gravada",
        taxCode: "isv_15",
        subtotal: "100.0000",
        taxAmount: "15.0000",
        total: "115.0000",
        taxBreakdown: [
          {
            taxCode: "isv_15",
            label: "ISV 15%",
            shortLabel: "ISV 15%",
            taxType: "base",
            fiscalCategory: "gravado",
            ratePercent: 15,
            rate: 0.15,
            baseAmount: 100,
            amount: 15,
            displayOrder: 20,
          },
        ],
        dmcDestination: "costo",
      },
    ],
    retentions: overrides.retentions ?? [],
    documentAdjustments: overrides.documentAdjustments ?? [],
    materialRequests: overrides.materialRequests ?? [],
    subProjectLabels: overrides.subProjectLabels ?? [],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("DMC report mapper", () => {
  it("atribuye RT15 al artículo retenido y conserva los importes históricos sin línea", () => {
    const invoice = sarInvoice({
      subtotal: 200, taxAmount: 30, total: 230, retentionTotal: 19, netPayable: 211,
      items: [
        { id: 1, itemName: "Alquiler", taxCode: "isv_15", subtotal: 100, taxAmount: 15, total: 115 },
        { id: 2, itemName: "Cemento", taxCode: "isv_15", subtotal: 100, taxAmount: 15, total: 115 },
      ],
      retentions: [
        { id: 1, invoiceItemId: 1, retentionCode: "RT15", description: "Retención 15%", baseAmount: 100, percentage: 15, amount: 15 },
        { id: 2, invoiceItemId: null, description: "ISV histórico global", amount: 4 },
      ],
    });
    const { rows } = buildDmcReportPayload([invoice]);
    expect(rows.map(row => [row.retIsv, row.totalRetencion, row.netoPagar])).toEqual([[17, 17, 98], [2, 2, 113]]);
    expect(rows[0].criterioRetIsv).toContain("RT15");
    expect(rows[1].criterioRetIsv).toBe("ISV histórico global");
    const sar = buildRetentionSarPayload([invoice], "RT15");
    expect(sar.rows[0]).toMatchObject({ retainedBase: 100, retainedBase15: 100, retainedBase18: 0 });
  });

  it("maps fiscal invoice data into DMC columns", () => {
    const payload = buildDmcReportPayload(
      [
        {
          invoiceId: 1,
          invoiceDocumentNumber: "FAC-2026-0001",
          invoiceNumber: "000-001-01-00010571",
          status: "borrador",
          isFiscalDocument: true,
          cai: "338827-15203E-A419E0-63BE03-0909A6-53",
          documentDate: new Date("2026-07-01T12:00:00"),
          documentDueDate: new Date("2026-07-31T12:00:00"),
          postingDate: new Date("2026-07-01T12:00:00"),
          receiptDate: new Date("2026-07-02T12:00:00"),
          retentionReceiptNumber: "000-001-01-00000015",
          subtotal: "1250.0000",
          taxAmount: "150.0000",
          total: "1400.0000",
          retentionTotal: "30.0000",
          netPayable: "1370.0000",
          appliedAdvanceAmount: "225.0000",
          receiptNumber: "REC-2026-0001",
          purchaseOrderNumber: "OC-2026-0001",
          purchaseOrderPaymentMethod: "linea_credito",
          projectCode: "HID",
          projectName: "Hidalgo",
          supplierCode: "PROV-001",
          supplierName: "Proveedor Demo",
          supplierRtn: "08011999123456",
          items: [
            {
              id: 10,
              itemName: "Nombre guardado de cemento",
              sapItemCode: "01010100001",
              articleDescription: "Cemento gris Portland tipo I",
              financialGroupCode: "02019901",
              financialGroupDescription: "Materiales de construcción",
              taxCode: "isv_15",
              subtotal: "1000.0000",
              taxAmount: "150.0000",
              total: "1150.0000",
              taxBreakdown: [
                {
                  taxCode: "isv_15",
                  label: "ISV 15%",
                  shortLabel: "ISV 15%",
                  taxType: "base",
                  fiscalCategory: "gravado",
                  ratePercent: 15,
                  rate: 0.15,
                  baseAmount: 1000,
                  amount: 150,
                  displayOrder: 20,
                },
              ],
            },
            {
              id: 11,
              itemName: "Nombre guardado del servicio",
              sapItemCode: "02020200002",
              articleDescription: "Servicio técnico exento",
              financialGroupCode: "02029902",
              financialGroupDescription: "Servicios técnicos",
              taxCode: "exe",
              subtotal: "250.0000",
              taxAmount: "0.0000",
              total: "250.0000",
              taxBreakdown: [
                {
                  taxCode: "exe",
                  label: "EXE - Exento",
                  shortLabel: "EXE",
                  taxType: "base",
                  fiscalCategory: "exento",
                  ratePercent: 0,
                  rate: 0,
                  baseAmount: 250,
                  amount: 0,
                  displayOrder: 10,
                },
              ],
            },
          ],
          retentions: [
            {
              id: 20,
              retentionCode: "ISR_1",
              retentionErpCode: "ISR1",
              description: "Retención ISR 1%",
              percentage: "1.0000",
              baseAmount: "1000.0000",
              amount: "10.0000",
            },
            {
              id: 21,
              retentionCode: "RET_ISV",
              retentionErpCode: "RISV",
              description: "Retención ISV",
              percentage: "15.0000",
              baseAmount: "133.3333",
              amount: "20.0000",
            },
          ],
          materialRequests: [
            {
              id: 30,
              requestNumber: "REQ-2026-0025",
              assignedFlow: "solicitud_compra",
            },
          ],
          subProjectLabels: ["SP-01 - Cimentación"],
        },
      ],
      {
        generatedAt: new Date("2026-07-09T12:00:00"),
        dateFrom: new Date("2026-07-01T00:00:00"),
        dateTo: new Date("2026-07-31T23:59:59"),
      }
    );

    const [cementRow, serviceRow] = payload.rows;
    expect(DMC_COLUMNS.map(column => column.header)).toContain("N° REGISTRO");
    expect(DMC_COLUMNS.map(column => column.header)).toContain(
      "Nombre_Grupo_Financiero"
    );
    expect(DMC_COLUMNS.map(column => column.header)).toContain("Código SAP");
    expect(payload.rows).toHaveLength(2);
    expect(payload.rows.map(row => row.numeroRegistro)).toEqual([1, 1]);
    expect(cementRow.codFinanzas).toBe("02019901");
    expect(serviceRow.codFinanzas).toBe("02029902");
    expect(cementRow.nombreGrupoFinanciero).toBe("Materiales de construcción");
    expect(serviceRow.nombreGrupoFinanciero).toBe("Servicios técnicos");
    expect(cementRow.codigoSap).toBe("01010100001");
    expect(serviceRow.codigoSap).toBe("02020200002");
    expect(cementRow.descripcionFactura).toBe("Cemento gris Portland tipo I");
    expect(serviceRow.descripcionFactura).toBe("Servicio técnico exento");
    expect(cementRow.establecimiento).toBe("000");
    expect(cementRow.puntoEmision).toBe("001");
    expect(cementRow.tipoDocumento).toBe("01");
    expect(cementRow.correlativo).toBe("00010571");
    expect(cementRow.diasCredito).toBe(30);
    expect(cementRow.baseIsv15).toBe(1000);
    expect(cementRow.baseIsv0).toBe(0);
    expect(serviceRow.baseIsv15).toBe(0);
    expect(serviceRow.baseIsv0).toBe(250);
    expect(cementRow.anticipo).toBe(225);
    expect(serviceRow.anticipo).toBe(225);
    expect(cementRow.isv15).toBe(150);
    expect(serviceRow.isv15).toBe(0);
    expect(
      payload.rows.reduce((sum, row) => sum + Number(row.totalRetencion), 0)
    ).toBe(30);
    expect(
      payload.rows.reduce((sum, row) => sum + Number(row.netoPagar), 0)
    ).toBe(1370);
    expect(cementRow.job).toBe("REQ-2026-0025");
    expect(cementRow.actividadFlujo).toBe("Solicitud de compra");
    expect(cementRow.level3).toBe("SP-01 - Cimentación");
    expect(payload.summary.invoiceCount).toBe(1);
    expect(cementRow.moneda).toBe("HNL");
    expect(payload.summary.totalsByCurrency).toEqual([
      expect.objectContaining({
        currency: "HNL",
        invoiceCount: 1,
        totalFactura: 1400,
      }),
    ]);
  });

  it("keeps HNL and USD totals separated without applying exchange rates", () => {
    const payload = buildDmcReportPayload([
      sarInvoice({
        invoiceId: 10,
        currency: "HNL",
        total: "115.0000",
        netPayable: "115.0000",
      }),
      sarInvoice({
        invoiceId: 11,
        currency: "USD",
        total: "115.0000",
        netPayable: "115.0000",
      }),
    ]);

    expect(payload.rows.map(row => row.moneda)).toEqual(["HNL", "USD"]);
    expect(payload.summary.totalsByCurrency).toEqual([
      expect.objectContaining({ currency: "HNL", totalFactura: 115 }),
      expect.objectContaining({ currency: "USD", totalFactura: 115 }),
    ]);
  });

  it("uses OCE exempt amount as DMC base 0 and keeps resolution in observation", () => {
    const payload = buildDmcReportPayload([
      {
        invoiceId: 2,
        invoiceDocumentNumber: "FAC-2026-0002",
        invoiceNumber: "000-001-01-00010572",
        status: "borrador",
        isFiscalDocument: true,
        documentDate: new Date("2026-07-02T12:00:00"),
        documentDueDate: new Date("2026-07-15T12:00:00"),
        subtotal: "500.0000",
        taxAmount: "0.0000",
        total: "500.0000",
        retentionTotal: "0.0000",
        netPayable: "500.0000",
        receiptNumber: "REC-2026-0002",
        hasOceExemption: true,
        oceResolutionNumber: "RES-123-2026",
        oceResolutionDate: new Date("2026-07-01T12:00:00"),
        oceExemptAmount: "325.5000",
        items: [
          {
            id: 12,
            itemName: "Compra con OCE",
            taxCode: "exe",
            subtotal: "500.0000",
            taxAmount: "0.0000",
            total: "500.0000",
            taxBreakdown: [],
          },
        ],
        retentions: [],
        materialRequests: [],
        subProjectLabels: [],
      },
    ]);

    expect(payload.rows[0].baseIsv0).toBe(325.5);
    expect(payload.rows[0].totalBase).toBe(325.5);
    expect(payload.rows[0].observacion).toContain("RES-123-2026");
  });
});

describe("DMC SAR 527 report mapper", () => {
  it("splits local, FYDUCA, and import invoices into official sections", () => {
    const payload = buildDmcSarReportPayload([
      sarInvoice({
        invoiceId: 1,
        invoiceNumber: "000-001-01-00000001",
      }),
      sarInvoice({
        invoiceId: 2,
        dmcForeignSection: "fyduca",
        dmcForeignIdentification: "P-CA-002",
        dmcFyducaNumber: "FY-0002",
      }),
      sarInvoice({
        invoiceId: 3,
        dmcForeignSection: "importacion",
        dmcForeignIdentification: "PASS-003",
        dmcDuaNumber: "DUA-0003",
        dmcImportOutsideCentralAmerica: true,
      }),
    ]);

    expect(payload.section52752).toHaveLength(1);
    expect(payload.section52752[0].documentClass).toBe("FA");
    expect(payload.section52753[0].fyducaNumber).toBe("FY-0002");
    expect(payload.section52754[0]).toMatchObject({
      duaNumber: "DUA-0003",
      base15: 0,
      base15OutsideCentralAmerica: 100,
    });
    expect(payload.summary).toMatchObject({
      invoiceCount: 3,
      section52752Count: 1,
      section52753Count: 1,
      section52754Count: 1,
    });
    expect(payload.canExport).toBe(true);
  });

  it("separates OCE 15%/18% and marks historical OCE without split incomplete", () => {
    const payload = buildDmcSarReportPayload([
      sarInvoice({
        invoiceId: 4,
        hasOceExemption: true,
        oceNumber: "OCE-001",
        oceResolutionNumber: "RES-OCE-2026",
        oceExemptAmount: "123.4500",
        oceExemptAmount15: "100.0000",
        oceExemptAmount18: "23.4500",
      }),
      sarInvoice({
        invoiceId: 5,
        hasOceExemption: true,
        oceNumber: "OCE-002",
        oceResolutionNumber: "RES-002",
        oceExemptAmount: "50.0000",
        oceExemptAmount15: null,
        oceExemptAmount18: null,
      }),
    ]);

    expect(payload.section52752[0]).toMatchObject({
      oceNumber: "OCE-001",
      oceResolutionNumber: "RES-OCE-2026",
      exonerated15: 100,
      exonerated18: 23.45,
    });
    expect(payload.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          invoiceId: 5,
          field: "oceExemptAmount15",
        }),
      ])
    );
    expect(payload.canExport).toBe(false);
  });

  it("blocks ISV 4% but does not require DMC line classification", () => {
    const payload = buildDmcSarReportPayload([
      sarInvoice({
        invoiceId: 6,
        items: [
          {
            id: 6,
            itemName: "Compra ISV 4",
            taxCode: "isv_4",
            subtotal: "100.0000",
            taxAmount: "4.0000",
            total: "104.0000",
            taxBreakdown: [
              {
                taxCode: "isv_4",
                label: "ISV 4%",
                shortLabel: "ISV 4%",
                taxType: "base",
                fiscalCategory: "gravado",
                ratePercent: 4,
                rate: 0.04,
                baseAmount: 100,
                amount: 4,
                displayOrder: 40,
              },
            ],
            dmcDestination: null,
          },
        ],
      }),
    ]);

    expect(payload.canExport).toBe(false);
    expect(payload.issues.map(issue => issue.message)).toEqual(
      expect.arrayContaining([expect.stringContaining("ISV 4%")])
    );
    expect(payload.issues.map(issue => issue.message)).not.toEqual(
      expect.arrayContaining([expect.stringContaining("Clasifique")])
    );
    expect(payload.section52752[0]).toMatchObject({
      cost: null,
      expense: null,
      nonDeductible: null,
    });
  });

  it("exports blank cost, expense, and non-deductible columns without classification", () => {
    const unclassifiedItem = (id: number) => ({
      id,
      itemName: "Compra sin clasificación DMC",
      taxCode: "isv_15",
      subtotal: "100.0000",
      taxAmount: "15.0000",
      total: "115.0000",
      taxBreakdown: [],
      dmcDestination: null,
    });
    const payload = buildDmcSarReportPayload([
      sarInvoice({
        invoiceId: 8,
        items: [unclassifiedItem(8)],
      }),
      sarInvoice({
        invoiceId: 9,
        dmcForeignSection: "fyduca",
        dmcForeignIdentification: "ID-FY-009",
        dmcFyducaNumber: "FY-009",
        items: [unclassifiedItem(9)],
      }),
      sarInvoice({
        invoiceId: 10,
        dmcForeignSection: "importacion",
        dmcForeignIdentification: "ID-IMP-010",
        dmcDuaNumber: "DUA-010",
        items: [unclassifiedItem(10)],
      }),
    ]);

    expect(payload.canExport).toBe(true);
    expect(payload.issues).toEqual([]);
    for (const row of [
      payload.section52752[0],
      payload.section52753[0],
      payload.section52754[0],
    ]) {
      expect(row).toMatchObject({
        cost: null,
        expense: null,
        nonDeductible: null,
      });
    }

    const workbook = buildDmc527Workbook(XLSX, payload);
    Object.values(workbook.Sheets).forEach(sheet => {
      expect(sheet["!protect"]).toBeUndefined();
    });
    const roundTrip = XLSX.read(
      XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }),
      { type: "buffer", cellDates: true }
    );
    expect(roundTrip.Sheets["527-52"].O2).toBeUndefined();
    expect(roundTrip.Sheets["527-52"].P2).toBeUndefined();
    expect(roundTrip.Sheets["527-52"].Q2).toBeUndefined();
    expect(roundTrip.Sheets["527-53"].N2).toBeUndefined();
    expect(roundTrip.Sheets["527-53"].O2).toBeUndefined();
    expect(roundTrip.Sheets["527-53"].P2).toBeUndefined();
    expect(roundTrip.Sheets["527-54"].O2).toBeUndefined();
    expect(roundTrip.Sheets["527-54"].P2).toBeUndefined();
    expect(roundTrip.Sheets["527-54"].Q2).toBeUndefined();
  });

  it("exports an unclassified foreign purchase in 527-54 with blank foreign fields", () => {
    const payload = buildDmcSarReportPayload([
      sarInvoice({
        invoiceId: 11,
        purchaseType: "extranjera",
        dmcForeignSection: null,
        dmcForeignIdentification: null,
        dmcDuaNumber: null,
      }),
    ]);

    expect(payload.canExport).toBe(true);
    expect(payload.issues).toEqual([]);
    expect(payload.section52752).toHaveLength(0);
    expect(payload.section52753).toHaveLength(0);
    expect(payload.section52754).toHaveLength(1);
    expect(payload.section52754[0]).toMatchObject({
      foreignIdentification: "",
      duaNumber: "",
    });

    const workbook = buildDmc527Workbook(XLSX, payload);
    const roundTrip = XLSX.read(
      XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }),
      { type: "buffer", cellDates: true }
    );
    expect(roundTrip.Sheets["527-54"].A2?.v ?? "").toBe("");
    expect(roundTrip.Sheets["527-54"].C2?.v ?? "").toBe("");
  });

  it("serializes the exact DMC 527 sheet order and hides Lista", () => {
    const payload = buildDmcSarReportPayload([
      sarInvoice({
        invoiceId: 7,
      }),
    ]);
    payload.section52752[0].base15 = 531.5295;
    const workbook = buildDmc527Workbook(XLSX, payload);
    const roundTrip = XLSX.read(
      XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }),
      { type: "buffer", cellDates: true, cellNF: true }
    );
    expect(roundTrip.SheetNames).toEqual([
      "General",
      "Lista",
      "527-52",
      "527-53",
      "527-54",
    ]);
    expect(roundTrip.Workbook?.Sheets?.[1]?.Hidden).toBe(1);
    expect(roundTrip.Sheets.General.G4?.v).toBe(
      "DECLARACIÓN MENSUAL DE COMPRAS (D.M.C.)"
    );
    expect(roundTrip.Sheets.General.G5?.v).toBe(
      "52 - Compras en el mercado interno"
    );
    expect(roundTrip.Sheets.General.G6?.v).toBe("53 - FYDUCA");
    expect(roundTrip.Sheets.General.G7?.v).toBe("54 - Importaciones");
    expect(
      XLSX.utils.sheet_to_json(roundTrip.Sheets["527-52"], { header: 1 })[0]
    ).toEqual(expect.arrayContaining(["200-RTN", "290-Valor no deducible"]));
    const rows52752 = XLSX.utils.sheet_to_json(roundTrip.Sheets["527-52"], {
      header: 1,
      raw: true,
    }) as unknown[][];
    const base15Column = rows52752[0].indexOf("1511-Importe base 15%");
    expect(rows52752[1][base15Column]).toBe(531.53);
    expect(
      roundTrip.Sheets["527-52"][
        XLSX.utils.encode_cell({ r: 1, c: base15Column })
      ]?.z
    ).toBe("#,##0.00");
  });
});

describe("retention SAR workbooks", () => {
  it("mantiene la base por línea y avisa si una RT15 carece de columna SAR", () => {
    const invoice = sarInvoice({
      items: [
        { id: 1, itemName: "Alquiler", taxCode: "isv_15", subtotal: 1000 },
        { id: 2, itemName: "Servicio 4%", taxCode: "isv_4", subtotal: 500 },
      ],
      retentions: [
        { id: 1, invoiceItemId: 1, retentionCode: "RT15", baseAmount: 1000, amount: 150 },
        { id: 2, invoiceItemId: 2, retentionCode: "RT15", baseAmount: 500, amount: 75 },
      ],
    });
    const report = buildRetentionSarPayload([invoice], "RT15");
    expect(report.canExport).toBe(false);
    expect(report.rows[0]).toMatchObject({ retainedBase: 1500, retainedBase15: 1000, retainedBase18: 0 });
    expect(report.issues).toContainEqual(expect.objectContaining({ message: expect.stringContaining("Servicio 4%") }));
  });

  it("consolidates RT15 per invoice and reconciles 15%/18% cents", () => {
    const invoice = sarInvoice({
      retentionReceiptNumber: "001-001-11-00000001",
      retentionCai: "338827-15203E-A419E0-63BE03-0909A6-53",
      retentionDocumentDate: new Date("2026-07-03T12:00:00"),
      items: [
        {
          id: 1,
          itemName: "Base 15",
          taxCode: "isv_15",
          subtotal: 60,
          taxAmount: 9,
          total: 69,
          dmcDestination: "costo",
          taxBreakdown: [
            {
              taxCode: "isv_15",
              label: "ISV 15%",
              shortLabel: "ISV 15%",
              taxType: "base",
              fiscalCategory: "gravado",
              ratePercent: 15,
              rate: 0.15,
              baseAmount: 60,
              amount: 9,
              displayOrder: 20,
            },
          ],
        },
        {
          id: 2,
          itemName: "Base 18",
          taxCode: "isv_18",
          subtotal: 40,
          taxAmount: 7.2,
          total: 47.2,
          dmcDestination: "gasto",
          taxBreakdown: [
            {
              taxCode: "isv_18",
              label: "ISV 18%",
              shortLabel: "ISV 18%",
              taxType: "base",
              fiscalCategory: "gravado",
              ratePercent: 18,
              rate: 0.18,
              baseAmount: 40,
              amount: 7.2,
              displayOrder: 30,
            },
          ],
        },
      ],
      retentions: [
        {
          id: 1,
          retentionCode: "RT15",
          baseAmount: "33.33",
          amount: "5.00",
        },
      ],
    });
    const payload = buildRetentionSarPayload([invoice], "RT15");
    expect(payload.canExport).toBe(true);
    expect(payload.rows).toHaveLength(1);
    expect(
      payload.rows[0].retainedBase15 + payload.rows[0].retainedBase18
    ).toBe(33.33);
    expect(payload.rows[0]).toMatchObject({
      retainedBase15: 20,
      retainedBase18: 13.33,
    });

    const workbook = buildRetentionSarWorkbook(XLSX, payload);
    expect(workbook.SheetNames).toEqual(["General", "Lista", "217-6"]);
    expect(workbook.Workbook?.Sheets?.[1]?.Hidden).toBe(1);
    Object.values(workbook.Sheets).forEach(sheet => {
      expect(sheet["!protect"]).toBeUndefined();
    });
    const values = XLSX.utils.sheet_to_json(workbook.Sheets["217-6"], {
      header: 1,
    }) as unknown[][];
    expect(values[0]).toHaveLength(13);
    expect(values[1].slice(-2)).toEqual([20, 13.33]);
  });

  it.each([
    {
      type: "RT01",
      sheetName: "135-6",
      amountHeader: "44-Importe base mensual retención",
    },
    {
      type: "RT125",
      sheetName: "112-6",
      amountHeader: "44-Importe base mensual retención",
    },
    {
      type: "RT15",
      sheetName: "217-6",
      amountHeader: "39-Importe base 15%",
    },
  ] as const)(
    "serializes $type amounts as real two-decimal values",
    ({ type, sheetName, amountHeader }) => {
      const payload = {
        type,
        rows: [
          {
            invoiceId: 1,
            supplierRtn: "08019002274414",
            documentClass: "CF",
            invoiceCai: "338827-15203E-A419E0-63BE03-0909A6-53",
            fiscalDocumentNumber: "000-001-01-00000001",
            otherDocumentNumber: "",
            invoiceDate: new Date("2026-07-01T12:00:00.000"),
            retentionDocumentDate: new Date("2026-07-03T12:00:00.000"),
            justificationNumber: "1",
            f01Code: "",
            retentionCai: "338827-15203E-A419E0-63BE03-0909A6-53",
            retentionDocumentNumber: "001-001-11-00000001",
            stateInstitutionCode: "",
            retainedBase: 531.5295,
            retainedBase15: 531.5295,
            retainedBase18: 0,
          },
        ],
        issues: [],
        canExport: true,
        summary: {
          generatedAt: new Date("2026-07-29T12:00:00.000"),
          source: "facturas",
          dateFrom: null,
          dateTo: null,
          statusMode: "non_void",
          invoiceCount: 1,
          rowCount: 1,
          issueCount: 0,
          retainedBase: 531.5295,
          retentionAmount: 0,
        },
      } satisfies RetentionSarPayload;
      const roundTrip = XLSX.read(
        XLSX.write(buildRetentionSarWorkbook(XLSX, payload), {
          type: "buffer",
          bookType: "xlsx",
        }),
        { type: "buffer", cellDates: true, cellNF: true }
      );
      const sheet = roundTrip.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json(sheet, {
        header: 1,
        raw: true,
      }) as unknown[][];
      const amountColumn = rows[0].indexOf(amountHeader);

      expect(rows[1][amountColumn]).toBe(531.53);
      expect(sheet[XLSX.utils.encode_cell({ r: 1, c: amountColumn })]?.z).toBe(
        "#,##0.00"
      );
    }
  );
});

describe("internal BuildReq workbook", () => {
  it("contains one invoice row per article with its financial code and description", () => {
    const payload = buildSystemWorkbookPayload(
      [
        sarInvoice({
          subtotal: "100.0000",
          taxAmount: "0.0000",
          total: "100.0000",
          otherRetentionTotal: "5.0000",
          documentDiscountTotal: "2.0000",
          netPayable: "93.0000",
          documentAdjustments: [
            {
              adjustmentType: "quality_retention",
              percentage: "5.00",
              baseAmount: "100.0000",
              amount: "5.0000",
            },
            {
              adjustmentType: "prompt_payment_discount",
              percentage: "2.00",
              baseAmount: "100.0000",
              amount: "2.0000",
            },
          ],
          items: [
            {
              id: 1,
              itemName: "Descripción capturada A",
              articleDescription: "ARTÍCULO DE CATÁLOGO A",
              financialGroupCode: "02010101",
              financialGroupLevel2Code: "0201",
              taxCode: "exe",
              subtotal: "40.0000",
              taxAmount: "0.0000",
              total: "40.0000",
              taxBreakdown: [],
              dmcDestination: "costo",
            },
            {
              id: 2,
              itemName: "Descripción capturada B",
              articleDescription: "ARTÍCULO DE CATÁLOGO B",
              financialGroupCode: "02020202",
              taxCode: "exe",
              subtotal: "60.0000",
              taxAmount: "0.0000",
              total: "60.0000",
              taxBreakdown: [],
              dmcDestination: "gasto",
            },
          ],
        }),
      ],
      [
        {
          orderNumber: "OC-001",
          job: "REQ-001",
          project: "018 — CA 6 - Pinares de Uyuca",
          financialCode: "0201",
          date: new Date("2026-07-01"),
          supplierRtn: "08019002274414",
          supplierName: "Proveedor Demo",
          salesAdvisor: "Asesor",
          currency: "HNL",
          orderId: 1,
          itemNumber: 1,
          partNumber: "SAP-001",
          description: "Material",
          quantity: 1,
          unitPrice: 100,
          subtotal: 100,
          tax: 15,
          total: 115,
          purchaseType: "local",
          requestedBy: "Solicitante",
          deliveryDate: new Date("2026-07-10"),
          destination: "Proyecto",
          quoteReference: "55",
          status: "emitida",
        },
      ],
      {},
      new Map([
        [
          100,
          [
            {
              batchNumber: "TES-2026-000010",
              bankReference: "REF-BANCO-010",
              paidDate: new Date("2026-07-15T12:00:00.000"),
            },
            {
              batchNumber: "TES-2026-000011",
              bankReference: "REF-BANCO-011",
              paidDate: new Date("2026-07-20T12:00:00.000"),
            },
          ],
        ],
      ])
    );
    expect(payload.invoices).toHaveLength(2);
    expect(
      payload.invoices.map(row => ({
        code: row.Cod_Finanzas,
        level2: row["Código financiero nivel 2"],
        description: row["Descripcion_Fac."],
      }))
    ).toEqual([
      {
        code: "02010101",
        level2: "0201",
        description: "ARTÍCULO DE CATÁLOGO A",
      },
      {
        code: "02020202",
        level2: "",
        description: "ARTÍCULO DE CATÁLOGO B",
      },
    ]);
    expect(payload.summary).toMatchObject({
      invoiceCount: 1,
      invoiceLineCount: 2,
      invoiceTotal: 100,
      otherRetentionTotal: 5,
      documentDiscountTotal: 2,
      netPayable: 93,
    });
    expect(
      payload.invoices.map(row => ({
        quality: row["Retención calidad"],
        promptPayment: row["Pronto pago"],
      }))
    ).toEqual([
      { quality: 5, promptPayment: 2 },
      { quality: 0, promptPayment: 0 },
    ]);
    expect(
      payload.invoices.map(row => ({
        batch: row["Lote de pago"],
        bankReference: row["Referencia bancaria"],
        paidDate: row["Fecha de pago"],
      }))
    ).toEqual([
      {
        batch: "TES-2026-000010, TES-2026-000011",
        bankReference: "REF-BANCO-010, REF-BANCO-011",
        paidDate: new Date("2026-07-20T12:00:00.000"),
      },
      {
        batch: "TES-2026-000010, TES-2026-000011",
        bankReference: "REF-BANCO-010, REF-BANCO-011",
        paidDate: new Date("2026-07-20T12:00:00.000"),
      },
    ]);

    const workbook = buildSystemWorkbook(XLSX, payload);
    expect(workbook.SheetNames).toEqual([
      "Órdenes de Compra",
      "Registro Facturacion",
    ]);
    const purchaseOrderWorkbook = buildSystemPurchaseOrdersWorkbook(
      XLSX,
      payload
    );
    const invoiceWorkbook = buildSystemInvoicesWorkbook(XLSX, payload);
    expect(purchaseOrderWorkbook.SheetNames).toEqual(["Órdenes de Compra"]);
    expect(invoiceWorkbook.SheetNames).toEqual(["Registro Facturacion"]);
    const purchaseOrderRows = XLSX.utils.sheet_to_json(
      purchaseOrderWorkbook.Sheets["Órdenes de Compra"],
      { header: 1 }
    ) as unknown[][];
    const purchaseOrderHeader = purchaseOrderRows[1];
    const projectColumn = purchaseOrderHeader.indexOf("Proyecto");
    expect(projectColumn).toBeGreaterThan(0);
    expect(purchaseOrderHeader).not.toContain("Pedido:");
    expect(purchaseOrderHeader).not.toContain("Cotizacion");
    expect(purchaseOrderRows[2][projectColumn]).toBe(
      "018 — CA 6 - Pinares de Uyuca"
    );
    const purchaseOrderTotalRow =
      purchaseOrderRows[purchaseOrderRows.length - 1];
    expect(purchaseOrderTotalRow[purchaseOrderHeader.indexOf("Cantidad")]).toBe(
      1
    );
    expect(purchaseOrderTotalRow[purchaseOrderHeader.indexOf("Total")]).toBe(
      115
    );
    [workbook, purchaseOrderWorkbook, invoiceWorkbook].forEach(reportWorkbook =>
      Object.values(reportWorkbook.Sheets).forEach(sheet => {
        expect(sheet["!protect"]).toBeUndefined();
      })
    );
    const rows = XLSX.utils.sheet_to_json(
      workbook.Sheets["Registro Facturacion"],
      { header: 1 }
    ) as unknown[][];
    expect(rows[1].slice(1)).toHaveLength(SYSTEM_INVOICE_HEADERS.length);
    const header = rows[1];
    const financialCodeColumn = header.indexOf("Cod_Finanzas");
    const invoiceDescriptionColumn = header.indexOf("Descripcion_Fac.");
    const paymentBatchColumn = header.indexOf("Lote de pago");
    const bankReferenceColumn = header.indexOf("Referencia bancaria");
    const paymentDateColumn = header.indexOf("Fecha de pago");
    expect(
      rows
        .slice(2, 4)
        .map(row => [row[financialCodeColumn], row[invoiceDescriptionColumn]])
    ).toEqual([
      ["02010101", "ARTÍCULO DE CATÁLOGO A"],
      ["02020202", "ARTÍCULO DE CATÁLOGO B"],
    ]);
    expect(
      rows
        .slice(2, 4)
        .map(row => [
          row[paymentBatchColumn],
          row[bankReferenceColumn],
          row[paymentDateColumn],
        ])
    ).toEqual([
      [
        "TES-2026-000010, TES-2026-000011",
        "REF-BANCO-010, REF-BANCO-011",
        new Date("2026-07-20T12:00:00.000"),
      ],
      [
        "TES-2026-000010, TES-2026-000011",
        "REF-BANCO-010, REF-BANCO-011",
        new Date("2026-07-20T12:00:00.000"),
      ],
    ]);
    expect(rows.flat()).not.toContain("Data");
    expect(rows.flat()).not.toContain("Campos");
  });

  it("exports the same two-decimal numeric values shown in invoices and purchase orders", () => {
    const payload = buildSystemWorkbookPayload(
      [sarInvoice()],
      [
        {
          orderNumber: "OC-DECIMALES",
          job: "REQ-DECIMALES",
          project: "017 — CA-4 Ocotepeque",
          financialCode: "0201",
          date: new Date("2026-07-01"),
          supplierRtn: "08019002274414",
          supplierName: "Proveedor Demo",
          salesAdvisor: "Asesor",
          currency: "HNL",
          orderId: 1,
          itemNumber: 1,
          partNumber: "SAP-001",
          description: "Material",
          quantity: 1,
          unitPrice: 531.5295,
          subtotal: 531.5295,
          tax: 79.729425,
          total: 611.258925,
          purchaseType: "local",
          requestedBy: "Solicitante",
          deliveryDate: new Date("2026-07-10"),
          destination: "Proyecto",
          quoteReference: "55",
          status: "emitida",
        },
      ]
    );
    payload.invoices[0].Total_Base = 531.5295;
    payload.invoices[0]["Isv_15%"] = 79.729425;
    payload.invoices[0].Total_Factura = 611.258925;

    const roundTrip = (workbook: XLSX.WorkBook) =>
      XLSX.read(
        XLSX.write(workbook, {
          type: "buffer",
          bookType: "xlsx",
          cellDates: true,
        }),
        { type: "buffer", cellDates: true, cellNF: true }
      );

    const purchaseOrderWorkbook = roundTrip(
      buildSystemPurchaseOrdersWorkbook(XLSX, payload)
    );
    const purchaseOrderSheet =
      purchaseOrderWorkbook.Sheets["Órdenes de Compra"];
    const purchaseOrderRows = XLSX.utils.sheet_to_json(purchaseOrderSheet, {
      header: 1,
      raw: true,
    }) as unknown[][];
    const purchaseOrderHeader = purchaseOrderRows[1];
    const unitPriceColumn = purchaseOrderHeader.indexOf("V Unitario");
    const purchaseOrderTotalColumn = purchaseOrderHeader.indexOf("Total");

    expect(purchaseOrderRows[2][unitPriceColumn]).toBe(531.53);
    expect(purchaseOrderRows[2][purchaseOrderTotalColumn]).toBe(611.26);
    expect(
      purchaseOrderSheet[XLSX.utils.encode_cell({ r: 2, c: unitPriceColumn })]
        ?.z
    ).toBe("#,##0.00");

    const invoiceWorkbook = roundTrip(
      buildSystemInvoicesWorkbook(XLSX, payload)
    );
    const invoiceSheet = invoiceWorkbook.Sheets["Registro Facturacion"];
    const invoiceRows = XLSX.utils.sheet_to_json(invoiceSheet, {
      header: 1,
      raw: true,
    }) as unknown[][];
    const invoiceHeader = invoiceRows[1];
    const invoiceBaseColumn = invoiceHeader.indexOf("Total_Base");
    const invoiceTotalColumn = invoiceHeader.indexOf("Total_Factura");

    expect(invoiceRows[2][invoiceBaseColumn]).toBe(531.53);
    expect(invoiceRows[2][invoiceTotalColumn]).toBe(611.26);
    expect(
      invoiceSheet[XLSX.utils.encode_cell({ r: 2, c: invoiceBaseColumn })]?.z
    ).toBe("#,##0.00");
  });

  it("contains one treasury summary row per invoice without article detail", () => {
    const payload = buildTreasuryInvoiceSummaryPayload([
      sarInvoice({
        status: "registrada",
        subtotal: "531.5295",
        taxAmount: "79.7294",
        total: "611.2589",
        retentionTotal: "10.1234",
        otherRetentionTotal: "26.5765",
        documentDiscountTotal: "12.3456",
        netPayable: "562.2134",
        documentAdjustments: [
          {
            adjustmentType: "quality_retention",
            percentage: "5.00",
            baseAmount: "531.5295",
            amount: "26.5765",
          },
          {
            adjustmentType: "prompt_payment_discount",
            percentage: "2.00",
            baseAmount: "531.5295",
            amount: "10.6306",
          },
          {
            adjustmentType: "tc_discount",
            percentage: "8.00",
            baseAmount: "21.4375",
            amount: "1.7150",
          },
        ],
        documentDueDate: new Date("2026-07-31T12:00:00.000"),
        items: [
          {
            id: 1,
            itemName: "Artículo A",
            taxCode: "isv_15",
            subtotal: "40.0000",
            taxAmount: "6.0000",
            total: "46.0000",
            taxBreakdown: [],
            dmcDestination: "costo",
          },
          {
            id: 2,
            itemName: "Artículo B",
            taxCode: "isv_15",
            subtotal: "60.0000",
            taxAmount: "9.0000",
            total: "69.0000",
            taxBreakdown: [],
            dmcDestination: "gasto",
          },
        ],
      }),
    ]);

    expect(payload.invoices).toHaveLength(1);
    expect(payload.invoices[0]).toMatchObject({
      "N° Registro": 1,
      "Documento interno": "FT-2026-0001",
      Estado: "Contabilizada",
      Subtotal: 531.5295,
      Impuesto: 79.7294,
      "Total factura": 611.2589,
      "Retenciones fiscales": 10.1234,
      "Retención calidad %": 5,
      "Retención calidad": 26.5765,
      "Pronto pago": 10.6306,
      TC: 1.715,
      "Otras retenciones": 26.5765,
      "Descuentos documento": 12.3456,
      "Neto a pagar": 562.2134,
    });
    expect(payload.summary.invoiceCount).toBe(1);

    payload.invoices[0]["Lote de pago"] = "TES-2026-000086";
    payload.invoices[0]["Fecha de pago"] = new Date("2026-07-23T12:00:00.000");
    payload.invoices[0]["Referencia de pago"] = "REF-2026-086";
    payload.invoices[0]["Monto pagado"] = 5004.6;

    const workbook = XLSX.read(
      XLSX.write(buildTreasuryInvoiceSummaryWorkbook(XLSX, payload), {
        type: "buffer",
        bookType: "xlsx",
      }),
      { type: "buffer", cellDates: true, cellNF: true }
    );
    expect(workbook.SheetNames).toEqual(["Resumen facturas"]);
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets["Resumen facturas"], {
      header: 1,
    }) as unknown[][];
    expect(rows).toHaveLength(2);
    const header = rows[0];
    expect(header).toEqual([
      "Proveedor",
      "Nro. factura",
      "Fecha",
      "Total",
      "Retenciones",
      "Neto",
      "Estado",
      "Documento",
    ]);
    expect(rows[1][header.indexOf("Proveedor")]).toBe("Proveedor Demo");
    expect(rows[1][header.indexOf("Fecha")]).toBeInstanceOf(Date);
    expect(rows[1][header.indexOf("Total")]).toBe(611.26);
    expect(rows[1][header.indexOf("Retenciones")]).toBe(36.7);
    expect(rows[1][header.indexOf("Neto")]).toBe(562.21);
    expect(rows[1][header.indexOf("Estado")]).toBe("Contabilizada");
    expect(rows[1][header.indexOf("Documento")]).toBe("FT-2026-0001");
    expect(rows.flat()).not.toContain("TES-2026-000086");
    expect(rows.flat()).not.toContain("REF-2026-086");
    expect(rows.flat()).not.toContain("Artículo A");
    expect(rows.flat()).not.toContain("Artículo B");
  });
});

describe("invoice report notes", () => {
  it.each([
    undefined,
    null,
    "",
    "Boleto aéreo para viaje de trabajo — César, compra de noviembre.",
    "Primera línea\nSegunda línea con acentos: compra, recepción y envío.",
    "Nota extensa: ".padEnd(2000, "á"),
    "=SUM(1,2)",
    "+Compra de materiales",
    "@Referencia de compra",
  ])(
    "preserves header notes as text in every invoice line and both Excel exports: %j",
    notes => {
      const source = sarInvoice({ notes });
      source.items = [source.items[0], { ...source.items[0], id: 2 }];
      const params = { generatedAt: new Date("2026-11-13T12:00:00.000Z") };
      const payload = buildSystemWorkbookPayload([source], [], params);
      const withoutNotes = buildSystemWorkbookPayload(
        [{ ...source, notes: undefined }],
        [],
        params
      );
      expect(payload.summary).toEqual(withoutNotes.summary);
      expect(payload.invoices.map(({ Notas, ...row }) => row)).toEqual(
        withoutNotes.invoices.map(({ Notas, ...row }) => row)
      );
      expect(payload.invoices.map(row => row.Notas)).toEqual([
        notes ?? "",
        notes ?? "",
      ]);
      for (const build of [buildSystemInvoicesWorkbook, buildSystemWorkbook]) {
        const workbook = build(XLSX, JSON.parse(JSON.stringify(payload)));
        const restored = XLSX.read(
          XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }),
          { type: "buffer" }
        );
        const sheet = restored.Sheets["Registro Facturacion"];
        const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
          header: 1,
          defval: "",
        });
        const column = rows[1].indexOf("Notas");
        expect(rows[1].slice(-2)).toEqual(["Notas", "Destino (Subproyecto)"]);
        expect(column).toBe(rows[1].length - 2);
        expect(rows.slice(2, 4).map(row => row[column])).toEqual([
          notes ?? "",
          notes ?? "",
        ]);
        expect(rows[4][column]).toBe("");
        for (const row of [2, 3]) {
          const cell = sheet[XLSX.utils.encode_cell({ r: row, c: column })];
          expect(cell?.f).toBeUndefined();
          if (notes) expect(cell).toMatchObject({ t: "s", v: notes });
        }
        expect(
          workbook.Sheets["Registro Facturacion"]["!cols"]?.[column]?.wch
        ).toBe(60);
      }
    }
  );

  it.each(["systemInvoices", "systemWorkbook"] as const)(
    "includes saved invoice notes through %s",
    async endpoint => {
      const notes = "Compra de boletos para viaje de trabajo de César.";
      vi.spyOn(db, "listDmcReportSourceInvoices").mockResolvedValue([
        sarInvoice({ notes }),
        sarInvoice({ invoiceId: 101, notes: null }),
      ]);
      vi.spyOn(db, "listSystemReportPurchaseOrderLines").mockResolvedValue([]);
      vi.spyOn(db, "getDb").mockResolvedValue({} as any);
      vi.spyOn(settlement, "getInvoiceSettlementMap").mockResolvedValue(
        new Map()
      );
      vi.spyOn(
        invoiceReportPayments,
        "getInvoiceReportPaymentMetadata"
      ).mockResolvedValue(new Map());
      const caller = appRouter.createCaller(createUserContext());
      const payload = await caller.reports[endpoint]({
        dateFrom: null,
        dateTo: null,
      });
      expect(payload.invoices.map(row => row.Notas)).toEqual([notes, ""]);
    }
  );
});

describe("DMC report authorization", () => {
  it.each(["systemInvoices", "systemWorkbook"] as const)(
    "exports applied advance payment metadata in all six invoice lines through %s without changing money",
    async endpoint => {
      const source = sarInvoice({
        invoiceId: 1938,
        invoiceDocumentNumber: "FT-010-00000302",
        invoiceNumber: "000-001-01-00409048",
        status: "registrada",
        supplierName: "CYME S DE RL",
        subtotal: "79041.9700",
        taxAmount: "11856.2955",
        total: "90898.2655",
        netPayable: "90898.2655",
        items: Array.from({ length: 6 }, (_, index) => ({
          id: index + 1,
          itemName: `Repuesto ${index + 1}`,
          taxCode: "isv_15",
          subtotal: index === 5 ? "13173.6615" : "13173.6617",
          taxAmount: "1976.04925",
          total: index === 5 ? "15149.71075" : "15149.71095",
          taxBreakdown: [],
        })),
      });
      const original = structuredClone(source);
      vi.spyOn(db, "listDmcReportSourceInvoices").mockResolvedValue([source]);
      vi.spyOn(db, "listSystemReportPurchaseOrderLines").mockResolvedValue([]);
      vi.spyOn(db, "getDb").mockResolvedValue({} as any);
      vi.spyOn(settlement, "getInvoiceSettlementMap").mockResolvedValue(
        new Map()
      );
      const paymentSpy = vi
        .spyOn(invoiceReportPayments, "getInvoiceReportPaymentMetadata")
        .mockResolvedValue(new Map());
      const caller = appRouter.createCaller(createUserContext());
      const input = { dateFrom: null, dateTo: null };
      const before = await caller.reports[endpoint](input);
      paymentSpy.mockResolvedValue(
        new Map([
          [
            1938,
            [
              {
                batchNumber: "TES-2026-000240",
                bankReference: "FT26253PPMML",
                paidDate: new Date("2026-09-10T12:00:00.000"),
              },
            ],
          ],
        ])
      );
      const after = await caller.reports[endpoint](input);
      expect(paymentSpy).toHaveBeenLastCalledWith([1938]);
      expect(after.invoices).toHaveLength(6);
      const metadata = new Set([
        "Lote de pago",
        "Referencia bancaria",
        "Fecha de pago",
      ]);
      const financialRows = (rows: typeof after.invoices) =>
        rows.map(row =>
          Object.fromEntries(
            Object.entries(row).filter(([key]) => !metadata.has(key))
          )
        );
      expect(financialRows(after.invoices)).toEqual(
        financialRows(before.invoices)
      );
      const { generatedAt: _beforeGeneratedAt, ...beforeSummary } =
        before.summary;
      const { generatedAt: _afterGeneratedAt, ...afterSummary } = after.summary;
      expect(afterSummary).toEqual(beforeSummary);
      for (const row of after.invoices) {
        expect(row["Lote de pago"]).toBe("TES-2026-000240");
        expect(row["Referencia bancaria"]).toBe("FT26253PPMML");
        expect(row["Fecha de pago"]).toEqual(
          new Date("2026-09-10T12:00:00.000")
        );
      }
      const workbook = buildSystemInvoicesWorkbook(XLSX, after);
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(sheet, {
        header: 1,
      }) as unknown[][];
      const headers = rows[1];
      expect(headers.slice(1)).toEqual([...SYSTEM_INVOICE_HEADERS]);
      for (const row of rows.slice(2, 8)) {
        expect(row[headers.indexOf("Lote de pago")]).toBe("TES-2026-000240");
        expect(row[headers.indexOf("Referencia bancaria")]).toBe(
          "FT26253PPMML"
        );
        expect(row[headers.indexOf("Fecha de pago")]).toEqual(
          new Date("2026-09-10T12:00:00.000")
        );
      }
      expect(source).toEqual(original);
    }
  );

  it("uses the latest bank date for mixed payments even when the advance metadata arrives last", () => {
    const payload = buildSystemWorkbookPayload(
      [sarInvoice({ invoiceId: 1938, status: "registrada" })],
      [],
      {},
      new Map([
        [
          1938,
          [
            {
              batchNumber: "TES-DIRECT",
              bankReference: "DIRECT",
              paidDate: new Date("2026-09-25T12:00:00.000"),
            },
            {
              batchNumber: "TES-ADVANCE",
              bankReference: "ADVANCE",
              paidDate: new Date("2026-09-10T12:00:00.000"),
            },
          ],
        ],
      ])
    );
    expect(payload.invoices[0]["Fecha de pago"]).toEqual(
      new Date("2026-09-25T12:00:00.000")
    );
    expect(payload.invoices[0]["Lote de pago"]).toBe("TES-DIRECT, TES-ADVANCE");
  });

  it.each([
    ["local midnight", false, new Date("2026-09-10T00:00:00")],
    ["local midnight", true, new Date("2026-09-10T00:00:00")],
    ["Drizzle midnight UTC", false, new Date("2026-09-10T00:00:00.000Z")],
    ["Drizzle midnight UTC", true, new Date("2026-09-10T00:00:00.000Z")],
    [
      "date-only JSON payload",
      false,
      JSON.parse(JSON.stringify("2026-09-10")) as string,
    ],
    [
      "date-only JSON payload",
      true,
      JSON.parse(JSON.stringify("2026-09-10")) as string,
    ],
  ] as const)(
    "preserves the bank calendar day from %s through XLSX with cellDates=%s",
    (_label, cellDates, bankDate) => {
      const payload = buildSystemWorkbookPayload(
        [sarInvoice({ invoiceId: 1938, status: "registrada" })],
        [],
        {},
        new Map([
          [
            1938,
            [
              {
                batchNumber: "TES-2026-000240",
                bankReference: "FT26253PPMML",
                paidDate: bankDate,
              },
            ],
          ],
        ])
      );
      const wirePayload =
        typeof bankDate === "string"
          ? JSON.parse(JSON.stringify(payload))
          : payload;
      const workbook = buildSystemInvoicesWorkbook(XLSX, wirePayload);
      const buffer = XLSX.write(workbook, {
        type: "buffer",
        bookType: "xlsx",
        cellDates,
      });
      const reopened = XLSX.read(buffer, {
        type: "buffer",
        cellDates: true,
        cellNF: true,
      });
      const sheet = reopened.Sheets[reopened.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(sheet, {
        header: 1,
      }) as unknown[][];
      const column = rows[1].indexOf("Fecha de pago");
      const cell = sheet[XLSX.utils.encode_cell({ r: 2, c: column })];
      expect(XLSX.utils.format_cell(cell)).toBe("10/09/2026");
      expect(cell.v).toBeInstanceOf(Date);
      expect((cell.v as Date).getFullYear()).toBe(2026);
      expect((cell.v as Date).getMonth()).toBe(8);
      expect((cell.v as Date).getDate()).toBe(10);
    }
  );

  it.each(["systemInvoices", "systemWorkbook"] as const)(
    "uses official cents in %s while preserving legacy values and fiscal DMC",
    async endpoint => {
      const items = ["19164.0733", "19164.0733", "19164.0734"].map(
        (total, index) => ({
          id: index + 1,
          itemName: `Line ${index + 1}`,
          taxCode: "isv_0",
          subtotal: total,
          taxAmount: "0.0000",
          total,
          taxBreakdown: [],
          dmcDestination: "costo" as const,
        })
      );
      const base = {
        status: "registrada",
        subtotal: "57492.2200",
        taxAmount: "0.0000",
        total: "57492.2200",
        retentionTotal: "14373.0550",
        netPayable: "43119.1650",
        items,
      };
      const sources = [
        sarInvoice({
          ...base,
          invoiceId: 100,
          invoiceNumber: "001-001-01-00000100",
        }),
        sarInvoice({
          ...base,
          invoiceId: 101,
          invoiceNumber: "001-001-01-00000101",
        }),
        sarInvoice({
          ...base,
          invoiceId: 102,
          invoiceNumber: "001-001-01-00000102",
          netPayable: "0.0000",
        }),
      ];
      const originalSources = structuredClone(sources);
      const fiscalBefore = buildDmcReportPayload(sources);
      vi.spyOn(db, "listDmcReportSourceInvoices").mockResolvedValue(sources);
      vi.spyOn(db, "listSystemReportPurchaseOrderLines").mockResolvedValue([]);
      vi.spyOn(db, "getDb").mockResolvedValue({} as any);
      vi.spyOn(
        invoiceReportPayments,
        "getInvoiceReportPaymentMetadata"
      ).mockResolvedValue(new Map());
      const settlements = vi
        .spyOn(settlement, "getInvoiceSettlementMap")
        .mockResolvedValue(
          new Map([
            [
              100,
              {
                policy: "document_cents_v1",
                amount: 43119.16,
                originalNetPayable: 43119.165,
                difference: -0.01,
              },
            ],
            [
              101,
              {
                policy: "legacy",
                amount: 43119.17,
                originalNetPayable: 43119.165,
                difference: 0,
              },
            ],
            [
              102,
              {
                policy: "document_cents_v1",
                amount: 0,
                originalNetPayable: 0,
                difference: 0,
              },
            ],
          ])
        );
      const caller = appRouter.createCaller(createUserContext());
      const payload = await caller.reports[endpoint]({
        dateFrom: null,
        dateTo: null,
      });
      const invoiceRows = (number: string) =>
        payload.invoices.filter(row => row["Nro. Factura"] === number);
      const officialRows = invoiceRows("001-001-01-00000100");
      expect(officialRows).toHaveLength(3);
      expect(
        officialRows.every(
          row =>
            Number(row.Neto_Pagar) * 100 ===
            Math.round(Number(row.Neto_Pagar) * 100)
        )
      ).toBe(true);
      expect(
        officialRows.reduce(
          (sum, row) => sum + decimalToMinorUnits(Number(row.Neto_Pagar)),
          0
        )
      ).toBe(4311916);
      expect(
        invoiceRows("001-001-01-00000101").map(row => row.Neto_Pagar)
      ).toEqual(
        buildSystemWorkbookPayload([sources[1]], []).invoices.map(
          row => row.Neto_Pagar
        )
      );
      expect(
        invoiceRows("001-001-01-00000102").map(row => row.Neto_Pagar)
      ).toEqual([0, 0, 0]);
      expect(payload.summary.netPayable).toBe(86238.325);
      expect(settlements).toHaveBeenCalledOnce();
      expect(settlements).toHaveBeenCalledWith(
        expect.anything(),
        [100, 101, 102]
      );
      const fiscalAfter = await caller.reports.dmcPurchases({
        dateFrom: null,
        dateTo: null,
        statusMode: "non_void",
      });
      expect(fiscalAfter.rows).toEqual(fiscalBefore.rows);
      expect(fiscalAfter.totalsByCurrency).toEqual(
        fiscalBefore.totalsByCurrency
      );
      expect(settlements).toHaveBeenCalledOnce();
      expect(sources).toEqual(originalSources);
    }
  );
  it("builds each internal module report with its own filtered source", async () => {
    const invoiceSpy = vi
      .spyOn(db, "listDmcReportSourceInvoices")
      .mockResolvedValue([]);
    const orderSpy = vi
      .spyOn(db, "listSystemReportPurchaseOrderLines")
      .mockResolvedValue([]);
    const treasuryPaymentsSpy = vi
      .spyOn(invoiceReportPayments, "getInvoiceReportPaymentMetadata")
      .mockResolvedValue(new Map());
    const caller = appRouter.createCaller(createUserContext());

    const orderPayload = await caller.reports.systemPurchaseOrders({
      projectId: 12,
      dateFrom: null,
      dateTo: null,
      search: "OC-001",
      purchaseType: "local",
      status: "emitida",
    });
    expect(orderPayload.invoices).toEqual([]);
    expect(orderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 12,
        search: "OC-001",
        purchaseType: "local",
        statuses: ["emitida"],
      })
    );

    const invoicePayload = await caller.reports.systemInvoices({
      projectId: 15,
      dateFrom: "2026-07-01",
      dateTo: "2026-07-31",
      search: "FAC-001",
      status: null,
    });
    expect(invoicePayload.purchaseOrders).toEqual([]);
    expect(invoiceSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 15,
        search: "FAC-001",
        excludeStatus: "anulada",
      })
    );
    expect(treasuryPaymentsSpy).toHaveBeenCalledWith([]);
  });

  it.each([
    "administracion_central",
    "administrador_proyecto",
    "contable",
  ] as const)("allows %s to generate reports", async buildreqRole => {
    vi.spyOn(db, "listDmcReportSourceInvoices").mockResolvedValue([]);
    const caller = appRouter.createCaller(
      createUserContext({ role: "user", buildreqRole })
    );

    await expect(
      caller.reports.dmcPurchases({
        dateFrom: null,
        dateTo: null,
        statusMode: "non_void",
      })
    ).resolves.toMatchObject({
      summary: { invoiceCount: 0 },
    });
  });

  it.each([
    { role: "user" as const, buildreqRole: "jefe_bodega_central" },
    { role: "user" as const, buildreqRole: "bodeguero_proyecto" },
    { role: "admin" as const, buildreqRole: null },
  ])("blocks report access for %o", async userOverride => {
    const caller = appRouter.createCaller(createUserContext(userOverride));

    await expect(
      caller.reports.dmcPurchases({
        dateFrom: null,
        dateTo: null,
        statusMode: "non_void",
      })
    ).rejects.toThrow("No tiene acceso a reportes");
    await expect(
      caller.reports.systemInvoices({ dateFrom: null, dateTo: null })
    ).rejects.toThrow("No tiene acceso a reportes");
    await expect(
      caller.reports.systemWorkbook({
        dateFrom: null,
        dateTo: null,
        statusMode: "non_void",
      })
    ).rejects.toThrow("No tiene acceso a reportes");
  });

  it("applies assigned project scope to system, DMC, and retention endpoints", async () => {
    const invoiceSpy = vi
      .spyOn(db, "listDmcReportSourceInvoices")
      .mockResolvedValue([]);
    const orderSpy = vi
      .spyOn(db, "listSystemReportPurchaseOrderLines")
      .mockResolvedValue([]);
    const paymentSpy = vi
      .spyOn(invoiceReportPayments, "getInvoiceReportPaymentMetadata")
      .mockResolvedValue(new Map());
    const caller = appRouter.createCaller(
      createUserContext({
        role: "user",
        buildreqRole: "administrador_proyecto",
        assignedProjectId: 7,
        assignedProjectIds: [7],
      })
    );
    const input = {
      dateFrom: null,
      dateTo: null,
      statusMode: "non_void" as const,
    };

    await caller.reports.systemWorkbook(input);
    await caller.reports.systemInvoices({ dateFrom: null, dateTo: null });
    await caller.reports.dmcSarPurchases(input);
    await caller.reports.retentionSar({ ...input, type: "RT01" });

    for (const call of invoiceSpy.mock.calls) {
      expect(call[0]).toEqual(expect.objectContaining({ projectIds: [7] }));
    }
    expect(orderSpy).toHaveBeenCalledWith(
      expect.objectContaining({ projectIds: [7] })
    );
    expect(paymentSpy).toHaveBeenCalledTimes(2);
    expect(paymentSpy).toHaveBeenNthCalledWith(1, []);
    expect(paymentSpy).toHaveBeenNthCalledWith(2, []);
  });
});

describe("invoice OCE validation", () => {
  it("rejects active OCE without resolution number", async () => {
    const caller = appRouter.createCaller(createUserContext());

    await expect(
      caller.invoices.update({
        ...validInvoiceUpdateInput,
        hasOceExemption: true,
        oceNumber: "OCE-001",
        oceResolutionNumber: "",
        oceResolutionDate: "2026-07-01",
        oceExemptAmount: "100",
        oceExemptAmount15: "100",
        oceExemptAmount18: "0",
      })
    ).rejects.toThrow("Ingrese el número de resolución OCE");
  });

  it("rejects active OCE without resolution date", async () => {
    const caller = appRouter.createCaller(createUserContext());

    await expect(
      caller.invoices.update({
        ...validInvoiceUpdateInput,
        hasOceExemption: true,
        oceNumber: "OCE-001",
        oceResolutionNumber: "RES-123-2026",
        oceResolutionDate: "",
        oceExemptAmount: "100",
        oceExemptAmount15: "100",
        oceExemptAmount18: "0",
      })
    ).rejects.toThrow("Seleccione la fecha de resolución OCE");
  });

  it("rejects active OCE with zero exempt amount", async () => {
    const caller = appRouter.createCaller(createUserContext());

    await expect(
      caller.invoices.update({
        ...validInvoiceUpdateInput,
        hasOceExemption: true,
        oceNumber: "OCE-001",
        oceResolutionNumber: "RES-123-2026",
        oceResolutionDate: "2026-07-01",
        oceExemptAmount: "0",
        oceExemptAmount15: "0",
        oceExemptAmount18: "0",
      })
    ).rejects.toThrow(
      "Ingrese un importe exonerado al 15% o 18% mayor que cero"
    );
  });

  it("allows inactive OCE with empty OCE fields", async () => {
    const caller = appRouter.createCaller(createUserContext());
    const updateInvoice = mockEditableInvoice();

    await expect(
      caller.invoices.update({
        ...validInvoiceUpdateInput,
        hasOceExemption: false,
        oceResolutionNumber: "",
        oceResolutionDate: "",
        oceExemptAmount: "0",
      })
    ).resolves.toEqual({ id: 1 });

    expect(updateInvoice).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        hasOceExemption: false,
        oceResolutionNumber: null,
        oceResolutionDate: null,
        oceExemptAmount: "0.0000",
      })
    );
  });
});
