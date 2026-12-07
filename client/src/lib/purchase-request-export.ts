import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import type { ExcelWorksheet } from "./excel-export";

type PurchaseRequestPage =
  inferRouterOutputs<AppRouter>["purchaseRequests"]["listPage"];
type PurchaseRequestExportRow = PurchaseRequestPage["items"][number];
type ExportItem = NonNullable<PurchaseRequestExportRow["exportItems"]>[number];
type RequestWithItems = {
  purchaseRequest: Pick<
    PurchaseRequestExportRow["purchaseRequest"],
    "requestNumber"
  >;
  project: Pick<
    NonNullable<PurchaseRequestExportRow["project"]>,
    "code" | "name"
  > | null;
  exportItems?: readonly Omit<ExportItem, "id">[];
};

export function buildPurchaseRequestItemsWorksheet(
  requests: readonly RequestWithItems[]
) {
  const rows = requests.flatMap(request =>
    (request.exportItems ?? []).map(item => ({
      ...item,
      purchaseRequestNumber: request.purchaseRequest.requestNumber,
      project:
        item.projectCode || item.projectName
          ? [item.projectCode, item.projectName].filter(Boolean).join(" — ")
          : request.project
            ? `${request.project.code} — ${request.project.name}`
            : "",
    }))
  );

  return {
    sheetName: "Detalle de artículos",
    rows,
    columns: [
      { header: "No. Solicitud", value: row => row.purchaseRequestNumber },
      { header: "No. Req. origen", value: row => row.requestNumber },
      { header: "Proyecto", value: row => row.project },
      { header: "Código SAP", value: row => row.itemCode },
      { header: "Descripción", value: row => row.description, width: 65 },
      {
        header: "Cantidad",
        value: row => Number(row.quantity),
        numFmt: "#,##0.00",
      },
      { header: "Unidad", value: row => row.unit },
    ],
  } satisfies ExcelWorksheet<(typeof rows)[number]>;
}
