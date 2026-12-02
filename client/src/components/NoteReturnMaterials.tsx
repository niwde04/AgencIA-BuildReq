import { useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { noteMoneyString, noteMoneyUnits } from "@shared/financial-notes";

export type ReturnSelection = {
  quantities: Record<number, string>;
  existingId: string;
};
export const emptyReturnSelection = (): ReturnSelection => ({
  quantities: {},
  existingId: "",
});
export type MaterialEstimate = {
  taxCode: string | null;
  baseAmount: string;
  taxAmount: string;
};

type Props = {
  invoiceId: number;
  noteId?: number;
  status?: string;
  editing: boolean;
  dirty: boolean;
  canAccount: boolean;
  canOpenLogistics: boolean;
  currency: string;
  fiscalBase: number;
  fiscalTax: number;
  selection: ReturnSelection;
  onSelect: (value: ReturnSelection) => void;
  onUseEstimate: (values: MaterialEstimate[]) => void;
};

export function NoteReturnMaterials({
  invoiceId,
  noteId,
  status,
  editing,
  dirty,
  canAccount,
  canOpenLogistics,
  currency,
  fiscalBase,
  fiscalTax,
  selection,
  onSelect,
  onUseEstimate,
}: Props) {
  const utils = trpc.useUtils();
  const [reason, setReason] = useState("");
  const [support, setSupport] = useState("");
  const [approveOpen, setApproveOpen] = useState(false);
  const [changeOpen, setChangeOpen] = useState(false);
  const options = trpc.reverseLogistics.noteReturnOptions.useQuery({
    invoiceId,
    noteId,
  });
  const attachments = trpc.attachments.getByEntity.useQuery(
    { entityType: "financial_note", entityId: noteId ?? 0 },
    { enabled: !!noteId }
  );
  async function refresh() {
    await Promise.all([
      utils.reverseLogistics.invalidate(),
      utils.financialNotes.invalidate(),
    ]);
  }
  const request = trpc.reverseLogistics.requestNoteReturn.useMutation({
    onSuccess: async result => {
      await refresh();
      toast.success(`Devolución ${result.returnNumber} vinculada`);
    },
    onError: error => toast.error(error.message),
  });
  const approval =
    trpc.reverseLogistics.approveNoteReturnDifference.useMutation({
      onSuccess: async () => {
        await refresh();
        setApproveOpen(false);
        toast.success("Diferencia aceptada");
      },
      onError: error => toast.error(error.message),
    });
  const cancel = trpc.reverseLogistics.cancelNoteReturn.useMutation({
    onSuccess: async () => {
      setChangeOpen(false);
      onSelect(emptyReturnSelection());
      await refresh();
      toast.success("Solicitud cancelada. Seleccione los artículos correctos.");
    },
    onError: error => toast.error(error.message),
  });
  const documentDifference =
    trpc.reverseLogistics.documentNoteReturnDifference.useMutation({
      onSuccess: async () => {
        await refresh();
        toast.success("Conciliación actualizada");
      },
      onError: error => toast.error(error.message),
    });
  const data = options.data;
  const link = data?.link;
  const existing = data?.returns.find(
    entry => entry.id === Number(selection.existingId)
  );
  const fixedRows = link?.items ?? existing?.items;
  const selected = fixedRows
    ? Object.fromEntries(
        fixedRows.map(row => [row.receiptItemId, String(row.quantity)])
      )
    : selection.quantities;
  const money = (value: string | number) =>
    `${currency} ${Number(value).toLocaleString("es-HN", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
  const validRows: { receiptItemId: number; quantity: string }[] = [];
  const estimates = new Map<string | null, { base: bigint; tax: bigint }>();
  let invalid = false;
  let baseUnits = BigInt(0);
  let taxUnits = BigInt(0);
  for (const item of data?.items ?? []) {
    const quantity = selected[item.receiptItemId];
    if (!quantity) continue;
    try {
      const units = noteMoneyUnits(quantity);
      const received = noteMoneyUnits(String(item.quantity));
      if (
        units <= BigInt(0) ||
        units % BigInt(100) !== BigInt(0) ||
        received <= BigInt(0) ||
        (!fixedRows && units > noteMoneyUnits(String(item.availableQuantity)))
      ) {
        invalid = true;
        continue;
      }
      const prorate = (amount: string) =>
        (noteMoneyUnits(amount) * units + received / BigInt(2)) / received;
      const base = prorate(String(item.subtotal));
      const tax = prorate(String(item.taxAmount));
      const key = item.taxCode || null;
      const grouped = estimates.get(key) ?? { base: BigInt(0), tax: BigInt(0) };
      estimates.set(key, { base: grouped.base + base, tax: grouped.tax + tax });
      baseUnits += base;
      taxUnits += tax;
      validRows.push({
        receiptItemId: item.receiptItemId,
        quantity: noteMoneyString(units).slice(0, -2),
      });
    } catch {
      invalid = true;
    }
  }
  const estimatedBase = link
    ? Number(link.estimatedBase)
    : Number(noteMoneyString(baseUnits));
  const estimatedTax = link
    ? Number(link.estimatedTax)
    : Number(noteMoneyString(taxUnits));
  const difference =
    !!link || validRows.length > 0
      ? Math.round((estimatedBase - fiscalBase) * 10000) !== 0 ||
        Math.round((estimatedTax - fiscalTax) * 10000) !== 0
      : false;
  const canRequest =
    editing && !link && !!noteId && !dirty && !!validRows.length && !invalid;
  const canEditRows = editing && !link && !existing;
  const visibleItems = (data?.items ?? []).filter(
    item => !fixedRows || selected[item.receiptItemId]
  );
  const selectedSupport = link?.supportAttachmentId ?? Number(support);
  const canDocument =
    !!link &&
    link.status === "aprobada" &&
    editing &&
    (Math.round((fiscalBase - Number(link.fiscalBase)) * 10000) !== 0 ||
      Math.round((fiscalTax - Number(link.fiscalTax)) * 10000) !== 0 ||
      (difference && !link.reason));
  const supportFile = attachments.data?.find(
    file => file.id === selectedSupport
  );
  return (
    <section
      id="note-return-materials"
      className="min-w-0 space-y-4 rounded-lg border border-border/70 p-4"
    >
      <h3 className="font-semibold">Artículos devueltos</h3>
      {options.isLoading ? (
        <p role="status" className="text-sm">
          Cargando renglones de recepción…
        </p>
      ) : options.error ? (
        <p role="alert" className="text-sm text-destructive">
          {options.error.message}{" "}
          <Button
            size="sm"
            variant="outline"
            onClick={() => void options.refetch()}
          >
            Reintentar
          </Button>
        </p>
      ) : (
        data && (
          <>
            {link ? (
              <p className="text-sm">
                {canOpenLogistics ? (
                  <a
                    className="font-medium text-primary underline"
                    href={`/devoluciones?returnId=${link.id}`}
                  >
                    {link.returnNumber}
                  </a>
                ) : (
                  <strong>{link.returnNumber}</strong>
                )}{" "}
                ·{" "}
                {link.status === "aprobada"
                  ? "Confirmada por Bodega"
                  : "Pendiente de confirmación de Bodega"}
              </p>
            ) : editing && data.returns.length > 0 ? (
              <div className="space-y-1">
                <Label htmlFor="return-source">Devolución de Bodega</Label>
                <select
                  id="return-source"
                  className="min-h-10 w-full rounded-md border bg-background px-3 text-sm"
                  value={selection.existingId}
                  onChange={e =>
                    onSelect({ ...selection, existingId: e.target.value })
                  }
                >
                  <option value="">
                    Solicitar devolución con los artículos seleccionados
                  </option>
                  {data.returns.map(entry => (
                    <option key={entry.id} value={entry.id}>
                      {entry.returnNumber}
                      {entry.confirmed
                        ? " · Ya confirmada por Bodega"
                        : " · Pendiente"}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            {!link && !!data.occupiedReturns?.length && (
              <details className="rounded-md border p-3 text-sm">
                <summary className="cursor-pointer font-medium">
                  Otras devoluciones de la recepción (
                  {data.occupiedReturns.length})
                </summary>
                <ul className="mt-2 space-y-2">
                  {data.occupiedReturns.map(entry => (
                    <li key={entry.id}>
                      {canOpenLogistics ? (
                        <a
                          href={`/devoluciones?returnId=${entry.id}`}
                          className="font-medium text-primary underline"
                        >
                          {entry.returnNumber}
                        </a>
                      ) : (
                        <strong>{entry.returnNumber}</strong>
                      )}
                      {entry.documentNumber && (
                        <>
                          {" "}
                          ·{" "}
                          {entry.noteId ? (
                            <a
                              className="text-primary underline"
                              href={`/notas-credito?id=${entry.noteId}`}
                            >
                              {entry.documentNumber}
                            </a>
                          ) : (
                            entry.documentNumber
                          )}
                        </>
                      )}
                      <p className="text-muted-foreground">{entry.reason}</p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {link?.status === "pendiente" &&
              editing &&
              noteId &&
              (changeOpen ? (
                <div className="space-y-2 text-sm">
                  <p>
                    Se cancelará el vínculo pendiente con {link.returnNumber}{" "}
                    para volver a seleccionar artículos.
                  </p>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={cancel.isPending}
                    onClick={() => cancel.mutate({ noteId })}
                  >
                    Cancelar solicitud
                  </Button>{" "}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={cancel.isPending}
                    onClick={() => setChangeOpen(false)}
                  >
                    Conservar solicitud
                  </Button>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setChangeOpen(true)}
                >
                  Cambiar materiales
                </Button>
              ))}
            {!link && !editing ? (
              <p className="text-sm text-muted-foreground">
                {status === "revisada"
                  ? "Contabilidad puede devolver esta nota para completar los artículos y vincular la devolución de Bodega."
                  : "Esta nota aún no tiene una devolución vinculada."}
              </p>
            ) : (
              <>
                {!visibleItems.length ? (
                  <p className="text-sm text-muted-foreground">
                    La factura no tiene renglones de recepción disponibles.
                  </p>
                ) : (
                  <div className="max-h-96 overflow-auto rounded-md border">
                    <table className="w-full text-left text-sm">
                      <thead className="sticky top-0 bg-muted">
                        <tr>
                          <th className="p-2">Artículo / unidad</th>
                          <th className="p-2 text-right">Recibido</th>
                          {!fixedRows && (
                            <th className="p-2 text-right">Disponible</th>
                          )}
                          <th className="p-2">
                            {link?.status === "aprobada" || existing?.confirmed
                              ? "Devuelto"
                              : link
                                ? "Solicitado"
                                : "A devolver"}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleItems.map(item => (
                          <tr className="border-t" key={item.receiptItemId}>
                            <td className="p-2">
                              <span className="font-medium">
                                {item.itemName}
                              </span>
                              <span className="block text-xs text-muted-foreground">
                                {[item.sapItemCode, item.unit]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            </td>
                            <td className="p-2 text-right">
                              {Number(item.quantity)}
                            </td>
                            {!fixedRows && (
                              <td className="p-2 text-right">
                                {Number(item.availableQuantity)}
                              </td>
                            )}
                            <td className="p-2">
                              {canEditRows ? (
                                <Input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  max={Number(item.availableQuantity)}
                                  className="w-24"
                                  aria-label={`Cantidad a devolver de ${item.itemName}`}
                                  disabled={Number(item.availableQuantity) <= 0}
                                  value={selected[item.receiptItemId] ?? ""}
                                  onChange={e =>
                                    onSelect({
                                      existingId: "",
                                      quantities: {
                                        ...selection.quantities,
                                        [item.receiptItemId]: e.target.value,
                                      },
                                    })
                                  }
                                />
                              ) : (
                                Number(selected[item.receiptItemId] || 0)
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {invalid && (
                  <p role="alert" className="text-sm text-destructive">
                    Ingrese cantidades positivas de hasta dos decimales dentro
                    del disponible.
                  </p>
                )}
                {(validRows.length > 0 || link) && (
                  <>
                    <table className="w-full text-right text-sm">
                      <thead>
                        <tr>
                          <th scope="col" className="text-left">
                            Importe
                          </th>
                          <th>Base</th>
                          <th>ISV</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td className="text-left">Artículos</td>
                          <td>{money(estimatedBase)}</td>
                          <td>{money(estimatedTax)}</td>
                        </tr>
                        <tr>
                          <td className="text-left">Documento fiscal</td>
                          <td>{money(fiscalBase)}</td>
                          <td>{money(fiscalTax)}</td>
                        </tr>
                        {difference && (
                          <tr className="border-t font-medium">
                            <td className="text-left">Diferencia fiscal</td>
                            <td>{money(fiscalBase - estimatedBase)}</td>
                            <td>{money(fiscalTax - estimatedTax)}</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                    {editing && !link && !invalid && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          onUseEstimate(
                            Array.from(estimates).map(([taxCode, value]) => ({
                              taxCode,
                              baseAmount: noteMoneyString(value.base),
                              taxAmount: noteMoneyString(value.tax),
                            }))
                          )
                        }
                      >
                        Usar importes de los artículos
                      </Button>
                    )}
                  </>
                )}
                {difference && (!link || canDocument) && editing && (
                  <div className="space-y-2">
                    <Label htmlFor="return-difference-reason">
                      Motivo de la diferencia
                    </Label>
                    <Textarea
                      id="return-difference-reason"
                      value={reason}
                      maxLength={2000}
                      onChange={e => setReason(e.target.value)}
                    />
                    <Label htmlFor="return-difference-support">
                      Soporte de la diferencia
                    </Label>
                    <select
                      id="return-difference-support"
                      className="min-h-10 w-full rounded-md border bg-background px-3 text-sm"
                      value={support}
                      onChange={e => setSupport(e.target.value)}
                    >
                      <option value="">
                        Seleccione un adjunto de esta nota
                      </option>
                      {attachments.data?.map(file => (
                        <option key={file.id} value={file.id}>
                          {file.fileName}
                        </option>
                      ))}
                    </select>
                    <p className="text-xs text-muted-foreground">
                      Finanzas registra el motivo y el soporte. Contabilidad
                      decide sobre la diferencia al revisar la nota.
                    </p>
                  </div>
                )}
                {canDocument && noteId && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={
                      dirty ||
                      documentDifference.isPending ||
                      (difference &&
                        (reason.trim().length < 10 || !Number(support)))
                    }
                    onClick={() =>
                      documentDifference.mutate({
                        noteId,
                        reason: difference ? reason.trim() : undefined,
                        supportAttachmentId: difference
                          ? Number(support)
                          : undefined,
                      })
                    }
                  >
                    {difference
                      ? "Documentar diferencia"
                      : "Actualizar conciliación"}
                  </Button>
                )}
                {editing && !link && (
                  <div className="space-y-2">
                    {(!noteId || dirty) && (
                      <p className="text-sm text-muted-foreground">
                        Guarde los datos fiscales del borrador para vincular los
                        artículos con Bodega.
                      </p>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      disabled={
                        !canRequest ||
                        request.isPending ||
                        (difference &&
                          (reason.trim().length < 10 || !supportFile))
                      }
                      onClick={() => {
                        if (!noteId) return;
                        request.mutate({
                          noteId,
                          invoiceId,
                          items: validRows,
                          existingReturnId: existing?.id,
                          reason: difference ? reason.trim() : undefined,
                          supportAttachmentId: difference
                            ? Number(support)
                            : undefined,
                        });
                      }}
                    >
                      {request.isPending
                        ? "Vinculando…"
                        : existing
                          ? existing.confirmed
                            ? "Vincular devolución ya confirmada"
                            : "Vincular devolución"
                          : "Solicitar devolución a Bodega"}
                    </Button>
                  </div>
                )}
                {link?.reason && (
                  <p className="text-sm">
                    <strong>Motivo de la diferencia</strong>
                    <br />
                    {link.reason}
                  </p>
                )}
                {link?.supportAttachmentId && supportFile && (
                  <p className="text-sm">
                    Soporte ·{" "}
                    {supportFile.fileUrl ? (
                      <a
                        href={supportFile.fileUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-primary underline"
                      >
                        {supportFile.fileName}
                      </a>
                    ) : (
                      supportFile.fileName
                    )}
                  </p>
                )}
                {link?.approvedAt ? (
                  <p className="text-sm">
                    Diferencia aceptada por Contabilidad.
                  </p>
                ) : (
                  link?.needsApproval && (
                    <div className="space-y-2 text-sm">
                      <p>La diferencia requiere aceptación de Contabilidad.</p>
                      {canAccount &&
                        status === "revisada" &&
                        noteId &&
                        (approveOpen ? (
                          <div className="space-y-2">
                            <p>
                              Se contabilizarán los importes del documento
                              fiscal con el motivo y soporte registrados.
                            </p>
                            <Button
                              size="sm"
                              disabled={approval.isPending}
                              onClick={() => approval.mutate({ noteId })}
                            >
                              Confirmar aceptación
                            </Button>{" "}
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={approval.isPending}
                              onClick={() => setApproveOpen(false)}
                            >
                              Cancelar
                            </Button>
                          </div>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setApproveOpen(true)}
                          >
                            Aceptar diferencia
                          </Button>
                        ))}
                    </div>
                  )
                )}
              </>
            )}
          </>
        )
      )}
    </section>
  );
}
