import { useState } from "react";
import { Link } from "wouter";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Back,
  base,
  Contents,
  Field,
  LoadError,
  numberValue,
  selectClass,
  ShipmentStatus,
  type OrderDetail,
} from "./common";

type Split = { key: number; projectId: string; value: string };
type Splits = Record<number, Split[]>;
const completedReceipt = (r: { status: string }) =>
  ["parcial", "completa", "cierre_incompleto"].includes(r.status);

function Distribution({ data }: { data: OrderDetail }) {
  const utils = trpc.useUtils();
  const saved = data.allocations;
  const [rows, setRows] = useState<Splits>(() =>
    Object.fromEntries(
      data.lines.map(line => {
        const existing = saved.filter(a => a.orderItemId === line.id);
        const initial = existing.map((a, index) => ({
          key: index,
          projectId: String(a.projectId),
          value: a.value,
        }));
        return [line.id, initial];
      })
    )
  );
  const [error, setError] = useState("");
  const [warehouse, setWarehouse] = useState(
    data.warehouseId ? String(data.warehouseId) : ""
  );
  const materials = data.lines.some(
    line => line.mode === "quantity" && rows[line.id]?.length
  );
  const save = trpc.foreignPurchases.saveAllocations.useMutation({
    onSuccess: async () => {
      await utils.foreignPurchases.order.invalidate({ orderId: data.order.id });
      toast.success("Reparto de la orden guardado");
    },
  });
  const editable =
    data.capabilities.prepare &&
    !data.receipts.some(completedReceipt) &&
    data.order.status !== "anulada";
  const projects = new Map(data.projects.map(p => [p.id, p.name]));
  function update(id: number, next: Split[]) {
    setError("");
    setRows(prev => ({ ...prev, [id]: next }));
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const allocations = [];
    for (const line of data.lines) {
      const lineRows = rows[line.id] ?? [];
      if (!lineRows.length) continue;
      const total = lineRows.reduce((a, r) => a + Number(r.value), 0);
      const expected = line.mode === "percentage" ? 100 : Number(line.quantity);
      if (
        !lineRows.length ||
        lineRows.some(
          r =>
            !Number(r.projectId) ||
            !Number.isFinite(Number(r.value)) ||
            Number(r.value) <= 0
        ) ||
        new Set(lineRows.map(r => r.projectId)).size !== lineRows.length
      ) {
        setError(
          "Seleccione proyectos distintos e ingrese un valor positivo en " +
            line.itemName +
            "."
        );
        return;
      }
      if (Math.abs(total - expected) > 0.0000001) {
        setError(
          "El reparto de " +
            line.itemName +
            " debe sumar " +
            numberValue(expected) +
            (line.mode === "percentage" ? " %." : " " + (line.unit ?? "") + ".")
        );
        return;
      }
      for (const row of lineRows)
        allocations.push({
          orderItemId: line.id,
          projectId: Number(row.projectId),
          value: row.value,
        });
    }
    try {
      await save.mutateAsync({
        orderId: data.order.id,
        warehouseId: materials ? Number(warehouse) : null,
        allocations,
      });
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Revise el reparto y vuelva a intentar."
      );
    }
  }
  return (
    <Contents title="Reparto por proyecto">
      {!data.lines.length ? (
        <p className="text-sm text-muted-foreground">
          Esta orden no tiene materiales o servicios que repartir.
        </p>
      ) : !editable && !saved.length ? (
        <p className="text-sm text-muted-foreground">
          Esta orden no tiene reparto registrado.
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {materials && (
            <Field label="Bodega virtual de esta orden">
              <select
                className={selectClass}
                required
                disabled={!editable || save.isPending}
                value={warehouse}
                onChange={e => setWarehouse(e.target.value)}
              >
                <option value="">
                  Designe una bodega compartida para esta orden
                </option>
                {data.warehouses.map(w => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {materials && editable && data.warehouses.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Se necesita una bodega compartida activa para repartir materiales.
            </p>
          )}
          {data.lines.map(line => (
            <fieldset
              key={line.id}
              className="min-w-0 space-y-3 rounded-lg border p-3"
              disabled={!editable || save.isPending}
            >
              <legend className="max-w-full px-1 text-sm font-semibold">
                {line.itemName}
              </legend>
              {editable && (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={!!rows[line.id]?.length}
                    onChange={e =>
                      update(
                        line.id,
                        e.target.checked
                          ? [
                              {
                                key: 0,
                                projectId: String(data.order.projectId),
                                value:
                                  line.mode === "percentage"
                                    ? "100"
                                    : String(Number(line.quantity)),
                              },
                            ]
                          : []
                      )
                    }
                  />
                  Repartir esta línea por proyecto
                </label>
              )}
              <p className="text-xs text-muted-foreground">
                {line.mode === "percentage"
                  ? "Distribuir el 100 % del servicio"
                  : "Cantidad de la orden · " +
                    numberValue(line.quantity) +
                    " " +
                    (line.unit ?? "")}
              </p>
              {(editable
                ? (rows[line.id] ?? [])
                : (rows[line.id]?.filter(r =>
                    saved.some(
                      a =>
                        a.orderItemId === line.id &&
                        String(a.projectId) === r.projectId
                    )
                  ) ?? [])
              ).map((row, index) => {
                const list = rows[line.id];
                return (
                  <div
                    key={row.key}
                    className="grid grid-cols-[minmax(0,1fr)_6rem_auto] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_auto]"
                  >
                    <Field label="Proyecto">
                      <select
                        className={selectClass}
                        value={row.projectId}
                        required
                        onChange={event =>
                          update(
                            line.id,
                            list.map((r, i) =>
                              i === index
                                ? { ...r, projectId: event.target.value }
                                : r
                            )
                          )
                        }
                      >
                        <option value="">Seleccione</option>
                        {row.projectId &&
                          !projects.has(Number(row.projectId)) && (
                            <option value={row.projectId}>
                              Proyecto {row.projectId}
                            </option>
                          )}
                        {data.projects.map(p => (
                          <option
                            key={p.id}
                            value={p.id}
                            disabled={list.some(
                              (other, i) =>
                                i !== index && other.projectId === String(p.id)
                            )}
                          >
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field
                      label={
                        line.mode === "percentage" ? "Porcentaje" : "Cantidad"
                      }
                    >
                      <Input
                        type="number"
                        step={line.mode === "percentage" ? "0.0001" : "0.01"}
                        min={line.mode === "percentage" ? "0.0001" : "0.01"}
                        required
                        value={row.value}
                        onChange={event =>
                          update(
                            line.id,
                            list.map((r, i) =>
                              i === index
                                ? { ...r, value: event.target.value }
                                : r
                            )
                          )
                        }
                      />
                    </Field>
                    {editable && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={"Quitar proyecto de " + line.itemName}
                        disabled={list.length === 1}
                        onClick={() =>
                          update(
                            line.id,
                            list.filter((_, i) => i !== index)
                          )
                        }
                      >
                        <Trash2 />
                      </Button>
                    )}
                  </div>
                );
              })}
              {editable &&
                !!rows[line.id]?.length &&
                rows[line.id].length < data.projects.length && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const list = rows[line.id];
                      update(line.id, [
                        ...list,
                        {
                          key: Math.max(...list.map(r => r.key), 0) + 1,
                          projectId: "",
                          value: "",
                        },
                      ]);
                    }}
                  >
                    <Plus />
                    Agregar proyecto
                  </Button>
                )}
            </fieldset>
          ))}
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          {editable && (
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? "Guardando…" : "Guardar reparto"}
            </Button>
          )}
        </form>
      )}
    </Contents>
  );
}

