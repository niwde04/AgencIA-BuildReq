import { useEffect, useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  formatArticleCostDate,
  formatArticleCostVariation,
  formatArticleUnitCost,
  isAvailableArticleCost,
  type ArticleCostHistoryRowView,
} from "@/lib/article-costs";
import { formatPurchaseOrderCurrency } from "@shared/purchase-orders";
import { formatDecimalAmount } from "@shared/money";
import {
  ARTICLE_COST_STATUS_LABELS,
  type ArticleCostStatus,
} from "@shared/article-costs";
import { Loader2 } from "lucide-react";

const HISTORY_PAGE_SIZE = 20;
const ALL_SUPPLIERS = "all";

const STATUS_BADGE_CLASSES: Record<ArticleCostStatus, string> = {
  provisional: "border-amber-300 text-amber-700 dark:text-amber-300",
  pendiente_nacionalizar: "border-sky-300 text-sky-700 dark:text-sky-300",
  definitivo: "border-emerald-300 text-emerald-700 dark:text-emerald-300",
  anulado: "border-muted-foreground/30 text-muted-foreground",
};

const headerCellClass =
  "p-2 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground whitespace-nowrap";

function getStatusLabel(status: string) {
  return ARTICLE_COST_STATUS_LABELS[status as ArticleCostStatus] ?? status;
}

function getStatusClass(status: string) {
  return STATUS_BADGE_CLASSES[status as ArticleCostStatus] ?? "";
}

function HistoryDocuments({ row }: { row: ArticleCostHistoryRowView }) {
  const documents = [
    row.orderNumber,
    row.receiptNumber,
    row.invoiceDocumentNumber,
  ].filter((value): value is string => Boolean(value));
  if (documents.length === 0) return <span>—</span>;
  return (
    <div className="space-y-0.5 font-mono text-[11px]">
      {documents.map(document => (
        <div key={document}>{document}</div>
      ))}
    </div>
  );
}

