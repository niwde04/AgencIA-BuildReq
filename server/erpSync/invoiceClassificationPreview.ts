import type { OrderFinancialClassification } from "../../shared/order-financial-classification";
import type { BrDocumentLine } from "./mappers";
import { formatCents, toTenThousandths } from "./money";

export const PILOT_PREVIEW_MESSAGE =
  "Clasificación financiera en piloto. Revise la vista previa de la factura. El envío a SAP está pendiente de autorización.";

type InvoiceCatalogGroup = {
  code: string;
  description: string;
  level2Code: string | null;
  level4Code: string | null;
  account: string | null;
};

export function invoiceErpGroup(
  classification: OrderFinancialClassification | null,
  catalog: InvoiceCatalogGroup | null,
  appliedGroup: Omit<InvoiceCatalogGroup, "description"> | null
) {
  if (classification) {
    const sameVariant =
      appliedGroup &&
      appliedGroup.code === classification.appliedGroupCode &&
      appliedGroup.level2Code === classification.level2Code &&
      (appliedGroup.level4Code ?? appliedGroup.code) ===
        classification.level4Code;
    const lateAccount = sameVariant ? appliedGroup.account : null;
    return {
      financialGroupCode: classification.appliedGroupCode,
      financialGroupDescription: classification.description,
      level2Code: classification.level2Code,
      level4Code: classification.level4Code,
      sapAccountCode: classification.sapAccountCode ?? lateAccount,
      classificationSource: classification.source,
      hasSecondaryMapping: classification.hasSecondaryMapping,
    };
  }
  return {
    financialGroupCode: catalog?.code ?? null,
    financialGroupDescription: catalog?.description ?? null,
    level2Code: catalog?.level2Code ?? null,
    level4Code: catalog?.level4Code ?? catalog?.code ?? null,
    sapAccountCode: catalog?.account ?? null,
    classificationSource: undefined,
  };
}

export function isPilotClassification(line: BrDocumentLine) {
  return (
    line.hasSecondaryMapping === true ||
    line.classificationSource === "secondary" ||
    Boolean(
      line.level4Code &&
        line.financialGroupCode &&
        line.level4Code !== line.financialGroupCode
    )
  );
}

export function buildInvoiceClassificationPreview(lines: BrDocumentLine[]) {
  type PreviewGroup = {
    groupCode: string | null;
    description: string;
    level2Code: string | null;
    level4Code: string | null;
    sapAccountCode: string | null;
    taxCode: string;
    total: bigint;
  };
  const groups = new Map<string, PreviewGroup>();
  const messages = new Set<string>();
  for (const line of lines) {
    const groupCode = line.financialGroupCode;
    const label = line.financialGroupDescription || groupCode || line.itemCode;
    const level2Code = line.level2Code ?? null;
    const level4Code = line.level4Code ?? null;
    const account = line.sapAccountCode?.trim() || null;
    if (!groupCode)
      messages.add(
        `El artículo ${line.itemCode} no tiene grupo financiero asignado.`
      );
    else if (!account)
      messages.add(
        `Falta la cuenta SAP de ${label} (N2 ${level2Code || "—"}, N4 ${level4Code || "—"}).`
      );

    // El mismo N4 puede pertenecer a ramas y cuentas diferentes.
    const key = JSON.stringify([
      groupCode,
      groupCode ? null : line.itemCode,
      line.taxCode,
      level2Code,
      level4Code,
      account,
    ]);
    const existing = groups.get(key);
    const amount = toTenThousandths(line.total);
    if (existing) existing.total += amount;
    else
      groups.set(key, {
        groupCode,
        description: label,
        level2Code,
        level4Code,
        sapAccountCode: account,
        taxCode: line.taxCode,
        total: amount,
      });
  }
  return {
    pilot: lines.some(isPilotClassification),
    groups: Array.from(groups.values(), group => ({
      ...group,
      total: formatCents(group.total),
    })),
    messages: Array.from(messages),
  };
}