function Transit({ data }: { data: OrderDetail }) {
  const utils = trpc.useUtils();
  const t = data.transit;
  const [reference, setReference] = useState(t?.reference ?? "");
  const [date, setDate] = useState(
    t?.documentDate?.toString().slice(0, 10) ?? ""
  );
  const [rate, setRate] = useState(
    String(t?.exchangeRate ?? (data.order.currency === "USD" ? "" : "1"))
  );
  const save = trpc.foreignPurchases.saveTransit.useMutation({
    onSuccess: async () => {
      await utils.foreignPurchases.order.invalidate({ orderId: data.order.id });
      toast.success("Documento de tránsito guardado");
    },
  });
  const editable =
    data.capabilities.prepare &&
    !data.receipts.some(completedReceipt) &&
    ["emitida", "enviada"].includes(data.order.status);
  if (!editable && !t) return null;
  return (
    <Contents title="Documento del proveedor en tránsito">
      <p className="text-sm text-muted-foreground">
        Registre la referencia y tasa del documento previo a la recepción. La
        factura fiscal sigue su flujo desde Recepciones.
      </p>
      <form
        onSubmit={e => {
          e.preventDefault();
          save.mutate({
            orderId: data.order.id,
            reference: reference.trim(),
            documentDate: date,
            exchangeRate: rate,
          });
        }}
        className="space-y-3"
      >
        <fieldset
          className="grid items-end gap-3 sm:grid-cols-3"
          disabled={!editable || save.isPending}
        >
          <Field label="Número del documento">
            <Input
              value={reference}
              required
              maxLength={100}
              onChange={e => setReference(e.target.value)}
            />
          </Field>
          <Field label="Fecha del documento">
            <Input
              type="date"
              value={date}
              required
              onChange={e => setDate(e.target.value)}
            />
          </Field>
          <Field label={"Tasa en HNL por " + (data.order.currency ?? "unidad")}>
            <Input
              type="number"
              step="0.00000001"
              min="0.00000001"
              readOnly={data.order.currency === "HNL"}
              value={rate}
              required
              onChange={e => setRate(e.target.value)}
            />
          </Field>
        </fieldset>
        {save.error && (
          <p role="alert" className="text-sm text-destructive">
            {save.error.message}
          </p>
        )}
        {editable && (
          <Button type="submit" variant="outline" disabled={save.isPending}>
            {save.isPending ? "Guardando…" : "Guardar documento"}
          </Button>
        )}
      </form>
    </Contents>
  );
}

