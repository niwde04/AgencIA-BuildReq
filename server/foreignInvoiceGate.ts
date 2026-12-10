import { TRPCError } from "@trpc/server";

export function rethrowForeignInvoiceGate(error: unknown): never {
  const cause = (error as { cause?: unknown })?.cause ?? error;
  const failure = cause as { code?: string; message?: string };
  if (
    failure?.code === "P0001" &&
    (failure.message ===
      "El superadmin debe aprobar el consumo por proyecto antes de contabilizar esta factura." ||
      failure.message ===
        "Costos debe aprobar la nacionalización antes de avanzar esta factura." ||
      failure.message ===
        "Contabilidad debe confirmar los importes y contabilizar la nacionalización antes de registrar la factura.")
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: failure.message,
    });
  throw error;
}
