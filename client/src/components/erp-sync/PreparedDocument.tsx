import {
  erpSyncKindLabel,
  erpSyncMessageLabel,
  erpTaxLabel,
  formatLempiras,
} from "@/lib/erp-sync-labels";
import type { ReactNode } from "react";

export function payloadRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
export function payloadText(value: unknown): string {
  return typeof value === "string" || typeof value === "number"
    ? erpSyncMessageLabel(String(value))
    : "—";
}
export function documentLabel(row: {
  kind: string;
  entityId: string;
  preparedPayload: unknown;
}) {
  return payloadRecord(row.preparedPayload).code
    ? payloadText(payloadRecord(row.preparedPayload).code)
    : `${erpSyncKindLabel(row.kind)} #${row.entityId}`;
}
const money = (value: unknown) =>
  formatLempiras(typeof value === "string" ? value : undefined);
function Fields({ fields }: { fields: [string, ReactNode][] }) {
  return (
    <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
      {fields.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-sm text-muted-foreground">{label}</dt>
          <dd className="break-words [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
function PayloadTable({
  headers,
  rows,
}: {
  headers: string[];
  rows: ReactNode[][];
}) {
  return (
    <div className="min-w-0 max-w-full overflow-x-auto">
      <table className="w-full min-w-[420px] text-left text-sm">
        <thead>
          <tr>
            {headers.map(h => (
              <th className="p-2" key={h}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr className="border-t" key={i}>
              {row.map((cell, j) => (
                <td
                  className="max-w-xs break-words p-2 [overflow-wrap:anywhere]"
                  key={j}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <p>No hay líneas disponibles.</p>}
    </div>
  );
}
export function PreparedDocument({
  kind,
  payload,
  brTotal,
}: {
  kind: string;
  payload: unknown;
  brTotal?: string;
}) {
  const p = payloadRecord(payload);
  const lines = Array.isArray(p.lines) ? p.lines.map(payloadRecord) : [];
  const fiscal = payloadRecord(p.fiscal_info);
  return (
    <section className="min-w-0 space-y-3">
      <h2 className="font-semibold">Lo que va a llegar a SAP</h2>
      <Fields
        fields={[
          ["Tipo", erpSyncKindLabel(kind)],
          ...(p.project
            ? [["Proyecto", payloadText(p.project)] as [string, ReactNode]]
            : []),
          ...(p.posting_date
            ? [
                ["Fecha de contabilización", payloadText(p.posting_date)] as [
                  string,
                  ReactNode,
                ],
              ]
            : []),
          ...(p.due_date
            ? [
                ["Fecha de vencimiento", payloadText(p.due_date)] as [
                  string,
                  ReactNode,
                ],
              ]
            : []),
        ]}
      />
      {["invoice.create", "credit_note.create", "retention.create"].includes(
        kind
      ) && (
        <>
          <PayloadTable
            headers={
              kind === "retention.create"
                ? ["Grupo", "Descripción", "Porcentaje"]
                : ["Grupo", "Descripción", "Impuesto", "Total"]
            }
            rows={lines.map(line =>
              kind === "retention.create"
                ? [
                    payloadText(line.item_code),
                    payloadText(line.item_description),
                    `${payloadText(line.percentage)} %`,
                  ]
                : [
                    payloadText(line.item_code),
                    payloadText(line.item_description),
                    erpTaxLabel(String(line.tax_code ?? "")),
                    money(line.gross_total),
                  ]
            )}
          />
          {p.fiscal_info != null && (
            <Fields
              fields={[
                ["Número fiscal", payloadText(fiscal.fiscal_number)],
                ["CAI", payloadText(fiscal.authorization_code)],
              ]}
            />
          )}
          {kind === "retention.create" && (
            <p>Total calculado en BuildReq: {formatLempiras(brTotal)}</p>
          )}
        </>
      )}
      {kind === "payment.create" && (
        <>
          <Fields
            fields={[
              ["Total", money(p.total)],
              ["Fecha de transferencia", payloadText(p.transfer_date)],
              ["Referencia bancaria", payloadText(p.bank_transfer_reference)],
              ["Cuenta de origen", payloadText(p.transfer_account)],
            ]}
          />
          <h3 className="font-medium">Asignaciones</h3>
          <PayloadTable
            headers={["Factura", "Monto"]}
            rows={(Array.isArray(p.allocations) ? p.allocations : []).map(
              value => {
                const a = payloadRecord(value);
                return [payloadText(a.invoice_id), money(a.amount)];
              }
            )}
          />
        </>
      )}
      {kind === "supplier.upsert" && (
        <Fields
          fields={[
            ["Código", payloadText(p.code)],
            ["Nombre", payloadText(p.name)],
            ["RTN", payloadText(p.federal_tax_id)],
            [
              "Origen",
              p.is_local === true
                ? "Local"
                : p.is_local === false
                  ? "Extranjero"
                  : "—",
            ],
          ]}
        />
      )}
      {kind === "item.upsert" && (
        <Fields
          fields={[
            ["Código", payloadText(p.code)],
            ["Descripción", payloadText(p.description)],
            ["Cuenta SAP", payloadText(p.sap_account_code)],
          ]}
        />
      )}
      {kind === "reconciliation.create" && (
        <p>Consulte la copia del documento en Datos técnicos.</p>
      )}
    </section>
  );
}
