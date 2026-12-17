import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft } from "lucide-react";
import { cloneElement, useId, type ReactElement, type ReactNode } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";

type Outputs = inferRouterOutputs<AppRouter>["foreignPurchases"];
export type OrderDetail = Outputs["order"];
export type Shipment = Outputs["shipment"];
export type ReceiptOption = Outputs["eligibleReceipts"][number];
export type Access = Outputs["capabilities"];
export type Tag = Outputs["tags"][number];
export const base = "/compras-extranjeras";
export const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm disabled:opacity-60";
export const money = (n: string | number, unit = false) =>
  "L " +
  Number(n).toLocaleString("es-HN", {
    minimumFractionDigits: unit ? 4 : 2,
    maximumFractionDigits: unit ? 4 : 2,
  });
export function ShipmentStatus({ value }: { value: string }) {
  const labels: Record<string, string> = {
    draft: "Borrador",
    review: "En revisión (anterior)",
    approved: "Enviado a Contabilidad",
    posted: "Contabilizado",
  };
  return (
    <Badge variant={value === "posted" ? "default" : "secondary"}>
      {labels[value] ?? value}
    </Badge>
  );
}
export function Contents({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 space-y-4 rounded-xl border bg-card p-4 sm:p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactElement<{ id?: string }>;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id })}
    </div>
  );
}
export function LoadError({
  message,
  retry,
}: {
  message: string;
  retry: () => unknown;
}) {
  return (
    <div
      role="alert"
      className="space-y-2 rounded-lg border border-destructive/35 p-4 text-sm"
    >
      <p>{message}</p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => void retry()}
      >
        Volver a intentar
      </Button>
    </div>
  );
}
export function Back({
  href = base,
  children = "Compras extranjeras",
}: {
  href?: string;
  children?: ReactNode;
}) {
  return (
    <Button asChild className="w-fit" size="sm" variant="ghost">
      <Link href={href}>
        <ArrowLeft />
        {children}
      </Link>
    </Button>
  );
}
export const numberValue = (v: string | number | null | undefined) =>
  Number(v ?? 0).toLocaleString("es-HN", { maximumFractionDigits: 6 });
