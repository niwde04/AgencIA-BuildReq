# Encargo 02: mapeadores BR → ERP Sync

## Contexto

BuildReq (BR) envía documentos a SAP Business One a través de ERP Sync. El cliente HTTP ya existe: `server/erpSync/client.ts`, con los tipos en `server/erpSync/types.ts`.

Este encargo crea **funciones puras** que convierten datos de BR en los cuerpos que espera ERP Sync. Si falta información, devuelven errores comprensibles. No leen la base de datos ni llaman a la red.

Hay tres reglas de negocio, confirmadas por el responsable de SAP:

- Un ítem de ERP Sync es un **grupo financiero** de BR, no un artículo.
- Las líneas de factura y de nota de crédito se envían **sumarizadas**: una línea por grupo financiero **y** código de impuesto. El total de cada línea es la suma de los totales de BR.
- Las retenciones se envían por porcentaje. Cada línea lleva el grupo financiero de la retención.

El análisis completo está en `docs/integracion-sap-erp-sync.md`, sección 3.1.

## Reglas

- **Puede crear:**
  - `server/erpSync/money.ts`
  - `server/erpSync/mappers.ts`
- **No debe tocar:**
  - `server/erpSync/*.test.ts`
  - `server/erpSync/client.ts`
  - `server/erpSync/types.ts` (solo importar)
  - `docs/`
  - nada fuera de `server/erpSync/`
- **Dependencias:** ninguna nueva.
- **Aritmética de dinero:**
  - Nunca usar `number` para sumar montos. Usar `bigint` en diezmilésimos (4 decimales), como se describe en `money.ts`.
  - Los montos de BR llegan como `string` con hasta 4 decimales (`"1150.0000"`).
- **Convenciones:** TypeScript estricto, ESM, imports relativos sin extensión, exports con nombre, textos en español.

## Qué construir

### `server/erpSync/money.ts`

```ts
/** Convierte "1150.5", "-3.1234", "0" a diezmilésimos. Lanza Error si no es un decimal válido con hasta 4 decimales. */
export function toTenThousandths(value: string): bigint;
/** Redondea diezmilésimos a centavos, mitad lejos de cero, y devuelve "1150.50", "-0.01", "0.00". */
export function formatCents(tenThousandths: bigint): string;
/** "1.0000" -> "1", "12.5000" -> "12.5", "0.2500" -> "0.25". Lanza Error si no es decimal válido. */
export function normalizePercentage(value: string): string;
```

**`toTenThousandths`:**

- Acepta un signo `-` opcional, dígitos y, como máximo, un punto con 1 a 4 decimales. Ignora los espacios de los extremos.
- Rechaza con `Error("Monto inválido: <valor>")`: `""`, `"abc"`, `"1.23456"`, `"1,5"`, `"1e3"`, `"."`.

**`formatCents`:**

- Siempre devuelve dos decimales.
- Redondea mitad lejos de cero: `50` (0.0050) → `"0.01"`; `-50` → `"-0.01"`; `49` → `"0.00"`; `150` (0.0150) → `"0.02"`.
- `0` y los resultados que redondean a cero se devuelven como `"0.00"`, nunca `"-0.00"`.

### `server/erpSync/mappers.ts`

