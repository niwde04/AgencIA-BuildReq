import { useAuth } from "@/_core/hooks/useAuth";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  ERP_SYNC_KIND_LABELS,
  ERP_SYNC_STATUS_LABELS,
  erpSyncKindLabel,
  erpSyncMessageLabel,
  erpSyncStatusLabel,
} from "@/lib/erp-sync-labels";
import { trpc } from "@/lib/trpc";
import type { inferRouterInputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import { useEffect, useState } from "react";
import { toast } from "sonner";

type ListInput = inferRouterInputs<AppRouter>["erpSync"]["list"];

function localDate(value: Date | string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("es-HN");
}

export default function IntegracionSap() {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const [status, setStatus] = useState<ListInput["status"]>();
  const [kind, setKind] = useState<ListInput["kind"]>();
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<25 | 50 | 100>(25);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [pauseOpen, setPauseOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [visible, setVisible] = useState(
    () => document.visibilityState === "visible"
  );

  useEffect(() => {
    const onVisibility = () =>
      setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 400);
    return () => window.clearTimeout(timeout);
  }, [search]);

  const polling = { refetchInterval: visible ? 15_000 : (false as const) };
  const overview = trpc.erpSync.status.useQuery(undefined, polling);
  const list = trpc.erpSync.list.useQuery(
    { status, kind, search: debouncedSearch || undefined, page, pageSize },
    polling
  );
  const detail = trpc.erpSync.detail.useQuery(
    { id: selectedId ?? 1 },
    { enabled: selectedId !== null }
  );
  const totalPages = Math.max(1, Math.ceil((list.data?.total ?? 0) / pageSize));

  useEffect(() => {
    if (list.data && page > totalPages) setPage(totalPages);
  }, [list.data, page, totalPages]);

  const refresh = async () => {
    await Promise.all([
      utils.erpSync.status.invalidate(),
      utils.erpSync.list.invalidate(),
      utils.erpSync.detail.invalidate(),
    ]);
  };
  const onError = (error: { message: string }) =>
    toast.error(erpSyncMessageLabel(error.message));
  const revalidate = trpc.erpSync.revalidate.useMutation({
    onSuccess: async () => {
      toast.success("Operación revalidada.");
      await refresh();
    },
    onError,
  });
  const enqueue = trpc.erpSync.enqueueFinancialGroups.useMutation({
    onSuccess: async result => {
      toast.success(
        `Se encolaron ${result.enqueued} grupos. ${result.skippedWithoutAccount} grupos activos no tienen cuenta SAP.`
      );
      await refresh();
    },
    onError,
  });
  const pause = trpc.erpSync.pause.useMutation({
    onSuccess: async () => {
      setPauseOpen(false);
      setReason("");
      toast.success("Envíos pausados.");
      await refresh();
    },
    onError,
  });
  const resume = trpc.erpSync.resume.useMutation({
    onSuccess: async () => {
      toast.success("Envíos reanudados.");
      await refresh();
    },
    onError,
  });

  const control = overview.data;
  const notice =
    control?.enabled === false
      ? "La integración está apagada. Los documentos contabilizados no se están encolando."
      : control?.writesEnabled === false
        ? "Modo de validación: se arman los documentos pero no se envían a SAP."
        : control?.paused
          ? `Envíos pausados: ${erpSyncMessageLabel(control.pausedReason)}`
          : null;
  const operation = detail.data?.operation;

  return (
    <div className="w-full min-w-0 max-w-full space-y-6 overflow-x-hidden">
      <h1>Integración SAP</h1>
      {notice && (
        <div
          role="status"
          className="break-words rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
        >
          {notice}
        </div>
      )}
      {overview.error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {erpSyncMessageLabel(overview.error.message)}
        </p>
      )}
      <div className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-4">
        {Object.keys(ERP_SYNC_STATUS_LABELS).map(value => (
          <Card
            key={value}
            className={status === value ? "border-primary" : ""}
          >
            <CardContent className="p-0">
              <button
                type="button"
                aria-pressed={status === value}
                className="h-full w-full rounded-xl p-4 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                onClick={() => {
                  setStatus(
                    status === value
                      ? undefined
                      : (value as ListInput["status"])
                  );
                  setPage(1);
                }}
              >
                <span className="block text-sm">
                  {erpSyncStatusLabel(value)}
                </span>
                <span className="mt-2 block text-2xl font-semibold">
                  {control
                    ? control.counts[
                        value as keyof typeof control.counts
                      ].toLocaleString("es-HN")
                    : "—"}
                </span>
              </button>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid min-w-0 gap-3 md:grid-cols-3">
        <div className="min-w-0 space-y-1">
          <Label htmlFor="sap-kind">Tipo de documento</Label>
          <Select
            value={kind ?? "all"}
            onValueChange={value => {
              setKind(
                value === "all" ? undefined : (value as ListInput["kind"])
              );
              setPage(1);
            }}
          >
            <SelectTrigger id="sap-kind" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos</SelectItem>
              {Object.keys(ERP_SYNC_KIND_LABELS).map(value => (
                <SelectItem key={value} value={value}>
                  {erpSyncKindLabel(value)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0 space-y-1">
          <Label htmlFor="sap-status">Estado</Label>
          <Select
            value={status ?? "all"}
            onValueChange={value => {
              setStatus(
                value === "all" ? undefined : (value as ListInput["status"])
              );
              setPage(1);
            }}
          >
            <SelectTrigger id="sap-status" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos</SelectItem>
              {Object.keys(ERP_SYNC_STATUS_LABELS).map(value => (
                <SelectItem key={value} value={value}>
                  {erpSyncStatusLabel(value)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0 space-y-1">
          <Label htmlFor="sap-search">Buscar</Label>
          <Input
            id="sap-search"
            value={search}
            maxLength={100}
            data-preserve-case="true"
            onChange={event => setSearch(event.target.value)}
            placeholder="Documento BR o mensaje"
          />
        </div>
      </div>

      <Card className="min-w-0 overflow-hidden">
        <CardContent className="min-w-0 p-0">
          {list.isLoading ? (
            <p className="p-6 text-center">Cargando operaciones...</p>
          ) : list.error ? (
            <div role="alert" className="space-y-3 break-words p-6">
              <p>{erpSyncMessageLabel(list.error.message)}</p>
              <Button variant="outline" onClick={() => void list.refetch()}>
                Reintentar
              </Button>
            </div>
          ) : (
            <>
              <div className="w-full overflow-x-auto">
                <table className="w-full min-w-[900px] text-left text-sm">
                  <thead>
                    <tr className="border-b">
                      {[
                        "Tipo",
                        "Documento BR",
                        "Estado",
                        "Intentos",
                        "Último mensaje",
                        "Actualizado",
                      ].map(label => (
                        <th key={label} className="p-3">
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {list.data?.rows.map(row => {
                      const message = erpSyncMessageLabel(row.lastError);
                      return (
                        <tr
                          key={row.id}
                          tabIndex={0}
                          aria-label={`Ver ${erpSyncKindLabel(row.kind)} ${row.entityId}`}
                          className="cursor-pointer border-b hover:bg-muted/30 focus-visible:outline focus-visible:outline-primary"
                          onClick={() => setSelectedId(row.id)}
                          onKeyDown={event => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              setSelectedId(row.id);
                            }
                          }}
                        >
                          <td className="p-3">{erpSyncKindLabel(row.kind)}</td>
                          <td className="p-3">{row.entityId}</td>
                          <td className="p-3">
                            <Badge variant="outline">
                              {erpSyncStatusLabel(row.status)}
                            </Badge>
                          </td>
                          <td className="p-3">{row.attempts}</td>
                          <td className="max-w-sm break-words p-3">
                            {message.length > 120
                              ? `${message.slice(0, 119)}…`
                              : message}
                          </td>
                          <td className="whitespace-nowrap p-3">
                            {localDate(row.updatedAt)}
                          </td>
                        </tr>
                      );
                    })}
                    {!list.data?.rows.length && (
                      <tr>
                        <td
                          colSpan={6}
                          className="p-6 text-center text-muted-foreground"
                        >
                          No hay operaciones con estos filtros.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor="sap-page-size">Filas por página</Label>
                  <Select
                    value={String(pageSize)}
                    onValueChange={value => {
                      setPageSize(Number(value) as 25 | 50 | 100);
                      setPage(1);
                    }}
                  >
                    <SelectTrigger id="sap-page-size">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[25, 50, 100].map(value => (
                        <SelectItem key={value} value={String(value)}>
                          {value}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <p className="text-sm text-muted-foreground">
                  Página {page} de {totalPages} · {list.data?.total ?? 0}{" "}
                  operaciones
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={page <= 1 || list.isFetching}
                    onClick={() => setPage(current => current - 1)}
                  >
                    Anterior
                  </Button>
                  <Button
                    variant="outline"
                    disabled={page >= totalPages || list.isFetching}
                    onClick={() => setPage(current => current + 1)}
                  >
                    Siguiente
                  </Button>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <div className="flex flex-col flex-wrap gap-3 sm:flex-row">
        <Button
          className="h-auto whitespace-normal"
          disabled={enqueue.isPending}
          onClick={() => enqueue.mutate()}
        >
          Cargar grupos financieros en ERP Sync
        </Button>
        {user?.role === "admin" && (
          <>
            <Button
              variant="outline"
              disabled={pause.isPending || resume.isPending}
              onClick={() => setPauseOpen(true)}
            >
              Pausar envíos
            </Button>
            <Button
              variant="outline"
              disabled={pause.isPending || resume.isPending}
              onClick={() => resume.mutate()}
            >
              Reanudar envíos
            </Button>
          </>
        )}
      </div>

      <Dialog
        open={selectedId !== null}
        onOpenChange={open => {
          if (!open) setSelectedId(null);
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Detalle de la operación</DialogTitle>
            <DialogDescription>
              Consulte el estado del envío y su historial.
            </DialogDescription>
          </DialogHeader>
          {detail.isLoading ? (
            <p>Cargando detalle...</p>
          ) : detail.error ? (
            <p role="alert" className="break-words text-destructive">
              {erpSyncMessageLabel(detail.error.message)}
            </p>
          ) : (
            operation && (
              <>
                <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
                  {[
                    ["Tipo", erpSyncKindLabel(operation.kind)],
                    ["Documento BR", operation.entityId],
                    ["Estado", erpSyncStatusLabel(operation.status)],
                    ["Intentos", operation.attempts],
                    ["Identificador en ERP Sync", operation.remoteId ?? "—"],
                    ["Inicio del envío", localDate(operation.sendStartedAt)],
                    ["Recibida", localDate(operation.acceptedAt)],
                    ["Próxima revisión", localDate(operation.nextRunAt)],
                  ].map(([label, value]) => (
                    <div key={label} className="min-w-0">
                      <dt className="text-sm text-muted-foreground">{label}</dt>
                      <dd className="break-words [overflow-wrap:anywhere]">
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
                <div className="min-w-0">
                  <h2 className="font-semibold">Último mensaje</h2>
                  <p className="whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">
                    {erpSyncMessageLabel(operation.lastError)}
                  </p>
                </div>
                <div className="min-w-0 space-y-3">
                  <h2 className="font-semibold">Historial</h2>
                  {!detail.data?.history.length && (
                    <p className="text-sm text-muted-foreground">
                      No hay historial disponible.
                    </p>
                  )}
                  {detail.data?.history.map((entry, index) => (
                    <div
                      key={index}
                      className="min-w-0 space-y-2 rounded-md border p-3"
                    >
                      <p className="text-sm">{localDate(entry.createdAt)}</p>
                      <Badge variant="outline">
                        {erpSyncStatusLabel(entry.status)}
                      </Badge>
                      <p className="whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">
                        {erpSyncMessageLabel(entry.lastError)}
                      </p>
                    </div>
                  ))}
                </div>
                {["blocked", "dead", "review", "waiting_dependency"].includes(
                  operation.status
                ) && (
                  <DialogFooter>
                    <Button
                      disabled={revalidate.isPending}
                      onClick={() => revalidate.mutate({ id: operation.id })}
                    >
                      {revalidate.isPending ? "Revalidando..." : "Revalidar"}
                    </Button>
                  </DialogFooter>
                )}
              </>
            )
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={pauseOpen} onOpenChange={setPauseOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Pausar envíos</DialogTitle>
            <DialogDescription>
              Ingrese un motivo de al menos 3 caracteres.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={event => {
              event.preventDefault();
              if (reason.trim().length >= 3)
                pause.mutate({ reason: reason.trim() });
            }}
          >
            <Label htmlFor="sap-pause-reason">Motivo</Label>
            <Textarea
              id="sap-pause-reason"
              value={reason}
              maxLength={300}
              onChange={event => setReason(event.target.value)}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setPauseOpen(false)}
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={reason.trim().length < 3 || pause.isPending}
              >
                Pausar envíos
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
