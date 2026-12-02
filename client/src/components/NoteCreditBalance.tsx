import { useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";

const statusLabels: Record<string, string> = {
  pending: "Pendiente",
  confirmed: "Confirmado",
  rejected: "Rechazado",
  reversed: "Revertido",
};

export function NoteCreditBalance({
  noteId,
  currency,
  canReverse,
}: {
  noteId: number;
  currency: string;
  canReverse: boolean;
}) {
  const utils = trpc.useUtils();
  const detail = trpc.financialNotes.supplierCreditDetail.useQuery({
    id: noteId,
  });
  const [reversing, setReversing] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const reverse = trpc.financialNotes.reverseSupplierCreditMovement.useMutation(
    {
      onSuccess: async () => {
        setReversing(null);
        setReason("");
        await Promise.all([
          utils.financialNotes.invalidate(),
          utils.invoices.invalidate(),
          utils.treasury.invalidate(),
        ]);
        toast.success("Movimiento revertido");
      },
      onError: error => toast.error(error.message),
    }
  );
  const money = (value: string | number) =>
    `${currency} ${Number(value).toLocaleString("es-HN", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
  const balance = detail.data;
  return (
    <section className="space-y-4 rounded-lg border p-4 text-sm">
      <h3 className="text-base font-semibold">Saldo a favor y movimientos</h3>
      {detail.isLoading ? (
        <p role="status">Cargando saldo…</p>
      ) : detail.error ? (
        <p role="alert" className="text-destructive">
          {detail.error.message}{" "}
          <Button
            size="sm"
            variant="outline"
            onClick={() => void detail.refetch()}
          >
            Reintentar
          </Button>
        </p>
      ) : (
        balance && (
          <>
            <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
              {[
                ["Total de la nota", balance.total],
                ["Aplicado a la factura de origen", balance.originApplied],
                ["Saldo a favor emitido", balance.issued],
                ["Aplicado a otras facturas", balance.applied],
                ["Reembolsos confirmados", balance.refunded],
                ["Reservado para reembolso", balance.reserved],
              ].map(([name, value]) => (
                <div className="flex justify-between gap-3" key={name}>
                  <dt>{name}</dt>
                  <dd className="tabular-nums">{money(value)}</dd>
                </div>
              ))}
              <div className="flex justify-between gap-2 border-t pt-2 font-semibold sm:col-span-2">
                <dt>Saldo disponible</dt>
                <dd>{money(balance.available)}</dd>
              </div>
            </dl>
            {balance.movements.length ? (
              <ul className="divide-y rounded-md border">
                {balance.movements.map(movement => (
                  <li className="space-y-2 p-3" key={movement.id}>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <strong>
                        {movement.kind === "application"
                          ? "Aplicación a factura"
                          : "Reembolso bancario"}
                      </strong>
                      <span className="tabular-nums">
                        {money(movement.amount)} ·{" "}
                        {statusLabels[movement.status] ?? movement.status}
                      </span>
                    </div>
                    {movement.invoiceId && (
                      <p>
                        <a
                          className="text-primary underline"
                          href={`/facturas?editar=${movement.invoiceId}`}
                        >
                          {movement.invoiceDocumentNumber}
                        </a>
                        {movement.projectName
                          ? ` · ${movement.projectName}`
                          : ""}
                      </p>
                    )}
                    {movement.kind === "refund" && (
                      <p>
                        {[
                          movement.receivedDate,
                          movement.reference,
                          movement.attachmentName,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        {movement.bankAmount != null &&
                          ` · Recibido ${money(movement.bankAmount)}`}
                        {Number(movement.roundingAdjustment) !== 0 &&
                          movement.roundingAdjustment != null &&
                          ` · Redondeo ${money(movement.roundingAdjustment)}`}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      {movement.createdByName} ·{" "}
                      {new Date(movement.createdAt).toLocaleString("es-HN")}
                    </p>
                    {movement.decidedAt && (
                      <p className="text-xs">
                        Decisión de {movement.decidedByName} ·{" "}
                        {new Date(movement.decidedAt).toLocaleString("es-HN")}
                        {movement.decisionReason &&
                          ` · ${movement.decisionReason}`}
                      </p>
                    )}
                    {movement.reversedAt && (
                      <p className="text-xs">
                        Reversión de {movement.reversedByName} ·{" "}
                        {new Date(movement.reversedAt).toLocaleString("es-HN")}
                        {movement.reversalReason &&
                          ` · ${movement.reversalReason}`}
                      </p>
                    )}
                    {canReverse && movement.status === "confirmed" && (
                      <div>
                        {reversing === movement.id ? (
                          <div className="space-y-2 rounded-md border p-3">
                            <Label htmlFor="credit-reversal-reason">
                              Motivo de reversión
                            </Label>
                            <Textarea
                              id="credit-reversal-reason"
                              maxLength={2000}
                              value={reason}
                              onChange={e => setReason(e.target.value)}
                            />
                            <p className="text-xs">
                              Se devolverán {money(movement.amount)} al saldo
                              disponible de la nota.
                            </p>
                            <div className="flex flex-wrap gap-2">
                              <Button
                                size="sm"
                                variant="destructive"
                                disabled={
                                  reverse.isPending || reason.trim().length < 5
                                }
                                onClick={() =>
                                  reverse.mutate({
                                    movementId: movement.id,
                                    reason: reason.trim(),
                                  })
                                }
                              >
                                Confirmar reversión
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={reverse.isPending}
                                onClick={() => setReversing(null)}
                              >
                                Cancelar
                              </Button>
                            </div>
                            {reverse.error && (
                              <p role="alert" className="text-destructive">
                                {reverse.error.message}
                              </p>
                            )}
                          </div>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setReason("");
                              setReversing(movement.id);
                              reverse.reset();
                            }}
                          >
                            Revertir{" "}
                            {movement.kind === "application"
                              ? "aplicación"
                              : "reembolso"}
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">
                Todavía no se registraron aplicaciones posteriores ni
                reembolsos.
              </p>
            )}
          </>
        )
      )}
    </section>
  );
}