```ts
import type { NewSupplier, SupplierView, NewItem, NewInvoice, NewInvoiceLine, DocumentFiscalInfo,
  RetentionInput, CreditInput, PaymentInput, ReconciliationInput } from "./types";

export type MapResult<T> = { ok: true; payload: T } | { ok: false; errors: string[] };

export type BrFiscalData = {
  fiscalNumber: string | null;
  authorizationCode: string | null; // CAI
  rangeStart: string | null;
  rangeEnd: string | null;
  issuanceDeadline: string | null;  // "YYYY-MM-DD"
};

export type BrDocumentLine = {
  itemCode: string;                          // artículo SAP de BR (solo para mensajes)
  financialGroupCode: string | null;
  financialGroupDescription: string | null;
  taxCode: string;                           // código de impuesto de BR: "isv_15", "exe", …
  total: string;                             // total de la línea con impuesto, hasta 4 decimales
};

export function mapSupplier(input: {
  supplierCode: string | null; name: string | null; rtn: string | null;
  isActive: boolean; isLocal: boolean | null;
}): MapResult<NewSupplier>;

/** Campos que difieren entre lo local y lo que ya tiene ERP Sync, en este orden fijo: name, is_local, is_active, federal_tax_id. */
export function diffSupplier(local: NewSupplier, remote: SupplierView): string[];

export function mapFinancialGroupItem(input: {
  financialGroupCode: string; financialGroupDescription: string;
  isActive: boolean; sapAccountCode: string | null;
}): MapResult<NewItem>;

export function summarizeLines(
  lines: BrDocumentLine[],
  taxErpCodes: Record<string, string>
): MapResult<NewInvoiceLine[]>;

export function mapInvoice(input: {
  code: string | null;               // invoices.invoiceDocumentNumber
  currency: string;                  // "HNL" | "USD" | …
  supplierErpId: string;
  supplierName: string | null;
  supplierRtn: string | null;
  projectCode: string | null;        // projects.sapProjectCode
  postingDate: string | null;        // "YYYY-MM-DD"
  dueDate: string | null;            // "YYYY-MM-DD"
  fiscal: BrFiscalData;
  lines: BrDocumentLine[];
  taxErpCodes: Record<string, string>;
}): MapResult<NewInvoice>;

export function mapCreditNote(input: {
  code: string | null; currency: string; supplierErpId: string;
  invoiceErpId: string | null; projectCode: string | null;
  postingDate: string | null; dueDate: string | null;
  fiscal: BrFiscalData; lines: BrDocumentLine[]; taxErpCodes: Record<string, string>;
}): MapResult<CreditInput>;

export function mapRetention(input: {
  code: string | null;                 // número del comprobante de retención en BR
  invoiceErpId: string;
  projectCode: string | null;
  postingDate: string | null;
  dueDate: string | null;
  fiscal: BrFiscalData;
  lines: Array<{ retentionTaxCode: string; ratePercent: string; amount: string }>;
  retentionGroups: Record<string, { code: string; description: string }>; // "RT01" -> grupo financiero
}): MapResult<{ body: RetentionInput; expectedTotal: string }>;

export function compareRetentionTotal(
  expected: string,
  remote: string
): { matches: boolean; difference: string };

export function mapPayment(input: {
  code: string | null; supplierErpId: string; projectCode: string | null; currency: string;
  postingDate: string | null; transferDate: string | null;
  bankReference: string | null; transferAccount: string | null;
  total: string;
  allocations: Array<{ invoiceErpId: string; amount: string }>;
}): MapResult<PaymentInput>;

export function mapReconciliation(input: {
  externalReference: string | null; supplierErpId: string; projectCode: string | null;
  currency: string; reconDate: string | null;
  documents: Array<{ type: "invoice" | "credit_note" | "payment"; erpId: string; amount: string }>;
}): MapResult<ReconciliationInput>;
```

## Comportamiento

### Reglas comunes

- **Errores:**
  - Cada función junta **todos** los errores que encuentre, sin detenerse en el primero, y los devuelve en el orden en que aparecen en esta especificación.
  - Un mismo mensaje no se repite.
  - Si hay al menos un error, devuelve `{ ok: false, errors }` y no arma el `payload`.
- **Textos:** se recortan los espacios de los extremos. Un texto vacío después de recortar cuenta como ausente (`null`).
- **Fechas:** se validan con `/^\d{4}-\d{2}-\d{2}$/`.
- **Moneda:**
  - ERP Sync no tiene campo de moneda en facturas, notas ni retenciones.
  - `mapInvoice` y `mapCreditNote` solo aceptan `currency === "HNL"`.
  - Con otra moneda, el error es `"Las facturas en <currency> todavía no se pueden enviar: ERP Sync no tiene campo de moneda."`. En `mapCreditNote`, el texto dice «notas de crédito» en lugar de «facturas».
- **Datos fiscales** (`fiscal`):
  - Si los cinco campos son `null` o vacíos → `fiscal_info: null`.
  - Si están los cinco → `{ fiscal_number, authorization_code, fiscal_range_start, fiscal_range_end, issuance_deadline }`.
  - Si faltan algunos → error `"Los datos fiscales están incompletos: faltan <lista>."`. La lista usa los nombres de BR separados por `", "`, en este orden: `fiscalNumber`, `authorizationCode`, `rangeStart`, `rangeEnd`, `issuanceDeadline`.
  - Si `issuanceDeadline` está presente pero no tiene el formato de fecha, el error es `"La fecha límite de emisión no es válida."`.

