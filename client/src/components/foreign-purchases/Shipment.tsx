import { useState } from "react";
import { Link, useLocation } from "wouter";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  shipmentInput,
  decimalUnits,
  netChargeHnl,
} from "@shared/foreign-purchases";
import {
  formatExchangeRate,
  SUPPLIER_INVOICE_REQUIRED,
} from "@shared/foreign-shipment-invoices";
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
import { DistributionList } from "./ConsumptionEditor";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import {
  Back,
  base,
  Contents,
  Field,
  LoadError,
  money,
  numberValue,
  selectClass,
  type Access,
  type ReceiptOption,
  type Shipment,
} from "./common";

type ChargeDraft = {
  key: number;
  tagId: string;
  document: string;
  amount: string;
  recoverableTax: string;
  orderId: string;
};
type InvoiceDraft = {
  receiptId: number;
  reference: string;
  documentDate: string;
  exchangeRate: string;
};
function receiptDistribution(line: Shipment["lines"][number]) {
  return {
    mode: "quantity" as const,
    allocations: line.allocations.map(a => ({
      projectId: a.projectId,
      value: a.quantity,
      totalHnl: a.totalHnl,
    })),
  };
}
function ProjectTotals({ s }: { s: Shipment }) {
  const totals = new Map<number, bigint>();
  for (const line of s.lines)
    for (const a of line.allocations)
      totals.set(
        a.projectId,
        (totals.get(a.projectId) ?? BigInt(0)) + decimalUnits(a.totalHnl, 2)
      );
  return (
    <div className="space-y-1 text-sm">
      <p className="font-semibold">Importe por proyecto</p>
      <dl className="divide-y rounded-md border px-2">
        {Array.from(totals, ([id, cents]) => {
          const digits = cents.toString().padStart(3, "0");
          return (
            <div key={id} className="flex justify-between gap-3 py-1.5">
              <dt>
                {s.projects.find(p => p.id === id)?.name ?? "Proyecto " + id}
              </dt>
              <dd>{money(digits.slice(0, -2) + "." + digits.slice(-2))}</dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}
function InvoiceDetails({ s }: { s: Shipment }) {
  const { invoices } = s;
  return (
    <Contents title="Facturas del embarque">
      {s.legacyInvoices ? (
        <>
          <p className="text-sm text-muted-foreground">
            Este embarque se calculó antes de registrar las facturas del
            proveedor por separado. Se muestran las tasas con las que se
            calculó.
          </p>
          <ul className="space-y-1 text-sm">
            {s.rates.map(r => (
              <li key={r.receiptId}>
                {r.receiptNumber} · tasa {formatExchangeRate(r.exchangeRate)}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm [&_th]:p-2 [&_td]:p-2">
            <caption className="mb-2 text-left font-semibold">
              Facturas del proveedor
            </caption>
            <thead>
              <tr>
                {[
                  "Factura",
                  "Orden y recepción",
                  "Fecha",
                  "Monto",
                  "Tasa",
                  "En L",
                ].map(label => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {invoices.supplier.map(i => (
                <tr key={i.receiptId} className="border-t">
                  <td>{i.reference}</td>
                  <td>
                    {i.orderNumber} · {i.receiptNumber}
                  </td>
                  <td>{i.documentDate.split("-").reverse().join("/")}</td>
                  <td>
                    {i.currency} {money(i.amountCurrency).slice(2)}
                  </td>
                  <td>{formatExchangeRate(i.exchangeRate)}</td>
                  <td>{money(i.amountHnl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm [&_th]:p-2 [&_td]:p-2">
          <caption className="mb-2 text-left font-semibold">
            Facturas de gastos
          </caption>
          <thead>
            <tr>
              {[
                "Documento",
                "Etiqueta",
                "Aplica a",
                "Bruto L",
                "ISV recuperable",
                "Al costo",
              ].map(label => (
                <th key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {invoices.charges.map((c, index) => (
              <tr key={index} className="border-t">
                <td>{c.document}</td>
                <td>{c.tagName}</td>
                <td>{c.orderNumber ?? "Todo el embarque"}</td>
                <td>{money(c.amount)}</td>
                <td>{money(c.recoverableTax)}</td>
                <td>{money(c.costHnl)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="space-y-2 border-t pt-3 text-sm">
        <div className="flex justify-between">
          <dt>Mercancía</dt>
          <dd>{money(invoices.totals.merchandiseHnl)}</dd>
        </div>
        <div className="flex justify-between">
          <dt>Gastos al costo</dt>
          <dd>{money(invoices.totals.chargesHnl)}</dd>
        </div>
        <div className="flex justify-between font-bold">
          <dt>Costo nacionalizado</dt>
          <dd>{money(invoices.totals.totalHnl)}</dd>
        </div>
      </dl>
    </Contents>
  );
}
type Action = "submit" | "return" | "post";
const actions: Record<Action, { label: string; description: string }> = {
  submit: {
    label: "Enviar a Contabilidad",
    description:
      "Contabilidad recibirá las facturas y el costo calculado para contabilizar el embarque.",
  },
  return: {
    label: "Devolver a borrador",
    description:
      "Compras podrá corregir el embarque y enviarlo nuevamente a Contabilidad.",
  },
  post: {
    label: "Contabilizar nacionalización",
    description:
      "Se registrarán los costos verificados y se cerrará esta nacionalización.",
  },
};
function newCharge(key: number): ChargeDraft {
  return {
    key,
    tagId: "",
    document: "",
    amount: "",
    recoverableTax: "0.00",
    orderId: "",
  };
}

function ReceiptPicker({
  selected,
  change,
  startingOrder,
  invoiceFor,
  updateInvoice,
}: {
  selected: ReceiptOption[];
  change: (rows: ReceiptOption[]) => void;
  startingOrder?: number;
  invoiceFor: (r: ReceiptOption) => InvoiceDraft;
  updateInvoice: (r: ReceiptOption, patch: Partial<InvoiceDraft>) => void;
}) {
  const [search, setSearch] = useState("");
  const [orderId, setOrderId] = useState(startingOrder);
  const term = useDebouncedValue(search).trim();
  const q = trpc.foreignPurchases.eligibleReceipts.useQuery({
    search: term || undefined,
    orderId,
  });
  const choices = q.data?.filter(r => !selected.some(s => s.id === r.id));
  return (
    <div className="space-y-3">
      <ul className="divide-y">
        {selected.map(r => (
          <li key={r.id} className="space-y-3 py-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="break-words">
                <strong>{r.receiptNumber}</strong> · {r.orderNumber}
              </span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={"Retirar " + r.receiptNumber + " del embarque"}
                onClick={() => change(selected.filter(s => s.id !== r.id))}
              >
                <Trash2 />
              </Button>
            </div>
            <fieldset className="rounded-md border p-3">
              <legend className="px-1 font-semibold">
                Factura del proveedor
              </legend>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <label htmlFor={"invoice-reference-" + r.id}>
                    Número de factura
                  </label>
                  <Input
                    id={"invoice-reference-" + r.id}
                    maxLength={100}
                    value={invoiceFor(r).reference}
                    onChange={e =>
                      updateInvoice(r, { reference: e.target.value })
                    }
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor={"invoice-date-" + r.id}>
                    Fecha del documento
                  </label>
                  <Input
                    id={"invoice-date-" + r.id}
                    type="date"
                    value={invoiceFor(r).documentDate}
                    onChange={e =>
                      updateInvoice(r, { documentDate: e.target.value })
                    }
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor={"invoice-rate-" + r.id}>
                    Tasa en HNL por USD
                  </label>
                  <Input
                    id={"invoice-rate-" + r.id}
                    inputMode="decimal"
                    disabled={r.currency === "HNL"}
                    value={
                      r.currency === "HNL"
                        ? formatExchangeRate("1")
                        : invoiceFor(r).exchangeRate
                    }
                    onChange={e =>
                      updateInvoice(r, { exchangeRate: e.target.value })
                    }
                  />
                </div>
              </div>
            </fieldset>
          </li>
        ))}
      </ul>
      <Field label="Buscar recepción disponible">
        <Input
          type="search"
          value={search}
          placeholder="Número de recepción u orden"
          onChange={e => setSearch(e.target.value)}
        />
      </Field>
      {orderId && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setOrderId(undefined)}
        >
          Buscar en otras órdenes
        </Button>
      )}
      {q.isLoading && (
        <p className="text-sm" role="status">
          Buscando recepciones…
        </p>
      )}
      {q.error && <LoadError message={q.error.message} retry={q.refetch} />}
      {q.data?.length === 100 && (
        <p className="text-xs text-muted-foreground">
          Se muestran hasta 100 recepciones. Escriba un número de orden o
          recepción para acotar la búsqueda.
        </p>
      )}
      {choices?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No hay otras recepciones elegibles con estos filtros.
        </p>
      )}
      {!!choices?.length && (
        <div className="max-h-52 overflow-y-auto rounded-md border">
          <ul className="divide-y">
            {choices.map(r => (
              <li key={r.id}>
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline"
                  onClick={() => change([...selected, r])}
                >
                  <span>
                    {r.receiptNumber} · {r.orderNumber}
                  </span>
                  <Plus className="size-4 shrink-0" />
                  <span className="sr-only">Añadir al embarque</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ShipmentForm({
  saved,
  orderId,
  done,
  access,
}: {
  saved?: Shipment;
  orderId?: number;
  done: () => void;
  access: Access;
}) {
  const [, navigate] = useLocation();
  const utils = trpc.useUtils();
  const [revision] = useState(saved?.revision);
  const [reference, setReference] = useState(saved?.reference ?? "");
  const [invoices, setInvoices] = useState<Record<number, InvoiceDraft>>(() =>
    Object.fromEntries(
      (saved?.receiptInvoices ?? []).map(i => [
        i.receiptId,
        { ...i, exchangeRate: formatExchangeRate(i.exchangeRate) },
      ])
    )
  );
  const invoiceFor = (r: ReceiptOption): InvoiceDraft =>
    invoices[r.id] ?? {
      receiptId: r.id,
      reference: r.suggestedReference,
      documentDate: r.suggestedDocumentDate ?? "",
      exchangeRate:
        r.currency === "HNL"
          ? formatExchangeRate("1")
          : r.suggestedExchangeRate
            ? formatExchangeRate(r.suggestedExchangeRate)
            : "",
    };
  const updateInvoice = (r: ReceiptOption, patch: Partial<InvoiceDraft>) =>
    setInvoices(prev => ({ ...prev, [r.id]: { ...invoiceFor(r), ...patch } }));
  const [receipts, setReceipts] = useState<ReceiptOption[]>(
    saved?.receipts ?? []
  );
  const [charges, setCharges] = useState<ChargeDraft[]>(
    () =>
      saved?.charges.map((c, i) => ({
        key: i,
        tagId: String(c.tagId),
        document: c.document,
        amount: c.amount,
        recoverableTax: c.recoverableTax,
        orderId: c.orderId ? String(c.orderId) : "",
      })) ?? []
  );
  const [error, setError] = useState("");
  const tags = trpc.foreignPurchases.tags.useQuery();
  const save = trpc.foreignPurchases.saveShipment.useMutation();
  const orders = new Map(receipts.map(r => [r.orderId, r.orderNumber]));
  function update(row: ChargeDraft, patch: Partial<ChargeDraft>) {
    setCharges(prev =>
      prev.map(c => (c.key === row.key ? { ...c, ...patch } : c))
    );
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!receipts.length || !reference.trim()) {
      setError("Indique la referencia y al menos una recepción.");
      return;
    }
    const invoiceInput = shipmentInput.shape.invoices.safeParse(
      receipts.map(r => ({
        ...invoiceFor(r),
        exchangeRate: r.currency === "HNL" ? "1" : invoiceFor(r).exchangeRate,
      }))
    );
    if (!invoiceInput.success) {
      setError(SUPPLIER_INVOICE_REQUIRED);
      return;
    }
    for (const c of charges) {
      let validAmount = false;
      try {
        validAmount = decimalUnits(c.amount, 2) > BigInt(0);
        netChargeHnl(c);
      } catch {
        validAmount = false;
      }
      if (!c.tagId || !c.document.trim() || !validAmount) {
        setError(
          "Revise cada cargo. Indique etiqueta, documento y monto bruto positivo. El ISV recuperable debe estar entre cero y el monto bruto."
        );
        return;
      }
      if (c.orderId && !orders.has(Number(c.orderId))) {
        setError(
          "Hay un cargo asociado a una orden que se retiró. Elija otra orden o aplíquelo a todo el embarque."
        );
        return;
      }
    }
    setError("");
    try {
      const result = await save.mutateAsync({
        id: saved?.id,
        revision,
        reference: reference.trim(),
        invoices: invoiceInput.data,
        receiptIds: receipts.map(r => r.id),
        charges: charges.map(c => ({
          tagId: Number(c.tagId),
          document: c.document.trim(),
          amount: c.amount,
          recoverableTax: c.recoverableTax || "0",
          orderId: c.orderId ? Number(c.orderId) : null,
        })),
      });
      await Promise.all([
        utils.foreignPurchases.shipment.invalidate({ id: result.id }),
        utils.foreignPurchases.list.invalidate(),
        utils.foreignPurchases.eligibleReceipts.invalidate(),
        utils.foreignPurchases.order.invalidate(),
      ]);
      toast.success("Borrador de nacionalización guardado");
      if (saved) done();
      else navigate(base + "?embarque=" + result.id);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "No se pudo guardar el borrador."
      );
    }
  }
  return (
    <form className="space-y-4" onSubmit={submit}>
      <fieldset disabled={save.isPending} className="min-w-0 space-y-4">
        <Contents title="Datos del embarque">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Referencia del embarque">
              <Input
                required
                maxLength={120}
                value={reference}
                onChange={e => setReference(e.target.value)}
              />
            </Field>
          </div>
        </Contents>
        <Contents title="Recepciones del embarque">
          <ReceiptPicker
            selected={receipts}
            change={setReceipts}
            startingOrder={orderId}
            invoiceFor={invoiceFor}
            updateInvoice={updateInvoice}
          />
        </Contents>
        <Contents title="Gastos de nacionalización">
          <p className="text-sm text-muted-foreground">
            Ingrese los gastos en lempiras. El ISV recuperable se descuenta del
            monto bruto antes de repartir el costo entre los proyectos.
          </p>
          {tags.error && (
            <LoadError message={tags.error.message} retry={tags.refetch} />
          )}
          {!tags.isLoading &&
            !tags.error &&
            !tags.data?.some(t => t.active) && (
              <p className="text-sm text-muted-foreground">
                {access.createTags ? (
                  <>
                    Para registrar gastos, cree una etiqueta en el{" "}
                    <Link
                      className="underline"
                      href={base + "?etiquetas=1"}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      catálogo de cargos
                    </Link>
                    .
                  </>
                ) : (
                  "Se necesita una etiqueta activa para agregar gastos."
                )}
              </p>
            )}
          {charges.map((c, i) => (
            <fieldset
              key={c.key}
              className="min-w-0 space-y-3 rounded-md border p-3"
            >
              <legend className="px-1 text-sm font-semibold">
                Cargo {i + 1}
              </legend>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <Field label="Etiqueta">
                  <select
                    className={selectClass}
                    required
                    value={c.tagId}
                    onChange={e => update(c, { tagId: e.target.value })}
                  >
                    <option value="">Seleccione</option>
                    {tags.data
                      ?.filter(t => t.active || String(t.id) === c.tagId)
                      .map(t => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                          {t.active ? "" : " (inactiva)"}
                        </option>
                      ))}
                  </select>
                </Field>
                <Field label="Documento de soporte">
                  <Input
                    required
                    maxLength={120}
                    value={c.document}
                    onChange={e => update(c, { document: e.target.value })}
                  />
                </Field>
                <Field label="Aplicación">
                  <select
                    className={selectClass}
                    value={c.orderId}
                    onChange={e => update(c, { orderId: e.target.value })}
                  >
                    <option value="">Todo el embarque</option>
                    {Array.from(orders, ([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                    {c.orderId && !orders.has(Number(c.orderId)) && (
                      <option value={c.orderId}>
                        Orden retirada · elija otro destino
                      </option>
                    )}
                  </select>
                </Field>
                <Field label="Monto bruto en L">
                  <Input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={c.amount}
                    onChange={e => update(c, { amount: e.target.value })}
                  />
                </Field>
                <Field label="ISV recuperable en L">
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    max={c.amount || undefined}
                    required
                    value={c.recoverableTax}
                    onChange={e =>
                      update(c, { recoverableTax: e.target.value })
                    }
                  />
                </Field>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  setCharges(prev => prev.filter(v => v.key !== c.key))
                }
              >
                <Trash2 />
                Quitar cargo
              </Button>
            </fieldset>
          ))}
          <Button
            size="sm"
            variant="outline"
            type="button"
            disabled={!tags.data?.some(t => t.active)}
            onClick={() =>
              setCharges(prev => [
                ...prev,
                newCharge(Math.max(-1, ...prev.map(c => c.key)) + 1),
              ])
            }
          >
            <Plus />
            Agregar gasto
          </Button>
        </Contents>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? "Guardando…" : "Guardar y calcular reparto"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={done}
          disabled={save.isPending}
        >
          Cancelar
        </Button>
      </div>
    </form>
  );
}

function CostDetails({ s }: { s: Shipment }) {
  const projectNames = new Map(s.projects.map(p => [p.id, p.name]));
  const rates = new Map(
    s.invoices.supplier.map(rate => [rate.receiptId, rate])
  );
  return (
    <>
      {s.invoiceRegistrationRequired ? (
        <p role="alert">{SUPPLIER_INVOICE_REQUIRED}</p>
      ) : (
        <>
          <InvoiceDetails s={s} />
          <Contents title="Costo nacionalizado">
            <dl className="grid gap-3 sm:grid-cols-3">
              {[
                ["Mercancía", s.totals.baseHnl],
                ["Cargos de nacionalización", s.totals.chargesHnl],
                ["Costo total", s.totals.totalHnl],
              ].map(([title, amount]) => (
                <div key={title} className="rounded-md bg-muted p-3">
                  <dt className="text-xs text-muted-foreground">{title}</dt>
                  <dd className="font-semibold tabular-nums">
                    {money(amount)}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="space-y-2">
              {s.lines.map(line => (
                <details
                  key={line.lineId}
                  className="rounded-md border p-3 text-sm"
                >
                  <summary className="cursor-pointer font-medium">
                    {line.itemName} · {numberValue(line.quantity)} unidades ·{" "}
                    {money(line.totalHnl)}
                  </summary>
                  <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
                    {[
                      ["Base", money(line.baseHnl)],
                      ["Gastos", money(line.chargesHnl)],
                      ["Costo unitario", money(line.unitCostHnl, true)],
                    ].map(([title, value]) => (
                      <div key={title}>
                        <dt className="text-xs text-muted-foreground">
                          {title}
                        </dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                  <h3 className="mt-3 border-t pt-2 font-medium">
                    Costo por proyecto
                  </h3>
                  <DistributionList
                    distribution={receiptDistribution(line)}
                    names={projectNames}
                  />
                  <details className="mt-1 text-muted-foreground">
                    <summary className="cursor-pointer">
                      Cantidades de la recepción
                    </summary>
                    <ul className="mt-1 space-y-1">
                      {line.allocations.map(a => (
                        <li key={a.projectId}>
                          {projectNames.get(a.projectId) ??
                            "Proyecto " + a.projectId}{" "}
                          · {numberValue(a.quantity)} unidades
                        </li>
                      ))}
                    </ul>
                  </details>
                </details>
              ))}
            </div>
          </Contents>
        </>
      )}
      <Contents title="Recepciones y cargos">
        <ul className="flex flex-wrap gap-2">
          {s.receipts.map(r => (
            <li key={r.id} className="rounded-md border px-2 py-1 text-sm">
              <Link
                className="underline underline-offset-2"
                href={base + "?orden=" + r.orderId}
              >
                {r.orderNumber}
              </Link>{" "}
              · {r.receiptNumber}
              {rates.has(r.id) && (
                <span className="block text-muted-foreground">
                  Factura {rates.get(r.id)?.reference} · tasa{" "}
                  {formatExchangeRate(rates.get(r.id)!.exchangeRate)}
                </span>
              )}
            </li>
          ))}
        </ul>
        {s.charges.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Este embarque no tiene gastos adicionales.
          </p>
        )}
        <ul className="divide-y">
          {s.charges.map((c, i) => (
            <li key={i} className="space-y-1 py-2 text-sm">
              <strong>{c.tagName}</strong> · {c.document}
              <p className="text-muted-foreground">
                Bruto {money(c.amount)} · ISV recuperable{" "}
                {money(c.recoverableTax)} ·{" "}
                {c.orderId
                  ? s.receipts.find(r => r.orderId === c.orderId)?.orderNumber
                  : "Todo el embarque"}
              </p>
            </li>
          ))}
        </ul>
      </Contents>
      <Contents title="Historial">
        <ol className="divide-y">
          {s.events.map(ev => (
            <li key={ev.revision} className="py-2 text-sm">
              <strong>
                {{
                  create: "Borrador creado",
                  edit: "Borrador actualizado",
                  redistribute: "Distribución por consumo modificada",
                  submit:
                    ev.revision <
                    (s.events.find(e => e.action === "approve")?.revision ?? 0)
                      ? "Enviada a Costos"
                      : "Enviado a Contabilidad",
                  approve: "Aprobada por Costos",
                  post: "Contabilizada",
                  return: "Devuelta a borrador",
                }[ev.action] ?? ev.action}
              </strong>{" "}
              · {new Date(ev.createdAt).toLocaleString("es-HN")}
              {ev.actorName && <span> · {ev.actorName}</span>}
              {ev.note && <p className="mt-1 whitespace-pre-wrap">{ev.note}</p>}
              {!!ev.changes?.length && (
                <details className="mt-2 rounded-md border p-2">
                  <summary className="cursor-pointer font-medium">
                    Ver distribución anterior y nueva
                  </summary>
                  {ev.changes.map(change => (
                    <div key={change.lineId} className="mt-3 space-y-2">
                      <h3 className="font-medium">
                        {change.itemName} · Línea {change.lineId}
                      </h3>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <p className="text-xs font-semibold text-muted-foreground">
                            Anterior
                          </p>
                          <DistributionList
                            distribution={change.before}
                            names={projectNames}
                          />
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-muted-foreground">
                            Nueva
                          </p>
                          <DistributionList
                            distribution={change.after}
                            names={projectNames}
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </details>
              )}
            </li>
          ))}
        </ol>
      </Contents>
    </>
  );
}

function StateActions({
  s,
  onEdit,
  onComplete,
}: {
  s: Shipment;
  onEdit?: () => void;
  onComplete?: () => void;
}) {
  const [action, setAction] = useState<Action | null>(null);
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [actionRevision, setActionRevision] = useState(s.revision);
  const stale = actionRevision !== s.revision;
  const utils = trpc.useUtils();
  const mutation = trpc.foreignPurchases.transition.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.foreignPurchases.shipment.invalidate({ id: s.id }),
        utils.foreignPurchases.list.invalidate(),
        utils.foreignPurchases.pendingAccounting.invalidate(),
        utils.foreignPurchases.order.invalidate(),
      ]);
      setAction(null);
      setNote("");
      toast.success("Estado de la nacionalización actualizado");
      onComplete?.();
    },
    onError: error => {
      if (error.data?.code === "CONFLICT") {
        void utils.foreignPurchases.shipment.invalidate({ id: s.id });
        void utils.foreignPurchases.pendingAccounting.invalidate();
      }
    },
  });
  const choices: Action[] = [];
  if (s.status === "draft" && s.capabilities.prepare) choices.push("submit");
  if (s.status === "review" && (s.capabilities.prepare || s.capabilities.post))
    choices.push("return");
  if (s.status === "approved" && s.capabilities.post)
    choices.push("post", "return");
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {onEdit && s.status === "draft" && s.capabilities.prepare && (
          <Button variant="outline" onClick={onEdit}>
            Editar borrador
          </Button>
        )}
        {choices.map(a => (
          <Button
            key={a}
            disabled={a === "submit" && s.invoiceRegistrationRequired}
            variant={a === "return" ? "outline" : "default"}
            onClick={() => {
              setAction(a);
              setActionRevision(s.revision);
              setNote("");
              setConfirmed(false);
              mutation.reset();
            }}
          >
            {actions[a].label}
          </Button>
        ))}
      </div>
      <Dialog
        open={!!action}
        onOpenChange={open => {
          if (!open && !mutation.isPending) setAction(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          {action && (
            <form
              className="space-y-4"
              onSubmit={e => {
                e.preventDefault();
                if (stale || (action === "post" && !confirmed)) return;
                mutation.mutate({
                  id: s.id,
                  revision: actionRevision,
                  action,
                  note: note.trim(),
                  confirmAmounts: action === "post" && confirmed,
                });
              }}
            >
              <DialogHeader>
                <DialogTitle>{actions[action].label}</DialogTitle>
                <DialogDescription>
                  {s.reference}
                  {!s.invoiceRegistrationRequired && (
                    <> · {money(s.totals.totalHnl)}</>
                  )}
                  . {actions[action].description}
                </DialogDescription>
              </DialogHeader>
              {action === "post" && (
                <div className="max-h-[38vh] space-y-3 overflow-y-auto rounded-md border p-3 text-sm">
                  <p className="font-semibold">
                    Importes del embarque que se contabilizarán
                  </p>
                  <div className="grid gap-1">
                    {s.legacyInvoices &&
                      s.rates.map(r => (
                        <div
                          key={r.receiptId}
                          className="flex justify-between gap-3"
                        >
                          <span>{r.receiptNumber} · tasa</span>
                          <span>{formatExchangeRate(r.exchangeRate)}</span>
                        </div>
                      ))}
                    {s.invoices.supplier.map(r => (
                      <div
                        key={r.receiptId}
                        className="flex justify-between gap-3"
                      >
                        <span>
                          {r.receiptNumber} · Factura {r.reference} · tasa
                        </span>
                        <span>{formatExchangeRate(r.exchangeRate)}</span>
                      </div>
                    ))}
                    <div className="flex justify-between gap-3">
                      <span>Base de mercancía</span>
                      <span>{money(s.totals.baseHnl)}</span>
                    </div>
                    {s.charges.map((c, i) => (
                      <div key={i} className="border-t pt-1">
                        <strong>
                          {c.tagName} · {c.document}
                        </strong>
                        <p>
                          Bruto {money(c.amount)} · ISV recuperable{" "}
                          {money(c.recoverableTax)}
                        </p>
                      </div>
                    ))}
                    <div className="flex justify-between gap-3">
                      <span>Cargos de nacionalización</span>
                      <span>{money(s.totals.chargesHnl)}</span>
                    </div>
                    <div className="flex justify-between gap-3 font-semibold">
                      <span>Costo nacionalizado</span>
                      <span>{money(s.totals.totalHnl)}</span>
                    </div>
                  </div>
                  <ProjectTotals s={s} />
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      required
                      checked={confirmed}
                      onChange={e => setConfirmed(e.target.checked)}
                      className="mt-1"
                    />
                    Confirmo las facturas, las tasas, los cargos, el impuesto
                    recuperable, el costo total y el importe por proyecto de
                    este embarque.
                  </label>
                </div>
              )}
              <Field
                label={
                  action === "return"
                    ? "Motivo de devolución"
                    : "Observación de la revisión"
                }
              >
                <Textarea
                  rows={3}
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  maxLength={1000}
                  required={action === "return"}
                />
              </Field>
              {stale && (
                <p role="alert" className="text-sm text-destructive">
                  El embarque cambió. Cierre esta revisión y compruebe los
                  importes actualizados.
                </p>
              )}
              {mutation.error && (
                <p role="alert" className="text-sm text-destructive">
                  {mutation.error.message}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={mutation.isPending}
                  onClick={() => setAction(null)}
                >
                  Cancelar
                </Button>
                <Button
                  type="submit"
                  disabled={
                    mutation.isPending ||
                    stale ||
                    (action === "post" && !confirmed)
                  }
                >
                  {mutation.isPending ? "Procesando…" : actions[action].label}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

export function ShipmentAccountingReview({
  id,
  onComplete,
}: {
  id: number;
  onComplete: () => void;
}) {
  const q = trpc.foreignPurchases.shipment.useQuery({ id });
  if (q.isLoading) return <p role="status">Cargando nacionalización…</p>;
  if (!q.data || q.error)
    return (
      <LoadError
        message={q.error?.message ?? "No se encontró la nacionalización."}
        retry={q.refetch}
      />
    );
  if (q.data.status !== "approved")
    return (
      <p role="status">Este embarque ya salió de la lista de pendientes.</p>
    );
  return (
    <>
      <StateActions s={q.data} onComplete={onComplete} />
      <CostDetails s={q.data} />
    </>
  );
}

export function ForeignShipment({
  id,
  orderId,
  access,
}: {
  id?: number;
  orderId?: number;
  access: Access;
}) {
  const [, navigate] = useLocation();
  const q = trpc.foreignPurchases.shipment.useQuery(
    { id: id ?? 0 },
    { enabled: !!id }
  );
  const [editing, setEditing] = useState(false);
  if (!id && !access.prepare)
    return (
      <div className="space-y-3">
        <Back />
        <p role="alert">
          Su usuario no tiene permiso para crear nacionalizaciones.
        </p>
      </div>
    );
  if (id && q.isLoading) return <p role="status">Cargando nacionalización…</p>;
  if (id && (!q.data || q.error))
    return (
      <div className="space-y-3">
        <Back />
        <LoadError
          message={q.error?.message ?? "No se encontró la nacionalización."}
          retry={q.refetch}
        />
      </div>
    );
  const s = q.data;
  return (
    <div className="space-y-5">
      <Back />
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">
          {s ? s.reference : "Nueva nacionalización"}
        </h1>
        {s && (
          <Badge variant={s.status === "posted" ? "default" : "secondary"}>
            {
              {
                draft: "Borrador",
                review: "En revisión (anterior)",
                approved: "Enviado a Contabilidad",
                posted: "Contabilizado",
              }[s.status]
            }
          </Badge>
        )}
      </header>
      {!s || (editing && s.status === "draft") ? (
        <ShipmentForm
          saved={s}
          orderId={orderId}
          access={access}
          done={() =>
            s
              ? setEditing(false)
              : navigate(orderId ? base + "?orden=" + orderId : base)
          }
        />
      ) : (
        <>
          <StateActions s={s} onEdit={() => setEditing(true)} />
          <CostDetails s={s} />
          {s.status === "posted" && (
            <p className="text-sm text-muted-foreground">
              Costo registrado en BuildReq. La integración de precios de entrega
              con SAP está pendiente.
            </p>
          )}
        </>
      )}
    </div>
  );
}
