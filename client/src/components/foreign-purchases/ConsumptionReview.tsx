import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { ConsumptionEditor } from "./ConsumptionEditor";
import type { Shipment } from "./common";

export function consumptionOf(line: Shipment["lines"][number]) {
  return (
    line.consumption ?? {
      mode: "quantity" as const,
      allocations: line.allocations.map(a => ({
        projectId: a.projectId,
        value: a.quantity,
        totalHnl: a.totalHnl,
      })),
    }
  );
}

export function ConsumptionReview({
  s,
  close,
}: {
  s: Shipment;
  close: () => void;
}) {
  const utils = trpc.useUtils();
  const save = trpc.foreignPurchases.saveConsumption.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.foreignPurchases.shipment.invalidate({ id: s.id }),
        utils.foreignPurchases.list.invalidate(),
      ]);
      toast.success("Distribución de consumo guardada");
      close();
    },
    onError: () => utils.foreignPurchases.shipment.invalidate({ id: s.id }),
  });
  const orders = new Map(s.receipts.map(r => [r.orderId, r.orderNumber]));
  return (
    <ConsumptionEditor
      document={{
        reference: s.reference,
        revision: s.revision,
        currency: "HNL",
        projects: s.projects,
        availableProjects: s.availableProjects,
        lines: s.lines.map(l => ({
          lineId: l.lineId,
          itemName: l.itemName,
          label:
            l.itemName +
            " · " +
            (orders.get(l.orderId) ?? "OC " + l.orderId) +
            " · Línea " +
            l.lineId,
          amount: l.totalHnl,
          quantity: l.quantity,
          unit: "unidades",
          received: l.allocations,
          distribution: consumptionOf(l),
        })),
      }}
      disabled={
        s.status !== "review" || s.consumptionOutdated || !s.capabilities.review
      }
      pending={save.isPending}
      error={save.error?.message}
      clearError={save.reset}
      close={close}
      commit={(revision, note, lines) =>
        save.mutate({ id: s.id, revision, note, lines })
      }
    />
  );
}
