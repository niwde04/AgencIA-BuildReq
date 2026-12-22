import { useRef, useState, type FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";

import {
  calculateConsumptionDistribution,
  type ConsumptionDistribution,
  type ConsumptionMode,
  type ConsumptionValue,
} from "@shared/foreign-purchase-cost";
import { decimalUnits } from "@shared/foreign-purchases";
import { closeQuantityPattern } from "@shared/virtual-warehouse-close";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, money, numberValue, selectClass } from "./common";

export type EditorLine = {
  lineId: number;
  itemName: string;
  label: string;
  quantity: string;
  unit: string;
  amount: string;
  distribution: ConsumptionDistribution;
  received?: { projectId: number; quantity: string }[];
  percentageOnly?: boolean;
};
export type DistributionUpdate = {
  lineId: number;
  mode: ConsumptionMode;
  allocations: ConsumptionValue[];
};
type Project = { id: number; name: string };
type ReviewDocument = {
  reference: string;
  revision: number;
  currency: string;
  lines: EditorLine[];
  projects: Project[];
  availableProjects: Project[];
};
type Row = { key: number; projectId: number; value: string };
type Draft = { mode: ConsumptionMode; rows: Row[] };

const quantityOptions = {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
};
const quantityFormat = new Intl.NumberFormat("es-HN", quantityOptions);
const inputFormat = new Intl.NumberFormat("en-US", {
  ...quantityOptions,
  useGrouping: false,
});
export function consumptionQuantity(value: string) {
  return quantityFormat.format(Number(value));
}
function quantityInput(value: string) {
  return inputFormat.format(Number(value));
}