function ServiceDistributionLink({
  rows,
}: {
  rows: OrderDetail["serviceAllocations"];
}) {
  const invoices = new Map(
    rows.map(r => [r.invoiceId, r.invoiceNumber ?? String(r.invoiceId)])
  );
  const [selected, setSelected] = useState(rows[0].invoiceId);
  const id = invoices.has(selected) ? selected : rows[0].invoiceId;
  const review = trpc.virtualConsumption.availability.useQuery(
    { id },
    { staleTime: 30000 }
  );
  return (
    <div className="mt-3 space-y-2 border-t pt-3">
      {invoices.size > 1 && (
        <Field label="Factura para consultar el consumo">
          <select
            className={selectClass}
            value={id}
            onChange={e => setSelected(Number(e.target.value))}
          >
            {Array.from(invoices, ([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      )}
      {review.isLoading ? (
        <p className="text-sm" role="status">
          Consultando la distribución de Costos…
        </p>
      ) : review.error ? (
        <LoadError message={review.error.message} retry={review.refetch} />
      ) : review.data?.available ? (
        <Button asChild variant="outline" size="sm">
          <Link href={base + "?facturaConsumo=" + id}>
            {review.data.reviewStatus === "approved"
              ? "Ver distribución aprobada por Costos"
              : "Ver distribución en revisión de Costos"}
          </Link>
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">
          Esta factura no tiene una revisión de consumo disponible para su
          usuario.
        </p>
      )}
    </div>
  );
}

export function ForeignOrder({ id }: { id: number }) {
  const { user } = useAuth();
  const q = trpc.foreignPurchases.order.useQuery({ orderId: id });
  if (q.isLoading) return <p role="status">Cargando orden de compra…</p>;
  if (!q.data || q.error)
    return (
      <div className="space-y-3">
        <Back />
        <LoadError
          message={q.error?.message ?? "No se encontró la orden."}
          retry={q.refetch}
        />
      </div>
    );
  const d = q.data;
  const material =
    d.order.purchaseType === "extranjera" &&
    d.lines.some(line => line.mode === "quantity");
  const canReceive =
    user?.role === "admin" ||
    [
      "jefe_bodega_central",
      "administracion_central",
      "administrador_proyecto",
      "bodeguero_proyecto",
    ].includes(user?.buildreqRole ?? "");
  return (
    <div className="space-y-5">
      <Back />
      <header>
        <h1 className="text-2xl font-bold">{d.order.orderNumber}</h1>
        <p className="text-sm text-muted-foreground">
          {d.order.purchaseType === "extranjera"
            ? "Compra extranjera"
            : "Servicios por proyecto"}{" "}
          · {d.order.currency}
        </p>
      </header>
      <Distribution data={d} />
      {material && <Transit data={d} />}
      {!!d.serviceAllocations.length && (
        <Contents title="Servicios facturados por proyecto">
          <p className="text-sm text-muted-foreground">
            Reparto inicial facturado según la orden. Consulte el reparto por
            consumo en la revisión de Costos de cada factura.
          </p>
          <ul className="divide-y">
            {d.serviceAllocations.map(a => (
              <li
                key={a.invoiceItemId + "-" + a.projectId}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
              >
                <span>
                  <strong>{a.itemName}</strong> · Factura{" "}
                  {a.invoiceNumber ?? "#" + a.invoiceId}
                  <span className="block text-muted-foreground">
                    {d.projects.find(p => p.id === a.projectId)?.name ??
                      "Proyecto " + a.projectId}{" "}
                    · {numberValue(a.percentage)} %
                  </span>
                </span>
                <span>
                  {a.currency ?? d.order.currency}{" "}
                  {Number(a.subtotal).toLocaleString("es-HN", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
              </li>
            ))}
          </ul>
          <ServiceDistributionLink rows={d.serviceAllocations} />
        </Contents>
      )}
      <Contents title="Recepciones y nacionalizaciones">
        <div className="flex flex-wrap gap-2">
          {canReceive &&
            ["emitida", "enviada", "parcialmente_recibida"].includes(
              d.order.status
            ) && (
              <Button asChild variant="outline" size="sm">
                <Link href={"/recepciones?ordenExtranjera=" + id}>
                  {d.receipts.some(r => r.status === "borrador")
                    ? "Continuar recepción"
                    : "Registrar recepción"}
                </Link>
              </Button>
            )}
          {material &&
            !!d.warehouseId &&
            d.capabilities.prepare &&
            d.receipts.some(
              r =>
                completedReceipt(r) &&
                !r.shipmentId &&
                ["borrador", "revisada", "rechazada"].includes(
                  r.invoiceStatus ?? ""
                )
            ) && (
              <Button asChild size="sm">
                <Link href={base + "?nuevo=1&origen=" + id}>
                  Preparar nacionalización
                </Link>
              </Button>
            )}
        </div>
        {!d.receipts.length && (
          <p className="text-sm text-muted-foreground">
            Aún no hay recepciones en esta orden.
          </p>
        )}
        <ul className="divide-y">
          {d.receipts.map(r => (
            <li
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
            >
              {user?.buildreqRole !== "financiero" ? (
                <Link
                  className="font-medium underline underline-offset-2"
                  href={"/recepciones?ver=" + r.id}
                >
                  {r.receiptNumber}
                </Link>
              ) : (
                <span>{r.receiptNumber}</span>
              )}
              <span>
                {r.invoiceId ? "Factura registrada" : "Sin factura vinculada"}
              </span>
            </li>
          ))}
        </ul>
        {d.shipments.map(s => (
          <div
            key={s.id}
            className="flex flex-wrap items-center justify-between gap-2 border-t pt-2"
          >
            <Link
              className="font-medium underline underline-offset-2"
              href={base + "?embarque=" + s.id}
            >
              {s.reference}
            </Link>
            <ShipmentStatus value={s.status} />
          </div>
        ))}
      </Contents>
    </div>
  );
}
