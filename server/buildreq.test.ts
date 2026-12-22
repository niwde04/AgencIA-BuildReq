import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { appRouter } from "./routers";
import * as db from "./db";
import * as storage from "./storage";
import * as supabaseAdmin from "./_core/supabaseAdmin";
import { validateDocumentAttachmentFile } from "./routers/attachments";
import {
  buildProcurementPdfBase64,
  buildPurchaseOrderPrintPdfBase64,
} from "./_core/documents";
import { COOKIE_NAME } from "../shared/const";
import type { TrpcContext } from "./_core/context";
import {
  calculatePurchaseOrderLineAmounts,
  calculateContractPaymentDates,
  formatPurchaseOrderCurrency,
  formatPurchaseOrderPaymentMethodPrintLabel,
  getPurchaseOrderFiscalSummaryRows,
  getPurchaseOrderContractSummary,
  getPurchaseOrderTaxSelectionError,
  isPurchaseOrderContractDocumentDateWithinTerm,
  summarizePurchaseOrderLines,
} from "../shared/purchase-orders";
import {
  SYSTEM_INVOICE_REVIEW_ADMIN_EMAIL,
  isInvoiceNumberWithinFiscalRange,
  normalizeFiscalRtn,
} from "../shared/invoices";
import {
  CONFIRMED_TRANSFER_CANCELLATION_ADMIN_EMAIL,
  CONFIRMED_TRANSFER_CANCELLATION_CENTRAL_ADMIN_EMAIL,
} from "../shared/confirmed-transfer-cancellation";
import { ConfirmedTransferCancellationError } from "./confirmedTransferCancellation";
import { getDefaultTransferPreparedByName } from "../client/src/lib/transfer-print";
import {
  getRuntimeProcurementApprovalSettings,
  PROCUREMENT_APPROVALS_DISABLED_MESSAGE,
  PROCUREMENT_APPROVALS_ENABLED,
  setRuntimeProcurementApprovalSettings,
} from "@shared/procurement-approvals";

// ============================================================
// Test helpers
// ============================================================
type AuthenticatedUser = NonNullable<TrpcContext["user"]>;

// Router-unit tests mock the underlying persistence methods. The database suite
// exercises the real transaction and concurrent supplier status changes.
beforeEach(() => {
  vi.spyOn(db, "withProcurementTransaction").mockImplementation(operation => operation());
});
afterEach(() => {
  vi.mocked(db.withProcurementTransaction).mockRestore?.();
});

function createUserContext(overrides: Partial<AuthenticatedUser> = {}): {
  ctx: TrpcContext;
  clearedCookies: any[];
} {
  const clearedCookies: any[] = [];
  const user: AuthenticatedUser = {
    id: 1,
    openId: "test-user-001",
    email: "test@buildreq.com",
    name: "Test User",
    loginMethod: "manus",
    role: "admin",
    isActive: true,
    buildreqRole: "jefe_bodega_central",
    assignedProjectId: null,
    mustChangePassword: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
    ...overrides,
  };
  if (!("assignedProjectIds" in overrides)) {
    user.assignedProjectIds = user.assignedProjectId
      ? [user.assignedProjectId]
      : [];
  }
  if (!("assignedProjects" in overrides)) {
    user.assignedProjects = [];
  }

  const ctx: TrpcContext = {
    user,
    req: {
      protocol: "https",
      headers: {},
    } as TrpcContext["req"],
    res: {
      clearCookie: (name: string, options: Record<string, unknown>) => {
        clearedCookies.push({ name, options });
      },
    } as TrpcContext["res"],
  };

  return { ctx, clearedCookies };
}

function createIngenieroContext() {
  return createUserContext({
    id: 2,
    openId: "test-ingeniero-001",
    role: "user",
    buildreqRole: "ingeniero_residente",
    assignedProjectId: 1,
    name: "Ing. Residente Test",
  });
}

function createBodegaContext() {
  return createUserContext({
    id: 3,
    openId: "test-bodega-001",
    role: "user",
    buildreqRole: "jefe_bodega_central",
    name: "Jefe Bodega Test",
  });
}

function createAdminCentralContext() {
  return createUserContext({
    id: 4,
    openId: "test-admin-central-001",
    role: "user",
    buildreqRole: "administracion_central",
    name: "Admin Central Test",
  });
}

function createProjectAdminContext(overrides: Partial<AuthenticatedUser> = {}) {
  return createUserContext({
    id: 5,
    openId: "test-project-admin-001",
    role: "user",
    buildreqRole: "administrador_proyecto",
    assignedProjectId: 1,
    name: "Admin Proyecto Test",
    ...overrides,
  });
}

function createProjectBodegueroContext(
  overrides: Partial<AuthenticatedUser> = {}
) {
  return createUserContext({
    id: 6,
    openId: "test-project-bodeguero-001",
    role: "user",
    buildreqRole: "bodeguero_proyecto",
    assignedProjectId: 1,
    name: "Bodeguero Proyecto Test",
    ...overrides,
  });
}

function createContableContext(overrides: Partial<AuthenticatedUser> = {}) {
  return createUserContext({
    id: 7,
    openId: "test-contable-001",
    role: "user",
    buildreqRole: "contable",
    assignedProjectId: null,
    name: "Contable Test",
    ...overrides,
  });
}

function createSuperintendentContext(
  overrides: Partial<AuthenticatedUser> = {}
) {
  return createUserContext({
    id: 8,
    openId: "test-superintendente-001",
    role: "user",
    buildreqRole: "superintendente",
    assignedProjectId: 1,
    name: "Superintendente Test",
    ...overrides,
  });
}

function createProcurementApproverContext(
  buildreqRole:
    | "superintendente_aprobador"
    | "gerente" = "superintendente_aprobador",
  overrides: Partial<AuthenticatedUser> = {}
) {
  return createUserContext({
    id: buildreqRole === "gerente" ? 10 : 9,
    openId: `test-${buildreqRole}-001`,
    role: "user",
    buildreqRole,
    assignedProjectId: 1,
    name:
      buildreqRole === "gerente"
        ? "Gerente Test"
        : "Superintendente Aprobador Test",
    ...overrides,
  });
}

const VALID_CAI = "338827-15203E-A419E0-63BE03-0909A6-53";
const VALID_INVOICE_NUMBER = "000-001-01-00010571";
const VALID_INVOICE_NUMBER_ALT = "000-001-01-00010572";
const VALID_DOCUMENT_RANGE_START = "000-001-01-00000001";
const VALID_DOCUMENT_RANGE_END = "000-001-01-99999999";
const VALID_RETENTION_RECEIPT_NUMBER = "001-001-11-00000999";
const VALID_RETENTION_RANGE_START = "001-001-11-00000001";
const VALID_RETENTION_RANGE_END = "001-001-11-99999999";
const VALID_PDF_BASE64 = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF"
).toString("base64");
const DEFAULT_PROJECT_WAREHOUSE_ID = 101;
const DEFAULT_PROJECT_WAREHOUSE = {
  id: DEFAULT_PROJECT_WAREHOUSE_ID,
  projectId: 1,
  code: "WH-P001",
  localCode: "GENERAL",
  name: "Almacén principal",
  displayName: "P001 - GENERAL - Almacén principal",
  isActive: true,
  isDefault: true,
} as any;
const SECOND_PROJECT_WAREHOUSE = {
  id: 102,
  projectId: 1,
  code: "WH-P002",
  localCode: "001",
  name: "HEH LA BARCA",
  displayName: "001 - HEH LA BARCA",
  isActive: true,
  isDefault: false,
} as any;

describe("BuildReq - Invoice fiscal helpers", () => {
  it("normalizes RTN and compares fiscal ranges inclusively", () => {
    expect(normalizeFiscalRtn("0801-1990-12345")).toBe("0801199012345");
    expect(
      isInvoiceNumberWithinFiscalRange({
        invoiceNumber: VALID_DOCUMENT_RANGE_START,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
      })
    ).toBe(true);
    expect(
      isInvoiceNumberWithinFiscalRange({
        invoiceNumber: VALID_DOCUMENT_RANGE_END,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
      })
    ).toBe(true);
    expect(
      isInvoiceNumberWithinFiscalRange({
        invoiceNumber: "000-001-01-00000000",
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
      })
    ).toBe(false);
  });
});

// ============================================================
// Tests: Purchase order tax helpers
// ============================================================
describe("BuildReq - Purchase order tax helpers", () => {
  it("calculates ISV 18% line amounts", () => {
    expect(
      calculatePurchaseOrderLineAmounts({
        quantity: "2",
        unitPrice: "100.00",
        taxCode: "isv_18",
      })
    ).toMatchObject({
      subtotal: 200,
      taxAmount: 36,
      total: 236,
      taxCode: "isv_18",
    });
  });

  it("calculates ISV 4% line amounts separately", () => {
    expect(
      calculatePurchaseOrderLineAmounts({
        quantity: "1",
        unitPrice: "1000.00",
        taxCode: "isv_4",
      })
    ).toMatchObject({
      subtotal: 1000,
      taxAmount: 40,
      total: 1040,
      taxCode: "isv_4",
      additionalTaxCodes: [],
    });
  });

  it("keeps four decimals internally for purchase order money", () => {
    expect(
      calculatePurchaseOrderLineAmounts({
        quantity: "3.00",
        unitPrice: "10.1234",
        taxCode: "isv_15",
      })
    ).toMatchObject({
      subtotal: 30.3702,
      taxAmount: 4.5555,
      total: 34.9257,
      taxCode: "isv_15",
    });
  });

  it("derives the net base when the entered price includes ISV", () => {
    const amounts = calculatePurchaseOrderLineAmounts({
      quantity: "1",
      unitPrice: "13995.00",
      pricesIncludeTax: true,
      taxCode: "isv_15",
    });

    expect(amounts).toMatchObject({
      subtotal: 12169.5652,
      taxAmount: 1825.4348,
      total: 13995,
      pricesIncludeTax: true,
    });
    expect(amounts.subtotal.toFixed(2)).toBe("12169.57");
    expect(amounts.taxAmount.toFixed(2)).toBe("1825.43");
    expect(
      Number(amounts.subtotal.toFixed(2)) + Number(amounts.taxAmount.toFixed(2))
    ).toBe(13995);
  });

  it("keeps exempt tax-inclusive lines unchanged", () => {
    expect(
      calculatePurchaseOrderLineAmounts({
        quantity: "2",
        unitPrice: "125.50",
        pricesIncludeTax: true,
        taxCode: "exe",
      })
    ).toMatchObject({
      subtotal: 251,
      taxAmount: 0,
      total: 251,
    });
  });

  it("allocates the inclusive rounding remainder to the last tax", () => {
    const amounts = calculatePurchaseOrderLineAmounts({
      quantity: "1",
      unitPrice: "115.00",
      pricesIncludeTax: true,
      taxCode: "isv_15",
      additionalTaxCodes: ["tasa_2"],
      taxes: [
        {
          taxCode: "isv_15",
          description: "ISV 15%",
          ratePercent: 15,
          taxType: "base",
          fiscalCategory: "gravado",
          displayOrder: 10,
        },
        {
          taxCode: "tasa_2",
          description: "Tasa adicional 2%",
          ratePercent: 2,
          taxType: "additional",
          fiscalCategory: "gravado",
          displayOrder: 20,
          appliesToTaxCodes: ["isv_15"],
        },
      ],
    });

    expect(amounts.subtotal).toBe(98.2906);
    expect(amounts.taxAmount).toBe(16.7094);
    expect(amounts.total).toBe(115);
    expect(
      amounts.taxBreakdown.reduce((sum, tax) => sum + tax.amount, 0)
    ).toBeCloseTo(amounts.taxAmount, 4);

    const summary = summarizePurchaseOrderLines([
      {
        quantity: "1",
        unitPrice: "115.00",
        pricesIncludeTax: true,
        taxCode: "isv_15",
        additionalTaxCodes: ["tasa_2"],
        taxBreakdown: amounts.taxBreakdown,
      },
    ]);
    expect(summary).toMatchObject({
      subtotal: 98.2906,
      totalIsv: 16.7094,
      total: 115,
    });
    expect(summary.taxRows.find(row => row.taxCode === "tasa_2")?.value).toBe(
      1.9658
    );

    expect(
      db.prepareReceiptItemFinancialDataForLine({
        quantity: "1",
        unitPrice: "115.00",
        pricesIncludeTax: true,
        taxCode: "isv_15",
        additionalTaxCodes: ["tasa_2"],
        taxBreakdown: amounts.taxBreakdown,
      })
    ).toMatchObject({
      subtotal: "98.2906",
      taxAmount: "16.7094",
      total: "115.0000",
      additionalTaxCodes: ["tasa_2"],
    });
  });

  it("uses explicit supplier subtotals for converted purchase units", () => {
    const summary = summarizePurchaseOrderLines([
      {
        quantity: "55",
        unitPrice: "299.81818182",
        subtotal: "16490.00",
        taxCode: "isv_15",
      },
      {
        quantity: "800",
        unitPrice: "71.4425",
        subtotal: "57154.00",
        taxCode: "isv_15",
      },
      {
        quantity: "330",
        unitPrice: "272.03636364",
        subtotal: "89772.00",
        taxCode: "isv_15",
      },
      {
        quantity: "55",
        unitPrice: "192.43636364",
        subtotal: "10584.00",
        taxCode: "isv_15",
      },
    ]);

    expect(summary.subtotal).toBe(174000);
    expect(summary.totalIsv15).toBe(26100);
    expect(summary.total).toBe(200100);
  });

  it("summarizes purchase orders in invoice-style fiscal rows", () => {
    const summary = summarizePurchaseOrderLines([
      { quantity: "1", unitPrice: "100.00", taxCode: "exe" },
      { quantity: "2", unitPrice: "100.00", taxCode: "isv_15" },
      { quantity: "3", unitPrice: "100.00", taxCode: "isv_18" },
    ]);
    const rows = getPurchaseOrderFiscalSummaryRows(summary);

    expect(summary).toMatchObject({
      subtotal: 600,
      totalExonerated: 0,
      totalExempt: 100,
      totalTaxed15: 200,
      totalTaxed18: 300,
      totalIsv15: 30,
      totalIsv18: 54,
      total: 684,
    });
    expect(rows.map(row => row.label)).toEqual([
      "Sub-total HNL",
      "Importe exonerado HNL",
      "Importe exento HNL",
      "Importe gravado 15% HNL",
      "Importe gravado 18% HNL",
      "Importe gravado 4% HNL",
      "I.S.V. 15% HNL",
      "I.S.V. 18% HNL",
      "I.S.V. 4% HNL",
      "Total a pagar HNL",
    ]);
    expect(
      getPurchaseOrderFiscalSummaryRows(summary, "USD").at(-1)?.label
    ).toBe("Total a pagar USD");
    expect(formatPurchaseOrderCurrency("1234.5", "HNL")).toBe("L 1,234.50");
    expect(formatPurchaseOrderCurrency("1234.5", "USD")).toBe("US$ 1,234.50");
  });

  it("muestra los importes de la OC con el símbolo corto sin convertirlos", () => {
    expect(formatPurchaseOrderCurrency(10000, "USD", "narrowSymbol")).toBe(
      "$ 10,000.00"
    );
    expect(formatPurchaseOrderCurrency(0, "USD", "narrowSymbol")).toBe(
      "$ 0.00"
    );
    expect(formatPurchaseOrderCurrency(10000, "HNL", "narrowSymbol")).toBe(
      "L 10,000.00"
    );
  });
});

// ============================================================
// Tests: Purchase order contract helpers
// ============================================================
describe("BuildReq - Purchase order contract helpers", () => {
  it("calculates twelve monthly payments from January 1 to December 31", () => {
    const paymentDates = calculateContractPaymentDates({
      frequency: "mensual",
      firstPaymentDate: "2026-01-01",
      endDate: "2026-12-31",
    });

    expect(paymentDates).toHaveLength(12);
    expect(paymentDates[0]?.toISOString().slice(0, 10)).toBe("2026-01-01");
    expect(paymentDates[11]?.toISOString().slice(0, 10)).toBe("2026-12-01");
  });

  it("derives pending contract invoice progress and expiration flags", () => {
    const summary = getPurchaseOrderContractSummary({
      appliesContract: true,
      contractPaymentFrequency: "mensual",
      contractFirstPaymentDate: "2026-01-01",
      contractEndDate: "2026-12-31",
      registeredInvoiceCount: 1,
      now: new Date("2026-12-05T12:00:00"),
    });

    expect(summary.expectedInvoiceCount).toBe(12);
    expect(summary.registeredInvoiceCount).toBe(1);
    expect(summary.remainingInvoiceCount).toBe(11);
    expect(summary.expiresSoon).toBe(true);
    expect(summary.isExpired).toBe(false);
    expect(summary.statusLabel).toBe("Pendiente 1 de 12");
  });

  it("accepts the contract end date as a valid invoice document date", () => {
    expect(
      isPurchaseOrderContractDocumentDateWithinTerm({
        documentDate: "2026-08-30",
        contractEndDate: "2026-08-30",
      })
    ).toBe(true);
    expect(
      isPurchaseOrderContractDocumentDateWithinTerm({
        documentDate: "2026-08-31",
        contractEndDate: "2026-08-30",
      })
    ).toBe(false);
  });
});

// ============================================================
// Tests: Tax retentions catalog
// ============================================================
describe("BuildReq - Tax retentions catalog", () => {
  it("Admin central can list retentions with filters and pagination", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const listTaxRetentionsSpy = vi
      .spyOn(db, "listTaxRetentions")
      .mockResolvedValue({
        items: [
          {
            id: 1,
            taxCode: "RT125",
            description: "Retención 12.5%",
            ratePercent: "12.5000",
            isActive: true,
            note: "Base a ley x y o z",
            erpCode: "R12",
          },
        ],
        total: 1,
        page: 1,
        pageSize: 25,
        totalPages: 1,
      } as any);

    await expect(
      caller.retentions.list({
        search: "RT",
        isActive: true,
        page: 1,
        pageSize: 25,
      })
    ).resolves.toEqual(
      expect.objectContaining({
        total: 1,
        items: [expect.objectContaining({ taxCode: "RT125" })],
      })
    );

    expect(listTaxRetentionsSpy).toHaveBeenCalledWith({
      search: "RT",
      isActive: true,
      page: 1,
      pageSize: 25,
    });

    listTaxRetentionsSpy.mockRestore();
  });

  it("Project Administrator can list retentions in read-only mode", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const listTaxRetentionsSpy = vi
      .spyOn(db, "listTaxRetentions")
      .mockResolvedValue({
        items: [
          {
            id: 1,
            taxCode: "RT125",
            description: "Retención 12.5%",
            ratePercent: "12.5000",
            isActive: true,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 25,
        totalPages: 1,
      } as any);

    await expect(
      caller.retentions.list({ page: 1, pageSize: 25 })
    ).resolves.toEqual(
      expect.objectContaining({
        total: 1,
        items: [expect.objectContaining({ taxCode: "RT125" })],
      })
    );

    listTaxRetentionsSpy.mockRestore();
  });

  it("Accountant can create retentions", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const createTaxRetentionSpy = vi
      .spyOn(db, "createTaxRetention")
      .mockResolvedValue({
        id: 2,
        taxCode: "RT01",
        description: "Retención 1%",
        ratePercent: "1.0000",
        isActive: true,
      } as any);

    await expect(
      caller.retentions.create({
        taxCode: "rt01",
        description: "Retención 1%",
        ratePercent: "1",
        isActive: true,
        note: "Base a ley x y o z",
        erpCode: "r01",
      })
    ).resolves.toEqual(expect.objectContaining({ taxCode: "RT01" }));

    expect(createTaxRetentionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        taxCode: "RT01",
        ratePercent: "1",
        erpCode: "R01",
      })
    );

    createTaxRetentionSpy.mockRestore();
  });

  it("Project Administrator cannot create retentions", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const createTaxRetentionSpy = vi.spyOn(db, "createTaxRetention");

    await expect(
      caller.retentions.create({
        taxCode: "RT99",
        description: "Retención prueba",
        ratePercent: "9",
        isActive: true,
      })
    ).rejects.toThrow("No tiene permisos para modificar retenciones");

    expect(createTaxRetentionSpy).not.toHaveBeenCalled();
    createTaxRetentionSpy.mockRestore();
  });

  it("Admin central can read but cannot create retentions", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const createTaxRetentionSpy = vi.spyOn(db, "createTaxRetention");

    await expect(
      caller.retentions.create({
        taxCode: "RT98",
        description: "Retención central",
        ratePercent: "9",
        isActive: true,
      })
    ).rejects.toThrow("No tiene permisos para modificar retenciones");

    expect(createTaxRetentionSpy).not.toHaveBeenCalled();
    createTaxRetentionSpy.mockRestore();
  });

  it("Blocks retention maintenance for unauthorized roles", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const createTaxRetentionSpy = vi.spyOn(db, "createTaxRetention");

    await expect(
      caller.retentions.create({
        taxCode: "RT99",
        description: "Retención prueba",
        ratePercent: "9",
        isActive: true,
      })
    ).rejects.toThrow("No tiene permisos para modificar retenciones");

    expect(createTaxRetentionSpy).not.toHaveBeenCalled();
    createTaxRetentionSpy.mockRestore();
  });

  it("Returns active retentions for invoice combo", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const listActiveTaxRetentionsSpy = vi
      .spyOn(db, "listActiveTaxRetentions")
      .mockResolvedValue([
        {
          id: 3,
          taxCode: "RT15",
          description: "Retención 15%",
          ratePercent: "15.0000",
          isActive: true,
        },
      ] as any);

    await expect(caller.retentions.activeOptions()).resolves.toEqual([
      expect.objectContaining({ taxCode: "RT15", isActive: true }),
    ]);

    listActiveTaxRetentionsSpy.mockRestore();
  });
});

// ============================================================
// Tests: Sales taxes catalog
// ============================================================
describe("BuildReq - Sales taxes catalog", () => {
  it("Admin central can create sales taxes", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const createSalesTaxSpy = vi.spyOn(db, "createSalesTax").mockResolvedValue({
      id: 10,
      taxCode: "isv_4",
      description: "ISV 4%",
      shortLabel: "ISV 4%",
      ratePercent: "4.0000",
      taxType: "base",
      fiscalCategory: "gravado",
      isActive: true,
      displayOrder: 40,
      appliesToTaxCodes: [],
    } as any);

    await expect(
      caller.taxes.create({
        taxCode: "ISV 4",
        description: "ISV 4%",
        shortLabel: "ISV 4%",
        ratePercent: "4",
        taxType: "base",
        fiscalCategory: "gravado",
        isActive: true,
        displayOrder: 40,
        appliesToTaxCodes: [],
      })
    ).resolves.toEqual(expect.objectContaining({ taxCode: "isv_4" }));

    expect(createSalesTaxSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        taxCode: "ISV 4",
        ratePercent: "4",
        appliesToTaxCodes: [],
      })
    );

    createSalesTaxSpy.mockRestore();
  });

  it("Project Administrator can list sales taxes read-only", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const listSalesTaxesSpy = vi.spyOn(db, "listSalesTaxes").mockResolvedValue({
      items: [
        {
          id: 1,
          taxCode: "isv_15",
          description: "ISV 15%",
          shortLabel: "ISV 15%",
          ratePercent: "15.0000",
          taxType: "base",
          fiscalCategory: "gravado",
          isActive: true,
          displayOrder: 20,
          appliesToTaxCodes: [],
        },
      ],
      total: 1,
      page: 1,
      pageSize: 25,
      totalPages: 1,
    } as any);

    await expect(caller.taxes.list({ page: 1, pageSize: 25 })).resolves.toEqual(
      expect.objectContaining({
        total: 1,
        items: [expect.objectContaining({ taxCode: "isv_15" })],
      })
    );

    listSalesTaxesSpy.mockRestore();
  });

  it("Treats ISV 4% as a standalone selectable tax", () => {
    expect(
      getPurchaseOrderTaxSelectionError({
        taxCode: "isv_4",
        additionalTaxCodes: [],
      })
    ).toBeNull();
  });
});

// ============================================================
// Tests: Financial groups catalog
// ============================================================
describe("BuildReq - Financial groups catalog", () => {
  const financialGroup = {
    financialGroupCode: "02019901",
    financialGroupDescription: "02019901-Mano de obra-Alimentación",
    codN2: "0201",
    nivel2: "Mano de obra",
    isActive: true,
  };

  it("Administración Central can list, create, update and remove groups", async () => {
    const caller = appRouter.createCaller(createAdminCentralContext().ctx);
    const listSpy = vi.spyOn(db, "listFinancialGroups").mockResolvedValue({
      items: [financialGroup],
      total: 1,
      page: 1,
      pageSize: 25,
      totalPages: 1,
    } as any);
    const createSpy = vi
      .spyOn(db, "createFinancialGroup")
      .mockResolvedValue(financialGroup as any);
    const updateSpy = vi
      .spyOn(db, "updateFinancialGroup")
      .mockResolvedValue({ ...financialGroup, isActive: false } as any);
    const removeSpy = vi
      .spyOn(db, "removeFinancialGroup")
      .mockResolvedValue(financialGroup as any);

    await expect(
      caller.financialGroups.list({
        search: "alimentación",
        isActive: true,
        page: 1,
        pageSize: 25,
      })
    ).resolves.toEqual(expect.objectContaining({ total: 1 }));
    await expect(
      caller.financialGroups.create(financialGroup)
    ).resolves.toEqual(
      expect.objectContaining({ financialGroupCode: "02019901" })
    );
    await expect(
      caller.financialGroups.update({ ...financialGroup, isActive: false })
    ).resolves.toEqual(expect.objectContaining({ isActive: false }));
    await expect(
      caller.financialGroups.remove({ financialGroupCode: "02019901" })
    ).resolves.toEqual(
      expect.objectContaining({ financialGroupCode: "02019901" })
    );

    expect(listSpy).toHaveBeenCalledWith({
      search: "alimentación",
      isActive: true,
      page: 1,
      pageSize: 25,
    });
    expect(createSpy).toHaveBeenCalledWith(financialGroup);
    expect(updateSpy).toHaveBeenCalledWith("02019901", {
      financialGroupDescription: financialGroup.financialGroupDescription,
      codN2: "0201",
      nivel2: "Mano de obra",
      isActive: false,
    });
    expect(removeSpy).toHaveBeenCalledWith("02019901");

    listSpy.mockRestore();
    createSpy.mockRestore();
    updateSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it("Article catalog users can read active options but cannot maintain groups", async () => {
    const caller = appRouter.createCaller(createBodegaContext().ctx);
    const activeOptionsSpy = vi
      .spyOn(db, "listActiveFinancialGroups")
      .mockResolvedValue([financialGroup] as any);
    const createSpy = vi.spyOn(db, "createFinancialGroup");

    await expect(caller.financialGroups.activeOptions()).resolves.toEqual([
      expect.objectContaining({ financialGroupCode: "02019901" }),
    ]);
    await expect(caller.financialGroups.create(financialGroup)).rejects.toThrow(
      "No tiene permisos para modificar grupos financieros"
    );
    expect(createSpy).not.toHaveBeenCalled();

    activeOptionsSpy.mockRestore();
    createSpy.mockRestore();
  });
});

// ============================================================
// Tests: Articles catalog
// ============================================================
describe("BuildReq - Articles catalog", () => {
  it("Creates, updates and clears the optional financial group", async () => {
    const caller = appRouter.createCaller(createAdminCentralContext().ctx);
    const financialGroupSpy = vi
      .spyOn(db, "getFinancialGroupByCode")
      .mockResolvedValue({
        financialGroupCode: "02019901",
        isActive: true,
      } as any);
    const currentFinancialGroupSpy = vi
      .spyOn(db, "getArticleFinancialGroupCode")
      .mockResolvedValue(null);
    const createArticleSpy = vi
      .spyOn(db, "createArticle")
      .mockImplementation(async data => ({ id: 50, ...data }) as any);
    const updateArticleSpy = vi
      .spyOn(db, "updateArticle")
      .mockImplementation(async (id, data) => ({ id, ...data }) as any);

    await caller.articles.create({
      itemCode: "ART-FG-01",
      description: "Artículo con grupo financiero",
      itemGroup: "0905 - REPUESTOS INDIVIDUALES",
      unit: "und",
      financialGroupCode: "02019901",
      tipoArticulo: 1,
      isActive: true,
      allowsTaxWithholding: true,
    });
    await caller.articles.update({
      id: 50,
      financialGroupCode: "02019901",
      tipoArticulo: 1,
      isActive: true,
      allowsTaxWithholding: true,
    });
    await caller.articles.update({
      id: 50,
      financialGroupCode: null,
      tipoArticulo: 1,
      isActive: true,
      allowsTaxWithholding: true,
    });

    expect(financialGroupSpy).toHaveBeenCalledTimes(2);
    expect(createArticleSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        description: "ARTÍCULO CON GRUPO FINANCIERO",
        financialGroupCode: "02019901",
      })
    );
    expect(updateArticleSpy).toHaveBeenNthCalledWith(
      1,
      50,
      expect.objectContaining({ financialGroupCode: "02019901" })
    );
    expect(updateArticleSpy).toHaveBeenNthCalledWith(
      2,
      50,
      expect.objectContaining({ financialGroupCode: null })
    );

    financialGroupSpy.mockRestore();
    currentFinancialGroupSpy.mockRestore();
    createArticleSpy.mockRestore();
    updateArticleSpy.mockRestore();
  });

  it("Defaults new articles to no RT15 and can opt a service in independently of other retentions", async () => {
    const caller = appRouter.createCaller(createAdminCentralContext().ctx);
    const create = vi.spyOn(db, "createArticle")
      .mockImplementation(async data => ({ id: 50, ...data }) as any);
    const update = vi.spyOn(db, "updateArticle")
      .mockImplementation(async (id, data) => ({ id, ...data }) as any);
    try {
      const article = {
        description: "Alquiler de equipo", itemGroup: "0905", unit: "und",
        tipoArticulo: 2 as const, isActive: true, allowsTaxWithholding: false,
      };
      const ordinary = await caller.articles.create(article);
      expect(ordinary.appliesIsvRetention15).toBe(false);
      const marked = await caller.articles.create({ ...article, appliesIsvRetention15: true });
      expect(marked).toMatchObject({ appliesIsvRetention15: true, allowsTaxWithholding: false });
      const legacyClient = { id: 50, tipoArticulo: 2 as const, isActive: true, allowsTaxWithholding: true };
      await caller.articles.update(legacyClient);
      expect(update.mock.lastCall?.[1]).not.toHaveProperty("appliesIsvRetention15");
      await caller.articles.update({ ...legacyClient, appliesIsvRetention15: false });
      expect(update.mock.lastCall?.[1]).toMatchObject({ appliesIsvRetention15: false });
    } finally {
      create.mockRestore();
      update.mockRestore();
    }
  });

  it("Rejects inactive financial groups on articles", async () => {
    const caller = appRouter.createCaller(createAdminCentralContext().ctx);
    const financialGroupSpy = vi
      .spyOn(db, "getFinancialGroupByCode")
      .mockResolvedValue({
        financialGroupCode: "02019901",
        isActive: false,
      } as any);
    const createArticleSpy = vi.spyOn(db, "createArticle");

    await expect(
      caller.articles.create({
        itemCode: "ART-FG-02",
        description: "Artículo bloqueado",
        itemGroup: "0905 - REPUESTOS INDIVIDUALES",
        unit: "und",
        financialGroupCode: "02019901",
        tipoArticulo: 1,
        isActive: true,
        allowsTaxWithholding: true,
      })
    ).rejects.toThrow(
      "El grupo financiero seleccionado no existe o está inactivo"
    );
    expect(createArticleSpy).not.toHaveBeenCalled();

    financialGroupSpy.mockRestore();
    createArticleSpy.mockRestore();
  });

  it("Requires a base unit when creating an article", async () => {
    const caller = appRouter.createCaller(createAdminCentralContext().ctx);
    const createArticleSpy = vi.spyOn(db, "createArticle");

    await expect(
      caller.articles.create({
        description: "Artículo sin unidad",
        itemGroup: "0905 - REPUESTOS INDIVIDUALES",
        tipoArticulo: 1,
        isActive: true,
        allowsTaxWithholding: true,
      } as any)
    ).rejects.toThrow();
    expect(createArticleSpy).not.toHaveBeenCalled();

    createArticleSpy.mockRestore();
  });

  it("Authorized users can list articles with filters and pagination", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const listArticlesSpy = vi.spyOn(db, "listArticles").mockResolvedValue({
      items: [
        {
          id: 1,
          itemCode: "SERV-001",
          description: "Servicio de transporte",
          itemGroup: "Servicios",
          tipoArticulo: 2,
          projectId: null,
          allowsTaxWithholding: true,
          isActive: true,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 25,
      totalPages: 1,
    } as any);

    await expect(
      caller.articles.list({
        search: "transporte",
        tipoArticulo: 2,
        isActive: true,
        allowsTaxWithholding: true,
        appliesIsvRetention15: false,
        page: 1,
        pageSize: 25,
      })
    ).resolves.toEqual(
      expect.objectContaining({
        total: 1,
        items: [expect.objectContaining({ tipoArticulo: 2 })],
      })
    );

    expect(listArticlesSpy).toHaveBeenCalledWith({
      search: "transporte",
      tipoArticulo: 2,
      isActive: true,
      allowsTaxWithholding: true,
      appliesIsvRetention15: false,
      page: 1,
      pageSize: 25,
    });

    listArticlesSpy.mockRestore();
  });

  it("Contable can list all articles without forced pending filters", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const listArticlesSpy = vi.spyOn(db, "listArticles").mockResolvedValue({
      items: [
        {
          id: 10,
          itemCode: "OC-006-0001",
          temporaryItemCode: "OC-006-0001",
          description: "COMPUTADORA ESCRITORIO",
          tipoArticulo: 3,
          fixedAssetStatus: "pendiente",
          isActive: true,
        },
        {
          id: 11,
          itemCode: "SERV-001",
          description: "SERVICIO CONTABLE",
          tipoArticulo: 2,
          isActive: true,
        },
      ],
      total: 2,
      page: 1,
      pageSize: 25,
      totalPages: 1,
    } as any);

    await expect(
      caller.articles.list({ page: 1, pageSize: 25 })
    ).resolves.toEqual(
      expect.objectContaining({
        items: [
          expect.objectContaining({ fixedAssetStatus: "pendiente" }),
          expect.objectContaining({ tipoArticulo: 2 }),
        ],
      })
    );

    expect(listArticlesSpy).toHaveBeenCalledWith({
      page: 1,
      pageSize: 25,
    });

    listArticlesSpy.mockRestore();
  });

  it("Contable can request the pending fixed asset quick filter", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const listArticlesSpy = vi.spyOn(db, "listArticles").mockResolvedValue({
      items: [
        {
          id: 10,
          itemCode: "OC-006-0001",
          temporaryItemCode: "OC-006-0001",
          description: "COMPUTADORA ESCRITORIO",
          tipoArticulo: 3,
          fixedAssetStatus: "pendiente",
          isActive: true,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 25,
      totalPages: 1,
    } as any);

    await expect(
      caller.articles.list({
        page: 1,
        pageSize: 25,
        tipoArticulo: 3,
        fixedAssetStatus: "pendiente",
        temporaryOnly: true,
        isActive: true,
      })
    ).resolves.toEqual(
      expect.objectContaining({
        items: [expect.objectContaining({ fixedAssetStatus: "pendiente" })],
      })
    );

    expect(listArticlesSpy).toHaveBeenCalledWith({
      page: 1,
      pageSize: 25,
      tipoArticulo: 3,
      fixedAssetStatus: "pendiente",
      temporaryOnly: true,
      isActive: true,
    });

    listArticlesSpy.mockRestore();
  });

  it("Read-only roles can list articles but cannot modify them", async () => {
    const listArticlesSpy = vi.spyOn(db, "listArticles").mockResolvedValue({
      items: [
        {
          id: 1,
          itemCode: "MAT-001",
          description: "Material de prueba",
          tipoArticulo: 1,
          isActive: true,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 25,
      totalPages: 1,
    } as any);
    const updateArticleSpy = vi.spyOn(db, "updateArticle");

    for (const { ctx } of [
      createProjectAdminContext(),
      createProjectBodegueroContext(),
      createContableContext(),
      createSuperintendentContext(),
      createIngenieroContext(),
    ]) {
      const caller = appRouter.createCaller(ctx);

      await expect(caller.articles.list()).resolves.toEqual(
        expect.objectContaining({
          items: [expect.objectContaining({ itemCode: "MAT-001" })],
        })
      );

      await expect(
        caller.articles.update({
          id: 1,
          tipoArticulo: 1,
          isActive: true,
          allowsTaxWithholding: true,
        })
      ).rejects.toThrow("No tiene permisos para modificar artículos");
    }

    expect(listArticlesSpy).toHaveBeenCalledTimes(5);
    expect(listArticlesSpy).toHaveBeenNthCalledWith(1, {});
    expect(listArticlesSpy).toHaveBeenNthCalledWith(2, {});
    expect(listArticlesSpy).toHaveBeenNthCalledWith(3, {});
    expect(listArticlesSpy).toHaveBeenNthCalledWith(4, {});
    expect(listArticlesSpy).toHaveBeenNthCalledWith(5, {});
    expect(updateArticleSpy).not.toHaveBeenCalled();

    listArticlesSpy.mockRestore();
    updateArticleSpy.mockRestore();
  });

  it("Admin, Bodega Central and Administración Central can create articles", async () => {
    let generatedSequence = 0;
    const createArticleSpy = vi
      .spyOn(db, "createArticle")
      .mockImplementation(
        async (data: Parameters<typeof db.createArticle>[0]) => {
          generatedSequence += 1;
          return {
            id: 100,
            itemCode: `0905${String(generatedSequence).padStart(5, "0")}`,
            description: data.description,
            tipoArticulo: data.tipoArticulo,
            isActive: data.isActive ?? true,
          } as any;
        }
      );

    for (const { ctx, expectedItemCode, legacyItemCode } of [
      {
        ctx: createUserContext({ role: "admin", buildreqRole: null }).ctx,
        expectedItemCode: "090500001",
        legacyItemCode: "ADM-001",
      },
      {
        ctx: createBodegaContext().ctx,
        expectedItemCode: "090500002",
        legacyItemCode: undefined,
      },
      {
        ctx: createAdminCentralContext().ctx,
        expectedItemCode: "090500003",
        legacyItemCode: undefined,
      },
    ]) {
      const caller = appRouter.createCaller(ctx);

      await expect(
        caller.articles.create({
          itemCode: legacyItemCode,
          description: "Artículo nuevo",
          itemGroup: "0905 - REPUESTOS INDIVIDUALES",
          unit: "und",
          tipoArticulo: 1,
          allowsTaxWithholding: true,
          isActive: true,
        })
      ).resolves.toEqual(
        expect.objectContaining({ itemCode: expectedItemCode })
      );
    }

    expect(createArticleSpy).toHaveBeenCalledTimes(3);
    expect(createArticleSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        description: "ARTÍCULO NUEVO",
        itemGroup: "0905 - REPUESTOS INDIVIDUALES",
        unit: "und",
        createdById: 1,
        updatedById: 1,
      })
    );
    expect(createArticleSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        itemGroup: "0905 - REPUESTOS INDIVIDUALES",
        unit: "und",
        createdById: 3,
        updatedById: 3,
      })
    );
    expect(createArticleSpy).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        itemGroup: "0905 - REPUESTOS INDIVIDUALES",
        unit: "und",
        createdById: 4,
        updatedById: 4,
      })
    );
    for (const [createData] of createArticleSpy.mock.calls) {
      expect(createData).not.toHaveProperty("itemCode");
    }
    createArticleSpy.mockRestore();
  });

  it("Blocks article creation for roles without creation permission", async () => {
    const createArticleSpy = vi.spyOn(db, "createArticle");

    for (const { ctx } of [
      createProjectAdminContext(),
      createProjectBodegueroContext(),
      createContableContext(),
      createSuperintendentContext(),
      createIngenieroContext(),
    ]) {
      const caller = appRouter.createCaller(ctx);

      await expect(
        caller.articles.create({
          itemCode: "NO-CREATE",
          description: "Artículo bloqueado",
          itemGroup: "0905 - REPUESTOS INDIVIDUALES",
          unit: "und",
          tipoArticulo: 1,
          allowsTaxWithholding: true,
          isActive: true,
        })
      ).rejects.toThrow("No tiene permisos para crear artículos");
    }

    expect(createArticleSpy).not.toHaveBeenCalled();
    createArticleSpy.mockRestore();
  });

  it("Contable can resolve a temporary fixed asset code", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const resolveFixedAssetArticleCodeSpy = vi
      .spyOn(db, "resolveFixedAssetArticleCode")
      .mockResolvedValue({
        id: 10,
        itemCode: "12120100014",
        temporaryItemCode: "OC-006-0001",
        fixedAssetStatus: "resuelto",
      } as any);

    await expect(
      caller.articles.resolveFixedAssetCode({
        id: 10,
        itemCode: "12120100014",
      })
    ).resolves.toEqual(
      expect.objectContaining({ fixedAssetStatus: "resuelto" })
    );

    expect(resolveFixedAssetArticleCodeSpy).toHaveBeenCalledWith({
      id: 10,
      itemCode: "12120100014",
      updatedById: 7,
    });

    resolveFixedAssetArticleCodeSpy.mockRestore();
  });

  it("Contable can edit temporary fixed asset details", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const updateFixedAssetArticleDetailsSpy = vi
      .spyOn(db, "updateFixedAssetArticleDetails")
      .mockResolvedValue({
        id: 10,
        itemCode: "OC-006-0001",
        temporaryItemCode: "OC-006-0001",
        fixedAssetSerialNumber: "SN-EDIT",
        fixedAssetCondition: "usado_buen_estado",
        fixedAssetColor: "Azul",
      } as any);

    await expect(
      caller.articles.updateFixedAssetDetails({
        id: 10,
        isLeasing: true,
        observation: "Equipo verificado",
        assetDetail: {
          serialNumber: "SN-EDIT",
          condition: "usado_buen_estado",
          color: "Azul",
          model: "Modelo X",
          brand: "Marca Y",
          chassisSeries: "CH-2",
          motorSeries: "MT-2",
          plateOrCode: "PL-2",
        },
      })
    ).resolves.toEqual(
      expect.objectContaining({ fixedAssetSerialNumber: "SN-EDIT" })
    );

    expect(updateFixedAssetArticleDetailsSpy).toHaveBeenCalledWith({
      id: 10,
      isLeasing: true,
      observation: "Equipo verificado",
      updatedById: 7,
      assetDetail: expect.objectContaining({
        serialNumber: "SN-EDIT",
        condition: "usado_buen_estado",
        color: "Azul",
      }),
    });

    updateFixedAssetArticleDetailsSpy.mockRestore();
  });

  it("Blocks resolving fixed asset codes for users without permission", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const resolveFixedAssetArticleCodeSpy = vi.spyOn(
      db,
      "resolveFixedAssetArticleCode"
    );

    await expect(
      caller.articles.resolveFixedAssetCode({
        id: 10,
        itemCode: "12120100014",
      })
    ).rejects.toThrow("No tiene permisos para resolver activos fijos");

    expect(resolveFixedAssetArticleCodeSpy).not.toHaveBeenCalled();
    resolveFixedAssetArticleCodeSpy.mockRestore();
  });

  it("Blocks editing fixed asset details for users without permission", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const updateFixedAssetArticleDetailsSpy = vi.spyOn(
      db,
      "updateFixedAssetArticleDetails"
    );

    await expect(
      caller.articles.updateFixedAssetDetails({
        id: 10,
        assetDetail: {
          serialNumber: "SN-001",
          condition: "nuevo",
        },
      })
    ).rejects.toThrow("No tiene permisos para editar datos del activo fijo");

    expect(updateFixedAssetArticleDetailsSpy).not.toHaveBeenCalled();
    updateFixedAssetArticleDetailsSpy.mockRestore();
  });

  it("Builds project-scoped temporary fixed asset codes with four digits", () => {
    expect(
      db.buildTemporaryFixedAssetItemCode({
        projectCode: "006",
        existingCodes: ["OC-006-0001", "OC-006-0007"],
      })
    ).toBe("OC-006-0008");
  });

  it("Article creator roles can update article type and status", async () => {
    const updateArticleSpy = vi.spyOn(db, "updateArticle").mockResolvedValue({
      id: 1,
      tipoArticulo: 3,
      projectId: null,
      isActive: false,
      allowsTaxWithholding: false,
    } as any);

    for (const { ctx } of [
      createUserContext({ role: "admin", buildreqRole: null }),
      createBodegaContext(),
      createAdminCentralContext(),
    ]) {
      const caller = appRouter.createCaller(ctx);

      await expect(
        caller.articles.update({
          id: 1,
          tipoArticulo: 3,
          isActive: false,
          allowsTaxWithholding: false,
        })
      ).resolves.toEqual(expect.objectContaining({ tipoArticulo: 3 }));
    }

    expect(updateArticleSpy).toHaveBeenCalledTimes(3);
    expect(updateArticleSpy).toHaveBeenCalledWith(1, {
      tipoArticulo: 3,
      projectId: null,
      isActive: false,
      allowsTaxWithholding: false,
      updatedById: expect.any(Number),
    });

    updateArticleSpy.mockRestore();
  });

  it("Admin, Bodega Central and Administración Central can edit article master data", async () => {
    const getArticleItemCodeSpy = vi
      .spyOn(db, "getArticleItemCode")
      .mockResolvedValue("SAP-OLD");
    const getArticleIdByItemCodeSpy = vi
      .spyOn(db, "getArticleIdByItemCode")
      .mockResolvedValue(undefined);
    const articleCodeHasUsageSpy = vi
      .spyOn(db, "articleCodeHasUsage")
      .mockResolvedValue(false);
    const getArticleFinancialGroupCodeSpy = vi
      .spyOn(db, "getArticleFinancialGroupCode")
      .mockResolvedValue(null);
    const getFinancialGroupByCodeSpy = vi
      .spyOn(db, "getFinancialGroupByCode")
      .mockResolvedValue({
        financialGroupCode: "02019901",
        isActive: true,
      } as any);
    const updateArticleSpy = vi
      .spyOn(db, "updateArticle")
      .mockImplementation(async (id, data) => ({ id, ...data }) as any);

    const authorizedContexts = [
      createUserContext({ role: "admin", buildreqRole: null }),
      createBodegaContext(),
      createAdminCentralContext(),
    ];

    for (const [index, { ctx }] of authorizedContexts.entries()) {
      const caller = appRouter.createCaller(ctx);
      const itemCode = `SAP-NEW-${index + 1}`;

      await expect(
        caller.articles.update({
          id: 1,
          itemCode,
          description: "Descripción actualizada",
          itemGroup: "Grupo actualizado",
          unit: "gal",
          financialGroupCode: "02019901",
          tipoArticulo: 1,
          isActive: true,
          allowsTaxWithholding: true,
        })
      ).resolves.toEqual(expect.objectContaining({ itemCode }));
    }

    expect(getArticleItemCodeSpy).toHaveBeenCalledTimes(3);
    expect(getArticleIdByItemCodeSpy).toHaveBeenCalledTimes(3);
    expect(articleCodeHasUsageSpy).toHaveBeenCalledTimes(3);
    expect(updateArticleSpy).toHaveBeenCalledTimes(3);
    expect(updateArticleSpy).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        description: "DESCRIPCIÓN ACTUALIZADA",
        itemGroup: "Grupo actualizado",
        unit: "gal",
        financialGroupCode: "02019901",
      })
    );

    getArticleItemCodeSpy.mockRestore();
    getArticleIdByItemCodeSpy.mockRestore();
    articleCodeHasUsageSpy.mockRestore();
    getArticleFinancialGroupCodeSpy.mockRestore();
    getFinancialGroupByCodeSpy.mockRestore();
    updateArticleSpy.mockRestore();
  });

  it("Blocks changing a SAP code that is already used", async () => {
    const caller = appRouter.createCaller(createBodegaContext().ctx);
    const getArticleItemCodeSpy = vi
      .spyOn(db, "getArticleItemCode")
      .mockResolvedValue("SAP-USED");
    const getArticleIdByItemCodeSpy = vi
      .spyOn(db, "getArticleIdByItemCode")
      .mockResolvedValue(undefined);
    const articleCodeHasUsageSpy = vi
      .spyOn(db, "articleCodeHasUsage")
      .mockResolvedValue(true);
    const updateArticleSpy = vi.spyOn(db, "updateArticle");

    await expect(
      caller.articles.update({
        id: 1,
        itemCode: "SAP-NEW",
        description: "Artículo existente",
        itemGroup: "Materiales",
        tipoArticulo: 1,
        isActive: true,
        allowsTaxWithholding: true,
      })
    ).rejects.toThrow(
      "El código SAP no puede cambiarse porque el artículo ya está utilizado"
    );

    expect(getArticleItemCodeSpy).toHaveBeenCalledWith(1);
    expect(getArticleIdByItemCodeSpy).toHaveBeenCalledWith("SAP-NEW");
    expect(articleCodeHasUsageSpy).toHaveBeenCalledWith("SAP-USED");
    expect(updateArticleSpy).not.toHaveBeenCalled();

    getArticleItemCodeSpy.mockRestore();
    getArticleIdByItemCodeSpy.mockRestore();
    articleCodeHasUsageSpy.mockRestore();
    updateArticleSpy.mockRestore();
  });

  it("Blocks changing a SAP code to an existing catalog code", async () => {
    const caller = appRouter.createCaller(createBodegaContext().ctx);
    const getArticleItemCodeSpy = vi
      .spyOn(db, "getArticleItemCode")
      .mockResolvedValue("SAP-OLD");
    const getArticleIdByItemCodeSpy = vi
      .spyOn(db, "getArticleIdByItemCode")
      .mockResolvedValue(2);
    const articleCodeHasUsageSpy = vi.spyOn(db, "articleCodeHasUsage");
    const updateArticleSpy = vi.spyOn(db, "updateArticle");

    await expect(
      caller.articles.update({
        id: 1,
        itemCode: "SAP-DUPLICATE",
        description: "Artículo existente",
        itemGroup: "Materiales",
        tipoArticulo: 1,
        isActive: true,
        allowsTaxWithholding: true,
      })
    ).rejects.toThrow("Ya existe un artículo con ese código");

    expect(articleCodeHasUsageSpy).not.toHaveBeenCalled();
    expect(updateArticleSpy).not.toHaveBeenCalled();

    getArticleItemCodeSpy.mockRestore();
    getArticleIdByItemCodeSpy.mockRestore();
    articleCodeHasUsageSpy.mockRestore();
    updateArticleSpy.mockRestore();
  });

  it("Rejects invalid article type values", async () => {
    const { ctx } = createUserContext();
    const caller = appRouter.createCaller(ctx);
    const updateArticleSpy = vi.spyOn(db, "updateArticle");

    await expect(
      caller.articles.update({
        id: 1,
        tipoArticulo: 4 as any,
        isActive: true,
        allowsTaxWithholding: true,
      })
    ).rejects.toThrow();

    expect(updateArticleSpy).not.toHaveBeenCalled();
    updateArticleSpy.mockRestore();
  });

  it("Blocks article updates for read-only users", async () => {
    const updateArticleSpy = vi.spyOn(db, "updateArticle");

    for (const { ctx } of [
      createProjectAdminContext(),
      createProjectBodegueroContext(),
      createContableContext(),
      createSuperintendentContext(),
      createIngenieroContext(),
    ]) {
      const caller = appRouter.createCaller(ctx);

      await expect(
        caller.articles.update({
          id: 1,
          tipoArticulo: 1,
          isActive: true,
          allowsTaxWithholding: true,
        })
      ).rejects.toThrow("No tiene permisos para modificar artículos");
    }

    expect(updateArticleSpy).not.toHaveBeenCalled();
    updateArticleSpy.mockRestore();
  });

  it("Blocks article listing for users without a BuildReq role", async () => {
    const { ctx } = createUserContext({ role: "user", buildreqRole: null });
    const caller = appRouter.createCaller(ctx);
    const listArticlesSpy = vi.spyOn(db, "listArticles");

    await expect(caller.articles.list()).rejects.toThrow(
      "No tiene acceso al catálogo de artículos"
    );

    expect(listArticlesSpy).not.toHaveBeenCalled();
    listArticlesSpy.mockRestore();
  });
});

// ============================================================
// Tests: Suppliers catalog
// ============================================================
describe("BuildReq - Suppliers catalog", () => {
  it("only catalog administrators can disable and reactivate a supplier", async () => {
    const update = vi.spyOn(db, "updateSupplier").mockResolvedValue({ id: 5 } as any);
    try {
      for (const { ctx } of [createBodegaContext(), createProjectAdminContext()]) {
        await expect(appRouter.createCaller(ctx).suppliers.setActive({ id: 5, isActive: false }))
          .rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      expect(update).not.toHaveBeenCalled();
      for (const [ctx, isActive] of [
        [createAdminCentralContext().ctx, false],
        [createUserContext().ctx, true],
      ] as const) {
        await appRouter.createCaller(ctx).suppliers.setActive({ id: 5, isActive });
        expect(update).toHaveBeenLastCalledWith(5, { isActive, updatedById: ctx.user!.id });
      }
    } finally {
      update.mockRestore();
    }
  });
  it("Authorized users can list suppliers with filters and pagination", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const listSupplierCatalogSpy = vi
      .spyOn(db, "listSupplierCatalog")
      .mockResolvedValue({
        items: [
          {
            id: 5,
            supplierCode: "PL-00005",
            name: "Proveedor Demo",
            email: "proveedor@example.com",
            allowsTaxWithholding: true,
            subjectToAccountPayments: true,
            isActive: true,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 25,
        totalPages: 1,
      } as any);

    await expect(
      caller.suppliers.list({
        search: "Proveedor",
        isActive: true,
        page: 1,
        pageSize: 25,
      })
    ).resolves.toEqual(
      expect.objectContaining({
        total: 1,
        items: [expect.objectContaining({ allowsTaxWithholding: true })],
      })
    );

    expect(listSupplierCatalogSpy).toHaveBeenCalledWith({
      search: "Proveedor",
      isActive: true,
      page: 1,
      pageSize: 25,
    });

    listSupplierCatalogSpy.mockRestore();
  });

  it("Project Administrator, Project Warehouse and Contable can list suppliers", async () => {
    const listSupplierCatalogSpy = vi
      .spyOn(db, "listSupplierCatalog")
      .mockResolvedValue({
        items: [
          {
            id: 5,
            supplierCode: "PL-00005",
            name: "Proveedor Demo",
            email: "proveedor@example.com",
            allowsTaxWithholding: true,
            subjectToAccountPayments: true,
            isActive: true,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 25,
        totalPages: 1,
      } as any);

    for (const { ctx } of [
      createProjectAdminContext(),
      createProjectBodegueroContext(),
      createContableContext(),
    ]) {
      const caller = appRouter.createCaller(ctx);

      await expect(
        caller.suppliers.list({ page: 1, pageSize: 25 })
      ).resolves.toEqual(
        expect.objectContaining({
          total: 1,
          items: [expect.objectContaining({ supplierCode: "PL-00005" })],
        })
      );
    }

    expect(listSupplierCatalogSpy).toHaveBeenCalledTimes(3);

    listSupplierCatalogSpy.mockRestore();
  });

  it("Administracion Central can create suppliers", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const createSupplierSpy = vi.spyOn(db, "createSupplier").mockResolvedValue({
      id: 9,
      supplierCode: "PROV-00999",
      name: "Proveedor Nuevo",
      email: "compras@proveedor.com",
      rtn: "08019999999999",
      address: "Tegucigalpa",
      allowsTaxWithholding: true,
      subjectToAccountPayments: false,
      isActive: true,
    } as any);

    await expect(
      caller.suppliers.create({
        supplierCode: "prov-00999",
        name: "Proveedor Nuevo",
        email: "Compras@Proveedor.com",
        rtn: "08019999999999",
        address: "Tegucigalpa",
        allowsTaxWithholding: true,
        subjectToAccountPayments: false,
        isActive: true,
      })
    ).resolves.toEqual(
      expect.objectContaining({
        supplierCode: "PROV-00999",
        subjectToAccountPayments: false,
      })
    );

    expect(createSupplierSpy).toHaveBeenCalledWith({
      supplierCode: "PROV-00999",
      name: "Proveedor Nuevo",
      email: "compras@proveedor.com",
      rtn: "08019999999999",
      address: "Tegucigalpa",
      allowsTaxWithholding: true,
      subjectToAccountPayments: false,
      isActive: true,
      demoBatchKey: null,
      createdById: 4,
      updatedById: 4,
    });

    createSupplierSpy.mockRestore();
  });

  it("Jefe de Bodega Central cannot create suppliers", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const createSupplierSpy = vi.spyOn(db, "createSupplier");

    await expect(
      caller.suppliers.create({
        supplierCode: "PROV-00999",
        name: "Proveedor Nuevo",
        allowsTaxWithholding: true,
        subjectToAccountPayments: true,
        isActive: true,
      })
    ).rejects.toThrow("Solo Administración Central puede crear proveedores");

    expect(createSupplierSpy).not.toHaveBeenCalled();
    createSupplierSpy.mockRestore();
  });

  it("Administracion Central can update supplier name, email and fiscal profile", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const hasValidCertificateSpy = vi
      .spyOn(db, "hasValidSupplierAccountPaymentCertificate")
      .mockResolvedValue(false);
    const updateSupplierSpy = vi.spyOn(db, "updateSupplier").mockResolvedValue({
      id: 5,
      name: "Proveedor Corregido",
      email: "compras@proveedor.com",
      rtn: "08019999999999",
      address: "Tegucigalpa",
      allowsTaxWithholding: false,
      subjectToAccountPayments: false,
    } as any);

    await expect(
      caller.suppliers.update({
        id: 5,
        name: "  Proveedor Corregido  ",
        email: "Compras@Proveedor.com",
        rtn: "08019999999999",
        address: "Tegucigalpa",
        allowsTaxWithholding: false,
        subjectToAccountPayments: false,
      })
    ).resolves.toEqual(
      expect.objectContaining({
        name: "Proveedor Corregido",
        email: "compras@proveedor.com",
        rtn: "08019999999999",
        allowsTaxWithholding: false,
        subjectToAccountPayments: false,
      })
    );

    expect(updateSupplierSpy).toHaveBeenCalledWith(5, {
      name: "Proveedor Corregido",
      email: "compras@proveedor.com",
      rtn: "08019999999999",
      address: "Tegucigalpa",
      allowsTaxWithholding: false,
      subjectToAccountPayments: false,
      updatedById: 4,
    });

    hasValidCertificateSpy.mockRestore();
    updateSupplierSpy.mockRestore();
  });

  it("Super Admin can update supplier name", async () => {
    const { ctx } = createUserContext();
    const hasValidCertificateSpy = vi
      .spyOn(db, "hasValidSupplierAccountPaymentCertificate")
      .mockResolvedValue(false);
    const updateSupplierSpy = vi.spyOn(db, "updateSupplier").mockResolvedValue({
      id: 5,
      name: "Proveedor Corregido",
    } as any);

    await expect(
      appRouter.createCaller(ctx).suppliers.update({
        id: 5,
        name: "Proveedor Corregido",
      })
    ).resolves.toEqual(
      expect.objectContaining({ name: "Proveedor Corregido" })
    );
    expect(updateSupplierSpy).toHaveBeenCalledWith(5, {
      name: "Proveedor Corregido",
      updatedById: 1,
    });

    hasValidCertificateSpy.mockRestore();
    updateSupplierSpy.mockRestore();
  });

  it("Only Super Admin and Administracion Central can update supplier name", async () => {
    const updateSupplierSpy = vi.spyOn(db, "updateSupplier");

    for (const { ctx } of [
      createProjectAdminContext(),
      createBodegaContext(),
    ]) {
      await expect(
        appRouter.createCaller(ctx).suppliers.update({
          id: 5,
          name: "Proveedor Corregido",
        })
      ).rejects.toThrow(
        "No tiene permisos para modificar el nombre del proveedor"
      );
    }

    expect(updateSupplierSpy).not.toHaveBeenCalled();
    updateSupplierSpy.mockRestore();
  });

  it("Locks supplier fiscal flags while an account payment certificate is valid", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const hasValidCertificateSpy = vi
      .spyOn(db, "hasValidSupplierAccountPaymentCertificate")
      .mockResolvedValue(true);
    const updateSupplierSpy = vi.spyOn(db, "updateSupplier");

    await expect(
      caller.suppliers.update({
        id: 5,
        allowsTaxWithholding: false,
        subjectToAccountPayments: true,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "La constancia de pagos a cuenta vigente no permite modificar estos valores fiscales",
    });

    expect(updateSupplierSpy).not.toHaveBeenCalled();
    hasValidCertificateSpy.mockRestore();
    updateSupplierSpy.mockRestore();
  });

  it("Preserves manual fiscal flags when updating other supplier data", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const hasValidCertificateSpy = vi
      .spyOn(db, "hasValidSupplierAccountPaymentCertificate")
      .mockResolvedValue(true);
    const updateSupplierSpy = vi.spyOn(db, "updateSupplier").mockResolvedValue({
      id: 5,
      address: "Tegucigalpa",
      allowsTaxWithholding: true,
      subjectToAccountPayments: false,
    } as any);

    await expect(
      caller.suppliers.update({
        id: 5,
        address: "Tegucigalpa",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        allowsTaxWithholding: true,
        subjectToAccountPayments: false,
      })
    );

    expect(updateSupplierSpy).toHaveBeenCalledWith(5, {
      address: "Tegucigalpa",
      updatedById: 4,
    });
    hasValidCertificateSpy.mockRestore();
    updateSupplierSpy.mockRestore();
  });

  it("Project Administrator can update supplier fiscal flags", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const updateSupplierSpy = vi.spyOn(db, "updateSupplier").mockResolvedValue({
      id: 5,
      address: "Tegucigalpa",
      allowsTaxWithholding: false,
      subjectToAccountPayments: false,
    } as any);

    await expect(
      caller.suppliers.update({
        id: 5,
        address: "Tegucigalpa",
        allowsTaxWithholding: false,
        subjectToAccountPayments: false,
      })
    ).resolves.toEqual(
      expect.objectContaining({
        address: "Tegucigalpa",
        allowsTaxWithholding: false,
        subjectToAccountPayments: false,
      })
    );

    expect(updateSupplierSpy).toHaveBeenCalledWith(5, {
      address: "Tegucigalpa",
      allowsTaxWithholding: false,
      subjectToAccountPayments: false,
      updatedById: 5,
    });
    updateSupplierSpy.mockRestore();
  });

  it("Project Administrator cannot update supplier RTN", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const updateSupplierSpy = vi.spyOn(db, "updateSupplier");

    await expect(
      caller.suppliers.update({
        id: 5,
        rtn: "08019999999999",
        address: "Tegucigalpa",
        allowsTaxWithholding: false,
        subjectToAccountPayments: false,
      })
    ).rejects.toThrow("No tiene permisos para modificar el RTN del proveedor");

    expect(updateSupplierSpy).not.toHaveBeenCalled();
    updateSupplierSpy.mockRestore();
  });

  it("Project Administrator cannot update supplier email", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const updateSupplierSpy = vi.spyOn(db, "updateSupplier");

    await expect(
      caller.suppliers.update({
        id: 5,
        email: "compras@proveedor.com",
      })
    ).rejects.toThrow(
      "No tiene permisos para modificar el correo del proveedor"
    );

    expect(updateSupplierSpy).not.toHaveBeenCalled();
    updateSupplierSpy.mockRestore();
  });

  it("Blocks supplier listing for unauthorized roles", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const listSupplierCatalogSpy = vi.spyOn(db, "listSupplierCatalog");

    await expect(caller.suppliers.list({})).rejects.toThrow(
      "No tiene acceso al catálogo de proveedores"
    );

    expect(listSupplierCatalogSpy).not.toHaveBeenCalled();
    listSupplierCatalogSpy.mockRestore();
  });

  it("Blocks supplier Excel import analysis for unauthorized roles", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const analyzeSupplierExcelImportSpy = vi.spyOn(
      db,
      "analyzeSupplierExcelImport"
    );

    await expect(
      caller.suppliers.analyzeExcelImport({
        fileName: "proveedores.xlsx",
        fileBase64: "ZXhjZWw=",
      })
    ).rejects.toThrow("No tiene acceso al catálogo de proveedores");

    expect(analyzeSupplierExcelImportSpy).not.toHaveBeenCalled();
    analyzeSupplierExcelImportSpy.mockRestore();
  });

  it("Jefe de Bodega Central cannot create suppliers through Excel import", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const analyzeSupplierExcelImportSpy = vi.spyOn(
      db,
      "analyzeSupplierExcelImport"
    );
    const importSupplierExcelSpy = vi.spyOn(db, "importSupplierExcel");

    await expect(
      caller.suppliers.analyzeExcelImport({
        fileName: "proveedores.xlsx",
        fileBase64: "ZXhjZWw=",
      })
    ).rejects.toThrow("Solo Administración Central puede crear proveedores");

    await expect(
      caller.suppliers.importExcel({
        fileName: "proveedores.xlsx",
        fileBase64: "ZXhjZWw=",
      })
    ).rejects.toThrow("Solo Administración Central puede crear proveedores");

    expect(analyzeSupplierExcelImportSpy).not.toHaveBeenCalled();
    expect(importSupplierExcelSpy).not.toHaveBeenCalled();
    analyzeSupplierExcelImportSpy.mockRestore();
    importSupplierExcelSpy.mockRestore();
  });

  it("Authorized users can analyze supplier Excel without importing", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const analyzeSupplierExcelImportSpy = vi
      .spyOn(db, "analyzeSupplierExcelImport")
      .mockResolvedValue({
        sheetName: "PROVEEDORES",
        totalRows: 2,
        validRows: 2,
        insertCount: 2,
        updateCount: 0,
        generatedCodeCount: 2,
        errors: [],
        warnings: [],
        preview: [],
      } as any);
    const importSupplierExcelSpy = vi.spyOn(db, "importSupplierExcel");

    await expect(
      caller.suppliers.analyzeExcelImport({
        fileName: "proveedores.xlsx",
        fileBase64: "ZXhjZWw=",
      })
    ).resolves.toMatchObject({
      totalRows: 2,
      insertCount: 2,
      generatedCodeCount: 2,
    });

    expect(analyzeSupplierExcelImportSpy).toHaveBeenCalledWith({
      fileName: "proveedores.xlsx",
      fileBase64: "ZXhjZWw=",
    });
    expect(importSupplierExcelSpy).not.toHaveBeenCalled();

    analyzeSupplierExcelImportSpy.mockRestore();
    importSupplierExcelSpy.mockRestore();
  });

  it("Authorized users can import supplier Excel", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const importSupplierExcelSpy = vi
      .spyOn(db, "importSupplierExcel")
      .mockResolvedValue({
        sheetName: "PROVEEDORES",
        totalRows: 2,
        validRows: 2,
        insertCount: 1,
        updateCount: 1,
        generatedCodeCount: 1,
        inserted: 1,
        updated: 1,
        errors: [],
        warnings: [],
        preview: [],
      } as any);

    await expect(
      caller.suppliers.importExcel({
        fileName: "proveedores.xlsx",
        fileBase64: "ZXhjZWw=",
      })
    ).resolves.toMatchObject({
      inserted: 1,
      updated: 1,
    });

    expect(importSupplierExcelSpy).toHaveBeenCalledWith(
      {
        fileName: "proveedores.xlsx",
        fileBase64: "ZXhjZWw=",
      },
      { userId: 4 }
    );

    importSupplierExcelSpy.mockRestore();
  });

  it("Authorized users can create and deactivate supplier document types", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const createSupplierDocumentTypeSpy = vi
      .spyOn(db, "createSupplierDocumentType")
      .mockResolvedValue({
        id: 9,
        code: "constancia_pago_a_cuenta",
        name: "Constancia de pagos a cuenta",
        expirationMode: "required",
        isActive: true,
      } as any);
    const updateSupplierDocumentTypeSpy = vi
      .spyOn(db, "updateSupplierDocumentType")
      .mockResolvedValue({ id: 9, isActive: false } as any);

    await expect(
      caller.suppliers.createDocumentType({
        name: "Constancia de pagos a cuenta",
        expirationMode: "required",
        isActive: true,
      })
    ).resolves.toEqual(expect.objectContaining({ id: 9 }));

    expect(createSupplierDocumentTypeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "constancia_de_pagos_a_cuenta",
        expirationMode: "required",
      })
    );

    await expect(
      caller.suppliers.deactivateDocumentType({ id: 9 })
    ).resolves.toEqual(expect.objectContaining({ isActive: false }));
    expect(updateSupplierDocumentTypeSpy).toHaveBeenCalledWith(9, {
      isActive: false,
    });

    createSupplierDocumentTypeSpy.mockRestore();
    updateSupplierDocumentTypeSpy.mockRestore();
  });

  it("Project Administrator can list supplier document types but cannot manage them", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const listSupplierDocumentTypesSpy = vi
      .spyOn(db, "listSupplierDocumentTypes")
      .mockResolvedValue([
        {
          id: 3,
          code: "rtn",
          name: "RTN",
          expirationMode: "none",
          isActive: true,
        },
      ] as any);
    const createSupplierDocumentTypeSpy = vi.spyOn(
      db,
      "createSupplierDocumentType"
    );
    const updateSupplierDocumentTypeSpy = vi.spyOn(
      db,
      "updateSupplierDocumentType"
    );

    await expect(
      caller.suppliers.listDocumentTypes({ includeInactive: true })
    ).resolves.toEqual([expect.objectContaining({ name: "RTN" })]);

    await expect(
      caller.suppliers.createDocumentType({
        name: "Constancia de pagos a cuenta",
        expirationMode: "required",
        isActive: true,
      })
    ).rejects.toThrow("No tiene permisos para modificar el catálogo");
    await expect(
      caller.suppliers.updateDocumentType({
        id: 3,
        name: "RTN actualizado",
      })
    ).rejects.toThrow("No tiene permisos para modificar el catálogo");
    await expect(
      caller.suppliers.deactivateDocumentType({ id: 3 })
    ).rejects.toThrow("No tiene permisos para modificar el catálogo");

    expect(listSupplierDocumentTypesSpy).toHaveBeenCalledWith({
      includeInactive: true,
    });
    expect(createSupplierDocumentTypeSpy).not.toHaveBeenCalled();
    expect(updateSupplierDocumentTypeSpy).not.toHaveBeenCalled();

    listSupplierDocumentTypesSpy.mockRestore();
    createSupplierDocumentTypeSpy.mockRestore();
    updateSupplierDocumentTypeSpy.mockRestore();
  });

  it("Rejects supplier documents with required expiration and no expiration date", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getSupplierByIdSpy = vi
      .spyOn(db, "getSupplierById")
      .mockResolvedValue({ id: 5, name: "Proveedor Demo" } as any);
    const getSupplierDocumentTypeByIdSpy = vi
      .spyOn(db, "getSupplierDocumentTypeById")
      .mockResolvedValue({
        id: 1,
        name: "Constancia de pagos a cuenta",
        expirationMode: "required",
        isActive: true,
      } as any);
    const storagePutSpy = vi.spyOn(storage, "storagePut");
    const createAttachmentSpy = vi.spyOn(db, "createAttachment");

    await expect(
      caller.suppliers.createDocument({
        supplierId: 5,
        documentTypeId: 1,
        documentDate: "2026-05-01",
        expirationDate: "",
        description: "Constancia vigente",
        fileName: "constancia.pdf",
        fileData: VALID_PDF_BASE64,
        mimeType: "application/pdf",
        fileSize: 40,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Ingrese la fecha de vencimiento para este tipo de documento",
    });

    expect(storagePutSpy).not.toHaveBeenCalled();
    expect(createAttachmentSpy).not.toHaveBeenCalled();

    getSupplierByIdSpy.mockRestore();
    getSupplierDocumentTypeByIdSpy.mockRestore();
    storagePutSpy.mockRestore();
    createAttachmentSpy.mockRestore();
  });

  it("Allows supplier RTN documents without expiration date", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const documentType = {
      id: 3,
      code: "rtn",
      name: "RTN",
      description: null,
      expirationMode: "none",
      isActive: true,
    };
    const attachment = {
      id: 101,
      entityType: "supplier",
      entityId: 5,
      fileName: "rtn.pdf",
      fileKey: "buildreq/supplier/5/rtn.pdf",
      fileUrl: "https://storage.local/old-rtn.pdf",
      mimeType: "application/pdf",
      fileSize: 40,
      category: "documento_proveedor",
      uploadedById: ctx.user!.id,
      createdAt: new Date(),
    };
    const supplierDocument = {
      id: 44,
      supplierId: 5,
      documentTypeId: 3,
      attachmentId: 101,
      documentDate: new Date("2026-05-01T00:00:00"),
      expirationDate: null,
      description: "RTN actualizado",
      createdById: ctx.user!.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const getSupplierByIdSpy = vi
      .spyOn(db, "getSupplierById")
      .mockResolvedValue({ id: 5, name: "Proveedor Demo" } as any);
    const getSupplierDocumentTypeByIdSpy = vi
      .spyOn(db, "getSupplierDocumentTypeById")
      .mockResolvedValue(documentType as any);
    const storagePutSpy = vi.spyOn(storage, "storagePut").mockResolvedValue({
      key: attachment.fileKey,
      url: "https://storage.local/rtn.pdf",
    });
    const createAttachmentSpy = vi
      .spyOn(db, "createAttachment")
      .mockResolvedValue({ id: attachment.id });
    const createSupplierDocumentSpy = vi
      .spyOn(db, "createSupplierDocument")
      .mockResolvedValue(supplierDocument as any);
    const getSupplierDocumentByIdSpy = vi
      .spyOn(db, "getSupplierDocumentById")
      .mockResolvedValue({
        document: supplierDocument,
        documentType,
        attachment,
        createdBy: { id: ctx.user!.id, name: "Admin", email: "admin@test.com" },
      } as any);
    const storageGetSpy = vi.spyOn(storage, "storageGet").mockResolvedValue({
      key: attachment.fileKey,
      url: "https://storage.local/signed-rtn.pdf",
    });

    await expect(
      caller.suppliers.createDocument({
        supplierId: 5,
        documentTypeId: 3,
        documentDate: "2026-05-01",
        description: "RTN actualizado",
        fileName: "rtn.pdf",
        fileData: VALID_PDF_BASE64,
        mimeType: "application/pdf",
        fileSize: 40,
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 44,
        expirationDate: null,
        status: "sin_vencimiento",
        attachment: expect.objectContaining({
          fileUrl: "https://storage.local/signed-rtn.pdf",
        }),
      })
    );

    expect(createAttachmentSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "supplier",
        entityId: 5,
        category: "documento_proveedor",
      })
    );
    expect(createSupplierDocumentSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        supplierId: 5,
        documentTypeId: 3,
        expirationDate: null,
      })
    );

    getSupplierByIdSpy.mockRestore();
    getSupplierDocumentTypeByIdSpy.mockRestore();
    storagePutSpy.mockRestore();
    createAttachmentSpy.mockRestore();
    createSupplierDocumentSpy.mockRestore();
    getSupplierDocumentByIdSpy.mockRestore();
    storageGetSpy.mockRestore();
  });

  it("Lists supplier documents with computed expired status", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getSupplierByIdSpy = vi
      .spyOn(db, "getSupplierById")
      .mockResolvedValue({ id: 5, name: "Proveedor Demo" } as any);
    const listSupplierDocumentsSpy = vi
      .spyOn(db, "listSupplierDocuments")
      .mockResolvedValue([
        {
          document: {
            id: 45,
            supplierId: 5,
            documentTypeId: 2,
            attachmentId: 102,
            documentDate: new Date("2026-01-01T00:00:00"),
            expirationDate: new Date("2000-01-01T00:00:00"),
            description: "Contrato vencido",
            createdById: 4,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          documentType: {
            id: 2,
            code: "contrato",
            name: "Contrato",
            expirationMode: "required",
            isActive: true,
          },
          attachment: {
            id: 102,
            entityType: "supplier",
            entityId: 5,
            fileName: "contrato.pdf",
            fileKey: "buildreq/supplier/5/contrato.pdf",
            fileUrl: "https://storage.local/old-contrato.pdf",
            mimeType: "application/pdf",
            fileSize: 40,
            category: "documento_proveedor",
            uploadedById: 4,
            createdAt: new Date(),
          },
          createdBy: { id: 4, name: "Admin", email: "admin@test.com" },
        } as any,
      ]);
    const storageGetSpy = vi.spyOn(storage, "storageGet").mockResolvedValue({
      key: "buildreq/supplier/5/contrato.pdf",
      url: "https://storage.local/signed-contrato.pdf",
    });

    await expect(
      caller.suppliers.listDocuments({ supplierId: 5 })
    ).resolves.toEqual([
      expect.objectContaining({
        id: 45,
        status: "vencido",
        attachment: expect.objectContaining({
          fileUrl: "https://storage.local/signed-contrato.pdf",
        }),
      }),
    ]);

    getSupplierByIdSpy.mockRestore();
    listSupplierDocumentsSpy.mockRestore();
    storageGetSpy.mockRestore();
  });

  it("Project Administrator can list supplier documents", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getSupplierByIdSpy = vi
      .spyOn(db, "getSupplierById")
      .mockResolvedValue({ id: 5, name: "Proveedor Demo" } as any);
    const listSupplierDocumentsSpy = vi
      .spyOn(db, "listSupplierDocuments")
      .mockResolvedValue([
        {
          document: {
            id: 45,
            supplierId: 5,
            documentTypeId: 3,
            attachmentId: 102,
            documentDate: new Date("2026-01-01T00:00:00"),
            expirationDate: null,
            description: "RTN",
            createdById: 5,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          documentType: {
            id: 3,
            code: "rtn",
            name: "RTN",
            expirationMode: "none",
            isActive: true,
          },
          attachment: {
            id: 102,
            entityType: "supplier",
            entityId: 5,
            fileName: "rtn.pdf",
            fileKey: "buildreq/supplier/5/rtn.pdf",
            fileUrl: "https://storage.local/old-rtn.pdf",
            mimeType: "application/pdf",
            fileSize: 40,
            category: "documento_proveedor",
            uploadedById: 5,
            createdAt: new Date(),
          },
          createdBy: { id: 5, name: "Admin Proyecto", email: "ap@test.com" },
        } as any,
      ]);
    const storageGetSpy = vi.spyOn(storage, "storageGet").mockResolvedValue({
      key: "buildreq/supplier/5/rtn.pdf",
      url: "https://storage.local/signed-rtn.pdf",
    });

    await expect(
      caller.suppliers.listDocuments({ supplierId: 5 })
    ).resolves.toEqual([
      expect.objectContaining({
        id: 45,
        status: "sin_vencimiento",
        attachment: expect.objectContaining({
          fileUrl: "https://storage.local/signed-rtn.pdf",
        }),
      }),
    ]);

    getSupplierByIdSpy.mockRestore();
    listSupplierDocumentsSpy.mockRestore();
    storageGetSpy.mockRestore();
  });

  it("Project Administrator can create supplier documents with validity dates", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const documentType = {
      id: 4,
      code: "constancia_pago_a_cuenta",
      name: "Constancia de pagos a cuenta",
      description: null,
      expirationMode: "required",
      isActive: true,
    };
    const attachment = {
      id: 110,
      entityType: "supplier",
      entityId: 5,
      fileName: "constancia.pdf",
      fileKey: "buildreq/supplier/5/constancia.pdf",
      fileUrl: "https://storage.local/old-constancia.pdf",
      mimeType: "application/pdf",
      fileSize: 40,
      category: "documento_proveedor",
      uploadedById: ctx.user!.id,
      createdAt: new Date(),
    };
    const supplierDocument = {
      id: 55,
      supplierId: 5,
      documentTypeId: 4,
      attachmentId: 110,
      documentDate: new Date("2026-07-01T00:00:00"),
      expirationDate: new Date("2026-09-30T00:00:00"),
      description: "Constancia vigente",
      createdById: ctx.user!.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const getSupplierByIdSpy = vi
      .spyOn(db, "getSupplierById")
      .mockResolvedValue({ id: 5, name: "Proveedor Demo" } as any);
    const getSupplierDocumentTypeByIdSpy = vi
      .spyOn(db, "getSupplierDocumentTypeById")
      .mockResolvedValue(documentType as any);
    const storagePutSpy = vi.spyOn(storage, "storagePut").mockResolvedValue({
      key: attachment.fileKey,
      url: "https://storage.local/constancia.pdf",
    });
    const createAttachmentSpy = vi
      .spyOn(db, "createAttachment")
      .mockResolvedValue({ id: attachment.id });
    const createSupplierDocumentSpy = vi
      .spyOn(db, "createSupplierDocument")
      .mockResolvedValue(supplierDocument as any);
    const updateSupplierSpy = vi.spyOn(db, "updateSupplier");
    const getSupplierDocumentByIdSpy = vi
      .spyOn(db, "getSupplierDocumentById")
      .mockResolvedValue({
        document: supplierDocument,
        documentType,
        attachment,
        createdBy: {
          id: ctx.user!.id,
          name: "Admin Proyecto",
          email: "ap@test.com",
        },
      } as any);
    const storageGetSpy = vi.spyOn(storage, "storageGet").mockResolvedValue({
      key: attachment.fileKey,
      url: "https://storage.local/signed-constancia.pdf",
    });

    await expect(
      caller.suppliers.createDocument({
        supplierId: 5,
        documentTypeId: 4,
        documentDate: "2026-07-01",
        expirationDate: "2026-09-30",
        description: "Constancia vigente",
        fileName: "constancia.pdf",
        fileData: VALID_PDF_BASE64,
        mimeType: "application/pdf",
        fileSize: 40,
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 55,
        status: "vigente",
        attachment: expect.objectContaining({
          fileUrl: "https://storage.local/signed-constancia.pdf",
        }),
      })
    );

    expect(createAttachmentSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "supplier",
        entityId: 5,
        category: "documento_proveedor",
        uploadedById: ctx.user!.id,
      })
    );
    expect(createSupplierDocumentSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        supplierId: 5,
        documentTypeId: 4,
        description: "Constancia vigente",
        createdById: ctx.user!.id,
        documentDate: expect.any(Date),
        expirationDate: expect.any(Date),
      })
    );
    expect(updateSupplierSpy).not.toHaveBeenCalled();

    getSupplierByIdSpy.mockRestore();
    getSupplierDocumentTypeByIdSpy.mockRestore();
    storagePutSpy.mockRestore();
    createAttachmentSpy.mockRestore();
    createSupplierDocumentSpy.mockRestore();
    updateSupplierSpy.mockRestore();
    getSupplierDocumentByIdSpy.mockRestore();
    storageGetSpy.mockRestore();
  });

  it("Project Administrator can update supplier document validity dates", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const currentDocumentType = {
      id: 3,
      code: "rtn",
      name: "RTN",
      expirationMode: "none",
      isActive: true,
    };
    const updatedDocumentType = {
      id: 4,
      code: "constancia_pago_a_cuenta",
      name: "Constancia de pagos a cuenta",
      expirationMode: "required",
      isActive: true,
    };
    const attachment = {
      id: 102,
      entityType: "supplier",
      entityId: 5,
      fileName: "constancia.pdf",
      fileKey: "buildreq/supplier/5/constancia.pdf",
      fileUrl: "https://storage.local/old-constancia.pdf",
      mimeType: "application/pdf",
      fileSize: 40,
      category: "documento_proveedor",
      uploadedById: ctx.user!.id,
      createdAt: new Date(),
    };
    const currentDocument = {
      id: 45,
      supplierId: 5,
      documentTypeId: 3,
      attachmentId: 102,
      documentDate: new Date("2026-01-01T00:00:00"),
      expirationDate: null,
      description: "RTN",
      createdById: ctx.user!.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const updatedDocument = {
      ...currentDocument,
      documentTypeId: 4,
      documentDate: new Date("2026-07-01T00:00:00"),
      expirationDate: new Date("2026-12-31T00:00:00"),
      description: "Vigencia actualizada",
    };
    const getSupplierDocumentByIdSpy = vi
      .spyOn(db, "getSupplierDocumentById")
      .mockResolvedValueOnce({
        document: currentDocument,
        documentType: currentDocumentType,
        attachment,
        createdBy: null,
      } as any)
      .mockResolvedValueOnce({
        document: updatedDocument,
        documentType: updatedDocumentType,
        attachment,
        createdBy: null,
      } as any);
    const getSupplierDocumentTypeByIdSpy = vi
      .spyOn(db, "getSupplierDocumentTypeById")
      .mockResolvedValue(updatedDocumentType as any);
    const updateSupplierDocumentSpy = vi
      .spyOn(db, "updateSupplierDocument")
      .mockResolvedValue({ id: 45 } as any);
    const updateSupplierSpy = vi.spyOn(db, "updateSupplier");
    const storageGetSpy = vi.spyOn(storage, "storageGet").mockResolvedValue({
      key: attachment.fileKey,
      url: "https://storage.local/signed-constancia.pdf",
    });

    await expect(
      caller.suppliers.updateDocument({
        id: 45,
        documentTypeId: 4,
        documentDate: "2026-07-01",
        expirationDate: "2026-12-31",
        description: "Vigencia actualizada",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 45,
        documentTypeId: 4,
        status: "vigente",
        description: "Vigencia actualizada",
      })
    );

    expect(updateSupplierDocumentSpy).toHaveBeenCalledWith(
      45,
      expect.objectContaining({
        documentTypeId: 4,
        documentDate: expect.any(Date),
        expirationDate: expect.any(Date),
        description: "Vigencia actualizada",
      })
    );
    expect(updateSupplierSpy).not.toHaveBeenCalled();

    getSupplierDocumentByIdSpy.mockRestore();
    getSupplierDocumentTypeByIdSpy.mockRestore();
    updateSupplierDocumentSpy.mockRestore();
    updateSupplierSpy.mockRestore();
    storageGetSpy.mockRestore();
  });

  it("Project Administrator can delete supplier documents", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const attachment = {
      id: 102,
      fileKey: "buildreq/supplier/5/constancia.pdf",
    };
    const getSupplierDocumentByIdSpy = vi
      .spyOn(db, "getSupplierDocumentById")
      .mockResolvedValue({
        document: { id: 45, supplierId: 5 },
        documentType: { id: 4, name: "Constancia de pagos a cuenta" },
        attachment,
        createdBy: null,
      } as any);
    const storageDeleteSpy = vi
      .spyOn(storage, "storageDelete")
      .mockResolvedValue({
        key: attachment.fileKey,
      });
    const deleteAttachmentSpy = vi
      .spyOn(db, "deleteAttachment")
      .mockResolvedValue(undefined);

    await expect(caller.suppliers.deleteDocument({ id: 45 })).resolves.toEqual({
      success: true,
    });
    expect(storageDeleteSpy).toHaveBeenCalledWith(attachment.fileKey);
    expect(deleteAttachmentSpy).toHaveBeenCalledWith(attachment.id);

    getSupplierDocumentByIdSpy.mockRestore();
    storageDeleteSpy.mockRestore();
    deleteAttachmentSpy.mockRestore();
  });

  it("Blocks supplier document listing for unauthorized roles", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const listSupplierDocumentsSpy = vi.spyOn(db, "listSupplierDocuments");

    await expect(
      caller.suppliers.listDocuments({ supplierId: 5 })
    ).rejects.toThrow("No tiene acceso al catálogo de proveedores");
    expect(listSupplierDocumentsSpy).not.toHaveBeenCalled();

    listSupplierDocumentsSpy.mockRestore();
  });

  it("Project Administrator can create supplier contacts for the assigned project", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getSupplierByIdSpy = vi
      .spyOn(db, "getSupplierById")
      .mockResolvedValue({ id: 5, name: "Proveedor Demo" } as any);
    const getProjectByIdSpy = vi
      .spyOn(db, "getProjectById")
      .mockResolvedValue({ id: 1, code: "P-001", name: "Proyecto Uno" } as any);
    const createSupplierContactSpy = vi
      .spyOn(db, "createSupplierContact")
      .mockResolvedValue({
        id: 30,
        supplierId: 5,
        projectId: 1,
        contactType: "ventas",
        name: "Contacto Proyecto",
        isActive: true,
      } as any);

    await expect(
      caller.suppliers.createContact({
        supplierId: 5,
        projectId: 1,
        contactType: "ventas",
        name: "Contacto Proyecto",
        phone: "9999-9999",
        email: "contacto@proveedor.com",
        isActive: true,
      })
    ).resolves.toEqual(expect.objectContaining({ id: 30, projectId: 1 }));

    expect(createSupplierContactSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        supplierId: 5,
        projectId: 1,
        name: "Contacto Proyecto",
      })
    );

    getSupplierByIdSpy.mockRestore();
    getProjectByIdSpy.mockRestore();
    createSupplierContactSpy.mockRestore();
  });

  it("Project Administrator cannot create supplier contacts for another project", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const createSupplierContactSpy = vi.spyOn(db, "createSupplierContact");

    await expect(
      caller.suppliers.createContact({
        supplierId: 5,
        projectId: 2,
        contactType: "ventas",
        name: "Contacto Otro Proyecto",
        isActive: true,
      })
    ).rejects.toThrow("Solo puede gestionar contactos del proyecto asignado");

    expect(createSupplierContactSpy).not.toHaveBeenCalled();
    createSupplierContactSpy.mockRestore();
  });

  it("Project Administrator cannot update supplier contacts from another project", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getSupplierContactByIdSpy = vi
      .spyOn(db, "getSupplierContactById")
      .mockResolvedValue({
        id: 31,
        supplierId: 5,
        projectId: 2,
        contactType: "ventas",
        name: "Contacto Otro Proyecto",
        isActive: true,
      } as any);
    const updateSupplierContactSpy = vi.spyOn(db, "updateSupplierContact");

    await expect(
      caller.suppliers.updateContact({
        id: 31,
        name: "No debe actualizar",
      })
    ).rejects.toThrow("Solo puede gestionar contactos del proyecto asignado");

    expect(updateSupplierContactSpy).not.toHaveBeenCalled();
    getSupplierContactByIdSpy.mockRestore();
    updateSupplierContactSpy.mockRestore();
  });

  it("Deletes supplier document files and attachment records", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const attachment = {
      id: 102,
      fileKey: "buildreq/supplier/5/contrato.pdf",
    };
    const getSupplierDocumentByIdSpy = vi
      .spyOn(db, "getSupplierDocumentById")
      .mockResolvedValue({
        document: { id: 45, supplierId: 5 },
        documentType: { id: 2, name: "Contrato" },
        attachment,
        createdBy: null,
      } as any);
    const storageDeleteSpy = vi
      .spyOn(storage, "storageDelete")
      .mockResolvedValue({
        key: attachment.fileKey,
      });
    const deleteAttachmentSpy = vi
      .spyOn(db, "deleteAttachment")
      .mockResolvedValue(undefined);

    await expect(caller.suppliers.deleteDocument({ id: 45 })).resolves.toEqual({
      success: true,
    });
    expect(storageDeleteSpy).toHaveBeenCalledWith(attachment.fileKey);
    expect(deleteAttachmentSpy).toHaveBeenCalledWith(attachment.id);

    getSupplierDocumentByIdSpy.mockRestore();
    storageDeleteSpy.mockRestore();
    deleteAttachmentSpy.mockRestore();
  });
});

// ============================================================
// Tests: Project subprojects
// ============================================================
describe("BuildReq - Project subprojects", () => {
  it("Administracion Central can create parent projects", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const createProjectSpy = vi.spyOn(db, "createProject").mockResolvedValue({
      id: 77,
      code: "AC-001",
      name: "Proyecto AC",
    } as any);

    await expect(
      caller.projects.create({
        code: "AC-001",
        name: "Proyecto AC",
        description: "Proyecto creado por Administración Central",
        location: "Tegucigalpa",
        useSecondaryFinancialGroup: true,
        sapProjectCode: "SAP-AC-001",
        startDate: "2026-07-01",
        endDate: "2026-12-31",
        status: "activo",
      })
    ).resolves.toEqual(expect.objectContaining({ id: 77, code: "AC-001" }));

    expect(createProjectSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "AC-001",
        name: "Proyecto AC",
        description: "Proyecto creado por Administración Central",
        location: "Tegucigalpa",
        useSecondaryFinancialGroup: true,
        sapProjectCode: "SAP-AC-001",
        startDate: expect.any(Date),
        endDate: expect.any(Date),
        status: "activo",
      })
    );

    createProjectSpy.mockRestore();
  });

  it("Blocks project roles from creating parent projects", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const createProjectSpy = vi
      .spyOn(db, "createProject")
      .mockResolvedValue({ id: 78 } as any);

    await expect(
      caller.projects.create({
        code: "AP-001",
        name: "Proyecto AP",
      })
    ).rejects.toThrow("No tiene permisos para crear proyectos");

    expect(createProjectSpy).not.toHaveBeenCalled();

    createProjectSpy.mockRestore();
  });

  it("Admin can create subprojects under a parent project", async () => {
    const { ctx } = createUserContext();
    const caller = appRouter.createCaller(ctx);
    const getProjectByIdSpy = vi
      .spyOn(db, "getProjectById")
      .mockResolvedValue({ id: 1, code: "001", name: "Proyecto" } as any);
    const getProjectSubprojectByCodeSpy = vi
      .spyOn(db, "getProjectSubprojectByCode")
      .mockResolvedValue(undefined);
    const createProjectSubprojectSpy = vi
      .spyOn(db, "createProjectSubproject")
      .mockResolvedValue({ id: 10, projectId: 1, code: "SP-001" } as any);

    await expect(
      caller.projects.createSubproject({
        projectId: 1,
        code: "SP-001",
        name: "Etapa 1",
        description: "Movimiento de tierra",
        startDate: "2026-06-01",
        endDate: "2026-06-30",
        isActive: true,
      })
    ).resolves.toEqual(expect.objectContaining({ id: 10, code: "SP-001" }));

    expect(createProjectSubprojectSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
        code: "SP-001",
        name: "Etapa 1",
        description: "Movimiento de tierra",
        startDate: expect.any(Date),
        endDate: expect.any(Date),
        isActive: true,
      })
    );

    getProjectByIdSpy.mockRestore();
    getProjectSubprojectByCodeSpy.mockRestore();
    createProjectSubprojectSpy.mockRestore();
  });

  it("Administracion Central can create subprojects", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getProjectByIdSpy = vi
      .spyOn(db, "getProjectById")
      .mockResolvedValue({ id: 1, code: "001", name: "Proyecto" } as any);
    const getProjectSubprojectByCodeSpy = vi
      .spyOn(db, "getProjectSubprojectByCode")
      .mockResolvedValue(undefined);
    const createProjectSubprojectSpy = vi
      .spyOn(db, "createProjectSubproject")
      .mockResolvedValue({ id: 14, projectId: 1, code: "SP-AC" } as any);

    await expect(
      caller.projects.createSubproject({
        projectId: 1,
        code: "SP-AC",
        name: "Etapa Administración Central",
        isActive: true,
      })
    ).resolves.toEqual(expect.objectContaining({ id: 14, code: "SP-AC" }));

    expect(createProjectSubprojectSpy).toHaveBeenCalledOnce();

    getProjectByIdSpy.mockRestore();
    getProjectSubprojectByCodeSpy.mockRestore();
    createProjectSubprojectSpy.mockRestore();
  });

  it("Blocks Project Administrator from creating subprojects", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const createProjectSubprojectSpy = vi.spyOn(db, "createProjectSubproject");

    await expect(
      caller.projects.createSubproject({
        projectId: 1,
        code: "SP-AP",
        name: "Etapa Administración Proyecto",
        isActive: true,
      })
    ).rejects.toThrow(
      "Solo el administrador del sistema o Administración Central"
    );

    expect(createProjectSubprojectSpy).not.toHaveBeenCalled();

    createProjectSubprojectSpy.mockRestore();
  });

  it("Project Administrator can still edit assigned subprojects", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getProjectSubprojectByIdSpy = vi
      .spyOn(db, "getProjectSubprojectById")
      .mockResolvedValue({ id: 15, projectId: 1, code: "SP-AP" } as any);
    const getProjectByIdSpy = vi
      .spyOn(db, "getProjectById")
      .mockResolvedValue({ id: 1, code: "001", name: "Proyecto" } as any);
    const getProjectSubprojectByCodeSpy = vi
      .spyOn(db, "getProjectSubprojectByCode")
      .mockResolvedValue({ id: 15, projectId: 1, code: "SP-AP" } as any);
    const updateProjectSubprojectSpy = vi
      .spyOn(db, "updateProjectSubproject")
      .mockResolvedValue({ id: 15, projectId: 1, code: "SP-AP" } as any);

    await expect(
      caller.projects.updateSubproject({
        id: 15,
        projectId: 1,
        code: "SP-AP",
        name: "Etapa actualizada",
        isActive: true,
      })
    ).resolves.toEqual(expect.objectContaining({ id: 15 }));

    expect(updateProjectSubprojectSpy).toHaveBeenCalledWith(
      15,
      expect.objectContaining({ name: "Etapa actualizada" })
    );

    getProjectSubprojectByIdSpy.mockRestore();
    getProjectByIdSpy.mockRestore();
    getProjectSubprojectByCodeSpy.mockRestore();
    updateProjectSubprojectSpy.mockRestore();
  });

  it("Rejects duplicate subproject codes within the same project", async () => {
    const { ctx } = createUserContext();
    const caller = appRouter.createCaller(ctx);
    const getProjectByIdSpy = vi
      .spyOn(db, "getProjectById")
      .mockResolvedValue({ id: 1, code: "001", name: "Proyecto" } as any);
    const getProjectSubprojectByCodeSpy = vi
      .spyOn(db, "getProjectSubprojectByCode")
      .mockResolvedValue({ id: 11, projectId: 1, code: "SP-001" } as any);
    const createProjectSubprojectSpy = vi
      .spyOn(db, "createProjectSubproject")
      .mockResolvedValue({ id: 12 } as any);

    await expect(
      caller.projects.createSubproject({
        projectId: 1,
        code: "SP-001",
        name: "Etapa 1",
        isActive: true,
      })
    ).rejects.toThrow("Ya existe un subproyecto con ese código");

    expect(createProjectSubprojectSpy).not.toHaveBeenCalled();

    getProjectByIdSpy.mockRestore();
    getProjectSubprojectByCodeSpy.mockRestore();
    createProjectSubprojectSpy.mockRestore();
  });

  it("Allows the same subproject code in different parent projects", async () => {
    const { ctx } = createUserContext();
    const caller = appRouter.createCaller(ctx);
    const getProjectByIdSpy = vi
      .spyOn(db, "getProjectById")
      .mockResolvedValue({ id: 2, code: "002", name: "Proyecto 2" } as any);
    const getProjectSubprojectByCodeSpy = vi
      .spyOn(db, "getProjectSubprojectByCode")
      .mockResolvedValue(undefined);
    const createProjectSubprojectSpy = vi
      .spyOn(db, "createProjectSubproject")
      .mockResolvedValue({ id: 13, projectId: 2, code: "SP-001" } as any);

    await expect(
      caller.projects.createSubproject({
        projectId: 2,
        code: "SP-001",
        name: "Etapa espejo",
        isActive: true,
      })
    ).resolves.toEqual(
      expect.objectContaining({ projectId: 2, code: "SP-001" })
    );

    expect(getProjectSubprojectByCodeSpy).toHaveBeenCalledWith(2, "SP-001");

    getProjectByIdSpy.mockRestore();
    getProjectSubprojectByCodeSpy.mockRestore();
    createProjectSubprojectSpy.mockRestore();
  });

  it("Admin can update project dates and active status", async () => {
    const { ctx } = createUserContext();
    const caller = appRouter.createCaller(ctx);
    const updateProjectSpy = vi
      .spyOn(db, "updateProject")
      .mockResolvedValue({ success: true });

    await expect(
      caller.projects.update({
        id: 1,
        startDate: "2026-06-01",
        endDate: "2026-08-15",
        useSecondaryFinancialGroup: false,
        status: "inactivo",
      })
    ).resolves.toEqual({ success: true });

    expect(updateProjectSpy).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        startDate: expect.any(Date),
        endDate: expect.any(Date),
        useSecondaryFinancialGroup: false,
        status: "inactivo",
      })
    );

    updateProjectSpy.mockRestore();
  });

  it("Rejects project or subproject date ranges where end date is before start date", async () => {
    const { ctx } = createUserContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.projects.update({
        id: 1,
        startDate: "2026-08-15",
        endDate: "2026-06-01",
      })
    ).rejects.toThrow("La fecha de fin no puede ser anterior");

    await expect(
      caller.projects.createSubproject({
        projectId: 1,
        code: "SP-001",
        name: "Etapa 1",
        startDate: "2026-08-15",
        endDate: "2026-06-01",
        isActive: true,
      })
    ).rejects.toThrow("La fecha de fin no puede ser anterior");
  });

  it("Project Administrator, Project Warehouse and Contable can consult projects and subprojects", async () => {
    const project = {
      id: 1,
      code: "001",
      name: "Proyecto",
      status: "activo",
    };
    const getProjectByIdSpy = vi
      .spyOn(db, "getProjectById")
      .mockResolvedValue(project as any);
    const listProjectsSpy = vi
      .spyOn(db, "listProjects")
      .mockResolvedValue([project] as any);
    const listProjectSubprojectsSpy = vi
      .spyOn(db, "listProjectSubprojects")
      .mockResolvedValue([
        {
          id: 10,
          projectId: 1,
          code: "SP-001",
          name: "Etapa 1",
          isActive: true,
        },
      ] as any);

    for (const { ctx } of [
      createProjectAdminContext(),
      createProjectBodegueroContext(),
      createContableContext(),
    ]) {
      const caller = appRouter.createCaller(ctx);

      await expect(caller.projects.list({ status: "activo" })).resolves.toEqual(
        [expect.objectContaining({ id: 1 })]
      );
      await expect(
        caller.projects.listSubprojects({ projectId: 1 })
      ).resolves.toEqual([expect.objectContaining({ code: "SP-001" })]);
    }

    expect(listProjectsSpy).toHaveBeenCalledWith("activo");
    expect(listProjectSubprojectsSpy).toHaveBeenCalledTimes(3);

    getProjectByIdSpy.mockRestore();
    listProjectsSpy.mockRestore();
    listProjectSubprojectsSpy.mockRestore();
  });

  it("Blocks non-admin users from creating or editing subprojects", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.projects.createSubproject({
        projectId: 1,
        code: "SP-001",
        name: "Etapa 1",
        isActive: true,
      })
    ).rejects.toThrow("required permission");

    await expect(
      caller.projects.updateSubproject({
        id: 1,
        projectId: 1,
        code: "SP-001",
        name: "Etapa 1",
        isActive: false,
      })
    ).rejects.toThrow("required permission");
  });
});

// ============================================================
// Tests: Role-based access control
// ============================================================
describe("BuildReq - Role-based Access Control", () => {
  it("Ingeniero Residente cannot change material request status", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.materialRequests.updateStatus({ id: 1, status: "en_proceso" })
    ).rejects.toThrow("No tiene permisos para cambiar el estatus");
  });

  it("Ingeniero Residente cannot assign supply flows via direct purchase", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.supplyFlows.createDirectPurchase({
        requestId: 1,
        requestItemId: 1,
        paymentMethod: "fondo_proyecto",
      })
    ).rejects.toThrow("No tiene permisos para registrar compras directas");
  });

  it("Ingeniero Residente can view their scoped supply flow queue", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const listPendingFlowQueueItemsSpy = vi
      .spyOn(db, "listPendingFlowQueueItems")
      .mockResolvedValue([
        {
          item: { id: 11, assignedFlow: "despacho_bodega" },
          request: { id: 21, requestedById: 2 },
          project: { id: 1 },
        },
      ] as any);

    await expect(
      caller.supplyFlows.pendingQueue({ flowType: "despacho_bodega" })
    ).resolves.toHaveLength(1);
    expect(listPendingFlowQueueItemsSpy).toHaveBeenCalledWith({
      flowType: "despacho_bodega",
      requestedById: 2,
    });

    listPendingFlowQueueItemsSpy.mockRestore();
  });

  it("Ingeniero Residente can view their scoped supply flow history", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const listSupplyFlowRecordsSpy = vi
      .spyOn(db, "listSupplyFlowRecords")
      .mockResolvedValue([
        {
          flow: { id: 31, flowType: "despacho_bodega", status: "pendiente" },
          request: { id: 21, requestedById: 2 },
          project: { id: 1 },
        },
      ] as any);

    await expect(
      caller.supplyFlows.list({
        flowType: "despacho_bodega",
        status: "pendiente",
      })
    ).resolves.toHaveLength(1);
    expect(listSupplyFlowRecordsSpy).toHaveBeenCalledWith({
      flowType: "despacho_bodega",
      status: "pendiente",
      requestedById: 2,
    });

    listSupplyFlowRecordsSpy.mockRestore();
  });

  it("Ingeniero Residente sees dashboard stats scoped to their user", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const getDashboardStatsSpy = vi
      .spyOn(db, "getDashboardStats")
      .mockResolvedValue({
        totalRequests: 1,
        totalActiveProjects: 1,
        totalReturns: 0,
        pendingReturns: 0,
        requestsByStatus: [],
        requestsByProject: [],
        requestsByFlow: [],
        recentRequests: [],
      } as any);

    await expect(caller.dashboard.stats()).resolves.toEqual(
      expect.objectContaining({
        totalRequests: 1,
        totalActiveProjects: 1,
      })
    );
    expect(getDashboardStatsSpy).toHaveBeenCalledWith({
      requestedById: 2,
      projectIds: [1],
    });

    getDashboardStatsSpy.mockRestore();
  });

  it("scopes the dashboard financial report and applies the selected period", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const getDashboardFinancialReportSpy = vi
      .spyOn(db, "getDashboardFinancialReport")
      .mockResolvedValue({
        projects: [
          {
            projectId: 1,
            projectCode: "001",
            projectName: "Proyecto Uno",
            purchaseOrdersHnl: 125000,
            invoicesHnl: 80000,
            purchaseOrderCount: 2,
            invoiceCount: 1,
          },
        ],
        totals: {
          purchaseOrdersHnl: 125000,
          invoicesHnl: 80000,
          purchaseOrderCount: 2,
          invoiceCount: 1,
        },
      });

    await expect(
      caller.dashboard.financialReport({
        dateFrom: "2026-01-01",
        dateTo: "2026-01-31",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        totals: expect.objectContaining({
          purchaseOrdersHnl: 125000,
          invoicesHnl: 80000,
        }),
      })
    );
    expect(getDashboardFinancialReportSpy).toHaveBeenCalledWith({
      projectIds: [1],
      dateFrom: new Date("2026-01-01T00:00:00.000"),
      dateTo: new Date("2026-01-31T23:59:59.999"),
    });

    getDashboardFinancialReportSpy.mockRestore();
  });

  it("rejects an invalid dashboard financial report period", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.dashboard.financialReport({
        dateFrom: "2026-02-01",
        dateTo: "2026-01-31",
      })
    ).rejects.toThrow("La fecha inicial no puede ser mayor que la fecha final");
  });

  it("Ingeniero Residente sees sidebar flow counts scoped to their requests", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const sidebarCountsSpy = vi
      .spyOn(db, "getDashboardSidebarCounts")
      .mockResolvedValue({
        materialRequestsPendingApproval: 0,
        supplyFlowsPending: 2,
        purchaseRequestsPending: 0,
        purchaseOrdersEmitted: 0,
        transferRequestsPending: 0,
        fixedAssetsPending: 0,
        invoicesPendingAttention: 0,
        invoicesReviewed: 0,
      });

    await expect(caller.dashboard.sidebarCounts()).resolves.toEqual(
      expect.objectContaining({
        supplyFlowsPending: 2,
        purchaseRequestsPending: 0,
        purchaseOrdersEmitted: 0,
        transferRequestsPending: 0,
      })
    );
    expect(sidebarCountsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestedById: 2,
        projectIds: [1],
        includeMaterialRequests: true,
        includeSupplyFlows: true,
        includePurchaseRequests: false,
        includePurchaseOrders: false,
        includeTransferRequests: false,
      })
    );

    sidebarCountsSpy.mockRestore();
  });

  it("Superuser sees sidebar invoice counts by attention and reviewed status", async () => {
    const { ctx } = createUserContext();
    const caller = appRouter.createCaller(ctx);
    const sidebarCountsSpy = vi
      .spyOn(db, "getDashboardSidebarCounts")
      .mockResolvedValue({
        materialRequestsPendingApproval: 0,
        supplyFlowsPending: 0,
        purchaseRequestsPending: 0,
        purchaseOrdersEmitted: 0,
        transferRequestsPending: 0,
        fixedAssetsPending: 4,
        invoicesPendingAttention: 3,
        invoicesReviewed: 2,
      });

    await expect(caller.dashboard.sidebarCounts()).resolves.toEqual(
      expect.objectContaining({
        invoicesPendingAttention: 3,
        invoicesReviewed: 2,
        fixedAssetsPending: 4,
      })
    );
    expect(sidebarCountsSpy).toHaveBeenCalledTimes(1);
    expect(sidebarCountsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        includeFixedAssets: true,
        includeInvoices: true,
        includeReviewedInvoices: true,
      })
    );

    sidebarCountsSpy.mockRestore();
  });

  it("Admin Central sees sidebar reviewed invoice count", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const sidebarCountsSpy = vi
      .spyOn(db, "getDashboardSidebarCounts")
      .mockResolvedValue({
        materialRequestsPendingApproval: 0,
        supplyFlowsPending: 0,
        purchaseRequestsPending: 0,
        purchaseOrdersEmitted: 0,
        transferRequestsPending: 0,
        fixedAssetsPending: 0,
        invoicesPendingAttention: 0,
        invoicesReviewed: 2,
      });

    await expect(caller.dashboard.sidebarCounts()).resolves.toEqual(
      expect.objectContaining({
        invoicesPendingAttention: 0,
        invoicesReviewed: 2,
      })
    );
    expect(sidebarCountsSpy).toHaveBeenCalledTimes(1);
    expect(sidebarCountsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        includeInvoices: true,
        includeReviewedInvoices: true,
      })
    );

    sidebarCountsSpy.mockRestore();
  });

  it("Contable sees reviewed invoices and pending fixed asset counts", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const sidebarCountsSpy = vi
      .spyOn(db, "getDashboardSidebarCounts")
      .mockResolvedValue({
        materialRequestsPendingApproval: 0,
        supplyFlowsPending: 0,
        purchaseRequestsPending: 0,
        purchaseOrdersEmitted: 0,
        transferRequestsPending: 0,
        fixedAssetsPending: 7,
        invoicesPendingAttention: 0,
        invoicesReviewed: 2,
      });

    await expect(caller.dashboard.sidebarCounts()).resolves.toEqual(
      expect.objectContaining({
        invoicesReviewed: 2,
        fixedAssetsPending: 7,
      })
    );
    expect(sidebarCountsSpy).toHaveBeenCalledTimes(1);
    expect(sidebarCountsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        includeMaterialRequests: false,
        includeSupplyFlows: false,
        includeFixedAssets: true,
        includeInvoices: false,
        includeReviewedInvoices: true,
      })
    );

    sidebarCountsSpy.mockRestore();
  });

  it("Project Administrator without assigned project sees empty scoped purchase sidebar counts", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: null });
    const caller = appRouter.createCaller(ctx);
    const sidebarCountsSpy = vi
      .spyOn(db, "getDashboardSidebarCounts")
      .mockResolvedValue({
        materialRequestsPendingApproval: 0,
        supplyFlowsPending: 0,
        purchaseRequestsPending: 0,
        purchaseOrdersEmitted: 0,
        transferRequestsPending: 0,
        fixedAssetsPending: 0,
        invoicesPendingAttention: 0,
        invoicesReviewed: 0,
      });

    await expect(caller.dashboard.sidebarCounts()).resolves.toEqual(
      expect.objectContaining({
        purchaseRequestsPending: 0,
        purchaseOrdersEmitted: 0,
        transferRequestsPending: 0,
      })
    );

    expect(sidebarCountsSpy).toHaveBeenCalledTimes(1);
    expect(sidebarCountsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectIds: [],
        purchaseProjectIds: [],
        includePurchaseRequests: true,
        includePurchaseOrders: true,
        includeTransferRequests: true,
      })
    );

    sidebarCountsSpy.mockRestore();
  });

  it("Project Administrator without assigned project has empty scoped purchase and project lists only", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: null });
    const caller = appRouter.createCaller(ctx);
    const listMaterialRequestsSpy = vi
      .spyOn(db, "listMaterialRequests")
      .mockResolvedValue([] as any);
    const listPurchaseRequestsSpy = vi
      .spyOn(db, "listPurchaseRequests")
      .mockResolvedValue([] as any);
    const listPurchaseOrdersSpy = vi
      .spyOn(db, "listPurchaseOrders")
      .mockResolvedValue([] as any);
    const listTransferRequestsSpy = vi
      .spyOn(db, "listTransferRequests")
      .mockResolvedValue([] as any);
    const listTransfersSpy = vi
      .spyOn(db, "listTransfers")
      .mockResolvedValue([] as any);
    const listReceiptsSpy = vi
      .spyOn(db, "listReceipts")
      .mockResolvedValue([] as any);
    const listInventoryItemsSpy = vi
      .spyOn(db, "listInventoryItems")
      .mockResolvedValue([] as any);
    const listProjectsSpy = vi
      .spyOn(db, "listProjects")
      .mockResolvedValue([] as any);

    await expect(caller.materialRequests.list()).resolves.toEqual([]);
    await expect(caller.purchaseRequests.list()).resolves.toEqual([]);
    await expect(caller.purchaseOrders.list()).resolves.toEqual([]);
    await expect(caller.transferRequests.list()).resolves.toEqual([]);
    await expect(caller.transfers.list()).resolves.toEqual([]);
    await expect(caller.receipts.list()).resolves.toEqual([]);
    await expect(caller.inventory.list()).resolves.toEqual([]);
    await expect(caller.projects.list()).resolves.toEqual([]);

    expect(listMaterialRequestsSpy).toHaveBeenCalledWith({ projectIds: [] });
    expect(listPurchaseRequestsSpy).toHaveBeenCalledWith({ projectIds: [] });
    expect(listPurchaseOrdersSpy).toHaveBeenCalledWith({ projectIds: [] });
    expect(listTransferRequestsSpy).toHaveBeenCalledWith({ projectIds: [] });
    expect(listTransfersSpy).toHaveBeenCalledWith({ projectIds: [] });
    expect(listReceiptsSpy).toHaveBeenCalledWith({ projectIds: [] });
    expect(listInventoryItemsSpy).toHaveBeenCalledWith({ warehouseIds: [] });
    expect(listProjectsSpy).not.toHaveBeenCalled();

    listMaterialRequestsSpy.mockRestore();
    listPurchaseRequestsSpy.mockRestore();
    listPurchaseOrdersSpy.mockRestore();
    listTransferRequestsSpy.mockRestore();
    listTransfersSpy.mockRestore();
    listReceiptsSpy.mockRestore();
    listInventoryItemsSpy.mockRestore();
    listProjectsSpy.mockRestore();
  });

  it("Project Administrator can only view transfer requests and transfers for their project", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 6 });
    const caller = appRouter.createCaller(ctx);
    const listTransferRequestsSpy = vi
      .spyOn(db, "listTransferRequests")
      .mockResolvedValue([] as any);
    const listTransfersSpy = vi
      .spyOn(db, "listTransfers")
      .mockResolvedValue([] as any);

    await expect(
      caller.transferRequests.list({ projectId: 99, status: "pendiente" })
    ).resolves.toEqual([]);
    await expect(
      caller.transfers.list({ sourceProjectId: 99, status: "confirmado" })
    ).resolves.toEqual([]);
    await expect(
      caller.transfers.list({ receivableOnly: true, destinationProjectId: 99 })
    ).resolves.toEqual([]);

    expect(listTransferRequestsSpy).toHaveBeenCalledWith({
      projectId: 99,
      projectIds: [],
      status: "pendiente",
    });
    expect(listTransfersSpy).toHaveBeenNthCalledWith(1, {
      sourceProjectId: 99,
      projectIds: [6],
      status: "confirmado",
    });
    expect(listTransfersSpy).toHaveBeenNthCalledWith(2, {
      receivableOnly: true,
      destinationProjectId: 99,
      projectIds: [6],
    });

    listTransferRequestsSpy.mockRestore();
    listTransfersSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can only view transfer requests for their project", async () => {
    const { ctx } = createProjectBodegueroContext({ assignedProjectId: 6 });
    const caller = appRouter.createCaller(ctx);
    const listTransferRequestsSpy = vi
      .spyOn(db, "listTransferRequests")
      .mockResolvedValue([] as any);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValueOnce({
        transferRequest: {
          id: 10,
          requestNumber: "ST-2026-0010",
          projectId: 6,
          destinationProjectId: 9,
          status: "pendiente",
        },
        items: [],
      } as any)
      .mockResolvedValueOnce({
        transferRequest: {
          id: 11,
          requestNumber: "ST-2026-0011",
          projectId: 8,
          destinationProjectId: 9,
          status: "pendiente",
        },
        items: [],
      } as any);

    await expect(caller.transferRequests.list()).resolves.toEqual([]);
    await expect(caller.transferRequests.getById({ id: 10 })).resolves.toEqual(
      expect.objectContaining({
        transferRequest: expect.objectContaining({ id: 10 }),
      })
    );
    await expect(caller.transferRequests.getById({ id: 11 })).rejects.toThrow(
      "No tiene acceso a solicitudes de traslado de otro proyecto"
    );

    expect(listTransferRequestsSpy).toHaveBeenCalledWith({
      projectIds: [6],
    });

    listTransferRequestsSpy.mockRestore();
    getTransferRequestByIdSpy.mockRestore();
  });

  it("Project Administrator with multiple assigned projects lists all assigned project data", async () => {
    const { ctx } = createProjectAdminContext({
      assignedProjectId: 1,
      assignedProjectIds: [1, 2],
    });
    const caller = appRouter.createCaller(ctx);
    const listMaterialRequestsSpy = vi
      .spyOn(db, "listMaterialRequests")
      .mockResolvedValue([] as any);
    const listPurchaseOrdersSpy = vi
      .spyOn(db, "listPurchaseOrders")
      .mockResolvedValue([] as any);
    const listInvoicesSpy = vi.spyOn(db, "listInvoices").mockResolvedValue([]);
    const getProjectByIdSpy = vi.spyOn(db, "getProjectById").mockImplementation(
      async (projectId: number) =>
        ({
          id: projectId,
          code: `00${projectId}`,
          name: `Proyecto ${projectId}`,
          status: "activo",
        }) as any
    );

    await expect(caller.materialRequests.list()).resolves.toEqual([]);
    await expect(caller.purchaseOrders.list()).resolves.toEqual([]);
    await expect(caller.invoices.list()).resolves.toEqual([]);
    await expect(caller.projects.list()).resolves.toEqual([
      expect.objectContaining({ id: 1 }),
      expect.objectContaining({ id: 2 }),
    ]);

    expect(listMaterialRequestsSpy).toHaveBeenCalledWith({
      projectIds: [1, 2],
    });
    expect(listPurchaseOrdersSpy).toHaveBeenCalledWith({ projectIds: [1, 2] });
    expect(listInvoicesSpy).toHaveBeenCalledWith(
      expect.objectContaining({ projectIds: [1, 2] })
    );
    expect(getProjectByIdSpy).toHaveBeenCalledWith(1);
    expect(getProjectByIdSpy).toHaveBeenCalledWith(2);

    listMaterialRequestsSpy.mockRestore();
    listPurchaseOrdersSpy.mockRestore();
    listInvoicesSpy.mockRestore();
    getProjectByIdSpy.mockRestore();
  });

  it("Superintendente sees dashboard and requisitions scoped to assigned projects", async () => {
    const { ctx } = createSuperintendentContext({
      assignedProjectId: 1,
      assignedProjectIds: [1, 2],
    });
    const caller = appRouter.createCaller(ctx);
    const getDashboardStatsSpy = vi
      .spyOn(db, "getDashboardStats")
      .mockResolvedValue({
        totalRequests: 2,
        totalActiveProjects: 2,
        totalReturns: 0,
        pendingReturns: 0,
        requestsByStatus: [],
        requestsByProject: [],
        requestsByFlow: [],
        recentRequests: [],
      } as any);
    const listMaterialRequestsSpy = vi
      .spyOn(db, "listMaterialRequests")
      .mockResolvedValue([] as any);

    await expect(caller.dashboard.stats()).resolves.toEqual(
      expect.objectContaining({
        totalRequests: 2,
        totalActiveProjects: 2,
      })
    );
    await expect(caller.materialRequests.list()).resolves.toEqual([]);

    expect(getDashboardStatsSpy).toHaveBeenCalledWith({
      projectIds: [1, 2],
    });
    expect(listMaterialRequestsSpy).toHaveBeenCalledWith({
      projectIds: [1, 2],
    });

    getDashboardStatsSpy.mockRestore();
    listMaterialRequestsSpy.mockRestore();
  });

  it("Superintendente cannot view requisitions outside assigned projects", async () => {
    const { ctx } = createSuperintendentContext({
      assignedProjectId: 1,
      assignedProjectIds: [1],
    });
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 22,
          requestedById: 99,
          projectId: 3,
          status: "pendiente_aprobar",
        },
        items: [],
      } as any);
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: false } as any);

    await expect(
      caller.materialRequests.getById({ id: 22 })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    getMaterialRequestByIdSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
  });

  it("Superintendente can preview requisition items without loading the full detail", async () => {
    const { ctx } = createSuperintendentContext({
      assignedProjectId: 1,
      assignedProjectIds: [1],
    });
    const caller = appRouter.createCaller(ctx);
    const itemsPreview = {
      request: {
        id: 22,
        requestedById: 99,
        projectId: 1,
        status: "en_proceso",
      },
      items: [
        {
          id: 101,
          sapItemCode: "090503534",
          fixedAssetSapItemCode: null,
          itemName: "Taller de mecánica",
          sapItemDescription: "Taller de mecánica",
          quantity: "1.00",
          unit: "unidad",
        },
      ],
    };
    const getMaterialRequestItemsPreviewSpy = vi
      .spyOn(db, "getMaterialRequestItemsPreview")
      .mockResolvedValue(itemsPreview as any);
    const getMaterialRequestByIdSpy = vi.spyOn(db, "getMaterialRequestById");

    await expect(
      caller.materialRequests.itemsPreview({ id: 22 })
    ).resolves.toEqual(itemsPreview);
    expect(getMaterialRequestByIdSpy).not.toHaveBeenCalled();

    getMaterialRequestItemsPreviewSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
  });

  it("Superintendente cannot mutate requisitions", async () => {
    const { ctx } = createSuperintendentContext();
    const caller = appRouter.createCaller(ctx);
    const createMaterialRequestSpy = vi.spyOn(db, "createMaterialRequest");
    const updateMaterialRequestStatusSpy = vi.spyOn(
      db,
      "updateMaterialRequestStatus"
    );
    const assignFlowSpy = vi.spyOn(db, "assignFlow");

    await expect(
      caller.materialRequests.create({
        projectId: 1,
        requestType: "bienes",
        purchaseUrgency: "no_urgente",
        items: [{ itemName: "Cemento", quantity: "1", unit: "und" }],
      })
    ).rejects.toThrow("El Superintendente solo puede consultar requisiciones");
    await expect(
      caller.materialRequests.update({
        id: 22,
        projectId: 1,
        requestType: "bienes",
        purchaseUrgency: "no_urgente",
        items: [{ itemName: "Cemento", quantity: "1", unit: "und" }],
      })
    ).rejects.toThrow("El Superintendente solo puede consultar requisiciones");
    await expect(
      caller.materialRequests.updateStatus({
        id: 22,
        status: "anulada",
      })
    ).rejects.toThrow("El Superintendente solo puede consultar requisiciones");
    await expect(
      caller.materialRequests.assignFlow({
        requestId: 22,
        flowType: "compra_directa",
      })
    ).rejects.toThrow("El Superintendente solo puede consultar requisiciones");
    await expect(
      caller.materialRequests.reviewItems({
        requestId: 22,
        itemIds: [1],
        decision: "aprobada",
      })
    ).rejects.toThrow("El Superintendente solo puede consultar requisiciones");
    await expect(caller.materialRequests.approve({ id: 22 })).rejects.toThrow(
      "El Superintendente solo puede consultar requisiciones"
    );
    await expect(
      caller.materialRequests.reject({ id: 22, reason: "No aplica" })
    ).rejects.toThrow("El Superintendente solo puede consultar requisiciones");
    await expect(
      caller.materialRequests.sendToSap({ requestId: 22 })
    ).rejects.toThrow("El Superintendente solo puede consultar requisiciones");

    expect(createMaterialRequestSpy).not.toHaveBeenCalled();
    expect(updateMaterialRequestStatusSpy).not.toHaveBeenCalled();
    expect(assignFlowSpy).not.toHaveBeenCalled();

    createMaterialRequestSpy.mockRestore();
    updateMaterialRequestStatusSpy.mockRestore();
    assignFlowSpy.mockRestore();
  });

  it("Project Administrator cannot create transfer requests", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 6 });
    const caller = appRouter.createCaller(ctx);
    const createTransferRequestSpy = vi.spyOn(db, "createTransferRequest");

    await expect(
      caller.transferRequests.create({
        projectId: 6,
        destinationType: "proyecto",
        destinationProjectId: 3,
        items: [
          {
            itemName: "Cemento",
            quantity: "10.00",
            unit: "und",
          },
        ],
      })
    ).rejects.toThrow("No tiene permisos para crear solicitudes de traslado");
    expect(createTransferRequestSpy).not.toHaveBeenCalled();

    createTransferRequestSpy.mockRestore();
  });

  it("Ingeniero Residente cannot access inventory", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(caller.inventory.list()).rejects.toThrow(
      "No tiene acceso al inventario"
    );
  });

  it("Ingeniero Residente cannot access warehouse exits", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(caller.warehouseExits.list()).rejects.toThrow(
      "No tiene acceso a salidas de bodega"
    );
    await expect(
      caller.warehouseExits.listPage({ page: 1, pageSize: 50 })
    ).rejects.toThrow("No tiene acceso a salidas de bodega");
    await expect(caller.warehouseExits.requestOptions()).rejects.toThrow(
      "No tiene acceso a salidas de bodega"
    );
  });

  it("Bodega users can query inventory with pagination and sorting", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    const result = await caller.inventory.list({
      page: 2,
      pageSize: 25,
      sortBy: "currentStock",
      sortDir: "desc",
      search: "diesel",
    });

    expect(result).toHaveProperty("items");
    expect(result.pageSize).toBe(25);
    expect(result.sortBy).toBe("currentStock");
    expect(result.sortDir).toBe("desc");
  });

  it.each([
    [
      "Bodeguero de Proyecto",
      () => createProjectBodegueroContext({ assignedProjectId: 17 }),
    ],
    [
      "Administrador de Proyecto",
      () => createProjectAdminContext({ assignedProjectId: 17 }),
    ],
  ])(
    "%s uses warehouse filter before project filter in inventory",
    async (_label, createContext) => {
      const { ctx } = createContext();
      const caller = appRouter.createCaller(ctx);
      const listWarehousesSpy = vi
        .spyOn(db, "listWarehouses")
        .mockResolvedValue([
          { id: 101, displayName: "017 - HEH OCOTEPEQUE" },
        ] as any);
      const listInventoryItemsSpy = vi
        .spyOn(db, "listInventoryItems")
        .mockResolvedValue({
          items: [],
          total: 0,
          page: 1,
          pageSize: 25,
          totalPages: 1,
          sortBy: "name",
          sortDir: "asc",
        } as any);

      await expect(
        caller.inventory.list({
          projectId: 17,
          warehouseId: 101,
          page: 1,
          pageSize: 25,
        })
      ).resolves.toEqual(expect.objectContaining({ items: [] }));

      expect(listInventoryItemsSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: undefined,
          warehouseId: 101,
          warehouseIds: undefined,
        })
      );

      listWarehousesSpy.mockRestore();
      listInventoryItemsSpy.mockRestore();
    }
  );

  it("Bodega users can query warehouses", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    const result = await caller.warehouses.list();

    expect(Array.isArray(result)).toBe(true);
  });

  it("Bodeguero de Proyecto sees transfer origin options without stock quantities", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const listWarehousesSpy = vi.spyOn(db, "listWarehouses").mockResolvedValue([
      { id: 101, displayName: "001 - HEH LA BARCA" },
      { id: 102, displayName: "002 - HEH COMAYAGUA" },
    ] as any);
    const listVisibleWarehouseStockForItemsSpy = vi
      .spyOn(db, "listVisibleWarehouseStockForItems")
      .mockResolvedValue([
        {
          itemId: 31,
          quantity: null,
          quantityHidden: true,
          warehouses: [
            {
              warehouseId: 101,
              displayName: "001 - HEH LA BARCA",
              quantity: null,
              quantityHidden: true,
            },
          ],
        },
      ] as any);

    await expect(
      caller.inventory.visibleWarehouseStockForItems({
        items: [
          {
            id: 31,
            sapItemCode: "050200154",
            itemName: "VARILLA CORRUGADA 1/2X9M",
          },
        ],
      })
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          itemId: 31,
          quantity: null,
          quantityHidden: true,
        }),
      ])
    );

    expect(listWarehousesSpy).toHaveBeenCalledWith({ isActive: true });
    expect(listVisibleWarehouseStockForItemsSpy).toHaveBeenCalledWith({
      warehouseIds: [101, 102],
      hideQuantities: true,
      items: [
        {
          id: 31,
          sapItemCode: "050200154",
          itemName: "VARILLA CORRUGADA 1/2X9M",
        },
      ],
    });

    listWarehousesSpy.mockRestore();
    listVisibleWarehouseStockForItemsSpy.mockRestore();
  });

  it("Administracion Central can list unclassified inventory", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const listInventoryItemsSpy = vi
      .spyOn(db, "listInventoryItems")
      .mockResolvedValue({
        items: [],
        total: 0,
        page: 1,
        pageSize: 25,
        totalPages: 1,
        sortBy: "name",
        sortDir: "asc",
      } as any);

    await expect(
      caller.inventory.list({ unclassifiedOnly: true })
    ).resolves.toEqual(expect.objectContaining({ items: [] }));

    expect(listInventoryItemsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        unclassifiedOnly: true,
      })
    );

    listInventoryItemsSpy.mockRestore();
  });

  it("Jefe de Bodega can include unclassified inventory inside assigned warehouses", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const listWarehousesSpy = vi.spyOn(db, "listWarehouses").mockResolvedValue([
      { id: 101, displayName: "001 - HEH LA BARCA" },
      { id: 102, displayName: "002 - HEH COMAYAGUA" },
    ] as any);
    const listInventoryItemsSpy = vi
      .spyOn(db, "listInventoryItems")
      .mockResolvedValue({
        items: [],
        total: 0,
        page: 1,
        pageSize: 25,
        totalPages: 1,
        sortBy: "name",
        sortDir: "asc",
      } as any);

    await expect(
      caller.inventory.list({
        includeUnclassified: true,
        page: 1,
        pageSize: 25,
      })
    ).resolves.toEqual(expect.objectContaining({ items: [] }));

    expect(listWarehousesSpy).toHaveBeenCalledWith({
      isActive: true,
      assignedUserId: ctx.user!.id,
    });
    expect(listInventoryItemsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        includeUnclassified: true,
        warehouseIds: [101, 102],
      })
    );

    listWarehousesSpy.mockRestore();
    listInventoryItemsSpy.mockRestore();
  });

  it("Jefe de Bodega can include unclassified inventory for an assigned warehouse detail", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const listWarehousesSpy = vi
      .spyOn(db, "listWarehouses")
      .mockResolvedValue([
        { id: 101, displayName: "001 - HEH LA BARCA" },
      ] as any);
    const listInventoryItemsSpy = vi
      .spyOn(db, "listInventoryItems")
      .mockResolvedValue({
        items: [
          {
            id: 901,
            sapItemCode: "050200024",
            name: "CEMENTO GU EN SACO 42.5KG",
            project: null,
            warehouseId: 101,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 25,
        totalPages: 1,
        sortBy: "name",
        sortDir: "asc",
      } as any);

    await expect(
      caller.inventory.list({
        warehouseId: 101,
        includeUnclassified: true,
        page: 1,
        pageSize: 25,
      })
    ).resolves.toEqual(expect.objectContaining({ total: 1 }));

    expect(listWarehousesSpy).toHaveBeenCalledWith({
      isActive: true,
      assignedUserId: ctx.user!.id,
    });
    expect(listInventoryItemsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        warehouseId: 101,
        warehouseIds: undefined,
        includeUnclassified: true,
      })
    );

    listWarehousesSpy.mockRestore();
    listInventoryItemsSpy.mockRestore();
  });

  it("Non warehouse inventory roles cannot include unclassified inventory", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const listInventoryItemsSpy = vi.spyOn(db, "listInventoryItems");

    await expect(
      caller.inventory.list({ includeUnclassified: true })
    ).rejects.toThrow("No tiene acceso a inventario sin proyecto asignado");

    expect(listInventoryItemsSpy).not.toHaveBeenCalled();
    listInventoryItemsSpy.mockRestore();
  });

  it("Jefe de Bodega cannot list unclassified inventory", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const listInventoryItemsSpy = vi.spyOn(db, "listInventoryItems");

    await expect(
      caller.inventory.list({ unclassifiedOnly: true })
    ).rejects.toThrow(
      "Solo Administración Central puede ver inventario por clasificar"
    );

    expect(listInventoryItemsSpy).not.toHaveBeenCalled();
    listInventoryItemsSpy.mockRestore();
  });

  it("Inventory creation requires project and physical warehouse", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const createInventoryItemSpy = vi.spyOn(db, "createInventoryItem");

    await expect(
      caller.inventory.create({
        sapItemCode: "MAT-001",
        name: "Cemento",
        currentStock: "10",
      } as any)
    ).rejects.toThrow();

    expect(createInventoryItemSpy).not.toHaveBeenCalled();
    createInventoryItemSpy.mockRestore();
  });

  it("Normalizes inventory names and descriptions before persistence", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const createInventoryItemSpy = vi
      .spyOn(db, "createInventoryItem")
      .mockResolvedValue({ id: 91 });
    const updateInventoryItemSpy = vi
      .spyOn(db, "updateInventoryItem")
      .mockResolvedValue({ success: true });

    await caller.inventory.create({
      sapItemCode: "MAT-001",
      name: "  Cemento gris  ",
      description: "Bolsa de 42.5 kg",
      projectId: 10,
      warehouseId: 20,
    });
    await caller.inventory.update({
      id: 91,
      name: "Cemento portland",
      description: "Uso estructural",
    });

    expect(createInventoryItemSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "CEMENTO GRIS",
        description: "BOLSA DE 42.5 KG",
      })
    );
    expect(updateInventoryItemSpy).toHaveBeenCalledWith(
      91,
      expect.objectContaining({
        name: "CEMENTO PORTLAND",
        description: "USO ESTRUCTURAL",
      })
    );

    createInventoryItemSpy.mockRestore();
    updateInventoryItemSpy.mockRestore();
  });

  it("Administracion Central classifies selected inventory into project warehouse", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const bulkAssignInventoryProjectSpy = vi
      .spyOn(db, "bulkAssignInventoryProject")
      .mockResolvedValue({ success: true, updatedCount: 2 });

    await expect(
      caller.inventory.bulkAssignProject({
        ids: [11, 12],
        projectId: 13,
        warehouseId: 19,
      })
    ).resolves.toEqual({ success: true, updatedCount: 2 });

    expect(bulkAssignInventoryProjectSpy).toHaveBeenCalledWith(
      [11, 12],
      13,
      19
    );

    bulkAssignInventoryProjectSpy.mockRestore();
  });

  it("Administracion Central classifies filtered unclassified inventory", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const bulkAssignInventoryProjectByFiltersSpy = vi
      .spyOn(db, "bulkAssignInventoryProjectByFilters")
      .mockResolvedValue({ success: true, updatedCount: 5 });

    await expect(
      caller.inventory.bulkAssignProjectByFilters({
        search: "cemento",
        warehouseId: 19,
        targetProjectId: 13,
        targetWarehouseId: 19,
      })
    ).resolves.toEqual({ success: true, updatedCount: 5 });

    expect(bulkAssignInventoryProjectByFiltersSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        search: "cemento",
        warehouseId: 19,
        unclassifiedOnly: true,
      }),
      13,
      19
    );

    bulkAssignInventoryProjectByFiltersSpy.mockRestore();
  });

  it("Administracion Central can mark a warehouse as central", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getWarehouseDetailByIdSpy = vi
      .spyOn(db, "getWarehouseDetailById")
      .mockResolvedValue({
        id: 101,
        projects: [],
        assignedUsers: [],
      } as any);
    const updateWarehouseSpy = vi
      .spyOn(db, "updateWarehouse")
      .mockResolvedValue({ success: true });

    await expect(
      caller.warehouses.update({
        id: 101,
        isCentralWarehouse: true,
      })
    ).resolves.toEqual({ success: true });

    expect(updateWarehouseSpy).toHaveBeenCalledWith(101, {
      isCentralWarehouse: true,
    });

    getWarehouseDetailByIdSpy.mockRestore();
    updateWarehouseSpy.mockRestore();
  });

  it("Administracion Central can mark a warehouse as shared", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getWarehouseDetailByIdSpy = vi
      .spyOn(db, "getWarehouseDetailById")
      .mockResolvedValue({
        id: 101,
        projects: [],
        assignedUsers: [],
      } as any);
    const updateWarehouseSpy = vi
      .spyOn(db, "updateWarehouse")
      .mockResolvedValue({ success: true });

    await expect(
      caller.warehouses.update({
        id: 101,
        isSharedWarehouse: true,
      })
    ).resolves.toEqual({ success: true });

    expect(updateWarehouseSpy).toHaveBeenCalledWith(101, {
      isSharedWarehouse: true,
    });

    getWarehouseDetailByIdSpy.mockRestore();
    updateWarehouseSpy.mockRestore();
  });

  it("Project Administrators cannot mark central warehouses", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const updateWarehouseSpy = vi.spyOn(db, "updateWarehouse");

    await expect(
      caller.warehouses.update({
        id: 101,
        isCentralWarehouse: true,
      })
    ).rejects.toThrow(
      "Solo Administración Central puede marcar la bodega central"
    );

    expect(updateWarehouseSpy).not.toHaveBeenCalled();
    updateWarehouseSpy.mockRestore();
  });

  it("Project Administrators cannot mark shared warehouses", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const updateWarehouseSpy = vi.spyOn(db, "updateWarehouse");

    await expect(
      caller.warehouses.update({
        id: 101,
        isSharedWarehouse: true,
      })
    ).rejects.toThrow(
      "Solo Administración Central puede marcar bodegas multiproyecto"
    );

    expect(updateWarehouseSpy).not.toHaveBeenCalled();
    updateWarehouseSpy.mockRestore();
  });

  it("Ingeniero Residente cannot access warehouses", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(caller.warehouses.list()).rejects.toThrow(
      "No tiene acceso a los almacenes"
    );
  });

  it("Ingeniero Residente cannot create direct purchases", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.supplyFlows.createDirectPurchase({
        requestId: 1,
        requestItemId: 1,
        paymentMethod: "fondo_proyecto",
      })
    ).rejects.toThrow("No tiene permisos para registrar compras directas");
  });

  it("Ingeniero Residente cannot create warehouse dispatches", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.supplyFlows.createWarehouseDispatch({
        requestId: 1,
        requestItemId: 1,
        sourceWarehouse: "Bodega Central",
      })
    ).rejects.toThrow(
      "Solo el Jefe de Bodega Central, Administración Central o Bodeguero de Proyecto pueden despachar materiales"
    );
  });

  it("Ingeniero Residente cannot create project transfers", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.supplyFlows.createProjectTransfer({
        requestId: 1,
        requestItemId: 1,
        sourceProjectId: 1,
        destinationProjectId: 2,
      })
    ).rejects.toThrow(
      "Solo el Jefe de Bodega Central, Administración Central o Bodeguero de Proyecto pueden gestionar traslados"
    );
  });

  it("Ingeniero Residente cannot translate items to SAP codes", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.requestItems.translateToSap({
        id: 1,
        sapItemCode: "MAT-001",
      })
    ).rejects.toThrow("No tiene permisos para traducir ítems a códigos SAP");
  });

  it("Project Administrator and Bodeguero de Proyecto can translate items in their assigned project", async () => {
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        approvalStatus: "aprobada",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
        },
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([] as any);
    const translateRequestItemToSapSpy = vi
      .spyOn(db, "translateRequestItemToSap")
      .mockResolvedValue({
        success: true,
        sapItemCode: "05050200058",
        sapItemDescription: "CEMENTO GRANEL",
        unit: "saco",
        tipoArticulo: 1,
        articleUnitUpdated: false,
      } as any);

    for (const [index, createContext] of [
      createProjectAdminContext,
      createProjectBodegueroContext,
    ].entries()) {
      const { ctx } = createContext();
      const caller = appRouter.createCaller(ctx);

      await expect(
        caller.requestItems.translateToSap({
          id: 41,
          sapItemCode: "05050200058",
          sapItemDescription: "CEMENTO GRANEL",
          unit: index === 1 ? "gal" : undefined,
        })
      ).resolves.toMatchObject({
        success: true,
        sapItemCode: "05050200058",
        unit: "saco",
      });
    }

    expect(translateRequestItemToSapSpy).toHaveBeenCalledTimes(2);
    expect(translateRequestItemToSapSpy).toHaveBeenCalledWith({
      requestItemId: 41,
      sapItemCode: "05050200058",
      proposedUnit: undefined,
      updatedById: expect.any(Number),
    });
    expect(translateRequestItemToSapSpy).toHaveBeenCalledWith({
      requestItemId: 41,
      sapItemCode: "05050200058",
      proposedUnit: "gal",
      updatedById: expect.any(Number),
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    translateRequestItemToSapSpy.mockRestore();
  });

  it("Project-scoped users cannot translate items from another project", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        approvalStatus: "aprobada",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 2,
          requestType: "bienes",
          approvalStatus: "aprobada",
        },
      } as any);
    const updateRequestItemSpy = vi.spyOn(db, "updateRequestItem");

    await expect(
      caller.requestItems.translateToSap({
        id: 41,
        sapItemCode: "05050200058",
      })
    ).rejects.toThrow("No tiene acceso a esta solicitud");
    expect(updateRequestItemSpy).not.toHaveBeenCalled();

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
  });

  it("requires explicit confirmation before reusing a SAP code in another request line", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        itemName: "BREAKER LS RIEL 0181",
        sapItemCode: null,
        approvalStatus: "aprobada",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
        },
        items: [
          {
            id: 40,
            itemName: "BREAKER 1 POLO 60A 0180",
            quantity: "2.00",
            unit: "und",
            sapItemCode: "050500180",
          },
          {
            id: 41,
            itemName: "BREAKER LS RIEL 0181",
            quantity: "1.00",
            unit: "und",
            sapItemCode: null,
          },
        ],
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([] as any);
    const translateRequestItemToSapSpy = vi
      .spyOn(db, "translateRequestItemToSap")
      .mockResolvedValue({
        success: true,
        sapItemCode: "050500180",
        sapItemDescription: "BREAKER 1 POLO 60A",
        unit: "und",
        tipoArticulo: 1,
        articleUnitUpdated: false,
      } as any);

    await expect(
      caller.requestItems.translateToSap({
        id: 41,
        sapItemCode: "050500180",
      })
    ).rejects.toThrow(
      "El código SAP 050500180 ya está asignado a 1 línea(s) de esta requisición"
    );
    expect(translateRequestItemToSapSpy).not.toHaveBeenCalled();

    await expect(
      caller.requestItems.translateToSap({
        id: 41,
        sapItemCode: "050500180",
        confirmDuplicateSapCode: true,
      })
    ).resolves.toMatchObject({
      success: true,
      sapItemCode: "050500180",
    });
    expect(translateRequestItemToSapSpy).toHaveBeenCalledTimes(1);

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    translateRequestItemToSapSpy.mockRestore();
  });

  it("Admin Central cannot update reverse logistics status", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.reverseLogistics.updateStatus({ id: 1, status: "aprobada" })
    ).rejects.toThrow(
      "Solo el Jefe de Bodega Central puede actualizar el estatus de devoluciones"
    );
  });

  it("Administración Central can see the same flow options as an admin", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);

    await expect(caller.supplyFlows.availableFlows()).resolves.toEqual([
      "despacho_bodega",
      "compra_directa",
      "traslado_proyecto",
      "solicitud_compra",
    ]);
  });

  it("Jefe de Bodega can see all flow options", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(caller.supplyFlows.availableFlows()).resolves.toEqual([
      "despacho_bodega",
      "compra_directa",
      "traslado_proyecto",
      "solicitud_compra",
    ]);
  });

  it("Administrador de Proyecto can see direct-purchase and purchase-request flow options", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);

    await expect(caller.supplyFlows.availableFlows()).resolves.toEqual([
      "compra_directa",
      "solicitud_compra",
    ]);
  });

  it("Bodeguero de Proyecto sees project-scoped requisitions and all project flow options", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const listMaterialRequestsSpy = vi
      .spyOn(db, "listMaterialRequests")
      .mockResolvedValue([] as any);
    const listPendingFlowQueueItemsSpy = vi
      .spyOn(db, "listPendingFlowQueueItems")
      .mockResolvedValue([] as any);

    await expect(caller.materialRequests.list()).resolves.toEqual([]);
    await expect(
      caller.supplyFlows.pendingQueue({ flowType: "despacho_bodega" })
    ).resolves.toEqual([]);
    await expect(caller.supplyFlows.availableFlows()).resolves.toEqual([
      "despacho_bodega",
      "compra_directa",
      "traslado_proyecto",
      "solicitud_compra",
    ]);

    expect(listMaterialRequestsSpy).toHaveBeenCalledWith({ projectIds: [1] });
    expect(listPendingFlowQueueItemsSpy).toHaveBeenCalledWith({
      flowType: "despacho_bodega",
      projectIds: [1],
    });

    listMaterialRequestsSpy.mockRestore();
    listPendingFlowQueueItemsSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can consult project-scoped purchase orders and receipts", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const listPurchaseOrdersSpy = vi
      .spyOn(db, "listPurchaseOrders")
      .mockResolvedValue([] as any);
    const listReceiptsSpy = vi
      .spyOn(db, "listReceipts")
      .mockResolvedValue([] as any);

    await expect(caller.purchaseOrders.list()).resolves.toEqual([]);
    await expect(caller.receipts.list()).resolves.toEqual([]);

    expect(listPurchaseOrdersSpy).toHaveBeenCalledWith({ projectIds: [1] });
    expect(listReceiptsSpy).toHaveBeenCalledWith({ projectIds: [1] });

    listPurchaseOrdersSpy.mockRestore();
    listReceiptsSpy.mockRestore();
  });

  it("Contable can consult purchase orders and receipts but cannot mutate them", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const listPurchaseOrdersSpy = vi
      .spyOn(db, "listPurchaseOrders")
      .mockResolvedValue([] as any);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          projectId: 1,
          status: "emitida",
        },
        items: [],
      } as any);
    const updatePurchaseOrderSpy = vi.spyOn(db, "updatePurchaseOrder");
    const listReceiptsSpy = vi
      .spyOn(db, "listReceipts")
      .mockResolvedValue([] as any);
    const getReceiptByIdSpy = vi.spyOn(db, "getReceiptById").mockResolvedValue({
      receipt: {
        id: 8,
        projectId: 1,
        status: "completa",
      },
      items: [],
    } as any);
    const saveReceiptDraftSpy = vi.spyOn(db, "saveReceiptDraft");

    await expect(caller.purchaseOrders.list()).resolves.toEqual([]);
    await expect(caller.purchaseOrders.getById({ id: 4 })).resolves.toEqual(
      expect.objectContaining({
        purchaseOrder: expect.objectContaining({ id: 4 }),
      })
    );
    await expect(caller.receipts.list()).resolves.toEqual([]);
    await expect(caller.receipts.getById({ id: 8 })).resolves.toEqual(
      expect.objectContaining({
        receipt: expect.objectContaining({ id: 8 }),
      })
    );

    await expect(
      caller.purchaseOrders.update({
        id: 4,
        notes: "Intento contable",
      })
    ).rejects.toThrow("No tiene permisos para editar la OC");
    await expect(
      caller.receipts.saveDraft({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "Material",
            quantityExpected: "1.00",
            quantityReceived: "1.00",
            unit: "und",
          },
        ],
      })
    ).rejects.toThrow("No tiene permisos para guardar borradores de recepción");

    expect(listPurchaseOrdersSpy).toHaveBeenCalledWith({});
    expect(listReceiptsSpy).toHaveBeenCalledWith({});
    expect(updatePurchaseOrderSpy).not.toHaveBeenCalled();
    expect(saveReceiptDraftSpy).not.toHaveBeenCalled();

    listPurchaseOrdersSpy.mockRestore();
    getPurchaseOrderByIdSpy.mockRestore();
    updatePurchaseOrderSpy.mockRestore();
    listReceiptsSpy.mockRestore();
    getReceiptByIdSpy.mockRestore();
    saveReceiptDraftSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can consult project-scoped warehouse exits", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const listWarehouseExitsSpy = vi
      .spyOn(db, "listWarehouseExits")
      .mockResolvedValue([] as any);

    await expect(
      caller.warehouseExits.list({ projectId: 99, status: "borrador" })
    ).resolves.toEqual([]);

    expect(listWarehouseExitsSpy).toHaveBeenCalledWith({
      projectId: 99,
      projectIds: [],
      status: "borrador",
    });

    listWarehouseExitsSpy.mockRestore();
  });

  it("Bodeguero de Proyecto gets bounded request options for their assigned project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const listOptionsSpy = vi
      .spyOn(db, "listWarehouseExitRequestOptions")
      .mockResolvedValue({ items: [], hasMore: false } as any);

    await expect(
      caller.warehouseExits.requestOptions({
        search: "cemento",
        limit: 80,
      })
    ).resolves.toEqual({ items: [], hasMore: false });

    expect(listOptionsSpy).toHaveBeenCalledWith({
      search: "cemento",
      limit: 80,
      projectIds: [1],
    });

    listOptionsSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can consult receivable transfers for their destination project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const listTransfersSpy = vi
      .spyOn(db, "listTransfers")
      .mockResolvedValue([] as any);

    await expect(
      caller.transfers.list({ receivableOnly: true })
    ).resolves.toEqual([]);

    expect(listTransfersSpy).toHaveBeenCalledWith({
      receivableOnly: true,
      projectIds: [1],
    });

    listTransfersSpy.mockRestore();
  });

  it("Transfer detail returns requester and confirmer separately", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferByIdSpy = vi
      .spyOn(db, "getTransferById")
      .mockResolvedValue({
        transfer: {
          id: 18,
          transferNumber: "TR-001-00000001",
          confirmedById: 156,
          preparedByName: null,
        },
        transferRequest: {
          id: 22,
          requestNumber: "ST-010-00000001",
          createdById: 181,
          projectId: 1,
        },
        createdBy: {
          id: 181,
          name: "WILSON OSWALDO MOLINA VARGAS",
          email: "bodegasj01@gmail.com",
        },
        confirmedBy: {
          id: 156,
          name: "JOSE ALVINO MATHEU ORELLANA",
          email: "jmatheu@hehhonduras.com",
        },
        items: [],
      } as any);

    await expect(caller.transfers.getById({ id: 18 })).resolves.toEqual(
      expect.objectContaining({
        createdBy: expect.objectContaining({
          id: 181,
          name: "WILSON OSWALDO MOLINA VARGAS",
        }),
        confirmedBy: expect.objectContaining({
          id: 156,
          name: "JOSE ALVINO MATHEU ORELLANA",
        }),
      })
    );

    getTransferByIdSpy.mockRestore();
  });

  it("allows only the designated system admin to cancel a confirmed transfer", async () => {
    const cancelConfirmedTransferSpy = vi
      .spyOn(db, "cancelConfirmedTransfer")
      .mockResolvedValue({
        success: true,
        transferId: 18,
        transferRequestId: 22,
        releasedItemCount: 1,
      });
    const { ctx } = createUserContext({
      role: "admin",
      email: CONFIRMED_TRANSFER_CANCELLATION_ADMIN_EMAIL,
    });

    await expect(
      appRouter.createCaller(ctx).transfers.cancelConfirmed({
        id: 18,
        reason: "  Mismo proyecto y almacén de origen y destino  ",
      })
    ).resolves.toEqual(
      expect.objectContaining({ success: true, releasedItemCount: 1 })
    );
    expect(cancelConfirmedTransferSpy).toHaveBeenCalledWith({
      id: 18,
      actor: {
        id: ctx.user.id,
        role: "admin",
        buildreqRole: ctx.user.buildreqRole,
        email: CONFIRMED_TRANSFER_CANCELLATION_ADMIN_EMAIL,
      },
      reason: "Mismo proyecto y almacén de origen y destino",
    });

    cancelConfirmedTransferSpy.mockRestore();
  });

  it("allows only the designated central admin account to cancel a confirmed transfer", async () => {
    const cancelConfirmedTransferSpy = vi
      .spyOn(db, "cancelConfirmedTransfer")
      .mockResolvedValue({
        success: true,
        transferId: 18,
        transferRequestId: 22,
        releasedItemCount: 1,
      });
    const { ctx } = createUserContext({
      role: "user",
      buildreqRole: "administracion_central",
      email: CONFIRMED_TRANSFER_CANCELLATION_CENTRAL_ADMIN_EMAIL,
    });

    await expect(
      appRouter.createCaller(ctx).transfers.cancelConfirmed({
        id: 18,
        reason: "Traslado inválido sin movimiento físico",
      })
    ).resolves.toEqual(
      expect.objectContaining({ success: true, releasedItemCount: 1 })
    );
    expect(cancelConfirmedTransferSpy).toHaveBeenCalledWith({
      id: 18,
      actor: {
        id: ctx.user.id,
        role: "user",
        buildreqRole: "administracion_central",
        email: CONFIRMED_TRANSFER_CANCELLATION_CENTRAL_ADMIN_EMAIL,
      },
      reason: "Traslado inválido sin movimiento físico",
    });

    cancelConfirmedTransferSpy.mockRestore();
  });

  it("blocks other accounts and role mismatches from cancelling confirmed transfers", async () => {
    const cancelConfirmedTransferSpy = vi.spyOn(db, "cancelConfirmedTransfer");
    const otherAdmin = createUserContext({
      role: "admin",
      email: "otro-admin@buildreq.com",
    });
    const designatedNonAdmin = createUserContext({
      role: "user",
      email: CONFIRMED_TRANSFER_CANCELLATION_ADMIN_EMAIL,
    });
    const otherCentralAdmin = createUserContext({
      role: "user",
      buildreqRole: "administracion_central",
      email: "asistente01@hehhonduras.com",
    });
    const cesarWithoutCentralAdminRole = createUserContext({
      role: "user",
      buildreqRole: "jefe_bodega_central",
      email: CONFIRMED_TRANSFER_CANCELLATION_CENTRAL_ADMIN_EMAIL,
    });
    const legacyCesarAccount = createUserContext({
      role: "user",
      buildreqRole: "administracion_central",
      email: "cramon@heh.com.ec",
    });

    await expect(
      appRouter.createCaller(otherAdmin.ctx).transfers.cancelConfirmed({
        id: 18,
        reason: "Traslado inválido",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      appRouter.createCaller(designatedNonAdmin.ctx).transfers.cancelConfirmed({
        id: 18,
        reason: "Traslado inválido",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      appRouter.createCaller(otherCentralAdmin.ctx).transfers.cancelConfirmed({
        id: 18,
        reason: "Traslado inválido",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      appRouter
        .createCaller(cesarWithoutCentralAdminRole.ctx)
        .transfers.cancelConfirmed({
          id: 18,
          reason: "Traslado inválido",
        })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      appRouter.createCaller(legacyCesarAccount.ctx).transfers.cancelConfirmed({
        id: 18,
        reason: "Traslado inválido",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(cancelConfirmedTransferSpy).not.toHaveBeenCalled();

    cancelConfirmedTransferSpy.mockRestore();
  });

  it("reports why a confirmed transfer cannot be cancelled", async () => {
    const cancelConfirmedTransferSpy = vi
      .spyOn(db, "cancelConfirmedTransfer")
      .mockRejectedValue(
        new ConfirmedTransferCancellationError(
          "INVALID_STATE",
          "No se puede anular porque ya existe una recepción guardada para este traslado"
        )
      );
    const { ctx } = createUserContext({
      role: "admin",
      email: CONFIRMED_TRANSFER_CANCELLATION_ADMIN_EMAIL,
    });

    await expect(
      appRouter.createCaller(ctx).transfers.cancelConfirmed({
        id: 18,
        reason: "Traslado inválido",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "No se puede anular porque ya existe una recepción guardada para este traslado",
    });

    cancelConfirmedTransferSpy.mockRestore();
  });

  it("Contable can read transfer detail for receipt views but cannot list or update transfers", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const listTransfersSpy = vi.spyOn(db, "listTransfers");
    const getTransferByIdSpy = vi
      .spyOn(db, "getTransferById")
      .mockResolvedValue({
        transfer: {
          id: 18,
          transferNumber: "TR-001-00000001",
        },
        transferRequest: {
          id: 22,
          projectId: 1,
        },
        items: [],
      } as any);
    const updateTransferPrintFieldsSpy = vi.spyOn(
      db,
      "updateTransferPrintFields"
    );

    await expect(caller.transfers.list()).rejects.toThrow(
      "No tiene acceso a traslados"
    );
    await expect(caller.transfers.getById({ id: 18 })).resolves.toEqual(
      expect.objectContaining({
        transfer: expect.objectContaining({ id: 18 }),
      })
    );
    await expect(
      caller.transfers.updatePrintFields({
        id: 18,
        preparedByName: "Contable",
      })
    ).rejects.toThrow("No tiene acceso a traslados");

    expect(listTransfersSpy).not.toHaveBeenCalled();
    expect(updateTransferPrintFieldsSpy).not.toHaveBeenCalled();

    listTransfersSpy.mockRestore();
    getTransferByIdSpy.mockRestore();
    updateTransferPrintFieldsSpy.mockRestore();
  });

  it("Bodeguero de Proyecto cannot edit purchase orders", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          projectId: 1,
          status: "borrador",
        },
        items: [],
      } as any);
    const updatePurchaseOrderSpy = vi.spyOn(db, "updatePurchaseOrder");

    await expect(
      caller.purchaseOrders.update({
        id: 4,
        notes: "Intento de edición",
      })
    ).rejects.toThrow(
      "El Bodeguero de Proyecto solo puede consultar órdenes de compra"
    );
    expect(updatePurchaseOrderSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    updatePurchaseOrderSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can assign all flows in their project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        approvalStatus: "aprobada",
        sapItemCode: "SAP-001",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          status: "en_espera",
        },
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([] as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ id: 41 } as any);
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: false, status: "en_proceso" } as any);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([{ id: 900 }] as any);

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "compra_directa",
      })
    ).resolves.toEqual({ success: true });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "compra_directa",
      warehouseId: null,
      status: "pendiente",
    });

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "traslado_proyecto",
      })
    ).resolves.toEqual({ success: true });

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "solicitud_compra",
      })
    ).resolves.toEqual({ success: true });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "traslado_proyecto",
      warehouseId: null,
      status: "pendiente",
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "solicitud_compra",
      warehouseId: null,
      status: "pendiente",
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
  });

  it("Rejects warehouse dispatch assignment without warehouseId", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        itemName: "Disco de frenos",
        quantity: "5.00",
        approvalStatus: "aprobada",
        sapItemCode: "SAP-001",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          status: "en_espera",
        },
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([] as any);
    const updateRequestItemSpy = vi.spyOn(db, "updateRequestItem");

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "despacho_bodega",
      })
    ).rejects.toThrow("Seleccione una bodega para la salida de inventario");
    expect(updateRequestItemSpy).not.toHaveBeenCalled();

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
  });

  it("Rejects warehouse dispatch assignment for a warehouse not assigned to the project", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        itemName: "Disco de frenos",
        quantity: "5.00",
        approvalStatus: "aprobada",
        sapItemCode: "SAP-001",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          status: "en_espera",
        },
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([] as any);
    const listWarehousesSpy = vi
      .spyOn(db, "listWarehouses")
      .mockResolvedValue([] as any);
    const listVisibleWarehouseStockForItemsSpy = vi.spyOn(
      db,
      "listVisibleWarehouseStockForItems"
    );
    const updateRequestItemSpy = vi.spyOn(db, "updateRequestItem");

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "despacho_bodega",
        warehouseId: 999,
      })
    ).rejects.toThrow(
      "La bodega seleccionada no está activa o no está asignada al proyecto"
    );
    expect(listVisibleWarehouseStockForItemsSpy).not.toHaveBeenCalled();
    expect(updateRequestItemSpy).not.toHaveBeenCalled();

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    listWarehousesSpy.mockRestore();
    listVisibleWarehouseStockForItemsSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
  });

  it("Rejects warehouse dispatch assignment when selected warehouse has no stock", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        itemName: "Disco de frenos",
        quantity: "5.00",
        approvalStatus: "aprobada",
        sapItemCode: "SAP-001",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          status: "en_espera",
        },
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([] as any);
    const listWarehousesSpy = vi
      .spyOn(db, "listWarehouses")
      .mockResolvedValue([DEFAULT_PROJECT_WAREHOUSE] as any);
    const listVisibleWarehouseStockForItemsSpy = vi
      .spyOn(db, "listVisibleWarehouseStockForItems")
      .mockResolvedValue([
        {
          itemId: 41,
          quantity: "0.00",
          warehouses: [
            {
              warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
              quantity: "0.00",
            },
          ],
        },
      ] as any);
    const updateRequestItemSpy = vi.spyOn(db, "updateRequestItem");

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "despacho_bodega",
        warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
      })
    ).rejects.toThrow("La bodega seleccionada no tiene existencia disponible");
    expect(updateRequestItemSpy).not.toHaveBeenCalled();

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    listWarehousesSpy.mockRestore();
    listVisibleWarehouseStockForItemsSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
  });

  it("Allows warehouse dispatch assignment from partial physical stock", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        itemName: "Disco de frenos",
        quantity: "5.00",
        approvalStatus: "aprobada",
        sapItemCode: "SAP-001",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          status: "en_espera",
        },
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([] as any);
    const listWarehousesSpy = vi
      .spyOn(db, "listWarehouses")
      .mockResolvedValue([DEFAULT_PROJECT_WAREHOUSE] as any);
    const listVisibleWarehouseStockForItemsSpy = vi
      .spyOn(db, "listVisibleWarehouseStockForItems")
      .mockResolvedValue([
        {
          itemId: 41,
          quantity: "3.00",
          warehouses: [
            {
              warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
              projectId: 22,
              projectCode: "ORIG",
              projectName: "Origen con stock",
              quantity: "3.00",
            },
          ],
        },
      ] as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ id: 41 } as any);
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: false, status: "en_proceso" } as any);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([{ id: 901 }] as any);

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "despacho_bodega",
        warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
      })
    ).resolves.toEqual({ success: true });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "despacho_bodega",
      warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
      status: "pendiente",
    });
    expect(listVisibleWarehouseStockForItemsSpy).toHaveBeenCalledWith({
      warehouseIds: [DEFAULT_PROJECT_WAREHOUSE_ID],
      items: [
        {
          id: 41,
          sapItemCode: "SAP-001",
          itemName: "Disco de frenos",
        },
      ],
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    listWarehousesSpy.mockRestore();
    listVisibleWarehouseStockForItemsSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
  });

  it("Clears warehouseId when removing or changing warehouse dispatch flow", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        itemName: "Disco de frenos",
        quantity: "5.00",
        approvalStatus: "aprobada",
        sapItemCode: "SAP-001",
        assignedFlow: "despacho_bodega",
        warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          status: "en_espera",
        },
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([] as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ id: 41 } as any);
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: false, status: "en_proceso" } as any);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([{ id: 902 }] as any);

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: null,
      })
    ).resolves.toEqual({ success: true });
    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "compra_directa",
      })
    ).resolves.toEqual({ success: true });

    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: null,
      warehouseId: null,
      status: "pendiente",
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "compra_directa",
      warehouseId: null,
      status: "pendiente",
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
  });

  it("Services can only be assigned to direct purchase or purchase request", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        approvalStatus: "no_requiere",
        sapItemCode: "SER-001",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "servicios",
          approvalStatus: "aprobada",
          status: "en_proceso",
        },
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([] as any);
    const getActivePurchaseRequestByMaterialRequestItemIdSpy = vi
      .spyOn(db, "getActivePurchaseRequestByMaterialRequestItemId")
      .mockResolvedValue(undefined as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ id: 41 } as any);
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: false, status: "en_proceso" } as any);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([{ id: 903 }] as any);

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "compra_directa",
      })
    ).resolves.toEqual({ success: true });

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "solicitud_compra",
      })
    ).resolves.toEqual({ success: true });

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "despacho_bodega",
      })
    ).rejects.toThrow(
      "Salida de bodega y solicitud de traslado no aplican para servicios"
    );

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "traslado_proyecto",
      })
    ).rejects.toThrow(
      "Salida de bodega y solicitud de traslado no aplican para servicios"
    );

    expect(updateRequestItemSpy).toHaveBeenCalledTimes(2);
    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "compra_directa",
      warehouseId: null,
      status: "pendiente",
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "solicitud_compra",
      warehouseId: null,
      status: "pendiente",
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    getActivePurchaseRequestByMaterialRequestItemIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
  });

  it("Administrador de Proyecto can assign direct purchase or purchase request in their project", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        approvalStatus: "aprobada",
        sapItemCode: "SAP-001",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          status: "en_espera",
        },
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([] as any);
    const getActivePurchaseRequestByMaterialRequestItemIdSpy = vi
      .spyOn(db, "getActivePurchaseRequestByMaterialRequestItemId")
      .mockResolvedValue(undefined as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ id: 41 } as any);
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: false, status: "en_proceso" } as any);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([{ id: 904 }] as any);

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "compra_directa",
      })
    ).resolves.toEqual({ success: true });

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "solicitud_compra",
      })
    ).resolves.toEqual({ success: true });

    await expect(
      caller.requestItems.assignFlow({
        id: 41,
        flowType: "traslado_proyecto",
      })
    ).rejects.toThrow(
      "El Administrador de Proyecto solo puede enviar ítems a Compra directa o Solicitud de compra"
    );

    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "compra_directa",
      warehouseId: null,
      status: "pendiente",
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "solicitud_compra",
      warehouseId: null,
      status: "pendiente",
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    getActivePurchaseRequestByMaterialRequestItemIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
  });

  it("Project Administrator can return selected direct-purchase items to requisition", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockImplementation(
        async (id: number) =>
          ({
            id,
            requestId: 9,
            assignedFlow: "compra_directa",
            approvalStatus: "aprobada",
            deliveredQuantity: "0.00",
            dispatchedQuantity: "0.00",
          }) as any
      );
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          status: "en_proceso",
        },
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([] as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true } as any);
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: true, status: "en_espera" } as any);

    await expect(
      caller.requestItems.returnQueuedToRequisition({
        flowType: "compra_directa",
        itemIds: [41, 42],
      })
    ).resolves.toEqual({
      success: true,
      returnedItems: 2,
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: null,
      warehouseId: null,
      status: "pendiente",
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(42, {
      assignedFlow: null,
      warehouseId: null,
      status: "pendiente",
    });
    expect(syncMaterialRequestFulfillmentStatusSpy).toHaveBeenCalledWith(9, 5);

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
  });

  it("Project Administrator cannot return queued items from another project", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        assignedFlow: "compra_directa",
        approvalStatus: "aprobada",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 2,
          requestType: "bienes",
          approvalStatus: "aprobada",
          status: "en_proceso",
        },
      } as any);
    const updateRequestItemSpy = vi.spyOn(db, "updateRequestItem");

    await expect(
      caller.requestItems.returnQueuedToRequisition({
        flowType: "compra_directa",
        itemIds: [41],
      })
    ).rejects.toThrow("No tiene acceso a esta solicitud");
    expect(updateRequestItemSpy).not.toHaveBeenCalled();

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
  });

  it("Project Administrator can return selected purchase-request items to requisition", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        assignedFlow: "solicitud_compra",
        approvalStatus: "aprobada",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          status: "en_proceso",
        },
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([] as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true } as any);
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: true, status: "en_espera" } as any);

    await expect(
      caller.requestItems.returnQueuedToRequisition({
        flowType: "solicitud_compra",
        itemIds: [41],
      })
    ).resolves.toEqual({
      success: true,
      returnedItems: 1,
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: null,
      warehouseId: null,
      status: "pendiente",
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can create warehouse exit drafts without recipient", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        approvalStatus: "aprobada",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
        },
      } as any);
    const recordWarehouseExitBatchSpy = vi
      .spyOn(db, "recordWarehouseExitBatch")
      .mockResolvedValue({
        success: true,
        id: 88,
        exitNumber: "SB-2026-0001",
        status: "borrador",
        itemCount: 1,
      } as any);

    await expect(
      caller.requestItems.recordWarehouseExitBatch({
        requestId: 9,
        items: [
          {
            requestItemId: 41,
            dispatchedQuantity: "5.00",
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            storageLocation: "2C1",
            targetType: "subproyecto",
            subProjectId: 301,
          },
        ],
        note: "Salida del proyecto",
      })
    ).resolves.toEqual({
      success: true,
      id: 88,
      exitNumber: "SB-2026-0001",
      status: "borrador",
      itemCount: 1,
    });

    expect(recordWarehouseExitBatchSpy).toHaveBeenCalledWith({
      requestId: 9,
      items: [
        expect.objectContaining({
          requestItemId: 41,
          quantity: "5.00",
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          storageLocation: "2C1",
          targetType: "subproyecto",
          subProjectId: 301,
        }),
      ],
      note: "Salida del proyecto",
      processedById: 6,
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    recordWarehouseExitBatchSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can emit warehouse exits from their assigned project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getWarehouseExitByIdSpy = vi
      .spyOn(db, "getWarehouseExitById")
      .mockResolvedValue({
        warehouseExit: { id: 33, projectId: 1, status: "borrador" },
        items: [],
      } as any);
    const emitWarehouseExitSpy = vi
      .spyOn(db, "emitWarehouseExit")
      .mockResolvedValue({
        success: true,
        exitNumber: "SB-2026-0001",
        materialRequestIds: [],
      } as any);

    await expect(caller.warehouseExits.emit({ id: 33 })).resolves.toEqual({
      success: true,
      exitNumber: "SB-2026-0001",
      materialRequestIds: [],
    });
    expect(getWarehouseExitByIdSpy).toHaveBeenCalledWith(33);
    expect(emitWarehouseExitSpy).toHaveBeenCalledWith(33, 6);

    getWarehouseExitByIdSpy.mockRestore();
    emitWarehouseExitSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can update draft warehouse exits from their assigned project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getWarehouseExitByIdSpy = vi
      .spyOn(db, "getWarehouseExitById")
      .mockResolvedValue({
        warehouseExit: { id: 33, projectId: 1, status: "borrador" },
        items: [],
      } as any);
    const updateWarehouseExitDraftSpy = vi
      .spyOn(db, "updateWarehouseExitDraft")
      .mockResolvedValue({
        warehouseExit: {
          id: 33,
          projectId: 1,
          status: "borrador",
          receivedByName: "Maria Perez",
          notes: "Entrega parcial",
        },
        items: [
          {
            id: 501,
            quantity: "4.00",
            storageLocation: "B10",
            notes: "Línea revisada",
          },
        ],
      } as any);

    await expect(
      caller.warehouseExits.updateDraft({
        id: 33,
        receivedByName: "Maria Perez",
        notes: "Entrega parcial",
        items: [
          {
            id: 501,
            quantity: "4.00",
            storageLocation: " B10 ",
            notes: "Línea revisada",
          },
        ],
      })
    ).resolves.toEqual({
      warehouseExit: {
        id: 33,
        projectId: 1,
        status: "borrador",
        receivedByName: "Maria Perez",
        notes: "Entrega parcial",
      },
      items: [
        {
          id: 501,
          quantity: "4.00",
          storageLocation: "B10",
          notes: "Línea revisada",
        },
      ],
    });
    expect(getWarehouseExitByIdSpy).toHaveBeenCalledWith(33);
    expect(updateWarehouseExitDraftSpy).toHaveBeenCalledWith(33, {
      receivedByName: "Maria Perez",
      notes: "Entrega parcial",
      items: [
        {
          id: 501,
          quantity: "4.00",
          storageLocation: "B10",
          notes: "Línea revisada",
        },
      ],
    });

    getWarehouseExitByIdSpy.mockRestore();
    updateWarehouseExitDraftSpy.mockRestore();
  });

  it("Bodeguero de Proyecto cannot update draft warehouse exits from another project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getWarehouseExitByIdSpy = vi
      .spyOn(db, "getWarehouseExitById")
      .mockResolvedValue({
        warehouseExit: { id: 34, projectId: 2, status: "borrador" },
        items: [],
      } as any);
    const updateWarehouseExitDraftSpy = vi.spyOn(
      db,
      "updateWarehouseExitDraft"
    );

    await expect(
      caller.warehouseExits.updateDraft({
        id: 34,
        receivedByName: "Maria Perez",
        items: [{ id: 501, quantity: "4.00" }],
      })
    ).rejects.toThrow("No tiene acceso a salidas de bodega de otro proyecto");
    expect(updateWarehouseExitDraftSpy).not.toHaveBeenCalled();

    getWarehouseExitByIdSpy.mockRestore();
    updateWarehouseExitDraftSpy.mockRestore();
  });

  it("Bodeguero de Proyecto cannot emit warehouse exits from another project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getWarehouseExitByIdSpy = vi
      .spyOn(db, "getWarehouseExitById")
      .mockResolvedValue({
        warehouseExit: { id: 34, projectId: 2, status: "borrador" },
        items: [],
      } as any);
    const emitWarehouseExitSpy = vi.spyOn(db, "emitWarehouseExit");

    await expect(caller.warehouseExits.emit({ id: 34 })).rejects.toThrow(
      "No tiene acceso a salidas de bodega de otro proyecto"
    );
    expect(emitWarehouseExitSpy).not.toHaveBeenCalled();

    getWarehouseExitByIdSpy.mockRestore();
    emitWarehouseExitSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can process direct-purchase flows in their project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestNumber: "REQ-2026-0009",
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          neededBy: null,
        },
        items: [
          {
            id: 41,
            requestId: 9,
            itemName: "cemento",
            quantity: "5.00",
            unit: "und",
            sapItemCode: "SAP-001",
            sapItemDescription: "Cemento",
            approvalStatus: "aprobada",
            committedQuantity: "0.00",
            projectStock: "0.00",
            sapStock: "0.00",
            notes: null,
          },
        ],
      } as any);
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ id: 41 } as any);
    const createPurchaseRequestSpy = vi
      .spyOn(db, "createPurchaseRequest")
      .mockResolvedValue({
        id: 77,
        requestNumber: "SC-2026-0001",
      } as any);
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockResolvedValue({ id: 88 } as any);
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: false, status: "en_proceso" } as any);

    await expect(
      caller.supplyFlows.createDirectPurchaseBatch({
        items: [{ requestId: 9, requestItemId: 41, quantity: "5.00" }],
      })
    ).resolves.toEqual({
      success: true,
      purchaseRequestId: 77,
      purchaseRequestNumber: "SC-2026-0001",
      processedItems: 1,
    });
    expect(createPurchaseRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
        createdById: 6,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          materialRequestItemId: 41,
          itemName: "Cemento",
          quantity: "5.00",
        }),
      ])
    );
    expect(createSupplyFlowRecordSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 9,
        requestItemId: 41,
        flowType: "compra_directa",
        supplierId: null,
        processedById: 6,
        status: "pendiente",
      })
    );

    getMaterialRequestByIdSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can process purchase-request flows in their project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestNumber: "REQ-2026-0009",
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          neededBy: null,
        },
        items: [
          {
            id: 41,
            requestId: 9,
            itemName: "cemento",
            quantity: "5.00",
            unit: "und",
            sapItemCode: "SAP-001",
            sapItemDescription: "Cemento",
            approvalStatus: "aprobada",
          },
        ],
      } as any);
    const getActivePurchaseRequestByMaterialRequestItemIdSpy = vi
      .spyOn(db, "getActivePurchaseRequestByMaterialRequestItemId")
      .mockResolvedValue(undefined as any);
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined as any);
    const listProjectWarehousesSpy = vi
      .spyOn(db, "listProjectWarehouses")
      .mockResolvedValue([DEFAULT_PROJECT_WAREHOUSE] as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ id: 41 } as any);
    const createPurchaseRequestSpy = vi
      .spyOn(db, "createPurchaseRequest")
      .mockResolvedValue({
        id: 77,
        requestNumber: "SC-2026-0001",
      } as any);
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockResolvedValue({ id: 88 } as any);
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: false, status: "en_proceso" } as any);
    const getUsersByBuildreqRoleSpy = vi
      .spyOn(db, "getUsersByBuildreqRole")
      .mockResolvedValue([] as any);
    const createNotificationSpy = vi.spyOn(db, "createNotification");

    await expect(
      caller.supplyFlows.createPurchaseRequest({
        requestId: 9,
        requestItemId: 41,
        purchaseType: "compra_directa",
        notes: "Compra solicitada por proyecto",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 88,
        purchaseRequestId: 77,
        purchaseRequestNumber: "SC-2026-0001",
      })
    );
    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "solicitud_compra",
      status: "pendiente",
    });
    expect(createPurchaseRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
        createdById: 6,
        purchaseType: "compra_directa",
        printDestination: DEFAULT_PROJECT_WAREHOUSE.displayName,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          materialRequestItemId: 41,
          itemName: "Cemento",
          quantity: "5.00",
        }),
      ])
    );
    expect(createSupplyFlowRecordSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 9,
        requestItemId: 41,
        flowType: "solicitud_compra",
        processedById: 6,
        status: "pendiente",
      })
    );
    expect(createNotificationSpy).not.toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    getActivePurchaseRequestByMaterialRequestItemIdSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    listProjectWarehousesSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
    getUsersByBuildreqRoleSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Administrador de Proyecto can consolidate selected purchase-request flow items", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestNumber: "REQ-2026-0009",
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          neededBy: null,
        },
        items: [
          {
            id: 41,
            requestId: 9,
            itemName: "cemento",
            quantity: "5.00",
            unit: "und",
            sapItemCode: "SAP-001",
            sapItemDescription: "Cemento",
            approvalStatus: "aprobada",
          },
          {
            id: 42,
            requestId: 9,
            itemName: "arena",
            quantity: "7.00",
            unit: "m3",
            sapItemCode: "SAP-002",
            sapItemDescription: "Arena",
            approvalStatus: "aprobada",
          },
        ],
      } as any);
    const getActivePurchaseRequestByMaterialRequestItemIdSpy = vi
      .spyOn(db, "getActivePurchaseRequestByMaterialRequestItemId")
      .mockResolvedValue(undefined as any);
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined as any);
    const listProjectWarehousesSpy = vi
      .spyOn(db, "listProjectWarehouses")
      .mockResolvedValue([
        DEFAULT_PROJECT_WAREHOUSE,
        SECOND_PROJECT_WAREHOUSE,
      ] as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true } as any);
    const createPurchaseRequestSpy = vi
      .spyOn(db, "createPurchaseRequest")
      .mockResolvedValue({
        id: 77,
        requestNumber: "SC-2026-0001",
      } as any);
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockImplementation(
        async (data: any) => ({ id: data.requestItemId }) as any
      );
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: false, status: "en_proceso" } as any);
    const getUsersByBuildreqRoleSpy = vi
      .spyOn(db, "getUsersByBuildreqRole")
      .mockResolvedValue([] as any);
    const createNotificationSpy = vi.spyOn(db, "createNotification");

    await expect(
      caller.supplyFlows.createPurchaseRequestBatch({
        purchaseType: "compra_directa",
        destinationWarehouseId: SECOND_PROJECT_WAREHOUSE.id,
        notes: "Consolidada",
        items: [
          { requestId: 9, requestItemId: 41 },
          { requestId: 9, requestItemId: 42 },
        ],
      })
    ).resolves.toEqual({
      success: true,
      purchaseRequestId: 77,
      purchaseRequestNumber: "SC-2026-0001",
      processedItems: 2,
      flowIds: [41, 42],
    });
    expect(createPurchaseRequestSpy).toHaveBeenCalledTimes(1);
    expect(createPurchaseRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        materialRequestId: 9,
        projectId: 1,
        createdById: 5,
        purchaseType: "compra_directa",
        printDestination: SECOND_PROJECT_WAREHOUSE.displayName,
      }),
      [
        expect.objectContaining({
          materialRequestItemId: 41,
          itemName: "Cemento",
          quantity: "5.00",
        }),
        expect.objectContaining({
          materialRequestItemId: 42,
          itemName: "Arena",
          quantity: "7.00",
        }),
      ]
    );
    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "solicitud_compra",
      status: "pendiente",
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(42, {
      assignedFlow: "solicitud_compra",
      status: "pendiente",
    });
    expect(createSupplyFlowRecordSpy).toHaveBeenCalledTimes(2);
    expect(createSupplyFlowRecordSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 9,
        requestItemId: 41,
        sapDocumentNumber: "SC-2026-0001",
      })
    );
    expect(createSupplyFlowRecordSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 9,
        requestItemId: 42,
        sapDocumentNumber: "SC-2026-0001",
      })
    );
    expect(syncMaterialRequestFulfillmentStatusSpy).toHaveBeenCalledWith(9, 5);
    expect(createNotificationSpy).not.toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    getActivePurchaseRequestByMaterialRequestItemIdSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    listProjectWarehousesSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
    getUsersByBuildreqRoleSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Purchase-request flow does not require destination warehouse when project has multiple active warehouses", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestNumber: "REQ-2026-0009",
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          neededBy: null,
        },
        items: [
          {
            id: 41,
            requestId: 9,
            itemName: "cemento",
            quantity: "5.00",
            unit: "und",
            sapItemCode: "SAP-001",
            sapItemDescription: "Cemento",
            approvalStatus: "aprobada",
          },
        ],
      } as any);
    const getActivePurchaseRequestByMaterialRequestItemIdSpy = vi
      .spyOn(db, "getActivePurchaseRequestByMaterialRequestItemId")
      .mockResolvedValue(undefined as any);
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined as any);
    const listProjectWarehousesSpy = vi
      .spyOn(db, "listProjectWarehouses")
      .mockResolvedValue([
        DEFAULT_PROJECT_WAREHOUSE,
        SECOND_PROJECT_WAREHOUSE,
      ] as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ id: 41 } as any);
    const createPurchaseRequestSpy = vi
      .spyOn(db, "createPurchaseRequest")
      .mockResolvedValue({
        id: 77,
        requestNumber: "SC-2026-0001",
      } as any);
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockResolvedValue({ id: 88 } as any);
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: false, status: "en_proceso" } as any);
    const getUsersByBuildreqRoleSpy = vi
      .spyOn(db, "getUsersByBuildreqRole")
      .mockResolvedValue([] as any);
    const createNotificationSpy = vi.spyOn(db, "createNotification");

    await expect(
      caller.supplyFlows.createPurchaseRequest({
        requestId: 9,
        requestItemId: 41,
        purchaseType: "local",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 88,
        purchaseRequestId: 77,
        purchaseRequestNumber: "SC-2026-0001",
      })
    );

    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "solicitud_compra",
      status: "pendiente",
    });
    expect(createPurchaseRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
        purchaseType: "local",
        printDestination: null,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          materialRequestItemId: 41,
          itemName: "Cemento",
        }),
      ])
    );
    expect(createNotificationSpy).not.toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    getActivePurchaseRequestByMaterialRequestItemIdSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    listProjectWarehousesSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
    getUsersByBuildreqRoleSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Purchase-request flow rejects a destination warehouse outside the project", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestNumber: "REQ-2026-0009",
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          neededBy: null,
        },
        items: [
          {
            id: 41,
            requestId: 9,
            itemName: "cemento",
            quantity: "5.00",
            unit: "und",
            sapItemCode: "SAP-001",
            sapItemDescription: "Cemento",
            approvalStatus: "aprobada",
          },
        ],
      } as any);
    const getActivePurchaseRequestByMaterialRequestItemIdSpy = vi
      .spyOn(db, "getActivePurchaseRequestByMaterialRequestItemId")
      .mockResolvedValue(undefined as any);
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined as any);
    const listProjectWarehousesSpy = vi
      .spyOn(db, "listProjectWarehouses")
      .mockResolvedValue([DEFAULT_PROJECT_WAREHOUSE] as any);
    const updateRequestItemSpy = vi.spyOn(db, "updateRequestItem");
    const createPurchaseRequestSpy = vi.spyOn(db, "createPurchaseRequest");

    await expect(
      caller.supplyFlows.createPurchaseRequest({
        requestId: 9,
        requestItemId: 41,
        purchaseType: "local",
        destinationWarehouseId: 999,
      })
    ).rejects.toThrow(
      "La bodega destino seleccionada no esta asignada al proyecto"
    );

    expect(updateRequestItemSpy).not.toHaveBeenCalled();
    expect(createPurchaseRequestSpy).not.toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    getActivePurchaseRequestByMaterialRequestItemIdSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    listProjectWarehousesSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
  });

  it("Purchase-request batch does not require destination warehouse when project has multiple active warehouses", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestNumber: "REQ-2026-0009",
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
          neededBy: null,
        },
        items: [
          {
            id: 41,
            requestId: 9,
            itemName: "cemento",
            quantity: "5.00",
            unit: "und",
            sapItemCode: "SAP-001",
            sapItemDescription: "Cemento",
            approvalStatus: "aprobada",
            notes: "Enviar con certificacion del proveedor",
          },
          {
            id: 42,
            requestId: 9,
            itemName: "arena",
            quantity: "7.00",
            unit: "m3",
            sapItemCode: "SAP-002",
            sapItemDescription: "Arena",
            approvalStatus: "aprobada",
          },
        ],
      } as any);
    const getActivePurchaseRequestByMaterialRequestItemIdSpy = vi
      .spyOn(db, "getActivePurchaseRequestByMaterialRequestItemId")
      .mockResolvedValue(undefined as any);
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined as any);
    const listProjectWarehousesSpy = vi
      .spyOn(db, "listProjectWarehouses")
      .mockResolvedValue([
        DEFAULT_PROJECT_WAREHOUSE,
        SECOND_PROJECT_WAREHOUSE,
      ] as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true } as any);
    const createPurchaseRequestSpy = vi
      .spyOn(db, "createPurchaseRequest")
      .mockResolvedValue({
        id: 77,
        requestNumber: "SC-2026-0001",
      } as any);
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockImplementation(
        async (data: any) => ({ id: data.requestItemId }) as any
      );
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ changed: false, status: "en_proceso" } as any);
    const getUsersByBuildreqRoleSpy = vi
      .spyOn(db, "getUsersByBuildreqRole")
      .mockResolvedValue([] as any);
    const createNotificationSpy = vi.spyOn(db, "createNotification");

    await expect(
      caller.supplyFlows.createPurchaseRequestBatch({
        purchaseType: "local",
        items: [
          { requestId: 9, requestItemId: 41 },
          { requestId: 9, requestItemId: 42 },
        ],
      })
    ).resolves.toEqual({
      success: true,
      purchaseRequestId: 77,
      purchaseRequestNumber: "SC-2026-0001",
      processedItems: 2,
      flowIds: [41, 42],
    });

    expect(updateRequestItemSpy).toHaveBeenCalledWith(41, {
      assignedFlow: "solicitud_compra",
      status: "pendiente",
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(42, {
      assignedFlow: "solicitud_compra",
      status: "pendiente",
    });
    expect(createPurchaseRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        materialRequestId: 9,
        projectId: 1,
        purchaseType: "local",
        printDestination: null,
        notes: "Enviar con certificacion del proveedor",
      }),
      [
        expect.objectContaining({
          materialRequestItemId: 41,
          itemName: "Cemento",
          notes: "Enviar con certificacion del proveedor",
        }),
        expect.objectContaining({
          materialRequestItemId: 42,
          itemName: "Arena",
        }),
      ]
    );
    expect(createNotificationSpy).not.toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    getActivePurchaseRequestByMaterialRequestItemIdSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    listProjectWarehousesSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
    getUsersByBuildreqRoleSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Purchase-request consolidation rejects items from different projects", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockImplementation(
        async (requestId: number) =>
          ({
            request: {
              id: requestId,
              requestNumber: `REQ-2026-${requestId}`,
              requestedById: 2,
              projectId: requestId === 9 ? 1 : 2,
              requestType: "bienes",
              approvalStatus: "aprobada",
              neededBy: null,
            },
            items: [
              {
                id: requestId === 9 ? 41 : 42,
                requestId,
                itemName: "cemento",
                quantity: "5.00",
                unit: "und",
                sapItemCode: "SAP-001",
                sapItemDescription: "Cemento",
                approvalStatus: "aprobada",
              },
            ],
          }) as any
      );
    const getActivePurchaseRequestByMaterialRequestItemIdSpy = vi
      .spyOn(db, "getActivePurchaseRequestByMaterialRequestItemId")
      .mockResolvedValue(undefined as any);
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined as any);
    const createPurchaseRequestSpy = vi.spyOn(db, "createPurchaseRequest");

    await expect(
      caller.supplyFlows.createPurchaseRequestBatch({
        purchaseType: "local",
        items: [
          { requestId: 9, requestItemId: 41 },
          { requestId: 10, requestItemId: 42 },
        ],
      })
    ).rejects.toThrow(
      "Seleccione ítems del mismo proyecto para consolidar en una sola solicitud de compra"
    );
    expect(createPurchaseRequestSpy).not.toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    getActivePurchaseRequestByMaterialRequestItemIdSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
  });

  it("Administrador de Proyecto cannot process purchase-request flows from another project", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestNumber: "REQ-2026-0009",
          requestedById: 2,
          projectId: 2,
          requestType: "bienes",
          approvalStatus: "aprobada",
          neededBy: null,
        },
        items: [
          {
            id: 41,
            requestId: 9,
            itemName: "cemento",
            quantity: "5.00",
            unit: "und",
            sapItemCode: "SAP-001",
            sapItemDescription: "Cemento",
            approvalStatus: "aprobada",
          },
        ],
      } as any);
    const createPurchaseRequestSpy = vi.spyOn(db, "createPurchaseRequest");

    await expect(
      caller.supplyFlows.createPurchaseRequest({
        requestId: 9,
        requestItemId: 41,
        purchaseType: "local",
      })
    ).rejects.toThrow("No tiene acceso a esta solicitud");
    expect(createPurchaseRequestSpy).not.toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
  });

  it("Administración Central can register warehouse exits", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        approvalStatus: "aprobada",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestType: "bienes",
          approvalStatus: "aprobada",
        },
      } as any);
    const recordWarehouseExitSpy = vi
      .spyOn(db, "recordWarehouseExit")
      .mockResolvedValue({ success: true } as any);

    await expect(
      caller.requestItems.recordWarehouseExit({
        requestId: 9,
        requestItemId: 41,
        dispatchedQuantity: "25.00",
        warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
        storageLocation: "2C1",
        note: "Salida aprobada por administración central",
        receivedByName: "Luis Mejia",
      })
    ).resolves.toEqual({ success: true });

    expect(recordWarehouseExitSpy).toHaveBeenCalledWith({
      requestId: 9,
      requestItemId: 41,
      quantity: "25.00",
      warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
      storageLocation: "2C1",
      note: "Salida aprobada por administración central",
      receivedByName: "Luis Mejia",
      processedById: 4,
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    recordWarehouseExitSpy.mockRestore();
  });

  it("Administración Central can register one warehouse exit with multiple items", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockImplementation(
        async (id: number) =>
          ({
            id,
            requestId: 9,
            approvalStatus: "aprobada",
          }) as any
      );
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestType: "bienes",
          approvalStatus: "aprobada",
        },
      } as any);
    const recordWarehouseExitBatchSpy = vi
      .spyOn(db, "recordWarehouseExitBatch")
      .mockResolvedValue({
        success: true,
        id: 88,
        exitNumber: "SB-2026-0001",
        status: "borrador",
        itemCount: 2,
      } as any);

    await expect(
      caller.requestItems.recordWarehouseExitBatch({
        requestId: 9,
        items: [
          {
            requestItemId: 41,
            dispatchedQuantity: "25.00",
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            storageLocation: "2C1",
          },
          {
            requestItemId: 42,
            dispatchedQuantity: "10.00",
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          },
        ],
        note: "Salida aprobada por administración central",
        receivedByName: "Luis Mejia",
      })
    ).resolves.toEqual({
      success: true,
      id: 88,
      exitNumber: "SB-2026-0001",
      status: "borrador",
      itemCount: 2,
    });

    expect(recordWarehouseExitBatchSpy).toHaveBeenCalledWith({
      requestId: 9,
      items: [
        {
          requestItemId: 41,
          quantity: "25.00",
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          storageLocation: "2C1",
        },
        {
          requestItemId: 42,
          quantity: "10.00",
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
        },
      ],
      note: "Salida aprobada por administración central",
      receivedByName: "Luis Mejia",
      processedById: 4,
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    recordWarehouseExitBatchSpy.mockRestore();
  });

  it("Bodega users cannot reject an approved request item administratively", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.requestItems.rejectApproved({
        id: 41,
        reason: "Saldo ya no requerido",
      })
    ).rejects.toThrow(
      "Solo el Administrador del Proyecto o Administración Central pueden rechazar ítems aprobados"
    );
  });

  it("Administración Central can reject an approved request item with a reason", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        assignedFlow: null,
        approvalStatus: "aprobada",
        deliveredQuantity: "0.00",
        dispatchedQuantity: "0.00",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestType: "bienes",
          approvalStatus: "aprobada",
          status: "parcialmente_atendida",
        },
      } as any);
    const getSupplyFlowByRequestIdSpy = vi
      .spyOn(db, "getSupplyFlowByRequestId")
      .mockResolvedValue([]);
    const rejectApprovedRequestItemSpy = vi
      .spyOn(db, "rejectApprovedRequestItem")
      .mockResolvedValue({
        success: true,
        requestId: 9,
        rejectedItemId: 41,
        rejectedQuantity: "25.00",
      } as any);

    await expect(
      caller.requestItems.rejectApproved({
        id: 41,
        reason: "Saldo ya no requerido",
      })
    ).resolves.toEqual({
      success: true,
      requestId: 9,
      rejectedItemId: 41,
      rejectedQuantity: "25.00",
    });

    expect(rejectApprovedRequestItemSpy).toHaveBeenCalledWith({
      requestItemId: 41,
      rejectedById: 4,
      rejectionReason: "Saldo ya no requerido",
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    getSupplyFlowByRequestIdSpy.mockRestore();
    rejectApprovedRequestItemSpy.mockRestore();
  });

  it("Bodega users can return a warehouse dispatch item to the requisition", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        assignedFlow: "despacho_bodega",
        approvalStatus: "aprobada",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestType: "bienes",
          approvalStatus: "aprobada",
        },
      } as any);
    const returnWarehouseDispatchItemToRequisitionSpy = vi
      .spyOn(db, "returnWarehouseDispatchItemToRequisition")
      .mockResolvedValue({
        success: true,
        requestId: 9,
        returnedItemId: 41,
        pendingRequestItemId: 77,
        pendingQuantity: "50.00",
      } as any);

    await expect(
      caller.requestItems.returnDispatchToRequisition({ id: 41 })
    ).resolves.toEqual({
      success: true,
      requestId: 9,
      returnedItemId: 41,
      pendingRequestItemId: 77,
      pendingQuantity: "50.00",
    });

    expect(returnWarehouseDispatchItemToRequisitionSpy).toHaveBeenCalledWith({
      requestItemId: 41,
      processedById: 3,
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    returnWarehouseDispatchItemToRequisitionSpy.mockRestore();
  });

  it("Bodega users can reject a remaining item balance", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 41,
        requestId: 9,
        quantity: "10.00",
        deliveredQuantity: "5.00",
        dispatchedQuantity: "5.00",
        approvalStatus: "aprobada",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 9,
          requestType: "bienes",
          approvalStatus: "aprobada",
        },
      } as any);
    const rejectRequestItemPendingQuantitySpy = vi
      .spyOn(db, "rejectRequestItemPendingQuantity")
      .mockResolvedValue({
        success: true,
        requestId: 9,
        processedItemId: 41,
        rejectedItemId: 78,
        rejectedQuantity: "5.00",
      } as any);

    await expect(
      caller.requestItems.rejectPendingQuantity({
        id: 41,
        reason: "Saldo ya no requerido",
      })
    ).resolves.toEqual({
      success: true,
      requestId: 9,
      processedItemId: 41,
      rejectedItemId: 78,
      rejectedQuantity: "5.00",
    });

    expect(rejectRequestItemPendingQuantitySpy).toHaveBeenCalledWith({
      requestItemId: 41,
      rejectedById: 3,
      rejectionReason: "Saldo ya no requerido",
    });

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
    rejectRequestItemPendingQuantitySpy.mockRestore();
  });

  it("Bodega users can emit warehouse exit documents created from flows", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const emitWarehouseExitSpy = vi
      .spyOn(db, "emitWarehouseExit")
      .mockResolvedValue({
        success: true,
        exitNumber: "SB-2026-0001",
      } as any);

    await expect(caller.warehouseExits.emit({ id: 33 })).resolves.toEqual({
      success: true,
      exitNumber: "SB-2026-0001",
    });
    expect(emitWarehouseExitSpy).toHaveBeenCalledWith(33, 3);

    emitWarehouseExitSpy.mockRestore();
  });

  it("syncs the material request status after emitting a warehouse exit", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const emitWarehouseExitSpy = vi
      .spyOn(db, "emitWarehouseExit")
      .mockResolvedValue({
        success: true,
        exitNumber: "SB-2026-0008",
        materialRequestIds: [25],
      } as any);
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({
        success: true,
        status: "cerrada",
        changed: true,
      } as any);

    await expect(caller.warehouseExits.emit({ id: 88 })).resolves.toEqual({
      success: true,
      exitNumber: "SB-2026-0008",
      materialRequestIds: [25],
    });
    expect(emitWarehouseExitSpy).toHaveBeenCalledWith(88, 3);
    expect(syncMaterialRequestFulfillmentStatusSpy).toHaveBeenCalledWith(25, 3);

    emitWarehouseExitSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
  });

  it("Administración Central can create project transfers", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 12,
          projectId: 7,
          requestType: "bienes",
          approvalStatus: "aprobada",
          neededBy: new Date("2026-04-20"),
        },
        items: [
          {
            id: 51,
            itemName: "Cemento",
            sapItemCode: "05050200058",
            sapItemDescription: "CEMENTO GRANEL",
            quantity: "100.00",
            unit: "und",
            approvalStatus: "aprobada",
          },
        ],
      } as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true } as any);
    const listProjectStockForItemsSpy = vi
      .spyOn(db, "listProjectStockForItems")
      .mockResolvedValue([
        {
          itemId: 51,
          quantity: "100.00",
          warehouses: [
            { warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID, quantity: "100.00" },
          ],
        },
      ] as any);
    const createTransferRequestSpy = vi
      .spyOn(db, "createTransferRequest")
      .mockResolvedValue({ id: 88, requestNumber: "ST-2026-0088" } as any);
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockResolvedValue({ id: 701 } as any);
    const getRequestItemsByRequestIdSpy = vi
      .spyOn(db, "getRequestItemsByRequestId")
      .mockResolvedValue([
        { id: 51, assignedFlow: "traslado_proyecto" },
      ] as any);
    const updateMaterialRequestStatusSpy = vi
      .spyOn(db, "updateMaterialRequestStatus")
      .mockResolvedValue({ success: true } as any);

    await expect(
      caller.supplyFlows.createProjectTransfer({
        requestId: 12,
        requestItemId: 51,
        sourceProjectId: 3,
        destinationProjectId: 7,
        sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
        notes: "Traslado aprobado por administración central",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 701,
        transferRequestId: 88,
        transferRequestNumber: "ST-2026-0088",
      })
    );

    expect(updateRequestItemSpy).toHaveBeenCalledWith(51, {
      assignedFlow: "traslado_proyecto",
      status: "pendiente",
    });
    expect(createTransferRequestSpy).toHaveBeenCalled();
    expect(createSupplyFlowRecordSpy).toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    listProjectStockForItemsSpy.mockRestore();
    createTransferRequestSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    getRequestItemsByRequestIdSpy.mockRestore();
    updateMaterialRequestStatusSpy.mockRestore();
  });

  it("Administración Central can create one transfer request for selected items", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 12,
          projectId: 7,
          requestType: "bienes",
          approvalStatus: "aprobada",
          neededBy: new Date("2026-04-20"),
        },
        items: [
          {
            id: 51,
            itemName: "Cemento",
            sapItemCode: "05050200058",
            sapItemDescription: "CEMENTO GRANEL",
            quantity: "100.00",
            unit: "und",
            approvalStatus: "aprobada",
          },
          {
            id: 52,
            itemName: "Pala",
            sapItemCode: "03030100036",
            sapItemDescription: "PALA PUNTA REDONDA",
            quantity: "2.00",
            unit: "und",
            approvalStatus: "aprobada",
          },
        ],
      } as any);
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true } as any);
    const listProjectStockForItemsSpy = vi
      .spyOn(db, "listProjectStockForItems")
      .mockResolvedValue([
        {
          itemId: 51,
          quantity: "100.00",
          warehouses: [
            { warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID, quantity: "100.00" },
          ],
        },
        {
          itemId: 52,
          quantity: "2.00",
          warehouses: [
            { warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID, quantity: "2.00" },
          ],
        },
      ] as any);
    const createTransferRequestSpy = vi
      .spyOn(db, "createTransferRequest")
      .mockResolvedValue({ id: 88, requestNumber: "ST-2026-0088" } as any);
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockResolvedValueOnce({ id: 701 } as any)
      .mockResolvedValueOnce({ id: 702 } as any);
    const getRequestItemsByRequestIdSpy = vi
      .spyOn(db, "getRequestItemsByRequestId")
      .mockResolvedValue([
        { id: 51, assignedFlow: "traslado_proyecto" },
        { id: 52, assignedFlow: "traslado_proyecto" },
      ] as any);
    const updateMaterialRequestStatusSpy = vi
      .spyOn(db, "updateMaterialRequestStatus")
      .mockResolvedValue({ success: true } as any);

    await expect(
      caller.supplyFlows.createProjectTransferBatch({
        notes: "Traslado consolidado",
        items: [
          {
            requestId: 12,
            requestItemId: 51,
          },
          {
            requestId: 12,
            requestItemId: 52,
          },
        ],
      })
    ).resolves.toEqual({
      success: true,
      transferRequestId: 88,
      transferRequestNumber: "ST-2026-0088",
      processedItems: 2,
      flowIds: [701, 702],
    });

    expect(createTransferRequestSpy).toHaveBeenCalledTimes(1);
    expect(createTransferRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        materialRequestId: 12,
        projectId: 7,
        destinationProjectId: 7,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          materialRequestItemId: 51,
          sourceWarehouseId: null,
        }),
        expect.objectContaining({
          materialRequestItemId: 52,
          sourceWarehouseId: null,
        }),
      ])
    );
    expect(createSupplyFlowRecordSpy).toHaveBeenCalledTimes(2);

    getMaterialRequestByIdSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    listProjectStockForItemsSpy.mockRestore();
    createTransferRequestSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    getRequestItemsByRequestIdSpy.mockRestore();
    updateMaterialRequestStatusSpy.mockRestore();
  });

  it("creates project transfer requests without selecting source warehouse", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 12,
          projectId: 7,
          requestType: "bienes",
          approvalStatus: "aprobada",
        },
        items: [
          {
            id: 51,
            itemName: "Diesel",
            sapItemCode: "01010100001",
            quantity: "1000.00",
            unit: "und",
            approvalStatus: "aprobada",
          },
        ],
      } as any);
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true } as any);
    const createTransferRequestSpy = vi
      .spyOn(db, "createTransferRequest")
      .mockResolvedValue({ id: 88, requestNumber: "ST-2026-0088" } as any);
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockResolvedValue({ id: 701 } as any);
    const getRequestItemsByRequestIdSpy = vi
      .spyOn(db, "getRequestItemsByRequestId")
      .mockResolvedValue([
        { id: 51, assignedFlow: "traslado_proyecto" },
      ] as any);
    const updateMaterialRequestStatusSpy = vi
      .spyOn(db, "updateMaterialRequestStatus")
      .mockResolvedValue({ success: true } as any);

    await expect(
      caller.supplyFlows.createProjectTransferBatch({
        items: [
          {
            requestId: 12,
            requestItemId: 51,
          },
        ],
      })
    ).resolves.toEqual({
      success: true,
      transferRequestId: 88,
      transferRequestNumber: "ST-2026-0088",
      processedItems: 1,
      flowIds: [701],
    });
    expect(createTransferRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 7,
        destinationProjectId: 7,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          materialRequestItemId: 51,
          sourceWarehouseId: null,
        }),
      ])
    );

    getMaterialRequestByIdSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    createTransferRequestSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    getRequestItemsByRequestIdSpy.mockRestore();
    updateMaterialRequestStatusSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can process transfer flows in their project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 12,
          projectId: 1,
          requestType: "bienes",
          approvalStatus: "aprobada",
        },
        items: [
          {
            id: 51,
            itemName: "Diesel",
            sapItemCode: "01010100001",
            quantity: "1000.00",
            unit: "und",
            approvalStatus: "aprobada",
          },
        ],
      } as any);
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true } as any);
    const createTransferRequestSpy = vi
      .spyOn(db, "createTransferRequest")
      .mockResolvedValue({ id: 88, requestNumber: "ST-2026-0088" } as any);
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockResolvedValue({ id: 701 } as any);
    const getRequestItemsByRequestIdSpy = vi
      .spyOn(db, "getRequestItemsByRequestId")
      .mockResolvedValue([
        { id: 51, assignedFlow: "traslado_proyecto" },
      ] as any);
    const updateMaterialRequestStatusSpy = vi
      .spyOn(db, "updateMaterialRequestStatus")
      .mockResolvedValue({ success: true } as any);

    await expect(caller.supplyFlows.availableFlows()).resolves.toEqual([
      "despacho_bodega",
      "compra_directa",
      "traslado_proyecto",
      "solicitud_compra",
    ]);

    await expect(
      caller.supplyFlows.createProjectTransferBatch({
        notes: "Traslado desde bodega proyecto",
        items: [
          {
            requestId: 12,
            requestItemId: 51,
          },
        ],
      })
    ).resolves.toEqual({
      success: true,
      transferRequestId: 88,
      transferRequestNumber: "ST-2026-0088",
      processedItems: 1,
      flowIds: [701],
    });
    expect(createTransferRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
        destinationProjectId: 1,
        createdById: 6,
      }),
      expect.arrayContaining([
        expect.objectContaining({ materialRequestItemId: 51 }),
      ])
    );

    getMaterialRequestByIdSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    createTransferRequestSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    getRequestItemsByRequestIdSpy.mockRestore();
    updateMaterialRequestStatusSpy.mockRestore();
  });

  it("Bodeguero de Proyecto cannot create transfer requests for another project", async () => {
    const { ctx } = createProjectBodegueroContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 12,
          requestedById: 2,
          projectId: 2,
          requestType: "bienes",
          approvalStatus: "aprobada",
        },
        items: [
          {
            id: 51,
            requestId: 12,
            itemName: "Diesel",
            sapItemCode: "01010100001",
            quantity: "1000.00",
            unit: "und",
            approvalStatus: "aprobada",
          },
        ],
      } as any);
    const createTransferRequestSpy = vi.spyOn(db, "createTransferRequest");

    await expect(
      caller.supplyFlows.createProjectTransferBatch({
        sourceProjectId: 3,
        items: [
          {
            requestId: 12,
            requestItemId: 51,
            sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          },
        ],
      })
    ).rejects.toThrow("No tiene acceso a esta solicitud");
    expect(createTransferRequestSpy).not.toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    createTransferRequestSpy.mockRestore();
  });

  it("Bodega user cannot convert to PO from supply flow", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.supplyFlows.convertToPurchaseOrder({
        flowId: 1,
      })
    ).rejects.toThrow(
      "Solo Administración Central o el Administrador del Proyecto puede convertir a Orden de Compra"
    );
  });
});

// ============================================================
// Tests: Reverse Logistics validations
// ============================================================
describe("BuildReq - Reverse Logistics Validations", () => {
  beforeEach(() => {
    vi.spyOn(db, "listProjectWarehouses").mockResolvedValue([
      DEFAULT_PROJECT_WAREHOUSE,
    ] as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Requires justification with minimum 10 characters", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.reverseLogistics.create({
        returnType: "devolucion_bodega_central",
        reasonCategory: "material_defectuoso",
        justification: "corta", // Less than 10 chars
        receivedByName: "Juan Perez",
        sourceProjectId: 1,
        items: [
          {
            itemName: "Cemento Portland",
            quantity: "10",
            condition: "defectuoso",
          },
        ],
      })
    ).rejects.toThrow();
  });

  it("Requires completed receipt for vendor returns", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.reverseLogistics.create({
        returnType: "devolucion_proveedor",
        reasonCategory: "material_defectuoso",
        justification:
          "Material llegó defectuoso del proveedor, no cumple especificaciones",
        receivedByName: "Juan Perez",
        sourceProjectId: 1,
        supplierName: "Proveedor de prueba",
        items: [
          {
            itemName: "Varilla de acero",
            quantity: "50",
            condition: "defectuoso",
          },
        ],
        // Missing sourceReceiptId
      })
    ).rejects.toThrow(
      "Para devoluciones a proveedor, debe seleccionar una recepción completada"
    );
  });

  it("Requires destination project for inter-project returns", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.reverseLogistics.create({
        returnType: "devolucion_entre_proyectos",
        reasonCategory: "excedente",
        justification:
          "Material excedente que puede ser utilizado en otro proyecto",
        receivedByName: "Juan Perez",
        sourceProjectId: 1,
        // Missing destinationProjectId
        items: [
          {
            itemName: "Bloques de concreto",
            quantity: "100",
            condition: "nuevo",
          },
        ],
      })
    ).rejects.toThrow(
      "Para devoluciones entre proyectos, debe indicar el proyecto destino"
    );
  });

  it("Requires at least one item in return", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.reverseLogistics.create({
        returnType: "devolucion_bodega_central",
        reasonCategory: "excedente",
        justification:
          "Material sobrante del proyecto que debe retornarse a bodega",
        receivedByName: "Juan Perez",
        sourceProjectId: 1,
        items: [], // Empty items
      })
    ).rejects.toThrow();
  });

  it("Allows creating returns to a project warehouse", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const createReverseLogisticSpy = vi
      .spyOn(db, "createReverseLogistic")
      .mockResolvedValue({
        id: 77,
        returnNumber: "DEV-2026-0007",
      });
    const getUsersByBuildreqRoleSpy = vi
      .spyOn(db, "getUsersByBuildreqRole")
      .mockResolvedValue([]);
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    await expect(
      caller.reverseLogistics.create({
        returnType: "devolucion_bodega_proyecto",
        reasonCategory: "excedente",
        justification:
          "Material devuelto al proyecto despues de una salida de bodega",
        receivedByName: "Juan Perez",
        sourceProjectId: 1,
        items: [
          {
            itemName: "Pala",
            sapItemCode: "01010200099",
            quantity: "100.00",
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            unit: "und",
            condition: "usado_buen_estado",
          },
        ],
      })
    ).resolves.toEqual({
      id: 77,
      returnNumber: "DEV-2026-0007",
    });

    expect(createReverseLogisticSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        returnType: "devolucion_bodega_proyecto",
        sourceProjectId: 1,
        receivedByName: "Juan Perez",
        createdById: ctx.user?.id,
      }),
      [
        expect.objectContaining({
          itemName: "Pala",
          sapItemCode: "01010200099",
          quantity: "100.00",
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
        }),
      ]
    );

    createReverseLogisticSpy.mockRestore();
    getUsersByBuildreqRoleSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Creates vendor returns as credit notes from completed receipts", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getReceiptByIdSpy = vi.spyOn(db, "getReceiptById").mockResolvedValue({
      receipt: {
        id: 44,
        receiptNumber: "TR-2026-0044",
        sourceType: "purchase_order",
        sourceId: 12,
        projectId: 1,
        status: "completa",
      },
      project: null,
      purchaseOrder: null,
      supplier: null,
      items: [
        {
          sourceItemId: 15,
          itemName: "Varilla de acero",
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
        },
      ],
    } as any);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 12,
          orderNumber: "OC-2026-0012",
        },
        purchaseRequest: null,
        project: null,
        supplier: {
          id: 5,
          supplierCode: "PL-00005",
          name: "Proveedor Demo",
        },
        items: [],
        summary: {},
      } as any);
    const createReverseLogisticSpy = vi
      .spyOn(db, "createReverseLogistic")
      .mockResolvedValue({
        id: 88,
        returnNumber: "DEV-2026-0088",
      });
    const getUsersByBuildreqRoleSpy = vi
      .spyOn(db, "getUsersByBuildreqRole")
      .mockResolvedValue([]);
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    await expect(
      caller.reverseLogistics.create({
        returnType: "devolucion_proveedor",
        reasonCategory: "material_defectuoso",
        justification:
          "Material recibido defectuoso y debe devolverse al proveedor",
        sourceProjectId: 1,
        receivedByName: "Juan Perez",
        sourceReceiptId: 44,
        supplierName: "Proveedor escrito a mano",
        items: [
          {
            itemName: "Varilla de acero",
            sapItemCode: "01010200055",
            quantity: "50.00",
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            unit: "und",
            condition: "defectuoso",
          },
        ],
      })
    ).resolves.toEqual({
      id: 88,
      returnNumber: "DEV-2026-0088",
    });

    expect(createReverseLogisticSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        returnType: "devolucion_proveedor",
        sourceReceiptId: 44,
        sourceProjectId: 1,
        supplierName: "PL-00005 — Proveedor Demo",
        sapDocumentType: "nota_credito",
        receivedByName: "Juan Perez",
        createdById: ctx.user?.id,
      }),
      [
        expect.objectContaining({
          itemName: "Varilla de acero",
          sapItemCode: "01010200055",
          quantity: "50.00",
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
        }),
      ]
    );

    getReceiptByIdSpy.mockRestore();
    getPurchaseOrderByIdSpy.mockRestore();
    createReverseLogisticSpy.mockRestore();
    getUsersByBuildreqRoleSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Allows bodega users to generate supplier credit notes", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const generateCreditNoteSpy = vi
      .spyOn(db, "generateSupplierReturnCreditNote")
      .mockResolvedValue({
        success: true,
        status: "aprobada",
        alreadyProcessed: false,
        noteId: 31,
        sapDocumentNumber: "NC-2026-0088",
      });
    const getReverseLogisticByIdSpy = vi
      .spyOn(db, "getReverseLogisticById")
      .mockResolvedValue({
        return: {
          id: 88,
          returnNumber: "DEV-2026-0088",
          sourceProjectId: 1,
          createdById: 3,
        },
        sourceProject: null,
        sourceWarehouseExit: null,
        items: [],
      } as any);
    await expect(
      caller.reverseLogistics.generateCreditNote({ id: 88 })
    ).resolves.toEqual({
      success: true,
      status: "aprobada",
      alreadyProcessed: false,
      noteId: 31,
      sapDocumentNumber: "NC-2026-0088",
    });

    expect(generateCreditNoteSpy).toHaveBeenCalledWith(88, ctx.user?.id);
    generateCreditNoteSpy.mockRestore();
    getReverseLogisticByIdSpy.mockRestore();
  });

  it("Rejects supplier return confirmation when the source project is outside the actor's scope", async () => {
    const { ctx } = createUserContext({ role: "admin", buildreqRole: "superintendente_aprobador", assignedProjectIds: [2] });
    const read = vi.spyOn(db, "getReverseLogisticById").mockResolvedValue({ return: {id:88,sourceProjectId:1} } as any);
    const confirm = vi.spyOn(db,"generateSupplierReturnCreditNote");
    try {
      await expect(appRouter.createCaller(ctx).reverseLogistics.generateCreditNote({id:88})).rejects.toMatchObject({code:"FORBIDDEN"});
      expect(confirm).not.toHaveBeenCalled();
    } finally {
      confirm.mockRestore();
      read.mockRestore();
    }
  });

  it("Allows bodega users to create central warehouse transfer requests from returns", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const createCentralTransferSpy = vi
      .spyOn(db, "createCentralWarehouseTransferFromReverseLogistic")
      .mockResolvedValue({
        id: 55,
        requestNumber: "ST-001-00000055",
      });
    const getReverseLogisticByIdSpy = vi
      .spyOn(db, "getReverseLogisticById")
      .mockResolvedValue({
        return: {
          id: 88,
          returnNumber: "DEV-001-00000088",
          createdById: 7,
        },
        items: [],
      } as any);
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    await expect(
      caller.reverseLogistics.createCentralWarehouseTransfer({ id: 88 })
    ).resolves.toEqual({
      id: 55,
      requestNumber: "ST-001-00000055",
    });

    expect(createCentralTransferSpy).toHaveBeenCalledWith(88, ctx.user?.id);
    expect(createNotificationSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 7,
        title: "Traslado creado para devolución",
        relatedEntityType: "reverse_logistic",
        relatedEntityId: 88,
      })
    );

    createCentralTransferSpy.mockRestore();
    getReverseLogisticByIdSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Only bodega users can create central warehouse transfer requests from returns", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const createCentralTransferSpy = vi.spyOn(
      db,
      "createCentralWarehouseTransferFromReverseLogistic"
    );

    await expect(
      caller.reverseLogistics.createCentralWarehouseTransfer({ id: 88 })
    ).rejects.toThrow(
      "Solo el Jefe de Bodega Central puede crear traslados de devoluciones"
    );

    expect(createCentralTransferSpy).not.toHaveBeenCalled();
    createCentralTransferSpy.mockRestore();
  });
});

// ============================================================
// Tests: Material Request validations
// ============================================================
describe("BuildReq - Material Request Validations", () => {
  it("Ingeniero Residente cannot create material requests for another project", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.materialRequests.create({
        projectId: 2,
        recipient: "bodega_central",
        items: [{ itemName: "Cemento", quantity: "10", unit: "saco" }],
      })
    ).rejects.toThrow("No tiene acceso a requisiciones de otro proyecto");
  });

  it("Bodeguero de Proyecto can create material requests for their assigned project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const createMaterialRequestSpy = vi
      .spyOn(db, "createMaterialRequest")
      .mockResolvedValue({ id: 95, requestNumber: "REQ-2026-0095" });

    await expect(
      caller.materialRequests.create({
        saveMode: "draft",
        projectId: 1,
        requestType: "bienes",
        items: [{ itemName: "Cemento", quantity: "10", unit: "saco" }],
      })
    ).resolves.toEqual({
      id: 95,
      requestNumber: "REQ-2026-0095",
      status: "borrador",
    });

    expect(createMaterialRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
        requestedById: 6,
        status: "borrador",
      }),
      [
        expect.objectContaining({
          itemName: "Cemento",
          quantity: "10",
          unit: "saco",
        }),
      ]
    );

    createMaterialRequestSpy.mockRestore();
  });

  it("Requires at least one item in request", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.materialRequests.create({
        projectId: 1,
        recipient: "bodega_central",
        items: [], // Empty items
      })
    ).rejects.toThrow();
  });

  it("Validates recipient enum values", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.materialRequests.create({
        projectId: 1,
        recipient: "invalid_recipient" as any,
        items: [{ itemName: "Cemento", quantity: "10" }],
      })
    ).rejects.toThrow();
  });

  it("Validates status enum values", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.materialRequests.updateStatus({
        id: 1,
        status: "invalid_status" as any,
      })
    ).rejects.toThrow();
  });

  it("Requires neededBy when request is urgent", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.materialRequests.create({
        projectId: 1,
        recipient: "bodega_central",
        purchaseUrgency: "urgente",
        items: [{ itemName: "Cemento", quantity: "10", unit: "saco" }],
      })
    ).rejects.toThrow(
      "La fecha necesaria es obligatoria para compras urgentes"
    );
  });

  it("Rejects urgent requests outside the 5-day policy window", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.materialRequests.create({
        projectId: 1,
        recipient: "bodega_central",
        purchaseUrgency: "urgente",
        neededBy: "2099-12-31",
        items: [{ itemName: "Cemento", quantity: "10", unit: "saco" }],
      })
    ).rejects.toThrow("Para clasificarla como urgente");
  });

  it("Allows saving a material request as draft without items", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const createMaterialRequestSpy = vi
      .spyOn(db, "createMaterialRequest")
      .mockResolvedValue({ id: 91, requestNumber: "REQ-2026-0091" });
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);
    const getProjectAdminsSpy = vi
      .spyOn(db, "getUsersByBuildreqRoleAndProject")
      .mockResolvedValue([]);

    await expect(
      caller.materialRequests.create({
        saveMode: "draft",
        projectId: 1,
        requestType: "bienes",
        items: [],
      })
    ).resolves.toEqual({
      id: 91,
      requestNumber: "REQ-2026-0091",
      status: "borrador",
    });

    expect(createMaterialRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
        requestedById: 2,
        status: "borrador",
      }),
      []
    );
    expect(getProjectAdminsSpy).not.toHaveBeenCalled();
    expect(createNotificationSpy).not.toHaveBeenCalled();

    createMaterialRequestSpy.mockRestore();
    createNotificationSpy.mockRestore();
    getProjectAdminsSpy.mockRestore();
  });

  it("Can create a material request linked to a valid project subproject", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const getProjectSubprojectByIdSpy = vi
      .spyOn(db, "getProjectSubprojectById")
      .mockResolvedValue({
        id: 10,
        projectId: 1,
        code: "SP-001",
        name: "Etapa 1",
        isActive: true,
      } as any);
    const createMaterialRequestSpy = vi
      .spyOn(db, "createMaterialRequest")
      .mockResolvedValue({ id: 93, requestNumber: "REQ-2026-0093" });

    await expect(
      caller.materialRequests.create({
        saveMode: "draft",
        projectId: 1,
        items: [
          {
            itemName: "Filtro",
            quantity: "1",
            unit: "und",
            targetType: "subproyecto",
            subProjectId: 10,
          },
        ],
      })
    ).resolves.toEqual({
      id: 93,
      requestNumber: "REQ-2026-0093",
      status: "borrador",
    });

    expect(createMaterialRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
      }),
      [
        expect.objectContaining({
          itemName: "Filtro",
          targetType: "subproyecto",
          subProjectId: 10,
          fixedAssetSapItemCode: null,
          fixedAssetName: null,
        }),
      ]
    );

    getProjectSubprojectByIdSpy.mockRestore();
    createMaterialRequestSpy.mockRestore();
  });

  it("Rejects subproject targets from another project", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const getProjectSubprojectByIdSpy = vi
      .spyOn(db, "getProjectSubprojectById")
      .mockResolvedValue({
        id: 10,
        projectId: 2,
        code: "SP-001",
        name: "Etapa 1",
        isActive: true,
      } as any);
    const createMaterialRequestSpy = vi.spyOn(db, "createMaterialRequest");

    await expect(
      caller.materialRequests.create({
        saveMode: "draft",
        projectId: 1,
        items: [
          {
            itemName: "Filtro",
            quantity: "1",
            unit: "und",
            targetType: "subproyecto",
            subProjectId: 10,
          },
        ],
      })
    ).rejects.toThrow("El subproyecto seleccionado no pertenece");

    expect(createMaterialRequestSpy).not.toHaveBeenCalled();

    getProjectSubprojectByIdSpy.mockRestore();
    createMaterialRequestSpy.mockRestore();
  });

  it("Can create a material request linked to an active fixed asset", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const getActiveFixedAssetByCodeSpy = vi
      .spyOn(db, "getActiveFixedAssetByCode")
      .mockResolvedValue({
        itemCode: "AF-001",
        description: "Camión mezclador",
        tipoArticulo: 3,
        isActive: true,
      } as any);
    const createMaterialRequestSpy = vi
      .spyOn(db, "createMaterialRequest")
      .mockResolvedValue({ id: 94, requestNumber: "REQ-2026-0094" });

    await expect(
      caller.materialRequests.create({
        saveMode: "draft",
        projectId: 1,
        items: [
          {
            itemName: "Mantenimiento",
            quantity: "1",
            unit: "und",
            targetType: "activo_fijo",
            fixedAssetSapItemCode: "AF-001",
          },
        ],
      })
    ).resolves.toEqual({
      id: 94,
      requestNumber: "REQ-2026-0094",
      status: "borrador",
    });

    expect(createMaterialRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
      }),
      [
        expect.objectContaining({
          itemName: "Mantenimiento",
          targetType: "activo_fijo",
          subProjectId: null,
          fixedAssetSapItemCode: "AF-001",
          fixedAssetName: "Camión mezclador",
        }),
      ]
    );

    getActiveFixedAssetByCodeSpy.mockRestore();
    createMaterialRequestSpy.mockRestore();
  });

  it("Rejects fixed asset targets that are inactive or not fixed assets", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const getActiveFixedAssetByCodeSpy = vi
      .spyOn(db, "getActiveFixedAssetByCode")
      .mockResolvedValue(undefined);
    const createMaterialRequestSpy = vi.spyOn(db, "createMaterialRequest");

    await expect(
      caller.materialRequests.create({
        saveMode: "draft",
        projectId: 1,
        items: [
          {
            itemName: "Mantenimiento",
            quantity: "1",
            unit: "und",
            targetType: "activo_fijo",
            fixedAssetSapItemCode: "MAT-001",
          },
        ],
      })
    ).rejects.toThrow("El activo fijo destino MAT-001 para Mantenimiento");

    expect(createMaterialRequestSpy).not.toHaveBeenCalled();

    getActiveFixedAssetByCodeSpy.mockRestore();
    createMaterialRequestSpy.mockRestore();
  });

  it("Can submit an existing draft material request", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 44,
          requestNumber: "REQ-2026-0044",
          requestedById: 2,
          projectId: 1,
          status: "borrador",
        },
        items: [],
      } as any);
    const updateMaterialRequestSpy = vi
      .spyOn(db, "updateMaterialRequest")
      .mockResolvedValue({ success: true });
    const replaceRequestItemsSpy = vi
      .spyOn(db, "replaceRequestItems")
      .mockResolvedValue({ success: true });
    const getProjectAdminsSpy = vi
      .spyOn(db, "getUsersByBuildreqRoleAndProject")
      .mockResolvedValue([{ id: 7 }] as any);
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    await expect(
      caller.materialRequests.update({
        id: 44,
        saveMode: "submit",
        projectId: 1,
        requestType: "bienes",
        purchaseUrgency: "no_urgente",
        items: [{ itemName: "Cemento", quantity: "10", unit: "saco" }],
      })
    ).resolves.toEqual({
      id: 44,
      requestNumber: "REQ-2026-0044",
      status: "pendiente_aprobar",
    });

    expect(updateMaterialRequestSpy).toHaveBeenCalledWith(
      44,
      expect.objectContaining({
        status: "pendiente_aprobar",
        projectId: 1,
        approvalStatus: "pendiente",
        workflowStage: "administrador_proyecto",
        recipient: "administrador_proyecto",
      })
    );
    expect(replaceRequestItemsSpy).toHaveBeenCalledWith(44, [
      {
        itemName: "Cemento",
        quantity: "10",
        unit: "saco",
        notes: undefined,
        targetType: null,
        subProjectId: null,
        fixedAssetSapItemCode: null,
        fixedAssetName: null,
        approvalStatus: "pendiente",
        approvedById: null,
        approvedAt: null,
        rejectionReason: null,
      },
    ]);
    expect(getProjectAdminsSpy).toHaveBeenCalledWith(
      "administrador_proyecto",
      1
    );
    expect(createNotificationSpy).toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    updateMaterialRequestSpy.mockRestore();
    replaceRequestItemsSpy.mockRestore();
    getProjectAdminsSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Can clear the request target while editing a draft", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 45,
          requestNumber: "REQ-2026-0045",
          requestedById: 2,
          projectId: 1,
          status: "borrador",
        },
        items: [],
      } as any);
    const updateMaterialRequestSpy = vi
      .spyOn(db, "updateMaterialRequest")
      .mockResolvedValue({ success: true });
    const replaceRequestItemsSpy = vi
      .spyOn(db, "replaceRequestItems")
      .mockResolvedValue({ success: true });

    await expect(
      caller.materialRequests.update({
        id: 45,
        saveMode: "draft",
        projectId: 1,
        requestType: "bienes",
        items: [
          {
            itemName: "Cemento",
            quantity: "10",
            unit: "saco",
            targetType: null,
          },
        ],
      })
    ).resolves.toEqual({
      id: 45,
      requestNumber: "REQ-2026-0045",
      status: "borrador",
    });

    expect(replaceRequestItemsSpy).toHaveBeenCalledWith(45, [
      expect.objectContaining({
        itemName: "Cemento",
        targetType: null,
        subProjectId: null,
        fixedAssetSapItemCode: null,
        fixedAssetName: null,
      }),
    ]);

    getMaterialRequestByIdSpy.mockRestore();
    updateMaterialRequestSpy.mockRestore();
    replaceRequestItemsSpy.mockRestore();
  });

  it("sends submitted goods requests to project administrator authorization", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);
    const createMaterialRequestSpy = vi
      .spyOn(db, "createMaterialRequest")
      .mockResolvedValue({ id: 92, requestNumber: "REQ-2026-0092" });
    const getProjectAdminsSpy = vi
      .spyOn(db, "getUsersByBuildreqRoleAndProject")
      .mockResolvedValue([{ id: 5 }] as any);
    const getAdminCentralUsersSpy = vi
      .spyOn(db, "getUsersByBuildreqRole")
      .mockResolvedValue([{ id: 4 }] as any);
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    await expect(
      caller.materialRequests.create({
        saveMode: "submit",
        projectId: 1,
        requestType: "bienes",
        purchaseUrgency: "no_urgente",
        items: [{ itemName: "Cemento", quantity: "10", unit: "saco" }],
      })
    ).resolves.toEqual({
      id: 92,
      requestNumber: "REQ-2026-0092",
      status: "pendiente_aprobar",
    });

    expect(createMaterialRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestedById: 2,
        workflowStage: "administrador_proyecto",
        recipient: "administrador_proyecto",
        approvalStatus: "pendiente",
      }),
      [
        expect.objectContaining({
          itemName: "Cemento",
          approvalStatus: "pendiente",
        }),
      ]
    );
    expect(getProjectAdminsSpy).toHaveBeenCalledWith(
      "administrador_proyecto",
      1
    );
    expect(getAdminCentralUsersSpy).toHaveBeenCalledWith(
      "administracion_central"
    );
    expect(createNotificationSpy).toHaveBeenCalled();

    createMaterialRequestSpy.mockRestore();
    getProjectAdminsSpy.mockRestore();
    getAdminCentralUsersSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Project Administrator can review request items and release the request to bodega", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 55,
          requestNumber: "REQ-2026-0055",
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          status: "pendiente_aprobar",
          approvalStatus: "pendiente",
        },
        items: [
          {
            id: 201,
            itemName: "Cemento",
            approvalStatus: "pendiente",
            assignedFlow: null,
            sapItemCode: null,
            deliveredQuantity: "0.00",
            dispatchedQuantity: "0.00",
          },
        ],
      } as any);
    const reviewMaterialRequestItemsSpy = vi
      .spyOn(db, "reviewMaterialRequestItems")
      .mockResolvedValue({
        pendingCount: 0,
        approvedCount: 1,
        rejectedCount: 0,
        requestStatus: "en_espera",
        approvalStatus: "aprobada",
        workflowStage: "bodega_proyecto",
      } as any);
    const getUsersByBuildreqRoleSpy = vi
      .spyOn(db, "getUsersByBuildreqRole")
      .mockResolvedValue([{ id: 3 }] as any);
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    await expect(
      caller.materialRequests.reviewItems({
        requestId: 55,
        itemIds: [201],
        decision: "aprobada",
      })
    ).resolves.toEqual({
      pendingCount: 0,
      approvedCount: 1,
      rejectedCount: 0,
      requestStatus: "en_espera",
      approvalStatus: "aprobada",
      workflowStage: "bodega_proyecto",
    });

    expect(reviewMaterialRequestItemsSpy).toHaveBeenCalledWith({
      requestId: 55,
      itemIds: [201],
      approvalStatus: "aprobada",
      approvedById: 5,
      rejectionReason: undefined,
    });
    expect(getUsersByBuildreqRoleSpy).toHaveBeenCalledWith(
      "jefe_bodega_central"
    );
    expect(createNotificationSpy).toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    reviewMaterialRequestItemsSpy.mockRestore();
    getUsersByBuildreqRoleSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Admin Central can review request items and release the request to bodega", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 56,
          requestNumber: "REQ-2026-0056",
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          status: "pendiente_aprobar",
          approvalStatus: "pendiente",
        },
        items: [
          {
            id: 202,
            itemName: "Arena",
            approvalStatus: "pendiente",
            assignedFlow: null,
            sapItemCode: null,
            deliveredQuantity: "0.00",
            dispatchedQuantity: "0.00",
          },
        ],
      } as any);
    const reviewMaterialRequestItemsSpy = vi
      .spyOn(db, "reviewMaterialRequestItems")
      .mockResolvedValue({
        pendingCount: 0,
        approvedCount: 1,
        rejectedCount: 0,
        requestStatus: "en_espera",
        approvalStatus: "aprobada",
        workflowStage: "bodega_proyecto",
      } as any);
    const getUsersByBuildreqRoleSpy = vi
      .spyOn(db, "getUsersByBuildreqRole")
      .mockResolvedValue([{ id: 3 }] as any);
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    await expect(
      caller.materialRequests.reviewItems({
        requestId: 56,
        itemIds: [202],
        decision: "aprobada",
      })
    ).resolves.toEqual({
      pendingCount: 0,
      approvedCount: 1,
      rejectedCount: 0,
      requestStatus: "en_espera",
      approvalStatus: "aprobada",
      workflowStage: "bodega_proyecto",
    });

    expect(reviewMaterialRequestItemsSpy).toHaveBeenCalledWith({
      requestId: 56,
      itemIds: [202],
      approvalStatus: "aprobada",
      approvedById: 4,
      rejectionReason: undefined,
    });
    expect(getUsersByBuildreqRoleSpy).toHaveBeenCalledWith(
      "jefe_bodega_central"
    );
    expect(createNotificationSpy).toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    reviewMaterialRequestItemsSpy.mockRestore();
    getUsersByBuildreqRoleSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Jefe de Bodega can review request items and release the request to processing", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 58,
          requestNumber: "REQ-2026-0058",
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          status: "pendiente_aprobar",
          approvalStatus: "pendiente",
        },
        items: [
          {
            id: 203,
            itemName: "Gasolina",
            approvalStatus: "pendiente",
            assignedFlow: null,
            sapItemCode: null,
            deliveredQuantity: "0.00",
            dispatchedQuantity: "0.00",
          },
        ],
      } as any);
    const reviewMaterialRequestItemsSpy = vi
      .spyOn(db, "reviewMaterialRequestItems")
      .mockResolvedValue({
        pendingCount: 0,
        approvedCount: 1,
        rejectedCount: 0,
        requestStatus: "en_espera",
        approvalStatus: "aprobada",
        workflowStage: "bodega_proyecto",
      } as any);
    const getUsersByBuildreqRoleSpy = vi
      .spyOn(db, "getUsersByBuildreqRole")
      .mockResolvedValue([{ id: 3 }] as any);
    const getUsersByBuildreqRoleAndProjectSpy = vi
      .spyOn(db, "getUsersByBuildreqRoleAndProject")
      .mockResolvedValue([] as any);
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    await expect(
      caller.materialRequests.reviewItems({
        requestId: 58,
        itemIds: [203],
        decision: "aprobada",
      })
    ).resolves.toEqual({
      pendingCount: 0,
      approvedCount: 1,
      rejectedCount: 0,
      requestStatus: "en_espera",
      approvalStatus: "aprobada",
      workflowStage: "bodega_proyecto",
    });

    expect(reviewMaterialRequestItemsSpy).toHaveBeenCalledWith({
      requestId: 58,
      itemIds: [203],
      approvalStatus: "aprobada",
      approvedById: 3,
      rejectionReason: undefined,
    });

    getMaterialRequestByIdSpy.mockRestore();
    reviewMaterialRequestItemsSpy.mockRestore();
    getUsersByBuildreqRoleSpy.mockRestore();
    getUsersByBuildreqRoleAndProjectSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can approve and reject request items in their assigned project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValueOnce({
        request: {
          id: 59,
          requestNumber: "REQ-2026-0059",
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          status: "pendiente_aprobar",
          approvalStatus: "pendiente",
        },
        items: [
          {
            id: 204,
            itemName: "Bloque",
            approvalStatus: "pendiente",
            assignedFlow: null,
            sapItemCode: null,
            deliveredQuantity: "0.00",
            dispatchedQuantity: "0.00",
          },
        ],
      } as any)
      .mockResolvedValueOnce({
        request: {
          id: 60,
          requestNumber: "REQ-2026-0060",
          requestedById: 2,
          projectId: 1,
          requestType: "bienes",
          status: "pendiente_aprobar",
          approvalStatus: "pendiente",
        },
        items: [
          {
            id: 205,
            itemName: "Varilla",
            approvalStatus: "pendiente",
            assignedFlow: null,
            sapItemCode: null,
            deliveredQuantity: "0.00",
            dispatchedQuantity: "0.00",
          },
        ],
      } as any);
    const reviewMaterialRequestItemsSpy = vi
      .spyOn(db, "reviewMaterialRequestItems")
      .mockResolvedValueOnce({
        pendingCount: 0,
        approvedCount: 1,
        rejectedCount: 0,
        requestStatus: "en_espera",
        approvalStatus: "aprobada",
        workflowStage: "bodega_proyecto",
      } as any)
      .mockResolvedValueOnce({
        pendingCount: 0,
        approvedCount: 0,
        rejectedCount: 1,
        requestStatus: "cerrada",
        approvalStatus: "rechazada",
        workflowStage: "administrador_proyecto",
      } as any);
    const getUsersByBuildreqRoleSpy = vi
      .spyOn(db, "getUsersByBuildreqRole")
      .mockResolvedValue([{ id: 3 }] as any);
    const getUsersByBuildreqRoleAndProjectSpy = vi
      .spyOn(db, "getUsersByBuildreqRoleAndProject")
      .mockResolvedValue([{ id: 6 }] as any);
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    await expect(
      caller.materialRequests.reviewItems({
        requestId: 59,
        itemIds: [204],
        decision: "aprobada",
      })
    ).resolves.toEqual({
      pendingCount: 0,
      approvedCount: 1,
      rejectedCount: 0,
      requestStatus: "en_espera",
      approvalStatus: "aprobada",
      workflowStage: "bodega_proyecto",
    });

    await expect(
      caller.materialRequests.reviewItems({
        requestId: 60,
        itemIds: [205],
        decision: "rechazada",
        reason: "No aplica",
      })
    ).resolves.toEqual({
      pendingCount: 0,
      approvedCount: 0,
      rejectedCount: 1,
      requestStatus: "cerrada",
      approvalStatus: "rechazada",
      workflowStage: "administrador_proyecto",
    });

    expect(reviewMaterialRequestItemsSpy).toHaveBeenNthCalledWith(1, {
      requestId: 59,
      itemIds: [204],
      approvalStatus: "aprobada",
      approvedById: 6,
      rejectionReason: undefined,
    });
    expect(reviewMaterialRequestItemsSpy).toHaveBeenNthCalledWith(2, {
      requestId: 60,
      itemIds: [205],
      approvalStatus: "rechazada",
      approvedById: 6,
      rejectionReason: "No aplica",
    });
    expect(createNotificationSpy).toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    reviewMaterialRequestItemsSpy.mockRestore();
    getUsersByBuildreqRoleSpy.mockRestore();
    getUsersByBuildreqRoleAndProjectSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Admin Central can approve service requests", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 57,
          requestNumber: "REQ-2026-0057",
          requestedById: 2,
          projectId: 1,
          requestType: "servicios",
          status: "pendiente_aprobar",
        },
        items: [],
      } as any);
    const approveMaterialRequestSpy = vi
      .spyOn(db, "approveMaterialRequest")
      .mockResolvedValue({ success: true });
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    await expect(caller.materialRequests.approve({ id: 57 })).resolves.toEqual({
      success: true,
    });

    expect(approveMaterialRequestSpy).toHaveBeenCalledWith(57, 4);
    expect(createNotificationSpy).toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    approveMaterialRequestSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can approve and reject service requests in their assigned project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValueOnce({
        request: {
          id: 61,
          requestNumber: "REQ-2026-0061",
          requestedById: 2,
          projectId: 1,
          requestType: "servicios",
          status: "pendiente_aprobar",
        },
        items: [],
      } as any)
      .mockResolvedValueOnce({
        request: {
          id: 62,
          requestNumber: "REQ-2026-0062",
          requestedById: 2,
          projectId: 1,
          requestType: "servicios",
          status: "pendiente_aprobar",
        },
        items: [],
      } as any);
    const approveMaterialRequestSpy = vi
      .spyOn(db, "approveMaterialRequest")
      .mockResolvedValue({ success: true });
    const rejectMaterialRequestSpy = vi
      .spyOn(db, "rejectMaterialRequest")
      .mockResolvedValue({ success: true });
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    await expect(caller.materialRequests.approve({ id: 61 })).resolves.toEqual({
      success: true,
    });
    await expect(
      caller.materialRequests.reject({ id: 62, reason: "No aplica" })
    ).resolves.toEqual({
      success: true,
    });

    expect(approveMaterialRequestSpy).toHaveBeenCalledWith(61, 6);
    expect(rejectMaterialRequestSpy).toHaveBeenCalledWith(62, 6, "No aplica");
    expect(createNotificationSpy).toHaveBeenCalled();

    getMaterialRequestByIdSpy.mockRestore();
    approveMaterialRequestSpy.mockRestore();
    rejectMaterialRequestSpy.mockRestore();
    createNotificationSpy.mockRestore();
  });

  it("blocks SAP translation while a goods request is pending item authorization", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 201,
        requestId: 55,
        approvalStatus: "pendiente",
      } as any);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 55,
          requestType: "bienes",
          approvalStatus: "pendiente",
        },
      } as any);

    await expect(
      caller.requestItems.translateToSap({
        id: 201,
        sapItemCode: "05050200058",
      })
    ).rejects.toThrow(
      "pendiente de autorización del Administrador del Proyecto, Administración Central, Jefe de Bodega o Bodeguero de Proyecto"
    );

    getRequestItemByIdSpy.mockRestore();
    getMaterialRequestByIdSpy.mockRestore();
  });

  it("requires a rejection note when rejecting request items", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.materialRequests.reviewItems({
        requestId: 55,
        itemIds: [201],
        decision: "rechazada",
      })
    ).rejects.toThrow("Escriba un motivo de rechazo de al menos 5 caracteres");
  });
});

// ============================================================
// Tests: Supply Flow type validations
// ============================================================
describe("BuildReq - Supply Flow Validations", () => {
  it("Validates payment method for direct purchase", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.supplyFlows.createDirectPurchase({
        requestId: 1,
        paymentMethod: "invalid" as any,
      })
    ).rejects.toThrow();

    await expect(
      caller.supplyFlows.createDirectPurchase({
        requestId: 1,
        requestItemId: 1,
        paymentMethod: "caja_chica" as any,
      })
    ).rejects.toThrow();
  });

  it("Validates purchase type for purchase request", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.supplyFlows.createPurchaseRequest({
        requestId: 1,
        purchaseType: "invalid" as any,
      })
    ).rejects.toThrow();
  });

  it("Validates flow type enum in assignFlow", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.materialRequests.assignFlow({
        requestId: 1,
        flowType: "invalid_flow" as any,
      })
    ).rejects.toThrow();
  });
});

// ============================================================
// Tests: Invitation System
// ============================================================
describe("BuildReq - Invitation System", () => {
  it("Non-admin users cannot create invitations", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.invitations.create({
        email: "nuevo@empresa.com",
        name: "Nuevo Usuario",
        buildreqRole: "ingeniero_residente",
        assignedProjectId: 1,
        origin: "https://buildreq.example.com",
      })
    ).rejects.toThrow();
  });

  it("Non-admin users cannot list invitations", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(caller.invitations.list()).rejects.toThrow();
  });

  it("Non-admin users cannot cancel invitations", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.invitations.cancel({ invitationId: 1 })
    ).rejects.toThrow();
  });

  it("Admin can create invitation with valid data", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);

    // This should not throw validation errors (it may throw DB error in test env)
    try {
      const result = await caller.invitations.create({
        email: "test-invite@empresa.com",
        name: "Invitado Test",
        buildreqRole: "jefe_bodega_central",
        origin: "https://buildreq.example.com",
      });
      expect(result).toHaveProperty("token");
      expect(result).toHaveProperty("emailData");
      expect(result.emailData.to).toBe("test-invite@empresa.com");
      expect(result.emailData.subject).toContain("Jefe de Bodega Central");
    } catch (e: any) {
      // DB not available in test env is acceptable
      if (
        !e.message?.includes("DB not available") &&
        !e.message?.includes("database")
      ) {
        throw e;
      }
    }
  });

  it("Admin can create invitation for Contable without a project", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);
    const createInvitationSpy = vi
      .spyOn(db, "createInvitation")
      .mockResolvedValue({ id: 77 } as any);

    await expect(
      caller.invitations.create({
        email: "contable@empresa.com",
        name: "Contable Invitado",
        buildreqRole: "contable",
        origin: "https://buildreq.example.com",
      })
    ).resolves.toMatchObject({
      id: 77,
      emailData: {
        to: "contable@empresa.com",
      },
    });
    expect(createInvitationSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        buildreqRole: "contable",
        assignedProjectId: null,
      })
    );

    createInvitationSpy.mockRestore();
  });

  it("Admin can create invitation for Superintendente with assigned projects", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);
    const createInvitationSpy = vi
      .spyOn(db, "createInvitation")
      .mockResolvedValue({ id: 78 } as any);
    const getProjectByIdSpy = vi.spyOn(db, "getProjectById").mockImplementation(
      async (projectId: number) =>
        ({
          id: projectId,
          code: `00${projectId}`,
          name: `Proyecto ${projectId}`,
        }) as any
    );

    await expect(
      caller.invitations.create({
        email: "super@empresa.com",
        name: "Super Intendente",
        buildreqRole: "superintendente",
        assignedProjectIds: [1, 2],
        origin: "https://buildreq.example.com",
      })
    ).resolves.toMatchObject({
      id: 78,
      emailData: {
        to: "super@empresa.com",
      },
    });
    expect(createInvitationSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        buildreqRole: "superintendente",
        assignedProjectId: 1,
        assignedProjectIds: [1, 2],
      })
    );

    createInvitationSpy.mockRestore();
    getProjectByIdSpy.mockRestore();
  });

  it("Admin cannot create Superintendente invitation without projects", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);
    const createInvitationSpy = vi.spyOn(db, "createInvitation");

    await expect(
      caller.invitations.create({
        email: "super@empresa.com",
        name: "Super Intendente",
        buildreqRole: "superintendente",
        origin: "https://buildreq.example.com",
      })
    ).rejects.toThrow("Debe asignar al menos un proyecto a este rol.");
    expect(createInvitationSpy).not.toHaveBeenCalled();

    createInvitationSpy.mockRestore();
  });

  it.each(["superintendente_aprobador", "gerente"] as const)(
    "Admin can invite %s with multiple projects and cannot omit them",
    async buildreqRole => {
      const { ctx } = createUserContext({ role: "admin" });
      const caller = appRouter.createCaller(ctx);
      const createInvitationSpy = vi
        .spyOn(db, "createInvitation")
        .mockResolvedValue({ id: 79 } as any);
      const getProjectByIdSpy = vi
        .spyOn(db, "getProjectById")
        .mockImplementation(
          async (projectId: number) =>
            ({
              id: projectId,
              code: `00${projectId}`,
              name: `Proyecto ${projectId}`,
            }) as any
        );

      await expect(
        caller.invitations.create({
          email: `${buildreqRole}@empresa.com`,
          name: `Invitado ${buildreqRole}`,
          buildreqRole,
          assignedProjectIds: [1, 2],
          origin: "https://buildreq.example.com",
        })
      ).resolves.toMatchObject({ id: 79 });
      expect(createInvitationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          buildreqRole,
          assignedProjectId: 1,
          assignedProjectIds: [1, 2],
        })
      );

      await expect(
        caller.invitations.create({
          email: `sin-proyecto-${buildreqRole}@empresa.com`,
          name: `Invitado ${buildreqRole}`,
          buildreqRole,
          origin: "https://buildreq.example.com",
        })
      ).rejects.toThrow("Debe asignar al menos un proyecto a este rol.");
      expect(createInvitationSpy).toHaveBeenCalledTimes(1);

      createInvitationSpy.mockRestore();
      getProjectByIdSpy.mockRestore();
    }
  );

  it("Validates email format in invitation", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.invitations.create({
        email: "not-an-email",
        name: "Test",
        buildreqRole: "ingeniero_residente",
        origin: "https://buildreq.example.com",
      })
    ).rejects.toThrow();
  });

  it("Validates name is required in invitation", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.invitations.create({
        email: "valid@email.com",
        name: "",
        buildreqRole: "ingeniero_residente",
        origin: "https://buildreq.example.com",
      })
    ).rejects.toThrow();
  });
});

// ============================================================
// Tests: User Management
// ============================================================
describe("BuildReq - User Management", () => {
  it("Administracion Central can list users", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const users = [
      {
        id: 2,
        openId: "user-002",
        email: "usuario@buildreq.com",
        name: "Usuario Test",
        role: "user",
        buildreqRole: "ingeniero_residente",
      },
    ];
    const listUsersSpy = vi
      .spyOn(db, "listUsers")
      .mockResolvedValue(users as any);

    await expect(caller.userManagement.list()).resolves.toEqual(users);
    expect(listUsersSpy).toHaveBeenCalled();

    listUsersSpy.mockRestore();
  });

  it("Project Administrators cannot access user management", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const listUsersSpy = vi.spyOn(db, "listUsers");
    const getUserByEmailSpy = vi.spyOn(db, "getUserByEmail");

    await expect(caller.userManagement.list()).rejects.toThrow(
      "No tiene permisos para gestionar usuarios."
    );
    await expect(
      caller.userManagement.createDirect({
        name: "Usuario Proyecto",
        email: "proyecto@buildreq.com",
        password: "12345678",
        buildreqRole: "ingeniero_residente",
        assignedProjectIds: [1],
      })
    ).rejects.toThrow("No tiene permisos para gestionar usuarios.");

    expect(listUsersSpy).not.toHaveBeenCalled();
    expect(getUserByEmailSpy).not.toHaveBeenCalled();

    listUsersSpy.mockRestore();
    getUserByEmailSpy.mockRestore();
  });

  it("Administracion Central can reset user passwords", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const updateUserById = vi.fn().mockResolvedValue({ error: null });
    const getSupabaseAdminClientSpy = vi
      .spyOn(supabaseAdmin, "getSupabaseAdminClient")
      .mockReturnValue({
        auth: {
          admin: {
            updateUserById,
          },
        },
      } as any);
    const getUserByIdSpy = vi.spyOn(db, "getUserById").mockResolvedValue({
      id: 2,
      openId: "auth-user-002",
      email: "usuario@buildreq.com",
      name: "Usuario Test",
    } as any);
    const updatePasswordChangeSpy = vi
      .spyOn(db, "updateUserPasswordChangeRequirement")
      .mockResolvedValue({ success: true } as any);

    await expect(
      caller.userManagement.resetPasswordAdmin({
        userId: 2,
        password: "12345678",
      })
    ).resolves.toEqual({ success: true });

    expect(updateUserById).toHaveBeenCalledWith("auth-user-002", {
      password: "12345678",
    });
    expect(updatePasswordChangeSpy).toHaveBeenCalledWith(2, true);

    getSupabaseAdminClientSpy.mockRestore();
    getUserByIdSpy.mockRestore();
    updatePasswordChangeSpy.mockRestore();
  });

  it("Administracion Central cannot assign roles", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const updateUserRoleSpy = vi.spyOn(db, "updateUserRole");

    await expect(
      caller.userManagement.updateRole({
        userId: 2,
        buildreqRole: "contable",
      })
    ).rejects.toThrow();

    expect(updateUserRoleSpy).not.toHaveBeenCalled();
    updateUserRoleSpy.mockRestore();
  });

  it("Admin can assign Project Administrator with explicit projects", async () => {
    const { ctx } = createUserContext({
      role: "admin",
      assignedProjectId: null,
    });
    const caller = appRouter.createCaller(ctx);
    const updateUserRoleSpy = vi
      .spyOn(db, "updateUserRole")
      .mockResolvedValue({ success: true });

    await expect(
      caller.userManagement.updateRole({
        userId: 2,
        buildreqRole: "administrador_proyecto",
        assignedProjectIds: [1, 2],
      })
    ).resolves.toEqual({ success: true });

    expect(updateUserRoleSpy).toHaveBeenCalledWith(
      2,
      "administrador_proyecto",
      1,
      [1, 2]
    );

    updateUserRoleSpy.mockRestore();
  });

  it("Admin cannot assign required project roles without a project", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);
    const updateUserRoleSpy = vi.spyOn(db, "updateUserRole");

    await expect(
      caller.userManagement.updateRole({
        userId: 2,
        buildreqRole: "ingeniero_residente",
        assignedProjectId: null,
      })
    ).rejects.toThrow("Debe asignar al menos un proyecto a este rol.");

    expect(updateUserRoleSpy).not.toHaveBeenCalled();
    updateUserRoleSpy.mockRestore();
  });

  it.each(["superintendente_aprobador", "gerente"] as const)(
    "Admin can assign %s to multiple projects and cannot omit them",
    async buildreqRole => {
      const { ctx } = createUserContext({ role: "admin" });
      const caller = appRouter.createCaller(ctx);
      const updateUserRoleSpy = vi
        .spyOn(db, "updateUserRole")
        .mockResolvedValue({ success: true });

      await expect(
        caller.userManagement.updateRole({
          userId: 2,
          buildreqRole,
          assignedProjectIds: [1, 2],
        })
      ).resolves.toEqual({ success: true });
      expect(updateUserRoleSpy).toHaveBeenCalledWith(
        2,
        buildreqRole,
        1,
        [1, 2]
      );

      await expect(
        caller.userManagement.updateRole({
          userId: 2,
          buildreqRole,
          assignedProjectIds: [],
        })
      ).rejects.toThrow("Debe asignar al menos un proyecto a este rol.");
      expect(updateUserRoleSpy).toHaveBeenCalledTimes(1);

      updateUserRoleSpy.mockRestore();
    }
  );

  it("Admin can assign Contable without a project", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);
    const updateUserRoleSpy = vi
      .spyOn(db, "updateUserRole")
      .mockResolvedValue({ success: true });

    await expect(
      caller.userManagement.updateRole({
        userId: 8,
        buildreqRole: "contable",
        assignedProjectId: null,
      })
    ).resolves.toEqual({ success: true });

    expect(updateUserRoleSpy).toHaveBeenCalledWith(8, "contable", null, []);

    updateUserRoleSpy.mockRestore();
  });

  it("Admin can assign Superintendente with multiple projects", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);
    const updateUserRoleSpy = vi
      .spyOn(db, "updateUserRole")
      .mockResolvedValue({ success: true });

    await expect(
      caller.userManagement.updateRole({
        userId: 9,
        buildreqRole: "superintendente",
        assignedProjectIds: [1, 2],
      })
    ).resolves.toEqual({ success: true });

    expect(updateUserRoleSpy).toHaveBeenCalledWith(
      9,
      "superintendente",
      1,
      [1, 2]
    );

    updateUserRoleSpy.mockRestore();
  });

  it("Admin cannot assign Superintendente without projects", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);
    const updateUserRoleSpy = vi.spyOn(db, "updateUserRole");

    await expect(
      caller.userManagement.updateRole({
        userId: 9,
        buildreqRole: "superintendente",
      })
    ).rejects.toThrow("Debe asignar al menos un proyecto a este rol.");
    expect(updateUserRoleSpy).not.toHaveBeenCalled();

    updateUserRoleSpy.mockRestore();
  });

  it("plans automatic warehouse access for Project Administrators", () => {
    expect(
      db.calculateProjectScopedWarehouseAssignmentChanges({
        buildreqRole: "administrador_proyecto",
        projectWarehouseIds: [101, 102, 101],
        existingAssignments: [],
      })
    ).toEqual({
      warehouseIdsToInsert: [101, 102],
      assignmentIdsToDelete: [],
    });
  });

  it("removes only stale automatic warehouse access when project scope changes", () => {
    expect(
      db.calculateProjectScopedWarehouseAssignmentChanges({
        buildreqRole: "administrador_proyecto",
        projectWarehouseIds: [102, 103],
        existingAssignments: [
          {
            id: 1,
            warehouseId: 101,
            assignmentSource: "project_scope",
            isResponsible: false,
          },
          {
            id: 2,
            warehouseId: 102,
            assignmentSource: "project_scope",
            isResponsible: false,
          },
        ],
      })
    ).toEqual({
      warehouseIdsToInsert: [103],
      assignmentIdsToDelete: [1],
    });
  });

  it("preserves manual and responsible warehouse access during automatic sync", () => {
    expect(
      db.calculateProjectScopedWarehouseAssignmentChanges({
        buildreqRole: "administrador_proyecto",
        projectWarehouseIds: [],
        existingAssignments: [
          {
            id: 1,
            warehouseId: 101,
            assignmentSource: "manual",
            isResponsible: false,
          },
          {
            id: 2,
            warehouseId: 102,
            assignmentSource: "project_scope",
            isResponsible: true,
          },
          {
            id: 3,
            warehouseId: 103,
            assignmentSource: "project_scope",
            isResponsible: false,
          },
        ],
      })
    ).toEqual({
      warehouseIdsToInsert: [],
      assignmentIdsToDelete: [3],
    });
  });

  it("plans automatic warehouse access for Project Warehouse users", () => {
    expect(
      db.calculateProjectScopedWarehouseAssignmentChanges({
        buildreqRole: "bodeguero_proyecto",
        projectWarehouseIds: [201],
        existingAssignments: [],
      })
    ).toEqual({
      warehouseIdsToInsert: [201],
      assignmentIdsToDelete: [],
    });
  });

  it("does not create automatic warehouse access for other project roles", () => {
    for (const buildreqRole of [
      "ingeniero_residente",
      "superintendente",
      "contable",
    ]) {
      expect(
        db.calculateProjectScopedWarehouseAssignmentChanges({
          buildreqRole,
          projectWarehouseIds: [301],
          existingAssignments: [],
        })
      ).toEqual({
        warehouseIdsToInsert: [],
        assignmentIdsToDelete: [],
      });
    }
  });
});

describe("BuildReq - Procurement approval settings", () => {
  const savedSettings = {
    purchaseRequestApprovalsEnabled: true,
    purchaseOrderApprovalsEnabled: true,
    purchaseOrderApprovalMinimumHnl: 175_000,
    purchaseOrderApprovalMinimumUsd: 7_500,
    updatedAt: new Date("2026-07-22T12:00:00Z"),
  };

  it("lets an admin save only the purchase order switch and amounts", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);
    const updateSpy = vi
      .spyOn(db, "updatePurchaseOrderApprovalSettings")
      .mockResolvedValue(savedSettings);

    await expect(
      caller.systemSettings.updatePurchaseOrderApprovals({
        purchaseOrderApprovalsEnabled: true,
        purchaseOrderApprovalMinimumHnl: 175_000,
        purchaseOrderApprovalMinimumUsd: 7_500,
      })
    ).resolves.toEqual(savedSettings);
    expect(updateSpy).toHaveBeenCalledWith({
      purchaseOrderApprovalsEnabled: true,
      purchaseOrderApprovalMinimumHnl: 175_000,
      purchaseOrderApprovalMinimumUsd: 7_500,
      actor: ctx.user,
    });

    updateSpy.mockRestore();
  });

  it("rejects negative amounts and values with more than two decimals", async () => {
    const caller = appRouter.createCaller(
      createUserContext({ role: "admin" }).ctx
    );
    const updateSpy = vi.spyOn(db, "updatePurchaseOrderApprovalSettings");

    await expect(
      caller.systemSettings.updatePurchaseOrderApprovals({
        purchaseOrderApprovalsEnabled: true,
        purchaseOrderApprovalMinimumHnl: -1,
        purchaseOrderApprovalMinimumUsd: 10_000,
      })
    ).rejects.toThrow();
    await expect(
      caller.systemSettings.updatePurchaseOrderApprovals({
        purchaseOrderApprovalsEnabled: true,
        purchaseOrderApprovalMinimumHnl: 250_000.001,
        purchaseOrderApprovalMinimumUsd: 10_000,
      })
    ).rejects.toThrow("máximo dos decimales");
    expect(updateSpy).not.toHaveBeenCalled();

    updateSpy.mockRestore();
  });

  it("denies purchase order configuration changes to non-admin users", async () => {
    const caller = appRouter.createCaller(createAdminCentralContext().ctx);
    const updateSpy = vi.spyOn(db, "updatePurchaseOrderApprovalSettings");

    await expect(
      caller.systemSettings.updatePurchaseOrderApprovals({
        purchaseOrderApprovalsEnabled: false,
        purchaseOrderApprovalMinimumHnl: 250_000,
        purchaseOrderApprovalMinimumUsd: 10_000,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(updateSpy).not.toHaveBeenCalled();

    updateSpy.mockRestore();
  });

  it("keeps purchase request approval updates on their own mutation", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);
    const updateRequestSpy = vi
      .spyOn(db, "updatePurchaseRequestApprovalSettings")
      .mockResolvedValue({
        ...savedSettings,
        purchaseRequestApprovalsEnabled: false,
      });
    const updateOrderSpy = vi.spyOn(db, "updatePurchaseOrderApprovalSettings");

    await caller.systemSettings.updatePurchaseRequestApprovals({
      purchaseRequestApprovalsEnabled: false,
    });
    expect(updateRequestSpy).toHaveBeenCalledWith({
      purchaseRequestApprovalsEnabled: false,
      updatedByUserId: ctx.user!.id,
    });
    expect(updateOrderSpy).not.toHaveBeenCalled();

    updateRequestSpy.mockRestore();
    updateOrderSpy.mockRestore();
  });
});

// ============================================================
// Tests: Purchase Requests
// ============================================================
describe("BuildReq - Purchase Requests", () => {
  it.each(["superintendente_aprobador", "gerente"] as const)(
    "%s only lists purchase requests pending approval",
    async buildreqRole => {
      const { ctx } = createProcurementApproverContext(buildreqRole);
      const caller = appRouter.createCaller(ctx);
      const pendingDetail = {
        purchaseRequest: {
          id: 33,
          projectId: 1,
          status: "en_revision",
          approvalStatus: "pendiente",
        },
        items: [],
      } as any;
      const approvedDetail = {
        purchaseRequest: {
          id: 34,
          projectId: 1,
          status: "aprobada",
          approvalStatus: "aprobada",
        },
        items: [],
      } as any;
      const listPurchaseRequestsSpy = vi
        .spyOn(db, "listPurchaseRequests")
        .mockResolvedValue([pendingDetail, approvedDetail]);

      await expect(
        caller.purchaseRequests.list({ status: "aprobada" })
      ).resolves.toEqual([pendingDetail]);
      expect(listPurchaseRequestsSpy).toHaveBeenCalledWith({
        projectIds: [1],
        status: "en_revision",
      });

      listPurchaseRequestsSpy.mockRestore();
    }
  );

  it.each(["superintendente_aprobador", "gerente"] as const)(
    "%s cannot open a purchase request that is no longer pending approval",
    async buildreqRole => {
      const { ctx } = createProcurementApproverContext(buildreqRole);
      const caller = appRouter.createCaller(ctx);
      const getPurchaseRequestByIdSpy = vi
        .spyOn(db, "getPurchaseRequestById")
        .mockResolvedValue({
          purchaseRequest: {
            id: 34,
            projectId: 1,
            status: "aprobada",
            approvalStatus: "aprobada",
          },
          items: [],
        } as any);

      await expect(
        caller.purchaseRequests.getById({ id: 34 })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message:
          "Los aprobadores solo pueden consultar solicitudes pendientes de aprobación",
      });

      getPurchaseRequestByIdSpy.mockRestore();
    }
  );

  it.each(["superintendente_aprobador", "gerente"] as const)(
    "%s can correct item quantities while approval is pending",
    async buildreqRole => {
      const previousSettings = getRuntimeProcurementApprovalSettings();
      const enabledAt = new Date(
        Math.max(
          Date.now(),
          previousSettings.updatedAt
            ? new Date(previousSettings.updatedAt).getTime()
            : 0
        ) + 1
      );
      setRuntimeProcurementApprovalSettings({
        ...previousSettings,
        purchaseRequestApprovalsEnabled: true,
        updatedAt: enabledAt,
      });

      const { ctx } = createProcurementApproverContext(buildreqRole);
      const caller = appRouter.createCaller(ctx);
      const getPurchaseRequestByIdSpy = vi
        .spyOn(db, "getPurchaseRequestById")
        .mockResolvedValue({
          purchaseRequest: {
            id: 33,
            projectId: 1,
            status: "en_revision",
            approvalStatus: "pendiente",
          },
          items: [{ id: 501, quantity: "27.00" }],
        } as any);
      const updateQuantitiesSpy = vi
        .spyOn(db, "updatePendingPurchaseRequestQuantities")
        .mockResolvedValue({ success: true, updatedItemCount: 1 });

      try {
        await expect(
          caller.purchaseRequests.updatePendingQuantities({
            id: 33,
            items: [{ id: 501, quantity: "25.00" }],
          })
        ).resolves.toEqual({ success: true, updatedItemCount: 1 });
        expect(updateQuantitiesSpy).toHaveBeenCalledWith({
          id: 33,
          items: [{ id: 501, quantity: "25.00" }],
          actor: ctx.user,
        });
      } finally {
        getPurchaseRequestByIdSpy.mockRestore();
        updateQuantitiesSpy.mockRestore();
        setRuntimeProcurementApprovalSettings({
          ...previousSettings,
          updatedAt: new Date(enabledAt.getTime() + 1),
        });
      }
    }
  );

  it("does not allow non-approver roles to correct pending quantities", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi.spyOn(db, "getPurchaseRequestById");
    const updateQuantitiesSpy = vi.spyOn(
      db,
      "updatePendingPurchaseRequestQuantities"
    );

    await expect(
      caller.purchaseRequests.updatePendingQuantities({
        id: 33,
        items: [{ id: 501, quantity: "25.00" }],
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        "Solo los administradores y roles aprobadores pueden corregir cantidades",
    });
    expect(getPurchaseRequestByIdSpy).not.toHaveBeenCalled();
    expect(updateQuantitiesSpy).not.toHaveBeenCalled();

    getPurchaseRequestByIdSpy.mockRestore();
    updateQuantitiesSpy.mockRestore();
  });

  it("sends the approver item selection with the purchase request decision", async () => {
    const previousSettings = getRuntimeProcurementApprovalSettings();
    const enabledAt = new Date(
      Math.max(
        Date.now(),
        previousSettings.updatedAt
          ? new Date(previousSettings.updatedAt).getTime()
          : 0
      ) + 1
    );
    setRuntimeProcurementApprovalSettings({
      ...previousSettings,
      purchaseRequestApprovalsEnabled: true,
      updatedAt: enabledAt,
    });

    const { ctx } = createProcurementApproverContext("gerente");
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 33,
          projectId: 1,
          requestNumber: "SC-2026-0033",
          createdById: 4,
          status: "en_revision",
          approvalStatus: "pendiente",
        },
        items: [
          { id: 501, approvalStatus: "pendiente" },
          { id: 502, approvalStatus: "pendiente" },
        ],
      } as any);
    const reviewApprovalSpy = vi
      .spyOn(db, "reviewPurchaseRequestApproval")
      .mockResolvedValue({
        success: true,
        status: "aprobada",
        approvalStatus: "aprobada",
        approvedItemCount: 1,
        rejectedItemCount: 1,
        totalApprovedItemCount: 1,
        remainingRejectedItemCount: 1,
      } as any);
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    try {
      await expect(
        caller.purchaseRequests.reviewApproval({
          id: 33,
          decision: "approve",
          approvedItemIds: [501],
          comment: "El segundo ítem no está autorizado",
        })
      ).resolves.toMatchObject({
        approvedItemCount: 1,
        rejectedItemCount: 1,
      });
      expect(reviewApprovalSpy).toHaveBeenCalledWith({
        id: 33,
        decision: "approve",
        approvedItemIds: [501],
        comment: "El segundo ítem no está autorizado",
        actor: ctx.user,
      });
      expect(createNotificationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Solicitud de compra aprobada parcialmente",
          message: expect.stringContaining(
            "1 ítem(s) rechazado(s) para corrección"
          ),
        })
      );
    } finally {
      getPurchaseRequestByIdSpy.mockRestore();
      reviewApprovalSpy.mockRestore();
      createNotificationSpy.mockRestore();
      setRuntimeProcurementApprovalSettings({
        ...previousSettings,
        updatedAt: new Date(enabledAt.getTime() + 1),
      });
    }
  });

  it("lets a system admin approve a pending purchase request", async () => {
    const previousSettings = getRuntimeProcurementApprovalSettings();
    const enabledAt = new Date(
      Math.max(
        Date.now(),
        previousSettings.updatedAt
          ? new Date(previousSettings.updatedAt).getTime()
          : 0
      ) + 1
    );
    setRuntimeProcurementApprovalSettings({
      ...previousSettings,
      purchaseRequestApprovalsEnabled: true,
      updatedAt: enabledAt,
    });

    const { ctx } = createUserContext({
      email: "ed_barah@hotmail.com",
      role: "admin",
      buildreqRole: "administracion_central",
    });
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 33,
          projectId: 1,
          requestNumber: "SC-2026-0033",
          createdById: 4,
          status: "en_revision",
          approvalStatus: "pendiente",
        },
        items: [{ id: 501 }],
      } as any);
    const reviewApprovalSpy = vi
      .spyOn(db, "reviewPurchaseRequestApproval")
      .mockResolvedValue({
        success: true,
        status: "aprobada",
        approvalStatus: "aprobada",
        totalApprovedItemCount: 1,
        remainingRejectedItemCount: 0,
      } as any);
    const updateQuantitiesSpy = vi
      .spyOn(db, "updatePendingPurchaseRequestQuantities")
      .mockResolvedValue({ success: true, updatedItemCount: 1 });
    const createNotificationSpy = vi
      .spyOn(db, "createNotification")
      .mockResolvedValue({ id: 1 } as any);

    try {
      await expect(
        caller.purchaseRequests.updatePendingQuantities({
          id: 33,
          items: [{ id: 501, quantity: "25.00" }],
        })
      ).resolves.toEqual({ success: true, updatedItemCount: 1 });
      expect(updateQuantitiesSpy).toHaveBeenCalledWith({
        id: 33,
        items: [{ id: 501, quantity: "25.00" }],
        actor: ctx.user,
      });

      await expect(
        caller.purchaseRequests.reviewApproval({
          id: 33,
          decision: "approve",
          comment: "Compra revisada por administración",
        })
      ).resolves.toMatchObject({
        status: "aprobada",
        approvalStatus: "aprobada",
      });
      expect(reviewApprovalSpy).toHaveBeenCalledWith({
        id: 33,
        decision: "approve",
        comment: "Compra revisada por administración",
        actor: ctx.user,
      });
    } finally {
      getPurchaseRequestByIdSpy.mockRestore();
      reviewApprovalSpy.mockRestore();
      updateQuantitiesSpy.mockRestore();
      createNotificationSpy.mockRestore();
      setRuntimeProcurementApprovalSettings({
        ...previousSettings,
        updatedAt: new Date(enabledAt.getTime() + 1),
      });
    }
  });

  it("Bodeguero de Proyecto can view purchase requests and attach quotes but cannot edit them", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const detail = {
      purchaseRequest: {
        id: 33,
        projectId: 1,
        status: "pendiente",
        approvalStatus: null,
        purchaseType: "local",
      },
      items: [],
    } as any;
    const listPurchaseRequestsSpy = vi
      .spyOn(db, "listPurchaseRequests")
      .mockResolvedValue([] as any);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue(detail);
    const createPurchaseRequestSpy = vi.spyOn(db, "createPurchaseRequest");
    const updatePurchaseRequestSpy = vi
      .spyOn(db, "updatePurchaseRequest")
      .mockResolvedValue({
        ...detail.purchaseRequest,
        quoteAttachmentId: 10,
      } as any);
    const updateDraftPurchaseRequestSpy = vi
      .spyOn(db, "updateDraftPurchaseRequest")
      .mockResolvedValue({ success: true });

    await expect(caller.purchaseRequests.list()).resolves.toEqual([]);
    expect(listPurchaseRequestsSpy).toHaveBeenCalledWith({ projectIds: [1] });

    await expect(caller.purchaseRequests.getById({ id: 33 })).resolves.toEqual(
      detail
    );

    await expect(
      caller.purchaseRequests.create({
        projectId: 1,
        purchaseType: "local",
        items: [
          {
            itemName: "CEMENTO",
            quantity: "1.00",
            unitPrice: "0.00",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "No tiene permisos para crear solicitudes de compra",
    });

    await expect(
      caller.purchaseRequests.update({
        id: 33,
        notes: "Solo lectura",
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "No tiene permisos para editar solicitudes de compra",
    });

    expect(createPurchaseRequestSpy).not.toHaveBeenCalled();
    expect(updatePurchaseRequestSpy).not.toHaveBeenCalled();

    await expect(
      caller.purchaseRequests.attachQuote({ id: 33, attachmentId: 10 })
    ).resolves.toEqual(expect.anything());

    expect(updateDraftPurchaseRequestSpy).toHaveBeenCalledWith({
      id: 33,
      data: { quoteAttachmentId: 10 },
    });

    listPurchaseRequestsSpy.mockRestore();
    getPurchaseRequestByIdSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
    updatePurchaseRequestSpy.mockRestore();
    updateDraftPurchaseRequestSpy.mockRestore();
  });

  it.each([
    ["pending approval", "en_revision", "pendiente", true],
    ["approved", "aprobada", "aprobada", false],
  ] as const)(
    "handles quote attachment while the purchase request is %s",
    async (_label, status, approvalStatus, shouldAllow) => {
      const { ctx } = createProjectBodegueroContext();
      const caller = appRouter.createCaller(ctx);
      const getPurchaseRequestByIdSpy = vi
        .spyOn(db, "getPurchaseRequestById")
        .mockResolvedValue({
          purchaseRequest: {
            id: 33,
            projectId: 1,
            status,
            approvalStatus,
          },
          items: [],
        } as any);
      const updateDraftPurchaseRequestSpy = vi
        .spyOn(db, "updateDraftPurchaseRequest")
        .mockResolvedValue({ success: true } as any);

      const action = caller.purchaseRequests.attachQuote({
        id: 33,
        attachmentId: 10,
      });
      if (shouldAllow) {
        await expect(action).resolves.toEqual({ success: true });
        expect(updateDraftPurchaseRequestSpy).toHaveBeenCalledWith({
          id: 33,
          data: { quoteAttachmentId: 10 },
        });
      } else {
        await expect(action).rejects.toMatchObject({
          code: "BAD_REQUEST",
          message:
            "Solo se puede modificar o anular una solicitud de compra en borrador",
        });
        expect(updateDraftPurchaseRequestSpy).not.toHaveBeenCalled();
      }

      getPurchaseRequestByIdSpy.mockRestore();
      updateDraftPurchaseRequestSpy.mockRestore();
    }
  );

  it("corrects and resubmits only the rejected items of a partially approved purchase request", async () => {
    const previousSettings = getRuntimeProcurementApprovalSettings();
    const enabledAt = new Date(
      Math.max(
        Date.now(),
        previousSettings.updatedAt
          ? new Date(previousSettings.updatedAt).getTime()
          : 0
      ) + 1
    );
    setRuntimeProcurementApprovalSettings({
      ...previousSettings,
      purchaseRequestApprovalsEnabled: true,
      updatedAt: enabledAt,
    });

    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 33,
          projectId: 1,
          requestNumber: "SC-2026-0033",
          status: "convertida",
          approvalStatus: "aprobada",
        },
        approvalSummary: { isPartiallyApproved: true },
        items: [
          {
            id: 501,
            itemName: "LIMA PLANA",
            quantity: "10.00",
            approvalStatus: "rechazada",
            sourceProject: { id: 1 },
          },
          {
            id: 502,
            itemName: "MACHETE",
            quantity: "5.00",
            approvalStatus: "aprobada",
            sourceProject: { id: 1 },
          },
        ],
      } as any);
    const resubmitSpy = vi
      .spyOn(db, "resubmitRejectedPurchaseRequestItems")
      .mockResolvedValue({
        success: true,
        status: "en_revision",
        approvalStatus: "pendiente",
        resubmittedItemCount: 1,
      } as any);
    const approverUsersSpy = vi
      .spyOn(db, "getUsersByBuildreqRoleAndProject")
      .mockResolvedValue([]);

    try {
      await expect(
        caller.purchaseRequests.resubmitRejectedItems({
          id: 33,
          items: [
            {
              id: 501,
              quantity: "8.00",
              brand: "TRUPER",
              costResponsible: "COMPRAS",
            },
          ],
        })
      ).resolves.toMatchObject({
        approvalStatus: "pendiente",
        resubmittedItemCount: 1,
      });
      expect(resubmitSpy).toHaveBeenCalledWith({
        id: 33,
        itemUpdates: [
          {
            id: 501,
            data: {
              quantity: "8.00",
              unitPrice: undefined,
              brand: "TRUPER",
              costResponsible: "COMPRAS",
            },
          },
        ],
        actor: ctx.user,
      });
    } finally {
      getPurchaseRequestByIdSpy.mockRestore();
      resubmitSpy.mockRestore();
      approverUsersSpy.mockRestore();
      setRuntimeProcurementApprovalSettings({
        ...previousSettings,
        updatedAt: new Date(enabledAt.getTime() + 1),
      });
    }
  });

  it("closes a rejected item definitively without changing approved items", async () => {
    const previousSettings = getRuntimeProcurementApprovalSettings();
    const enabledAt = new Date(
      Math.max(
        Date.now(),
        previousSettings.updatedAt
          ? new Date(previousSettings.updatedAt).getTime()
          : 0
      ) + 1
    );
    setRuntimeProcurementApprovalSettings({
      ...previousSettings,
      purchaseRequestApprovalsEnabled: true,
      updatedAt: enabledAt,
    });

    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 33,
          projectId: 1,
          requestNumber: "SC-2026-0033",
          status: "convertida",
          approvalStatus: "aprobada",
        },
        approvalSummary: { isPartiallyApproved: true },
        items: [
          {
            id: 501,
            itemName: "LIMA PLANA",
            approvalStatus: "rechazada",
            sourceProject: { id: 1 },
          },
          {
            id: 502,
            itemName: "MACHETE",
            approvalStatus: "aprobada",
            sourceProject: { id: 1 },
          },
        ],
      } as any);
    const discardSpy = vi
      .spyOn(db, "discardRejectedPurchaseRequestItems")
      .mockResolvedValue({
        success: true,
        status: "convertida",
        approvalStatus: "aprobada",
        discardedItemCount: 1,
        remainingRejectedItemCount: 0,
        approvalResolved: true,
      } as any);

    try {
      await expect(
        caller.purchaseRequests.discardRejectedItems({
          id: 33,
          itemIds: [501],
          comment: "El artículo ya no será requerido",
        })
      ).resolves.toMatchObject({
        discardedItemCount: 1,
        approvalResolved: true,
      });
      expect(discardSpy).toHaveBeenCalledWith({
        id: 33,
        itemIds: [501],
        comment: "El artículo ya no será requerido",
        actor: ctx.user,
      });
    } finally {
      getPurchaseRequestByIdSpy.mockRestore();
      discardSpy.mockRestore();
      setRuntimeProcurementApprovalSettings({
        ...previousSettings,
        updatedAt: new Date(enabledAt.getTime() + 1),
      });
    }
  });

  it("does not allow an approved item to be resent or discarded as rejected", async () => {
    const previousSettings = getRuntimeProcurementApprovalSettings();
    const enabledAt = new Date(
      Math.max(
        Date.now(),
        previousSettings.updatedAt
          ? new Date(previousSettings.updatedAt).getTime()
          : 0
      ) + 1
    );
    setRuntimeProcurementApprovalSettings({
      ...previousSettings,
      purchaseRequestApprovalsEnabled: true,
      updatedAt: enabledAt,
    });

    const caller = appRouter.createCaller(createAdminCentralContext().ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 33,
          projectId: 1,
          status: "aprobada",
          approvalStatus: "aprobada",
        },
        approvalSummary: { isPartiallyApproved: true },
        items: [
          { id: 501, approvalStatus: "rechazada" },
          { id: 502, approvalStatus: "aprobada" },
        ],
      } as any);
    const resubmitSpy = vi.spyOn(db, "resubmitRejectedPurchaseRequestItems");
    const discardSpy = vi.spyOn(db, "discardRejectedPurchaseRequestItems");

    try {
      await expect(
        caller.purchaseRequests.resubmitRejectedItems({
          id: 33,
          items: [{ id: 502, quantity: "1.00" }],
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        caller.purchaseRequests.discardRejectedItems({
          id: 33,
          itemIds: [502],
          comment: "No debe cerrarse esta línea",
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(resubmitSpy).not.toHaveBeenCalled();
      expect(discardSpy).not.toHaveBeenCalled();
    } finally {
      getPurchaseRequestByIdSpy.mockRestore();
      resubmitSpy.mockRestore();
      discardSpy.mockRestore();
      setRuntimeProcurementApprovalSettings({
        ...previousSettings,
        updatedAt: new Date(enabledAt.getTime() + 1),
      });
    }
  });

  it("can update purchase request item prices", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 33,
          projectId: 1,
          status: "pendiente",
          purchaseType: "local",
        },
        items: [
          {
            id: 501,
            itemName: "CEMENTO GRANEL",
            quantity: "10.00",
            receivedQuantity: "2.00",
            unitPrice: "0.00",
            sourceProject: { id: 1 },
          },
        ],
      } as any);
    const updateDraftPurchaseRequestSpy = vi
      .spyOn(db, "updateDraftPurchaseRequest")
      .mockResolvedValue({ success: true });

    await expect(
      caller.purchaseRequests.update({
        id: 33,
        purchaseType: "local",
        neededBy: "2026-05-20",
        notes: "Cotización revisada",
        items: [{ id: 501, unitPrice: "125.50" }],
      })
    ).resolves.toEqual({ success: true });

    expect(updateDraftPurchaseRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 33,
        data: expect.objectContaining({
          purchaseType: "local",
          neededBy: expect.any(Date),
          notes: "Cotización revisada",
        }),
        itemUpdates: [
          expect.objectContaining({
            id: 501,
            data: expect.objectContaining({ unitPrice: "125.50" }),
          }),
        ],
      })
    );
    const updatePayload = updateDraftPurchaseRequestSpy.mock.calls[0]?.[0];
    expect(updatePayload?.itemUpdates?.[0]?.data).not.toHaveProperty(
      "quantity"
    );

    getPurchaseRequestByIdSpy.mockRestore();
    updateDraftPurchaseRequestSpy.mockRestore();
  });

  it("annuls a purchase request and returns its items to the flow", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 33,
          projectId: 1,
          status: "pendiente",
          requestNumber: "SC-2026-0033",
          purchaseType: "local",
        },
        items: [
          {
            id: 501,
            materialRequestItemId: 21,
            itemName: "VARILLA",
          },
        ],
      } as any);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 21,
        requestId: 9,
        assignedFlow: "solicitud_compra",
      } as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true });
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue({ id: 321 } as any);
    const updateSupplyFlowRecordSpy = vi
      .spyOn(db, "updateSupplyFlowRecord")
      .mockResolvedValue({ success: true });
    const syncMaterialRequestFulfillmentStatusSpy = vi
      .spyOn(db, "syncMaterialRequestFulfillmentStatus")
      .mockResolvedValue({ status: "en_espera" } as any);
    const cancelPurchaseRequestSpy = vi
      .spyOn(db, "cancelPurchaseRequest")
      .mockResolvedValue({ success: true });

    await expect(
      caller.purchaseRequests.reject({
        id: 33,
        reason: "Solicitud anulada por el usuario",
      })
    ).resolves.toEqual({ success: true });

    expect(updateRequestItemSpy).toHaveBeenCalledWith(21, {
      assignedFlow: null,
      status: "pendiente",
    });
    expect(getActiveSupplyFlowForRequestItemSpy).toHaveBeenCalledWith({
      requestId: 9,
      requestItemId: 21,
      flowType: "solicitud_compra",
    });
    expect(updateSupplyFlowRecordSpy).toHaveBeenCalledWith(321, {
      status: "cancelado",
      notes: "Flujo cancelado por anular la solicitud SC-2026-0033",
    });
    expect(syncMaterialRequestFulfillmentStatusSpy).toHaveBeenCalledWith(
      9,
      ctx.user!.id
    );
    expect(cancelPurchaseRequestSpy).toHaveBeenCalledWith(
      33,
      "Solicitud anulada por el usuario"
    );

    getPurchaseRequestByIdSpy.mockRestore();
    getRequestItemByIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    updateSupplyFlowRecordSpy.mockRestore();
    syncMaterialRequestFulfillmentStatusSpy.mockRestore();
    cancelPurchaseRequestSpy.mockRestore();
  });

  it("allows only project or central admins to change purchase request item destination", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 36,
          projectId: 1,
          status: "pendiente",
          purchaseType: "local",
        },
        items: [
          {
            id: 504,
            itemName: "ARENA",
            quantity: "12.00",
            receivedQuantity: "0.00",
            convertedQuantity: "0.00",
            unitPrice: "0.00",
            sourceProject: { id: 1 },
          },
        ],
      } as any);
    const updatePurchaseRequestSpy = vi
      .spyOn(db, "updatePurchaseRequest")
      .mockResolvedValue({ success: true } as any);
    const updatePurchaseRequestItemSpy = vi
      .spyOn(db, "updatePurchaseRequestItem")
      .mockResolvedValue({ success: true } as any);

    await expect(
      caller.purchaseRequests.update({
        id: 36,
        items: [
          {
            id: 504,
            targetType: "subproyecto",
            subProjectId: 10,
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        "Solo el Administrador del Proyecto o Administración Central puede cambiar el destino",
    });

    expect(updatePurchaseRequestSpy).not.toHaveBeenCalled();
    expect(updatePurchaseRequestItemSpy).not.toHaveBeenCalled();

    getPurchaseRequestByIdSpy.mockRestore();
    updatePurchaseRequestSpy.mockRestore();
    updatePurchaseRequestItemSpy.mockRestore();
  });

  it("rejects purchase request item quantity updates", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const updatePurchaseRequestSpy = vi
      .spyOn(db, "updatePurchaseRequest")
      .mockResolvedValue({ success: true } as any);
    const updatePurchaseRequestItemSpy = vi
      .spyOn(db, "updatePurchaseRequestItem")
      .mockResolvedValue({ success: true } as any);

    await expect(
      caller.purchaseRequests.update({
        id: 34,
        items: [{ id: 502, quantity: "7.00" } as any],
      })
    ).rejects.toThrow(/quantity/i);

    expect(updatePurchaseRequestSpy).not.toHaveBeenCalled();
    expect(updatePurchaseRequestItemSpy).not.toHaveBeenCalled();

    updatePurchaseRequestSpy.mockRestore();
    updatePurchaseRequestItemSpy.mockRestore();
  });

  it.skipIf(!PROCUREMENT_APPROVALS_ENABLED)(
    "submits a draft purchase request and notifies project approvers",
    async () => {
      const { ctx } = createAdminCentralContext();
      const caller = appRouter.createCaller(ctx);
      const getPurchaseRequestByIdSpy = vi
        .spyOn(db, "getPurchaseRequestById")
        .mockResolvedValue({
          purchaseRequest: {
            id: 33,
            projectId: 1,
            requestNumber: "SC-2026-0033",
            createdById: ctx.user!.id,
            status: "pendiente",
            approvalStatus: null,
          },
          items: [{ id: 501 }],
        } as any);
      const submitPurchaseRequestForApprovalSpy = vi
        .spyOn(db, "submitPurchaseRequestForApproval")
        .mockResolvedValue({
          success: true,
          status: "en_revision",
          approvalStatus: "pendiente",
        } as any);
      const getUsersByBuildreqRoleAndProjectSpy = vi
        .spyOn(db, "getUsersByBuildreqRoleAndProject")
        .mockImplementation(async role =>
          role === "superintendente_aprobador"
            ? ([{ id: 9 }] as any)
            : ([{ id: 10 }] as any)
        );
      const createNotificationSpy = vi
        .spyOn(db, "createNotification")
        .mockResolvedValue({ id: 1 } as any);

      await expect(
        caller.purchaseRequests.submitForApproval({ id: 33 })
      ).resolves.toEqual({
        success: true,
        status: "en_revision",
        approvalStatus: "pendiente",
      });

      expect(submitPurchaseRequestForApprovalSpy).toHaveBeenCalledWith({
        id: 33,
        actor: ctx.user,
      });
      expect(getUsersByBuildreqRoleAndProjectSpy).toHaveBeenCalledTimes(2);
      expect(createNotificationSpy).toHaveBeenCalledTimes(2);
      expect(createNotificationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 9,
          relatedEntityType: "purchase_request",
          relatedEntityId: 33,
        })
      );
      expect(createNotificationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 10,
          relatedEntityType: "purchase_request",
          relatedEntityId: 33,
        })
      );

      getPurchaseRequestByIdSpy.mockRestore();
      submitPurchaseRequestForApprovalSpy.mockRestore();
      getUsersByBuildreqRoleAndProjectSpy.mockRestore();
      createNotificationSpy.mockRestore();
    }
  );

  it.skipIf(!PROCUREMENT_APPROVALS_ENABLED)(
    "keeps a submitted purchase request committed when notification fails",
    async () => {
      const { ctx } = createAdminCentralContext();
      const caller = appRouter.createCaller(ctx);
      const getPurchaseRequestByIdSpy = vi
        .spyOn(db, "getPurchaseRequestById")
        .mockResolvedValue({
          purchaseRequest: {
            id: 33,
            projectId: 1,
            requestNumber: "SC-2026-0033",
            createdById: ctx.user!.id,
            status: "pendiente",
            approvalStatus: null,
          },
          items: [{ id: 501 }],
        } as any);
      const submitPurchaseRequestForApprovalSpy = vi
        .spyOn(db, "submitPurchaseRequestForApproval")
        .mockResolvedValue({
          success: true,
          status: "en_revision",
          approvalStatus: "pendiente",
        } as any);
      const getUsersByBuildreqRoleAndProjectSpy = vi
        .spyOn(db, "getUsersByBuildreqRoleAndProject")
        .mockResolvedValue([{ id: 9 }] as any);
      const createNotificationSpy = vi
        .spyOn(db, "createNotification")
        .mockRejectedValue(new Error("notification unavailable"));
      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);

      await expect(
        caller.purchaseRequests.submitForApproval({ id: 33 })
      ).resolves.toEqual({
        success: true,
        status: "en_revision",
        approvalStatus: "pendiente",
      });

      expect(submitPurchaseRequestForApprovalSpy).toHaveBeenCalledOnce();
      expect(consoleErrorSpy).toHaveBeenCalled();

      getPurchaseRequestByIdSpy.mockRestore();
      submitPurchaseRequestForApprovalSpy.mockRestore();
      getUsersByBuildreqRoleAndProjectSpy.mockRestore();
      createNotificationSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  );

  it.skipIf(PROCUREMENT_APPROVALS_ENABLED)(
    "blocks purchase request approval endpoints without database writes or notifications",
    async () => {
      const adminCaller = appRouter.createCaller(
        createAdminCentralContext().ctx
      );
      const approverCaller = appRouter.createCaller(
        createProcurementApproverContext().ctx
      );
      const getPurchaseRequestByIdSpy = vi.spyOn(db, "getPurchaseRequestById");
      const submitPurchaseRequestForApprovalSpy = vi.spyOn(
        db,
        "submitPurchaseRequestForApproval"
      );
      const reviewPurchaseRequestApprovalSpy = vi.spyOn(
        db,
        "reviewPurchaseRequestApproval"
      );
      const getUsersByBuildreqRoleAndProjectSpy = vi.spyOn(
        db,
        "getUsersByBuildreqRoleAndProject"
      );
      const createNotificationSpy = vi.spyOn(db, "createNotification");

      await expect(
        adminCaller.purchaseRequests.submitForApproval({ id: 33 })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: PROCUREMENT_APPROVALS_DISABLED_MESSAGE,
      });
      await expect(
        approverCaller.purchaseRequests.reviewApproval({
          id: 33,
          decision: "approve",
          comment: "Compra revisada",
        })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: PROCUREMENT_APPROVALS_DISABLED_MESSAGE,
      });

      expect(getPurchaseRequestByIdSpy).not.toHaveBeenCalled();
      expect(submitPurchaseRequestForApprovalSpy).not.toHaveBeenCalled();
      expect(reviewPurchaseRequestApprovalSpy).not.toHaveBeenCalled();
      expect(getUsersByBuildreqRoleAndProjectSpy).not.toHaveBeenCalled();
      expect(createNotificationSpy).not.toHaveBeenCalled();

      getPurchaseRequestByIdSpy.mockRestore();
      submitPurchaseRequestForApprovalSpy.mockRestore();
      reviewPurchaseRequestApprovalSpy.mockRestore();
      getUsersByBuildreqRoleAndProjectSpy.mockRestore();
      createNotificationSpy.mockRestore();
    }
  );

  it
    .skipIf(!PROCUREMENT_APPROVALS_ENABLED)
    .each(["superintendente_aprobador", "gerente"] as const)(
    "%s can approve a pending purchase request in its project",
    async buildreqRole => {
      const { ctx } = createProcurementApproverContext(buildreqRole);
      const caller = appRouter.createCaller(ctx);
      const getPurchaseRequestByIdSpy = vi
        .spyOn(db, "getPurchaseRequestById")
        .mockResolvedValue({
          purchaseRequest: {
            id: 33,
            projectId: 1,
            requestNumber: "SC-2026-0033",
            createdById: 4,
            status: "en_revision",
            approvalStatus: "pendiente",
          },
          items: [{ id: 501 }],
        } as any);
      const reviewPurchaseRequestApprovalSpy = vi
        .spyOn(db, "reviewPurchaseRequestApproval")
        .mockResolvedValue({
          success: true,
          status: "aprobada",
          approvalStatus: "aprobada",
        } as any);
      const createNotificationSpy = vi
        .spyOn(db, "createNotification")
        .mockResolvedValue({ id: 1 } as any);

      await expect(
        caller.purchaseRequests.reviewApproval({
          id: 33,
          decision: "approve",
          comment: "Compra revisada",
        })
      ).resolves.toEqual({
        success: true,
        status: "aprobada",
        approvalStatus: "aprobada",
      });

      expect(reviewPurchaseRequestApprovalSpy).toHaveBeenCalledWith({
        id: 33,
        decision: "approve",
        comment: "Compra revisada",
        actor: ctx.user,
      });
      expect(createNotificationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 4,
          relatedEntityType: "purchase_request",
          relatedEntityId: 33,
        })
      );

      getPurchaseRequestByIdSpy.mockRestore();
      reviewPurchaseRequestApprovalSpy.mockRestore();
      createNotificationSpy.mockRestore();
    }
  );

  it.skipIf(!PROCUREMENT_APPROVALS_ENABLED)(
    "does not let an approver decide a purchase request from another project",
    async () => {
      const { ctx } = createProcurementApproverContext();
      const caller = appRouter.createCaller(ctx);
      const getPurchaseRequestByIdSpy = vi
        .spyOn(db, "getPurchaseRequestById")
        .mockResolvedValue({
          purchaseRequest: {
            id: 34,
            projectId: 1,
            requestNumber: "SC-2026-0034",
            createdById: 4,
            status: "en_revision",
            approvalStatus: "pendiente",
          },
          sourceProjects: [
            { id: 1, code: "001", name: "Proyecto 1" },
            { id: 2, code: "002", name: "Proyecto 2" },
          ],
          items: [{ id: 502 }],
        } as any);
      const reviewPurchaseRequestApprovalSpy = vi.spyOn(
        db,
        "reviewPurchaseRequestApproval"
      );

      await expect(
        caller.purchaseRequests.reviewApproval({
          id: 34,
          decision: "approve",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(reviewPurchaseRequestApprovalSpy).not.toHaveBeenCalled();

      getPurchaseRequestByIdSpy.mockRestore();
      reviewPurchaseRequestApprovalSpy.mockRestore();
    }
  );

  it.skipIf(!PROCUREMENT_APPROVALS_ENABLED)(
    "does not allow a non-approver role to decide a purchase request",
    async () => {
      const { ctx } = createAdminCentralContext();
      const caller = appRouter.createCaller(ctx);
      const reviewPurchaseRequestApprovalSpy = vi.spyOn(
        db,
        "reviewPurchaseRequestApproval"
      );

      await expect(
        caller.purchaseRequests.reviewApproval({
          id: 33,
          decision: "reject",
          comment: "No cumple las condiciones",
        })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message:
          "Solo los administradores y roles aprobadores pueden decidir solicitudes",
      });
      expect(reviewPurchaseRequestApprovalSpy).not.toHaveBeenCalled();

      reviewPurchaseRequestApprovalSpy.mockRestore();
    }
  );

  it("does not let an approver annul a draft purchase request even with base admin", async () => {
    const { ctx } = createProcurementApproverContext(
      "superintendente_aprobador",
      {
        role: "admin",
      }
    );
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 33,
          projectId: 1,
          requestNumber: "SC-2026-0033",
          status: "pendiente",
          approvalStatus: null,
        },
        items: [],
      } as any);
    const cancelPurchaseRequestSpy = vi.spyOn(db, "cancelPurchaseRequest");

    await expect(
      caller.purchaseRequests.reject({
        id: 33,
        reason: "Cancelación no autorizada",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(cancelPurchaseRequestSpy).not.toHaveBeenCalled();

    getPurchaseRequestByIdSpy.mockRestore();
    cancelPurchaseRequestSpy.mockRestore();
  });

  it.skipIf(!PROCUREMENT_APPROVALS_ENABLED)(
    "requires a rejection reason of at least five characters",
    async () => {
      const { ctx } = createProcurementApproverContext();
      const caller = appRouter.createCaller(ctx);
      const reviewPurchaseRequestApprovalSpy = vi.spyOn(
        db,
        "reviewPurchaseRequestApproval"
      );

      await expect(
        caller.purchaseRequests.reviewApproval({
          id: 33,
          decision: "reject",
          comment: "No",
        })
      ).rejects.toThrow(
        "El motivo de rechazo debe tener al menos 5 caracteres"
      );
      expect(reviewPurchaseRequestApprovalSpy).not.toHaveBeenCalled();

      reviewPurchaseRequestApprovalSpy.mockRestore();
    }
  );

  it("reopens a rejected purchase request for correction", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 33,
          projectId: 1,
          requestNumber: "SC-2026-0033",
          status: "rechazada",
          approvalStatus: "rechazada",
        },
        items: [{ id: 501 }],
      } as any);
    const reopenRejectedPurchaseRequestSpy = vi
      .spyOn(db, "reopenRejectedPurchaseRequest")
      .mockResolvedValue({
        success: true,
        status: "pendiente",
        approvalStatus: null,
      } as any);

    await expect(
      caller.purchaseRequests.reopenRejected({ id: 33 })
    ).resolves.toEqual({
      success: true,
      status: "pendiente",
      approvalStatus: null,
    });
    expect(reopenRejectedPurchaseRequestSpy).toHaveBeenCalledWith({
      id: 33,
      actor: ctx.user,
    });

    getPurchaseRequestByIdSpy.mockRestore();
    reopenRejectedPurchaseRequestSpy.mockRestore();
  });
});

// ============================================================
// Tests: Purchase Orders
// ============================================================
describe("BuildReq - Purchase Orders", () => {
  function createApprovalReadyPurchaseOrderDetail(
    purchaseOrderOverrides: Record<string, unknown> = {},
    itemOverrides: Record<string, unknown> = {}
  ) {
    return {
      purchaseOrder: {
        id: 4,
        orderNumber: "OC-2026-0005",
        projectId: 1,
        createdById: 4,
        status: "borrador",
        approvalStatus: null,
        supplierId: 7,
        purchaseType: "local",
        paymentMethod: "linea_credito",
        currency: "HNL",
        exchangeRate: null,
        exchangeRateDate: null,
        pricesIncludeTax: false,
        appliesContract: false,
        ...purchaseOrderOverrides,
      },
      items: [
        {
          id: 15,
          quantity: "1.00",
          unitPrice: "300000.00",
          subtotal: "300000.00",
          receivedQuantity: "0.00",
          taxCode: "exe",
          additionalTaxCodes: [],
          taxBreakdown: [],
          ...itemOverrides,
        },
      ],
      summary: {
        subtotal: 300000,
        taxAmount: 0,
        total: 300000,
      },
      approvalHistory: [],
    } as any;
  }

  it("allows completing a missing payment method on an emitted purchase order", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          projectId: 1,
          status: "emitida",
          approvalStatus: "no_requiere",
          paymentMethod: null,
        },
        directPurchasePaymentMethod: null,
        items: [],
      } as any);
    const updatePurchaseOrderSpy = vi
      .spyOn(db, "updatePurchaseOrder")
      .mockResolvedValue({ success: true });
    const createPurchaseOrderAuditLogSpy = vi
      .spyOn(db, "createPurchaseOrderAuditLog")
      .mockResolvedValue({ id: 90 });

    await expect(
      caller.purchaseOrders.updatePaymentMethod({
        id: 4,
        paymentMethod: "contado",
      })
    ).resolves.toEqual({ success: true });
    expect(updatePurchaseOrderSpy).toHaveBeenCalledWith(
      4,
      { paymentMethod: "contado" },
      undefined
    );
    expect(createPurchaseOrderAuditLogSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        purchaseOrderId: 4,
        field: "paymentMethod",
        oldValue: null,
        newValue: "contado",
        changedById: ctx.user.id,
      })
    );

    getPurchaseOrderByIdSpy.mockRestore();
    updatePurchaseOrderSpy.mockRestore();
    createPurchaseOrderAuditLogSpy.mockRestore();
  });

  it("does not replace a payment method already defined on an emitted purchase order", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          projectId: 1,
          status: "emitida",
          approvalStatus: "no_requiere",
          paymentMethod: "linea_credito",
        },
        directPurchasePaymentMethod: null,
        items: [],
      } as any);
    const updatePurchaseOrderSpy = vi.spyOn(db, "updatePurchaseOrder");

    await expect(
      caller.purchaseOrders.updatePaymentMethod({
        id: 4,
        paymentMethod: "contado",
      })
    ).rejects.toThrow(
      "El método de pago de una OC emitida solo puede completarse cuando está pendiente"
    );
    expect(updatePurchaseOrderSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    updatePurchaseOrderSpy.mockRestore();
  });

  function enablePurchaseOrderApprovalsForTest() {
    const previousSettings = getRuntimeProcurementApprovalSettings();
    const enabledAt = new Date(
      Math.max(
        Date.now(),
        previousSettings.updatedAt
          ? new Date(previousSettings.updatedAt).getTime()
          : 0
      ) + 1
    );
    setRuntimeProcurementApprovalSettings({
      ...previousSettings,
      purchaseOrderApprovalsEnabled: true,
      purchaseOrderApprovalMinimumHnl: 250_000,
      purchaseOrderApprovalMinimumUsd: 10_000,
      updatedAt: enabledAt,
    });
    return () =>
      setRuntimeProcurementApprovalSettings({
        ...previousSettings,
        updatedAt: new Date(enabledAt.getTime() + 1),
      });
  }

  async function withPurchaseOrderApprovalsEnabledForTest(
    callback: () => Promise<void>
  ) {
    const restore = enablePurchaseOrderApprovalsForTest();
    try {
      await callback();
    } finally {
      restore();
    }
  }

  it("createFromPurchaseRequest requires contract scheduling fields", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const createPurchaseOrderSpy = vi.spyOn(db, "createPurchaseOrder");

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 72,
        currency: "USD",
        exchangeRate: "26.12345678",
        exchangeRateDate: "2026-04-30",
        pricesIncludeTax: true,
        appliesContract: true,
        itemsToConvert: [
          {
            purchaseRequestItemId: 7201,
            quantity: "100.00",
            unitPrice: "125.50",
          },
        ],
      })
    ).rejects.toThrow("Seleccione la frecuencia de pago del contrato");

    expect(createPurchaseOrderSpy).not.toHaveBeenCalled();
    createPurchaseOrderSpy.mockRestore();
  });

  it("does not convert annulled purchase requests", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 72,
          projectId: 3,
          requestNumber: "SC-2026-0072",
          status: "anulada",
          approvalStatus: "aprobada",
          purchaseType: "local",
        },
        items: [
          {
            id: 7201,
            itemName: "SERVICIO",
            quantity: "1.00",
            convertedQuantity: "0.00",
            pendingConversionQuantity: "1.00",
            unitPrice: "100.00",
          },
        ],
      } as any);
    const createPurchaseOrderSpy = vi.spyOn(db, "createPurchaseOrder");

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 72,
        itemsToConvert: [
          {
            purchaseRequestItemId: 7201,
            quantity: "1.00",
            unitPrice: "100.00",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "La solicitud de compra está anulada y no puede convertirse a orden de compra",
    });
    expect(createPurchaseOrderSpy).not.toHaveBeenCalled();

    getPurchaseRequestByIdSpy.mockRestore();
    createPurchaseOrderSpy.mockRestore();
  });

  it("createFromPurchaseRequest stores contract terms on the generated OC", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 72,
          projectId: 3,
          requestNumber: "SC-2026-0072",
          status: "pendiente",
          approvalStatus: null,
          purchaseType: "local",
          neededBy: new Date("2026-05-20"),
          notes: "Contrato mensual",
        },
        items: [
          {
            id: 7201,
            itemName: "SERVICIO MENSUAL",
            quantity: "12.00",
            convertedQuantity: "0.00",
            pendingConversionQuantity: "12.00",
            receivedQuantity: "0.00",
            unit: "mes",
            unitPrice: "1000.00",
          },
        ],
      } as any);
    const listDirectPurchaseFlowItemsByOrderSpy = vi
      .spyOn(db, "listDirectPurchaseFlowItemsByOrder")
      .mockResolvedValue([] as any);
    const createPurchaseOrderSpy = vi
      .spyOn(db, "createPurchaseOrder")
      .mockResolvedValue({ id: 1701, orderNumber: "OC-2026-0170" });
    const adjustPurchaseRequestItemConvertedQuantitySpy = vi
      .spyOn(db, "adjustPurchaseRequestItemConvertedQuantity")
      .mockResolvedValue({ purchaseRequestId: 72 } as any);
    const syncPurchaseRequestConversionStatusSpy = vi
      .spyOn(db, "syncPurchaseRequestConversionStatus")
      .mockResolvedValue("convertida" as any);

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 72,
        currency: "USD",
        exchangeRate: "26.12345678",
        exchangeRateDate: "2026-04-30",
        pricesIncludeTax: true,
        appliesContract: true,
        contractPaymentFrequency: "mensual",
        contractFirstPaymentDate: "2026-01-01",
        contractEndDate: "2026-12-31",
        itemsToConvert: [
          {
            purchaseRequestItemId: 7201,
            quantity: "12.00",
            unitPrice: "1000.00",
          },
        ],
      })
    ).resolves.toEqual({
      success: true,
      purchaseOrderId: 1701,
      purchaseOrderNumber: "OC-2026-0170",
    });

    expect(createPurchaseOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        appliesContract: true,
        contractPaymentFrequency: "mensual",
        contractFirstPaymentDate: expect.any(Date),
        contractEndDate: expect.any(Date),
        contractExpiryNotifiedAt: null,
        currency: "USD",
        exchangeRate: "26.12345678",
        exchangeRateDate: expect.any(Date),
        pricesIncludeTax: true,
      }),
      [expect.objectContaining({ purchaseRequestItemId: 7201 })]
    );

    getPurchaseRequestByIdSpy.mockRestore();
    listDirectPurchaseFlowItemsByOrderSpy.mockRestore();
    createPurchaseOrderSpy.mockRestore();
    adjustPurchaseRequestItemConvertedQuantitySpy.mockRestore();
    syncPurchaseRequestConversionStatusSpy.mockRestore();
  });

  it("requires rate and date when creating a USD purchase order", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const createPurchaseOrderSpy = vi.spyOn(db, "createPurchaseOrder");

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 72,
        currency: "USD",
        itemsToConvert: [
          {
            purchaseRequestItemId: 7201,
            quantity: "1.00",
            unitPrice: "100.00",
          },
        ],
      })
    ).rejects.toThrow(/tasa referencial/i);

    expect(createPurchaseOrderSpy).not.toHaveBeenCalled();
    createPurchaseOrderSpy.mockRestore();
  });

  it.skipIf(!PROCUREMENT_APPROVALS_ENABLED)(
    "submits a high-value PO for approval and notifies both approver roles",
    async () => {
      const { ctx } = createAdminCentralContext();
      const caller = appRouter.createCaller(ctx);
      const detail = createApprovalReadyPurchaseOrderDetail();
      const getPurchaseOrderByIdSpy = vi
        .spyOn(db, "getPurchaseOrderById")
        .mockResolvedValue(detail);
      const submitPurchaseOrderForApprovalSpy = vi
        .spyOn(db, "submitPurchaseOrderForApproval")
        .mockResolvedValue({
          success: true,
          status: "pendiente_aprobacion",
          approvalStatus: "pendiente",
          totalAmount: 300000,
          currency: "HNL",
        } as any);
      const getApproversSpy = vi
        .spyOn(db, "getUsersByBuildreqRoleAndProject")
        .mockResolvedValueOnce([{ id: 90 }] as any)
        .mockResolvedValueOnce([{ id: 91 }] as any);
      const createNotificationSpy = vi
        .spyOn(db, "createNotification")
        .mockResolvedValue({ id: 1 } as any);

      await expect(
        caller.purchaseOrders.submitForApproval({ id: 4 })
      ).resolves.toEqual({
        success: true,
        status: "pendiente_aprobacion",
        approvalStatus: "pendiente",
        totalAmount: 300000,
        currency: "HNL",
      });
      expect(submitPurchaseOrderForApprovalSpy).toHaveBeenCalledWith({
        id: 4,
        actor: ctx.user,
      });
      expect(getApproversSpy).toHaveBeenNthCalledWith(
        1,
        "superintendente_aprobador",
        1
      );
      expect(getApproversSpy).toHaveBeenNthCalledWith(2, "gerente", 1);
      expect(createNotificationSpy).toHaveBeenCalledTimes(2);
      expect(createNotificationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          relatedEntityType: "purchase_order",
          relatedEntityId: 4,
        })
      );

      getPurchaseOrderByIdSpy.mockRestore();
      submitPurchaseOrderForApprovalSpy.mockRestore();
      getApproversSpy.mockRestore();
      createNotificationSpy.mockRestore();
    }
  );

  it.skipIf(!PROCUREMENT_APPROVALS_ENABLED)(
    "keeps a submitted PO committed when approver notification fails",
    async () => {
      const { ctx } = createAdminCentralContext();
      const caller = appRouter.createCaller(ctx);
      const result = {
        success: true,
        status: "pendiente_aprobacion",
        approvalStatus: "pendiente",
        totalAmount: 300000,
        currency: "HNL",
      } as const;
      const getPurchaseOrderByIdSpy = vi
        .spyOn(db, "getPurchaseOrderById")
        .mockResolvedValue(createApprovalReadyPurchaseOrderDetail());
      const submitPurchaseOrderForApprovalSpy = vi
        .spyOn(db, "submitPurchaseOrderForApproval")
        .mockResolvedValue(result as any);
      const getApproversSpy = vi
        .spyOn(db, "getUsersByBuildreqRoleAndProject")
        .mockResolvedValue([{ id: 90 }] as any);
      const createNotificationSpy = vi
        .spyOn(db, "createNotification")
        .mockRejectedValue(new Error("notifications unavailable"));
      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);

      await expect(
        caller.purchaseOrders.submitForApproval({ id: 4 })
      ).resolves.toEqual(result);
      expect(consoleErrorSpy).toHaveBeenCalled();

      getPurchaseOrderByIdSpy.mockRestore();
      submitPurchaseOrderForApprovalSpy.mockRestore();
      getApproversSpy.mockRestore();
      createNotificationSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  );

  it.skipIf(PROCUREMENT_APPROVALS_ENABLED)(
    "blocks purchase order approval endpoints without database writes or notifications",
    async () => {
      const adminCaller = appRouter.createCaller(
        createAdminCentralContext().ctx
      );
      const approverCaller = appRouter.createCaller(
        createProcurementApproverContext().ctx
      );
      const getPurchaseOrderByIdSpy = vi.spyOn(db, "getPurchaseOrderById");
      const submitPurchaseOrderForApprovalSpy = vi.spyOn(
        db,
        "submitPurchaseOrderForApproval"
      );
      const reviewPurchaseOrderApprovalSpy = vi.spyOn(
        db,
        "reviewPurchaseOrderApproval"
      );
      const getUsersByBuildreqRoleAndProjectSpy = vi.spyOn(
        db,
        "getUsersByBuildreqRoleAndProject"
      );
      const createNotificationSpy = vi.spyOn(db, "createNotification");

      await expect(
        adminCaller.purchaseOrders.submitForApproval({ id: 4 })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: PROCUREMENT_APPROVALS_DISABLED_MESSAGE,
      });
      await expect(
        approverCaller.purchaseOrders.reviewApproval({
          id: 4,
          confirmedElectronicDecision: true,
          decision: "approve",
          comment: "Monto revisado",
        })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: PROCUREMENT_APPROVALS_DISABLED_MESSAGE,
      });

      expect(getPurchaseOrderByIdSpy).not.toHaveBeenCalled();
      expect(submitPurchaseOrderForApprovalSpy).not.toHaveBeenCalled();
      expect(reviewPurchaseOrderApprovalSpy).not.toHaveBeenCalled();
      expect(getUsersByBuildreqRoleAndProjectSpy).not.toHaveBeenCalled();
      expect(createNotificationSpy).not.toHaveBeenCalled();

      getPurchaseOrderByIdSpy.mockRestore();
      submitPurchaseOrderForApprovalSpy.mockRestore();
      reviewPurchaseOrderApprovalSpy.mockRestore();
      getUsersByBuildreqRoleAndProjectSpy.mockRestore();
      createNotificationSpy.mockRestore();
    }
  );

  it
    .skipIf(!PROCUREMENT_APPROVALS_ENABLED)
    .each(["superintendente_aprobador", "gerente"] as const)(
    "%s can approve a project PO and notifies its creator",
    async buildreqRole => {
      const { ctx } = createProcurementApproverContext(buildreqRole);
      const caller = appRouter.createCaller(ctx);
      const detail = createApprovalReadyPurchaseOrderDetail({
        status: "pendiente_aprobacion",
        approvalStatus: "pendiente",
      });
      const getPurchaseOrderByIdSpy = vi
        .spyOn(db, "getPurchaseOrderById")
        .mockResolvedValue(detail);
      const reviewPurchaseOrderApprovalSpy = vi
        .spyOn(db, "reviewPurchaseOrderApproval")
        .mockResolvedValue({
          success: true,
          status: "aprobada",
          approvalStatus: "aprobada",
          totalAmount: 300000,
          currency: "HNL",
        } as any);
      const createNotificationSpy = vi
        .spyOn(db, "createNotification")
        .mockResolvedValue({ id: 2 } as any);

      await expect(
        caller.purchaseOrders.reviewApproval({
          id: 4,
          confirmedElectronicDecision: true,
          decision: "approve",
          comment: "Monto revisado",
        })
      ).resolves.toEqual(
        expect.objectContaining({
          status: "aprobada",
          approvalStatus: "aprobada",
        })
      );
      expect(reviewPurchaseOrderApprovalSpy).toHaveBeenCalledWith({
        id: 4,
        decision: "approve",
        comment: "Monto revisado",
        actor: ctx.user,
      });
      expect(createNotificationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 4,
          title: "Orden de compra aprobada",
          relatedEntityType: "purchase_order",
          relatedEntityId: 4,
        })
      );

      getPurchaseOrderByIdSpy.mockRestore();
      reviewPurchaseOrderApprovalSpy.mockRestore();
      createNotificationSpy.mockRestore();
    }
  );

  it("partially rejects selected PO items, approves the remainder, and notifies the creator", async () => {
    await withPurchaseOrderApprovalsEnabledForTest(async () => {
      const { ctx } = createProcurementApproverContext();
      const caller = appRouter.createCaller(ctx);
      const detail = createApprovalReadyPurchaseOrderDetail({
        status: "pendiente_aprobacion",
        approvalStatus: "pendiente",
      });
      detail.items = [
        {
          ...detail.items[0],
          id: 15,
          itemName: "Cemento",
          quantity: "10.00",
          unitPrice: "200.00",
          subtotal: "2000.00",
          purchaseRequestItemId: 501,
        },
        {
          ...detail.items[0],
          id: 16,
          itemName: "Arena",
          quantity: "5.00",
          unitPrice: "100.00",
          subtotal: "500.00",
          purchaseRequestItemId: 502,
        },
      ];
      const getPurchaseOrderByIdSpy = vi
        .spyOn(db, "getPurchaseOrderById")
        .mockResolvedValue(detail);
      const reviewPurchaseOrderApprovalSpy = vi
        .spyOn(db, "reviewPurchaseOrderApproval")
        .mockResolvedValue({
          success: true,
          outcome: "partially_approved",
          status: "aprobada",
          approvalStatus: "aprobada",
          approvedItemCount: 1,
          rejectedItemCount: 1,
          totalAmount: 2000,
          currency: "HNL",
        } as any);
      const createNotificationSpy = vi
        .spyOn(db, "createNotification")
        .mockResolvedValue({ id: 2 } as any);

      await expect(
        caller.purchaseOrders.reviewApproval({
          id: 4,
          confirmedElectronicDecision: true,
          decision: "reject",
          comment: "Arena fuera del alcance aprobado",
          rejectedItemIds: [16],
        })
      ).resolves.toEqual(
        expect.objectContaining({
          outcome: "partially_approved",
          approvedItemCount: 1,
          rejectedItemCount: 1,
        })
      );
      expect(reviewPurchaseOrderApprovalSpy).toHaveBeenCalledWith({
        id: 4,
        decision: "reject",
        comment: "Arena fuera del alcance aprobado",
        rejectedItemIds: [16],
        actor: ctx.user,
      });
      expect(createNotificationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 4,
          title: "Orden de compra aprobada parcialmente",
          message: expect.stringContaining("1 ítem(s) aprobados y 1 devueltos"),
        })
      );

      getPurchaseOrderByIdSpy.mockRestore();
      reviewPurchaseOrderApprovalSpy.mockRestore();
      createNotificationSpy.mockRestore();
    });
  });

  it("annuls a totally rejected PO and reports that all items returned to their requests", async () => {
    await withPurchaseOrderApprovalsEnabledForTest(async () => {
      const { ctx } = createProcurementApproverContext();
      const caller = appRouter.createCaller(ctx);
      const detail = createApprovalReadyPurchaseOrderDetail({
        status: "pendiente_aprobacion",
        approvalStatus: "pendiente",
      });
      const getPurchaseOrderByIdSpy = vi
        .spyOn(db, "getPurchaseOrderById")
        .mockResolvedValue(detail);
      const reviewPurchaseOrderApprovalSpy = vi
        .spyOn(db, "reviewPurchaseOrderApproval")
        .mockResolvedValue({
          success: true,
          outcome: "cancelled",
          status: "anulada",
          approvalStatus: "rechazada",
          approvedItemCount: 0,
          rejectedItemCount: 1,
          totalAmount: 0,
          currency: "HNL",
        } as any);
      const createNotificationSpy = vi
        .spyOn(db, "createNotification")
        .mockResolvedValue({ id: 2 } as any);

      await expect(
        caller.purchaseOrders.reviewApproval({
          id: 4,
          confirmedElectronicDecision: true,
          decision: "reject",
          comment: "La compra completa debe volver a cotizarse",
          rejectedItemIds: [15],
        })
      ).resolves.toEqual(
        expect.objectContaining({
          outcome: "cancelled",
          status: "anulada",
          approvalStatus: "rechazada",
        })
      );
      expect(createNotificationSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Orden de compra rechazada y anulada",
          message: expect.stringContaining(
            "volvieron a quedar disponibles en sus solicitudes"
          ),
        })
      );

      getPurchaseOrderByIdSpy.mockRestore();
      reviewPurchaseOrderApprovalSpy.mockRestore();
      createNotificationSpy.mockRestore();
    });
  });

  it("rejects empty or duplicated PO rejection selections before database access", async () => {
    const caller = appRouter.createCaller(
      createProcurementApproverContext().ctx
    );
    const getPurchaseOrderByIdSpy = vi.spyOn(db, "getPurchaseOrderById");
    const reviewPurchaseOrderApprovalSpy = vi.spyOn(
      db,
      "reviewPurchaseOrderApproval"
    );

    await expect(
      caller.purchaseOrders.reviewApproval({
        id: 4,
        confirmedElectronicDecision: true,
        decision: "reject",
        comment: "Debe corregirse la selección",
        rejectedItemIds: [],
      })
    ).rejects.toThrow("Seleccione al menos un ítem para rechazar");
    await expect(
      caller.purchaseOrders.reviewApproval({
        id: 4,
        confirmedElectronicDecision: true,
        decision: "reject",
        comment: "Debe corregirse la selección",
        rejectedItemIds: [15, 15],
      })
    ).rejects.toThrow("No se puede seleccionar el mismo ítem más de una vez");

    expect(getPurchaseOrderByIdSpy).not.toHaveBeenCalled();
    expect(reviewPurchaseOrderApprovalSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    reviewPurchaseOrderApprovalSpy.mockRestore();
  });

  it("keeps an approval committed when creator notification fails", async () => {
    await withPurchaseOrderApprovalsEnabledForTest(async () => {
      const { ctx } = createProcurementApproverContext();
      const caller = appRouter.createCaller(ctx);
      const result = {
        success: true,
        outcome: "approved",
        status: "aprobada",
        approvalStatus: "aprobada",
        approvedItemCount: 1,
        rejectedItemCount: 0,
        totalAmount: 300000,
        currency: "HNL",
      } as const;
      const getPurchaseOrderByIdSpy = vi
        .spyOn(db, "getPurchaseOrderById")
        .mockResolvedValue(
          createApprovalReadyPurchaseOrderDetail({
            status: "pendiente_aprobacion",
            approvalStatus: "pendiente",
          })
        );
      const reviewPurchaseOrderApprovalSpy = vi
        .spyOn(db, "reviewPurchaseOrderApproval")
        .mockResolvedValue(result as any);
      const createNotificationSpy = vi
        .spyOn(db, "createNotification")
        .mockRejectedValue(new Error("notifications unavailable"));
      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);

      await expect(
        caller.purchaseOrders.reviewApproval({
          id: 4,
          confirmedElectronicDecision: true,
          decision: "approve",
          comment: "Monto revisado",
        })
      ).resolves.toEqual(result);
      expect(consoleErrorSpy).toHaveBeenCalled();

      getPurchaseOrderByIdSpy.mockRestore();
      reviewPurchaseOrderApprovalSpy.mockRestore();
      createNotificationSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    });
  });

  it("requires an explicit electronic decision before approving a purchase order", async () => {
    const caller = appRouter.createCaller(
      createProcurementApproverContext().ctx
    );
    const getPurchaseOrderByIdSpy = vi.spyOn(db, "getPurchaseOrderById");
    const reviewPurchaseOrderApprovalSpy = vi.spyOn(
      db,
      "reviewPurchaseOrderApproval"
    );

    await expect(
      caller.purchaseOrders.reviewApproval({
        id: 4,
        decision: "approve",
      } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(getPurchaseOrderByIdSpy).not.toHaveBeenCalled();
    expect(reviewPurchaseOrderApprovalSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    reviewPurchaseOrderApprovalSpy.mockRestore();
  });

  it("does not let an approver decide a PO from another project", async () => {
    await withPurchaseOrderApprovalsEnabledForTest(async () => {
      const { ctx } = createProcurementApproverContext();
      const caller = appRouter.createCaller(ctx);
      const getPurchaseOrderByIdSpy = vi
        .spyOn(db, "getPurchaseOrderById")
        .mockResolvedValue(
          createApprovalReadyPurchaseOrderDetail({
            projectId: 2,
            status: "pendiente_aprobacion",
            approvalStatus: "pendiente",
          })
        );
      const reviewPurchaseOrderApprovalSpy = vi.spyOn(
        db,
        "reviewPurchaseOrderApproval"
      );

      await expect(
        caller.purchaseOrders.reviewApproval({
          id: 4,
          confirmedElectronicDecision: true,
          decision: "approve",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(reviewPurchaseOrderApprovalSpy).not.toHaveBeenCalled();

      getPurchaseOrderByIdSpy.mockRestore();
      reviewPurchaseOrderApprovalSpy.mockRestore();
    });
  });

  it("requires a rejection reason and lets a system admin decide", async () => {
    await withPurchaseOrderApprovalsEnabledForTest(async () => {
      const approverCaller = appRouter.createCaller(
        createProcurementApproverContext().ctx
      );
      const reviewPurchaseOrderApprovalSpy = vi.spyOn(
        db,
        "reviewPurchaseOrderApproval"
      );

      await expect(
        approverCaller.purchaseOrders.reviewApproval({
          id: 4,
          confirmedElectronicDecision: true,
          decision: "reject",
          comment: "no",
          rejectedItemIds: [15],
        })
      ).rejects.toThrow(
        "El motivo de rechazo debe tener al menos 5 caracteres"
      );
      expect(reviewPurchaseOrderApprovalSpy).not.toHaveBeenCalled();

      const getPurchaseOrderByIdSpy = vi
        .spyOn(db, "getPurchaseOrderById")
        .mockResolvedValue(
          createApprovalReadyPurchaseOrderDetail({
            status: "pendiente_aprobacion",
            approvalStatus: "pendiente",
          })
        );
      reviewPurchaseOrderApprovalSpy.mockResolvedValue({
        success: true,
        outcome: "approved",
        status: "aprobada",
        approvalStatus: "aprobada",
      } as any);
      const createNotificationSpy = vi
        .spyOn(db, "createNotification")
        .mockResolvedValue({ id: 2 } as any);

      const baseAdminCaller = appRouter.createCaller(
        createUserContext({
          email: "ed_barah@hotmail.com",
          role: "admin",
          buildreqRole: "administracion_central",
        }).ctx
      );
      await expect(
        baseAdminCaller.purchaseOrders.reviewApproval({
          id: 4,
          confirmedElectronicDecision: true,
          decision: "approve",
          comment: "Orden revisada por administración",
        })
      ).resolves.toMatchObject({
        status: "aprobada",
        approvalStatus: "aprobada",
      });
      expect(reviewPurchaseOrderApprovalSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 4,
          decision: "approve",
          comment: "Orden revisada por administración",
        })
      );

      getPurchaseOrderByIdSpy.mockRestore();
      reviewPurchaseOrderApprovalSpy.mockRestore();
      createNotificationSpy.mockRestore();
    });
  });

  it("reopens a rejected PO for correction through the shared history transition", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue(
        createApprovalReadyPurchaseOrderDetail({
          status: "rechazada",
          approvalStatus: "rechazada",
        })
      );
    const reopenRejectedPurchaseOrderSpy = vi
      .spyOn(db, "reopenRejectedPurchaseOrder")
      .mockResolvedValue({
        success: true,
        status: "borrador",
        approvalStatus: null,
      } as any);

    await expect(
      caller.purchaseOrders.reopenRejected({ id: 4 })
    ).resolves.toEqual({
      success: true,
      status: "borrador",
      approvalStatus: null,
    });
    expect(reopenRejectedPurchaseOrderSpy).toHaveBeenCalledWith({
      id: 4,
      actor: ctx.user,
    });

    getPurchaseOrderByIdSpy.mockRestore();
    reopenRejectedPurchaseOrderSpy.mockRestore();
  });

  it.each(["superintendente_aprobador", "gerente"] as const)(
    "%s only lists purchase orders pending approval",
    async buildreqRole => {
      const { ctx } = createProcurementApproverContext(buildreqRole);
      const caller = appRouter.createCaller(ctx);
      const rows = [
        {
          purchaseOrder: {
            id: 1,
            projectId: 1,
            status: "pendiente_aprobacion",
            approvalStatus: "pendiente",
          },
        },
        {
          purchaseOrder: {
            id: 2,
            projectId: 1,
            status: "aprobada",
            approvalStatus: "aprobada",
          },
        },
      ] as any;
      const listPurchaseOrdersSpy = vi
        .spyOn(db, "listPurchaseOrders")
        .mockResolvedValue(rows);

      try {
        await expect(
          caller.purchaseOrders.list({ status: "aprobada" })
        ).resolves.toEqual([rows[0]]);
        expect(listPurchaseOrdersSpy).toHaveBeenCalledWith({
          projectIds: [1],
          status: "pendiente_aprobacion",
        });
      } finally {
        listPurchaseOrdersSpy.mockRestore();
      }
    }
  );

  it.each(["superintendente_aprobador", "gerente"] as const)(
    "%s cannot open a purchase order that is no longer pending approval",
    async buildreqRole => {
      const { ctx } = createProcurementApproverContext(buildreqRole);
      const caller = appRouter.createCaller(ctx);
      const getPurchaseOrderByIdSpy = vi
        .spyOn(db, "getPurchaseOrderById")
        .mockResolvedValue({
          purchaseOrder: {
            id: 4,
            projectId: 1,
            status: "aprobada",
            approvalStatus: "aprobada",
          },
          items: [],
          approvalHistory: [],
          summary: { total: 300000 },
        } as any);

      await expect(
        caller.purchaseOrders.getById({ id: 4 })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message:
          "Los aprobadores solo pueden consultar órdenes pendientes de aprobación",
      });

      getPurchaseOrderByIdSpy.mockRestore();
    }
  );

  it("changes the tax interpretation only for an editable purchase order", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          projectId: 1,
          status: "borrador",
          pricesIncludeTax: false,
        },
        items: [],
      } as any);
    const updatePricesIncludeTaxSpy = vi
      .spyOn(db, "updatePurchaseOrderPricesIncludeTax")
      .mockResolvedValue({ success: true });

    await expect(
      caller.purchaseOrders.updatePricesIncludeTax({
        id: 4,
        pricesIncludeTax: true,
      })
    ).resolves.toEqual({ success: true });

    expect(updatePricesIncludeTaxSpy).toHaveBeenCalledWith({
      purchaseOrderId: 4,
      pricesIncludeTax: true,
      changedById: 4,
    });

    getPurchaseOrderByIdSpy.mockRestore();
    updatePricesIncludeTaxSpy.mockRestore();
  });

  it("rejects commercial price edits on emitted contract lines", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: {
          id: 15,
          purchaseOrderId: 4,
          unitPrice: "100.00",
          quantity: "1.00",
          subtotal: "100.00",
          taxCode: "exe",
          additionalTaxCodes: [],
        } as any,
        purchaseOrder: {
          id: 4,
          projectId: 1,
          status: "emitida",
          currency: "USD",
          exchangeRate: "26.12345678",
          exchangeRateDate: new Date("2026-04-14T12:00:00"),
          appliesContract: true,
        } as any,
      });
    const updatePurchaseOrderItemSpy = vi
      .spyOn(db, "updatePurchaseOrderItem")
      .mockResolvedValue({ success: true });
    const createPurchaseOrderAuditLogSpy = vi
      .spyOn(db, "createPurchaseOrderAuditLog")
      .mockResolvedValue({ id: 1 } as any);

    await expect(
      caller.purchaseOrders.updateContractItemPrice({
        purchaseOrderItemId: 15,
        unitPrice: "125.50",
        note: "Ajuste aprobado",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "La edición comercial de contratos emitidos fue retirada",
    });

    expect(updatePurchaseOrderItemSpy).not.toHaveBeenCalled();
    expect(createPurchaseOrderAuditLogSpy).not.toHaveBeenCalled();

    getPurchaseOrderItemSpy.mockRestore();
    updatePurchaseOrderItemSpy.mockRestore();
    createPurchaseOrderAuditLogSpy.mockRestore();
  });

  it("rejects contract term edits after the OC is emitted", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          projectId: 1,
          status: "emitida",
          appliesContract: true,
          contractPaymentFrequency: "mensual",
          contractFirstPaymentDate: new Date("2026-01-01T12:00:00"),
          contractEndDate: new Date("2026-12-31T12:00:00"),
        },
        items: [],
      } as any);
    const updatePurchaseOrderContractTermsSpy = vi
      .spyOn(db, "updatePurchaseOrderContractTerms")
      .mockResolvedValue({ success: true } as any);

    await expect(
      caller.purchaseOrders.updateContractTerms({
        id: 4,
        appliesContract: true,
        contractPaymentFrequency: "mensual",
        contractFirstPaymentDate: "2026-01-01",
        contractEndDate: "2027-01-31",
        contractNote: "Prórroga aprobada",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "La orden de compra ya fue emitida y no permite editar lineas ni proveedor",
    });

    expect(updatePurchaseOrderContractTermsSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    updatePurchaseOrderContractTermsSpy.mockRestore();
  });

  it("Admin Central can update pricing and tax code for a PO item", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: { id: 15, purchaseOrderId: 4 } as any,
        purchaseOrder: { id: 4, projectId: 1 } as any,
      });
    const updatePurchaseOrderItemSpy = vi
      .spyOn(db, "updatePurchaseOrderItem")
      .mockResolvedValue({ success: true });

    await expect(
      caller.purchaseOrders.updateItemPricing({
        purchaseOrderItemId: 15,
        unitPrice: "125.50",
        taxCode: "isv_15",
      })
    ).resolves.toEqual({ success: true });

    expect(updatePurchaseOrderItemSpy).toHaveBeenCalledWith(
      15,
      expect.objectContaining({
        unitPrice: "125.50",
        taxCode: "isv_15",
        additionalTaxCodes: [],
        taxBreakdown: [
          expect.objectContaining({ taxCode: "isv_15", ratePercent: 15 }),
        ],
      }),
      { requireDraft: true }
    );

    getPurchaseOrderItemSpy.mockRestore();
    updatePurchaseOrderItemSpy.mockRestore();
  });

  it("Admin Central can update quantity, pricing and tax code for a PO item line", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: { id: 15, purchaseOrderId: 4, receivedQuantity: "10.00" } as any,
        purchaseOrder: { id: 4, projectId: 1 } as any,
      });
    const updatePurchaseOrderItemSpy = vi
      .spyOn(db, "updatePurchaseOrderItem")
      .mockResolvedValue({ success: true });

    await expect(
      caller.purchaseOrders.updateItemLine({
        purchaseOrderItemId: 15,
        quantity: "125.00",
        unitPrice: "125.50",
        taxCode: "isv_15",
      })
    ).resolves.toEqual({ success: true });

    expect(updatePurchaseOrderItemSpy).toHaveBeenCalledWith(
      15,
      expect.objectContaining({
        quantity: "125.00",
        unitPrice: "125.50",
        taxCode: "isv_15",
        additionalTaxCodes: [],
        taxBreakdown: [
          expect.objectContaining({
            taxCode: "isv_15",
            amount: 2353.125,
          }),
        ],
      }),
      { requireDraft: true }
    );

    getPurchaseOrderItemSpy.mockRestore();
    updatePurchaseOrderItemSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can save a fixed asset draft line", async () => {
    const { ctx } = createProjectBodegueroContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: { id: 15, purchaseOrderId: 4 } as any,
        purchaseOrder: {
          id: 4,
          projectId: 1,
          status: "borrador",
          approvalStatus: null,
        } as any,
      });
    const savePurchaseOrderFixedAssetDraftLineSpy = vi
      .spyOn(db, "savePurchaseOrderFixedAssetDraftLine")
      .mockResolvedValue({
        article: {
          id: 80,
          itemCode: "OC-006-0001",
          temporaryItemCode: "OC-006-0001",
          tipoArticulo: 3,
          fixedAssetStatus: "pendiente",
        },
        item: {
          id: 15,
          isFixedAsset: true,
          currentSapItemCode: "OC-006-0001",
        },
      } as any);

    await expect(
      caller.purchaseOrders.saveFixedAssetDraftLine({
        purchaseOrderItemId: 15,
        isLeasing: true,
        lineObservation: "Equipo asignado a gerencia",
        assetDetails: [
          {
            serialNumber: "SN-001",
            condition: "nuevo",
            color: "Negro",
            model: "OptiPlex",
            brand: "Dell",
            chassisSeries: "",
            motorSeries: "",
            plateOrCode: "PLACA-001",
          },
        ],
      })
    ).resolves.toEqual(
      expect.objectContaining({
        article: expect.objectContaining({
          temporaryItemCode: "OC-006-0001",
          fixedAssetStatus: "pendiente",
        }),
      })
    );

    expect(savePurchaseOrderFixedAssetDraftLineSpy).toHaveBeenCalledWith({
      purchaseOrderItemId: 15,
      isLeasing: true,
      lineObservation: "Equipo asignado a gerencia",
      createdById: 6,
      updatedById: 6,
      assetDetails: [
        expect.objectContaining({
          serialNumber: "SN-001",
          condition: "nuevo",
        }),
      ],
    });

    getPurchaseOrderItemSpy.mockRestore();
    savePurchaseOrderFixedAssetDraftLineSpy.mockRestore();
  });

  it("Bodeguero de Proyecto cannot reclassify an unrelated line after approval and issuance", async () => {
    const { ctx } = createProjectBodegueroContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: { id: 15, purchaseOrderId: 4 } as any,
        purchaseOrder: {
          id: 4,
          projectId: 1,
          status: "emitida",
          approvalStatus: "aprobada",
        } as any,
      });
    const orderDetailSpy = vi.spyOn(db, "getPurchaseOrderById").mockResolvedValue({
      items: [{ id: 15, isFixedAsset: false }],
    } as any);
    const savePurchaseOrderFixedAssetDraftLineSpy = vi.spyOn(
      db,
      "savePurchaseOrderFixedAssetDraftLine"
    );

    await expect(
      caller.purchaseOrders.saveFixedAssetDraftLine({
        purchaseOrderItemId: 15,
        assetDetails: [
          {
            serialNumber: "SN-002",
            condition: "nuevo",
            color: "Negro",
            model: "OptiPlex",
            brand: "Dell",
            chassisSeries: "",
            motorSeries: "",
            plateOrCode: "PLACA-002",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "Una OC que pasó por aprobación queda bloqueada; solo puede ejecutarse su emisión inmediata",
    });
    expect(savePurchaseOrderFixedAssetDraftLineSpy).not.toHaveBeenCalled();

    orderDetailSpy.mockRestore();
    getPurchaseOrderItemSpy.mockRestore();
    savePurchaseOrderFixedAssetDraftLineSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can complete the asset file after an approved order is issued", async () => {
    const { ctx } = createProjectBodegueroContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getItem = vi.spyOn(db, "getPurchaseOrderItemById").mockResolvedValue({
      item: { id: 15, purchaseOrderId: 4, isFixedAsset: true },
      purchaseOrder: { id: 4, projectId: 1, status: "emitida", approvalStatus: "aprobada" },
    } as any);
    const save = vi.spyOn(db, "savePurchaseOrderFixedAssetDraftLine").mockResolvedValue({
      article: { fixedAssetStatus: "pendiente" },
    } as any);
    try {
      const assetDetails = [{ serialNumber: "SN-002", condition: "nuevo" as const }];
      await expect(caller.purchaseOrders.saveFixedAssetDraftLine({
        purchaseOrderItemId: 15, assetDetails,
      })).resolves.toMatchObject({ article: { fixedAssetStatus: "pendiente" } });
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ purchaseOrderItemId: 15, assetDetails }));
    } finally {
      getItem.mockRestore();
      save.mockRestore();
    }
  });

  it("adjusts converted SC quantity when editing a draft PO line", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: {
          id: 15,
          purchaseOrderId: 4,
          purchaseRequestItemId: 503,
          quantity: "100.00",
          receivedQuantity: "0.00",
        } as any,
        purchaseOrder: { id: 4, projectId: 1, status: "borrador" } as any,
      });
    const getPurchaseRequestItemSpy = vi
      .spyOn(db, "getPurchaseRequestItemById")
      .mockResolvedValue({
        id: 503,
        purchaseRequestId: 35,
        quantity: "200.00",
        convertedQuantity: "100.00",
      } as any);
    const updatePurchaseOrderItemSpy = vi
      .spyOn(db, "updatePurchaseOrderItem")
      .mockResolvedValue({ success: true });
    const adjustPurchaseRequestItemConvertedQuantitySpy = vi
      .spyOn(db, "adjustPurchaseRequestItemConvertedQuantity")
      .mockResolvedValue({ purchaseRequestId: 35 } as any);
    const syncPurchaseRequestConversionStatusSpy = vi
      .spyOn(db, "syncPurchaseRequestConversionStatus")
      .mockResolvedValue("parcialmente_convertida" as any);

    await expect(
      caller.purchaseOrders.updateItemLine({
        purchaseOrderItemId: 15,
        quantity: "80.00",
        unitPrice: "125.50",
        taxCode: "exe",
      })
    ).resolves.toEqual({ success: true });

    expect(updatePurchaseOrderItemSpy).toHaveBeenCalledWith(
      15,
      expect.objectContaining({
        quantity: "80.00",
        unitPrice: "125.50",
        taxCode: "exe",
        additionalTaxCodes: [],
        taxBreakdown: [],
      }),
      { requireDraft: true }
    );
    expect(adjustPurchaseRequestItemConvertedQuantitySpy).toHaveBeenCalledWith(
      503,
      -20
    );
    expect(syncPurchaseRequestConversionStatusSpy).toHaveBeenCalledWith(35);

    getPurchaseOrderItemSpy.mockRestore();
    getPurchaseRequestItemSpy.mockRestore();
    updatePurchaseOrderItemSpy.mockRestore();
    adjustPurchaseRequestItemConvertedQuantitySpy.mockRestore();
    syncPurchaseRequestConversionStatusSpy.mockRestore();
  });

  it("does not allow reducing quantity below received quantity", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: { id: 15, purchaseOrderId: 4, receivedQuantity: "10.00" } as any,
        purchaseOrder: { id: 4, projectId: 1 } as any,
      });

    await expect(
      caller.purchaseOrders.updateItemLine({
        purchaseOrderItemId: 15,
        quantity: "9.00",
        unitPrice: "125.50",
        taxCode: "exe",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "La cantidad no puede ser menor a lo ya recibido",
    });

    getPurchaseOrderItemSpy.mockRestore();
  });

  it("does not allow editing a received purchase order line", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: { id: 15, purchaseOrderId: 4, receivedQuantity: "100.00" } as any,
        purchaseOrder: { id: 4, projectId: 1, status: "recibida" } as any,
      });

    await expect(
      caller.purchaseOrders.updateItemLine({
        purchaseOrderItemId: 15,
        quantity: "125.00",
        unitPrice: "125.50",
        taxCode: "isv_15",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "La orden de compra ya fue recibida y solo está disponible en modo lectura",
    });

    getPurchaseOrderItemSpy.mockRestore();
  });

  it("does not allow editing an emitted purchase order line", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: { id: 15, purchaseOrderId: 4, receivedQuantity: "0.00" } as any,
        purchaseOrder: { id: 4, projectId: 1, status: "emitida" } as any,
      });
    const updatePurchaseOrderItemSpy = vi
      .spyOn(db, "updatePurchaseOrderItem")
      .mockResolvedValue({ success: true });

    await expect(
      caller.purchaseOrders.updateItemLine({
        purchaseOrderItemId: 15,
        quantity: "125.00",
        unitPrice: "125.50",
        taxCode: "isv_15",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "La orden de compra ya fue emitida y no permite editar lineas ni proveedor",
    });

    expect(updatePurchaseOrderItemSpy).not.toHaveBeenCalled();

    getPurchaseOrderItemSpy.mockRestore();
    updatePurchaseOrderItemSpy.mockRestore();
  });

  it("Admin Central can delete a PO item line when there are other lines and no receipts", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: {
          id: 15,
          purchaseOrderId: 4,
          materialRequestItemId: 21,
          receivedQuantity: "0.00",
        } as any,
        purchaseOrder: { id: 4, projectId: 1 } as any,
      });
    const countPurchaseOrderItemsSpy = vi
      .spyOn(db, "countPurchaseOrderItems")
      .mockResolvedValue(1);
    const deletePurchaseOrderItemSpy = vi
      .spyOn(db, "deletePurchaseOrderItem")
      .mockResolvedValue({ success: true });
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockResolvedValue({
        id: 21,
        requestId: 9,
        assignedFlow: "compra_directa",
      } as any);
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true });
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue({ id: 88 } as any);
    const updateSupplyFlowRecordSpy = vi
      .spyOn(db, "updateSupplyFlowRecord")
      .mockResolvedValue({ success: true });
    const getRequestItemsByRequestIdSpy = vi
      .spyOn(db, "getRequestItemsByRequestId")
      .mockResolvedValue([{ id: 21, assignedFlow: null }] as any);
    const updateMaterialRequestStatusSpy = vi
      .spyOn(db, "updateMaterialRequestStatus")
      .mockResolvedValue({ success: true });
    const updatePurchaseOrderSpy = vi
      .spyOn(db, "updatePurchaseOrder")
      .mockResolvedValue({ success: true });

    await expect(
      caller.purchaseOrders.deleteItem({
        purchaseOrderItemId: 15,
      })
    ).resolves.toEqual({ success: true, orderCancelled: false });

    expect(deletePurchaseOrderItemSpy).toHaveBeenCalledWith(15, {
      requireDraft: true,
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(21, {
      assignedFlow: null,
      status: "pendiente",
    });
    expect(updateSupplyFlowRecordSpy).toHaveBeenCalledWith(88, {
      status: "cancelado",
      notes: "Flujo cancelado por eliminar la linea de la orden de compra",
    });
    expect(updateMaterialRequestStatusSpy).toHaveBeenCalledWith(
      9,
      "en_espera",
      4
    );

    getPurchaseOrderItemSpy.mockRestore();
    countPurchaseOrderItemsSpy.mockRestore();
    deletePurchaseOrderItemSpy.mockRestore();
    getRequestItemByIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    updateSupplyFlowRecordSpy.mockRestore();
    getRequestItemsByRequestIdSpy.mockRestore();
    updateMaterialRequestStatusSpy.mockRestore();
    updatePurchaseOrderSpy.mockRestore();
  });

  it("deleting the last PO item line annuls the order", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: { id: 15, purchaseOrderId: 4, receivedQuantity: "0.00" } as any,
        purchaseOrder: { id: 4, projectId: 1 } as any,
      });
    const countPurchaseOrderItemsSpy = vi
      .spyOn(db, "countPurchaseOrderItems")
      .mockResolvedValue(0);
    const deletePurchaseOrderItemSpy = vi
      .spyOn(db, "deletePurchaseOrderItem")
      .mockResolvedValue({ success: true });
    const updatePurchaseOrderSpy = vi
      .spyOn(db, "updatePurchaseOrder")
      .mockResolvedValue({ success: true });

    await expect(
      caller.purchaseOrders.deleteItem({
        purchaseOrderItemId: 15,
      })
    ).resolves.toEqual({ success: true, orderCancelled: true });

    expect(deletePurchaseOrderItemSpy).toHaveBeenCalledWith(15, {
      requireDraft: true,
    });
    expect(updatePurchaseOrderSpy).toHaveBeenCalledWith(
      4,
      {
        status: "anulada",
        emailStatus: "pendiente",
        emailedAt: null,
        emailError: "Orden anulada por eliminar su ultima linea",
      },
      { requireDraft: true }
    );

    getPurchaseOrderItemSpy.mockRestore();
    countPurchaseOrderItemsSpy.mockRestore();
    deletePurchaseOrderItemSpy.mockRestore();
    updatePurchaseOrderSpy.mockRestore();
  });

  it("does not allow deleting a PO item line from an emitted order", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: { id: 15, purchaseOrderId: 4, receivedQuantity: "0.00" } as any,
        purchaseOrder: { id: 4, projectId: 1, status: "emitida" } as any,
      });
    const deletePurchaseOrderItemSpy = vi
      .spyOn(db, "deletePurchaseOrderItem")
      .mockResolvedValue({ success: true });

    await expect(
      caller.purchaseOrders.deleteItem({
        purchaseOrderItemId: 15,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "La orden de compra ya fue emitida y no permite editar lineas ni proveedor",
    });

    expect(deletePurchaseOrderItemSpy).not.toHaveBeenCalled();

    getPurchaseOrderItemSpy.mockRestore();
    deletePurchaseOrderItemSpy.mockRestore();
  });

  it("cancelOrder annuls the PO and releases direct purchase items back to the request", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
          currency: "USD",
          exchangeRate: "26.12345678",
          exchangeRateDate: new Date("2026-04-14T12:00:00"),
        },
        items: [
          { id: 15, materialRequestItemId: 21, receivedQuantity: "0.00" },
          { id: 16, materialRequestItemId: 22, receivedQuantity: "0.00" },
        ],
      } as any);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockImplementation(
        async (id: number) =>
          ({
            21: { id: 21, requestId: 9, assignedFlow: "compra_directa" },
            22: { id: 22, requestId: 9, assignedFlow: "compra_directa" },
          })[id] as any
      );
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true });
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockImplementation(
        async ({ requestItemId }: { requestItemId: number }) =>
          ({ id: requestItemId + 100 }) as any
      );
    const updateSupplyFlowRecordSpy = vi
      .spyOn(db, "updateSupplyFlowRecord")
      .mockResolvedValue({ success: true });
    const getRequestItemsByRequestIdSpy = vi
      .spyOn(db, "getRequestItemsByRequestId")
      .mockResolvedValue([
        { id: 21, assignedFlow: null },
        { id: 22, assignedFlow: null },
      ] as any);
    const updateMaterialRequestStatusSpy = vi
      .spyOn(db, "updateMaterialRequestStatus")
      .mockResolvedValue({ success: true });
    const cancelPurchaseOrderSpy = vi
      .spyOn(db, "cancelPurchaseOrder")
      .mockResolvedValue({ success: true });

    await expect(
      caller.purchaseOrders.cancelOrder({
        id: 4,
      })
    ).resolves.toEqual({ success: true });

    expect(updateRequestItemSpy).toHaveBeenCalledWith(21, {
      assignedFlow: null,
      status: "pendiente",
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(22, {
      assignedFlow: null,
      status: "pendiente",
    });
    expect(updateSupplyFlowRecordSpy).toHaveBeenCalledWith(121, {
      status: "cancelado",
      notes: "Flujo cancelado por anular la orden OC-2026-0005",
    });
    expect(updateSupplyFlowRecordSpy).toHaveBeenCalledWith(122, {
      status: "cancelado",
      notes: "Flujo cancelado por anular la orden OC-2026-0005",
    });
    expect(updateMaterialRequestStatusSpy).toHaveBeenCalledWith(
      9,
      "en_espera",
      4
    );
    expect(cancelPurchaseOrderSpy).toHaveBeenCalledWith(4, 4);

    getPurchaseOrderByIdSpy.mockRestore();
    getRequestItemByIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    updateSupplyFlowRecordSpy.mockRestore();
    getRequestItemsByRequestIdSpy.mockRestore();
    updateMaterialRequestStatusSpy.mockRestore();
    cancelPurchaseOrderSpy.mockRestore();
  });

  it("cancelOrder returns draft PO quantities to the source purchase request", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 8,
          orderNumber: "OC-2026-0088",
          projectId: 1,
          status: "borrador",
          classification: "oc",
        },
        items: [
          {
            id: 81,
            materialRequestItemId: null,
            purchaseRequestItemId: 503,
            quantity: "100.00",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const cancelPurchaseOrderSpy = vi
      .spyOn(db, "cancelPurchaseOrder")
      .mockResolvedValue({ success: true });
    const adjustPurchaseRequestItemConvertedQuantitySpy = vi
      .spyOn(db, "adjustPurchaseRequestItemConvertedQuantity")
      .mockResolvedValue({ purchaseRequestId: 35 } as any);
    const syncPurchaseRequestConversionStatusSpy = vi
      .spyOn(db, "syncPurchaseRequestConversionStatus")
      .mockResolvedValue("pendiente" as any);

    await expect(
      caller.purchaseOrders.cancelOrder({
        id: 8,
      })
    ).resolves.toEqual({ success: true });

    expect(adjustPurchaseRequestItemConvertedQuantitySpy).toHaveBeenCalledWith(
      503,
      -100
    );
    expect(syncPurchaseRequestConversionStatusSpy).toHaveBeenCalledWith(35);
    expect(cancelPurchaseOrderSpy).toHaveBeenCalledWith(8, 4);

    getPurchaseOrderByIdSpy.mockRestore();
    cancelPurchaseOrderSpy.mockRestore();
    adjustPurchaseRequestItemConvertedQuantitySpy.mockRestore();
    syncPurchaseRequestConversionStatusSpy.mockRestore();
  });

  it("sendToSupplier emits the PO without emailing the provider", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "borrador",
          supplierId: 7,
          paymentMethod: "linea_credito",
          currency: "HNL",
          pricesIncludeTax: false,
        },
        items: [
          {
            id: 15,
            quantity: "1.00",
            unitPrice: "125.50",
            subtotal: "125.50",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const issuePurchaseOrderSpy = vi
      .spyOn(db, "issuePurchaseOrder")
      .mockResolvedValue({
        success: true,
        status: "emitida",
        approvalStatus: "no_requiere",
        totalAmount: 125.5,
        currency: "HNL",
      } as any);
    const sendPurchaseOrderEmailSpy = vi
      .spyOn(db, "sendPurchaseOrderEmail")
      .mockResolvedValue({ success: true } as any);

    await expect(
      caller.purchaseOrders.sendToSupplier({
        id: 4,
        confirmedElectronicSeal: true,
      })
    ).resolves.toEqual({
      success: true,
      status: "emitida",
      approvalStatus: "no_requiere",
      totalAmount: 125.5,
      currency: "HNL",
    });

    expect(issuePurchaseOrderSpy).toHaveBeenCalledWith({
      id: 4,
      actor: ctx.user,
    });
    expect(sendPurchaseOrderEmailSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    issuePurchaseOrderSpy.mockRestore();
    sendPurchaseOrderEmailSpy.mockRestore();
  });

  it("requires explicit confirmation before issuing and sealing a purchase order", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi.spyOn(db, "getPurchaseOrderById");
    const issuePurchaseOrderSpy = vi.spyOn(db, "issuePurchaseOrder");

    await expect(
      caller.purchaseOrders.sendToSupplier({ id: 4 } as any)
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(getPurchaseOrderByIdSpy).not.toHaveBeenCalled();
    expect(issuePurchaseOrderSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    issuePurchaseOrderSpy.mockRestore();
  });

  it("verifies a purchase order seal without an authenticated session", async () => {
    const publicContext = {
      ...createUserContext().ctx,
      user: null,
    } as TrpcContext;
    const caller = appRouter.createCaller(publicContext);
    const signedAt = new Date("2026-08-04T16:30:00.000Z");
    const sealedAt = new Date("2026-08-04T16:35:00.000Z");
    const verification = {
      status: "valid" as const,
      orderNumber: "OC-006-00000009",
      totalAmount: 200,
      currency: "HNL" as const,
      signerName: "Maria Jose Aprobadora",
      signerRole: "Gerente",
      signedAt,
      sealedAt,
      sealType: "approval" as const,
      verificationCode: "OC-0123456789ABCDEF",
      officialPdfHash: "a".repeat(64),
      supplierName: "NO DEBE SER PUBLICO",
      projectName: "NO DEBE SER PUBLICO",
    };
    const verifyPurchaseOrderDigitalSealSpy = vi
      .spyOn(db, "verifyPurchaseOrderDigitalSeal")
      .mockResolvedValue(verification);

    await expect(
      caller.purchaseOrders.verifySeal({ token: "x".repeat(43) })
    ).resolves.toEqual({
      status: verification.status,
      orderNumber: verification.orderNumber,
      totalAmount: verification.totalAmount,
      currency: verification.currency,
      signerName: verification.signerName,
      signerRole: verification.signerRole,
      signedAt,
      sealedAt,
      sealType: verification.sealType,
      verificationCode: verification.verificationCode,
      officialPdfHash: verification.officialPdfHash,
    });
    expect(verifyPurchaseOrderDigitalSealSpy).toHaveBeenCalledWith(
      "x".repeat(43)
    );

    verifyPurchaseOrderDigitalSealSpy.mockRestore();
  });

  it("returns no purchase order information for an unknown seal token", async () => {
    const publicContext = {
      ...createUserContext().ctx,
      user: null,
    } as TrpcContext;
    const caller = appRouter.createCaller(publicContext);
    const verifyPurchaseOrderDigitalSealSpy = vi
      .spyOn(db, "verifyPurchaseOrderDigitalSeal")
      .mockResolvedValue(undefined);

    await expect(
      caller.purchaseOrders.verifySeal({ token: "z".repeat(43) })
    ).resolves.toBeNull();

    verifyPurchaseOrderDigitalSealSpy.mockRestore();
  });

  it("rejects malformed seal tokens before attempting a database lookup", async () => {
    await expect(
      db.verifyPurchaseOrderDigitalSeal("token-invalido")
    ).resolves.toBeUndefined();
  });

  it.skipIf(PROCUREMENT_APPROVALS_ENABLED)(
    "sendToSupplier emits a high-value draft PO directly while approvals are disabled",
    async () => {
      const { ctx } = createAdminCentralContext();
      const caller = appRouter.createCaller(ctx);
      const getPurchaseOrderByIdSpy = vi
        .spyOn(db, "getPurchaseOrderById")
        .mockResolvedValue({
          purchaseOrder: {
            id: 4,
            orderNumber: "OC-2026-0005",
            projectId: 1,
            status: "borrador",
            approvalStatus: null,
            supplierId: 7,
            paymentMethod: "linea_credito",
            currency: "HNL",
            pricesIncludeTax: false,
          },
          items: [
            {
              id: 15,
              quantity: "1.00",
              unitPrice: "300000.00",
              subtotal: "300000.00",
              receivedQuantity: "0.00",
            },
          ],
        } as any);
      const issuePurchaseOrderSpy = vi
        .spyOn(db, "issuePurchaseOrder")
        .mockResolvedValue({
          success: true,
          status: "emitida",
          approvalStatus: "no_requiere",
          totalAmount: 300000,
          currency: "HNL",
        } as any);

      await expect(
        caller.purchaseOrders.sendToSupplier({
          id: 4,
          confirmedElectronicSeal: true,
        })
      ).resolves.toEqual({
        success: true,
        status: "emitida",
        approvalStatus: "no_requiere",
        totalAmount: 300000,
        currency: "HNL",
      });
      expect(issuePurchaseOrderSpy).toHaveBeenCalledWith({
        id: 4,
        actor: ctx.user,
      });

      getPurchaseOrderByIdSpy.mockRestore();
      issuePurchaseOrderSpy.mockRestore();
    }
  );

  it("sendToSupplier emits an approved PO through the approved snapshot path", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "aprobada",
          approvalStatus: "aprobada",
          supplierId: 7,
          paymentMethod: "linea_credito",
          currency: "HNL",
          pricesIncludeTax: false,
        },
        items: [
          {
            id: 15,
            quantity: "1.00",
            unitPrice: "300000.00",
            subtotal: "300000.00",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const issuePurchaseOrderSpy = vi
      .spyOn(db, "issuePurchaseOrder")
      .mockResolvedValue({
        success: true,
        status: "emitida",
        approvalStatus: "aprobada",
        totalAmount: 300000,
        currency: "HNL",
      } as any);

    await expect(
      caller.purchaseOrders.sendToSupplier({
        id: 4,
        confirmedElectronicSeal: true,
      })
    ).resolves.toEqual({
      success: true,
      status: "emitida",
      approvalStatus: "aprobada",
      totalAmount: 300000,
      currency: "HNL",
    });
    expect(issuePurchaseOrderSpy).toHaveBeenCalledWith({
      id: 4,
      actor: ctx.user,
    });

    getPurchaseOrderByIdSpy.mockRestore();
    issuePurchaseOrderSpy.mockRestore();
  });

  it("sendToSupplier propagates an approved snapshot mismatch", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "aprobada",
          approvalStatus: "aprobada",
          supplierId: 7,
          paymentMethod: "linea_credito",
          currency: "USD",
          exchangeRate: "26.10",
          exchangeRateDate: new Date("2026-07-14T12:00:00Z"),
          pricesIncludeTax: false,
        },
        items: [
          {
            id: 15,
            quantity: "1.00",
            unitPrice: "12000.00",
            subtotal: "12000.00",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const issuePurchaseOrderSpy = vi
      .spyOn(db, "issuePurchaseOrder")
      .mockRejectedValue(
        new Error("El monto o la moneda no coincide con el snapshot aprobado")
      );

    await expect(
      caller.purchaseOrders.sendToSupplier({
        id: 4,
        confirmedElectronicSeal: true,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "El monto o la moneda no coincide con el snapshot aprobado",
    });

    getPurchaseOrderByIdSpy.mockRestore();
    issuePurchaseOrderSpy.mockRestore();
  });

  it("does not allow emitting a PO without supplier", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "borrador",
          supplierId: null,
          currency: "HNL",
        },
        items: [
          {
            id: 15,
            quantity: "1.00",
            unitPrice: "125.50",
            subtotal: "125.50",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const issuePurchaseOrderSpy = vi.spyOn(db, "issuePurchaseOrder");

    await expect(
      caller.purchaseOrders.sendToSupplier({
        id: 4,
        confirmedElectronicSeal: true,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Seleccione un proveedor antes de emitir la OC",
    });
    expect(issuePurchaseOrderSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    issuePurchaseOrderSpy.mockRestore();
  });

  it("does not allow emitting a direct purchase PO without payment method", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "borrador",
          supplierId: 7,
          purchaseType: "compra_directa",
          paymentMethod: null,
          currency: "HNL",
        },
        directPurchasePaymentMethod: null,
        items: [
          {
            id: 15,
            quantity: "1.00",
            unitPrice: "125.50",
            subtotal: "125.50",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const issuePurchaseOrderSpy = vi.spyOn(db, "issuePurchaseOrder");

    await expect(
      caller.purchaseOrders.sendToSupplier({
        id: 4,
        confirmedElectronicSeal: true,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Seleccione el método de pago para la orden de compra",
    });
    expect(issuePurchaseOrderSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    issuePurchaseOrderSpy.mockRestore();
  });

  it("does not allow emitting a PO with zero unit prices", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "borrador",
          supplierId: 7,
          paymentMethod: "linea_credito",
          currency: "HNL",
        },
        items: [
          {
            id: 15,
            quantity: "1.00",
            unitPrice: "0.00",
            subtotal: "0.00",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const issuePurchaseOrderSpy = vi.spyOn(db, "issuePurchaseOrder");

    await expect(
      caller.purchaseOrders.sendToSupplier({
        id: 4,
        confirmedElectronicSeal: true,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "Ingrese precio unitario y subtotal mayores que cero antes de emitir la OC",
    });
    expect(issuePurchaseOrderSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    issuePurchaseOrderSpy.mockRestore();
  });

  it("returns the same sealed issuance on an idempotent retry", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
          approvalStatus: "no_requiere",
          currency: "HNL",
        },
        digitalSeal: {
          verificationCode: "OC-0123456789ABCDEF",
        },
        items: [{ id: 15, receivedQuantity: "0.00" }],
      } as any);
    const result = {
      success: true,
      alreadyIssued: true,
      status: "emitida",
      approvalStatus: "no_requiere",
      totalAmount: 125.5,
      currency: "HNL",
      verificationCode: "OC-0123456789ABCDEF",
      officialPdfHash: "a".repeat(64),
    };
    const issuePurchaseOrderSpy = vi
      .spyOn(db, "issuePurchaseOrder")
      .mockResolvedValue(result as any);

    await expect(
      caller.purchaseOrders.sendToSupplier({
        id: 4,
        confirmedElectronicSeal: true,
      })
    ).resolves.toEqual(result);
    expect(issuePurchaseOrderSpy).toHaveBeenCalledWith({
      id: 4,
      actor: ctx.user,
    });

    getPurchaseOrderByIdSpy.mockRestore();
    issuePurchaseOrderSpy.mockRestore();
  });

  it("does not allow emitting an already emitted legacy PO", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
          currency: "HNL",
          pricesIncludeTax: true,
        },
        items: [{ id: 15, receivedQuantity: "0.00" }],
      } as any);
    const issuePurchaseOrderSpy = vi.spyOn(db, "issuePurchaseOrder");

    await expect(
      caller.purchaseOrders.sendToSupplier({
        id: 4,
        confirmedElectronicSeal: true,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "La orden de compra ya fue emitida",
    });

    expect(issuePurchaseOrderSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    issuePurchaseOrderSpy.mockRestore();
  });

  it("does not allow emitting a PO that already has receptions", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "recibida",
        },
        items: [{ id: 15, receivedQuantity: "10.00" }],
      } as any);
    const issuePurchaseOrderSpy = vi.spyOn(db, "issuePurchaseOrder");

    await expect(
      caller.purchaseOrders.sendToSupplier({
        id: 4,
        confirmedElectronicSeal: true,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "No se puede emitir una orden que ya tiene recepciones registradas",
    });

    expect(issuePurchaseOrderSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    issuePurchaseOrderSpy.mockRestore();
  });

  it("adds the BORRADOR watermark only when the procurement PDF is still a draft", () => {
    const draftPdf = buildProcurementPdfBase64({
      title: "Orden de Compra",
      documentNumber: "OC-2026-0002",
      badgeText: "OC",
      primaryFields: [
        { label: "Proyecto", value: "004 - CA5" },
        { label: "Proveedor", value: "Proveedor pendiente" },
      ],
      secondaryFields: [
        { label: "Clasificación", value: "OC" },
        { label: "Fecha necesaria", value: "18/04/2026" },
        { label: "Generado", value: "15/04/2026" },
      ],
      items: [
        {
          description: "ACEITE HTF UNIVERSAL",
          quantityLabel: "10 und",
          amountLabel: "L 0.00",
        },
      ],
      generatedLabel: "15/04/2026",
      footerNote: "Documento generado en borrador por BuildReq.",
      watermarkText: "BORRADOR",
    });

    const emittedPdf = buildProcurementPdfBase64({
      title: "Orden de Compra",
      documentNumber: "OC-2026-0002",
      badgeText: "OC",
      primaryFields: [
        { label: "Proyecto", value: "004 - CA5" },
        { label: "Proveedor", value: "Proveedor pendiente" },
      ],
      secondaryFields: [
        { label: "Clasificación", value: "OC" },
        { label: "Fecha necesaria", value: "18/04/2026" },
        { label: "Generado", value: "15/04/2026" },
      ],
      items: [
        {
          description: "ACEITE HTF UNIVERSAL",
          quantityLabel: "10 und",
          amountLabel: "L 0.00",
        },
      ],
      generatedLabel: "15/04/2026",
      footerNote: "Orden emitida automáticamente por BuildReq.",
    });

    const draftPdfText = Buffer.from(draftPdf, "base64").toString("latin1");
    const emittedPdfText = Buffer.from(emittedPdf, "base64").toString("latin1");
    const encodedWatermark = Buffer.from("BORRADOR", "latin1")
      .toString("hex")
      .toUpperCase();

    expect(draftPdfText).toContain(`<${encodedWatermark}> Tj`);
    expect(draftPdfText).toContain("/Subtype /Image");
    expect(draftPdfText).toContain("/HehLogo Do");
    expect(emittedPdfText).not.toContain(`<${encodedWatermark}> Tj`);
    expect(emittedPdfText).toContain("/Subtype /Image");
    expect(emittedPdfText).toContain("/HehLogo Do");
  });

  it("prints the preferred supplier contact as the purchase order sales advisor", () => {
    const salesAdvisorLabel = "ANA JOAQUINA MUNOZ";
    const pdf = buildPurchaseOrderPrintPdfBase64({
      orderNumber: "CD-006-00000006",
      orderId: "88",
      projectLabel: "006 CA5 - MANTENIMIENTO PERIODICO",
      supplierLabel: "LARACH Y CIA S DE RL DE CV",
      createdDateLabel: "26/05/2026",
      destinationLabel: "CA5 - MANTENIMIENTO PERIODICO",
      deliveryDateLabel: "31/05/2026",
      requestedByLabel: "Edwin Barahona",
      salesAdvisorLabel,
      observations: "Compra directa por Linea de credito",
      quoteLabel: "-",
      items: [
        {
          itemNumber: "1",
          description: "MASCARILLA MEDIA CARA GASES DOBLE FILTRO",
          partNumber: "05050100046",
          quantityLabel: "30",
          unitPriceLabel: "450.00",
          subtotalLabel: "13,500.00",
        },
      ],
      summaryRows: [
        { label: "Subtotal", value: "13,500.00" },
        { label: "ISV 15%", value: "2,025.00" },
        { label: "Total", value: "15,525.00", emphasized: true },
        { label: "(-) Ret. ISV", value: "0.00" },
        { label: "(-) Ret. ISR y Hon.", value: "0.00" },
        { label: "Neto Pagar", value: "15,525.00", emphasized: true },
      ],
    });

    const pdfText = Buffer.from(pdf, "base64").toString("latin1");
    const encodedSalesAdvisor = Buffer.from(salesAdvisorLabel, "latin1")
      .toString("hex")
      .toUpperCase();
    const encodedOrderLabel = Buffer.from("Pedido:", "latin1")
      .toString("hex")
      .toUpperCase();
    const encodedQuoteLabel = Buffer.from("Cotización:", "latin1")
      .toString("hex")
      .toUpperCase();
    const encodedAuthorizedByLabel = Buffer.from("Autorizado por:", "latin1")
      .toString("hex")
      .toUpperCase();

    expect(pdfText).toContain(`<${encodedSalesAdvisor}> Tj`);
    expect(pdfText).not.toContain(`<${encodedOrderLabel}> Tj`);
    expect(pdfText).not.toContain(`<${encodedQuoteLabel}> Tj`);
    expect(pdfText).not.toContain(`<${encodedAuthorizedByLabel}> Tj`);
    expect(pdfText).toContain("/Subtype /Image");
  });

  it("wraps a long purchase order supplier name over two lines", () => {
    const pdf = buildPurchaseOrderPrintPdfBase64({
      orderNumber: "OC-010-00000082",
      orderId: "479",
      projectLabel: "010 Sistema de Agua Potable San Jose",
      supplierLabel:
        "SUMINISTROS ASESORIA Y MANTENIMIENTO DE EQUIPO CONTRA INCENDIO S DE RL DE CV",
      createdDateLabel: "22/07/2026",
      deliveryDateLabel: "15/07/2026",
      requestedByLabel: "WILSON OSWALDO MOLINA VARGAS",
      items: [],
      summaryRows: [],
    });

    const pdfText = Buffer.from(pdf, "base64").toString("latin1");
    const encodeText = (value: string) =>
      Buffer.from(value, "latin1").toString("hex").toUpperCase();
    const firstLine = encodeText(
      "SUMINISTROS ASESORIA Y MANTENIMIENTO DE EQUIPO CONTRA"
    );
    const secondLine = encodeText("INCENDIO S DE RL DE CV");

    expect(pdfText).toContain(`<${firstLine}> Tj`);
    expect(pdfText).toContain(`<${secondLine}> Tj`);
  });

  it("prints a verifiable electronic seal and detects a modified PDF hash", () => {
    const signerName = "MARIA JOSE APROBADORA";
    const verificationCode = "OC-0123456789ABCDEF";
    const payloadHash = "a".repeat(64);
    const pdf = buildPurchaseOrderPrintPdfBase64({
      orderNumber: "OC-006-00000009",
      orderId: "99",
      projectLabel: "006 CA5 - MANTENIMIENTO PERIODICO",
      supplierLabel: "PROVEEDOR DE PRUEBA",
      createdDateLabel: "04/08/2026",
      deliveryDateLabel: "08/08/2026",
      requestedByLabel: "SOLICITANTE DE PRUEBA",
      preparedByLabel: "EMISOR DE PRUEBA",
      salesAdvisorLabel: "-",
      observations: "Documento oficial de prueba",
      quoteLabel: "-",
      items: [
        {
          itemNumber: "1",
          description: "MATERIAL DE PRUEBA",
          partNumber: "TEST-001",
          quantityLabel: "2",
          unitPriceLabel: "100.00",
          subtotalLabel: "200.00",
        },
      ],
      summaryRows: [
        { label: "Sub-total L.", value: "200.00" },
        { label: "Total a pagar L.", value: "200.00", emphasized: true },
      ],
      digitalSeal: {
        verificationUrl:
          "https://buildreq.example/verificar/oc/abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
        verificationCode,
        signerName,
        signerRole: "Gerente",
        signedDateLabel: "Firmado: 04/08/2026 10:30",
        sealTypeLabel: "APROBACIÓN REGISTRADA",
        payloadHash,
      },
    });
    const pdfBytes = Buffer.from(pdf, "base64");
    const pdfText = pdfBytes.toString("latin1");
    const encodePdfText = (value: string) =>
      Buffer.from(value, "latin1").toString("hex").toUpperCase();
    const officialHash = createHash("sha256").update(pdfBytes).digest("hex");
    const modifiedHash = createHash("sha256")
      .update(Buffer.concat([pdfBytes, Buffer.from("modified")]))
      .digest("hex");

    expect(pdfText).toContain(`<${encodePdfText(signerName)}> Tj`);
    expect(pdfText).toContain(encodePdfText(verificationCode));
    expect(pdfText).toContain(
      `<${encodePdfText("SELLO ELECTRÓNICO VERIFICABLE")}> Tj`
    );
    expect(pdfText.indexOf(encodePdfText("Tomar Nota:"))).toBeLessThan(
      pdfText.indexOf(encodePdfText("SELLO ELECTRÓNICO VERIFICABLE"))
    );
    expect((pdfText.match(/ re\s+f/g) ?? []).length).toBeGreaterThan(100);
    expect(modifiedHash).not.toBe(officialHash);
  });

  it("prints the ANULADA watermark on cancelled purchase orders", () => {
    const pdf = buildPurchaseOrderPrintPdfBase64({
      orderNumber: "OC-018-00000078",
      orderId: "599",
      projectLabel: "018 CA 6 - PINARES DE UYUCA - EL ZAMORANO",
      supplierLabel: "Proveedor pendiente",
      createdDateLabel: "24/07/2026",
      deliveryDateLabel: "29/07/2026",
      requestedByLabel: "BAYRON ISAAC ARAMBU TREJO",
      salesAdvisorLabel: "-",
      observations: "MEJORAS MOTOCARGADOR",
      quoteLabel: "-",
      watermarkText: "ANULADA",
      items: [
        {
          itemNumber: "1",
          description: "HILO DE CORTE REDONDO ROJO 2.7X69",
          partNumber: "9302571",
          quantityLabel: "1",
          unitPriceLabel: "0.00",
          subtotalLabel: "0.00",
        },
      ],
      summaryRows: [
        { label: "Subtotal", value: "0.00" },
        { label: "Total", value: "0.00", emphasized: true },
      ],
    });

    const pdfText = Buffer.from(pdf, "base64").toString("latin1");
    const encodedWatermark = Buffer.from("ANULADA", "latin1")
      .toString("hex")
      .toUpperCase();

    expect(pdfText).toContain(`<${encodedWatermark}> Tj`);
  });

  it("prints the actual direct purchase payment method on purchase orders", () => {
    expect(formatPurchaseOrderPaymentMethodPrintLabel("linea_credito")).toBe(
      "CREDITO"
    );
    expect(formatPurchaseOrderPaymentMethodPrintLabel("fondo_proyecto")).toBe(
      "EFECTIVO"
    );
    expect(formatPurchaseOrderPaymentMethodPrintLabel("caja_chica")).toBe(
      "EFECTIVO"
    );

    const pdf = buildPurchaseOrderPrintPdfBase64({
      orderNumber: "CD-010-00000011",
      orderId: "11",
      projectLabel: "010 SISTEMA DE AGUA POTABLE SAN JOSE",
      supplierLabel: "OPERADORA DEL ORIENTE SA CV",
      createdDateLabel: "10/07/2026",
      destinationLabel: "010 SISTEMA DE AGUA POTABLE SAN JOSE",
      deliveryDateLabel: "13/07/2026",
      paymentMethodLabel: "EFECTIVO",
      requestedByLabel: "WILSON OSWALDO MOLINA VARGAS",
      preparedByLabel: "EDWIN BARAHONA",
      originalRequestLabel: "REQ-010-00000016",
      salesAdvisorLabel: "-",
      observations: "COMPRA DE VIVERES",
      quoteLabel: "-",
      items: [
        {
          itemNumber: "1",
          description: "SUMINISTRO DE VIVERES",
          destinationLabel: "Subproyecto: 010-17 - 0201 ALIMENTACION",
          partNumber: "999-02-0201-020199-02019901",
          quantityLabel: "1",
          unitPriceLabel: "57,269.02",
          subtotalLabel: "57,269.02",
        },
      ],
      summaryRows: [
        { label: "Sub-total L.", value: "57,269.02" },
        { label: "Total a pagar L.", value: "57,269.02", emphasized: true },
      ],
    });

    const pdfText = Buffer.from(pdf, "base64").toString("latin1");
    const encodedCash = Buffer.from("EFECTIVO", "latin1")
      .toString("hex")
      .toUpperCase();
    const encodedCredit = Buffer.from("CREDITO", "latin1")
      .toString("hex")
      .toUpperCase();

    expect(pdfText).toContain(`<${encodedCash}> Tj`);
    expect(pdfText).not.toContain(`<${encodedCredit}> Tj`);
  });

  it("prints the preparation and authorization signature labels", () => {
    const requestedByLabel = "WILSON MOLINA";
    const preparedByLabel = "SUYAPA LIZETH LOPEZ PEREZ";
    const pdf = buildPurchaseOrderPrintPdfBase64({
      orderNumber: "OC-010-00000011",
      orderId: "11",
      projectLabel: "010 SISTEMA DE AGUA POTABLE SAN JOSE",
      supplierLabel: "LAZARUS Y LAZARUS SA DE CV",
      createdDateLabel: "26/06/2026",
      destinationLabel: "010 SISTEMA DE AGUA POTABLE SAN JOSE",
      deliveryDateLabel: "21/06/2026",
      requestedByLabel,
      preparedByLabel,
      originalRequestLabel: "REQ-010-00000021",
      salesAdvisorLabel: "-",
      observations: "ENTREGAR EN PLANTEL",
      quoteLabel: "-",
      items: [
        {
          itemNumber: "1",
          description: "ADITIVO ADMIX DX2",
          destinationLabel: "Activo fijo: AFMAQ00077 - CONCRETERA",
          partNumber: "SNP7067",
          quantityLabel: "2",
          unitPriceLabel: "30,200.00",
          subtotalLabel: "60,400.00",
        },
      ],
      summaryRows: [
        { label: "Sub-total L.", value: "60,400.00" },
        { label: "I.S.V. 15% L.", value: "9,060.00" },
        { label: "Total a pagar L.", value: "69,460.00", emphasized: true },
      ],
    });

    const pdfText = Buffer.from(pdf, "base64").toString("latin1");
    const encodedRequestedBy = Buffer.from(requestedByLabel, "latin1")
      .toString("hex")
      .toUpperCase();
    const encodedPreparedByLine = Buffer.from(
      `Elaborado por: ${preparedByLabel}`,
      "latin1"
    )
      .toString("hex")
      .toUpperCase();
    const encodedAuthorizedBy = Buffer.from("Autorizado por:", "latin1")
      .toString("hex")
      .toUpperCase();

    const requestedByOccurrences =
      pdfText.match(new RegExp(`<${encodedRequestedBy}> Tj`, "g"))?.length ?? 0;
    expect(requestedByOccurrences).toBe(1);
    expect(
      pdfText.match(new RegExp(`<${encodedPreparedByLine}> Tj`, "g"))?.length ??
        0
    ).toBe(1);
    expect(
      pdfText.match(new RegExp(`<${encodedAuthorizedBy}> Tj`, "g"))?.length ?? 0
    ).toBe(1);
  });
});

// ============================================================
// Tests: Receipts
// ============================================================
describe("BuildReq - Receipts", () => {
  beforeEach(() => {
    vi.spyOn(db, "listProjectWarehouses").mockResolvedValue([
      DEFAULT_PROJECT_WAREHOUSE,
    ] as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("denies receipt reads and mutations to procurement approvers even with base admin role", async () => {
    const receiptItem = {
      sourceItemId: 15,
      itemName: "CEMENTO GRANEL",
      quantityExpected: "1.00",
      quantityReceived: "1.00",
      unit: "und",
    };

    for (const buildreqRole of [
      "superintendente_aprobador",
      "gerente",
    ] as const) {
      const { ctx } = createProcurementApproverContext(buildreqRole, {
        role: "admin",
      });
      const caller = appRouter.createCaller(ctx);

      await expect(caller.receipts.list({})).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        caller.receipts.saveDraft({
          sourceType: "purchase_order",
          sourceId: 4,
          projectId: 1,
          items: [receiptItem],
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller.receipts.register({
          sourceType: "purchase_order",
          sourceId: 4,
          projectId: 1,
          isFiscalDocument: false,
          postingDate: "2026-04-15",
          items: [receiptItem],
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("saves or updates a receipt draft for an approved and issued purchase order", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
          approvalStatus: "aprobada",
          currency: "HNL",
          pricesIncludeTax: true,
        },
        items: [
          {
            id: 15,
            itemName: "COMPUTADORA ESCRITORIO",
            quantity: "1.00",
            receivedQuantity: "0.00",
            targetType: "activo_fijo",
            fixedAssetSapItemCode: "AF-001",
            fixedAssetName: "Equipo administración",
          },
        ],
      } as any);
    const saveReceiptDraftSpy = vi
      .spyOn(db, "saveReceiptDraft")
      .mockResolvedValue({
        id: 9,
        receiptNumber: "RC-006-0001",
        status: "borrador",
        updated: false,
      } as any);

    await expect(
      caller.receipts.saveDraft({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        isFiscalDocument: true,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "COMPUTADORA ESCRITORIO",
            quantityExpected: "1.00",
            quantityReceived: "1",
            unit: "und",
            unitPrice: "1000.00",
            notes: "Activo temporal",
            targetType: "activo_fijo",
            fixedAssetSapItemCode: "AF-001",
            fixedAssetName: "Equipo administración",
            isFixedAsset: true,
            isLeasing: true,
            assetDetails: [
              {
                serialNumber: "SN-001",
                condition: "nuevo",
                color: "Negro",
              },
            ],
          },
        ],
      })
    ).resolves.toEqual(
      expect.objectContaining({
        status: "borrador",
        receiptNumber: "RC-006-0001",
      })
    );

    expect(saveReceiptDraftSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        receivedById: 6,
        pricesIncludeTax: true,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          sourceItemId: 15,
          targetType: "activo_fijo",
          fixedAssetSapItemCode: "AF-001",
          fixedAssetName: "Equipo administración",
          isFixedAsset: true,
          isLeasing: true,
          assetDetails: [
            expect.objectContaining({
              serialNumber: "SN-001",
              condition: "nuevo",
            }),
          ],
        }),
      ])
    );

    getPurchaseOrderByIdSpy.mockRestore();
    saveReceiptDraftSpy.mockRestore();
  });

  it("keeps receipt draft storage location per inventory line", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
        },
        items: [
          {
            id: 16,
            itemName: "CODO PVC DRENAJE 4X90",
            quantity: "6.00",
            receivedQuantity: "0.00",
            currentSapItemCode: "050200037",
            unit: "UNIDAD",
          },
        ],
      } as any);
    const saveReceiptDraftSpy = vi
      .spyOn(db, "saveReceiptDraft")
      .mockResolvedValue({
        id: 10,
        receiptNumber: "RC-006-0002",
        status: "borrador",
        updated: false,
      } as any);

    await expect(
      caller.receipts.saveDraft({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        isFiscalDocument: true,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 16,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            storageLocation: " 2C1 ",
            itemName: "CODO PVC DRENAJE 4X90",
            quantityExpected: "6.00",
            quantityReceived: "6.00",
            unit: "UNIDAD",
            unitPrice: "10.00",
          },
        ],
      })
    ).resolves.toEqual(
      expect.objectContaining({
        status: "borrador",
        receiptNumber: "RC-006-0002",
      })
    );

    expect(saveReceiptDraftSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          sourceItemId: 16,
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          storageLocation: "2C1",
          quantityReceived: "6.00",
        }),
      ])
    );

    getPurchaseOrderByIdSpy.mockRestore();
    saveReceiptDraftSpy.mockRestore();
  });

  it("leaves a new substitution SAP code empty for transactional allocation", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    vi.spyOn(db, "getPurchaseOrderById").mockResolvedValue({
      purchaseOrder: {
        id: 4,
        orderNumber: "OC-2026-0005",
        projectId: 1,
        status: "emitida",
        approvalStatus: "aprobada",
        currency: "HNL",
        pricesIncludeTax: false,
      },
      items: [
        {
          id: 16,
          itemName: "FILTRO DE ACEITE",
          quantity: "2.00",
          receivedQuantity: "0.00",
          currentSapItemCode: "SAP-ORIGINAL",
          unit: "UNIDAD",
          catalogItem: {
            id: 500,
            itemCode: "SAP-ORIGINAL",
            description: "FILTRO DE ACEITE",
            itemGroup: "FILTROS",
            financialGroupCode: "FG-01",
            brand: "Fleetguard",
            partNumber: "LF14000NN",
            tipoArticulo: 1,
            isActive: true,
            allowsTaxWithholding: true,
          },
          brand: "Fleetguard",
          partNumber: "LF14000NN",
        },
      ],
    } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 6,
        receiptNumber: "RE-006-0001",
        status: "completa",
      } as any);

    await caller.receipts.register({
      sourceType: "purchase_order",
      sourceId: 4,
      projectId: 1,
      isFiscalDocument: false,
      postingDate: "2026-04-15",
      receiptDate: "2026-04-15",
      items: [
        {
          sourceItemId: 16,
          receivedBrand: "Donaldson",
          receivedPartNumber: "LF14000NN",
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          itemName: "FILTRO DE ACEITE",
          quantityExpected: "2.00",
          quantityReceived: "2.00",
          unit: "UNIDAD",
          unitPrice: "100.00",
        },
      ],
    });

    const registeredItem = (registerReceiptSpy.mock.calls[0]?.[1] as any[])[0];
    expect(registeredItem).toEqual(
      expect.objectContaining({
        sourceItemId: 16,
        sapItemCode: null,
        requestedItemName: "FILTRO DE ACEITE",
        requestedSapItemCode: "SAP-ORIGINAL",
        requestedBrand: "Fleetguard",
        requestedPartNumber: "LF14000NN",
        receivedBrand: "Donaldson",
        receivedPartNumber: "LF14000NN",
        receivedArticleId: null,
        isSubstitution: true,
      })
    );
  });

  it("Bodeguero de Proyecto can receive an approved and issued purchase order for their project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
          approvalStatus: "aprobada",
        },
        items: [
          {
            id: 15,
            itemName: "CEMENTO GRANEL",
            quantity: "100.00",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const getProjectSubprojectByIdSpy = vi
      .spyOn(db, "getProjectSubprojectById")
      .mockResolvedValue({
        id: 77,
        projectId: 1,
        code: "SP-001",
        name: "Subproyecto Oeste",
        isActive: true,
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 6,
        receiptNumber: "RC-2026-0001",
        status: "completa",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: "338827 15203e A419E0 63BE03 0909A6 53",
        invoiceNumber: "000 001 01 00010571",
        documentRangeStart: "000 001 01 00000001",
        documentRangeEnd: "000 001 01 99999999",
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            storageLocation: " Estante A1 ",
            itemName: "CEMENTO GRANEL",
            quantityExpected: "100.00",
            quantityReceived: "100.00",
            unit: "und",
            targetType: "subproyecto",
            subProjectId: 77,
          },
        ],
      })
    ).resolves.toEqual({
      id: 6,
      receiptNumber: "RC-2026-0001",
      status: "completa",
    });

    expect(registerReceiptSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        receivedById: 6,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          sourceItemId: 15,
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          storageLocation: "Estante A1",
          quantityReceived: "100.00",
          targetType: "subproyecto",
          subProjectId: 77,
          fixedAssetSapItemCode: null,
        }),
      ])
    );

    getPurchaseOrderByIdSpy.mockRestore();
    getProjectSubprojectByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("rejects purchase order receipts without project", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: null as any,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: 202,
            itemName: "ADITIVO ADMIX DX2",
            quantityExpected: "2.00",
            quantityReceived: "2.00",
            unit: "lt",
            unitPrice: "30200.0000",
            taxCode: "isv_15",
          },
        ],
      })
    ).rejects.toThrow("expected number");
  });

  it("allows receiving purchase order services without warehouse inventory entry", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
        },
        items: [
          {
            id: 15,
            itemName: "MANTENIMIENTO PREVENTIVO DE VEHÍCULOS",
            quantity: "1.00",
            receivedQuantity: "0.00",
            unit: "und",
            currentSapItemCode: "100000005",
            catalogItem: {
              itemCode: "100000005",
              description: "MANTENIMIENTO PREVENTIVO DE VEHÍCULOS",
              tipoArticulo: 2,
            },
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 6,
        receiptNumber: "RC-2026-0001",
        status: "completa",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            itemName: "MANTENIMIENTO PREVENTIVO DE VEHÍCULOS",
            quantityExpected: "1.00",
            quantityReceived: "1.00",
            unit: "und",
          },
        ],
      })
    ).resolves.toEqual({
      id: 6,
      receiptNumber: "RC-2026-0001",
      status: "completa",
    });

    const receiptItems = registerReceiptSpy.mock.calls[0]?.[1] as any[];
    expect(receiptItems[0]).toEqual(
      expect.objectContaining({
        sourceItemId: 15,
        sapItemCode: "100000005",
        quantityReceived: "1.00",
      })
    );
    expect(receiptItems[0].warehouseId).toBeUndefined();

    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("uses receipt line taxes and totals when registering purchase order receipts", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
        },
        items: [
          {
            id: 15,
            itemName: "CEMENTO GRANEL",
            quantity: "10.00",
            receivedQuantity: "0.00",
            unitPrice: "100.00",
            taxCode: "exe",
            additionalTaxCodes: [],
            taxBreakdown: [],
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 6,
        receiptNumber: "RC-2026-0001",
        status: "parcial",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "CEMENTO GRANEL",
            quantityExpected: "10.00",
            quantityReceived: "3.00",
            unit: "und",
            unitPrice: "10.1234",
            taxCode: "isv_15",
          },
        ],
        otherCharges: [
          {
            concept: "Flete",
            amount: "125.1234",
          },
        ],
      })
    ).resolves.toEqual({
      id: 6,
      receiptNumber: "RC-2026-0001",
      status: "parcial",
    });

    const receiptItems = registerReceiptSpy.mock.calls[0]?.[1] as any[];
    expect(receiptItems[0]).toEqual(
      expect.objectContaining({
        taxCode: "isv_15",
        additionalTaxCodes: [],
        subtotal: "30.3702",
        taxAmount: "4.5555",
        total: "34.9257",
      })
    );
    expect(receiptItems[0].taxBreakdown).toEqual([
      expect.objectContaining({
        taxCode: "isv_15",
        amount: 4.5555,
        baseAmount: 30.3702,
      }),
    ]);
    expect(registerReceiptSpy.mock.calls[0]?.[2]).toEqual([
      {
        concept: "Flete",
        amount: "125.1234",
      },
    ]);

    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("rejects invalid receipt line tax codes", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
        },
        items: [
          {
            id: 15,
            itemName: "CEMENTO GRANEL",
            quantity: "10.00",
            receivedQuantity: "0.00",
            unitPrice: "100.00",
            taxCode: "exe",
            additionalTaxCodes: [],
          },
        ],
      } as any);
    const registerReceiptSpy = vi.spyOn(db, "registerReceipt");

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "CEMENTO GRANEL",
            quantityExpected: "10.00",
            quantityReceived: "2.00",
            unit: "und",
            unitPrice: "100.00",
            taxCode: "no_existe",
          },
        ],
      })
    ).rejects.toThrow("Seleccione un impuesto válido");
    expect(registerReceiptSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("allows receiving more than the pending purchase order quantity", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
        },
        items: [
          {
            id: 15,
            itemName: "CEMENTO GRANEL",
            quantity: "10.00",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 6,
        receiptNumber: "RC-2026-0001",
        status: "completa",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "CEMENTO GRANEL",
            quantityExpected: "10.00",
            quantityReceived: "12.00",
            unit: "und",
          },
        ],
      })
    ).resolves.toEqual({
      id: 6,
      receiptNumber: "RC-2026-0001",
      status: "completa",
    });

    expect(registerReceiptSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          sourceItemId: 15,
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          quantityExpected: "10.00",
          quantityReceived: "12.00",
        }),
      ])
    );

    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("stores fixed asset details and line notes on receipt items", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
        },
        items: [
          {
            id: 15,
            itemName: "COMPUTADORA ESCRITORIO",
            quantity: "1.00",
            receivedQuantity: "0.00",
            isFixedAsset: true,
            isLeasing: true,
            fixedAssetArticleId: 80,
            fixedAssetStatus: "resuelto",
            lineObservation: "Equipo recibido con caja sellada",
            assetDetails: [
              {
                serialNumber: "SN-001",
                condition: "nuevo",
                color: "Negro",
                model: "OptiPlex",
                brand: "Dell",
                chassisSeries: "CH-001",
                motorSeries: "",
                plateOrCode: "PLACA-001",
              },
            ],
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 6,
        receiptNumber: "RC-2026-0001",
        status: "completa",
      } as any);
    const getActiveFixedAssetByCodeSpy = vi
      .spyOn(db, "getActiveFixedAssetByCode")
      .mockResolvedValue({
        itemCode: "AF-001",
        description: "Equipo administración",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "COMPUTADORA ESCRITORIO",
            quantityExpected: "1.00",
            quantityReceived: "1",
            unit: "und",
            notes: "Esta nota se reemplaza por la observación de la línea OC",
            targetType: "activo_fijo",
            fixedAssetSapItemCode: "AF-001",
            fixedAssetName: "Equipo administración",
            isFixedAsset: true,
            isLeasing: true,
            assetDetails: [
              {
                serialNumber: "SN-001",
                condition: "nuevo",
                color: "Negro",
                model: "OptiPlex",
                brand: "Dell",
                chassisSeries: "CH-001",
                motorSeries: "",
                plateOrCode: "PLACA-001",
              },
            ],
          },
        ],
      })
    ).resolves.toEqual(expect.objectContaining({ id: 6 }));

    expect(registerReceiptSpy).toHaveBeenCalledWith(
      expect.any(Object),
      expect.arrayContaining([
        expect.objectContaining({
          sourceItemId: 15,
          warehouseId: undefined,
          notes: "Equipo recibido con caja sellada",
          isFixedAsset: true,
          isLeasing: true,
          assetDetails: [
            expect.objectContaining({
              serialNumber: "SN-001",
              condition: "nuevo",
              color: "Negro",
              brand: "Dell",
            }),
          ],
        }),
      ])
    );

    getPurchaseOrderByIdSpy.mockRestore();
    getActiveFixedAssetByCodeSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("blocks receipt while fixed asset code is pending in accounting", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
        },
        items: [
          {
            id: 15,
            itemName: "COMPUTADORA ESCRITORIO",
            quantity: "1.00",
            receivedQuantity: "0.00",
            isFixedAsset: true,
            fixedAssetArticleId: 80,
            fixedAssetStatus: "pendiente",
            assetDetails: [{ serialNumber: "SN-001", condition: "nuevo" }],
            fixedAssetArticles: [
              {
                id: 80,
                itemCode: "OC-006-0001",
                temporaryItemCode: "OC-006-0001",
                fixedAssetStatus: "pendiente",
                fixedAssetSerialNumber: "SN-001",
              },
            ],
          },
        ],
      } as any);
    const registerReceiptSpy = vi.spyOn(db, "registerReceipt");

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "COMPUTADORA ESCRITORIO",
            quantityExpected: "1.00",
            quantityReceived: "1",
            unit: "und",
          },
        ],
      })
    ).rejects.toThrow(
      "Contabilidad debe resolver 1 activo(s) fijo(s) de COMPUTADORA ESCRITORIO"
    );

    expect(registerReceiptSpy).not.toHaveBeenCalled();
    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("blocks receipt until every fixed asset article is resolved", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const assetDetails = Array.from({ length: 10 }, (_, index) => ({
      serialNumber: `SN-${String(index + 1).padStart(3, "0")}`,
      condition: "nuevo" as const,
    }));
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
        },
        items: [
          {
            id: 15,
            itemName: "COMPUTADORA ESCRITORIO",
            quantity: "10.00",
            receivedQuantity: "0.00",
            isFixedAsset: true,
            fixedAssetArticleId: 80,
            fixedAssetStatus: "pendiente",
            assetDetails,
            fixedAssetArticles: assetDetails.map((detail, index) => ({
              id: 80 + index,
              itemCode:
                index === 9
                  ? `OC-006-${String(index + 1).padStart(4, "0")}`
                  : `121201000${index}`,
              temporaryItemCode: `OC-006-${String(index + 1).padStart(4, "0")}`,
              fixedAssetStatus: index === 9 ? "pendiente" : "resuelto",
              fixedAssetSerialNumber: detail.serialNumber,
            })),
          },
        ],
      } as any);
    const registerReceiptSpy = vi.spyOn(db, "registerReceipt");

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            itemName: "COMPUTADORA ESCRITORIO",
            quantityExpected: "10.00",
            quantityReceived: "10",
            unit: "und",
          },
        ],
      })
    ).rejects.toThrow(
      "Contabilidad debe resolver 1 activo(s) fijo(s) de COMPUTADORA ESCRITORIO"
    );

    expect(registerReceiptSpy).not.toHaveBeenCalled();
    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it.each([
    { scenario: "all units", received: 0, previouslyOrdinary: 0, quantities: [10] },
    { scenario: "last unit", received: 9, previouslyOrdinary: 0, quantities: [1] },
    { scenario: "two individual unit rows", received: 4, previouslyOrdinary: 0, quantities: [1, 1] },
    { scenario: "previous ordinary receipts", received: 3, previouslyOrdinary: 2, quantities: [1] },
  ])("allows receipt when every fixed asset article is resolved: $scenario", async ({ received, previouslyOrdinary, quantities }) => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const assetDetails = Array.from({ length: 10 - previouslyOrdinary }, (_, index) => ({
      serialNumber: `SN-${String(index + 1).padStart(3, "0")}`,
      condition: "nuevo" as const,
    }));
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
        },
        items: [
          {
            id: 15,
            itemName: "COMPUTADORA ESCRITORIO",
            quantity: "10.00",
            receivedQuantity: received.toFixed(2),
            fixedAssetReceivedQuantity: received - previouslyOrdinary,
            fixedAssetRequiredQuantity: 10 - previouslyOrdinary,
            isFixedAsset: true,
            isLeasing: false,
            fixedAssetArticleId: 80,
            fixedAssetStatus: "resuelto",
            assetDetails,
            fixedAssetArticles: assetDetails.map((detail, index) => ({
              id: 80 + index,
              itemCode: `121201000${index}`,
              temporaryItemCode: `OC-006-${String(index + 1).padStart(4, "0")}`,
              fixedAssetStatus: "resuelto",
              fixedAssetSerialNumber: detail.serialNumber,
            })),
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 6,
        receiptNumber: "RC-2026-0001",
        status: "completa",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: quantities.map(quantity => ({
          sourceItemId: 15,
          itemName: "COMPUTADORA ESCRITORIO",
          sapItemCode: "ACTIVO FIJO TEMPORAL",
          quantityExpected: quantity.toFixed(2),
          quantityReceived: String(quantity),
          subtotal: (quantity * 25 + 0.0001).toFixed(4),
          taxCode: "isv_15",
          unit: "und",
        })),
      })
    ).resolves.toEqual(expect.objectContaining({ id: 6 }));

    const registeredItems = registerReceiptSpy.mock.calls[0]?.[1] as any[];
    expect(registeredItems).toHaveLength(quantities.reduce((total, qty) => total + qty, 0));
    const receiptSubtotal = quantities.reduce((total, quantity) => total + quantity * 25 + 0.0001, 0);
    const receiptTax = quantities.reduce((total, quantity) => total + quantity * 3.75, 0);
    expect(registeredItems.reduce((total, line) => total + Number(line.subtotal), 0)).toBeCloseTo(receiptSubtotal, 4);
    expect(registeredItems.reduce((total, line) => total + Number(line.taxAmount), 0)).toBeCloseTo(receiptTax, 4);
    expect(registeredItems.every(item => item.warehouseId === undefined)).toBe(
      true
    );
    registeredItems.forEach((item, index) => {
      const unitIndex = received - previouslyOrdinary + index;
      expect(item).toMatchObject({
        sourceItemId: 15,
        sapItemCode: `121201000${unitIndex}`,
        fixedAssetSapItemCode: `121201000${unitIndex}`,
        quantityExpected: "1.00",
        quantityReceived: "1",
        expectedReceivedQuantity: received.toFixed(2),
        isFixedAsset: true,
        assetDetails: [expect.objectContaining({ serialNumber: assetDetails[unitIndex].serialNumber })],
      });
    });
    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("rejects fixed asset receipt lines with decimal quantities", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const registerReceiptSpy = vi.spyOn(db, "registerReceipt");

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            itemName: "COMPUTADORA ESCRITORIO",
            quantityExpected: "2.00",
            quantityReceived: "1.5",
            unit: "und",
            isFixedAsset: true,
            assetDetails: [
              { serialNumber: "SN-001", condition: "nuevo" },
              { serialNumber: "SN-002", condition: "nuevo" },
            ],
          },
        ],
      })
    ).rejects.toThrow(
      "Activo fijo requiere una cantidad recibida entera mayor que cero"
    );

    expect(registerReceiptSpy).not.toHaveBeenCalled();
    registerReceiptSpy.mockRestore();
  });

  it("rejects fixed asset receipt lines without serial number", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const registerReceiptSpy = vi.spyOn(db, "registerReceipt");

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            itemName: "COMPUTADORA ESCRITORIO",
            quantityExpected: "1.00",
            quantityReceived: "1",
            unit: "und",
            isFixedAsset: true,
            assetDetails: [{ serialNumber: "", condition: "nuevo" }],
          },
        ],
      })
    ).rejects.toThrow("Ingrese el número de serie del activo");

    expect(registerReceiptSpy).not.toHaveBeenCalled();
    registerReceiptSpy.mockRestore();
  });

  it("Bodeguero de Proyecto cannot register receipts for another project's purchase order", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 2,
          status: "emitida",
        },
        items: [
          {
            id: 15,
            itemName: "CEMENTO GRANEL",
            quantity: "100.00",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const registerReceiptSpy = vi.spyOn(db, "registerReceipt");

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 2,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "CEMENTO GRANEL",
            quantityExpected: "100.00",
            quantityReceived: "100.00",
            unit: "und",
          },
        ],
      })
    ).rejects.toThrow("No tiene acceso a recepciones de otro proyecto");
    expect(registerReceiptSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can register transfer receipts for their destination project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferByIdSpy = vi
      .spyOn(db, "getTransferById")
      .mockResolvedValue({
        transfer: {
          id: 8,
          transferNumber: "TR-2026-0003",
          status: "confirmado",
        },
        transferRequest: {
          id: 5,
          requestNumber: "ST-2026-0005",
          destinationType: "proyecto",
          destinationProjectId: 1,
        },
        items: [
          {
            id: 31,
            itemName: "VARILLA #4",
            quantity: "10.00",
            receivedQuantity: "0.00",
            returnedToOriginQuantity: "0.00",
            sapItemCode: "01010100001",
            unit: "und",
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 7,
        receiptNumber: "RC-2026-0002",
        status: "completa",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "transfer",
        sourceId: 8,
        projectId: 1,
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 31,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "VARILLA #4",
            quantityExpected: "10.00",
            quantityReceived: "10.00",
            unit: "und",
          },
        ],
      })
    ).resolves.toEqual({
      id: 7,
      receiptNumber: "RC-2026-0002",
      status: "completa",
    });
    expect(registerReceiptSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: "transfer",
        sourceId: 8,
        projectId: 1,
        receivedById: 6,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          sourceItemId: 31,
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          quantityReceived: "10.00",
        }),
      ])
    );

    getTransferByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("allows transfer receipts into the same physical warehouse when the destination project is different", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferByIdSpy = vi
      .spyOn(db, "getTransferById")
      .mockResolvedValue({
        transfer: {
          id: 8,
          transferNumber: "TR-2026-0003",
          status: "confirmado",
        },
        transferRequest: {
          id: 5,
          requestNumber: "ST-2026-0005",
          projectId: 2,
          destinationType: "proyecto",
          destinationProjectId: 1,
        },
        items: [
          {
            id: 31,
            itemName: "VARILLA #4",
            quantity: "10.00",
            receivedQuantity: "0.00",
            returnedToOriginQuantity: "0.00",
            sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            sapItemCode: "01010100001",
            unit: "und",
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 7,
        receiptNumber: "RC-2026-0002",
        status: "completa",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "transfer",
        sourceId: 8,
        projectId: 1,
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 31,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "VARILLA #4",
            quantityExpected: "10.00",
            quantityReceived: "10.00",
            unit: "und",
          },
        ],
      })
    ).resolves.toEqual({
      id: 7,
      receiptNumber: "RC-2026-0002",
      status: "completa",
    });
    expect(registerReceiptSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: "transfer",
        sourceId: 8,
        projectId: 1,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          sourceItemId: 31,
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          quantityReceived: "10.00",
        }),
      ])
    );

    getTransferByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("Bodeguero de Proyecto cannot register transfer receipts for another destination project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferByIdSpy = vi
      .spyOn(db, "getTransferById")
      .mockResolvedValue({
        transfer: {
          id: 8,
          transferNumber: "TR-2026-0003",
          status: "confirmado",
        },
        transferRequest: {
          id: 5,
          requestNumber: "ST-2026-0005",
          destinationType: "proyecto",
          destinationProjectId: 2,
        },
        items: [
          {
            id: 31,
            itemName: "VARILLA #4",
            quantity: "10.00",
            receivedQuantity: "0.00",
            returnedToOriginQuantity: "0.00",
            unit: "und",
          },
        ],
      } as any);
    const registerReceiptSpy = vi.spyOn(db, "registerReceipt");

    await expect(
      caller.receipts.register({
        sourceType: "transfer",
        sourceId: 8,
        projectId: 2,
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 31,
            itemName: "VARILLA #4",
            quantityExpected: "10.00",
            quantityReceived: "10.00",
            unit: "und",
          },
        ],
      })
    ).rejects.toThrow("No tiene acceso a recepciones de otro proyecto");
    expect(registerReceiptSpy).not.toHaveBeenCalled();

    getTransferByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("register stores invoice metadata for an emitted purchase order receipt", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
          currency: "USD",
          exchangeRate: "26.12345678",
          exchangeRateDate: new Date("2026-04-14T12:00:00"),
        },
        items: [
          {
            id: 15,
            itemName: "CEMENTO GRANEL",
            quantity: "100.00",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 6,
        receiptNumber: "RC-2026-0001",
        status: "completa",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        notes: "Factura de prueba",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "CEMENTO GRANEL",
            quantityExpected: "100.00",
            quantityReceived: "100.00",
            unit: "und",
          },
        ],
      })
    ).resolves.toEqual({
      id: 6,
      receiptNumber: "RC-2026-0001",
      status: "completa",
    });

    const receiptPayload = registerReceiptSpy.mock.calls[0]?.[0] as any;
    expect(receiptPayload.cai).toBe(VALID_CAI);
    expect(receiptPayload.invoiceNumber).toBe(VALID_INVOICE_NUMBER);
    expect(receiptPayload.documentRangeStart).toBe(VALID_DOCUMENT_RANGE_START);
    expect(receiptPayload.documentRangeEnd).toBe(VALID_DOCUMENT_RANGE_END);
    expect(receiptPayload.documentDate).toBeInstanceOf(Date);
    expect(receiptPayload.documentDueDate).toBeInstanceOf(Date);
    expect(receiptPayload.emissionDeadline).toBeInstanceOf(Date);
    expect(receiptPayload.postingDate).toBeInstanceOf(Date);
    expect(receiptPayload.receiptDate).toBeInstanceOf(Date);
    expect(receiptPayload.currency).toBe("USD");
    expect(receiptPayload.exchangeRate).toBe("26.12345678");
    expect(receiptPayload.exchangeRateDate).toBeInstanceOf(Date);

    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("requires emission deadline for purchase order receipts", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const registerReceiptSpy = vi.spyOn(db, "registerReceipt");

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "CEMENTO GRANEL",
            quantityExpected: "100.00",
            quantityReceived: "100.00",
            unit: "und",
          },
        ],
      })
    ).rejects.toThrow("Seleccione la fecha límite de emisión");

    expect(registerReceiptSpy).not.toHaveBeenCalled();
    registerReceiptSpy.mockRestore();
  });

  it("requires document due date for fiscal purchase order receipts", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const registerReceiptSpy = vi.spyOn(db, "registerReceipt");

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "CEMENTO GRANEL",
            quantityExpected: "100.00",
            quantityReceived: "100.00",
            unit: "und",
          },
        ],
      })
    ).rejects.toThrow("Seleccione la fecha de vencimiento del documento");

    expect(registerReceiptSpy).not.toHaveBeenCalled();
    registerReceiptSpy.mockRestore();
  });

  it("rejects invalid CAI and invoice number formats for purchase order receipts", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const registerReceiptSpy = vi.spyOn(db, "registerReceipt");

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: "BFHJGJKH",
        invoiceNumber: "3654756",
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            itemName: "CEMENTO GRANEL",
            quantityExpected: "100.00",
            quantityReceived: "100.00",
            unit: "und",
          },
        ],
      })
    ).rejects.toThrow("El CAI debe tener el formato");

    expect(registerReceiptSpy).not.toHaveBeenCalled();
    registerReceiptSpy.mockRestore();
  });

  it("allows foreign purchase order receipts without fiscal document format", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "emitida",
        },
        items: [
          {
            id: 15,
            itemName: "CEMENTO GRANEL",
            quantity: "100.00",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 6,
        receiptNumber: "RC-2026-0001",
        status: "completa",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        isFiscalDocument: false,
        cai: "AUTH-EXT/001",
        invoiceNumber: "INV-USA-45",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "CEMENTO GRANEL",
            quantityExpected: "100.00",
            quantityReceived: "100.00",
            unit: "und",
          },
        ],
      })
    ).resolves.toEqual({
      id: 6,
      receiptNumber: "RC-2026-0001",
      status: "completa",
    });

    const receiptPayload = registerReceiptSpy.mock.calls[0]?.[0] as any;
    expect(receiptPayload).toEqual(
      expect.objectContaining({
        isFiscalDocument: false,
        cai: "AUTH-EXT/001",
        invoiceNumber: "INV-USA-45",
        documentDate: null,
        documentDueDate: null,
        emissionDeadline: null,
      })
    );

    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("allows registering a receipt from a confirmed transfer without invoice metadata", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferByIdSpy = vi
      .spyOn(db, "getTransferById")
      .mockResolvedValue({
        transfer: {
          id: 8,
          transferNumber: "TR-2026-0003",
          status: "confirmado",
        },
        transferRequest: {
          id: 5,
          requestNumber: "ST-2026-0005",
          destinationType: "proyecto",
          destinationProjectId: 1,
        },
        items: [
          {
            id: 31,
            itemName: "VARILLA #4",
            quantity: "20.00",
            receivedQuantity: "5.00",
            sapItemCode: "01010100001",
            unit: "und",
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 7,
        receiptNumber: "RC-2026-0002",
        status: "parcial",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "transfer",
        sourceId: 8,
        projectId: 1,
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        notes: "Ingreso parcial de traslado",
        items: [
          {
            sourceItemId: 31,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "VARILLA #4",
            quantityExpected: "15.00",
            quantityReceived: "10.00",
            unit: "und",
          },
        ],
      })
    ).resolves.toEqual({
      id: 7,
      receiptNumber: "RC-2026-0002",
      status: "parcial",
    });

    const receiptPayload = registerReceiptSpy.mock.calls[0]?.[0] as any;
    expect(receiptPayload.sourceType).toBe("transfer");
    expect(receiptPayload.sourceId).toBe(8);
    expect(receiptPayload.projectId).toBe(1);
    expect(receiptPayload.cai).toBeNull();
    expect(receiptPayload.invoiceNumber).toBeNull();
    expect(receiptPayload.documentDate).toBeNull();
    expect(receiptPayload.documentDueDate).toBeNull();

    getTransferByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("allows the destination project admin to close a transfer receipt balance", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferByIdSpy = vi
      .spyOn(db, "getTransferById")
      .mockResolvedValue({
        transfer: {
          id: 8,
          transferNumber: "TR-2026-0003",
          status: "parcialmente_recibido",
        },
        transferRequest: {
          id: 5,
          requestNumber: "ST-2026-0005",
          destinationType: "proyecto",
          destinationProjectId: 1,
        },
        items: [
          {
            id: 31,
            itemName: "VARILLA #4",
            quantity: "100.00",
            receivedQuantity: "50.00",
            returnedToOriginQuantity: "0.00",
            sapItemCode: "01010100001",
            unit: "und",
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 7,
        receiptNumber: "RC-2026-0002",
        status: "parcial",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "transfer",
        sourceId: 8,
        projectId: 1,
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 31,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "VARILLA #4",
            quantityExpected: "50.00",
            quantityReceived: "20.00",
            unit: "und",
            closeRemaining: true,
            closeReason: "No se va a recibir",
            closeNote: "El saldo fue confirmado como devuelto al origen",
          },
        ],
      })
    ).resolves.toEqual({
      id: 7,
      receiptNumber: "RC-2026-0002",
      status: "parcial",
    });

    const receiptItems = registerReceiptSpy.mock.calls[0]?.[1] as any[];
    expect(receiptItems[0]).toEqual(
      expect.objectContaining({
        sourceItemId: 31,
        warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
        quantityReceived: "20.00",
        closeRemaining: true,
        closeReason: "No se va a recibir",
        closeNote: "El saldo fue confirmado como devuelto al origen",
        closedById: 5,
      })
    );
    expect(receiptItems[0].notes).toContain("Cierre incompleto");

    getTransferByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("allows central administration to close a transfer receipt balance", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferByIdSpy = vi
      .spyOn(db, "getTransferById")
      .mockResolvedValue({
        transfer: {
          id: 8,
          transferNumber: "TR-2026-0003",
          status: "parcialmente_recibido",
        },
        transferRequest: {
          id: 5,
          requestNumber: "ST-2026-0005",
          destinationType: "proyecto",
          destinationProjectId: 1,
        },
        items: [
          {
            id: 31,
            itemName: "VARILLA #4",
            quantity: "100.00",
            receivedQuantity: "50.00",
            returnedToOriginQuantity: "0.00",
            sapItemCode: "01010100001",
            unit: "und",
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 7,
        receiptNumber: "RC-2026-0002",
        status: "parcial",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "transfer",
        sourceId: 8,
        projectId: 1,
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 31,
            itemName: "VARILLA #4",
            quantityExpected: "50.00",
            quantityReceived: "0.00",
            unit: "und",
            closeRemaining: true,
            closeReason: "No se va a recibir",
            closeNote: "El saldo fue confirmado como devuelto al origen",
          },
        ],
      })
    ).resolves.toEqual({
      id: 7,
      receiptNumber: "RC-2026-0002",
      status: "parcial",
    });

    expect((registerReceiptSpy.mock.calls[0]?.[1] as any[])[0]).toEqual(
      expect.objectContaining({
        closeRemaining: true,
        closedById: 4,
      })
    );

    getTransferByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("blocks warehouse users from closing a transfer receipt balance", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferByIdSpy = vi
      .spyOn(db, "getTransferById")
      .mockResolvedValue({
        transfer: {
          id: 8,
          transferNumber: "TR-2026-0003",
          status: "parcialmente_recibido",
        },
        transferRequest: {
          id: 5,
          requestNumber: "ST-2026-0005",
          destinationType: "proyecto",
          destinationProjectId: 1,
        },
        items: [
          {
            id: 31,
            itemName: "VARILLA #4",
            quantity: "100.00",
            receivedQuantity: "50.00",
            returnedToOriginQuantity: "0.00",
            sapItemCode: "01010100001",
            unit: "und",
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({} as any);

    await expect(
      caller.receipts.register({
        sourceType: "transfer",
        sourceId: 8,
        projectId: 1,
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 31,
            itemName: "VARILLA #4",
            quantityExpected: "50.00",
            quantityReceived: "0.00",
            unit: "und",
            closeRemaining: true,
            closeReason: "No se va a recibir",
            closeNote: "El saldo fue confirmado como devuelto al origen",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        "Solo Administración Central o el Administrador del Proyecto destino pueden cerrar saldos de traslado",
    });

    expect(registerReceiptSpy).not.toHaveBeenCalled();

    getTransferByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("allows receiving more than the pending transfer balance", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferByIdSpy = vi
      .spyOn(db, "getTransferById")
      .mockResolvedValue({
        transfer: {
          id: 8,
          transferNumber: "TR-2026-0003",
          status: "parcialmente_recibido",
        },
        transferRequest: {
          id: 5,
          requestNumber: "ST-2026-0005",
          destinationType: "proyecto",
          destinationProjectId: 1,
        },
        items: [
          {
            id: 31,
            itemName: "VARILLA #4",
            quantity: "20.00",
            receivedQuantity: "5.00",
            sapItemCode: "01010100001",
            unit: "und",
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 7,
        receiptNumber: "RC-2026-0002",
        status: "completa",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "transfer",
        sourceId: 8,
        projectId: 1,
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 31,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "VARILLA #4",
            quantityExpected: "15.00",
            quantityReceived: "16.00",
            unit: "und",
          },
        ],
      })
    ).resolves.toEqual({
      id: 7,
      receiptNumber: "RC-2026-0002",
      status: "completa",
    });

    expect(registerReceiptSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: "transfer",
        sourceId: 8,
        projectId: 1,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          sourceItemId: 31,
          warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          quantityExpected: "15.00",
          quantityReceived: "16.00",
        }),
      ])
    );

    getTransferByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("does not allow registering a receipt from a purchase order that is not emitted", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "borrador",
        },
        items: [
          {
            id: 15,
            itemName: "CEMENTO GRANEL",
            quantity: "100.00",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({} as any);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            itemName: "CEMENTO GRANEL",
            quantityExpected: "100.00",
            quantityReceived: "50.00",
            unit: "und",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "Solo se pueden recibir órdenes emitidas con saldo pendiente o contratos vigentes",
    });

    expect(registerReceiptSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("does not allow registering a receipt for a line already closed in reception", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "parcialmente_recibida",
        },
        items: [
          {
            id: 15,
            itemName: "CEMENTO GRANEL",
            quantity: "100.00",
            receivedQuantity: "40.00",
            receiptClosed: true,
          },
        ],
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            itemName: "CEMENTO GRANEL",
            quantityExpected: "60.00",
            quantityReceived: "10.00",
            unit: "und",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "La línea CEMENTO GRANEL fue cerrada y ya no admite recepciones",
    });

    getPurchaseOrderByIdSpy.mockRestore();
  });

  it("blocks contract receipts until the purchase order is emitted", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "borrador",
          appliesContract: true,
          contractPaymentFrequency: "mensual",
          contractFirstPaymentDate: new Date("2026-01-01T12:00:00"),
          contractEndDate: new Date("2026-12-31T12:00:00"),
        },
        contractSummary: {
          expectedInvoiceCount: 12,
          registeredInvoiceCount: 1,
          remainingInvoiceCount: 11,
          isExpired: false,
          isFullyInvoiced: false,
        },
        items: [
          {
            id: 15,
            itemName: "SERVICIO MENSUAL",
            quantity: "12.00",
            receivedQuantity: "12.00",
            receiptClosed: false,
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 8,
        receiptNumber: "RC-2026-0008",
        status: "completa",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER_ALT,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            warehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            itemName: "SERVICIO MENSUAL",
            quantityExpected: "12.00",
            quantityReceived: "12.00",
            unitPrice: "1100.00",
            unit: "mes",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "Solo se pueden recibir órdenes emitidas con saldo pendiente o contratos vigentes",
    });

    expect(registerReceiptSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("allows registering an expired contract invoice dated on its end date", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "recibida",
          appliesContract: true,
          contractPaymentFrequency: "mensual",
          contractFirstPaymentDate: new Date("2026-01-01T12:00:00"),
          contractEndDate: new Date("2026-01-31T12:00:00"),
          currency: "HNL",
          exchangeRate: null,
          exchangeRateDate: null,
          pricesIncludeTax: false,
        },
        contractSummary: {
          expectedInvoiceCount: 1,
          registeredInvoiceCount: 0,
          remainingInvoiceCount: 1,
          isExpired: true,
          isFullyInvoiced: false,
        },
        items: [
          {
            id: 15,
            itemName: "SERVICIO MENSUAL",
            quantity: "1.00",
            receivedQuantity: "1.00",
            receiptClosed: false,
            currentSapItemCode: "100000005",
            unitPrice: "1230.00",
            catalogItem: {
              itemCode: "100000005",
              description: "SERVICIO MENSUAL",
              tipoArticulo: 2,
            },
          },
        ],
      } as any);
    const registerReceiptSpy = vi
      .spyOn(db, "registerReceipt")
      .mockResolvedValue({
        id: 8,
        receiptNumber: "RC-2026-0008",
        status: "completa",
      } as any);

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-01-31",
        documentDueDate: "2026-02-28",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            itemName: "SERVICIO MENSUAL",
            quantityExpected: "1.00",
            quantityReceived: "1.00",
            unitPrice: "1230.00",
            unit: "mes",
          },
        ],
      })
    ).resolves.toEqual({
      id: 8,
      receiptNumber: "RC-2026-0008",
      status: "completa",
    });

    expect(registerReceiptSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: "purchase_order",
        sourceId: 4,
        documentDate: new Date("2026-01-31T12:00:00"),
      }),
      expect.any(Array)
    );

    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("blocks contract invoices dated after the contract end date", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "parcialmente_recibida",
          appliesContract: true,
          contractPaymentFrequency: "mensual",
          contractFirstPaymentDate: new Date("2026-01-01T12:00:00"),
          contractEndDate: new Date("2026-01-31T12:00:00"),
        },
        contractSummary: {
          expectedInvoiceCount: 1,
          registeredInvoiceCount: 0,
          remainingInvoiceCount: 1,
          isExpired: true,
          isFullyInvoiced: false,
        },
        items: [
          {
            id: 15,
            itemName: "SERVICIO MENSUAL",
            quantity: "12.00",
            receivedQuantity: "0.00",
          },
        ],
      } as any);
    const registerReceiptSpy = vi.spyOn(db, "registerReceipt");

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            itemName: "SERVICIO MENSUAL",
            quantityExpected: "12.00",
            quantityReceived: "1.00",
            unit: "mes",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "La fecha del documento fiscal es posterior al vencimiento del contrato",
    });

    expect(registerReceiptSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("blocks registering contract receipts after all expected invoices exist", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0005",
          projectId: 1,
          status: "parcialmente_recibida",
          appliesContract: true,
          contractPaymentFrequency: "mensual",
          contractFirstPaymentDate: new Date("2026-01-01T12:00:00"),
          contractEndDate: new Date("2026-12-31T12:00:00"),
        },
        contractSummary: {
          expectedInvoiceCount: 12,
          registeredInvoiceCount: 12,
          remainingInvoiceCount: 0,
          isExpired: false,
          isFullyInvoiced: true,
        },
        items: [
          {
            id: 15,
            itemName: "SERVICIO MENSUAL",
            quantity: "12.00",
            receivedQuantity: "12.00",
          },
        ],
      } as any);
    const registerReceiptSpy = vi.spyOn(db, "registerReceipt");

    await expect(
      caller.receipts.register({
        sourceType: "purchase_order",
        sourceId: 4,
        projectId: 1,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-04-14",
        documentDueDate: "2026-05-14",
        emissionDeadline: "2026-04-30",
        postingDate: "2026-04-15",
        receiptDate: "2026-04-15",
        items: [
          {
            sourceItemId: 15,
            itemName: "SERVICIO MENSUAL",
            quantityExpected: "12.00",
            quantityReceived: "1.00",
            unit: "mes",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "La OC de contrato ya alcanzó el total de facturas programadas",
    });

    expect(registerReceiptSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    registerReceiptSpy.mockRestore();
  });

  it("allows closing a partially received purchase order line", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemByIdSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: {
          id: 15,
          purchaseOrderId: 4,
          itemName: "CEMENTO GRANEL",
          quantity: "100.00",
          receivedQuantity: "40.00",
          receiptClosed: false,
        },
        purchaseOrder: {
          id: 4,
          projectId: 1,
          status: "parcialmente_recibida",
        },
      } as any);
    const updatePurchaseOrderItemSpy = vi
      .spyOn(db, "updatePurchaseOrderItem")
      .mockResolvedValue({ success: true });
    const syncPurchaseOrderReceiptStatusSpy = vi
      .spyOn(db, "syncPurchaseOrderReceiptStatus")
      .mockResolvedValue("parcialmente_recibida");

    await expect(
      caller.purchaseOrders.closeReceiptLine({
        purchaseOrderItemId: 15,
      })
    ).resolves.toEqual({
      success: true,
      orderStatus: "parcialmente_recibida",
    });

    expect(updatePurchaseOrderItemSpy).toHaveBeenCalledWith(
      15,
      expect.objectContaining({
        receiptClosed: true,
        receiptClosedById: 4,
      })
    );
    expect(syncPurchaseOrderReceiptStatusSpy).toHaveBeenCalledWith(4);

    getPurchaseOrderItemByIdSpy.mockRestore();
    updatePurchaseOrderItemSpy.mockRestore();
    syncPurchaseOrderReceiptStatusSpy.mockRestore();
  });

  it("does not allow closing a line that is not partially received", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemByIdSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: {
          id: 15,
          purchaseOrderId: 4,
          itemName: "CEMENTO GRANEL",
          quantity: "100.00",
          receivedQuantity: "0.00",
          receiptClosed: false,
        },
        purchaseOrder: {
          id: 4,
          projectId: 1,
          status: "emitida",
        },
      } as any);

    await expect(
      caller.purchaseOrders.closeReceiptLine({
        purchaseOrderItemId: 15,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Solo se pueden cerrar líneas que estén parcialmente recibidas",
    });

    getPurchaseOrderItemByIdSpy.mockRestore();
  });

  it("moves pending balance to a new purchase request and closes the line", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemByIdSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: {
          id: 16,
          purchaseOrderId: 4,
          materialRequestItemId: 99,
          itemName: "PALA HOYADORA MANUAL",
          originalSapItemCode: "03030100035",
          currentSapItemCode: "03030100035",
          quantity: "10.00",
          receivedQuantity: "5.00",
          unit: "und",
          receiptClosed: false,
        },
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0044",
          projectId: 1,
          purchaseType: "local",
          status: "parcialmente_recibida",
          neededBy: new Date("2026-05-01"),
        },
      } as any);
    const getReusablePurchaseRequestSpy = vi
      .spyOn(db, "getReusablePurchaseRequestBySourcePurchaseOrderId")
      .mockResolvedValue(undefined);
    const createPurchaseRequestSpy = vi
      .spyOn(db, "createPurchaseRequest")
      .mockResolvedValue({ id: 701, requestNumber: "SC-2026-0040" });
    const updatePurchaseOrderItemSpy = vi
      .spyOn(db, "updatePurchaseOrderItem")
      .mockResolvedValue({ success: true });
    const syncPurchaseOrderReceiptStatusSpy = vi
      .spyOn(db, "syncPurchaseOrderReceiptStatus")
      .mockResolvedValue("parcialmente_recibida");

    await expect(
      caller.purchaseOrders.movePendingToPurchaseRequest({
        purchaseOrderItemId: 16,
      })
    ).resolves.toEqual({
      success: true,
      orderStatus: "parcialmente_recibida",
      reused: false,
      purchaseRequestId: 701,
      purchaseRequestNumber: "SC-2026-0040",
    });

    expect(createPurchaseRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourcePurchaseOrderId: 4,
        projectId: 1,
        purchaseType: "local",
      }),
      [
        expect.objectContaining({
          materialRequestItemId: 99,
          sourcePurchaseOrderItemId: 16,
          quantity: "5.00",
        }),
      ]
    );
    expect(updatePurchaseOrderItemSpy).toHaveBeenCalledWith(
      16,
      expect.objectContaining({
        receiptClosed: true,
        receiptClosedById: 4,
      })
    );

    getPurchaseOrderItemByIdSpy.mockRestore();
    getReusablePurchaseRequestSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
    updatePurchaseOrderItemSpy.mockRestore();
    syncPurchaseOrderReceiptStatusSpy.mockRestore();
  });

  it("reuses the same pending purchase request for another line of the same order", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderItemByIdSpy = vi
      .spyOn(db, "getPurchaseOrderItemById")
      .mockResolvedValue({
        item: {
          id: 17,
          purchaseOrderId: 4,
          materialRequestItemId: 100,
          itemName: "CEMENTO GRANEL",
          originalSapItemCode: "05050200058",
          currentSapItemCode: "05050200058",
          quantity: "100.00",
          receivedQuantity: "40.00",
          unit: "und",
          receiptClosed: false,
        },
        purchaseOrder: {
          id: 4,
          orderNumber: "OC-2026-0044",
          projectId: 1,
          purchaseType: "local",
          status: "parcialmente_recibida",
          neededBy: new Date("2026-05-01"),
        },
      } as any);
    const getReusablePurchaseRequestSpy = vi
      .spyOn(db, "getReusablePurchaseRequestBySourcePurchaseOrderId")
      .mockResolvedValue({
        id: 702,
        requestNumber: "SC-2026-0041",
        status: "pendiente",
      } as any);
    const addPurchaseRequestItemsSpy = vi
      .spyOn(db, "addPurchaseRequestItems")
      .mockResolvedValue({ success: true } as any);
    const updatePurchaseOrderItemSpy = vi
      .spyOn(db, "updatePurchaseOrderItem")
      .mockResolvedValue({ success: true });
    const syncPurchaseOrderReceiptStatusSpy = vi
      .spyOn(db, "syncPurchaseOrderReceiptStatus")
      .mockResolvedValue("parcialmente_recibida");

    await expect(
      caller.purchaseOrders.movePendingToPurchaseRequest({
        purchaseOrderItemId: 17,
      })
    ).resolves.toEqual({
      success: true,
      orderStatus: "parcialmente_recibida",
      reused: true,
      purchaseRequestId: 702,
      purchaseRequestNumber: "SC-2026-0041",
    });

    expect(addPurchaseRequestItemsSpy).toHaveBeenCalledWith(702, [
      expect.objectContaining({
        materialRequestItemId: 100,
        sourcePurchaseOrderItemId: 17,
        quantity: "60.00",
      }),
    ]);

    getPurchaseOrderItemByIdSpy.mockRestore();
    getReusablePurchaseRequestSpy.mockRestore();
    addPurchaseRequestItemsSpy.mockRestore();
    updatePurchaseOrderItemSpy.mockRestore();
    syncPurchaseOrderReceiptStatusSpy.mockRestore();
  });
});

// ============================================================
// Tests: Invoices
// ============================================================
describe("BuildReq - Invoices", () => {
  const invoiceDetail = {
    invoice: {
      id: 10,
      invoiceDocumentNumber: "FT-2026-0001",
      projectId: 1,
      supplierId: 5,
      purchaseOrderId: 4,
      receiptId: 6,
      status: "borrador",
      isFiscalDocument: true,
      cai: VALID_CAI,
      invoiceNumber: VALID_INVOICE_NUMBER,
      documentRangeStart: VALID_DOCUMENT_RANGE_START,
      documentRangeEnd: VALID_DOCUMENT_RANGE_END,
      documentDate: new Date("2026-05-01T12:00:00"),
      documentDueDate: new Date("2026-06-01T12:00:00"),
      postingDate: new Date("2026-05-02T12:00:00"),
      receiptDate: new Date("2026-05-02T12:00:00"),
      emissionDeadline: new Date("2026-05-31T12:00:00"),
      retentionReceiptNumber: VALID_RETENTION_RECEIPT_NUMBER,
      retentionCai: VALID_CAI,
      retentionDocumentRangeStart: VALID_RETENTION_RANGE_START,
      retentionDocumentRangeEnd: VALID_RETENTION_RANGE_END,
      retentionEmissionDeadline: new Date("2026-12-31T12:00:00"),
      total: "1000.00",
      retentionTotal: "0.00",
      netPayable: "1000.00",
    },
    receipt: { id: 6, receiptNumber: "RC-2026-0001" },
    purchaseOrder: { id: 4, orderNumber: "OC-2026-0005" },
    project: { id: 1, code: "020", name: "Proyecto Test" },
    supplier: {
      id: 5,
      supplierCode: "PL-00005",
      name: "Proveedor Demo",
      rtn: "08011990123456",
    },
    items: [],
    retentions: [],
    accountPaymentCertificate: {
      id: 20,
      documentDate: new Date("2026-01-01T12:00:00"),
      expirationDate: new Date("2026-12-31T12:00:00"),
      status: "vigente",
    },
    retentionPolicy: "none",
  } as any;

  it.each([
    { role: "admin", email: SYSTEM_INVOICE_REVIEW_ADMIN_EMAIL },
    { role: "admin", email: "otro-admin@buildreq.com" },
    { role: "user", buildreqRole: "contable" },
    { role: "user", buildreqRole: "administracion_central" },
    { role: "user", buildreqRole: "administrador_proyecto" },
  ])("never returns an accounted invoice to review for %o", async user => {
    const spy = vi.spyOn(db, "returnAccountedInvoiceToReview");
    const { ctx } = createUserContext(user as any);
    await expect(appRouter.createCaller(ctx).invoices.returnToReview({ id: 10 }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("cerrada") });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("Bodeguero de Proyecto can list invoices only for their assigned project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const listInvoicesSpy = vi.spyOn(db, "listInvoices").mockResolvedValue([]);

    await expect(
      caller.invoices.list({ projectId: 2, search: VALID_INVOICE_NUMBER })
    ).resolves.toEqual([]);
    expect(listInvoicesSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 2,
        projectIds: [],
        search: VALID_INVOICE_NUMBER,
      })
    );

    listInvoicesSpy.mockRestore();
  });

  it("Contable can list invoices in any status", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const listInvoicesSpy = vi.spyOn(db, "listInvoices").mockResolvedValue([]);

    await expect(
      caller.invoices.list({ status: "rechazada" })
    ).resolves.toEqual([]);
    expect(listInvoicesSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: "rechazada",
      })
    );

    await expect(caller.invoices.list({ status: "anulada" })).resolves.toEqual(
      []
    );
    expect(listInvoicesSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: "anulada",
      })
    );

    listInvoicesSpy.mockRestore();
  });

  it("Administracion Central can list reviewed invoices", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const listInvoicesSpy = vi.spyOn(db, "listInvoices").mockResolvedValue([]);

    await expect(caller.invoices.list({ status: "revisada" })).resolves.toEqual(
      []
    );
    expect(listInvoicesSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "revisada",
      })
    );
    expect(listInvoicesSpy.mock.calls[0]?.[0]?.excludeStatus).toBeUndefined();

    listInvoicesSpy.mockRestore();
  });

  it("Project administrators can list invoices in every status for assigned projects", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const listInvoicesSpy = vi.spyOn(db, "listInvoices").mockResolvedValue([]);

    await expect(caller.invoices.list({ status: "revisada" })).resolves.toEqual(
      []
    );
    expect(listInvoicesSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectIds: [1],
        status: "revisada",
      })
    );

    await expect(caller.invoices.list({})).resolves.toEqual([]);
    expect(listInvoicesSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectIds: [1],
        excludeStatus: undefined,
      })
    );

    listInvoicesSpy.mockRestore();
  });

  it("Project administrators can consult reviewed invoice details for assigned projects", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        status: "revisada",
      },
    } as any);

    await expect(caller.invoices.getById({ id: 10 })).resolves.toEqual(
      expect.objectContaining({
        invoice: expect.objectContaining({ status: "revisada" }),
      })
    );

    getInvoiceByIdSpy.mockRestore();
  });

  it("Contable can consult draft, rejected and voided invoices", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById");

    for (const status of ["borrador", "rechazada", "anulada"] as const) {
      getInvoiceByIdSpy.mockResolvedValueOnce({
        ...invoiceDetail,
        invoice: {
          ...invoiceDetail.invoice,
          status,
        },
      } as any);

      await expect(caller.invoices.getById({ id: 10 })).resolves.toEqual(
        expect.objectContaining({
          invoice: expect.objectContaining({ status }),
        })
      );
    }

    getInvoiceByIdSpy.mockRestore();
  });

  it("Contable can consult accounted invoices", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        status: "registrada",
      },
    } as any);

    await expect(caller.invoices.getById({ id: 10 })).resolves.toEqual(
      expect.objectContaining({
        invoice: expect.objectContaining({ status: "registrada" }),
      })
    );

    getInvoiceByIdSpy.mockRestore();
  });

  it("Administracion Central can consult reviewed invoices", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        status: "revisada",
      },
    } as any);

    await expect(caller.invoices.getById({ id: 10 })).resolves.toEqual(
      expect.objectContaining({
        invoice: expect.objectContaining({ status: "revisada" }),
      })
    );

    getInvoiceByIdSpy.mockRestore();
  });

  it("blocks project-scoped users from consulting invoices from another project", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        projectId: 2,
      },
    } as any);

    await expect(caller.invoices.getById({ id: 10 })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "No tiene acceso a facturas de otro proyecto",
    });

    getInvoiceByIdSpy.mockRestore();
  });

  it("looks up a fiscal range for a draft invoice by supplier RTN and document number", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const emissionDeadline = new Date("2026-05-31T12:00:00");
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const lookupSupplierFiscalDocumentRangeSpy = vi
      .spyOn(db, "lookupSupplierFiscalDocumentRange")
      .mockResolvedValue({
        cai: VALID_CAI,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        emissionDeadline,
      } as any);

    await expect(
      caller.invoices.lookupFiscalDocumentRange({
        id: 10,
        invoiceNumber: "000 001 01 00010572",
      })
    ).resolves.toEqual({
      cai: VALID_CAI,
      documentRangeStart: VALID_DOCUMENT_RANGE_START,
      documentRangeEnd: VALID_DOCUMENT_RANGE_END,
      emissionDeadline,
    });

    expect(lookupSupplierFiscalDocumentRangeSpy).toHaveBeenCalledWith({
      invoiceId: 10,
      invoiceNumber: VALID_INVOICE_NUMBER_ALT,
    });

    getInvoiceByIdSpy.mockRestore();
    lookupSupplierFiscalDocumentRangeSpy.mockRestore();
  });

  it("returns no fiscal range for invalid document numbers", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const lookupSupplierFiscalDocumentRangeSpy = vi.spyOn(
      db,
      "lookupSupplierFiscalDocumentRange"
    );

    await expect(
      caller.invoices.lookupFiscalDocumentRange({
        id: 10,
        invoiceNumber: "3654756",
      })
    ).resolves.toBeNull();

    expect(lookupSupplierFiscalDocumentRangeSpy).not.toHaveBeenCalled();

    getInvoiceByIdSpy.mockRestore();
    lookupSupplierFiscalDocumentRangeSpy.mockRestore();
  });

  it("looks up retention fiscal data by receipt number", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const emissionDeadline = new Date("2026-12-31T12:00:00");
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const lookupRetentionFiscalDocumentRangeSpy = vi
      .spyOn(db, "lookupRetentionFiscalDocumentRange")
      .mockResolvedValue({
        cai: VALID_CAI,
        documentRangeStart: VALID_RETENTION_RANGE_START,
        documentRangeEnd: VALID_RETENTION_RANGE_END,
        emissionDeadline,
      } as any);

    await expect(
      caller.invoices.lookupRetentionFiscalDocumentRange({
        id: 10,
        retentionReceiptNumber: VALID_RETENTION_RECEIPT_NUMBER,
      })
    ).resolves.toEqual({
      cai: VALID_CAI,
      documentRangeStart: VALID_RETENTION_RANGE_START,
      documentRangeEnd: VALID_RETENTION_RANGE_END,
      emissionDeadline,
    });

    expect(lookupRetentionFiscalDocumentRangeSpy).toHaveBeenCalledWith({
      retentionReceiptNumber: VALID_RETENTION_RECEIPT_NUMBER,
    });

    getInvoiceByIdSpy.mockRestore();
    lookupRetentionFiscalDocumentRangeSpy.mockRestore();
  });

  it("does not look up retention fiscal data for invalid receipt numbers", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const lookupRetentionFiscalDocumentRangeSpy = vi.spyOn(
      db,
      "lookupRetentionFiscalDocumentRange"
    );

    await expect(
      caller.invoices.lookupRetentionFiscalDocumentRange({
        id: 10,
        retentionReceiptNumber: "1234",
      })
    ).resolves.toBeNull();

    expect(lookupRetentionFiscalDocumentRangeSpy).not.toHaveBeenCalled();

    getInvoiceByIdSpy.mockRestore();
    lookupRetentionFiscalDocumentRangeSpy.mockRestore();
  });

  it("Project administrator can review a draft invoice with attachments", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([{ id: 99 }] as any);
    const reviewInvoiceSpy = vi.spyOn(db, "reviewInvoice").mockResolvedValue({
      ...invoiceDetail.invoice,
      status: "revisada",
    } as any);

    await expect(caller.invoices.review({ id: 10 })).resolves.toEqual(
      expect.objectContaining({ status: "revisada" })
    );
    expect(getAttachmentsByEntitySpy).toHaveBeenCalledWith("invoice", 10);
    expect(reviewInvoiceSpy).toHaveBeenCalledWith(10, ctx.user!.id);

    getInvoiceByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    reviewInvoiceSpy.mockRestore();
  });

  it("blocks reviewing a fiscal invoice without a CPC valid on its issue date or RT01", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      accountPaymentCertificate: null,
      retentionPolicy: "manual",
      items: [
        {
          id: 40,
          allowsTaxWithholding: true,
          subtotal: "1000.0000",
        },
      ],
      retentions: [],
    } as any);
    const getAttachmentsByEntitySpy = vi.spyOn(db, "getAttachmentsByEntity");
    const reviewInvoiceSpy = vi.spyOn(db, "reviewInvoice");

    await expect(caller.invoices.review({ id: 10 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "El proveedor no tiene una CPC vigente para la fecha de emisión de la factura. Registre la retención RT01 (1%) antes de continuar.",
    });
    expect(getAttachmentsByEntitySpy).not.toHaveBeenCalled();
    expect(reviewInvoiceSpy).not.toHaveBeenCalled();

    getInvoiceByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    reviewInvoiceSpy.mockRestore();
  });

  it("allows reviewing a fiscal invoice without CPC or RT01 when the supplier retention policy is none", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      supplier: {
        ...invoiceDetail.supplier,
        allowsTaxWithholding: false,
        subjectToAccountPayments: false,
      },
      accountPaymentCertificate: null,
      retentionPolicy: "none",
      items: [
        {
          id: 40,
          allowsTaxWithholding: true,
          subtotal: "1000.0000",
        },
      ],
      retentions: [],
    } as any);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([{ id: 99 }] as any);
    const reviewInvoiceSpy = vi.spyOn(db, "reviewInvoice").mockResolvedValue({
      ...invoiceDetail.invoice,
      status: "revisada",
    } as any);

    await expect(caller.invoices.review({ id: 10 })).resolves.toEqual(
      expect.objectContaining({ status: "revisada" })
    );
    expect(getAttachmentsByEntitySpy).toHaveBeenCalledWith("invoice", 10);
    expect(reviewInvoiceSpy).toHaveBeenCalledWith(10, ctx.user!.id);

    getInvoiceByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    reviewInvoiceSpy.mockRestore();
  });

  it("allows reviewing a manual fiscal invoice without CPC or RT01 when every line is ineligible", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      accountPaymentCertificate: null,
      retentionPolicy: "manual",
      items: [
        {
          id: 40,
          allowsTaxWithholding: false,
          subtotal: "1000.0000",
        },
      ],
      retentions: [],
    } as any);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([{ id: 99 }] as any);
    const reviewInvoiceSpy = vi.spyOn(db, "reviewInvoice").mockResolvedValue({
      ...invoiceDetail.invoice,
      status: "revisada",
    } as any);

    await expect(caller.invoices.review({ id: 10 })).resolves.toEqual(
      expect.objectContaining({ status: "revisada" })
    );
    expect(getAttachmentsByEntitySpy).toHaveBeenCalledWith("invoice", 10);
    expect(reviewInvoiceSpy).toHaveBeenCalledWith(10, ctx.user!.id);

    getInvoiceByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    reviewInvoiceSpy.mockRestore();
  });

  it("allows reviewing a fiscal invoice without valid CPC when RT01 is registered", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        retentionDocumentDate: new Date("2026-05-02T12:00:00"),
      },
      accountPaymentCertificate: {
        id: 21,
        documentDate: new Date("2025-01-01T12:00:00"),
        expirationDate: new Date("2026-04-30T12:00:00"),
        status: "vencido",
      },
      retentionPolicy: "manual",
      retentions: [
        {
          id: 30,
          retentionCode: "RT01",
          percentage: "1.0000",
        },
      ],
    } as any);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([{ id: 99 }] as any);
    const reviewInvoiceSpy = vi.spyOn(db, "reviewInvoice").mockResolvedValue({
      ...invoiceDetail.invoice,
      status: "revisada",
    } as any);

    await expect(caller.invoices.review({ id: 10 })).resolves.toEqual(
      expect.objectContaining({ status: "revisada" })
    );
    expect(reviewInvoiceSpy).toHaveBeenCalledWith(10, ctx.user!.id);

    getInvoiceByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    reviewInvoiceSpy.mockRestore();
  });

  it("blocks reviewing invoices without attachments", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([]);
    const reviewInvoiceSpy = vi.spyOn(db, "reviewInvoice");

    await expect(caller.invoices.review({ id: 10 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Adjunte al menos un archivo antes de enviar a revisión",
    });
    expect(reviewInvoiceSpy).not.toHaveBeenCalled();

    getInvoiceByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    reviewInvoiceSpy.mockRestore();
  });

  it("blocks reviewing invoices with invalid fiscal data", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        cai: "",
      },
    } as any);
    const getAttachmentsByEntitySpy = vi.spyOn(db, "getAttachmentsByEntity");
    const reviewInvoiceSpy = vi.spyOn(db, "reviewInvoice");

    await expect(caller.invoices.review({ id: 10 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Ingrese el CAI del documento antes de enviar a revisión",
    });
    expect(getAttachmentsByEntitySpy).not.toHaveBeenCalled();
    expect(reviewInvoiceSpy).not.toHaveBeenCalled();

    getInvoiceByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    reviewInvoiceSpy.mockRestore();
  });

  it("blocks reviewing invoices with incomplete retention fiscal data", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        retentionCai: null,
      },
      retentions: [{ id: 1 }],
    } as any);
    const getAttachmentsByEntitySpy = vi.spyOn(db, "getAttachmentsByEntity");
    const reviewInvoiceSpy = vi.spyOn(db, "reviewInvoice");

    await expect(caller.invoices.review({ id: 10 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Ingrese el CAI del comprobante de retención",
    });
    expect(getAttachmentsByEntitySpy).not.toHaveBeenCalled();
    expect(reviewInvoiceSpy).not.toHaveBeenCalled();

    getInvoiceByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    reviewInvoiceSpy.mockRestore();
  });

  it("Contable can account submitted invoices", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        status: "pendiente_contabilizar",
      },
    } as any);
    const accountInvoiceSpy = vi.spyOn(db, "accountInvoice").mockResolvedValue({
      ...invoiceDetail.invoice,
      status: "registrada",
      accountingComment: "Listo",
    } as any);

    await expect(
      caller.invoices.account({ id: 10, accountingComment: "Listo" })
    ).resolves.toEqual(expect.objectContaining({ status: "registrada" }));
    expect(accountInvoiceSpy).toHaveBeenCalledWith({
      id: 10,
      accountedById: ctx.user!.id,
      accountingComment: "Listo",
    });

    getInvoiceByIdSpy.mockRestore();
    accountInvoiceSpy.mockRestore();
  });

  it("blocks accounting a submitted invoice without valid CPC or RT01", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        status: "pendiente_contabilizar",
      },
      accountPaymentCertificate: null,
      retentionPolicy: "manual",
      items: [
        {
          id: 40,
          allowsTaxWithholding: true,
          subtotal: "1000.0000",
        },
      ],
      retentions: [],
    } as any);
    const accountInvoiceSpy = vi.spyOn(db, "accountInvoice");

    await expect(caller.invoices.account({ id: 10 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "El proveedor no tiene una CPC vigente para la fecha de emisión de la factura. Registre la retención RT01 (1%) antes de continuar.",
    });
    expect(accountInvoiceSpy).not.toHaveBeenCalled();

    getInvoiceByIdSpy.mockRestore();
    accountInvoiceSpy.mockRestore();
  });

  it("Superuser can account submitted invoices", async () => {
    const { ctx } = createUserContext({ role: "admin", buildreqRole: null });
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        status: "pendiente_contabilizar",
      },
    } as any);
    const accountInvoiceSpy = vi.spyOn(db, "accountInvoice").mockResolvedValue({
      ...invoiceDetail.invoice,
      status: "registrada",
    } as any);

    await expect(caller.invoices.account({ id: 10 })).resolves.toEqual(
      expect.objectContaining({ status: "registrada" })
    );
    expect(accountInvoiceSpy).toHaveBeenCalledWith({
      id: 10,
      accountedById: ctx.user!.id,
      accountingComment: undefined,
    });

    getInvoiceByIdSpy.mockRestore();
    accountInvoiceSpy.mockRestore();
  });

  it("Contable can reject submitted invoices with a comment", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        status: "pendiente_contabilizar",
      },
    } as any);
    const rejectInvoiceSpy = vi
      .spyOn(db, "rejectInvoiceFromAccounting")
      .mockResolvedValue({
        ...invoiceDetail.invoice,
        status: "rechazada",
        rejectionComment: "Falta soporte",
      } as any);

    await expect(
      caller.invoices.reject({
        id: 10,
        rejectionComment: "Falta soporte",
      })
    ).resolves.toEqual(expect.objectContaining({ status: "rechazada" }));
    expect(rejectInvoiceSpy).toHaveBeenCalledWith({
      id: 10,
      rejectedById: ctx.user!.id,
      rejectionComment: "Falta soporte",
    });

    getInvoiceByIdSpy.mockRestore();
    rejectInvoiceSpy.mockRestore();
  });

  it("Administracion Central can correct a receipt from a reviewed invoice", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        status: "revisada",
      },
    } as any);
    const correctReceiptSpy = vi
      .spyOn(db, "correctInvoiceReceiptFromInvoice")
      .mockResolvedValue({
        invoice: { ...invoiceDetail.invoice, status: "anulada" },
        receipt: { id: 6, receiptNumber: "RC-2026-0001", status: "anulada" },
        replacementReceipt: {
          id: 12,
          receiptNumber: "RC-2026-0002",
          status: "borrador",
        },
      } as any);

    await expect(
      caller.invoices.correctReceipt({
        id: 10,
        reason: "Cantidad recibida incorrecta",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        replacementReceipt: expect.objectContaining({
          status: "borrador",
        }),
      })
    );
    expect(correctReceiptSpy).toHaveBeenCalledWith({
      invoiceId: 10,
      correctedById: ctx.user!.id,
      reason: "Cantidad recibida incorrecta",
    });

    getInvoiceByIdSpy.mockRestore();
    correctReceiptSpy.mockRestore();
  });

  it("blocks receipt correction for accounted invoices", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        status: "registrada",
      },
    } as any);
    const correctReceiptSpy = vi.spyOn(db, "correctInvoiceReceiptFromInvoice");

    await expect(
      caller.invoices.correctReceipt({
        id: 10,
        reason: "Cantidad recibida incorrecta",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "No se puede corregir una factura contabilizada",
    });
    expect(correctReceiptSpy).not.toHaveBeenCalled();

    getInvoiceByIdSpy.mockRestore();
    correctReceiptSpy.mockRestore();
  });

  it("surfaces stock validation errors when correcting receipt invoices", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const correctReceiptSpy = vi
      .spyOn(db, "correctInvoiceReceiptFromInvoice")
      .mockRejectedValue(
        new Error(
          "Stock insuficiente para CEMENTO. Disponible: 0.00, necesario para corregir: 10.00."
        )
      );

    await expect(
      caller.invoices.correctReceipt({
        id: 10,
        reason: "Cantidad recibida incorrecta",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "Stock insuficiente para CEMENTO. Disponible: 0.00, necesario para corregir: 10.00.",
    });

    getInvoiceByIdSpy.mockRestore();
    correctReceiptSpy.mockRestore();
  });

  it("Contable cannot edit invoice metadata", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const updateInvoiceSpy = vi.spyOn(db, "updateInvoice");

    await expect(
      caller.invoices.update({
        id: 10,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-05-01",
        documentDueDate: "2026-06-01",
        postingDate: "2026-05-02",
        receiptDate: "2026-05-02",
        emissionDeadline: "2026-05-31",
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "No tiene permisos para editar facturas",
    });
    expect(updateInvoiceSpy).not.toHaveBeenCalled();

    updateInvoiceSpy.mockRestore();
  });

  it("Administracion Central can update draft invoice metadata", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const updateInvoiceSpy = vi.spyOn(db, "updateInvoice").mockResolvedValue({
      ...invoiceDetail.invoice,
      invoiceNumber: VALID_INVOICE_NUMBER_ALT,
      documentRangeStart: VALID_DOCUMENT_RANGE_START,
      documentRangeEnd: VALID_DOCUMENT_RANGE_END,
    } as any);

    await expect(
      caller.invoices.update({
        id: 10,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER_ALT,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-05-01",
        documentDueDate: "2026-06-01",
        postingDate: "2026-05-02",
        receiptDate: "2026-05-02",
        emissionDeadline: "2026-05-31",
        notes: "Ajuste de factura",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        invoiceNumber: VALID_INVOICE_NUMBER_ALT,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
      })
    );
    expect(updateInvoiceSpy).toHaveBeenCalledWith(
      10,
      expect.objectContaining({
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER_ALT,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: expect.any(Date),
        documentDueDate: expect.any(Date),
        emissionDeadline: expect.any(Date),
      })
    );

    getInvoiceByIdSpy.mockRestore();
    updateInvoiceSpy.mockRestore();
  });

  it("can synchronize receipt fiscal data while updating a draft invoice", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const updateInvoiceSpy = vi.spyOn(db, "updateInvoice").mockResolvedValue({
      ...invoiceDetail.invoice,
      invoiceNumber: VALID_INVOICE_NUMBER_ALT,
    } as any);

    await caller.invoices.update({
      id: 10,
      cai: VALID_CAI,
      invoiceNumber: VALID_INVOICE_NUMBER_ALT,
      documentRangeStart: VALID_DOCUMENT_RANGE_START,
      documentRangeEnd: VALID_DOCUMENT_RANGE_END,
      documentDate: "2026-05-01",
      documentDueDate: "2026-06-01",
      postingDate: "2026-05-02",
      receiptDate: "2026-05-02",
      emissionDeadline: "2026-05-31",
      syncReceiptFiscalData: true,
    });

    expect(updateInvoiceSpy).toHaveBeenCalledWith(
      10,
      expect.objectContaining({
        invoiceNumber: VALID_INVOICE_NUMBER_ALT,
        documentDate: expect.any(Date),
        documentDueDate: expect.any(Date),
        emissionDeadline: expect.any(Date),
      }),
      { syncReceiptFiscalData: true }
    );

    getInvoiceByIdSpy.mockRestore();
    updateInvoiceSpy.mockRestore();
  });

  it("rejects an active fiscal invoice number already used by the supplier", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const updateInvoiceSpy = vi
      .spyOn(db, "updateInvoice")
      .mockRejectedValue(new db.DuplicateSupplierFiscalInvoiceError());

    await expect(
      caller.invoices.update({
        id: 10,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER_ALT,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-05-01",
        documentDueDate: "2026-06-01",
        postingDate: "2026-05-02",
        receiptDate: "2026-05-02",
        emissionDeadline: "2026-05-31",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: db.DUPLICATE_SUPPLIER_FISCAL_INVOICE_MESSAGE,
    });
    expect(updateInvoiceSpy).toHaveBeenCalledOnce();

    getInvoiceByIdSpy.mockRestore();
    updateInvoiceSpy.mockRestore();
  });

  it("requires valid CAI and invoice number when updating invoice metadata", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const updateInvoiceSpy = vi.spyOn(db, "updateInvoice");

    await expect(
      caller.invoices.update({
        id: 10,
        cai: "",
        invoiceNumber: "3654756",
        documentDate: "2026-05-01",
        documentDueDate: "2026-06-01",
        postingDate: "2026-05-02",
        receiptDate: "2026-05-02",
        emissionDeadline: "2026-05-31",
        notes: "Ajuste de factura",
      })
    ).rejects.toThrow("Ingrese el CAI del documento");

    expect(updateInvoiceSpy).not.toHaveBeenCalled();
    updateInvoiceSpy.mockRestore();
  });

  it("requires document due date when updating fiscal invoice metadata", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const updateInvoiceSpy = vi.spyOn(db, "updateInvoice");

    await expect(
      caller.invoices.update({
        id: 10,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-05-01",
        postingDate: "2026-05-02",
        receiptDate: "2026-05-02",
        emissionDeadline: "2026-05-31",
      })
    ).rejects.toThrow("Seleccione la fecha de vencimiento del documento");

    expect(updateInvoiceSpy).not.toHaveBeenCalled();
    updateInvoiceSpy.mockRestore();
  });

  it("requires emission deadline when updating fiscal invoice metadata", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const updateInvoiceSpy = vi.spyOn(db, "updateInvoice");

    await expect(
      caller.invoices.update({
        id: 10,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: VALID_DOCUMENT_RANGE_START,
        documentRangeEnd: VALID_DOCUMENT_RANGE_END,
        documentDate: "2026-05-01",
        documentDueDate: "2026-06-01",
        postingDate: "2026-05-02",
        receiptDate: "2026-05-02",
      })
    ).rejects.toThrow("Seleccione la fecha límite de emisión");

    expect(updateInvoiceSpy).not.toHaveBeenCalled();
    updateInvoiceSpy.mockRestore();
  });

  it("requires ordered fiscal ranges when updating invoice metadata", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const updateInvoiceSpy = vi.spyOn(db, "updateInvoice");

    await expect(
      caller.invoices.update({
        id: 10,
        cai: VALID_CAI,
        invoiceNumber: VALID_INVOICE_NUMBER,
        documentRangeStart: "000-001-01-00010572",
        documentRangeEnd: "000-001-01-00010571",
        documentDate: "2026-05-01",
        documentDueDate: "2026-06-01",
        postingDate: "2026-05-02",
        receiptDate: "2026-05-02",
        emissionDeadline: "2026-05-31",
      })
    ).rejects.toThrow(
      "El rango autorizado final debe ser mayor o igual al inicial"
    );

    expect(updateInvoiceSpy).not.toHaveBeenCalled();
    updateInvoiceSpy.mockRestore();
  });

  it("requires fiscal document number inside authorized range", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const updateInvoiceSpy = vi.spyOn(db, "updateInvoice");

    await expect(
      caller.invoices.update({
        id: 10,
        cai: VALID_CAI,
        invoiceNumber: "000-001-01-00010571",
        documentRangeStart: "000-001-01-00010572",
        documentRangeEnd: "000-001-01-00010580",
        documentDate: "2026-05-01",
        documentDueDate: "2026-06-01",
        postingDate: "2026-05-02",
        receiptDate: "2026-05-02",
        emissionDeadline: "2026-05-31",
      })
    ).rejects.toThrow(
      "El número documento debe estar dentro del rango autorizado"
    );

    expect(updateInvoiceSpy).not.toHaveBeenCalled();
    updateInvoiceSpy.mockRestore();
  });

  it("allows updating foreign document invoice metadata without fiscal format", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const updateInvoiceSpy = vi.spyOn(db, "updateInvoice").mockResolvedValue({
      ...invoiceDetail.invoice,
      isFiscalDocument: false,
      invoiceNumber: "INV-USA-45",
    } as any);

    await expect(
      caller.invoices.update({
        id: 10,
        isFiscalDocument: false,
        cai: "AUTH-EXT/001",
        invoiceNumber: "INV-USA-45",
        postingDate: "2026-05-02",
        receiptDate: "2026-05-02",
        notes: "Documento extranjero",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        isFiscalDocument: false,
        invoiceNumber: "INV-USA-45",
      })
    );
    expect(updateInvoiceSpy).toHaveBeenCalledWith(
      10,
      expect.objectContaining({
        isFiscalDocument: false,
        cai: "AUTH-EXT/001",
        invoiceNumber: "INV-USA-45",
        emissionDeadline: expect.any(Date),
      })
    );

    getInvoiceByIdSpy.mockRestore();
    updateInvoiceSpy.mockRestore();
  });

  it("Administracion Central can update draft invoice fixed asset details", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      items: [
        {
          id: 77,
          invoiceId: 10,
          itemName: "COMPUTADORA ESCRITORIO",
          quantity: "1.00",
          targetType: "activo_fijo",
        },
      ],
    } as any);
    const updateInvoiceItemAssetDetailsSpy = vi
      .spyOn(db, "updateInvoiceItemAssetDetails")
      .mockResolvedValue({
        id: 77,
        isFixedAsset: true,
        isLeasing: true,
      } as any);

    await expect(
      caller.invoices.updateItemAssetDetails({
        id: 10,
        invoiceItemId: 77,
        isFixedAsset: true,
        isLeasing: true,
        lineObservation: "Activo recibido en buen estado",
        assetDetails: [
          {
            serialNumber: "SN-001",
            condition: "nuevo",
            color: "Negro",
          },
        ],
      })
    ).resolves.toEqual(expect.objectContaining({ id: 77 }));

    expect(updateInvoiceItemAssetDetailsSpy).toHaveBeenCalledWith(
      77,
      expect.objectContaining({
        isFixedAsset: true,
        isLeasing: true,
        lineObservation: "Activo recibido en buen estado",
        assetDetails: [
          expect.objectContaining({
            serialNumber: "SN-001",
            condition: "nuevo",
            color: "Negro",
          }),
        ],
      })
    );

    getInvoiceByIdSpy.mockRestore();
    updateInvoiceItemAssetDetailsSpy.mockRestore();
  });

  it("Administracion Central can update multi-unit draft invoice fixed asset details", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const assetDetails = Array.from({ length: 10 }, (_, index) => ({
      serialNumber: `NS${index + 1}`,
      condition: "nuevo" as const,
      color: "NEGRO",
      model: "INSPIRON",
      brand: "DELL",
    }));
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      items: [
        {
          id: 77,
          invoiceId: 10,
          itemName: "COMPUTADORA DELL LAPTOP",
          quantity: "10.00",
          targetType: "activo_fijo",
        },
      ],
    } as any);
    const updateInvoiceItemAssetDetailsSpy = vi
      .spyOn(db, "updateInvoiceItemAssetDetails")
      .mockResolvedValue({
        id: 77,
        isFixedAsset: true,
        isLeasing: false,
      } as any);

    await expect(
      caller.invoices.updateItemAssetDetails({
        id: 10,
        invoiceItemId: 77,
        isFixedAsset: true,
        isLeasing: false,
        assetDetails,
      })
    ).resolves.toEqual(expect.objectContaining({ id: 77 }));

    expect(updateInvoiceItemAssetDetailsSpy).toHaveBeenCalledWith(
      77,
      expect.objectContaining({
        isFixedAsset: true,
        assetDetails: expect.arrayContaining([
          expect.objectContaining({
            serialNumber: "NS1",
            brand: "DELL",
          }),
          expect.objectContaining({
            serialNumber: "NS10",
            model: "INSPIRON",
          }),
        ]),
      })
    );

    getInvoiceByIdSpy.mockRestore();
    updateInvoiceItemAssetDetailsSpy.mockRestore();
  });

  it("blocks fixed asset invoice updates outside draft statuses", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        status: "revisada",
      },
      items: [{ id: 77, quantity: "1.00" }],
    } as any);
    const updateInvoiceItemAssetDetailsSpy = vi.spyOn(
      db,
      "updateInvoiceItemAssetDetails"
    );

    await expect(
      caller.invoices.updateItemAssetDetails({
        id: 10,
        invoiceItemId: 77,
        isFixedAsset: true,
        assetDetails: [{ serialNumber: "SN-001", condition: "nuevo" }],
      })
    ).rejects.toThrow(
      "Solo se pueden editar facturas en borrador o rechazadas"
    );

    expect(updateInvoiceItemAssetDetailsSpy).not.toHaveBeenCalled();
    getInvoiceByIdSpy.mockRestore();
    updateInvoiceItemAssetDetailsSpy.mockRestore();
  });

  it("rejects invoice fixed asset details when quantity is decimal", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      items: [{ id: 77, quantity: "1.50" }],
    } as any);
    const updateInvoiceItemAssetDetailsSpy = vi.spyOn(
      db,
      "updateInvoiceItemAssetDetails"
    );

    await expect(
      caller.invoices.updateItemAssetDetails({
        id: 10,
        invoiceItemId: 77,
        isFixedAsset: true,
        assetDetails: [{ serialNumber: "SN-001", condition: "nuevo" }],
      })
    ).rejects.toThrow("Activo fijo requiere cantidad entera mayor que cero");

    expect(updateInvoiceItemAssetDetailsSpy).not.toHaveBeenCalled();
    getInvoiceByIdSpy.mockRestore();
    updateInvoiceItemAssetDetailsSpy.mockRestore();
  });

  it("saves catalog retentions for draft invoices", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const replaceInvoiceRetentionsSpy = vi
      .spyOn(db, "replaceInvoiceRetentions")
      .mockResolvedValue({
        ...invoiceDetail.invoice,
        retentionTotal: "70.00",
        netPayable: "930.00",
      } as any);

    await expect(
      caller.invoices.replaceRetentions({
        id: 10,
        retentions: [
          {
            retentionCatalogId: 1,
            baseAmount: "1000.00",
          },
          {
            retentionCatalogId: 2,
            baseAmount: "500.00",
          },
        ],
      })
    ).resolves.toEqual(
      expect.objectContaining({
        retentionTotal: "70.00",
        netPayable: "930.00",
      })
    );
    expect(replaceInvoiceRetentionsSpy).toHaveBeenCalledWith(
      10,
      [
        expect.objectContaining({
          retentionCatalogId: 1,
          baseAmount: "1000.00",
        }),
        expect.objectContaining({
          retentionCatalogId: 2,
          baseAmount: "500.00",
        }),
      ],
      undefined,
      undefined,
      ctx.user!.id
    );

    getInvoiceByIdSpy.mockRestore();
    replaceInvoiceRetentionsSpy.mockRestore();
  });

  it("requires retention receipt number before saving retentions", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        retentionReceiptNumber: null,
      },
    } as any);
    const replaceInvoiceRetentionsSpy = vi.spyOn(
      db,
      "replaceInvoiceRetentions"
    );

    await expect(
      caller.invoices.replaceRetentions({
        id: 10,
        retentions: [
          {
            retentionCatalogId: 1,
            baseAmount: "1000.00",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Ingrese el número de comprobante de retención",
    });

    expect(replaceInvoiceRetentionsSpy).not.toHaveBeenCalled();
    getInvoiceByIdSpy.mockRestore();
    replaceInvoiceRetentionsSpy.mockRestore();
  });

  it("requires fiscal format for retention receipt numbers", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        retentionReceiptNumber: null,
      },
    } as any);
    const replaceInvoiceRetentionsSpy = vi.spyOn(
      db,
      "replaceInvoiceRetentions"
    );

    await expect(
      caller.invoices.replaceRetentions({
        id: 10,
        retentionReceiptNumber: "CR-2026-0001",
        retentions: [
          {
            retentionCatalogId: 1,
            baseAmount: "1000.00",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "El comprobante de retención debe tener el formato 000-001-01-00010571",
    });

    expect(replaceInvoiceRetentionsSpy).not.toHaveBeenCalled();
    getInvoiceByIdSpy.mockRestore();
    replaceInvoiceRetentionsSpy.mockRestore();
  });

  it("requires all retention fiscal fields before saving retentions", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById");
    const replaceInvoiceRetentionsSpy = vi.spyOn(
      db,
      "replaceInvoiceRetentions"
    );
    const cases = [
      {
        field: "retentionCai",
        message: "Ingrese el CAI del comprobante de retención",
      },
      {
        field: "retentionDocumentRangeStart",
        message:
          "Ingrese el rango autorizado inicial del comprobante de retención",
      },
      {
        field: "retentionDocumentRangeEnd",
        message:
          "Ingrese el rango autorizado final del comprobante de retención",
      },
      {
        field: "retentionEmissionDeadline",
        message:
          "Seleccione la fecha límite de emisión del comprobante de retención",
      },
    ] as const;

    for (const testCase of cases) {
      getInvoiceByIdSpy.mockResolvedValue({
        ...invoiceDetail,
        invoice: {
          ...invoiceDetail.invoice,
          [testCase.field]: null,
        },
      } as any);

      await expect(
        caller.invoices.replaceRetentions({
          id: 10,
          retentions: [
            {
              retentionCatalogId: 1,
              baseAmount: "1000.00",
            },
          ],
        })
      ).rejects.toThrow(testCase.message);
    }

    expect(replaceInvoiceRetentionsSpy).not.toHaveBeenCalled();
    getInvoiceByIdSpy.mockRestore();
    replaceInvoiceRetentionsSpy.mockRestore();
  });

  it("validates retention fiscal range and receipt independently of invoice type", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      invoice: {
        ...invoiceDetail.invoice,
        isFiscalDocument: false,
      },
    } as any);
    const replaceInvoiceRetentionsSpy = vi.spyOn(
      db,
      "replaceInvoiceRetentions"
    );

    await expect(
      caller.invoices.replaceRetentions({
        id: 10,
        retentionReceiptNumber: VALID_RETENTION_RECEIPT_NUMBER,
        retentionCai: VALID_CAI,
        retentionDocumentRangeStart: "001-001-11-00001000",
        retentionDocumentRangeEnd: "001-001-11-00002000",
        retentionEmissionDeadline: "2026-12-31",
        retentions: [
          {
            retentionCatalogId: 1,
            baseAmount: "1000.00",
          },
        ],
      })
    ).rejects.toThrow(
      "El comprobante de retención debe estar dentro del rango autorizado"
    );

    expect(replaceInvoiceRetentionsSpy).not.toHaveBeenCalled();
    getInvoiceByIdSpy.mockRestore();
    replaceInvoiceRetentionsSpy.mockRestore();
  });

  it("rejects invalid retention CAI and inverted authorized ranges", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const replaceInvoiceRetentionsSpy = vi.spyOn(
      db,
      "replaceInvoiceRetentions"
    );
    const baseInput = {
      id: 10,
      retentionReceiptNumber: VALID_RETENTION_RECEIPT_NUMBER,
      retentionCai: VALID_CAI,
      retentionDocumentRangeStart: VALID_RETENTION_RANGE_START,
      retentionDocumentRangeEnd: VALID_RETENTION_RANGE_END,
      retentionEmissionDeadline: "2026-12-31",
      retentionDocumentDate: "2026-05-01",
      retentions: [
        {
          retentionCatalogId: 1,
          baseAmount: "1000.00",
        },
      ],
    };

    await expect(
      caller.invoices.replaceRetentions({
        ...baseInput,
        retentionCai: "CAI-INVALIDO",
      })
    ).rejects.toThrow(
      "El CAI del comprobante de retención debe tener el formato"
    );

    await expect(
      caller.invoices.replaceRetentions({
        ...baseInput,
        retentionDocumentRangeStart: "001-001-11-00001000",
        retentionDocumentRangeEnd: "001-001-11-00000001",
      })
    ).rejects.toThrow(
      "El rango final del comprobante de retención debe ser mayor o igual al inicial"
    );

    expect(replaceInvoiceRetentionsSpy).not.toHaveBeenCalled();
    getInvoiceByIdSpy.mockRestore();
    replaceInvoiceRetentionsSpy.mockRestore();
  });

  it("removes retentions without clearing stored retention fiscal data", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const replaceInvoiceRetentionsSpy = vi
      .spyOn(db, "replaceInvoiceRetentions")
      .mockResolvedValue(invoiceDetail.invoice as any);

    await caller.invoices.replaceRetentions({
      id: 10,
      retentions: [],
    });

    expect(replaceInvoiceRetentionsSpy).toHaveBeenCalledWith(10, [], undefined, undefined, ctx.user!.id);

    getInvoiceByIdSpy.mockRestore();
    replaceInvoiceRetentionsSpy.mockRestore();
  });

  it("persists retention fiscal data when saving retentions", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const replaceInvoiceRetentionsSpy = vi
      .spyOn(db, "replaceInvoiceRetentions")
      .mockResolvedValue(invoiceDetail.invoice as any);

    await caller.invoices.replaceRetentions({
      id: 10,
      retentionReceiptNumber: VALID_RETENTION_RECEIPT_NUMBER,
      retentionCai: VALID_CAI,
      retentionDocumentRangeStart: VALID_RETENTION_RANGE_START,
      retentionDocumentRangeEnd: VALID_RETENTION_RANGE_END,
      retentionEmissionDeadline: "2026-12-31",
      retentions: [
        {
          retentionCatalogId: 1,
          baseAmount: "1000.00",
        },
      ],
    });

    expect(replaceInvoiceRetentionsSpy).toHaveBeenCalledWith(
      10,
      [
        expect.objectContaining({
          retentionCatalogId: 1,
          baseAmount: "1000.00",
        }),
      ],
      VALID_RETENTION_RECEIPT_NUMBER,
      {
        retentionCai: VALID_CAI,
        retentionDocumentRangeStart: VALID_RETENTION_RANGE_START,
        retentionDocumentRangeEnd: VALID_RETENTION_RANGE_END,
        retentionEmissionDeadline: expect.any(Date),
        retentionDocumentDate: expect.any(Date),
      },
      ctx.user!.id
    );

    getInvoiceByIdSpy.mockRestore();
    replaceInvoiceRetentionsSpy.mockRestore();
  });

  it("persists retention fiscal data when updating invoice metadata", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      retentions: [{ id: 1 }],
    } as any);
    const updateInvoiceSpy = vi
      .spyOn(db, "updateInvoice")
      .mockResolvedValue(invoiceDetail.invoice as any);

    await caller.invoices.update({
      id: 10,
      cai: VALID_CAI,
      invoiceNumber: VALID_INVOICE_NUMBER,
      documentRangeStart: VALID_DOCUMENT_RANGE_START,
      documentRangeEnd: VALID_DOCUMENT_RANGE_END,
      documentDate: "2026-05-01",
      documentDueDate: "2026-06-01",
      postingDate: "2026-05-02",
      receiptDate: "2026-05-02",
      emissionDeadline: "2026-05-31",
      retentionReceiptNumber: VALID_RETENTION_RECEIPT_NUMBER,
      retentionCai: VALID_CAI,
      retentionDocumentRangeStart: VALID_RETENTION_RANGE_START,
      retentionDocumentRangeEnd: VALID_RETENTION_RANGE_END,
      retentionEmissionDeadline: "2026-12-31",
    });

    expect(updateInvoiceSpy).toHaveBeenCalledWith(
      10,
      expect.objectContaining({
        retentionReceiptNumber: VALID_RETENTION_RECEIPT_NUMBER,
        retentionCai: VALID_CAI,
        retentionDocumentRangeStart: VALID_RETENTION_RANGE_START,
        retentionDocumentRangeEnd: VALID_RETENTION_RANGE_END,
        retentionEmissionDeadline: expect.any(Date),
      })
    );

    getInvoiceByIdSpy.mockRestore();
    updateInvoiceSpy.mockRestore();
  });

  it("allows two different retentions on the same invoice line", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const replaceInvoiceRetentionsSpy = vi
      .spyOn(db, "replaceInvoiceRetentions")
      .mockResolvedValue({
        ...invoiceDetail.invoice,
        retentionTotal: "135.00",
        netPayable: "865.00",
      } as any);

    await expect(
      caller.invoices.replaceRetentions({
        id: 10,
        retentions: [
          {
            invoiceItemId: 77,
            retentionCatalogId: 1,
            baseAmount: "1000.00",
          },
          {
            invoiceItemId: 77,
            retentionCatalogId: 2,
            baseAmount: "1000.00",
          },
        ],
      })
    ).resolves.toEqual(
      expect.objectContaining({
        retentionTotal: "135.00",
        netPayable: "865.00",
      })
    );
    expect(replaceInvoiceRetentionsSpy).toHaveBeenCalledWith(
      10,
      [
        expect.objectContaining({
          invoiceItemId: 77,
          retentionCatalogId: 1,
          baseAmount: "1000.00",
        }),
        expect.objectContaining({
          invoiceItemId: 77,
          retentionCatalogId: 2,
          baseAmount: "1000.00",
        }),
      ],
      undefined,
      undefined,
      ctx.user!.id
    );

    getInvoiceByIdSpy.mockRestore();
    replaceInvoiceRetentionsSpy.mockRestore();
  });

  it("returns a validation error when retentions exceed the invoice total", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const replaceInvoiceRetentionsSpy = vi
      .spyOn(db, "replaceInvoiceRetentions")
      .mockRejectedValue(
        new Error("El total de retenciones no puede exceder la factura")
      );

    await expect(
      caller.invoices.replaceRetentions({
        id: 10,
        retentions: [
          {
            retentionCatalogId: 1,
            baseAmount: "1000.00",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "El total de retenciones no puede exceder la factura",
    });

    getInvoiceByIdSpy.mockRestore();
    replaceInvoiceRetentionsSpy.mockRestore();
  });

  it("returns a validation error when supplier does not allow retentions", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      ...invoiceDetail,
      supplier: {
        ...invoiceDetail.supplier,
        allowsTaxWithholding: false,
      },
    } as any);
    const replaceInvoiceRetentionsSpy = vi
      .spyOn(db, "replaceInvoiceRetentions")
      .mockRejectedValue(
        new Error("El proveedor no permite retención de impuestos")
      );

    await expect(
      caller.invoices.replaceRetentions({
        id: 10,
        retentions: [
          {
            retentionCatalogId: 1,
            baseAmount: "100.00",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "El proveedor no permite retención de impuestos",
    });

    getInvoiceByIdSpy.mockRestore();
    replaceInvoiceRetentionsSpy.mockRestore();
  });

  it("returns a validation error when retentions exceed withholding base", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi
      .spyOn(db, "getInvoiceById")
      .mockResolvedValue(invoiceDetail);
    const replaceInvoiceRetentionsSpy = vi
      .spyOn(db, "replaceInvoiceRetentions")
      .mockRejectedValue(
        new Error(
          "El total de retenciones no puede exceder la base imponible de la factura"
        )
      );

    await expect(
      caller.invoices.replaceRetentions({
        id: 10,
        retentions: [
          {
            retentionCatalogId: 1,
            baseAmount: "600.00",
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "El total de retenciones no puede exceder la base imponible de la factura",
    });

    getInvoiceByIdSpy.mockRestore();
    replaceInvoiceRetentionsSpy.mockRestore();
  });
});

// ============================================================
// Tests: Attachments
// ============================================================
describe("BuildReq - Document attachments", () => {
  const pdfBuffer = Buffer.from("%PDF-1.4\n% BuildReq test\n");
  const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43]);

  describe("warehouse exits", () => {
    const entity = { entityType: "warehouse_exit" as const, entityId: 33 };
    const attachment = {
      ...entity,
      id: 701,
      fileName: "respaldo.pdf",
      fileKey: "buildreq/warehouse_exit/33/respaldo.pdf",
      fileUrl: "https://storage.local/previous-url",
      fileSize: pdfBuffer.byteLength,
      mimeType: "application/pdf",
      category: "otro" as const,
      uploadedById: 6,
      createdAt: new Date(),
    };
    const uploadInput = {
      ...entity,
      fileName: attachment.fileName,
      fileData: pdfBuffer.toString("base64"),
      mimeType: attachment.mimeType,
      fileSize: attachment.fileSize,
      category: attachment.category,
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each(["borrador", "emitida"] as const)(
      "lets the assigned warehouse user manage an exit in status %s",
      async status => {
        const { ctx } = createProjectBodegueroContext();
        const caller = appRouter.createCaller(ctx);
        vi.spyOn(db, "getWarehouseExitAttachmentTarget").mockResolvedValue({
          projectId: 1,
          status,
        });
        const createAttachment = vi
          .spyOn(db, "createWarehouseExitAttachmentIfMutable")
          .mockResolvedValue({ id: attachment.id });
        const readAttachments = vi
          .spyOn(db, "getAttachmentsByEntity")
          .mockResolvedValue([attachment]);
        vi.spyOn(db, "getAttachmentById").mockResolvedValue(attachment);
        const deleteAttachment = vi
          .spyOn(db, "deleteWarehouseExitAttachmentIfMutable")
          .mockResolvedValue({ fileKey: attachment.fileKey });
        const putFile = vi
          .spyOn(storage, "storagePut")
          .mockResolvedValue({
            key: attachment.fileKey,
            url: attachment.fileUrl,
          });
        const signedUrl = "https://storage.local/signed-url";
        vi.spyOn(storage, "storageGet").mockResolvedValue({
          key: attachment.fileKey,
          url: signedUrl,
        });
        const deleteFile = vi
          .spyOn(storage, "storageDelete")
          .mockResolvedValue({ key: attachment.fileKey });

        await expect(
          caller.attachments.upload(uploadInput)
        ).resolves.toMatchObject({ id: attachment.id });
        expect(putFile).toHaveBeenCalledWith(
          expect.stringMatching(
            /^buildreq\/warehouse_exit\/33\/.+-respaldo\.pdf$/
          ),
          pdfBuffer,
          "application/pdf"
        );
        expect(createAttachment).toHaveBeenCalledWith(
          expect.objectContaining({
            ...entity,
            uploadedById: ctx.user?.id,
            fileSize: pdfBuffer.byteLength,
          })
        );
        await expect(caller.attachments.getByEntity(entity)).resolves.toEqual([
          { ...attachment, fileUrl: signedUrl },
        ]);
        expect(readAttachments).toHaveBeenCalledWith("warehouse_exit", 33);
        await expect(
          caller.attachments.getDownloadUrl({ id: attachment.id })
        ).resolves.toEqual({ url: signedUrl });
        await expect(
          caller.attachments.delete({ id: attachment.id })
        ).resolves.toEqual({ success: true });
        expect(deleteAttachment).toHaveBeenCalledWith(
          attachment.id,
          entity.entityId
        );
        expect(deleteFile).toHaveBeenCalledWith(attachment.fileKey);
      }
    );

    it("rejects every attachment operation for a warehouse user from another project", async () => {
      const { ctx } = createProjectBodegueroContext();
      const caller = appRouter.createCaller(ctx);
      vi.spyOn(db, "getWarehouseExitAttachmentTarget").mockResolvedValue({
        projectId: 2,
        status: "emitida",
      });
      vi.spyOn(db, "getAttachmentById").mockResolvedValue(attachment);
      const readAttachments = vi.spyOn(db, "getAttachmentsByEntity");
      const putFile = vi.spyOn(storage, "storagePut");
      const signFile = vi.spyOn(storage, "storageGet");
      const deleteFile = vi.spyOn(storage, "storageDelete");

      await Promise.all(
        [
          caller.attachments.getByEntity(entity),
          caller.attachments.getDownloadUrl({ id: attachment.id }),
          caller.attachments.upload(uploadInput),
          caller.attachments.delete({ id: attachment.id }),
        ].map(operation =>
          expect(operation).rejects.toMatchObject({ code: "FORBIDDEN" })
        )
      );
      expect(readAttachments).not.toHaveBeenCalled();
      expect(putFile).not.toHaveBeenCalled();
      expect(signFile).not.toHaveBeenCalled();
      expect(deleteFile).not.toHaveBeenCalled();
    });

    it("rejects a same-project role that cannot access warehouse exits", async () => {
      const { ctx } = createProjectAdminContext();
      const caller = appRouter.createCaller(ctx);
      const target = vi.spyOn(db, "getWarehouseExitAttachmentTarget");

      await expect(caller.attachments.getByEntity(entity)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(target).not.toHaveBeenCalled();
    });

    it("preserves readable evidence when the exit was cancelled", async () => {
      const { ctx } = createProjectBodegueroContext();
      const caller = appRouter.createCaller(ctx);
      vi.spyOn(db, "getWarehouseExitAttachmentTarget").mockResolvedValue({
        projectId: 1,
        status: "anulada",
      });
      vi.spyOn(db, "getAttachmentById").mockResolvedValue(attachment);
      const putFile = vi.spyOn(storage, "storagePut");
      const deleteAttachment = vi.spyOn(
        db,
        "deleteWarehouseExitAttachmentIfMutable"
      );
      vi.spyOn(storage, "storageGet").mockResolvedValue({
        key: attachment.fileKey,
        url: attachment.fileUrl,
      });

      await expect(
        caller.attachments.getDownloadUrl({ id: attachment.id })
      ).resolves.toEqual({ url: attachment.fileUrl });
      await expect(caller.attachments.upload(uploadInput)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      await expect(
        caller.attachments.delete({ id: attachment.id })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(putFile).not.toHaveBeenCalled();
      expect(deleteAttachment).not.toHaveBeenCalled();
    });

    it("keeps database query details out of the list error", async () => {
      const { ctx } = createProjectBodegueroContext();
      const caller = appRouter.createCaller(ctx);
      vi.spyOn(db, "getWarehouseExitAttachmentTarget").mockResolvedValue({
        projectId: 1,
        status: "emitida",
      });
      vi.spyOn(db, "getAttachmentsByEntity").mockRejectedValue(
        new Error("Failed query: select * from attachments")
      );

      await expect(caller.attachments.getByEntity(entity)).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        message: "No se pudieron cargar los documentos adjuntos. Vuelva a intentarlo.",
      });
    });

    it("removes the stored object and conceals the signed URL if registration fails", async () => {
      const { ctx } = createProjectBodegueroContext();
      const caller = appRouter.createCaller(ctx);
      vi.spyOn(db, "getWarehouseExitAttachmentTarget").mockResolvedValue({
        projectId: 1,
        status: "borrador",
      });
      vi.spyOn(db, "createWarehouseExitAttachmentIfMutable").mockRejectedValue(
        new Error("Failed query: insert into attachments; params: ?token=test-token")
      );
      const deleteFile = vi
        .spyOn(storage, "storageDelete")
        .mockResolvedValue({ key: attachment.fileKey });
      vi.spyOn(storage, "storagePut").mockImplementation(async key => ({
        key,
        url: attachment.fileUrl,
      }));

      await expect(caller.attachments.upload(uploadInput)).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        message: "No se pudo guardar el documento adjunto. Vuelva a intentarlo.",
      });
      expect(deleteFile).toHaveBeenCalledWith(
        expect.stringMatching(/^buildreq\/warehouse_exit\/33\/.+-respaldo\.pdf$/)
      );
    });
  });

  function oversizedPdfBuffer() {
    const buffer = Buffer.alloc(10 * 1024 * 1024 + 1);
    buffer.write("%PDF-", 0, "ascii");
    return buffer;
  }

  function oversizedJpegBuffer() {
    const buffer = Buffer.alloc(5 * 1024 * 1024 + 1);
    buffer[0] = 0xff;
    buffer[1] = 0xd8;
    buffer[2] = 0xff;
    return buffer;
  }

  it("accepts valid PDFs and stores the real decoded size", () => {
    expect(
      validateDocumentAttachmentFile({
        fileName: "factura.pdf",
        mimeType: "application/pdf",
        buffer: pdfBuffer,
      })
    ).toEqual(
      expect.objectContaining({
        fileName: "factura.pdf",
        mimeType: "application/pdf",
        fileSize: pdfBuffer.byteLength,
      })
    );
  });

  it("rejects oversized PDFs", () => {
    expect(() =>
      validateDocumentAttachmentFile({
        fileName: "factura.pdf",
        mimeType: "application/pdf",
        buffer: oversizedPdfBuffer(),
      })
    ).toThrow("El PDF no puede superar 10 MB");
  });

  it("rejects unsupported file types", () => {
    expect(() =>
      validateDocumentAttachmentFile({
        fileName: "nota.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("hola"),
      })
    ).toThrow("Solo se permiten archivos PDF o imagenes JPG, PNG y WebP");
  });

  it("rejects files with a false MIME or extension", () => {
    expect(() =>
      validateDocumentAttachmentFile({
        fileName: "factura.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("no soy pdf"),
      })
    ).toThrow("El archivo no parece ser un PDF valido");
  });

  it("rejects images over the compressed image limit", () => {
    expect(() =>
      validateDocumentAttachmentFile({
        fileName: "evidencia.jpg",
        mimeType: "image/jpeg",
        buffer: oversizedJpegBuffer(),
      })
    ).toThrow("La imagen comprimida no puede superar 5 MB");
  });

  it("allows project administrators to upload purchase order attachments", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 44,
          projectId: 1,
          status: "emitida",
        },
      } as any);
    const storagePutSpy = vi.spyOn(storage, "storagePut").mockResolvedValue({
      key: "buildreq/purchase_order/44/test-factura.pdf",
      url: "https://storage.local/factura.pdf",
    });
    const createAttachmentSpy = vi
      .spyOn(db, "createProcurementDocumentAttachmentIfMutable")
      .mockResolvedValue({ id: 700 });

    await expect(
      caller.attachments.upload({
        entityType: "purchase_order",
        entityId: 44,
        fileName: "factura.pdf",
        fileData: pdfBuffer.toString("base64"),
        mimeType: "application/pdf",
        fileSize: 1,
        category: "orden_compra",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 700,
        url: "https://storage.local/factura.pdf",
      })
    );
    expect(createAttachmentSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "purchase_order",
        entityId: 44,
        fileName: "factura.pdf",
        mimeType: "application/pdf",
        fileSize: pdfBuffer.byteLength,
      })
    );

    getPurchaseOrderByIdSpy.mockRestore();
    storagePutSpy.mockRestore();
    createAttachmentSpy.mockRestore();
  });

  it("replaces every current attachment when uploading an invoice file", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      invoice: {
        id: 10,
        projectId: 1,
        status: "borrador",
      },
    } as any);
    const storagePutSpy = vi.spyOn(storage, "storagePut").mockResolvedValue({
      key: "buildreq/invoice/10/nueva-factura.pdf",
      url: "https://storage.local/nueva-factura.pdf",
    });
    const replaceInvoiceAttachmentsSpy = vi
      .spyOn(db, "replaceInvoiceAttachments")
      .mockResolvedValue({
        id: 701,
        replacedAttachments: [
          {
            id: 699,
            fileKey: "buildreq/invoice/10/recepcion.pdf",
          },
          {
            id: 700,
            fileKey: "buildreq/invoice/10/factura-anterior.pdf",
          },
        ],
      } as any);
    const storageDeleteSpy = vi
      .spyOn(storage, "storageDelete")
      .mockImplementation(async fileKey => ({ key: fileKey }));

    await expect(
      caller.attachments.upload({
        entityType: "invoice",
        entityId: 10,
        fileName: "nueva-factura.pdf",
        fileData: pdfBuffer.toString("base64"),
        mimeType: "application/pdf",
        fileSize: pdfBuffer.byteLength,
        category: "factura",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 701,
        url: "https://storage.local/nueva-factura.pdf",
      })
    );
    expect(replaceInvoiceAttachmentsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "invoice",
        entityId: 10,
        fileName: "nueva-factura.pdf",
        category: "factura",
      })
    );
    expect(storageDeleteSpy).toHaveBeenCalledTimes(2);
    expect(storageDeleteSpy).toHaveBeenCalledWith(
      "buildreq/invoice/10/recepcion.pdf"
    );
    expect(storageDeleteSpy).toHaveBeenCalledWith(
      "buildreq/invoice/10/factura-anterior.pdf"
    );

    getInvoiceByIdSpy.mockRestore();
    storagePutSpy.mockRestore();
    replaceInvoiceAttachmentsSpy.mockRestore();
    storageDeleteSpy.mockRestore();
  });

  it("allows deleting an attachment from a draft invoice with historical files", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getAttachmentByIdSpy = vi
      .spyOn(db, "getAttachmentById")
      .mockResolvedValue({
        id: 700,
        entityType: "invoice",
        entityId: 10,
        fileName: "factura-anterior.pdf",
        fileKey: "buildreq/invoice/10/factura-anterior.pdf",
      } as any);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      invoice: {
        id: 10,
        projectId: 1,
        status: "borrador",
      },
    } as any);
    const storageDeleteSpy = vi
      .spyOn(storage, "storageDelete")
      .mockResolvedValue({
        key: "buildreq/invoice/10/factura-anterior.pdf",
      });
    const deleteAttachmentSpy = vi
      .spyOn(db, "deleteAttachment")
      .mockResolvedValue({ success: true });

    await expect(caller.attachments.delete({ id: 700 })).resolves.toEqual({
      success: true,
    });
    expect(storageDeleteSpy).toHaveBeenCalledWith(
      "buildreq/invoice/10/factura-anterior.pdf"
    );
    expect(deleteAttachmentSpy).toHaveBeenCalledWith(700);

    getAttachmentByIdSpy.mockRestore();
    getInvoiceByIdSpy.mockRestore();
    storageDeleteSpy.mockRestore();
    deleteAttachmentSpy.mockRestore();
  });

  it("allows project warehouse users to upload purchase request attachments", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 33,
          projectId: 1,
          status: "pendiente",
          approvalStatus: null,
        },
        items: [],
      } as any);
    const storagePutSpy = vi.spyOn(storage, "storagePut").mockResolvedValue({
      key: "buildreq/purchase_request/33/cotizacion.pdf",
      url: "https://storage.local/cotizacion.pdf",
    });
    const createAttachmentSpy = vi
      .spyOn(db, "createProcurementDocumentAttachmentIfMutable")
      .mockResolvedValue({ id: 708 });

    await expect(
      caller.attachments.upload({
        entityType: "purchase_request",
        entityId: 33,
        fileName: "cotizacion.pdf",
        fileData: pdfBuffer.toString("base64"),
        mimeType: "application/pdf",
        fileSize: pdfBuffer.byteLength,
        category: "documento_proveedor",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 708,
        url: "https://storage.local/cotizacion.pdf",
      })
    );
    expect(createAttachmentSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "purchase_request",
        entityId: 33,
        fileName: "cotizacion.pdf",
        category: "documento_proveedor",
        uploadedById: ctx.user.id,
      })
    );

    getPurchaseRequestByIdSpy.mockRestore();
    storagePutSpy.mockRestore();
    createAttachmentSpy.mockRestore();
  });

  it.each([
    ["pending approval", "en_revision", "pendiente", true],
    ["approved", "aprobada", "aprobada", false],
  ] as const)(
    "handles purchase request attachment uploads while the SC is %s",
    async (_label, status, approvalStatus, shouldAllow) => {
      const { ctx } = createProjectBodegueroContext();
      const caller = appRouter.createCaller(ctx);
      const getPurchaseRequestByIdSpy = vi
        .spyOn(db, "getPurchaseRequestById")
        .mockResolvedValue({
          purchaseRequest: {
            id: 33,
            projectId: 1,
            status,
            approvalStatus,
          },
          items: [],
        } as any);
      const storagePutSpy = vi.spyOn(storage, "storagePut").mockResolvedValue({
        key: "buildreq/purchase_request/33/cotizacion-pendiente.pdf",
        url: "https://storage.local/cotizacion-pendiente.pdf",
      });
      const createAttachmentSpy = vi
        .spyOn(db, "createProcurementDocumentAttachmentIfMutable")
        .mockResolvedValue({ id: 709 });

      const action = caller.attachments.upload({
        entityType: "purchase_request",
        entityId: 33,
        fileName: "cotizacion.pdf",
        fileData: pdfBuffer.toString("base64"),
        mimeType: "application/pdf",
        fileSize: pdfBuffer.byteLength,
        category: "documento_proveedor",
      });
      if (shouldAllow) {
        await expect(action).resolves.toEqual(
          expect.objectContaining({
            id: 709,
            url: "https://storage.local/cotizacion-pendiente.pdf",
          })
        );
        expect(storagePutSpy).toHaveBeenCalledOnce();
        expect(createAttachmentSpy).toHaveBeenCalledOnce();
      } else {
        await expect(action).rejects.toMatchObject({
          code: "BAD_REQUEST",
          message: "La solicitud de compra ya no permite modificar adjuntos",
        });
        expect(storagePutSpy).not.toHaveBeenCalled();
        expect(createAttachmentSpy).not.toHaveBeenCalled();
      }

      getPurchaseRequestByIdSpy.mockRestore();
      storagePutSpy.mockRestore();
      createAttachmentSpy.mockRestore();
    }
  );

  it.each([
    [
      "purchase_request",
      "La solicitud de compra ya no permite modificar adjuntos",
    ],
    ["purchase_order", "La orden ya no permite modificar adjuntos"],
  ] as const)(
    "removes the uploaded object when %s becomes locked before the attachment insert",
    async (entityType, lockedMessage) => {
      const { ctx } =
        entityType === "purchase_request"
          ? createProjectBodegueroContext()
          : createProjectAdminContext();
      const caller = appRouter.createCaller(ctx);
      const getDocumentSpy =
        entityType === "purchase_request"
          ? vi.spyOn(db, "getPurchaseRequestById").mockResolvedValue({
              purchaseRequest: {
                id: 33,
                projectId: 1,
                status: "pendiente",
                approvalStatus: null,
              },
              items: [],
            } as any)
          : vi.spyOn(db, "getPurchaseOrderById").mockResolvedValue({
              purchaseOrder: {
                id: 33,
                projectId: 1,
                status: "borrador",
                approvalStatus: null,
              },
            } as any);
      const storagePutSpy = vi.spyOn(storage, "storagePut").mockResolvedValue({
        key: `buildreq/${entityType}/33/soporte.pdf`,
        url: "https://storage.local/soporte.pdf",
      });
      const createAttachmentSpy = vi
        .spyOn(db, "createProcurementDocumentAttachmentIfMutable")
        .mockRejectedValue(
          new db.ProcurementAttachmentMutationError("locked", lockedMessage)
        );
      const storageDeleteSpy = vi
        .spyOn(storage, "storageDelete")
        .mockResolvedValue({ key: `buildreq/${entityType}/33/soporte.pdf` });

      await expect(
        caller.attachments.upload({
          entityType,
          entityId: 33,
          fileName: "soporte.pdf",
          fileData: pdfBuffer.toString("base64"),
          mimeType: "application/pdf",
          fileSize: pdfBuffer.byteLength,
          category: "otro",
        })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: lockedMessage,
      });
      expect(storagePutSpy).toHaveBeenCalledOnce();
      expect(createAttachmentSpy).toHaveBeenCalledOnce();
      expect(storageDeleteSpy).toHaveBeenCalledWith(
        expect.stringMatching(`^buildreq/${entityType}/33/`)
      );

      getDocumentSpy.mockRestore();
      storagePutSpy.mockRestore();
      createAttachmentSpy.mockRestore();
      storageDeleteSpy.mockRestore();
    }
  );

  it("mirrors receipt attachments to the generated draft invoice", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getReceiptByIdSpy = vi.spyOn(db, "getReceiptById").mockResolvedValue({
      receipt: {
        id: 81,
        projectId: 1,
      },
      invoice: {
        id: 910,
        projectId: 1,
        status: "borrador",
      },
    } as any);
    const storagePutSpy = vi
      .spyOn(storage, "storagePut")
      .mockResolvedValueOnce({
        key: "buildreq/receipt/81/comprobante.pdf",
        url: "https://storage.local/comprobante.pdf",
      })
      .mockResolvedValueOnce({
        key: "buildreq/invoice/910/comprobante.pdf",
        url: "https://storage.local/factura-comprobante.pdf",
      });
    const createAttachmentSpy = vi
      .spyOn(db, "createAttachment")
      .mockResolvedValueOnce({ id: 701 });
    const replaceInvoiceAttachmentsSpy = vi
      .spyOn(db, "replaceInvoiceAttachments")
      .mockResolvedValue({
        id: 702,
        replacedAttachments: [],
      });

    await expect(
      caller.attachments.upload({
        entityType: "receipt",
        entityId: 81,
        fileName: "comprobante.pdf",
        fileData: pdfBuffer.toString("base64"),
        mimeType: "application/pdf",
        fileSize: pdfBuffer.byteLength,
        category: "comprobante_entrega",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 701,
        url: "https://storage.local/comprobante.pdf",
      })
    );

    expect(storagePutSpy).toHaveBeenCalledTimes(2);
    expect(createAttachmentSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "receipt",
        entityId: 81,
        fileName: "comprobante.pdf",
        category: "comprobante_entrega",
      })
    );
    expect(replaceInvoiceAttachmentsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "invoice",
        entityId: 910,
        fileName: "comprobante.pdf",
        category: "factura",
      })
    );

    getReceiptByIdSpy.mockRestore();
    storagePutSpy.mockRestore();
    createAttachmentSpy.mockRestore();
    replaceInvoiceAttachmentsSpy.mockRestore();
  });

  it("blocks project warehouse users from uploading purchase order attachments", async () => {
    const { ctx } = createProjectBodegueroContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 44,
          projectId: 1,
          status: "emitida",
        },
      } as any);
    const storagePutSpy = vi.spyOn(storage, "storagePut");

    await expect(
      caller.attachments.upload({
        entityType: "purchase_order",
        entityId: 44,
        fileName: "factura.pdf",
        fileData: pdfBuffer.toString("base64"),
        mimeType: "application/pdf",
        fileSize: pdfBuffer.byteLength,
        category: "orden_compra",
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        "No tiene permisos para administrar adjuntos de órdenes de compra",
    });
    expect(storagePutSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    storagePutSpy.mockRestore();
  });

  it.each(["superintendente_aprobador", "gerente"] as const)(
    "lets %s view pending purchase order attachments without managing them",
    async buildreqRole => {
      const { ctx } = createProcurementApproverContext(buildreqRole);
      const caller = appRouter.createCaller(ctx);
      const getPurchaseOrderByIdSpy = vi
        .spyOn(db, "getPurchaseOrderById")
        .mockResolvedValue({
          purchaseOrder: {
            id: 44,
            projectId: 1,
            status: "pendiente_aprobacion",
            approvalStatus: "pendiente",
            currency: "HNL",
          },
          approvalHistory: [{ id: 1, action: "submitted" }],
          summary: { total: 300000 },
        } as any);
      const getAttachmentsByEntitySpy = vi
        .spyOn(db, "getAttachmentsByEntity")
        .mockResolvedValue([
          {
            id: 99,
            fileName: "soporte-oc.pdf",
            fileKey: "buildreq/purchase_order/44/soporte-oc.pdf",
          },
        ] as any);
      const storageGetSpy = vi.spyOn(storage, "storageGet").mockResolvedValue({
        key: "buildreq/purchase_order/44/soporte-oc.pdf",
        url: "https://storage.local/soporte-oc.pdf",
      });
      const storagePutSpy = vi.spyOn(storage, "storagePut");

      await expect(
        caller.attachments.getByEntity({
          entityType: "purchase_order",
          entityId: 44,
        })
      ).resolves.toEqual([
        expect.objectContaining({
          id: 99,
          fileUrl: "https://storage.local/soporte-oc.pdf",
        }),
      ]);

      await expect(
        caller.attachments.upload({
          entityType: "purchase_order",
          entityId: 44,
          fileName: "otro-soporte.pdf",
          fileData: pdfBuffer.toString("base64"),
          mimeType: "application/pdf",
          fileSize: pdfBuffer.byteLength,
          category: "orden_compra",
        })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message:
          "No tiene permisos para administrar adjuntos de órdenes de compra",
      });
      expect(storagePutSpy).not.toHaveBeenCalled();

      getPurchaseOrderByIdSpy.mockRestore();
      getAttachmentsByEntitySpy.mockRestore();
      storageGetSpy.mockRestore();
      storagePutSpy.mockRestore();
    }
  );

  it("lets Contable view purchase order attachments but not upload them", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 44,
          projectId: 1,
          status: "emitida",
        },
      } as any);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([
        {
          id: 99,
          fileName: "orden.pdf",
          fileKey: "buildreq/purchase_order/44/orden.pdf",
        },
      ] as any);
    const storageGetSpy = vi.spyOn(storage, "storageGet").mockResolvedValue({
      key: "buildreq/purchase_order/44/orden.pdf",
      url: "https://storage.local/orden.pdf",
    });
    const storagePutSpy = vi.spyOn(storage, "storagePut");

    await expect(
      caller.attachments.getByEntity({
        entityType: "purchase_order",
        entityId: 44,
      })
    ).resolves.toEqual([expect.objectContaining({ id: 99 })]);

    await expect(
      caller.attachments.upload({
        entityType: "purchase_order",
        entityId: 44,
        fileName: "orden.pdf",
        fileData: pdfBuffer.toString("base64"),
        mimeType: "application/pdf",
        fileSize: pdfBuffer.byteLength,
        category: "orden_compra",
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        "No tiene permisos para administrar adjuntos de órdenes de compra",
    });
    expect(storagePutSpy).not.toHaveBeenCalled();

    getPurchaseOrderByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    storageGetSpy.mockRestore();
    storagePutSpy.mockRestore();
  });

  it("lets Contable view receipt attachments but not upload them", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const getReceiptByIdSpy = vi.spyOn(db, "getReceiptById").mockResolvedValue({
      receipt: {
        id: 81,
        projectId: 1,
        status: "completa",
      },
    } as any);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([
        {
          id: 100,
          fileName: "comprobante.pdf",
          fileKey: "buildreq/receipt/81/comprobante.pdf",
        },
      ] as any);
    const storageGetSpy = vi.spyOn(storage, "storageGet").mockResolvedValue({
      key: "buildreq/receipt/81/comprobante.pdf",
      url: "https://storage.local/comprobante.pdf",
    });
    const storagePutSpy = vi.spyOn(storage, "storagePut");

    await expect(
      caller.attachments.getByEntity({
        entityType: "receipt",
        entityId: 81,
      })
    ).resolves.toEqual([expect.objectContaining({ id: 100 })]);

    await expect(
      caller.attachments.upload({
        entityType: "receipt",
        entityId: 81,
        fileName: "comprobante.pdf",
        fileData: pdfBuffer.toString("base64"),
        mimeType: "application/pdf",
        fileSize: pdfBuffer.byteLength,
        category: "comprobante_entrega",
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "No tiene permisos para administrar adjuntos de recepciones",
    });
    expect(storagePutSpy).not.toHaveBeenCalled();

    getReceiptByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    storageGetSpy.mockRestore();
    storagePutSpy.mockRestore();
  });

  it.each(["superintendente_aprobador", "gerente"] as const)(
    "does not expose receipt attachments to %s even with base admin role",
    async buildreqRole => {
      const { ctx } = createProcurementApproverContext(buildreqRole, {
        role: "admin",
      });
      const caller = appRouter.createCaller(ctx);
      const getReceiptByIdSpy = vi
        .spyOn(db, "getReceiptById")
        .mockResolvedValue({
          receipt: {
            id: 81,
            projectId: 1,
            status: "completa",
          },
        } as any);
      const storageGetSpy = vi.spyOn(storage, "storageGet");
      const storagePutSpy = vi.spyOn(storage, "storagePut");

      await expect(
        caller.attachments.getByEntity({
          entityType: "receipt",
          entityId: 81,
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller.attachments.upload({
          entityType: "receipt",
          entityId: 81,
          fileName: "comprobante.pdf",
          fileData: pdfBuffer.toString("base64"),
          mimeType: "application/pdf",
          fileSize: pdfBuffer.byteLength,
          category: "comprobante_entrega",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(storageGetSpy).not.toHaveBeenCalled();
      expect(storagePutSpy).not.toHaveBeenCalled();

      getReceiptByIdSpy.mockRestore();
      storageGetSpy.mockRestore();
      storagePutSpy.mockRestore();
    }
  );

  it.each([
    ["invoice", "No tiene permisos para administrar adjuntos de facturas"],
    [
      "transfer_request",
      "No tiene permisos para administrar adjuntos de solicitudes de traslado",
    ],
  ] as const)(
    "does not let procurement approvers manage %s attachments with base admin role",
    async (entityType, message) => {
      const { ctx } = createProcurementApproverContext(
        "superintendente_aprobador",
        {
          role: "admin",
        }
      );
      const caller = appRouter.createCaller(ctx);
      const getDocumentSpy =
        entityType === "invoice"
          ? vi.spyOn(db, "getInvoiceById").mockResolvedValue({
              invoice: { id: 10, projectId: 1, status: "borrador" },
            } as any)
          : vi.spyOn(db, "getTransferRequestById").mockResolvedValue({
              transferRequest: {
                id: 10,
                projectId: 1,
                status: "pendiente",
              },
            } as any);
      const storagePutSpy = vi.spyOn(storage, "storagePut");

      await expect(
        caller.attachments.upload({
          entityType,
          entityId: 10,
          fileName: "soporte.pdf",
          fileData: pdfBuffer.toString("base64"),
          mimeType: "application/pdf",
          fileSize: pdfBuffer.byteLength,
          category: "otro",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN", message });
      expect(storagePutSpy).not.toHaveBeenCalled();

      getDocumentSpy.mockRestore();
      storagePutSpy.mockRestore();
    }
  );

  it("does not let procurement approvers delete supplier attachments with base admin role", async () => {
    const { ctx } = createProcurementApproverContext(
      "superintendente_aprobador",
      {
        role: "admin",
      }
    );
    const caller = appRouter.createCaller(ctx);
    const getAttachmentByIdSpy = vi
      .spyOn(db, "getAttachmentById")
      .mockResolvedValue({
        id: 88,
        entityType: "supplier",
        entityId: 10,
        fileKey: "buildreq/supplier/10/constancia.pdf",
      } as any);
    const getSupplierByIdSpy = vi
      .spyOn(db, "getSupplierById")
      .mockResolvedValue({ id: 10, name: "Proveedor" } as any);
    const storageDeleteSpy = vi.spyOn(storage, "storageDelete");

    await expect(caller.attachments.delete({ id: 88 })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "No tiene permisos para administrar documentos del proveedor",
    });
    expect(storageDeleteSpy).not.toHaveBeenCalled();

    getAttachmentByIdSpy.mockRestore();
    getSupplierByIdSpy.mockRestore();
    storageDeleteSpy.mockRestore();
  });

  it("allows any authenticated role to upload transfer request attachments", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 66,
          requestNumber: "ST-004-00000005",
          projectId: 1,
          status: "pendiente",
        },
        items: [],
      } as any);
    const storagePutSpy = vi.spyOn(storage, "storagePut").mockResolvedValue({
      key: "buildreq/transfer_request/66/evidencia.pdf",
      url: "https://storage.local/evidencia.pdf",
    });
    const createAttachmentSpy = vi
      .spyOn(db, "createAttachment")
      .mockResolvedValue({ id: 707 });

    await expect(
      caller.attachments.upload({
        entityType: "transfer_request",
        entityId: 66,
        fileName: "evidencia.pdf",
        fileData: pdfBuffer.toString("base64"),
        mimeType: "application/pdf",
        fileSize: pdfBuffer.byteLength,
        category: "otro",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 707,
        url: "https://storage.local/evidencia.pdf",
      })
    );
    expect(createAttachmentSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "transfer_request",
        entityId: 66,
        fileName: "evidencia.pdf",
        fileSize: pdfBuffer.byteLength,
        uploadedById: ctx.user!.id,
      })
    );

    getTransferRequestByIdSpy.mockRestore();
    storagePutSpy.mockRestore();
    createAttachmentSpy.mockRestore();
  });

  it("lets Contable view reviewed and accounted invoice attachments but not upload them", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById").mockResolvedValue({
      invoice: {
        id: 10,
        projectId: 1,
        status: "revisada",
      },
    } as any);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([
        {
          id: 99,
          fileName: "factura.pdf",
          fileKey: "buildreq/invoice/10/factura.pdf",
        },
      ] as any);
    const storageGetSpy = vi.spyOn(storage, "storageGet").mockResolvedValue({
      key: "buildreq/invoice/10/factura.pdf",
      url: "https://storage.local/factura.pdf",
    });
    const storagePutSpy = vi.spyOn(storage, "storagePut");

    await expect(
      caller.attachments.getByEntity({
        entityType: "invoice",
        entityId: 10,
      })
    ).resolves.toEqual([expect.objectContaining({ id: 99 })]);

    getInvoiceByIdSpy.mockResolvedValue({
      invoice: {
        id: 10,
        projectId: 1,
        status: "registrada",
      },
    } as any);
    await expect(
      caller.attachments.getByEntity({
        entityType: "invoice",
        entityId: 10,
      })
    ).resolves.toEqual([expect.objectContaining({ id: 99 })]);

    await expect(
      caller.attachments.upload({
        entityType: "invoice",
        entityId: 10,
        fileName: "factura.pdf",
        fileData: pdfBuffer.toString("base64"),
        mimeType: "application/pdf",
        fileSize: pdfBuffer.byteLength,
        category: "factura",
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "No tiene permisos para administrar adjuntos de facturas",
    });
    expect(storagePutSpy).not.toHaveBeenCalled();

    getInvoiceByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    storageGetSpy.mockRestore();
    storagePutSpy.mockRestore();
  });

  it("lets Superintendente view and upload assigned requisition attachments", async () => {
    const { ctx } = createSuperintendentContext({
      assignedProjectId: 1,
      assignedProjectIds: [1],
    });
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 55,
          requestedById: 99,
          projectId: 1,
        },
      } as any);
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([
        {
          id: 99,
          fileName: "soporte.pdf",
          fileKey: "buildreq/material_request/55/soporte.pdf",
        },
      ] as any);
    const storageGetSpy = vi.spyOn(storage, "storageGet").mockResolvedValue({
      key: "buildreq/material_request/55/soporte.pdf",
      url: "https://storage.local/soporte.pdf",
    });
    const storagePutSpy = vi.spyOn(storage, "storagePut").mockResolvedValue({
      key: "buildreq/material_request/55/soporte-nuevo.pdf",
      url: "https://storage.local/soporte-nuevo.pdf",
    });
    const createAttachmentSpy = vi
      .spyOn(db, "createAttachment")
      .mockResolvedValue({ id: 100 });

    await expect(
      caller.attachments.getByEntity({
        entityType: "material_request",
        entityId: 55,
      })
    ).resolves.toEqual([expect.objectContaining({ id: 99 })]);

    await expect(
      caller.attachments.upload({
        entityType: "material_request",
        entityId: 55,
        fileName: "soporte.pdf",
        fileData: pdfBuffer.toString("base64"),
        mimeType: "application/pdf",
        fileSize: pdfBuffer.byteLength,
        category: "otro",
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 100,
        url: "https://storage.local/soporte-nuevo.pdf",
      })
    );
    expect(storagePutSpy).toHaveBeenCalled();
    expect(createAttachmentSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "material_request",
        entityId: 55,
        fileName: "soporte.pdf",
        fileSize: pdfBuffer.byteLength,
      })
    );

    getMaterialRequestByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    storageGetSpy.mockRestore();
    storagePutSpy.mockRestore();
    createAttachmentSpy.mockRestore();
  });

  it("lets Contable view draft, rejected and voided invoice attachments", async () => {
    const { ctx } = createContableContext();
    const caller = appRouter.createCaller(ctx);
    const getInvoiceByIdSpy = vi.spyOn(db, "getInvoiceById");
    const getAttachmentsByEntitySpy = vi
      .spyOn(db, "getAttachmentsByEntity")
      .mockResolvedValue([
        {
          id: 99,
          fileName: "factura.pdf",
          fileKey: "buildreq/invoice/10/factura.pdf",
        },
      ] as any);
    const storageGetSpy = vi.spyOn(storage, "storageGet").mockResolvedValue({
      key: "buildreq/invoice/10/factura.pdf",
      url: "https://storage.local/factura.pdf",
    });

    for (const status of ["borrador", "rechazada", "anulada"] as const) {
      getInvoiceByIdSpy.mockResolvedValueOnce({
        invoice: {
          id: 10,
          projectId: 1,
          status,
        },
      } as any);

      await expect(
        caller.attachments.getByEntity({
          entityType: "invoice",
          entityId: 10,
        })
      ).resolves.toEqual([expect.objectContaining({ id: 99 })]);
    }

    getInvoiceByIdSpy.mockRestore();
    getAttachmentsByEntitySpy.mockRestore();
    storageGetSpy.mockRestore();
  });

  it("deletes attachment files from storage after authorization", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getAttachmentByIdSpy = vi
      .spyOn(db, "getAttachmentById")
      .mockResolvedValue({
        id: 700,
        entityType: "purchase_order",
        entityId: 44,
        fileKey: "buildreq/purchase_order/44/factura.pdf",
      } as any);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 44,
          projectId: 1,
          status: "emitida",
        },
      } as any);
    const storageDeleteSpy = vi
      .spyOn(storage, "storageDelete")
      .mockResolvedValue({ key: "buildreq/purchase_order/44/factura.pdf" });
    const deleteAttachmentSpy = vi
      .spyOn(db, "deleteProcurementDocumentAttachmentIfMutable")
      .mockResolvedValue({
        success: true,
        attachment: {
          id: 700,
          entityType: "purchase_order",
          entityId: 44,
          fileKey: "buildreq/purchase_order/44/factura.pdf",
        },
      } as any);

    await expect(caller.attachments.delete({ id: 700 })).resolves.toEqual({
      success: true,
    });
    expect(storageDeleteSpy).toHaveBeenCalledWith(
      "buildreq/purchase_order/44/factura.pdf"
    );
    expect(deleteAttachmentSpy.mock.invocationCallOrder[0]).toBeLessThan(
      storageDeleteSpy.mock.invocationCallOrder[0]
    );

    getAttachmentByIdSpy.mockRestore();
    getPurchaseOrderByIdSpy.mockRestore();
    storageDeleteSpy.mockRestore();
    deleteAttachmentSpy.mockRestore();
  });

  it("does not delete the attachment object when its purchase order becomes approved", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getAttachmentByIdSpy = vi
      .spyOn(db, "getAttachmentById")
      .mockResolvedValue({
        id: 700,
        entityType: "purchase_order",
        entityId: 44,
        fileKey: "buildreq/purchase_order/44/factura.pdf",
      } as any);
    const getPurchaseOrderByIdSpy = vi
      .spyOn(db, "getPurchaseOrderById")
      .mockResolvedValue({
        purchaseOrder: {
          id: 44,
          projectId: 1,
          status: "emitida",
          approvalStatus: "no_requiere",
        },
      } as any);
    const deleteAttachmentSpy = vi
      .spyOn(db, "deleteProcurementDocumentAttachmentIfMutable")
      .mockRejectedValue(
        new db.ProcurementAttachmentMutationError(
          "locked",
          "La orden ya no permite modificar adjuntos"
        )
      );
    const storageDeleteSpy = vi.spyOn(storage, "storageDelete");

    await expect(caller.attachments.delete({ id: 700 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "La orden ya no permite modificar adjuntos",
    });
    expect(deleteAttachmentSpy).toHaveBeenCalledWith(700);
    expect(storageDeleteSpy).not.toHaveBeenCalled();

    getAttachmentByIdSpy.mockRestore();
    getPurchaseOrderByIdSpy.mockRestore();
    deleteAttachmentSpy.mockRestore();
    storageDeleteSpy.mockRestore();
  });
});

describe("BuildReq - Transfer print fields", () => {
  it("defaults Elaborado por to the confirmer when no manual value exists", () => {
    expect(
      getDefaultTransferPreparedByName({
        transfer: { preparedByName: null },
        confirmedBy: { name: "JOSE ALVINO MATHEU ORELLANA" },
      })
    ).toBe("JOSE ALVINO MATHEU ORELLANA");
  });

  it("keeps the manual Elaborado por and never falls back to requester", () => {
    expect(
      getDefaultTransferPreparedByName({
        transfer: { preparedByName: "FRAN GODOY" },
        confirmedBy: { name: "JOSE ALVINO MATHEU ORELLANA" },
      })
    ).toBe("FRAN GODOY");
    expect(
      getDefaultTransferPreparedByName({
        transfer: { preparedByName: "" },
        createdBy: { name: "WILSON OSWALDO MOLINA VARGAS" },
      } as any)
    ).toBe("");
  });
});

// ============================================================
// Tests: Transfer Requests
// ============================================================
describe("BuildReq - Transfer stock aggregation", () => {
  it("blocks duplicate transfer lines when their combined quantity exceeds stock", async () => {
    const lookupAvailableQuantity = vi.fn().mockResolvedValue(2);

    await expect(
      db.assertAggregatedTransferStockAvailability(
        [
          {
            item: {
              sapItemCode: "050500180",
              itemName: "BREAKER 1 POLO 60A",
            },
            transferQuantity: 2,
            sourceProjectId: 24,
            sourceWarehouseId: 24,
            sourceStorageLocation: null,
          },
          {
            item: {
              sapItemCode: "050500180",
              itemName: "BREAKER 1 POLO 60A",
            },
            transferQuantity: 1,
            sourceProjectId: 24,
            sourceWarehouseId: 24,
            sourceStorageLocation: null,
          },
        ],
        lookupAvailableQuantity
      )
    ).rejects.toThrow("Disponible: 2.00, solicitado total: 3.00");

    expect(lookupAvailableQuantity).toHaveBeenCalledTimes(1);
    expect(lookupAvailableQuantity).toHaveBeenCalledWith({
      sapItemCode: "050500180",
      itemName: "BREAKER 1 POLO 60A",
      projectId: 24,
      warehouseId: 24,
      storageLocation: null,
      requestedQuantity: 3,
    });
  });

  it("validates the same SAP code separately when the source warehouse changes", async () => {
    const lookupAvailableQuantity = vi.fn().mockResolvedValue(2);

    await expect(
      db.assertAggregatedTransferStockAvailability(
        [
          {
            item: {
              sapItemCode: "050500180",
              itemName: "BREAKER 1 POLO 60A",
            },
            transferQuantity: 2,
            sourceProjectId: 24,
            sourceWarehouseId: 24,
            sourceStorageLocation: null,
          },
          {
            item: {
              sapItemCode: "050500180",
              itemName: "BREAKER 1 POLO 60A",
            },
            transferQuantity: 1,
            sourceProjectId: 24,
            sourceWarehouseId: 25,
            sourceStorageLocation: null,
          },
        ],
        lookupAvailableQuantity
      )
    ).resolves.toBeUndefined();

    expect(lookupAvailableQuantity).toHaveBeenCalledTimes(2);
  });
});

describe("BuildReq - Transfer Requests", () => {
  it("convertToTransfer rejects a project transfer without an explicit destination warehouse", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 5,
          requestNumber: "ST-2026-0000",
          projectId: 1,
          destinationType: "proyecto",
          destinationProjectId: 2,
          destinationWarehouseId: null,
          status: "pendiente",
        },
        destinationWarehouse: DEFAULT_PROJECT_WAREHOUSE,
        items: [
          {
            id: 30,
            itemName: "LLANTA 11.00R22.5",
            quantity: "1.00",
          },
        ],
      } as any);
    const createTransferFromRequestSpy = vi.spyOn(
      db,
      "createTransferFromRequest"
    );

    await expect(
      caller.transferRequests.convertToTransfer({
        id: 5,
        items: [
          {
            transferRequestItemId: 30,
            quantity: "1.00",
            sourceProjectId: 1,
            sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "Seleccione un proyecto y almacén destino antes de convertir la solicitud",
    });

    expect(createTransferFromRequestSpy).not.toHaveBeenCalled();
    getTransferRequestByIdSpy.mockRestore();
    createTransferFromRequestSpy.mockRestore();
  });

  it("convertToTransfer rejects the same origin and destination project warehouse", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 6,
          requestNumber: "ST-2026-0001",
          projectId: 1,
          destinationType: "proyecto",
          destinationProjectId: 1,
          destinationWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          status: "pendiente",
        },
        items: [
          {
            id: 31,
            itemName: "LLANTA 11.00R22.5",
            quantity: "1.00",
          },
        ],
      } as any);
    const createTransferFromRequestSpy = vi.spyOn(
      db,
      "createTransferFromRequest"
    );

    await expect(
      caller.transferRequests.convertToTransfer({
        id: 6,
        items: [
          {
            transferRequestItemId: 31,
            quantity: "1.00",
            sourceProjectId: 1,
            sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          },
        ],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "LLANTA 11.00R22.5: el proyecto y almacén destino no pueden ser los mismos del origen",
    });

    expect(createTransferFromRequestSpy).not.toHaveBeenCalled();
    getTransferRequestByIdSpy.mockRestore();
    createTransferFromRequestSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can convert transfer requests for their project", async () => {
    const { ctx } = createProjectBodegueroContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 6,
          requestNumber: "ST-2026-0001",
          projectId: 1,
          destinationProjectId: 14,
          status: "pendiente",
        },
        items: [{ id: 31, materialRequestItemId: 21, quantity: "1.00" }],
      } as any);
    const createTransferFromRequestSpy = vi
      .spyOn(db, "createTransferFromRequest")
      .mockResolvedValue({
        id: 44,
        transferNumber: "TR-2026-0001",
        guideNumber: "GR-2026-0001",
        sapCorrelative: "SAP-GR-2026-0001",
      } as any);

    await expect(
      caller.transferRequests.convertToTransfer({
        id: 6,
        items: [
          {
            transferRequestItemId: 31,
            quantity: "1.00",
            sourceProjectId: 1,
            sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
            sourceStorageLocation: " 2C1 ",
          },
        ],
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 44,
        transferNumber: "TR-2026-0001",
      })
    );

    expect(createTransferFromRequestSpy).toHaveBeenCalledWith(6, 6, [
      {
        transferRequestItemId: 31,
        quantity: "1.00",
        sourceProjectId: 1,
        sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
        sourceStorageLocation: "2C1",
      },
    ]);

    getTransferRequestByIdSpy.mockRestore();
    createTransferFromRequestSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can convert transfer requests from unclassified warehouse stock", async () => {
    const { ctx } = createProjectBodegueroContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 7,
          requestNumber: "ST-2026-0002",
          projectId: 1,
          destinationProjectId: 14,
          status: "pendiente",
        },
        items: [{ id: 41, materialRequestItemId: 25, quantity: "1.00" }],
      } as any);
    const createTransferFromRequestSpy = vi
      .spyOn(db, "createTransferFromRequest")
      .mockResolvedValue({
        id: 45,
        transferNumber: "TR-2026-0002",
        guideNumber: "GR-2026-0002",
        sapCorrelative: "SAP-GR-2026-0002",
      } as any);

    await expect(
      caller.transferRequests.convertToTransfer({
        id: 7,
        items: [
          {
            transferRequestItemId: 41,
            quantity: "1.00",
            sourceProjectId: null,
            sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          },
        ],
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 45,
        transferNumber: "TR-2026-0002",
      })
    );

    expect(createTransferFromRequestSpy).toHaveBeenCalledWith(7, 6, [
      {
        transferRequestItemId: 41,
        quantity: "1.00",
        sourceProjectId: null,
        sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
      },
    ]);

    getTransferRequestByIdSpy.mockRestore();
    createTransferFromRequestSpy.mockRestore();
  });

  it("convertToTransfer accepts items from multiple source projects", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 8,
          requestNumber: "ST-2026-0003",
          projectId: 4,
          destinationProjectId: 2,
          status: "pendiente",
        },
        items: [
          { id: 51, materialRequestItemId: 31, quantity: "3.00" },
          { id: 52, materialRequestItemId: 32, quantity: "4.00" },
        ],
      } as any);
    const createTransferFromRequestSpy = vi
      .spyOn(db, "createTransferFromRequest")
      .mockResolvedValue({
        id: 46,
        transferNumber: "TR-2026-0003",
        guideNumber: "GR-2026-0003",
        sapCorrelative: "SAP-GR-2026-0003",
      } as any);
    const items = [
      {
        transferRequestItemId: 51,
        quantity: "3.00",
        sourceProjectId: 4,
        sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
      },
      {
        transferRequestItemId: 52,
        quantity: "4.00",
        sourceProjectId: 6,
        sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
      },
    ];

    await expect(
      caller.transferRequests.convertToTransfer({ id: 8, items })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 46,
        transferNumber: "TR-2026-0003",
      })
    );
    expect(createTransferFromRequestSpy).toHaveBeenCalledWith(8, 3, items);

    getTransferRequestByIdSpy.mockRestore();
    createTransferFromRequestSpy.mockRestore();
  });

  it("Bodeguero de Proyecto cannot convert transfer requests from another project", async () => {
    const { ctx } = createProjectBodegueroContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 6,
          requestNumber: "ST-2026-0001",
          projectId: 7,
          destinationProjectId: 8,
          status: "pendiente",
        },
        items: [{ id: 31, materialRequestItemId: 21, quantity: "1.00" }],
      } as any);
    const createTransferFromRequestSpy = vi.spyOn(
      db,
      "createTransferFromRequest"
    );

    await expect(
      caller.transferRequests.convertToTransfer({
        id: 6,
        items: [
          {
            transferRequestItemId: 31,
            quantity: "1.00",
            sourceProjectId: 7,
            sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          },
        ],
      })
    ).rejects.toThrow(
      "No tiene acceso a solicitudes de traslado de otro proyecto"
    );

    expect(createTransferFromRequestSpy).not.toHaveBeenCalled();
    getTransferRequestByIdSpy.mockRestore();
    createTransferFromRequestSpy.mockRestore();
  });

  it("Bodeguero de Proyecto can update destination warehouse only to an assigned warehouse", async () => {
    const { ctx } = createProjectBodegueroContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 6,
          requestNumber: "ST-2026-0001",
          projectId: 1,
          destinationType: "proyecto",
          destinationProjectId: 1,
          status: "pendiente",
        },
        items: [],
      } as any);
    const listProjectWarehousesSpy = vi
      .spyOn(db, "listProjectWarehouses")
      .mockResolvedValue([
        { id: 101, displayName: "001 - HEH LA BARCA" },
        { id: 102, displayName: "002 - HEH COMAYAGUA" },
      ] as any);
    const listWarehousesSpy = vi
      .spyOn(db, "listWarehouses")
      .mockResolvedValue([
        { id: 102, displayName: "002 - HEH COMAYAGUA" },
      ] as any);
    const updateTransferRequestSpy = vi
      .spyOn(db, "updateTransferRequest")
      .mockResolvedValue({ success: true });

    await expect(
      caller.transferRequests.updateDestinationWarehouse({
        id: 6,
        warehouseId: 102,
      })
    ).resolves.toEqual({ success: true });

    expect(listProjectWarehousesSpy).toHaveBeenCalledWith(1, {
      isActive: true,
    });
    expect(listWarehousesSpy).toHaveBeenCalledWith({
      isActive: true,
      assignedUserId: 6,
    });
    expect(updateTransferRequestSpy).toHaveBeenCalledWith(
      6,
      { destinationWarehouseId: 102 },
      { requirePending: true }
    );

    getTransferRequestByIdSpy.mockRestore();
    listProjectWarehousesSpy.mockRestore();
    listWarehousesSpy.mockRestore();
    updateTransferRequestSpy.mockRestore();
  });

  it("Bodeguero de Proyecto cannot update destination warehouse to an unassigned warehouse", async () => {
    const { ctx } = createProjectBodegueroContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 6,
          requestNumber: "ST-2026-0001",
          projectId: 1,
          destinationType: "proyecto",
          destinationProjectId: 1,
          status: "pendiente",
        },
        items: [],
      } as any);
    const listProjectWarehousesSpy = vi
      .spyOn(db, "listProjectWarehouses")
      .mockResolvedValue([
        { id: 102, displayName: "002 - HEH COMAYAGUA" },
      ] as any);
    const listWarehousesSpy = vi
      .spyOn(db, "listWarehouses")
      .mockResolvedValue([
        { id: 101, displayName: "001 - HEH LA BARCA" },
      ] as any);
    const updateTransferRequestSpy = vi.spyOn(db, "updateTransferRequest");

    await expect(
      caller.transferRequests.updateDestinationWarehouse({
        id: 6,
        warehouseId: 102,
      })
    ).rejects.toThrow(
      "Solo puede elegir una bodega destino asignada a su usuario"
    );

    expect(updateTransferRequestSpy).not.toHaveBeenCalled();
    getTransferRequestByIdSpy.mockRestore();
    listProjectWarehousesSpy.mockRestore();
    listWarehousesSpy.mockRestore();
    updateTransferRequestSpy.mockRestore();
  });

  it("Bodeguero de Proyecto gets a generic stock error when converting without enough stock", async () => {
    const { ctx } = createProjectBodegueroContext({ assignedProjectId: 1 });
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 6,
          requestNumber: "ST-2026-0001",
          projectId: 1,
          destinationProjectId: 1,
          status: "pendiente",
        },
        items: [{ id: 31, materialRequestItemId: 21, quantity: "10.00" }],
      } as any);
    const createTransferFromRequestSpy = vi
      .spyOn(db, "createTransferFromRequest")
      .mockRejectedValue(
        new Error(
          "Stock insuficiente para VARILLA. Disponible: 0.00, solicitado: 10.00."
        )
      );

    await expect(
      caller.transferRequests.convertToTransfer({
        id: 6,
        items: [
          {
            transferRequestItemId: 31,
            quantity: "10.00",
            sourceProjectId: 1,
            sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          },
        ],
      })
    ).rejects.toThrow("Stock insuficiente para completar el traslado");

    getTransferRequestByIdSpy.mockRestore();
    createTransferFromRequestSpy.mockRestore();
  });

  it("convertToTransfer accepts partial and zero quantities for open-flow remainders", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 6,
          requestNumber: "ST-2026-0001",
          status: "pendiente",
        },
        items: [
          { id: 31, materialRequestItemId: 21, quantity: "10.00" },
          { id: 32, materialRequestItemId: 22, quantity: "5.00" },
        ],
      } as any);
    const createTransferFromRequestSpy = vi
      .spyOn(db, "createTransferFromRequest")
      .mockResolvedValue({
        id: 44,
        transferNumber: "TR-2026-0001",
        guideNumber: "GR-2026-0001",
        sapCorrelative: "SAP-GR-2026-0001",
      } as any);

    await expect(
      caller.transferRequests.convertToTransfer({
        id: 6,
        items: [
          {
            transferRequestItemId: 31,
            quantity: "6.00",
            sourceProjectId: 3,
            sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
          },
          { transferRequestItemId: 32, quantity: "0.00" },
        ],
      })
    ).resolves.toEqual(
      expect.objectContaining({
        id: 44,
        transferNumber: "TR-2026-0001",
      })
    );

    expect(createTransferFromRequestSpy).toHaveBeenCalledWith(6, 3, [
      {
        transferRequestItemId: 31,
        quantity: "6.00",
        sourceProjectId: 3,
        sourceWarehouseId: DEFAULT_PROJECT_WAREHOUSE_ID,
      },
      { transferRequestItemId: 32, quantity: "0.00" },
    ]);

    getTransferRequestByIdSpy.mockRestore();
    createTransferFromRequestSpy.mockRestore();
  });

  it("cancel annuls a pending transfer request and returns transfer items to open flow selection", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 6,
          requestNumber: "ST-2026-0001",
          status: "pendiente",
          materialRequestId: 9,
        },
        items: [
          { id: 31, materialRequestItemId: 21 },
          { id: 32, materialRequestItemId: 22 },
        ],
      } as any);
    const getRequestItemByIdSpy = vi
      .spyOn(db, "getRequestItemById")
      .mockImplementation(
        async (id: number) =>
          ({
            21: { id: 21, requestId: 9, assignedFlow: "traslado_proyecto" },
            22: { id: 22, requestId: 9, assignedFlow: "traslado_proyecto" },
          })[id] as any
      );
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true });
    const getActiveSupplyFlowForRequestItemSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockImplementation(
        async ({ requestItemId }: { requestItemId: number }) =>
          ({ id: requestItemId + 300 }) as any
      );
    const updateSupplyFlowRecordSpy = vi
      .spyOn(db, "updateSupplyFlowRecord")
      .mockResolvedValue({ success: true });
    const getRequestItemsByRequestIdSpy = vi
      .spyOn(db, "getRequestItemsByRequestId")
      .mockResolvedValue([
        { id: 21, assignedFlow: null },
        { id: 22, assignedFlow: null },
      ] as any);
    const updateMaterialRequestStatusSpy = vi
      .spyOn(db, "updateMaterialRequestStatus")
      .mockResolvedValue({ success: true });
    const updateTransferRequestSpy = vi
      .spyOn(db, "updateTransferRequest")
      .mockResolvedValue({ success: true });

    await expect(caller.transferRequests.cancel({ id: 6 })).resolves.toEqual({
      success: true,
    });

    expect(updateRequestItemSpy).toHaveBeenCalledWith(21, {
      assignedFlow: null,
      status: "pendiente",
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(22, {
      assignedFlow: null,
      status: "pendiente",
    });
    expect(updateSupplyFlowRecordSpy).toHaveBeenCalledWith(321, {
      status: "cancelado",
      notes: "Flujo cancelado por anular la solicitud ST-2026-0001",
    });
    expect(updateSupplyFlowRecordSpy).toHaveBeenCalledWith(322, {
      status: "cancelado",
      notes: "Flujo cancelado por anular la solicitud ST-2026-0001",
    });
    expect(updateMaterialRequestStatusSpy).toHaveBeenCalledWith(
      9,
      "en_espera",
      3
    );
    expect(updateTransferRequestSpy).toHaveBeenCalledWith(6, {
      status: "anulada",
      rejectionReason: "Solicitud anulada manualmente",
    });

    getTransferRequestByIdSpy.mockRestore();
    getRequestItemByIdSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    getActiveSupplyFlowForRequestItemSpy.mockRestore();
    updateSupplyFlowRecordSpy.mockRestore();
    getRequestItemsByRequestIdSpy.mockRestore();
    updateMaterialRequestStatusSpy.mockRestore();
    updateTransferRequestSpy.mockRestore();
  });

  it("cancel returns linked reverse logistics to pending status", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 6,
          requestNumber: "ST-001-00000006",
          status: "pendiente",
          reverseLogisticId: 88,
        },
        items: [],
      } as any);
    const updateTransferRequestSpy = vi
      .spyOn(db, "updateTransferRequest")
      .mockResolvedValue({ success: true });
    const updateReverseLogisticStatusSpy = vi
      .spyOn(db, "updateReverseLogisticStatus")
      .mockResolvedValue({ success: true });

    await expect(caller.transferRequests.cancel({ id: 6 })).resolves.toEqual({
      success: true,
    });

    expect(updateTransferRequestSpy).toHaveBeenCalledWith(6, {
      status: "anulada",
      rejectionReason: "Solicitud anulada manualmente",
    });
    expect(updateReverseLogisticStatusSpy).toHaveBeenCalledWith(
      88,
      "pendiente"
    );

    getTransferRequestByIdSpy.mockRestore();
    updateTransferRequestSpy.mockRestore();
    updateReverseLogisticStatusSpy.mockRestore();
  });

  it("cancel only allows pending transfer requests", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getTransferRequestByIdSpy = vi
      .spyOn(db, "getTransferRequestById")
      .mockResolvedValue({
        transferRequest: {
          id: 6,
          requestNumber: "ST-2026-0001",
          status: "convertida",
        },
        items: [],
      } as any);

    await expect(caller.transferRequests.cancel({ id: 6 })).rejects.toThrow(
      "Solo se puede cancelar una solicitud de traslado pendiente"
    );

    getTransferRequestByIdSpy.mockRestore();
  });
});

// ============================================================
// Tests: v6 Fixes - Auto-numbering and Supplier
// ============================================================
describe("BuildReq - v6 Auto-numbering and Supplier", () => {
  it("builds project-scoped document numbers by type", () => {
    expect(
      db.buildProjectScopedDocumentNumber({
        prefix: "OC",
        projectCode: "004",
        existingNumbers: [],
      })
    ).toBe("OC-004-00000001");

    expect(
      db.buildProjectScopedDocumentNumber({
        prefix: "OC",
        projectCode: "004",
        existingNumbers: ["OC-004-00000001"],
      })
    ).toBe("OC-004-00000002");

    expect(
      db.buildProjectScopedDocumentNumber({
        prefix: "OC",
        projectCode: "006",
        existingNumbers: ["OC-004-00000001", "OC-004-00000002"],
      })
    ).toBe("OC-006-00000003");

    expect(
      db.buildProjectScopedDocumentNumber({
        prefix: "SC",
        projectCode: "004",
        existingNumbers: ["OC-004-00000001", "OC-004-00000002"],
      })
    ).toBe("SC-004-00000001");

    expect(
      db.buildProjectScopedDocumentNumber({
        prefix: "OC",
        projectCode: "004B",
        existingNumbers: [],
      })
    ).toBe("OC-004B-00000001");

    expect(
      db.buildProjectScopedDocumentNumber({
        prefix: "OC",
        projectCode: "004",
        existingNumbers: [
          "OC-2026-0004",
          "OC-004-00000002",
          "OC-004-00000010",
          "OC-004-9999",
        ],
      })
    ).toBe("OC-004-00000011");
  });

  it("keeps the sequence when a project's visible code changes", () => {
    expect(
      db.buildProjectScopedDocumentNumber({
        prefix: "REQ",
        projectCode: "001B",
        existingNumbers: [
          "REQ-001B - BODEGA VIRTUAL-00000024",
          "REQ-001B - BODEGA VIRTUAL-00000025",
          "SC-001B - BODEGA VIRTUAL-00000099",
        ],
      })
    ).toBe("REQ-001B-00000026");
  });

  it("shares purchase order sequences between OC and CD by project", () => {
    expect(
      db.buildProjectScopedDocumentNumber({
        prefix: "OC",
        projectCode: "007",
        existingNumbers: ["CD-007-00000001", "OC-007-00000002"],
        sequencePrefixes: ["OC", "CD"],
      })
    ).toBe("OC-007-00000003");

    expect(
      db.buildProjectScopedDocumentNumber({
        prefix: "CD",
        projectCode: "007",
        existingNumbers: ["OC-007-00000001", "CD-007-00000002"],
        sequencePrefixes: ["OC", "CD"],
      })
    ).toBe("CD-007-00000003");
  });

  it("createDirectPurchase accepts optional supplierId", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    // Should not throw validation error for supplierId (DB error is acceptable)
    try {
      await caller.supplyFlows.createDirectPurchase({
        requestId: 999,
        requestItemId: 999,
        paymentMethod: "linea_credito",
        supplierId: 5,
      });
    } catch (e: any) {
      // DB not available or record not found is acceptable
      if (
        !e.message?.includes("DB not available") &&
        !e.message?.includes("database") &&
        !e.message?.includes("ECONNRESET") &&
        !e.message?.includes("Cannot read")
      ) {
        // If it's a validation error, that's a real failure
        if (e.code === "BAD_REQUEST") throw e;
      }
    }
  });

  it("project administrator can query latest supplier prices scoped to their project", async () => {
    const { ctx } = createProjectAdminContext();
    const caller = appRouter.createCaller(ctx);
    const getLatestSupplierPurchasePricesSpy = vi
      .spyOn(db, "getLatestSupplierPurchasePrices")
      .mockResolvedValue({
        "05050200058": {
          unitPrice: "125.50",
          supplierId: 7,
          supplierCode: "PL-00889",
          supplierName: "AC/DC INGENERIA INTEGRAL S DE R L DE C V",
          orderNumber: "OC-2026-0010",
          purchasedAt: new Date("2026-04-12"),
        },
      } as any);

    await expect(
      caller.purchaseOrders.latestSupplierPrices({
        supplierId: 7,
        sapCodes: ["05050200058"],
      })
    ).resolves.toEqual({
      "05050200058": {
        unitPrice: "125.50",
        supplierId: 7,
        supplierCode: "PL-00889",
        supplierName: "AC/DC INGENERIA INTEGRAL S DE R L DE C V",
        orderNumber: "OC-2026-0010",
        purchasedAt: new Date("2026-04-12"),
      },
    });

    expect(getLatestSupplierPurchasePricesSpy).toHaveBeenCalledWith({
      supplierId: 7,
      sapCodes: ["05050200058"],
      projectIds: [1],
    });

    getLatestSupplierPurchasePricesSpy.mockRestore();
  });

  it("createDirectPurchase works without supplierId", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    try {
      await caller.supplyFlows.createDirectPurchase({
        requestId: 999,
        requestItemId: 999,
        paymentMethod: "fondo_proyecto",
        // No supplierId - should be fine
      });
    } catch (e: any) {
      if (
        !e.message?.includes("DB not available") &&
        !e.message?.includes("database") &&
        !e.message?.includes("ECONNRESET") &&
        !e.message?.includes("Cannot read")
      ) {
        if (e.code === "BAD_REQUEST") throw e;
      }
    }
  });

  it("createDirectPurchaseBatch creates one purchase request for the selected direct purchase items", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 10,
          projectId: 3,
          requestType: "bienes",
          approvalStatus: "aprobada",
          neededBy: new Date("2026-04-30"),
        },
        items: [
          {
            id: 101,
            itemName: "Cal",
            sapItemCode: "02020100044",
            quantity: "100.00",
            unit: "und",
            approvalStatus: "aprobada",
          },
          {
            id: 102,
            itemName: "Cemento",
            sapItemCode: "05050200058",
            quantity: "200.00",
            unit: "und",
            approvalStatus: "aprobada",
          },
          {
            id: 103,
            itemName: "Aceite",
            sapItemCode: "01010200002",
            quantity: "20.00",
            unit: "und",
            approvalStatus: "aprobada",
          },
        ],
      } as any);
    const getActiveSupplyFlowSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined);
    const createPurchaseRequestSpy = vi
      .spyOn(db, "createPurchaseRequest")
      .mockResolvedValue({ id: 501, requestNumber: "SC-2026-0005" });
    const createRequestItemSpy = vi
      .spyOn(db, "createRequestItem")
      .mockResolvedValue({ id: 301 });
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true });
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockResolvedValue({ id: 900 } as any);
    const getRequestItemsByRequestIdSpy = vi
      .spyOn(db, "getRequestItemsByRequestId")
      .mockResolvedValue([
        { id: 101, assignedFlow: "compra_directa" },
        { id: 102, assignedFlow: "compra_directa" },
        { id: 103, assignedFlow: "compra_directa" },
      ] as any);
    const updateMaterialRequestStatusSpy = vi
      .spyOn(db, "updateMaterialRequestStatus")
      .mockResolvedValue({ success: true });

    await expect(
      caller.supplyFlows.createDirectPurchaseBatch({
        requestId: 10,
        supplierId: 7,
        notes: "Compra agrupada por proveedor",
        items: [
          { requestItemId: 101, quantity: "100.00" },
          { requestItemId: 103, quantity: "10.00" },
        ],
      })
    ).resolves.toEqual({
      success: true,
      purchaseRequestId: 501,
      purchaseRequestNumber: "SC-2026-0005",
      processedItems: 2,
    });

    expect(createPurchaseRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        materialRequestId: 10,
        projectId: 3,
        purchaseType: "compra_directa",
        status: "pendiente",
      }),
      [
        expect.objectContaining({ materialRequestItemId: 101 }),
        expect.objectContaining({
          materialRequestItemId: 301,
          quantity: "10.00",
        }),
      ]
    );
    expect(createSupplyFlowRecordSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 10,
        purchaseOrderNumber: "SC-2026-0005",
        sapDocumentType: "solicitud_compra",
        status: "pendiente",
      })
    );
    expect(updateRequestItemSpy).toHaveBeenCalledWith(103, {
      quantity: "10.00",
    });
    expect(createRequestItemSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 10,
        itemName: "Aceite",
        quantity: "10.00",
        assignedFlow: "compra_directa",
        approvalStatus: "aprobada",
      })
    );

    getMaterialRequestByIdSpy.mockRestore();
    getActiveSupplyFlowSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
    createRequestItemSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    getRequestItemsByRequestIdSpy.mockRestore();
    updateMaterialRequestStatusSpy.mockRestore();
  });

  it("createDirectPurchaseBatch copies selected item notes into the generated purchase request", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockResolvedValue({
        request: {
          id: 10,
          projectId: 3,
          requestType: "bienes",
          approvalStatus: "aprobada",
          neededBy: new Date("2026-04-30"),
        },
        items: [
          {
            id: 101,
            itemName: "Manguera",
            sapItemCode: "0504000016",
            sapItemDescription: "MANGUERA SUCCION 2",
            quantity: "30.00",
            unit: "m",
            approvalStatus: "aprobada",
            notes: "CAMBIO DE EMPAQUES DEL CABEZOTE MAL ESTADO",
          },
        ],
      } as any);
    const getActiveSupplyFlowSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined);
    const createPurchaseRequestSpy = vi
      .spyOn(db, "createPurchaseRequest")
      .mockResolvedValue({ id: 502, requestNumber: "SC-2026-0006" });
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true });
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockResolvedValue({ id: 901 } as any);
    const getRequestItemsByRequestIdSpy = vi
      .spyOn(db, "getRequestItemsByRequestId")
      .mockResolvedValue([{ id: 101, assignedFlow: "compra_directa" }] as any);
    const updateMaterialRequestStatusSpy = vi
      .spyOn(db, "updateMaterialRequestStatus")
      .mockResolvedValue({ success: true });

    await expect(
      caller.supplyFlows.createDirectPurchaseBatch({
        requestId: 10,
        items: [{ requestItemId: 101, quantity: "30.00" }],
      })
    ).resolves.toEqual({
      success: true,
      purchaseRequestId: 502,
      purchaseRequestNumber: "SC-2026-0006",
      processedItems: 1,
    });

    expect(createPurchaseRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        notes: "CAMBIO DE EMPAQUES DEL CABEZOTE MAL ESTADO",
      }),
      [
        expect.objectContaining({
          materialRequestItemId: 101,
          notes: "CAMBIO DE EMPAQUES DEL CABEZOTE MAL ESTADO",
        }),
      ]
    );
    expect(createSupplyFlowRecordSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestItemId: 101,
        notes: "CAMBIO DE EMPAQUES DEL CABEZOTE MAL ESTADO",
      })
    );

    getMaterialRequestByIdSpy.mockRestore();
    getActiveSupplyFlowSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    getRequestItemsByRequestIdSpy.mockRestore();
    updateMaterialRequestStatusSpy.mockRestore();
  });

  it("createDirectPurchaseBatch consolidates same-project items into one purchase request and merges same SAP quantities", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockImplementation(async (requestId: number) => {
        const details: Record<number, any> = {
          10: {
            request: {
              id: 10,
              projectId: 3,
              requestType: "bienes",
              approvalStatus: "aprobada",
              neededBy: new Date("2026-04-30"),
            },
            items: [
              {
                id: 101,
                itemName: "Cemento",
                sapItemCode: "05050200058",
                sapItemDescription: "CEMENTO GRANEL",
                quantity: "100.00",
                unit: "und",
                approvalStatus: "aprobada",
              },
            ],
          },
          11: {
            request: {
              id: 11,
              projectId: 3,
              requestType: "bienes",
              approvalStatus: "aprobada",
              neededBy: new Date("2026-04-28"),
            },
            items: [
              {
                id: 201,
                itemName: "Cemento",
                sapItemCode: "05050200058",
                sapItemDescription: "CEMENTO GRANEL",
                quantity: "200.00",
                unit: "und",
                approvalStatus: "aprobada",
              },
            ],
          },
        };

        return details[requestId] as any;
      });
    const getActiveSupplyFlowSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined);
    const createPurchaseRequestSpy = vi
      .spyOn(db, "createPurchaseRequest")
      .mockResolvedValue({ id: 601, requestNumber: "SC-2026-0010" });
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true });
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockResolvedValue({ id: 901 } as any);
    const getRequestItemsByRequestIdSpy = vi
      .spyOn(db, "getRequestItemsByRequestId")
      .mockResolvedValue([{ id: 1, assignedFlow: "compra_directa" }] as any);
    const updateMaterialRequestStatusSpy = vi
      .spyOn(db, "updateMaterialRequestStatus")
      .mockResolvedValue({ success: true });

    await expect(
      caller.supplyFlows.createDirectPurchaseBatch({
        supplierId: 7,
        notes: "Compra consolidada",
        items: [
          { requestId: 10, requestItemId: 101, quantity: "100.00" },
          { requestId: 11, requestItemId: 201, quantity: "200.00" },
        ],
      })
    ).resolves.toEqual({
      success: true,
      purchaseRequestId: 601,
      purchaseRequestNumber: "SC-2026-0010",
      processedItems: 2,
    });

    expect(createPurchaseRequestSpy).toHaveBeenCalledTimes(1);
    expect(createPurchaseRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 3,
        materialRequestId: null,
        purchaseType: "compra_directa",
        neededBy: new Date("2026-04-28"),
      }),
      [
        expect.objectContaining({
          materialRequestItemId: 101,
          currentSapItemCode: "05050200058",
          quantity: "300.00",
        }),
      ]
    );
    expect(createSupplyFlowRecordSpy).toHaveBeenCalledTimes(2);
    expect(createSupplyFlowRecordSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 10,
        requestItemId: 101,
        purchaseOrderNumber: "SC-2026-0010",
      })
    );
    expect(createSupplyFlowRecordSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 11,
        requestItemId: 201,
        purchaseOrderNumber: "SC-2026-0010",
      })
    );
    expect(updateMaterialRequestStatusSpy).toHaveBeenCalledWith(
      10,
      "en_proceso",
      ctx.user.id
    );
    expect(updateMaterialRequestStatusSpy).toHaveBeenCalledWith(
      11,
      "en_proceso",
      ctx.user.id
    );
    expect(updateRequestItemSpy).toHaveBeenCalledWith(101, {
      assignedFlow: "compra_directa",
      status: "pendiente",
    });
    expect(updateRequestItemSpy).toHaveBeenCalledWith(201, {
      assignedFlow: "compra_directa",
      status: "pendiente",
    });

    getMaterialRequestByIdSpy.mockRestore();
    getActiveSupplyFlowSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    getRequestItemsByRequestIdSpy.mockRestore();
    updateMaterialRequestStatusSpy.mockRestore();
  });

  it("createDirectPurchaseBatch creates a single purchase request for same-supplier items across different projects", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);
    const getMaterialRequestByIdSpy = vi
      .spyOn(db, "getMaterialRequestById")
      .mockImplementation(async (requestId: number) => {
        const details: Record<number, any> = {
          15: {
            request: {
              id: 15,
              projectId: 6,
              requestType: "bienes",
              approvalStatus: "aprobada",
              neededBy: new Date("2026-04-30"),
            },
            items: [
              {
                id: 41,
                itemName: "PRODUCTO 4",
                quantity: "250.00",
                unit: "und",
                approvalStatus: "aprobada",
              },
            ],
          },
          17: {
            request: {
              id: 17,
              projectId: 4,
              requestType: "bienes",
              approvalStatus: "aprobada",
              neededBy: new Date("2026-04-28"),
            },
            items: [
              {
                id: 47,
                itemName: "llantas",
                sapItemCode: "03030200025",
                sapItemDescription: "CALIBRADOR AIRE LLANTAS 150PSI",
                quantity: "40.00",
                unit: "und",
                approvalStatus: "aprobada",
              },
              {
                id: 48,
                itemName: "palas",
                sapItemCode: "03030100035",
                sapItemDescription: "PALA HOYADORA MANUAL",
                quantity: "400.00",
                unit: "und",
                approvalStatus: "aprobada",
              },
            ],
          },
        };

        return details[requestId] as any;
      });
    const getActiveSupplyFlowSpy = vi
      .spyOn(db, "getActiveSupplyFlowForRequestItem")
      .mockResolvedValue(undefined);
    const createPurchaseRequestSpy = vi
      .spyOn(db, "createPurchaseRequest")
      .mockResolvedValue({ id: 777, requestNumber: "SC-2026-0099" });
    const updateRequestItemSpy = vi
      .spyOn(db, "updateRequestItem")
      .mockResolvedValue({ success: true });
    const createSupplyFlowRecordSpy = vi
      .spyOn(db, "createSupplyFlowRecord")
      .mockResolvedValue({ id: 903 } as any);
    const getRequestItemsByRequestIdSpy = vi
      .spyOn(db, "getRequestItemsByRequestId")
      .mockResolvedValue([{ id: 1, assignedFlow: "compra_directa" }] as any);
    const updateMaterialRequestStatusSpy = vi
      .spyOn(db, "updateMaterialRequestStatus")
      .mockResolvedValue({ success: true });

    await expect(
      caller.supplyFlows.createDirectPurchaseBatch({
        supplierId: 8,
        notes: "Unificar SC por proveedor",
        items: [
          { requestId: 17, requestItemId: 47, quantity: "40.00" },
          { requestId: 17, requestItemId: 48, quantity: "400.00" },
          { requestId: 15, requestItemId: 41, quantity: "250.00" },
        ],
      })
    ).resolves.toEqual({
      success: true,
      purchaseRequestId: 777,
      purchaseRequestNumber: "SC-2026-0099",
      processedItems: 3,
    });

    expect(createPurchaseRequestSpy).toHaveBeenCalledTimes(1);
    expect(createPurchaseRequestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        materialRequestId: null,
        purchaseType: "compra_directa",
      }),
      [
        expect.objectContaining({ materialRequestItemId: 47 }),
        expect.objectContaining({ materialRequestItemId: 48 }),
        expect.objectContaining({ materialRequestItemId: 41 }),
      ]
    );
    expect(createSupplyFlowRecordSpy).toHaveBeenCalledTimes(3);
    expect(updateMaterialRequestStatusSpy).toHaveBeenCalledWith(
      17,
      "en_proceso",
      ctx.user.id
    );
    expect(updateMaterialRequestStatusSpy).toHaveBeenCalledWith(
      15,
      "en_proceso",
      ctx.user.id
    );

    getMaterialRequestByIdSpy.mockRestore();
    getActiveSupplyFlowSpy.mockRestore();
    createPurchaseRequestSpy.mockRestore();
    updateRequestItemSpy.mockRestore();
    createSupplyFlowRecordSpy.mockRestore();
    getRequestItemsByRequestIdSpy.mockRestore();
    updateMaterialRequestStatusSpy.mockRestore();
  });

  it("createFromPurchaseRequest can convert a partial quantity and leave SC pending", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 72,
          projectId: 3,
          requestNumber: "SC-2026-0072",
          status: "aprobada",
          approvalStatus: "aprobada",
          purchaseType: "local",
          neededBy: new Date("2026-05-20"),
          sapDocumentNumber: null,
          notes: "Compra parcial",
        },
        items: [
          {
            id: 7201,
            materialRequestItemId: 101,
            originalSapItemCode: "05050200059",
            currentSapItemCode: "05050200059",
            itemName: "CEMENTO GU EN SACO ARGOS 42.5 KG",
            quantity: "200.00",
            convertedQuantity: "0.00",
            pendingConversionQuantity: "200.00",
            receivedQuantity: "0.00",
            unit: "und",
            unitPrice: "100.00",
            notes: null,
          },
        ],
      } as any);
    const listDirectPurchaseFlowItemsByOrderSpy = vi
      .spyOn(db, "listDirectPurchaseFlowItemsByOrder")
      .mockResolvedValue([] as any);
    const createPurchaseOrderSpy = vi
      .spyOn(db, "createPurchaseOrder")
      .mockResolvedValue({ id: 1701, orderNumber: "OC-2026-0170" });
    const adjustPurchaseRequestItemConvertedQuantitySpy = vi
      .spyOn(db, "adjustPurchaseRequestItemConvertedQuantity")
      .mockResolvedValue({ purchaseRequestId: 72 } as any);
    const syncPurchaseRequestConversionStatusSpy = vi
      .spyOn(db, "syncPurchaseRequestConversionStatus")
      .mockResolvedValue("parcialmente_convertida" as any);

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 72,
        itemsToConvert: [
          {
            purchaseRequestItemId: 7201,
            quantity: "100.00",
            unitPrice: "125.50",
            taxCode: "isv_15",
          },
        ],
      })
    ).resolves.toEqual({
      success: true,
      purchaseOrderId: 1701,
      purchaseOrderNumber: "OC-2026-0170",
    });

    expect(createPurchaseOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({ purchaseRequestId: 72 }),
      [
        expect.objectContaining({
          purchaseRequestItemId: 7201,
          quantity: "100.00",
          receivedQuantity: "0.00",
          unitPrice: "125.50",
          taxCode: "isv_15",
        }),
      ]
    );
    expect(adjustPurchaseRequestItemConvertedQuantitySpy).toHaveBeenCalledWith(
      7201,
      "100.00"
    );
    expect(syncPurchaseRequestConversionStatusSpy).toHaveBeenCalledWith(72);

    getPurchaseRequestByIdSpy.mockRestore();
    listDirectPurchaseFlowItemsByOrderSpy.mockRestore();
    createPurchaseOrderSpy.mockRestore();
    adjustPurchaseRequestItemConvertedQuantitySpy.mockRestore();
    syncPurchaseRequestConversionStatusSpy.mockRestore();
  });

  it("createFromPurchaseRequest rejects quantities above the pending SC balance", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 73,
          projectId: 3,
          requestNumber: "SC-2026-0073",
          purchaseType: "local",
          status: "aprobada",
          approvalStatus: "aprobada",
        },
        items: [
          {
            id: 7301,
            itemName: "CEMENTO",
            quantity: "200.00",
            convertedQuantity: "0.00",
            pendingConversionQuantity: "200.00",
            receivedQuantity: "0.00",
            unit: "und",
          },
        ],
      } as any);
    const createPurchaseOrderSpy = vi.spyOn(db, "createPurchaseOrder");

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 73,
        itemsToConvert: [{ purchaseRequestItemId: 7301, quantity: "201.00" }],
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "La cantidad a convertir de CEMENTO excede el saldo pendiente",
    });

    expect(createPurchaseOrderSpy).not.toHaveBeenCalled();

    getPurchaseRequestByIdSpy.mockRestore();
    createPurchaseOrderSpy.mockRestore();
  });

  it("does not convert a purchase request item rejected during approval", async () => {
    const previousSettings = getRuntimeProcurementApprovalSettings();
    const enabledAt = new Date(
      Math.max(
        Date.now(),
        previousSettings.updatedAt
          ? new Date(previousSettings.updatedAt).getTime()
          : 0
      ) + 1
    );
    setRuntimeProcurementApprovalSettings({
      ...previousSettings,
      purchaseRequestApprovalsEnabled: true,
      updatedAt: enabledAt,
    });

    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 74,
          projectId: 3,
          requestNumber: "SC-2026-0074",
          purchaseType: "local",
          status: "aprobada",
          approvalStatus: "aprobada",
        },
        items: [
          {
            id: 7401,
            itemName: "ARTÍCULO NO AUTORIZADO",
            quantity: "5.00",
            convertedQuantity: "0.00",
            approvalStatus: "rechazada",
          },
        ],
      } as any);
    const createPurchaseOrderSpy = vi.spyOn(db, "createPurchaseOrder");

    try {
      await expect(
        caller.purchaseOrders.createFromPurchaseRequest({
          purchaseRequestId: 74,
          itemsToConvert: [{ purchaseRequestItemId: 7401, quantity: "5.00" }],
        })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message:
          "El ítem ARTÍCULO NO AUTORIZADO no fue aprobado y no puede convertirse",
      });
      expect(createPurchaseOrderSpy).not.toHaveBeenCalled();
    } finally {
      getPurchaseRequestByIdSpy.mockRestore();
      createPurchaseOrderSpy.mockRestore();
      setRuntimeProcurementApprovalSettings({
        ...previousSettings,
        updatedAt: new Date(enabledAt.getTime() + 1),
      });
    }
  });

  it("does not convert approved lines while the purchase request still has unresolved items", async () => {
    const previousSettings = getRuntimeProcurementApprovalSettings();
    const enabledAt = new Date(
      Math.max(
        Date.now(),
        previousSettings.updatedAt
          ? new Date(previousSettings.updatedAt).getTime()
          : 0
      ) + 1
    );
    setRuntimeProcurementApprovalSettings({
      ...previousSettings,
      purchaseRequestApprovalsEnabled: true,
      updatedAt: enabledAt,
    });

    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 75,
          projectId: 3,
          requestNumber: "SC-2026-0075",
          purchaseType: "local",
          status: "aprobada",
          approvalStatus: "aprobada",
        },
        items: [
          {
            id: 7501,
            itemName: "ARTÍCULO APROBADO",
            quantity: "5.00",
            convertedQuantity: "0.00",
            approvalStatus: "aprobada",
          },
          {
            id: 7502,
            itemName: "ARTÍCULO POR CORREGIR",
            quantity: "1.00",
            convertedQuantity: "0.00",
            approvalStatus: "rechazada",
          },
        ],
      } as any);
    const createPurchaseOrderSpy = vi.spyOn(db, "createPurchaseOrder");

    try {
      await expect(
        caller.purchaseOrders.createFromPurchaseRequest({
          purchaseRequestId: 75,
          itemsToConvert: [{ purchaseRequestItemId: 7501, quantity: "5.00" }],
        })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message:
          "Debe resolver todos los ítems pendientes o rechazados antes de convertir la solicitud en orden de compra",
      });
      expect(createPurchaseOrderSpy).not.toHaveBeenCalled();
    } finally {
      getPurchaseRequestByIdSpy.mockRestore();
      createPurchaseOrderSpy.mockRestore();
      setRuntimeProcurementApprovalSettings({
        ...previousSettings,
        updatedAt: new Date(enabledAt.getTime() + 1),
      });
    }
  });

  it("createFromPurchaseRequest allows direct purchase orders without payment method in draft", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 54,
          projectId: 3,
          requestNumber: "SC-2026-0011",
          purchaseType: "compra_directa",
          status: "aprobada",
          approvalStatus: "aprobada",
        },
        items: [
          {
            id: 401,
            materialRequestItemId: 101,
            itemName: "CEMENTO",
            quantity: "10.00",
            convertedQuantity: "0.00",
            pendingConversionQuantity: "10.00",
            unit: "und",
          },
        ],
      } as any);
    const listDirectPurchaseFlowItemsByOrderSpy = vi
      .spyOn(db, "listDirectPurchaseFlowItemsByOrder")
      .mockResolvedValue([
        {
          flow: { id: 80, notes: "SC desde compra directa" },
          item: { id: 101 },
        },
      ] as any);
    const createPurchaseOrderSpy = vi
      .spyOn(db, "createPurchaseOrder")
      .mockResolvedValue({ id: 900, orderNumber: "OC-2026-0041" });
    const adjustPurchaseRequestItemConvertedQuantitySpy = vi
      .spyOn(db, "adjustPurchaseRequestItemConvertedQuantity")
      .mockResolvedValue({ purchaseRequestId: 54 } as any);
    const syncPurchaseRequestConversionStatusSpy = vi
      .spyOn(db, "syncPurchaseRequestConversionStatus")
      .mockResolvedValue("convertida" as any);
    const updateSupplyFlowRecordSpy = vi
      .spyOn(db, "updateSupplyFlowRecord")
      .mockResolvedValue({ success: true } as any);

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 54,
        selectedItemIds: [401],
      })
    ).resolves.toEqual({
      success: true,
      purchaseOrderId: 900,
      purchaseOrderNumber: "OC-2026-0041",
    });

    expect(createPurchaseOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        purchaseRequestId: 54,
        classification: "cd",
        paymentMethod: null,
      }),
      [expect.objectContaining({ purchaseRequestItemId: 401 })]
    );
    expect(updateSupplyFlowRecordSpy).toHaveBeenCalledWith(
      80,
      expect.objectContaining({
        purchaseOrderNumber: "OC-2026-0041",
        sapDocumentType: "orden_compra",
        status: "en_proceso",
      })
    );

    getPurchaseRequestByIdSpy.mockRestore();
    listDirectPurchaseFlowItemsByOrderSpy.mockRestore();
    createPurchaseOrderSpy.mockRestore();
    adjustPurchaseRequestItemConvertedQuantitySpy.mockRestore();
    syncPurchaseRequestConversionStatusSpy.mockRestore();
    updateSupplyFlowRecordSpy.mockRestore();
  });

  it("createFromPurchaseRequest keeps direct purchase requests as CD and updates their flow to the generated OC", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 55,
          projectId: 3,
          requestNumber: "SC-2026-0012",
          status: "aprobada",
          approvalStatus: "aprobada",
          purchaseType: "local",
          neededBy: new Date("2026-05-02"),
          sapDocumentNumber: null,
          notes: "SC desde compra directa",
        },
        items: [
          {
            id: 501,
            materialRequestItemId: 101,
            originalSapItemCode: "05050200058",
            currentSapItemCode: "05050200058",
            itemName: "CEMENTO GRANEL",
            quantity: "300.00",
            receivedQuantity: "0.00",
            unit: "und",
            unitPrice: "118.75",
            notes: "Compra consolidada",
          },
        ],
      } as any);
    const listDirectPurchaseFlowItemsByOrderSpy = vi
      .spyOn(db, "listDirectPurchaseFlowItemsByOrder")
      .mockResolvedValue([
        {
          flow: { id: 81, notes: "SC desde compra directa", supplierId: 7 },
          item: { id: 101 },
        },
      ] as any);
    const createPurchaseOrderSpy = vi
      .spyOn(db, "createPurchaseOrder")
      .mockResolvedValue({ id: 901, orderNumber: "OC-2026-0042" });
    const updatePurchaseRequestSpy = vi
      .spyOn(db, "updatePurchaseRequest")
      .mockResolvedValue({ success: true } as any);
    const adjustPurchaseRequestItemConvertedQuantitySpy = vi
      .spyOn(db, "adjustPurchaseRequestItemConvertedQuantity")
      .mockResolvedValue({ purchaseRequestId: 55 } as any);
    const syncPurchaseRequestConversionStatusSpy = vi
      .spyOn(db, "syncPurchaseRequestConversionStatus")
      .mockResolvedValue("convertida" as any);
    const updateSupplyFlowRecordSpy = vi
      .spyOn(db, "updateSupplyFlowRecord")
      .mockResolvedValue({ success: true } as any);

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 55,
        selectedItemIds: [501],
        paymentMethod: "linea_credito",
      })
    ).resolves.toEqual({
      success: true,
      purchaseOrderId: 901,
      purchaseOrderNumber: "OC-2026-0042",
    });

    expect(createPurchaseOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        purchaseRequestId: 55,
        classification: "cd",
        paymentMethod: "linea_credito",
        supplierId: 7,
      }),
      [
        expect.objectContaining({
          purchaseRequestItemId: 501,
          unitPrice: "118.75",
        }),
      ]
    );
    expect(updateSupplyFlowRecordSpy).toHaveBeenCalledTimes(1);
    expect(updateSupplyFlowRecordSpy).toHaveBeenCalledWith(
      81,
      expect.objectContaining({
        purchaseOrderNumber: "OC-2026-0042",
        sapDocumentType: "orden_compra",
        paymentMethod: "linea_credito",
        status: "en_proceso",
      })
    );

    getPurchaseRequestByIdSpy.mockRestore();
    listDirectPurchaseFlowItemsByOrderSpy.mockRestore();
    createPurchaseOrderSpy.mockRestore();
    updatePurchaseRequestSpy.mockRestore();
    adjustPurchaseRequestItemConvertedQuantitySpy.mockRestore();
    syncPurchaseRequestConversionStatusSpy.mockRestore();
    updateSupplyFlowRecordSpy.mockRestore();
  });

  it("Project admin can create an OC from an own-project direct purchase request", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 3 });
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 58,
          projectId: 3,
          requestNumber: "SC-2026-0015",
          status: "aprobada",
          approvalStatus: "aprobada",
          purchaseType: "compra_directa",
          neededBy: new Date("2026-05-08"),
          sapDocumentNumber: null,
          notes: "SC proyecto",
        },
        items: [
          {
            id: 701,
            materialRequestItemId: null,
            originalSapItemCode: "03030200025",
            currentSapItemCode: "03030200025",
            itemName: "CALIBRADOR AIRE LLANTAS",
            quantity: "4.00",
            receivedQuantity: "0.00",
            unit: "und",
            notes: null,
          },
        ],
      } as any);
    const createPurchaseOrderSpy = vi
      .spyOn(db, "createPurchaseOrder")
      .mockResolvedValue({ id: 1003, orderNumber: "OC-2026-0052" });
    const updatePurchaseRequestSpy = vi
      .spyOn(db, "updatePurchaseRequest")
      .mockResolvedValue({ success: true } as any);
    const adjustPurchaseRequestItemConvertedQuantitySpy = vi
      .spyOn(db, "adjustPurchaseRequestItemConvertedQuantity")
      .mockResolvedValue({ purchaseRequestId: 58 } as any);
    const syncPurchaseRequestConversionStatusSpy = vi
      .spyOn(db, "syncPurchaseRequestConversionStatus")
      .mockResolvedValue("convertida" as any);

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 58,
        selectedItemIds: [701],
        paymentMethod: "fondo_proyecto",
      })
    ).resolves.toEqual({
      success: true,
      purchaseOrderId: 1003,
      purchaseOrderNumber: "OC-2026-0052",
    });

    expect(createPurchaseOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        purchaseRequestId: 58,
        projectId: 3,
        classification: "oc",
        paymentMethod: "fondo_proyecto",
        createdById: 5,
      }),
      [expect.objectContaining({ purchaseRequestItemId: 701 })]
    );

    getPurchaseRequestByIdSpy.mockRestore();
    createPurchaseOrderSpy.mockRestore();
    updatePurchaseRequestSpy.mockRestore();
    adjustPurchaseRequestItemConvertedQuantitySpy.mockRestore();
    syncPurchaseRequestConversionStatusSpy.mockRestore();
  });

  it("Project admin can create an OC from an own-project local purchase request", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 3 });
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 62,
          projectId: 3,
          requestNumber: "SC-2026-0019",
          status: "aprobada",
          approvalStatus: "aprobada",
          purchaseType: "local",
          neededBy: new Date("2026-05-12"),
          sapDocumentNumber: null,
          notes: null,
        },
        items: [
          {
            id: 1001,
            materialRequestItemId: null,
            originalSapItemCode: "01010100001",
            currentSapItemCode: "01010100001",
            itemName: "PRODUCTO LOCAL",
            quantity: "1.00",
            unit: "und",
          },
        ],
      } as any);
    const createPurchaseOrderSpy = vi
      .spyOn(db, "createPurchaseOrder")
      .mockResolvedValue({ id: 1004, orderNumber: "OC-2026-0053" });
    const adjustPurchaseRequestItemConvertedQuantitySpy = vi
      .spyOn(db, "adjustPurchaseRequestItemConvertedQuantity")
      .mockResolvedValue({ purchaseRequestId: 62 } as any);
    const syncPurchaseRequestConversionStatusSpy = vi
      .spyOn(db, "syncPurchaseRequestConversionStatus")
      .mockResolvedValue("convertida" as any);

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 62,
        selectedItemIds: [1001],
      })
    ).resolves.toEqual({
      success: true,
      purchaseOrderId: 1004,
      purchaseOrderNumber: "OC-2026-0053",
    });
    expect(createPurchaseOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        purchaseRequestId: 62,
        projectId: 3,
        purchaseType: "local",
        createdById: 5,
      }),
      [expect.objectContaining({ purchaseRequestItemId: 1001 })]
    );

    getPurchaseRequestByIdSpy.mockRestore();
    createPurchaseOrderSpy.mockRestore();
    adjustPurchaseRequestItemConvertedQuantitySpy.mockRestore();
    syncPurchaseRequestConversionStatusSpy.mockRestore();
  });

  it("Project admin cannot create an OC for another project", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 3 });
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 59,
          projectId: 4,
          requestNumber: "SC-2026-0016",
          status: "pendiente",
        },
        items: [
          {
            id: 801,
            itemName: "PRODUCTO",
            quantity: "1.00",
            unit: "und",
          },
        ],
      } as any);
    const createPurchaseOrderSpy = vi.spyOn(db, "createPurchaseOrder");

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 59,
        selectedItemIds: [801],
      })
    ).rejects.toThrow("No tiene acceso a órdenes de compra de otro proyecto");
    expect(createPurchaseOrderSpy).not.toHaveBeenCalled();

    getPurchaseRequestByIdSpy.mockRestore();
    createPurchaseOrderSpy.mockRestore();
  });

  it("Project admin without assigned projects cannot create an OC for another project", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: null });
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 63,
          projectId: 4,
          requestNumber: "SC-2026-0020",
          status: "pendiente",
          purchaseType: "local",
          neededBy: new Date("2026-05-14"),
          sapDocumentNumber: null,
          notes: null,
        },
        items: [
          {
            id: 1002,
            materialRequestItemId: null,
            originalSapItemCode: "01010100002",
            currentSapItemCode: "01010100002",
            itemName: "PRODUCTO GLOBAL",
            quantity: "2.00",
            unit: "und",
          },
        ],
      } as any);
    const createPurchaseOrderSpy = vi
      .spyOn(db, "createPurchaseOrder")
      .mockResolvedValue({ id: 1005, orderNumber: "OC-2026-0054" });
    const adjustPurchaseRequestItemConvertedQuantitySpy = vi
      .spyOn(db, "adjustPurchaseRequestItemConvertedQuantity")
      .mockResolvedValue({ purchaseRequestId: 63 } as any);
    const syncPurchaseRequestConversionStatusSpy = vi
      .spyOn(db, "syncPurchaseRequestConversionStatus")
      .mockResolvedValue("convertida" as any);

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 63,
        selectedItemIds: [1002],
      })
    ).rejects.toThrow("No tiene acceso a órdenes de compra de otro proyecto");
    expect(createPurchaseOrderSpy).not.toHaveBeenCalled();
    expect(
      adjustPurchaseRequestItemConvertedQuantitySpy
    ).not.toHaveBeenCalled();
    expect(syncPurchaseRequestConversionStatusSpy).not.toHaveBeenCalled();

    getPurchaseRequestByIdSpy.mockRestore();
    createPurchaseOrderSpy.mockRestore();
    adjustPurchaseRequestItemConvertedQuantitySpy.mockRestore();
    syncPurchaseRequestConversionStatusSpy.mockRestore();
  });

  it("Project admin cannot create an OC with source items from another project", async () => {
    const { ctx } = createProjectAdminContext({ assignedProjectId: 3 });
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 60,
          projectId: 3,
          requestNumber: "SC-2026-0017",
          status: "aprobada",
          approvalStatus: "aprobada",
          purchaseType: "compra_directa",
        },
        items: [
          {
            id: 901,
            materialRequestItemId: null,
            itemName: "PRODUCTO OTRO PROYECTO",
            quantity: "1.00",
            unit: "und",
            sourceProject: {
              id: 4,
              code: "004",
              name: "CA5 - MANTENIMIENTO RUTINARIO",
            },
          },
        ],
      } as any);
    const createPurchaseOrderSpy = vi.spyOn(db, "createPurchaseOrder");

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 60,
        selectedItemIds: [901],
      })
    ).rejects.toThrow("No tiene acceso a órdenes de compra de otro proyecto");
    expect(createPurchaseOrderSpy).not.toHaveBeenCalled();

    getPurchaseRequestByIdSpy.mockRestore();
    createPurchaseOrderSpy.mockRestore();
  });

  it("createFromPurchaseRequest splits a mixed-project purchase request into one OC per project", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 56,
          projectId: 4,
          requestNumber: "SC-2026-0013",
          status: "aprobada",
          approvalStatus: "aprobada",
          purchaseType: "local",
          neededBy: new Date("2026-05-04"),
          sapDocumentNumber: null,
          notes: "SC mixta por proveedor",
        },
        items: [
          {
            id: 601,
            materialRequestItemId: 47,
            originalSapItemCode: "03030200025",
            currentSapItemCode: "03030200025",
            itemName: "CALIBRADOR AIRE LLANTAS 150PSI",
            quantity: "40.00",
            receivedQuantity: "0.00",
            unit: "und",
            notes: "Compra directa",
            sourceProject: {
              id: 4,
              code: "004",
              name: "CA5 - MANTENIMIENTO RUTINARIO",
            },
          },
          {
            id: 602,
            materialRequestItemId: 41,
            originalSapItemCode: null,
            currentSapItemCode: null,
            itemName: "PRODUCTO 4",
            quantity: "250.00",
            receivedQuantity: "0.00",
            unit: "und",
            notes: "Compra directa",
            sourceProject: {
              id: 6,
              code: "006",
              name: "CA5 - MANTENIMIENTO PERIÓDICO",
            },
          },
        ],
      } as any);
    const listDirectPurchaseFlowItemsByOrderSpy = vi
      .spyOn(db, "listDirectPurchaseFlowItemsByOrder")
      .mockResolvedValue([
        {
          flow: { id: 91, notes: "SC mixta", supplierId: 8 },
          item: { id: 47 },
        },
        {
          flow: { id: 92, notes: "SC mixta", supplierId: 8 },
          item: { id: 41 },
        },
      ] as any);
    const createPurchaseOrderSpy = vi
      .spyOn(db, "createPurchaseOrder")
      .mockResolvedValueOnce({ id: 1001, orderNumber: "OC-2026-0050" })
      .mockResolvedValueOnce({ id: 1002, orderNumber: "OC-2026-0051" });
    const updatePurchaseRequestSpy = vi
      .spyOn(db, "updatePurchaseRequest")
      .mockResolvedValue({ success: true } as any);
    const adjustPurchaseRequestItemConvertedQuantitySpy = vi
      .spyOn(db, "adjustPurchaseRequestItemConvertedQuantity")
      .mockImplementation(
        async (id: number) =>
          ({
            id,
            purchaseRequestId: 56,
          }) as any
      );
    const syncPurchaseRequestConversionStatusSpy = vi
      .spyOn(db, "syncPurchaseRequestConversionStatus")
      .mockResolvedValue("convertida" as any);
    const updateSupplyFlowRecordSpy = vi
      .spyOn(db, "updateSupplyFlowRecord")
      .mockResolvedValue({ success: true } as any);

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 56,
        selectedItemIds: [601, 602],
        paymentMethod: "fondo_proyecto",
      })
    ).resolves.toEqual({
      success: true,
      purchaseOrders: [
        {
          projectId: 4,
          purchaseOrderId: 1001,
          purchaseOrderNumber: "OC-2026-0050",
        },
        {
          projectId: 6,
          purchaseOrderId: 1002,
          purchaseOrderNumber: "OC-2026-0051",
        },
      ],
    });

    expect(createPurchaseOrderSpy).toHaveBeenCalledTimes(2);
    expect(createPurchaseOrderSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        purchaseRequestId: 56,
        projectId: 4,
        classification: "cd",
        paymentMethod: "fondo_proyecto",
        supplierId: 8,
      }),
      [expect.objectContaining({ purchaseRequestItemId: 601 })]
    );
    expect(createPurchaseOrderSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        purchaseRequestId: 56,
        projectId: 6,
        classification: "cd",
        paymentMethod: "fondo_proyecto",
        supplierId: 8,
      }),
      [expect.objectContaining({ purchaseRequestItemId: 602 })]
    );
    expect(updateSupplyFlowRecordSpy).toHaveBeenCalledWith(
      91,
      expect.objectContaining({
        purchaseOrderNumber: "OC-2026-0050",
        paymentMethod: "fondo_proyecto",
      })
    );
    expect(updateSupplyFlowRecordSpy).toHaveBeenCalledWith(
      92,
      expect.objectContaining({
        purchaseOrderNumber: "OC-2026-0051",
        paymentMethod: "fondo_proyecto",
      })
    );

    getPurchaseRequestByIdSpy.mockRestore();
    listDirectPurchaseFlowItemsByOrderSpy.mockRestore();
    createPurchaseOrderSpy.mockRestore();
    updatePurchaseRequestSpy.mockRestore();
    adjustPurchaseRequestItemConvertedQuantitySpy.mockRestore();
    syncPurchaseRequestConversionStatusSpy.mockRestore();
    updateSupplyFlowRecordSpy.mockRestore();
  });

  it("createFromPurchaseRequest rejects converted purchase requests", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);
    const getPurchaseRequestByIdSpy = vi
      .spyOn(db, "getPurchaseRequestById")
      .mockResolvedValue({
        purchaseRequest: {
          id: 57,
          projectId: 4,
          requestNumber: "SC-2026-0014",
          status: "convertida",
          approvalStatus: "aprobada",
        },
        items: [],
      } as any);

    await expect(
      caller.purchaseOrders.createFromPurchaseRequest({
        purchaseRequestId: 57,
        selectedItemIds: [1],
      })
    ).rejects.toThrow(
      "La solicitud de compra ya fue convertida y solo está disponible en modo lectura"
    );

    getPurchaseRequestByIdSpy.mockRestore();
  });

  it("rejects the legacy flowId-only purchase order conversion path", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.supplyFlows.convertToPurchaseOrder({
        flowId: 999,
        notes: "Test conversion",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "La conversión heredada por flujo fue cerrada; seleccione una solicitud de compra aprobada",
    });
  });

  it.each(["superintendente_aprobador", "gerente"] as const)(
    "does not let %s convert a purchase request through the supply-flow router even with base admin",
    async buildreqRole => {
      const { ctx } = createProcurementApproverContext(buildreqRole, {
        role: "admin",
      });
      const caller = appRouter.createCaller(ctx);
      const getPurchaseRequestByIdSpy = vi.spyOn(db, "getPurchaseRequestById");

      await expect(
        caller.supplyFlows.convertToPurchaseOrder({ purchaseRequestId: 57 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(getPurchaseRequestByIdSpy).not.toHaveBeenCalled();

      getPurchaseRequestByIdSpy.mockRestore();
    }
  );

  it("Bodega user cannot convert to PO", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.supplyFlows.convertToPurchaseOrder({
        flowId: 1,
      })
    ).rejects.toThrow(
      "Solo Administración Central o el Administrador del Proyecto puede convertir a Orden de Compra"
    );
  });

  it("Ingeniero Residente cannot convert to PO", async () => {
    const { ctx } = createIngenieroContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.supplyFlows.convertToPurchaseOrder({
        flowId: 1,
      })
    ).rejects.toThrow(
      "Solo Administración Central o el Administrador del Proyecto puede convertir a Orden de Compra"
    );
  });
});

// ============================================================
// Tests: Demo Data module
// ============================================================
describe("BuildReq - Demo Data module", () => {
  it("Non-admin users cannot see demo data status", async () => {
    const { ctx } = createAdminCentralContext();
    const caller = appRouter.createCaller(ctx);

    await expect(caller.demoData.status()).rejects.toThrow();
  });

  it("Non-admin users cannot inspect import progress", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(caller.demoData.latestImport()).rejects.toThrow();
  });

  it("Non-admin users cannot import demo data", async () => {
    const { ctx } = createBodegaContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.demoData.import({
        projectsTsv:
          "Codigo de proyecto\tNombre de proyecto\n001\tOFICINA CENTRAL",
      })
    ).rejects.toThrow();
  });

  it("Admin can trigger demo data import with valid pasted content", async () => {
    const { ctx } = createUserContext({ role: "admin" });
    const caller = appRouter.createCaller(ctx);

    const result = await caller.demoData.import({
      projectsTsv:
        "Codigo de proyecto\tNombre de proyecto\n001\tOFICINA CENTRAL",
      articlesTsv:
        "Numero de articulo\tCodigo de almacen\tNombre de almacen\tDescripcion del articulo\tDescripcion del articulo (sin recortar)\tFecha capitalizacion (AF)\tEn stock\n01010100001\t010\tSAN JOSE\tDIESEL\tDIESEL\t\t6500",
      suppliersTsv:
        "Codigo SN\tNombre SN\tCodigo de grupo\tNombre de grupo\nPL-0666\tABCO HONDURAS SA DE CV\t186\tMANTENIMIENTO",
    });

    expect(result).toHaveProperty("jobId");
    expect(result.totalRows).toBeGreaterThan(0);
  });
});