### `mapSupplier`

Errores posibles, en este orden:

| Condición | Mensaje |
| --- | --- |
| Falta el código | `"El proveedor no tiene código."` |
| Falta el nombre | `"El proveedor <código> no tiene nombre."` (si no hay código, `<código>` es `"sin código"`) |
| `isLocal === null` | `"Falta indicar si el proveedor <código> es local o extranjero."` |

El `payload` es:

```ts
{ code, name, is_active: isActive, is_local: isLocal, federal_tax_id: rtn }
```

`rtn` va recortado, o `null` si está vacío.

### `diffSupplier`

Compara `name`, `is_local`, `is_active` y `federal_tax_id`. Para `federal_tax_id`, `null`, `undefined` y `""` se consideran iguales entre sí. Devuelve los nombres de los campos distintos, en ese orden fijo.

### `mapFinancialGroupItem`

- Error si falta la cuenta: `"El grupo financiero <código> no tiene cuenta SAP."`.
- `payload`:

  ```ts
  { code, description, is_active, sap_account_code, invoice_eligible: true, credit_note_eligible: true }
  ```

  `description` va recortada.

### `summarizeLines`

1. **Sin líneas:** error `"El documento no tiene líneas."`.
2. **Validación de cada línea de BR:**
   - Sin `financialGroupCode`: error `"El artículo <itemCode> no tiene grupo financiero."`. Un mismo `itemCode` produce un solo mensaje.
   - `taxCode` que no está en `taxErpCodes`: error `"El impuesto <taxCode> no tiene código ERP."`.
   - `total` inválido según `toTenThousandths`: error `"El total del artículo <itemCode> no es un monto válido."`.
3. **Agrupación:**
   - La llave es `financialGroupCode` + código ERP de impuesto.
   - Los grupos salen en el orden en que aparece por primera vez su llave en `lines`.
   - Por cada grupo:
     - `item_code` es el grupo financiero.
     - `item_description` es la `financialGroupDescription` recortada; si falta, el código del grupo.
     - `quantity` es `"1"`.
     - `tax_code` es el código ERP del impuesto.
     - `gross_total` es `formatCents(suma en diezmilésimos)`. Solo se redondea **la suma**, nunca cada línea.
Los pasos 4 y 5 solo se ejecutan si los pasos 1 y 2 no produjeron errores.

4. **Grupos con suma negativa:** error `"El grupo <grupo> con impuesto <códigoERP> suma un total negativo (<monto>)."`.
5. **Grupos que redondean a `"0.00"`:** se omiten. Si no queda ninguno, el error es `"El documento no tiene montos que enviar."`.
6. **Líneas del `payload`:** no llevan `line_total`; el modo es siempre `gross_total`.

### `mapInvoice`

Errores posibles, en este orden:

1. Falta `code`: `"La factura no tiene número BuildReq."`.
2. Moneda distinta de HNL (regla común).
3. `supplierErpId` vacío: `"El proveedor todavía no está registrado en ERP Sync."`.
4. Falta `projectCode`: `"La factura no tiene código de proyecto SAP."`.
5. `postingDate` ausente o con formato inválido: `"Falta la fecha de contabilización."`.
6. `dueDate` ausente o con formato inválido: `"Falta la fecha de vencimiento."`.
7. Errores de datos fiscales.
8. Errores de `summarizeLines`.

El `payload` es:

```ts
{ code, supplier_id, supplier_name, supplier_federal_tax_id, project, posting_date, due_date, fiscal_info, lines }
```

`supplier_name` y `supplier_federal_tax_id` van recortados, o `null` si están vacíos.

### `mapCreditNote`

Funciona igual que `mapInvoice`, con cuatro diferencias:

- Si falta el código, el error es `"La nota de crédito no tiene número BuildReq."`.
- Si falta el proyecto, el error es `"La nota de crédito no tiene código de proyecto SAP."`.
- Se agrega `invoice_id: invoiceErpId` (puede ser `null`).
- No lleva `supplier_name` ni `supplier_federal_tax_id`.

### `mapRetention`

Errores posibles, en este orden:

