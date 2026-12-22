import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { foreignPurchaseCapabilities } from "@shared/foreign-purchases";
import type { CloseDetail } from "../../../server/virtualWarehouseClose";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  ConsumptionEditor,
  DistributionList,
  consumptionAmount,
  consumptionQuantity,
} from "@/components/foreign-purchases/ConsumptionEditor";
import { selectClass } from "@/components/foreign-purchases/common";

function previousMonth() {
  const date = new Date(Date.now() - 6 * 3600000);
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - 1);
  return date.toISOString().slice(0, 7);
}
const amount = (value: string) => consumptionAmount(value, "HNL");
// `amount` ya devuelve «L 637.40»; solo se agrega el signo a las diferencias positivas.
const signedAmount = (value: string) =>
  Number(value) > 0 ? amount(value).replace(/^L /, "L +") : amount(value);
function spanishMonth(period: string) {
  const [year, month] = period.split("-").map(Number);
  return new Intl.DateTimeFormat("es-HN", {
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, 1))) + ` de ${year}`;
}
function ProjectTotals({ totals }: { totals: CloseDetail["totals"] }) {
  return (
    <div className="max-w-full overflow-x-auto rounded-md border">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left">
            {["Proyecto", "Planificado L", "Consumo L", "Diferencia L"].map(
              h => (
                <th key={h} className="whitespace-nowrap p-3">
                  {h}
                </th>
              )
            )}
          </tr>
        </thead>
        <tbody>
          {totals.byProject.map(p => (
            <tr key={p.projectId} className="border-b">
              <td className="p-3">{p.projectName}</td>
              <td className="whitespace-nowrap p-3">{amount(p.plannedHnl)}</td>
              <td className="whitespace-nowrap p-3">
                {amount(p.consumptionHnl)}
              </td>
              <td className="whitespace-nowrap p-3">
                {signedAmount(p.differenceHnl)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <td className="p-3">Total</td>
            <td className="whitespace-nowrap p-3">
              {amount(totals.plannedHnl)}
            </td>
            <td className="whitespace-nowrap p-3">
              {amount(totals.consumptionHnl)}
            </td>
            <td className="whitespace-nowrap p-3">L 0.00</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
function CloseContents({
  period,
  warehouseId,
}: {
  period: string;
  warehouseId: number | null;
}) {
  const key = { period, warehouseId };
  const query = trpc.virtualWarehouseClose.detail.useQuery(key);
  const utils = trpc.useUtils();
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<{
    action: "approve" | "reopen";
    detail: CloseDetail;
  } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [note, setNote] = useState("");
  async function refreshed() {
    await utils.virtualWarehouseClose.detail.invalidate(key);
  }
  const save = trpc.virtualWarehouseClose.save.useMutation({
    onSuccess: async () => {
      setEditing(null);
      await refreshed();
    },
  });
  const approve = trpc.virtualWarehouseClose.approve.useMutation({
    onSuccess: async () => {
      setConfirmation(null);
      await refreshed();
    },
  });
  const reopen = trpc.virtualWarehouseClose.reopen.useMutation({
    onSuccess: async () => {
      setConfirmation(null);
      await refreshed();
    },
  });
  if (query.isPending) return <p role="status">Cargando cierre…</p>;
  if (query.error)
    return (
      <div role="alert">
        <p>{query.error.message}</p>
        <Button variant="outline" onClick={() => void query.refetch()}>
          Volver a intentar
        </Button>
      </div>
    );
  const data = query.data;
  const names = new Map(data.projects.map(p => [p.id, p.name]));
  const line = data.lines.find(
    l => `${l.sourceType}:${l.sourceId}` === editing
  );
  const pending = approve.isPending || reopen.isPending;
  const stale =
    confirmation !== null && confirmation.detail.revision !== data.revision;
  const modalError =
    confirmation?.action === "approve" ? approve.error : reopen.error;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Badge>
          {
            { open: "Abierto", draft: "En ajuste", approved: "Aprobado" }[
              data.status
            ]
          }
        </Badge>
        <span className="text-sm text-muted-foreground">
          {data.warehouseName}
        </span>
      </div>
      <section className="min-w-0 space-y-3">
        <h2 className="text-lg font-semibold">Movimientos del mes</h2>
        {data.lines.length === 0 ? (
          <p>No hay movimientos de bodega virtual en este mes.</p>
        ) : (
          <div className="max-w-full overflow-x-auto rounded-md border">
            <table className="w-full min-w-[850px] text-sm">
              <thead>
                <tr className="border-b text-left">
                  {[
                    "Origen",
                    "Cantidad",
                    "Costo L",
                    "Reparto planificado",
                    "Consumo",
                    "",
                  ].map((h, i) => (
                    <th key={i} className="p-3">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.lines.map(l => (
                  <tr
                    key={`${l.sourceType}:${l.sourceId}`}
                    className="border-b align-top"
                  >
                    <td className="p-3">
                      {l.label}
                      {l.edited && (
                        <Badge variant="secondary" className="mt-2">
                          Ajustado
                        </Badge>
                      )}
                    </td>
                    <td className="whitespace-nowrap p-3 tabular-nums">
                      {consumptionQuantity(l.quantity)}
                    </td>
                    <td className="whitespace-nowrap p-3">
                      {amount(l.costHnl)}
                    </td>
                    <td className="p-3">
                      <DistributionList
                        distribution={l.planned}
                        names={names}
                        formatQuantity={consumptionQuantity}
                      />
                    </td>
                    <td className="p-3">
                      <DistributionList
                        distribution={l.consumption}
                        names={names}
                        formatQuantity={consumptionQuantity}
                      />
                    </td>
                    <td className="p-3">
                      <Button
                        variant="outline"
                        disabled={!data.canEdit || data.status === "approved"}
                        onClick={() => {
                          save.reset();
                          setEditing(`${l.sourceType}:${l.sourceId}`);
                        }}
                      >
                        Ajustar
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="min-w-0 space-y-3">
        <h2 className="text-lg font-semibold">Costo por proyecto</h2>
        <ProjectTotals totals={data.totals} />
      </section>
      {data.canEdit && (
        <Button
          className="self-start"
          onClick={() => {
            approve.reset();
            reopen.reset();
            setNote("");
            setConfirmed(false);
            setConfirmation({
              action: data.status === "approved" ? "reopen" : "approve",
              detail: data,
            });
          }}
        >
          {data.status === "approved" ? "Reabrir cierre" : "Aprobar cierre"}
        </Button>
      )}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Historial del cierre</h2>
        {!data.events.length && (
          <p className="text-sm text-muted-foreground">
            No hay eventos registrados.
          </p>
        )}
        <ul className="divide-y">
          {data.events.map(e => (
            <li key={e.revision} className="space-y-1 py-3 text-sm">
              <p>
                {
                  {
                    redistribute: "Redistribución",
                    approve: "Aprobación",
                    reopen: "Reapertura",
                  }[e.action]
                }{" "}
                · {e.actorName} ·{" "}
                {new Date(e.createdAt).toLocaleString("es-HN", {
                  timeZone: "America/Tegucigalpa",
                })}
              </p>
              <p className="break-words text-muted-foreground">
                {e.note || "Sin observaciones."}
              </p>
            </li>
          ))}
        </ul>
      </section>
      {line && (
        <ConsumptionEditor
          document={{
            reference: `${spanishMonth(period)} · ${data.warehouseName}`,
            revision: data.revision,
            currency: "HNL",
            projects: data.projects,
            availableProjects: data.projects,
            lines: [
              {
                lineId: line.sourceId,
                itemName: line.itemName,
                label: line.label,
                quantity: line.quantity,
                unit:
                  line.sourceType === "service_invoice_line"
                    ? "servicio"
                    : "unidades",
                amount: line.costHnl,
                distribution: line.consumption,
                percentageOnly: line.sourceType === "service_invoice_line",
              },
            ],
          }}
          disabled={!data.canEdit || data.status === "approved"}
          pending={save.isPending}
          error={save.error?.message}
          clearError={save.reset}
          close={() => setEditing(null)}
          commit={(revision, note, changes) =>
            save.mutate({
              ...key,
              revision,
              note,
              lines: changes.map(c => ({
                sourceType: line.sourceType,
                sourceId: c.lineId,
                mode: c.mode,
                allocations: c.allocations,
              })),
            })
          }
        />
      )}
      <Dialog
        open={confirmation !== null}
        onOpenChange={open => {
          if (!open && !pending) setConfirmation(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {confirmation?.action === "approve"
                ? "Aprobar cierre"
                : "Reabrir cierre"}
            </DialogTitle>
            <DialogDescription>
              {confirmation?.action === "approve"
                ? "Revise el costo por proyecto antes de aprobar el cierre."
                : "Indique el motivo para reabrir el cierre."}
            </DialogDescription>
          </DialogHeader>
          {confirmation?.action === "approve" && (
            <>
              <ProjectTotals totals={confirmation.detail.totals} />
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={pending}
                  onChange={e => setConfirmed(e.target.checked)}
                />
                Confirmo que el consumo coincide con los reportes de las obras.
              </label>
            </>
          )}
          <label className="space-y-2 text-sm">
            {confirmation?.action === "approve"
              ? "Observaciones (opcional)"
              : "Motivo para reabrir"}
            <Textarea
              value={note}
              maxLength={1000}
              disabled={pending}
              onChange={e => setNote(e.target.value)}
            />
          </label>
          {stale && (
            <p role="alert">
              El cierre cambió. Actualice la pantalla antes de continuar.
            </p>
          )}
          {modalError && (
            <p role="alert" className="text-sm text-destructive">
              {modalError.message}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setConfirmation(null)}
            >
              Cancelar
            </Button>
            <Button
              disabled={
                pending ||
                stale ||
                (confirmation?.action === "approve" ? !confirmed : !note.trim())
              }
              onClick={() => {
                if (!confirmation) return;
                const input = {
                  ...key,
                  revision: confirmation.detail.revision,
                  note,
                };
                if (confirmation.action === "approve") approve.mutate(input);
                else reopen.mutate(input);
              }}
            >
              {pending
                ? "Guardando…"
                : confirmation?.action === "approve"
                  ? "Aprobar cierre"
                  : "Reabrir cierre"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
export default function CierreBodegaVirtual() {
  const { user } = useAuth();
  const access = foreignPurchaseCapabilities(user);
  const canRead = access.review || access.post;
  const options = trpc.virtualWarehouseClose.options.useQuery(undefined, {
    enabled: canRead,
  });
  const [period, setPeriod] = useState(previousMonth);
  const [warehouse, setWarehouse] = useState<string | null>(null);
  const warehouseOptions = options.data?.warehouses ?? [];
  const selectedWarehouse = warehouse ?? String(warehouseOptions[0]?.id ?? "");
  if (!canRead)
    return <p>Su usuario no tiene permiso para esta operación de Costos.</p>;
  return (
    <main className="mx-auto flex w-full min-w-0 max-w-7xl flex-col gap-6 p-4 md:p-6">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold">Cierre de bodega virtual</h1>
        <p className="text-muted-foreground">
          Al cierre del mes, ajuste el costo de lo que entró a la bodega virtual
          según el consumo de cada obra. Las existencias no cambian.
        </p>
      </header>
      <div className="flex flex-wrap items-end gap-4">
        <label htmlFor="close-period" className="grid gap-2 text-sm">
          Mes
          <Input
            type="month"
            id="close-period"
            value={period}
            onChange={e => setPeriod(e.target.value)}
          />
        </label>
        <label
          htmlFor="close-warehouse"
          className="grid min-w-0 max-w-full gap-2 text-sm"
        >
          Bodega
          <select
            id="close-warehouse"
            className={selectClass}
            value={selectedWarehouse}
            disabled={options.isPending}
            onChange={e => setWarehouse(e.target.value)}
          >
            {warehouseOptions.map(w => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
            <option value="">Servicios sin bodega virtual</option>
          </select>
        </label>
      </div>
      {options.error && <p role="alert">{options.error.message}</p>}
      {options.isPending && <p role="status">Cargando bodegas…</p>}
      {!options.isPending && /^\d{4}-(0[1-9]|1[0-2])$/.test(period) ? (
        <CloseContents
          key={`${period}:${selectedWarehouse}`}
          period={period}
          warehouseId={selectedWarehouse ? Number(selectedWarehouse) : null}
        />
      ) : (
        !options.isPending && <p>Indique un mes válido (AAAA-MM).</p>
      )}
    </main>
  );
}
