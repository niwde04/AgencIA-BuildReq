import { useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import type { ConsumptionMode } from "@shared/foreign-purchase-cost";
import { Back, base, Contents, Field, LoadError, numberValue } from "./common";
import {
  ConsumptionEditor,
  DistributionList,
  ProjectConsumptionTotals,
  consumptionAmount,
} from "./ConsumptionEditor";

const queuePath = base + "?consumo=1";
const invoicePath = (id: number) => base + "?facturaConsumo=" + id;
const states = {
  available: "Disponible para iniciar",
  review: "En revisión de Costos",
  approved: "Distribución aprobada",
} as const;
const actions = {
  start: {
    title: "Enviar a revisión de Costos",
    description:
      "Confirme que esta compra usó una bodega virtual. El reparto deberá aprobarse antes de contabilizar la factura.",
  },
  approve: {
    title: "Aprobar distribución",
    description:
      "Se confirmarán los importes por proyecto de la revisión guardada. Contabilidad podrá continuar el trámite de la factura.",
  },
  reopen: {
    title: "Reabrir distribución",
    description:
      "El reparto volverá a revisión de Costos. Registre por qué se requiere otro ajuste.",
  },
} as const;
type Action = keyof typeof actions;
type InvoiceLineAllocation = {
  mode: ConsumptionMode;
  allocations: { projectId: number; value: string; amount: string }[];
};
function distribution(line: InvoiceLineAllocation) {
  return {
    mode: line.mode,
    allocations: line.allocations.map(a => ({
      projectId: a.projectId,
      value: a.value,
      totalHnl: a.amount,
    })),
  };
}

export function InvoiceConsumptionLink({ id }: { id: number }) {
  const availability = trpc.virtualConsumption.availability.useQuery(
    { id },
    { staleTime: 30000 }
  );
  if (!availability.data?.available) return null;
  return (
    <div className="py-2">
      <Button asChild variant="outline" size="sm">
        <Link href={invoicePath(id)}>Ver consumo por proyecto</Link>
      </Button>
    </div>
  );
}

export function VirtualConsumptionQueue({
  canPrepare,
}: {
  canPrepare: boolean;
}) {
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const [candidates, setCandidates] = useState(false);
  const search = useDebouncedValue(filter).trim();
  const result = trpc.virtualConsumption.list.useQuery({
    search: search || undefined,
    candidates,
    page,
  });
  return (
    <div className="space-y-4">
      <Back />
      <h1 className="text-2xl font-bold">Consumo por proyecto</h1>
      <Contents title="Facturas de bodega virtual">
        {canPrepare && (
          <div
            className="flex flex-wrap gap-2"
            role="group"
            aria-label="Ver facturas"
          >
            <Button
              size="sm"
              variant={!candidates ? "secondary" : "outline"}
              aria-pressed={!candidates}
              onClick={() => {
                setCandidates(false);
                setPage(1);
              }}
            >
              En seguimiento
            </Button>
            <Button
              size="sm"
              variant={candidates ? "secondary" : "outline"}
              aria-pressed={candidates}
              onClick={() => {
                setCandidates(true);
                setPage(1);
              }}
            >
              Para iniciar revisión
            </Button>
          </div>
        )}
        <Input
          type="search"
          aria-label="Buscar factura"
          placeholder="Buscar por número de factura"
          value={filter}
          onChange={e => {
            setFilter(e.target.value);
            setPage(1);
          }}
        />
        {result.isLoading && <p role="status">Buscando facturas…</p>}
        {result.error && (
          <LoadError message={result.error.message} retry={result.refetch} />
        )}
        {result.data?.items.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No hay facturas con estos filtros.
          </p>
        )}
        <ul className="divide-y">
          {result.data?.items.map(row => (
            <li key={row.id}>
              <Link
                href={invoicePath(row.id)}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md p-3 text-sm hover:bg-muted focus-visible:outline"
              >
                <span>
                  <strong>{row.number}</strong>
                  <span className="block text-muted-foreground">
                    {row.projectName} · {row.currency}
                  </span>
                </span>
                <Badge variant="secondary">{states[row.reviewStatus]}</Badge>
              </Link>
            </li>
          ))}
        </ul>
        <nav
          className="flex items-center justify-end gap-3 text-sm"
          aria-label="Páginas de consumo por proyecto"
        >
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1 || result.isFetching}
            onClick={() => setPage(page - 1)}
          >
            Anterior
          </Button>
          <span>Página {page}</span>
          <Button
            variant="outline"
            size="sm"
            disabled={!result.data?.hasNext || result.isFetching}
            onClick={() => setPage(page + 1)}
          >
            Siguiente
          </Button>
        </nav>
      </Contents>
    </div>
  );
}