export function ArticleCostHistoryDialog(props: {
  articleId: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { articleId, open, onOpenChange } = props;
  const [supplierId, setSupplierId] = useState<number | null>(null);
  const [page, setPage] = useState(1);

  useEffect(() => {
    if (!open) return;
    setSupplierId(null);
    setPage(1);
  }, [articleId, open]);

  const historyQuery = trpc.articles.costHistory.useQuery(
    {
      articleId: articleId ?? 0,
      supplierId,
      page,
      pageSize: HISTORY_PAGE_SIZE,
    },
    {
      enabled: Boolean(open && articleId),
      placeholderData: previous =>
        previous?.article.id === articleId ? previous : undefined,
      retry: false,
    }
  );
  const data = historyQuery.data;
  const history = data?.history;
  const latestBySupplier = useMemo(
    () => (data?.latestBySupplier ?? []).filter(isAvailableArticleCost),
    [data?.latestBySupplier]
  );
  const hasForeignCosts = history?.items.some(
    row => row.purchaseType === "extranjera"
  );
  const supplierOptions = useMemo(
    () =>
      (data?.latestBySupplier ?? []).filter(
        (row): row is typeof row & { supplierId: number } =>
          typeof row.supplierId === "number"
      ),
    [data?.latestBySupplier]
  );

  const changeSupplier = (value: string) => {
    setSupplierId(value === ALL_SUPPLIERS ? null : Number(value));
    setPage(1);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto p-4 sm:max-w-6xl sm:p-6">
        <DialogHeader className="min-w-0 pr-6 text-left">
          <DialogTitle>Historial de costos</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {data
              ? `${data.article.itemCode} · ${data.article.description}`
              : "Costos de las recepciones de compra por proveedor."}
          </DialogDescription>
          <p className="text-xs text-muted-foreground">
            Costo unitario en lempiras, sin ISV. Las compras extranjeras cuentan
            al contabilizar la nacionalización e incluyen los cargos
            prorrateados.
          </p>
        </DialogHeader>

        {historyQuery.isError && !data ? (
          <div className="space-y-3 rounded-md border border-destructive/30 p-4 text-sm">
            <p className="text-destructive">
              No se pudo cargar el historial de costos.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void historyQuery.refetch()}
            >
              Reintentar
            </Button>
          </div>
        ) : !data ? (
          <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Cargando historial…
          </div>
        ) : (
          <div className="min-w-0 space-y-5">
            <section
              data-testid="article-cost-summary"
              className="rounded-md border border-border bg-muted/20 p-3"
            >
              {isAvailableArticleCost(data.latest) ? (
                <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 [overflow-wrap:anywhere]">
                  <div>
                    <div className="text-xs text-muted-foreground">
                      Último costo unitario
                    </div>
                    <div className="text-lg font-semibold">
                      {formatArticleUnitCost(data.latest.unitCostHnl)}
                      {data.latest.unit ? " / " + data.latest.unit : ""}
                    </div>
                  </div>
                  <div className="text-sm">
                    <div>{data.latest.supplierName || "Sin proveedor"}</div>
                    <div className="text-xs text-muted-foreground">
                      {formatArticleCostDate(data.latest.effectiveDate)}
                      {data.latest.orderNumber
                        ? ` · ${data.latest.orderNumber}`
                        : ""}
                    </div>
                  </div>
                  {data.latest.status === "provisional" ? (
                    <Badge
                      variant="outline"
                      className={getStatusClass(data.latest.status)}
                    >
                      Provisional
                    </Badge>
                  ) : null}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Último costo no disponible.
                </p>
              )}
            </section>

            {latestBySupplier.length > 0 ? (
              <section className="space-y-2">
                <h3 className="text-sm font-semibold">
                  Último costo por proveedor
                </h3>
                <div className="overflow-x-auto rounded-md border border-border">
                  <table
                    data-testid="article-cost-by-supplier"
                    className="w-full text-sm"
                  >
                    <thead>
                      <tr className="border-b border-border">
                        <th className={headerCellClass}>Proveedor</th>
                        <th className={headerCellClass}>Costo unitario</th>
                        <th className={headerCellClass}>Fecha</th>
                        <th className={headerCellClass}>OC</th>
                      </tr>
                    </thead>
                    <tbody>
                      {latestBySupplier.map(row => (
                        <tr
                          key={row.historyId}
                          className="border-b border-border last:border-0"
                        >
                          <td className="min-w-[140px] p-2 [overflow-wrap:anywhere]">
                            {row.supplierName || "Sin proveedor"}
                          </td>
                          <td className="whitespace-nowrap p-2 font-medium">
                            {formatArticleUnitCost(row.unitCostHnl)}
                            {row.status === "provisional" && (
                              <div className="text-xs text-amber-700 dark:text-amber-300">
                                Provisional
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap p-2 text-xs text-muted-foreground">
                            {formatArticleCostDate(row.effectiveDate)}
                          </td>
                          <td className="whitespace-nowrap p-2 font-mono text-xs">
                            {row.orderNumber || "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}

            <section className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">Historial</h3>
                <Select
                  value={supplierId ? String(supplierId) : ALL_SUPPLIERS}
                  onValueChange={changeSupplier}
                >
                  <SelectTrigger
                    aria-label="Filtrar por proveedor"
                    size="sm"
                    className="min-w-0 w-full max-w-full sm:w-64 [&_[data-slot=select-value]]:truncate"
                  >
                    <SelectValue placeholder="Proveedor" />
                  </SelectTrigger>
                  <SelectContent className="max-w-[calc(100vw-2rem)]">
                    <SelectItem value={ALL_SUPPLIERS}>
                      Todos los proveedores
                    </SelectItem>
                    {supplierOptions.map(row => (
                      <SelectItem
                        key={row.supplierId}
                        value={String(row.supplierId)}
                        className="[overflow-wrap:anywhere]"
                      >
                        {row.supplierName || `Proveedor ${row.supplierId}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {historyQuery.isPlaceholderData ? (
                <p role="status" className="py-3 text-sm text-muted-foreground">
                  Actualizando historial…
                </p>
              ) : history && history.items.length > 0 ? (
                <div className="overflow-x-auto rounded-md border border-border">
                  <table
                    data-testid="article-cost-history-table"
                    className="w-full text-sm"
                  >
                    <thead>
                      <tr className="border-b border-border">
                        <th className={headerCellClass}>Fecha</th>
                        <th className={headerCellClass}>Documentos</th>
                        <th className={headerCellClass}>Proveedor</th>
                        <th className={headerCellClass}>Cantidad</th>
                        <th className={headerCellClass}>Precio sin ISV</th>
                        <th className={headerCellClass}>Tasa</th>
                        {hasForeignCosts && (
                          <th className={headerCellClass}>
                            Cargos de nacionalización
                            <span className="block text-xs font-normal normal-case tracking-normal">
                              Total de la línea en L
                            </span>
                          </th>
                        )}
                        <th className={headerCellClass}>Costo unitario</th>
                        <th className={headerCellClass}>Variación</th>
                        <th className={headerCellClass}>Estado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.items.map(row => {
                        const voided = row.status === "anulado";
                        const pending = row.status === "pendiente_nacionalizar";
                        return (
                          <tr
                            key={row.historyId}
                            className="border-b border-border align-top last:border-0"
                          >
                            <td className="whitespace-nowrap p-2 text-xs">
                              {formatArticleCostDate(row.effectiveDate)}
                            </td>
                            <td className="p-2">
                              <HistoryDocuments row={row} />
                            </td>
                            <td className="min-w-[140px] max-w-[260px] p-2 text-xs [overflow-wrap:anywhere]">
                              {row.supplierName || "Sin proveedor"}
                            </td>
                            <td className="whitespace-nowrap p-2 text-xs">
                              {formatDecimalAmount(row.quantity)}
                              {row.unit ? ` ${row.unit}` : ""}
                            </td>
                            <td className="whitespace-nowrap p-2 text-xs">
                              {formatPurchaseOrderCurrency(
                                row.unitPriceDocument,
                                row.currency
                              )}
                            </td>
                            <td className="whitespace-nowrap p-2 text-xs">
                              {row.currency === "USD"
                                ? formatDecimalAmount(row.exchangeRate, {
                                    minimumFractionDigits: 4,
                                    maximumFractionDigits: 4,
                                  })
                                : "—"}
                            </td>
                            {hasForeignCosts && (
                              <td className="whitespace-nowrap p-2 text-xs tabular-nums">
                                {row.purchaseType === "extranjera" && !pending
                                  ? formatArticleUnitCost(row.chargesAmountHnl)
                                  : "—"}
                              </td>
                            )}
                            <td
                              className={
                                voided
                                  ? "whitespace-nowrap p-2 text-muted-foreground line-through"
                                  : "whitespace-nowrap p-2 font-medium"
                              }
                            >
                              {pending
                                ? "—"
                                : formatArticleUnitCost(row.unitCostHnl)}
                            </td>
                            <td className="whitespace-nowrap p-2 text-xs">
                              {pending || voided
                                ? "—"
                                : formatArticleCostVariation(
                                    row.variationPercent
                                  )}
                            </td>
                            <td className="whitespace-nowrap p-2">
                              <Badge
                                variant="outline"
                                className={getStatusClass(row.status)}
                              >
                                {getStatusLabel(row.status)}
                              </Badge>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
                  {supplierId
                    ? "No hay compras registradas para este proveedor."
                    : "Este artículo todavía no tiene compras con costo registrado."}
                </p>
              )}

              {history && history.total > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    Página {history.page} de {history.totalPages}
                  </span>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={history.page <= 1 || historyQuery.isFetching}
                      onClick={() => setPage(Math.max(1, history.page - 1))}
                    >
                      Anterior
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={
                        history.page >= history.totalPages ||
                        historyQuery.isFetching
                      }
                      onClick={() =>
                        setPage(Math.min(history.totalPages, history.page + 1))
                      }
                    >
                      Siguiente
                    </Button>
                  </div>
                </div>
              ) : null}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