export function consumptionAmount(value: string, currency: string) {
  if (currency === "HNL") return money(value);
  return (
    currency +
    " " +
    Number(value).toLocaleString("es-HN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

export function ProjectConsumptionTotals({
  distributions,
  names,
  currency = "HNL",
}: {
  distributions: ConsumptionDistribution[];
  names: Map<number, string>;
  currency?: string;
}) {
  const cents = new Map<number, bigint>();
  for (const distribution of distributions) {
    for (const a of distribution.allocations) {
      cents.set(
        a.projectId,
        (cents.get(a.projectId) ?? BigInt(0)) + decimalUnits(a.totalHnl, 2)
      );
    }
  }
  return (
    <div className="space-y-1 text-sm">
      <p className="font-semibold">Importe por proyecto de consumo</p>
      <dl className="max-h-36 divide-y overflow-y-auto rounded-md border px-2">
        {Array.from(cents, ([id, amount]) => {
          const digits = amount.toString().padStart(3, "0");
          const value = digits.slice(0, -2) + "." + digits.slice(-2);
          return (
            <div
              className="flex flex-wrap justify-between gap-x-3 py-1.5"
              key={id}
            >
              <dt>{names.get(id) ?? "Proyecto " + id}</dt>
              <dd className="font-medium tabular-nums">
                {consumptionAmount(value, currency)}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

export function DistributionList({
  distribution,
  names,
  currency = "HNL",
  unit = "unidades",
  formatQuantity = numberValue,
}: {
  distribution: ConsumptionDistribution;
  names: Map<number, string>;
  currency?: string;
  unit?: string;
  formatQuantity?: (value: string) => string;
}) {
  return (
    <ul className="divide-y">
      {distribution.allocations.map(a => (
        <li
          key={a.projectId}
          className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-1.5"
        >
          <span>
            {names.get(a.projectId) ?? "Proyecto " + a.projectId} ·{" "}
            {distribution.mode === "percentage"
              ? numberValue(a.value)
              : formatQuantity(a.value)}{" "}
            {distribution.mode === "percentage" ? "%" : unit}
          </span>
          <span className="font-medium tabular-nums">
            {consumptionAmount(a.totalHnl, currency)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function initialDraft(line: EditorLine): Draft {
  const current = line.distribution;
  return {
    mode: current.mode,
    rows: current.allocations.map(a => ({
      key: a.projectId,
      projectId: a.projectId,
      value: current.mode === "quantity" ? quantityInput(a.value) : a.value,
    })),
  };
}

function preview(line: EditorLine, draft: Draft, active: Set<number>) {
  if (!draft.rows.length || draft.rows.some(row => !active.has(row.projectId)))
    return { error: "Seleccione un proyecto activo para cada destino." };
  const quantity = draft.mode === "quantity";
  const pattern = quantity ? closeQuantityPattern : /^\d{1,12}(?:\.\d{1,4})?$/;
  if (
    draft.rows.some(
      row => !pattern.test(row.value) || decimalUnits(row.value, 4) <= BigInt(0)
    )
  )
    return {
      error: quantity
        ? "Indique cantidades positivas con hasta dos decimales."
        : "Indique porcentajes positivos con hasta cuatro decimales.",
    };
  const allocations = draft.rows.map(({ projectId, value }) => ({
    projectId,
    value: quantity ? quantityInput(value) : value,
  }));
  try {
    const result = calculateConsumptionDistribution(
      line.amount,
      line.quantity,
      draft.mode,
      allocations
    );
    const current = line.distribution;
    const unchanged =
      current.mode === result.mode &&
      current.allocations.length === result.allocations.length &&
      result.allocations.every(row => {
        const original = current.allocations.find(
          a => a.projectId === row.projectId
        );
        return (
          !!original &&
          decimalUnits(original.value, 4) === decimalUnits(row.value, 4)
        );
      });
    return {
      result,
      unchanged,
      input: { lineId: line.lineId, mode: draft.mode, allocations },
    };
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "Revise los valores del reparto.",
    };
  }
}

export function ConsumptionEditor({
  document,
  disabled,
  pending,
  error,
  clearError,
  commit,
  close,
}: {
  document: ReviewDocument;
  disabled: boolean;
  pending: boolean;
  error: string | undefined;
  clearError: () => void;
  commit: (
    revision: number,
    note: string,
    changes: DistributionUpdate[]
  ) => void;
  close: () => void;
}) {
  const [original] = useState(document);
  const [lineId, setLineId] = useState(original.lines[0].lineId);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [note, setNote] = useState("");
  const nextKey = useRef(-1);
  const active = new Set(original.availableProjects.map(p => p.id));
  const names = new Map(original.projects.map(p => [p.id, p.name]));
  const line = original.lines.find(l => l.lineId === lineId)!;
  const draft = drafts[lineId] ?? initialDraft(line);
  const previews = new Map(
    original.lines
      .filter(l => !!drafts[l.lineId])
      .map(l => [l.lineId, preview(l, drafts[l.lineId], active)])
  );
  const current = previews.get(lineId);
  const amounts = new Map(
    (current
      ? (current.result?.allocations ?? [])
      : line.distribution.allocations
    ).map(a => [a.projectId, a.totalHnl])
  );
  const changes = Array.from(previews.values()).flatMap(v =>
    v.input && !v.unchanged ? [v.input] : []
  );
  const invalid = Array.from(previews.entries()).find(([, v]) => !!v.error);
  const stale = disabled || document.revision !== original.revision;
  const editing = previews.size > 0 || !!note;
  const canSave =
    changes.length > 0 && !invalid && !!note.trim() && !stale && !pending;

  function update(next: Draft) {
    clearError();
    setDrafts(prev => ({ ...prev, [lineId]: next }));
  }
  function updateRow(key: number, patch: Partial<Row>) {
    update({
      ...draft,
      rows: draft.rows.map(r => (r.key === key ? { ...r, ...patch } : r)),
    });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    commit(original.revision, note.trim(), changes);
  }

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open && !editing && !pending) close();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
        showCloseButton={!editing && !pending}
      >
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Redistribuir costo por consumo</DialogTitle>
            <DialogDescription>
              {original.reference} · Asigne el costo según el consumo de cada
              proyecto. Las cantidades registradas en bodega se conservan.
            </DialogDescription>
          </DialogHeader>
          <fieldset className="min-w-0 space-y-4" disabled={pending || stale}>
            <Field label="Línea a redistribuir">
              <select
                className={selectClass}
                value={lineId}
                onChange={e => setLineId(Number(e.target.value))}
              >
                {original.lines.map(l => (
                  <option key={l.lineId} value={l.lineId}>
                    {l.label}
                    {previews.has(l.lineId) &&
                    !previews.get(l.lineId)?.unchanged
                      ? " · Editada"
                      : ""}
                  </option>
                ))}
              </select>
            </Field>
            <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
              <p className="font-medium">
                Cantidad: {consumptionQuantity(line.quantity)} {line.unit} ·
                Costo de la línea:{" "}
                {consumptionAmount(line.amount, original.currency)}
              </p>
              {line.received && (
                <p>
                  Recepción por proyecto:{" "}
                  {line.received
                    .map(
                      a =>
                        (names.get(a.projectId) ?? "Proyecto " + a.projectId) +
                        " · " +
                        consumptionQuantity(a.quantity)
                    )
                    .join(" / ")}
                </p>
              )}
            </div>
            <Field label="Repartir el costo por">
              <select
                className={selectClass}
                value={draft.mode}
                onChange={e =>
                  update({
                    mode:
                      e.target.value === "percentage"
                        ? "percentage"
                        : "quantity",
                    rows: draft.rows.map(r => ({ ...r, value: "" })),
                  })
                }
              >
                {!line.percentageOnly && <option value="quantity">Cantidad consumida</option>}
                <option value="percentage">Porcentaje de consumo</option>
              </select>
            </Field>
            <p className="text-sm text-muted-foreground">
              {draft.mode === "percentage"
                ? "El reparto debe sumar 100 %."
                : "El reparto debe sumar " +
                  consumptionQuantity(line.quantity) +
                  " " +
                  line.unit +
                  "."}
            </p>
            <div className="space-y-2">
              {draft.rows.map(row => (
                <div
                  key={row.key}
                  className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-end gap-2 rounded-md border p-2 max-[380px]:[&>div]:col-span-full sm:grid-cols-[minmax(9rem,1fr)_7.5rem_minmax(4.5rem,auto)_auto]"
                >
                  <div className="col-span-3 min-w-0 sm:col-span-1">
                    <Field label="Proyecto de consumo">
                      <select
                        className={selectClass}
                        value={row.projectId || ""}
                        onChange={e =>
                          updateRow(row.key, {
                            projectId: Number(e.target.value),
                          })
                        }
                      >
                        <option value="">Seleccione un proyecto</option>
                        {row.projectId > 0 && !active.has(row.projectId) && (
                          <option value={row.projectId} disabled>
                            {names.get(row.projectId) ??
                              "Proyecto " + row.projectId}{" "}
                            · No disponible
                          </option>
                        )}
                        {original.availableProjects.map(p => (
                          <option
                            key={p.id}
                            value={p.id}
                            disabled={draft.rows.some(
                              other =>
                                other.key !== row.key &&
                                other.projectId === p.id
                            )}
                          >
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <Field
                    label={
                      draft.mode === "percentage"
                        ? "Porcentaje"
                        : "Cantidad consumida"
                    }
                  >
                    <Input
                      type="number"
                      min={draft.mode === "quantity" ? "0.01" : "0.0001"}
                      step={draft.mode === "quantity" ? "0.01" : "0.0001"}
                      max={draft.mode === "percentage" ? 100 : line.quantity}
                      inputMode="decimal"
                      value={row.value}
                      onChange={e =>
                        updateRow(row.key, { value: e.target.value })
                      }
                      onBlur={() => {
                        if (
                          draft.mode !== "quantity" ||
                          !closeQuantityPattern.test(row.value)
                        )
                          return;
                        const value = quantityInput(row.value);
                        if (value !== row.value) updateRow(row.key, { value });
                      }}
                    />
                  </Field>
                  <span className="self-end py-2 text-right text-sm font-medium tabular-nums max-[380px]:col-span-2">
                    {amounts.has(row.projectId)
                      ? consumptionAmount(
                          amounts.get(row.projectId)!,
                          original.currency
                        )
                      : "—"}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="justify-self-end"
                    aria-label={
                      "Quitar proyecto " +
                      (names.get(row.projectId) ??
                        original.availableProjects.find(
                          p => p.id === row.projectId
                        )?.name ??
                        "")
                    }
                    onClick={() =>
                      update({
                        ...draft,
                        rows: draft.rows.filter(r => r.key !== row.key),
                      })
                    }
                  >
                    <Trash2 />
                  </Button>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={
                  draft.rows.some(r => !r.projectId) ||
                  original.availableProjects.every(p =>
                    draft.rows.some(r => r.projectId === p.id)
                  )
                }
                onClick={() =>
                  update({
                    ...draft,
                    rows: [
                      ...draft.rows,
                      { key: nextKey.current--, projectId: 0, value: "" },
                    ],
                  })
                }
              >
                <Plus /> Agregar proyecto
              </Button>
              {line.received && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    update({
                      mode: "quantity",
                      rows: line.received!.map(a => ({
                        key: a.projectId,
                        projectId: a.projectId,
                        value: quantityInput(a.quantity),
                      })),
                    })
                  }
                >
                  Usar reparto de la recepción
                </Button>
              )}
            </div>
            {current?.error && (
              <p role="status" className="text-sm text-destructive">
                {current.error}
              </p>
            )}
            {invalid && invalid[0] !== lineId && (
              <button
                type="button"
                className="block text-sm text-destructive underline"
                onClick={() => setLineId(invalid[0])}
              >
                Corrija el reparto de{" "}
                {original.lines.find(l => l.lineId === invalid[0])?.itemName}.
              </button>
            )}
            <Field label="Motivo de la redistribución">
              <Textarea
                rows={2}
                required
                maxLength={1000}
                value={note}
                onChange={e => setNote(e.target.value)}
                placeholder="Indique qué reporte de consumo respalda el ajuste."
              />
            </Field>
          </fieldset>
          {stale && (
            <p role="alert" className="text-sm text-destructive">
              El documento cambió. Cierre el ajuste y revise la versión actual.
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={close}
            >
              {editing ? "Descartar cambios" : "Cancelar"}
            </Button>
            <Button type="submit" disabled={!canSave}>
              {pending ? "Guardando…" : "Guardar distribución"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