export function VirtualInvoiceReview({ id }: { id: number }) {
  const q = trpc.virtualConsumption.detail.useQuery({ id });
  const utils = trpc.useUtils();
  const [editing, setEditing] = useState(false);
  const [decision, setDecision] = useState<{
    action: Action;
    revision: number;
  } | null>(null);
  const [note, setNote] = useState("");
  const [virtual, setVirtual] = useState(false);
  const save = trpc.virtualConsumption.changeReview.useMutation({
    onSuccess: async (_, input) => {
      await Promise.all([
        utils.virtualConsumption.detail.invalidate({ id }),
        utils.virtualConsumption.availability.invalidate({ id }),
        utils.virtualConsumption.list.invalidate(),
      ]);
      setEditing(false);
      setDecision(null);
      toast.success(
        {
          start: "Revisión de Costos iniciada",
          save: "Distribución de consumo guardada",
          approve: "Distribución aprobada",
          reopen: "Distribución reabierta",
        }[input.action]
      );
    },
    onError: () => utils.virtualConsumption.detail.invalidate({ id }),
  });
  const s = q.data;
  if (q.isLoading)
    return <p role="status">Cargando la distribución de la factura…</p>;
  if (!s || q.error)
    return (
      <div className="space-y-4">
        <Back href={queuePath}>Consumo por proyecto</Back>
        <LoadError
          message={q.error?.message ?? "No se encontró la factura."}
          retry={q.refetch}
        />
      </div>
    );
  const startLabel =
    s.reviewStatus === "review"
      ? "Incluir materiales de bodega virtual"
      : actions.start.title;
  const actionTitle = (action: Action) =>
    action === "start" ? startLabel : actions[action].title;
  const names = new Map(s.projects.map(p => [p.id, p.name]));
  const editorLines = s.lines.map(l => ({
    lineId: l.lineId,
    itemName: l.itemName,
    quantity: l.quantity,
    amount: l.amount,
    unit: l.unit || "unidades",
    distribution: distribution(l),
    label: l.itemName + " · Línea " + l.lineId,
  }));
  const stale = !!decision && decision.revision !== s.revision;
  function open(action: Action) {
    setNote("");
    setVirtual(false);
    save.reset();
    setDecision({ action, revision: s!.revision });
  }
  return (
    <div className="space-y-4">
      <Back href={queuePath}>Consumo por proyecto</Back>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">Distribución de {s.number}</h1>
        <Badge variant="secondary">{states[s.reviewStatus]}</Badge>
      </header>
      <div className="flex flex-wrap gap-2">
        {s.canStart && (
          <Button onClick={() => open("start")}>{startLabel}</Button>
        )}
        {s.canEdit && editorLines.length > 0 && (
          <Button
            variant="outline"
            onClick={() => {
              save.reset();
              setEditing(true);
            }}
          >
            Redistribuir costo por consumo
          </Button>
        )}
        {s.canApprove && (
          <Button onClick={() => open("approve")}>
            {actions.approve.title}
          </Button>
        )}
        {s.canReopen && (
          <Button variant="outline" onClick={() => open("reopen")}>
            {actions.reopen.title}
          </Button>
        )}
        <Button asChild variant="ghost">
          <Link href={"/facturas?editar=" + id}>Ver factura</Link>
        </Button>
      </div>
      <Contents title="Costo por proyecto de consumo">
        <p className="text-sm text-muted-foreground">
          Se distribuye el subtotal de cada línea en la moneda de la factura.
          Para mano de obra facturada como un solo servicio, use el porcentaje
          de horas que reportó cada proyecto.
        </p>
        {s.lines.map(l => (
          <details key={l.lineId} className="rounded-md border p-3 text-sm">
            <summary className="cursor-pointer font-medium">
              {l.itemName} · {numberValue(l.quantity)} {l.unit} ·{" "}
              {consumptionAmount(l.amount, s.currency)}
            </summary>
            <div className="mt-2 border-t">
              <DistributionList
                distribution={distribution(l)}
                names={names}
                currency={s.currency}
                unit={l.unit || "unidades"}
              />
            </div>
          </details>
        ))}
      </Contents>
      {!!s.history.length && (
        <Contents title="Historial de distribución">
          <ol className="divide-y">
            {s.history.map(ev => (
              <li className="space-y-2 py-2 text-sm" key={ev.revision}>
                <p>
                  <strong>
                    {{
                      start: "Revisión iniciada",
                      save: "Distribución modificada",
                      approve: "Distribución aprobada",
                      reopen: "Distribución reabierta",
                    }[ev.action] ?? ev.action}
                  </strong>{" "}
                  · {new Date(ev.at).toLocaleString("es-HN")}
                  {ev.actor && " · " + ev.actor}
                </p>
                {ev.note && <p className="whitespace-pre-wrap">{ev.note}</p>}
                {!!(ev.before?.length || ev.after?.length) && (
                  <details className="rounded-md border p-2">
                    <summary className="cursor-pointer font-medium">
                      Ver distribución anterior y nueva
                    </summary>
                    <div className="mt-2 grid gap-3 sm:grid-cols-2">
                      {[
                        { label: "Anterior", lines: ev.before },
                        { label: "Nueva", lines: ev.after },
                      ].map(col => (
                        <div key={col.label}>
                          <h3 className="font-medium">{col.label}</h3>
                          {col.lines?.map(l => (
                            <div key={l.lineId} className="mt-2">
                              <p className="text-xs text-muted-foreground">
                                {l.itemName} · Línea {l.lineId}
                              </p>
                              <DistributionList
                                distribution={distribution(l)}
                                names={names}
                                currency={s.currency}
                                unit={
                                  s.lines.find(
                                    current => current.lineId === l.lineId
                                  )?.unit || "unidades"
                                }
                              />
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </li>
            ))}
          </ol>
        </Contents>
      )}
      {editing && editorLines.length > 0 && (
        <ConsumptionEditor
          document={{
            reference: s.number,
            revision: s.revision,
            currency: s.currency,
            lines: editorLines,
            projects: s.projects,
            availableProjects: s.projects.filter(p => p.active),
          }}
          disabled={!s.canEdit}
          pending={save.isPending}
          clearError={save.reset}
          error={save.error?.message}
          close={() => setEditing(false)}
          commit={(revision, motive, lines) =>
            save.mutate({ id, action: "save", revision, note: motive, lines })
          }
        />
      )}
      {decision && (
        <Dialog
          open
          onOpenChange={v => {
            if (!v && !save.isPending) setDecision(null);
          }}
        >
          <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <form
              className="space-y-4"
              onSubmit={e => {
                e.preventDefault();
                if (
                  !stale &&
                  !save.isPending &&
                  (decision.action !== "start" || virtual) &&
                  (decision.action === "approve" || note.trim())
                )
                  save.mutate({
                    id,
                    revision: decision.revision,
                    action: decision.action,
                    note: note.trim(),
                  });
              }}
            >
              <DialogHeader>
                <DialogTitle>{actionTitle(decision.action)}</DialogTitle>
                <DialogDescription>
                  {s.number} · {actions[decision.action].description}
                </DialogDescription>
              </DialogHeader>
              {decision.action === "approve" && (
                <ProjectConsumptionTotals
                  distributions={s.lines.map(distribution)}
                  names={names}
                  currency={s.currency}
                />
              )}
              {decision.action === "start" && (
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox
                    checked={virtual}
                    onCheckedChange={v => setVirtual(v === true)}
                    disabled={save.isPending}
                  />
                  Confirmo que esta compra se recibió mediante bodega virtual.
                </label>
              )}
              <Field
                label={
                  decision.action === "approve"
                    ? "Observación de la aprobación"
                    : "Motivo o referencia de respaldo"
                }
              >
                <Textarea
                  rows={3}
                  maxLength={1000}
                  required={decision.action !== "approve"}
                  disabled={save.isPending}
                  value={note}
                  onChange={e => setNote(e.target.value)}
                />
              </Field>
              {stale && (
                <p role="alert" className="text-sm text-destructive">
                  La distribución cambió. Cierre esta confirmación y vuelva a
                  revisar la factura.
                </p>
              )}
              {save.error && (
                <p role="alert" className="text-sm text-destructive">
                  {save.error.message}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={save.isPending}
                  onClick={() => setDecision(null)}
                >
                  Cancelar
                </Button>
                <Button
                  type="submit"
                  disabled={
                    save.isPending ||
                    stale ||
                    (decision.action === "start" && !virtual) ||
                    (decision.action !== "approve" && !note.trim())
                  }
                >
                  {save.isPending
                    ? "Procesando…"
                    : actionTitle(decision.action)}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
