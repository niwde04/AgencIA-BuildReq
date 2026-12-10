import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { decimalUnits } from "@shared/foreign-purchases";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { LoadError, numberValue } from "./common";

type Part = { returnItemId: number; projectId: number; quantity: string };
type ReturnLine = {
  returnItemId: number;
  receiptItemId: number;
  itemName: string;
  quantity: string;
  projects: { projectId: number; projectName: string; available: string }[];
};
function selection(lines: ReturnLine[], draft: Record<string, string>) {
  const allocations: Part[] = [];
  const consumed = new Map<string, bigint>();
  for (const line of lines) {
    let sum = BigInt(0);
    for (const project of line.projects) {
      const quantity = (
        draft[line.returnItemId + ":" + project.projectId] ?? ""
      ).trim();
      if (!quantity) continue;
      if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(quantity))
        return {
          error:
            "Indique una cantidad positiva con hasta dos decimales para " +
            line.itemName,
          allocations,
        };
      const units = decimalUnits(quantity, 2);
      if (units === BigInt(0)) continue;
      const key = line.receiptItemId + "/" + project.projectId;
      const cumulative = (consumed.get(key) ?? BigInt(0)) + units;
      if (cumulative > decimalUnits(project.available, 2))
        return {
          error:
            "La cantidad de " +
            line.itemName +
            " excede el saldo de " +
            project.projectName +
            ".",
          allocations,
        };
      consumed.set(key, cumulative);
      sum += units;
      allocations.push({
        returnItemId: line.returnItemId,
        projectId: project.projectId,
        quantity,
      });
    }
    if (sum !== decimalUnits(line.quantity, 2))
      return {
        error:
          "El reparto de " +
          line.itemName +
          " debe sumar " +
          numberValue(line.quantity) +
          ".",
        allocations,
      };
  }
  return { error: "", allocations };
}

export function SupplierReturnConfirmation({
  id,
  returnNumber,
  creditNoteNumber,
  linked,
  pending,
  close,
  confirm,
}: {
  id: number;
  returnNumber?: string;
  creditNoteNumber?: string | null;
  linked: boolean;
  pending: boolean;
  close: () => void;
  confirm: (parts: Part[]) => void;
}) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const q = trpc.reverseLogistics.supplierReturnAllocations.useQuery(
    { id },
    { refetchOnMount: "always" }
  );
  const picked = selection(q.data ?? [], draft);
  const ready =
    q.isSuccess && !q.isFetching && !q.error && !picked.error && !pending;
  return (
    <AlertDialog
      open
      onOpenChange={open => {
        if (!open && !pending) close();
      }}
    >
      <AlertDialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {linked
              ? "Confirmar devolución de materiales"
              : "Generar nota de crédito"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {linked
              ? "Se descontarán del inventario los artículos de " +
                returnNumber +
                " y se confirmará su vínculo con " +
                creditNoteNumber +
                ". Finanzas continuará con esa misma nota."
              : "Esta acción descontará del inventario los artículos devueltos y generará una nota de crédito en borrador para completar sus datos fiscales."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {q.isLoading && (
          <p role="status" className="text-sm">
            Consultando el origen de las existencias…
          </p>
        )}
        {q.error && <LoadError message={q.error.message} retry={q.refetch} />}
        {!!q.data?.length && (
          <div className="space-y-3">
            <p className="text-sm font-semibold">
              Cantidades a devolver desde cada proyecto
            </p>
            {q.data.map(line => (
              <fieldset
                key={line.returnItemId}
                disabled={pending}
                className="min-w-0 space-y-2 rounded-md border p-3"
              >
                <legend className="px-1 text-sm font-medium">
                  {line.itemName} · devolver {numberValue(line.quantity)}
                </legend>
                {!line.projects.length && (
                  <p className="text-sm text-muted-foreground">
                    No quedan existencias disponibles en los proyectos de
                    origen.
                  </p>
                )}
                {line.projects.map(project => {
                  const key = line.returnItemId + ":" + project.projectId;
                  return (
                    <div
                      key={key}
                      className="grid grid-cols-[1fr_7rem] items-center gap-2"
                    >
                      <label
                        htmlFor={"return-project-" + key}
                        className="text-sm"
                      >
                        {project.projectName}
                        <span className="block text-xs text-muted-foreground">
                          Disponible {numberValue(project.available)}
                        </span>
                      </label>
                      <Input
                        id={"return-project-" + key}
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        min="0"
                        max={project.available}
                        disabled={Number(project.available) <= 0}
                        value={draft[key] ?? ""}
                        placeholder="0"
                        onChange={e =>
                          setDraft(prev => ({ ...prev, [key]: e.target.value }))
                        }
                      />
                    </div>
                  );
                })}
              </fieldset>
            ))}
            {picked.error && (
              <p role="status" className="text-sm text-muted-foreground">
                {picked.error}
              </p>
            )}
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            disabled={!ready}
            onClick={e => {
              e.preventDefault();
              if (ready) confirm(picked.allocations);
            }}
          >
            {pending
              ? "Procesando…"
              : linked
                ? "Confirmar devolución"
                : "Generar nota"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
