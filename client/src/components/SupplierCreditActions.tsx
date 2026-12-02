import { useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { DataPagination } from "@/components/DataPagination";
import { prepareDocumentAttachment } from "@/lib/document-attachments";
import { trpc } from "@/lib/trpc";
import {
  canAccountFinancialNotes,
  canPrepareFinancialNotes,
  canRequestSupplierRefund,
} from "@shared/financial-notes";
import { roundDecimalAmount } from "@shared/money";
import { toast } from "sonner";

const pageSize = 10;
function money(value: string | number, currency: string) {
  return (
    currency +
    " " +
    Number(value).toLocaleString("es-HN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    })
  );
}

function useRefreshCredits() {
  const utils = trpc.useUtils();
  return () =>
    Promise.all([
      utils.financialNotes.invalidate(),
      utils.treasury.eligibleInvoices.invalidate(),
      utils.treasury.getById.invalidate(),
      utils.invoices.invalidate(),
    ]);
}

export function InvoiceSupplierCredits({ invoiceId }: { invoiceId: number }) {
  const { user } = useAuth();
  const visible =
    canAccountFinancialNotes(user) || canPrepareFinancialNotes(user);
  const [page, setPage] = useState(1);
  const [choice, setChoice] = useState<{
    id: number;
    number: string;
    currency: string;
    available: string;
    key: string;
  } | null>(null);
  const [amount, setAmount] = useState("");
  const credits = trpc.financialNotes.availableSupplierCredits.useQuery(
    { invoiceId, page, pageSize },
    { enabled: visible }
  );
  const refresh = useRefreshCredits();
  const apply = trpc.financialNotes.applySupplierCredit.useMutation({
    onSuccess: async () => {
      setChoice(null);
      toast.success("Crédito aplicado a la factura");
      await refresh();
    },
    onError: e => toast.error(e.message),
  });
  if (!visible) return null;
  if (credits.error)
    return (
      <p role="alert" className="text-sm text-destructive">
        {credits.error.message}
      </p>
    );
  if (
    !credits.data ||
    (!credits.data.total && !credits.data.appliedHere.length)
  )
    return null;
  const invoiceAvailable = Number(credits.data.invoiceAvailable ?? 0);
  return (
    <section className="mb-3 space-y-2 rounded-lg border p-3 text-sm">
      <h3 className="font-semibold">Saldo a favor con el proveedor</h3>
      {credits.data.appliedHere.map(c => (
        <a
          className="block text-primary underline"
          key={c.noteId}
          href={"/notas-credito?id=" + c.noteId}
        >
          {c.documentNumber} · Aplicado {c.amount}
        </a>
      ))}
      {credits.data.items.map(c => (
        <div
          key={c.noteId}
          className="flex flex-wrap items-center justify-between gap-2 border-t pt-2"
        >
          <div>
            <a
              className="text-primary underline"
              href={"/notas-credito?id=" + c.noteId}
            >
              {c.documentNumber}
            </a>
            <p>
              {c.projectName} · {money(c.available, c.currency)} disponibles
            </p>
          </div>
          {canAccountFinancialNotes(user) && invoiceAvailable > 0 && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setChoice({
                  id: c.noteId,
                  number: c.documentNumber,
                  available: c.available,
                  currency: c.currency,
                  key: crypto.randomUUID(),
                });
                setAmount(
                  Math.min(Number(c.available), invoiceAvailable).toFixed(4)
                );
              }}
            >
              Aplicar crédito
            </Button>
          )}
        </div>
      ))}
      {credits.data.totalPages > 1 && (
        <DataPagination
          page={page}
          pageSize={pageSize}
          total={credits.data.total}
          totalPages={credits.data.totalPages}
          onPageChange={setPage}
        />
      )}
      <Dialog
        open={!!choice}
        onOpenChange={open => {
          if (!open && !apply.isPending) setChoice(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Aplicar crédito a esta factura</DialogTitle>
            <DialogDescription>
              {choice?.number} · Disponible{" "}
              {choice && money(choice.available, choice.currency)} · Disponible
              en factura {choice && money(invoiceAvailable, choice.currency)}
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={e => {
              e.preventDefault();
              if (choice)
                apply.mutate({
                  noteId: choice.id,
                  invoiceId,
                  amount,
                  requestKey: choice.key,
                });
            }}
          >
            <label className="grid gap-1 text-sm">
              Importe a aplicar
              <Input
                required
                type="number"
                step="0.0001"
                min="0.0001"
                max={Math.min(Number(choice?.available ?? 0), invoiceAvailable)}
                value={amount}
                onChange={e => setAmount(e.target.value)}
              />
            </label>
            <Button disabled={apply.isPending}>
              {apply.isPending ? "Aplicando…" : "Confirmar aplicación"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}

export function SupplierRefundDialog() {
  const { user } = useAuth();
  const canRegister = canRequestSupplierRefund(user),
    canDecide = canAccountFinancialNotes(user);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<{
    noteId: number;
    documentNumber: string;
    available: string;
    currency: string;
  } | null>(null);
  const credits = trpc.financialNotes.availableSupplierCredits.useQuery(
    { pendingRefunds: pending, search, page, pageSize },
    { enabled: open && (canRegister || canDecide) }
  );
  if (!canRegister && !canDecide) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={v => {
        setOpen(v);
        if (!v) setSelected(null);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">Reembolsos de proveedores</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Reembolsos de proveedores</DialogTitle>
          <DialogDescription>
            Registra un depósito recibido o revisa su soporte antes de
            confirmarlo.
          </DialogDescription>
        </DialogHeader>
        {selected ? (
          <>
            <Button
              variant="ghost"
              className="justify-self-start"
              onClick={() => setSelected(null)}
            >
              Volver a la lista
            </Button>
            <RefundForm
              key={selected.noteId}
              note={selected}
              register={canRegister && !pending}
              decide={canDecide}
              onDone={() => setSelected(null)}
            />
          </>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {[false, true].map(v => (
                <Button
                  key={String(v)}
                  size="sm"
                  variant={pending === v ? "default" : "outline"}
                  onClick={() => {
                    setPending(v);
                    setPage(1);
                  }}
                >
                  {v ? "Pendientes de confirmar" : "Créditos disponibles"}
                </Button>
              ))}
            </div>
            <Input
              aria-label="Buscar proveedor o nota"
              placeholder="Buscar proveedor o nota"
              value={search}
              onChange={e => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
            {credits.error ? (
              <p role="alert">{credits.error.message}</p>
            ) : credits.isLoading ? (
              <p>Cargando…</p>
            ) : !credits.data?.items.length ? (
              <p className="text-sm text-muted-foreground">
                Sin coincidencias.
              </p>
            ) : (
              credits.data.items.map(c => (
                <Button
                  key={c.noteId}
                  variant="outline"
                  className="h-auto flex-wrap justify-between whitespace-normal text-left"
                  onClick={() => setSelected(c)}
                >
                  <span>
                    {c.documentNumber} · {c.supplierName}
                    <small className="block">{c.projectName}</small>
                  </span>
                  <span>
                    {money(pending ? c.reserved : c.available, c.currency)}
                  </span>
                </Button>
              ))
            )}
            {credits.data && credits.data.totalPages > 1 && (
              <DataPagination
                page={page}
                pageSize={pageSize}
                total={credits.data.total}
                totalPages={credits.data.totalPages}
                onPageChange={setPage}
              />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RefundForm({
  note,
  register,
  decide,
  onDone,
}: {
  note: {
    noteId: number;
    documentNumber: string;
    available: string;
    currency: string;
  };
  register: boolean;
  decide: boolean;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [receivedDate, setDate] = useState("");
  const [reference, setReference] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [attachmentId, setAttachmentId] = useState<number | null>(null);
  const [rounding, setRounding] = useState(false);
  const [requestKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState<Record<number, string>>({});
  const utils = trpc.useUtils();
  const refresh = useRefreshCredits();
  const details = trpc.financialNotes.supplierCreditDetail.useQuery({
    id: note.noteId,
  });
  const upload = trpc.attachments.upload.useMutation();
  const request = trpc.financialNotes.requestSupplierRefund.useMutation();
  const decision = trpc.financialNotes.decideSupplierRefund.useMutation({
    onSuccess: async () => {
      toast.success("Decisión registrada");
      await refresh();
      onDone();
    },
    onError: e => toast.error(e.message),
  });
  const available = details.data?.available ?? note.available;
  const canRound =
    Number(amount) > 0 &&
    Number(amount) === roundDecimalAmount(available, 2) &&
    Number(amount) !== Number(available);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || (!file && !attachmentId)) return;
    setBusy(true);
    try {
      let id = attachmentId;
      if (!id && file) {
        const prepared = await prepareDocumentAttachment(file);
        id = (
          await upload.mutateAsync({
            entityType: "financial_note",
            entityId: note.noteId,
            category: "supplier_refund",
            ...prepared,
          })
        ).id;
        setAttachmentId(id);
      }
      if (!id) return;
      await request.mutateAsync({
        noteId: note.noteId,
        bankAmount: amount,
        receivedDate,
        reference,
        attachmentId: id,
        settleRounding: canRound && rounding,
        requestKey,
      });
      toast.success("Reembolso reservado para confirmación");
      await refresh();
      onDone();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo registrar el reembolso"
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <h3 className="font-semibold">
        {note.documentNumber} · {money(available, note.currency)} disponibles
      </h3>
      {details.error && <p role="alert">{details.error.message}</p>}
      {register && (
        <form className="grid gap-3 text-sm sm:grid-cols-2" onSubmit={submit}>
          <label>
            Importe recibido
            <Input
              type="number"
              min="0.01"
              step="0.01"
              max={Math.max(
                roundDecimalAmount(available, 2),
                Number(available)
              )}
              required
              value={amount}
              onChange={e => setAmount(e.target.value)}
            />
          </label>
          <label>
            Fecha del depósito
            <Input
              type="date"
              value={receivedDate}
              required
              onChange={e => setDate(e.target.value)}
            />
          </label>
          <label>
            Referencia bancaria
            <Input
              value={reference}
              maxLength={200}
              required
              onChange={e => setReference(e.target.value)}
            />
          </label>
          <label>
            Comprobante bancario
            <Input
              type="file"
              required={!attachmentId}
              accept=".pdf,.jpg,.jpeg,.png,.webp"
              onChange={e => {
                setFile(e.target.files?.[0] ?? null);
                setAttachmentId(null);
              }}
            />
          </label>
          {canRound && (
            <label className="sm:col-span-2">
              <input
                type="checkbox"
                checked={rounding}
                onChange={e => setRounding(e.target.checked)}
              />{" "}
              Liquidar el saldo exacto de {money(available, note.currency)} y
              registrar la diferencia de redondeo.
            </label>
          )}
          <Button disabled={busy || !details.data}>
            {busy ? "Guardando…" : "Registrar reembolso"}
          </Button>
        </form>
      )}
      {details.data?.movements
        .filter(m => m.kind === "refund" && m.status === "pending")
        .map(m => (
          <div className="space-y-2 rounded border p-3 text-sm" key={m.id}>
            <p className="font-medium">
              {money(m.bankAmount ?? m.amount, note.currency)} ·{" "}
              {m.receivedDate} · {m.reference}
            </p>
            {Number(m.roundingAdjustment) !== 0 && (
              <p>
                Ajuste de redondeo {money(m.roundingAdjustment, note.currency)}
              </p>
            )}
            {m.attachmentId && (
              <Button
                size="sm"
                variant="link"
                onClick={async () => {
                  try {
                    const { url } =
                      await utils.attachments.getDownloadUrl.fetch({
                        id: m.attachmentId!,
                      });
                    const link = document.createElement("a");
                    link.href = url;
                    link.target = "_blank";
                    link.rel = "noopener noreferrer";
                    link.click();
                  } catch {
                    toast.error("No se pudo abrir el soporte");
                  }
                }}
              >
                {m.attachmentName ?? "Ver soporte"}
              </Button>
            )}
            {decide && (
              <>
                <Input
                  aria-label="Motivo del rechazo"
                  value={reason[m.id] ?? ""}
                  onChange={e =>
                    setReason({ ...reason, [m.id]: e.target.value })
                  }
                  placeholder="Motivo si se rechaza"
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={decision.isPending}
                    onClick={() =>
                      decision.mutate({ movementId: m.id, decision: "confirm" })
                    }
                  >
                    Confirmar ingreso
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={
                      decision.isPending ||
                      (reason[m.id] ?? "").trim().length < 5
                    }
                    onClick={() =>
                      decision.mutate({
                        movementId: m.id,
                        decision: "reject",
                        reason: reason[m.id],
                      })
                    }
                  >
                    Rechazar
                  </Button>
                </div>
              </>
            )}
          </div>
        ))}
    </div>
  );
}
