import { useState } from "react";
import { trpc } from "@/lib/trpc";

export function InvoiceFinancialPreview({ invoiceId }: { invoiceId: number }) {
  const [open, setOpen] = useState(false);
  const preview = trpc.erpSync.invoiceClassificationPreview.useQuery(
    { invoiceId },
    { enabled: open }
  );
  return (
    <details
      onToggle={event => setOpen(event.currentTarget.open)}
      className="min-w-0 space-y-2"
    >
      <summary className="cursor-pointer font-semibold">
        Vista previa contable SAP
      </summary>
      {preview.isLoading && (
        <p className="text-sm">Consultando los grupos de la factura…</p>
      )}
      {preview.error && (
        <p role="alert" className="text-sm text-destructive">
          {preview.error.message}
        </p>
      )}
      {preview.data && (
        <>
          {preview.data.pilot && (
            <p className="text-sm">
              Piloto de grupos financieros. El envío a SAP está pendiente de
              autorización.
            </p>
          )}
          {preview.data.groups.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    {[
                      "Grupo financiero",
                      "Nivel 2",
                      "Nivel 4",
                      "Cuenta SAP",
                      "Impuesto",
                      `Total (${preview.data.currency})`,
                    ].map(header => (
                      <th key={header} scope="col" className="px-2 py-1.5">
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.data.groups.map((group, index) => (
                    <tr className="border-t" key={index}>
                      <td className="px-2 py-1.5">{group.description}</td>
                      <td className="px-2 py-1.5">{group.level2Code ?? "—"}</td>
                      <td className="px-2 py-1.5">{group.level4Code ?? "—"}</td>
                      <td className="px-2 py-1.5">
                        {group.sapAccountCode ?? "Sin asignar"}
                      </td>
                      <td className="px-2 py-1.5">{group.taxCode}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">
                        {group.total}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm">La factura no tiene líneas de artículos.</p>
          )}
          {preview.data.messages.map(message => (
            <p
              key={message}
              className="text-sm text-amber-800 dark:text-amber-300"
            >
              {message}
            </p>
          ))}
        </>
      )}
    </details>
  );
}