1. Falta `code`: `"La retención no tiene número de comprobante."`.
2. `invoiceErpId` vacío: `"La factura de la retención todavía no está registrada en ERP Sync."`.
3. Falta `projectCode`: `"La retención no tiene código de proyecto SAP."`.
4. Fechas: los mismos textos que en `mapInvoice`.
5. Errores de datos fiscales.
6. Sin líneas: `"La retención no tiene líneas."`.
7. Errores de cada línea. Las líneas se revisan en orden y, dentro de cada una, en este orden:
   - `retentionTaxCode` que no está en `retentionGroups`: `"La retención <código> no tiene grupo financiero asignado."`.
   - `ratePercent` inválido o ≤ 0: `"El porcentaje de la retención <código> no es válido."`.
   - `amount` inválido: `"El monto de la retención <código> no es válido."`.

El `payload` es:

```ts
{ body: { code, invoice_id, project, posting_date, due_date, fiscal_info, lines }, expectedTotal }
```

- Cada línea de `body.lines` es `{ item_code: grupo.code, item_description: grupo.description, percentage: normalizePercentage(ratePercent) }`.
- Hay una línea de ERP Sync por cada línea de entrada, sin agrupar.
- `expectedTotal` es `formatCents(suma de amount)`.

### `compareRetentionTotal`

- `difference` es `formatCents(remote − expected)`.
- `matches` es `true` si el valor absoluto de la diferencia es ≤ 0.01.

### `mapPayment`

Errores posibles, en este orden:

1. Falta `code`: `"El pago no tiene número BuildReq."`.
2. `supplierErpId` vacío: `"El proveedor todavía no está registrado en ERP Sync."`.
3. Fechas inválidas:
   - `postingDate`: `"Falta la fecha de contabilización."`.
   - `transferDate`: `"Falta la fecha de la transferencia."`.
4. Falta `bankReference`: `"El pago no tiene referencia bancaria."`.
5. Falta `transferAccount`: `"Falta la cuenta bancaria de origen del pago."`.
6. `total` inválido o ≤ 0: `"El total del pago no es válido."`.
7. Una asignación con `amount` inválido o < 0: `"Una asignación del pago no tiene un monto válido."`.
8. La suma de asignaciones supera el total (solo se revisa si el total y todas las asignaciones son válidos): `"Las asignaciones (<suma>) superan el total del pago (<total>)."`. Ambos montos van con `formatCents`.

El `payload` es:

```ts
{ code, supplier_id, project, currency, posting_date, transfer_date, bank_transfer_reference, transfer_account, total, allocations }
```

- `total` va con `formatCents`.
- `project` puede ser `null`.
- `allocations` es `[{ invoice_id, amount }]` con `formatCents`. Se omiten las asignaciones que redondean a `"0.00"`.
- Sin asignaciones, el pago es un anticipo y es válido.

### `mapReconciliation`

En la entrada, `amount` es una **magnitud positiva**. El signo lo pone el mapeador:

- `invoice`: positivo.
- `credit_note` y `payment`: negativo.

Errores posibles, en este orden:

1. Falta `externalReference`: `"La conciliación no tiene referencia."`.
2. `supplierErpId` vacío: `"El proveedor todavía no está registrado en ERP Sync."`.
3. Falta `projectCode`: `"La conciliación no tiene código de proyecto SAP."`.
4. `reconDate` presente con formato inválido: `"La fecha de la conciliación no es válida."`. Si es `null`, se envía `null`.
5. Un documento con `amount` inválido o ≤ 0: `"Un documento de la conciliación no tiene un monto válido."`.
6. No hay al menos una factura y al menos un pago o nota: `"La conciliación necesita al menos una factura y un pago o nota de crédito."`.
7. La suma con signo no es cero (solo se revisa si todos los montos son válidos): `"La conciliación no está balanceada: diferencia <formatCents(suma)>."`.

El `payload` es:

```ts
{ external_reference, supplier_id, project, currency, recon_date, documents }
```

`documents` es `[{ document_type, document_id, amount }]`, con el monto con signo y `formatCents`. Por ejemplo: `"1000.00"` o `"-1000.00"`.

## Criterios de aceptación

1. `npx vitest run server/erpSync` pasa completo, incluidas las pruebas del cliente que ya existen.
2. `npx tsc --noEmit -p .` no muestra errores nuevos en `server/erpSync/`.
3. No hay ningún `parseFloat`, `Number(` ni `toFixed` aplicado a montos en `money.ts` ni en `mappers.ts`.

## Fuera de alcance

- La lectura de datos de la base, las colas y el worker.
- La retención de calidad.
- Las facturas en dólares: quedan bloqueadas con el mensaje indicado.
