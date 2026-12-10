import { InvoiceFinancialPreview } from "@/components/erp-sync/InvoiceFinancialPreview";
import { useAuth } from "@/_core/hooks/useAuth";
import {
  PreparedDocument,
  documentLabel,
  payloadRecord,
  payloadText,
} from "@/components/erp-sync/PreparedDocument";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
  ERP_SYNC_GROUPS,
  ERP_SYNC_KIND_LABELS,
  erpSyncKindLabel,
  erpSyncMessageLabel,
  erpSyncStatusLabel,
  formatLempiras,
} from "@/lib/erp-sync-labels";
import { trpc } from "@/lib/trpc";
import type { inferRouterInputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import { useEffect, useState } from "react";
import { toast } from "sonner";

type ListInput = inferRouterInputs<AppRouter>["erpSync"]["list"];
type Action = { kind: "cancel" | "fix" | "resolve"; ids: number[] };
/** «Se aprobó 1 documento» / «Se aprobaron 3 documentos». */
function documentCount(count: number, singular: string, plural: string) {
  return count === 1
    ? `${singular} 1 documento`
    : `${plural} ${count} documentos`;
}
function localDate(value: Date | string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("es-HN");
}
export default function IntegracionSap() {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const [groupKey, setGroupKey] = useState("approval");
  const group = ERP_SYNC_GROUPS.find(g => g.key === groupKey)!;
  const [kind, setKind] = useState<ListInput["kind"]>();
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<25 | 50 | 100>(25);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [action, setAction] = useState<Action | null>(null);
  const [note, setNote] = useState("");
  const [working, setWorking] = useState(false);
  const [pauseOpen, setPauseOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [visible, setVisible] = useState(
    () => document.visibilityState === "visible"
  );
  useEffect(() => {
    const listener = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  }, []);
  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 400);
    return () => window.clearTimeout(timeout);
  }, [search]);
  useEffect(() => {
    setSelectedIds([]);
  }, [groupKey, kind, debouncedSearch, page, pageSize]);
  const polling = { refetchInterval: visible ? 15000 : (false as const) };
  const overview = trpc.erpSync.status.useQuery(undefined, polling);
  const list = trpc.erpSync.list.useQuery(
    {
      statuses: group.statuses,
      kind,
      search: debouncedSearch || undefined,
      page,
      pageSize,
    },
    polling
  );
  const detail = trpc.erpSync.detail.useQuery(
    { id: selectedId ?? 1 },
    { ...polling, enabled: selectedId !== null }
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
      toast.success("Se volvió a armar el documento.");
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
  const approve = trpc.erpSync.approve.useMutation();
  const cancel = trpc.erpSync.cancel.useMutation();
  const restore = trpc.erpSync.restore.useMutation();
  const markFix = trpc.erpSync.markFixInSap.useMutation();
  const resolveFix = trpc.erpSync.resolveFixInSap.useMutation();
  const canManage = user?.role === "admin" || user?.buildreqRole === "contable";
  const eligibleIds =
    list.data?.rows
      .filter(row => row.status === "awaiting_approval")
      .map(row => row.id) ?? [];
  const activeIds = selectedIds.filter(id => eligibleIds.includes(id));
  const busy = working || revalidate.isPending;
  const openAction = (kind: Action["kind"], ids: number[]) => {
    setNote("");
    // Un solo diálogo a la vez: el de la acción quedaba detrás del detalle.
    setSelectedId(null);
    setAction({ kind, ids });
  };
  const approveIds = async (ids: number[]) => {
    if (busy || !ids.length) return;
    setWorking(true);
    try {
      const result = await approve.mutateAsync({ ids });
      const approved = documentCount(result.approved.length, "Se aprobó", "Se aprobaron");
      if (result.skipped.length)
        toast.warning(
          `${approved}; ${result.skipped.length} no se pudieron aprobar.`,
          {
            description: result.skipped
              .map(
                item =>
                  `Documento #${item.id}: ${erpSyncMessageLabel(item.reason)}`
              )
              .join("\n"),
            duration: 10000,
          }
        );
      else toast.success(`${approved}.`);
      setSelectedIds([]);
      await refresh();
    } catch (error) {
      onError(error as Error);
    } finally {
      setWorking(false);
    }
  };
  const submitAction = async () => {
    if (
      !action ||
      busy ||
      note.trim().length < (action.kind === "resolve" ? 3 : 5)
    )
      return;
    setWorking(true);
    try {
      if (action.kind === "cancel") {
        const results = await Promise.allSettled(
          action.ids.map(id => cancel.mutateAsync({ id, reason: note.trim() }))
        );
        const failures = results.flatMap((result, i) =>
          result.status === "rejected"
            ? [
                `Documento #${action.ids[i]}: ${erpSyncMessageLabel(result.reason?.message ?? "No se pudo anular el documento.")}`,
              ]
            : []
        );
        const cancelled = documentCount(results.length - failures.length, "Se anuló", "Se anularon");
        const message = failures.length
          ? `${cancelled}; ${failures.length} no se pudieron anular.`
          : `${cancelled}.`;
        if (failures.length)
          toast.warning(message, {
            description: failures.join("\n"),
            duration: 10000,
          });
        else toast.success(message);
        setSelectedIds([]);
      } else if (action.kind === "fix") {
        await markFix.mutateAsync({ id: action.ids[0], note: note.trim() });
        toast.success("Documento marcado para corregir en SAP.");
      } else {
        await resolveFix.mutateAsync({ id: action.ids[0], note: note.trim() });
        toast.success("Documento marcado como corregido.");
      }
      setAction(null);
      await refresh();
    } catch (error) {
      onError(error as Error);
    } finally {
      setWorking(false);
    }
  };
  const restoreDocument = async (id: number) => {
    setWorking(true);
    try {
      await restore.mutateAsync({ id });
      toast.success("Documento restaurado.");
      await refresh();
    } catch (error) {
      onError(error as Error);
    } finally {
      setWorking(false);
    }
  };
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
        <p role="alert" className="break-words text-destructive">
          {erpSyncMessageLabel(overview.error.message)}
        </p>
      )}
      <div className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-3">
        {ERP_SYNC_GROUPS.map(item => (
          <Card
            key={item.key}
            className={
              (groupKey === item.key ? "ring-2 ring-primary " : "") +
              (item.key === "approval"
                ? "border-amber-300 bg-amber-50 text-amber-950"
                : item.key === "problems"
                  ? "border-red-300 bg-red-50 text-red-950"
                  : item.key === "sap"
                    ? "border-green-300 bg-green-50 text-green-950"
                    : "")
            }
          >
            <CardContent className="p-0">
              <button
                type="button"
                aria-pressed={groupKey === item.key}
                className="h-full w-full rounded-xl p-4 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                onClick={() => {
                  setGroupKey(item.key);
                  setPage(1);
                }}
              >
                <span className="block text-sm">{item.label}</span>
                <span className="mt-2 block text-2xl font-semibold">
                  {control
                    ? item.statuses
                        .reduce(
                          (sum, status) => sum + (control.counts[status] ?? 0),
                          0
                        )
                        .toLocaleString("es-HN")
                    : "—"}
                </span>
              </button>
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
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
      {activeIds.length > 0 && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-md border p-3"
        >
          <span>{activeIds.length} seleccionadas</span>
          <Button disabled={busy} onClick={() => void approveIds(activeIds)}>
            Aprobar y enviar
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => openAction("cancel", activeIds)}
          >
            Anular
          </Button>
        </div>
      )}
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
                      <th className="p-3">
                        <Checkbox
                          aria-label="Seleccionar todas las pendientes de aprobación de esta página"
                          disabled={!canManage || busy || !eligibleIds.length}
                          checked={
                            activeIds.length === eligibleIds.length &&
                            eligibleIds.length > 0
                              ? true
                              : activeIds.length
                                ? "indeterminate"
                                : false
                          }
                          onCheckedChange={checked =>
                            setSelectedIds(checked === true ? eligibleIds : [])
                          }
                        />
                      </th>
                      {[
                        "Tipo",
                        "Documento",
                        "Proveedor",
                        "Total",
                        "Estado",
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
                      const rawMessage =
                        row.lastError || row.preparedReview?.warnings[0];
                      const message = rawMessage
                        ? erpSyncMessageLabel(rawMessage)
                        : "";
                      const payload = payloadRecord(row.preparedPayload);
                      return (
                        <tr
                          key={row.id}
                          tabIndex={0}
                          aria-label={`Ver ${documentLabel(row)}`}
                          className="cursor-pointer border-b hover:bg-muted/30 focus-visible:outline focus-visible:outline-primary"
                          onClick={() => setSelectedId(row.id)}
                          onKeyDown={event => {
                            if (
                              event.target === event.currentTarget &&
                              (event.key === "Enter" || event.key === " ")
                            ) {
                              event.preventDefault();
                              setSelectedId(row.id);
                            }
                          }}
                        >
                          <td
                            className="p-3"
                            onClick={event => event.stopPropagation()}
                          >
                            <Checkbox
                              aria-label={`Seleccionar ${documentLabel(row)}`}
                              disabled={
                                !canManage ||
                                busy ||
                                row.status !== "awaiting_approval"
                              }
                              checked={activeIds.includes(row.id)}
                              onCheckedChange={checked =>
                                setSelectedIds(current =>
                                  checked === true
                                    ? Array.from(new Set([...current, row.id]))
                                    : current.filter(id => id !== row.id)
                                )
                              }
                            />
                          </td>
                          <td className="p-3">{erpSyncKindLabel(row.kind)}</td>
                          <td className="p-3">{documentLabel(row)}</td>
                          <td className="p-3">
                            {payloadText(
                              payload.supplier_name ||
                                (row.kind === "supplier.upsert"
                                  ? payload.name
                                  : null)
                            )}
                          </td>
                          <td className="whitespace-nowrap p-3">
                            {formatLempiras(row.preparedReview?.sendTotal)}
                          </td>
                          <td className="p-3">
                            <Badge variant="outline">
                              {erpSyncStatusLabel(row.status)}
                            </Badge>
                            {message && (
                              <p className="mt-1 max-w-xs break-words text-xs text-muted-foreground">
                                {message.length > 80
                                  ? message.slice(0, 79) + "…"
                                  : message}
                              </p>
                            )}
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
                          colSpan={7}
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
                    onClick={() => setPage(p => p - 1)}
                  >
                    Anterior
                  </Button>
                  <Button
                    variant="outline"
                    disabled={page >= totalPages || list.isFetching}
                    onClick={() => setPage(p => p + 1)}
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
        <DialogContent className="max-h-[85dvh] min-w-0 overflow-x-hidden overflow-y-auto [overflow-wrap:anywhere] sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="min-w-0 break-words">
              Último chequeo{operation ? ` · ${documentLabel(operation)}` : ""}
            </DialogTitle>
            <DialogDescription>
              Revise el documento y su historial antes de enviarlo a SAP.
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
                <Badge variant="outline">
                  {erpSyncStatusLabel(operation.status)}
                </Badge>
                {operation.kind === "invoice.create" &&
                  (user?.role === "admin" || ["contable", "administracion_central"].includes(user?.buildreqRole ?? "")) &&
                  <InvoiceFinancialPreview invoiceId={Number(operation.entityId)} />}
                {operation.preparedPayload == null ? (
                  <p>Este documento todavía no se pudo armar.</p>
                ) : (
                  <PreparedDocument
                    kind={operation.kind}
                    payload={operation.preparedPayload}
                    brTotal={operation.preparedReview?.brTotal}
                  />
                )}
                {operation.preparedReview?.brTotal != null &&
                  operation.preparedReview.sendTotal != null && (
                    <div className="space-y-1 rounded-md border p-3">
                      <p>
                        Total en BuildReq:{" "}
                        {formatLempiras(operation.preparedReview.brTotal)}
                      </p>
                      <p>
                        Se envía:{" "}
                        {formatLempiras(operation.preparedReview.sendTotal)}
                      </p>
                      {formatLempiras(operation.preparedReview.brTotal) !==
                        "—" &&
                      formatLempiras(operation.preparedReview.sendTotal) !==
                        "—" &&
                      Number(operation.preparedReview.brTotal) ===
                        Number(operation.preparedReview.sendTotal) ? (
                        <p className="text-green-700">
                          ✓ Coincide con lo que se envía
                        </p>
                      ) : (
                        <p role="alert" className="text-amber-800">
                          Los totales no coinciden. Revise el documento antes de
                          aprobarlo.
                        </p>
                      )}
                    </div>
                  )}
                {operation.preparedReview?.warnings.map((warning, i) => (
                  <p
                    key={i}
                    className="rounded-md bg-amber-50 p-3 text-sm text-amber-900"
                  >
                    {erpSyncMessageLabel(warning)}
                  </p>
                ))}
                {operation.lastError && (
                  <p
                    role="alert"
                    className="whitespace-pre-wrap text-sm text-destructive"
                  >
                    {erpSyncMessageLabel(operation.lastError)}
                  </p>
                )}
                <div className="space-y-2 text-sm">
                  {operation.approvedAt && (
                    <p>
                      Aprobado por {payloadText(operation.approvedByName)} el{" "}
                      {localDate(operation.approvedAt)}
                    </p>
                  )}
                  {operation.cancelledAt && (
                    <p>
                      Anulado por {payloadText(operation.cancelledByName)} el{" "}
                      {localDate(operation.cancelledAt)}:{" "}
                      {erpSyncMessageLabel(operation.cancelReason)}
                    </p>
                  )}
                  {operation.fixMarkedAt && (
                    <p>
                      Marcado para corregir en SAP por{" "}
                      {payloadText(operation.fixMarkedByName)} el{" "}
                      {localDate(operation.fixMarkedAt)}:{" "}
                      {erpSyncMessageLabel(operation.fixNote)}
                    </p>
                  )}
                </div>
                {operation.status === "uncertain" && (
                  <p>Se está verificando si llegó a SAP.</p>
                )}
                {canManage && (
                  <div className="flex flex-wrap gap-2">
                    {operation.status === "awaiting_approval" && (
                      <Button
                        disabled={busy}
                        onClick={() => void approveIds([operation.id])}
                      >
                        Aprobar y enviar
                      </Button>
                    )}
                    {[
                      "awaiting_approval",
                      "blocked",
                      "dead",
                      "review",
                      "waiting_dependency",
                    ].includes(operation.status) && (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => revalidate.mutate({ id: operation.id })}
                      >
                        Volver a armar
                      </Button>
                    )}
                    {[
                      "awaiting_approval",
                      "blocked",
                      "dead",
                      "review",
                      "waiting_dependency",
                    ].includes(operation.status) &&
                      operation.remoteId === null && (
                        <Button
                          variant="destructive"
                          disabled={busy}
                          onClick={() => openAction("cancel", [operation.id])}
                        >
                          Anular
                        </Button>
                      )}
                    {(["accepted", "synced"].includes(operation.status) ||
                      (operation.status === "review" &&
                        operation.remoteId !== null)) && (
                      <Button
                        className="h-auto whitespace-normal"
                        disabled={busy}
                        onClick={() => openAction("fix", [operation.id])}
                      >
                        Marcar «Corregir en SAP»
                      </Button>
                    )}
                    {operation.status === "fix_in_sap" && (
                      <Button
                        disabled={busy}
                        onClick={() => openAction("resolve", [operation.id])}
                      >
                        Marcar como corregido
                      </Button>
                    )}
                    {operation.status === "cancelled" && (
                      <Button
                        disabled={busy}
                        onClick={() => void restoreDocument(operation.id)}
                      >
                        Restaurar
                      </Button>
                    )}
                  </div>
                )}
                <section className="min-w-0 space-y-3">
                  <h2 className="font-semibold">Historial</h2>
                  {!detail.data?.history.length && (
                    <p className="text-sm text-muted-foreground">
                      No hay historial disponible.
                    </p>
                  )}
                  {detail.data?.history.map((entry, i) => (
                    <div
                      key={i}
                      className="min-w-0 space-y-2 rounded-md border p-3"
                    >
                      <p className="text-sm">
                        {localDate(entry.createdAt)} ·{" "}
                        {entry.actorName
                          ? payloadText(entry.actorName)
                          : "Sistema"}
                      </p>
                      <Badge variant="outline">
                        {erpSyncStatusLabel(entry.status)}
                      </Badge>
                      <p className="whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">
                        {erpSyncMessageLabel(entry.note || entry.lastError)}
                      </p>
                    </div>
                  ))}
                </section>
                <details className="min-w-0 max-w-full">
                  <summary className="cursor-pointer font-medium">
                    Datos técnicos
                  </summary>
                  <pre className="mt-2 max-w-full overflow-x-auto rounded-md bg-muted p-3 text-xs">
                    {JSON.stringify(operation.preparedPayload, null, 2)}
                  </pre>
                </details>
              </>
            )
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={action !== null}
        onOpenChange={open => {
          if (!open && !working) setAction(null);
        }}
      >
        <DialogContent className="max-h-[85dvh] min-w-0 overflow-y-auto [overflow-wrap:anywhere]">
          <DialogHeader>
            <DialogTitle>
              {action?.kind === "cancel"
                ? "Anular documentos"
                : action?.kind === "fix"
                  ? "Marcar «Corregir en SAP»"
                  : "Marcar como corregido"}
            </DialogTitle>
            <DialogDescription>
              Ingrese {action?.kind === "cancel" ? "un motivo" : "una nota"} de
              al menos {action?.kind === "resolve" ? 3 : 5} caracteres.
            </DialogDescription>
          </DialogHeader>
          <form
            className="min-w-0 space-y-4"
            onSubmit={event => {
              event.preventDefault();
              void submitAction();
            }}
          >
            <Label htmlFor="sap-action-note">
              {action?.kind === "cancel" ? "Motivo" : "Nota"}
            </Label>
            <Textarea
              id="sap-action-note"
              value={note}
              disabled={working}
              maxLength={action?.kind === "cancel" ? 500 : 1000}
              onChange={event => setNote(event.target.value)}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={working}
                onClick={() => setAction(null)}
              >
                Cerrar
              </Button>
              <Button
                type="submit"
                disabled={
                  busy ||
                  note.trim().length < (action?.kind === "resolve" ? 3 : 5)
                }
              >
                {working ? "Procesando..." : "Confirmar"}
              </Button>
            </DialogFooter>
          </form>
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
