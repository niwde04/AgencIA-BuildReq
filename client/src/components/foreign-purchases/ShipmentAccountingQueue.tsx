import { useRef, useState } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import { Eye, Loader2, Search } from "lucide-react";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { trpc } from "@/lib/trpc";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { LoadError, money } from "./common";
import { ShipmentAccountingReview } from "./Shipment";

const sentDate = new Intl.DateTimeFormat("es-HN", {
  timeZone: "America/Tegucigalpa",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

export function ShipmentAccountingQueue() {
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<{
    id: number;
    reference: string;
  } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const reviewButton = useRef<HTMLButtonElement | null>(null);
  const filter = useDebouncedValue(search.trim());
  const query = trpc.foreignPurchases.pendingAccounting.useQuery(
    expanded
      ? { page, pageSize: 10, search: filter || undefined }
      : { page: 1, pageSize: 1 },
    { placeholderData: keepPreviousData }
  );
  const data = query.data;
  const loading = query.isPlaceholderData || filter !== search.trim();

  return (
    <Card className="order-[-2] min-w-0">
      <Accordion
        type="single"
        collapsible
        onValueChange={value => setExpanded(!!value)}
      >
        <AccordionItem value="shipment-accounting" className="border-b-0">
          <AccordionTrigger
            ref={trigger}
            className="px-4 py-5 text-left hover:no-underline sm:px-6"
          >
            <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
              <span className="flex min-w-0 items-start gap-3 text-base font-semibold sm:text-lg">
                <span className="mt-1 h-5 w-1 shrink-0 rounded-full bg-primary" />
                <span className="min-w-0">
                  Nacionalizaciones pendientes de aprobación
                </span>
                {query.isLoading ? (
                  <Loader2
                    className="mt-1 size-4 shrink-0 animate-spin"
                    aria-label="Cargando pendientes"
                  />
                ) : (
                  <Badge variant="secondary" className="mt-1">
                    {data?.totalAll.toLocaleString("es-HN") ?? "—"}
                  </Badge>
                )}
              </span>
              <span className="pl-4 text-sm font-normal text-muted-foreground">
                Revisa los embarques enviados a Contabilidad para
                contabilizarlos o devolverlos a borrador.
              </span>
            </span>
          </AccordionTrigger>
          <AccordionContent className="pb-0">
            <CardContent className="min-w-0 space-y-4 border-t px-4 pt-6 sm:px-6">
              <div className="relative max-w-sm">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  type="search"
                  className="pl-9"
                  aria-label="Buscar por referencia del embarque"
                  placeholder="Buscar por referencia del embarque"
                  maxLength={120}
                  value={search}
                  onChange={event => {
                    setSearch(event.target.value);
                    setPage(1);
                  }}
                />
              </div>
              {query.error ? (
                <LoadError
                  message="No se pudieron cargar las nacionalizaciones pendientes."
                  retry={query.refetch}
                />
              ) : !data || loading ? (
                <p role="status">Cargando nacionalizaciones…</p>
              ) : data.total === 0 ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {filter
                    ? "No hay embarques pendientes con esa referencia."
                    : "No hay nacionalizaciones pendientes de aprobación."}
                </p>
              ) : (
                <>
                  <ul
                    className="divide-y rounded-lg border"
                    aria-busy={query.isFetching}
                  >
                    {data.items.map(row => (
                      <li
                        key={row.id}
                        className="flex flex-wrap items-center gap-x-6 gap-y-3 p-4"
                      >
                        <div className="min-w-0 grow basis-56">
                          <p className="font-semibold break-words">
                            {row.reference}
                          </p>
                          <p className="mt-1 text-sm text-muted-foreground">
                            Enviado el{" "}
                            {sentDate.format(new Date(row.updatedAt))} ·{" "}
                            {row.receiptCount === 1
                              ? "1 recepción"
                              : row.receiptCount + " recepciones"}
                          </p>
                        </div>
                        <div className="min-w-0 sm:text-right">
                          <p className="text-xs text-muted-foreground">
                            Costo nacionalizado
                          </p>
                          <p className="font-semibold tabular-nums">
                            {row.totalHnl === null ? "—" : money(row.totalHnl)}
                          </p>
                        </div>
                        <Button
                          variant="outline"
                          className="ml-auto h-11 sm:h-9"
                          aria-label={"Revisar " + row.reference}
                          onClick={event => {
                            reviewButton.current = event.currentTarget;
                            setSelected(row);
                          }}
                        >
                          <Eye /> Revisar
                        </Button>
                      </li>
                    ))}
                  </ul>
                  {data.totalPages > 1 && (
                    <nav
                      className="flex flex-wrap items-center justify-end gap-3"
                      aria-label="Páginas de nacionalizaciones pendientes"
                    >
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={data.page === 1}
                        onClick={() => setPage(data.page - 1)}
                      >
                        Anterior
                      </Button>
                      <span aria-live="polite">
                        Página {data.page} de {data.totalPages}
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={data.page >= data.totalPages}
                        onClick={() => setPage(data.page + 1)}
                      >
                        Siguiente
                      </Button>
                    </nav>
                  )}
                </>
              )}
            </CardContent>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
      <Dialog
        open={!!selected}
        onOpenChange={open => !open && setSelected(null)}
      >
        <DialogContent
          className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto p-4 sm:max-w-5xl sm:p-6"
          onCloseAutoFocus={event => {
            event.preventDefault();
            const button = reviewButton.current;
            (button?.isConnected ? button : trigger.current)?.focus();
          }}
        >
          <DialogHeader className="pr-6 text-left">
            <DialogTitle className="break-words">
              Nacionalización {selected?.reference}
            </DialogTitle>
            <DialogDescription>
              Revisa las facturas, los cargos y el reparto por proyecto.
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <ShipmentAccountingReview
              id={selected.id}
              onComplete={() => setSelected(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
