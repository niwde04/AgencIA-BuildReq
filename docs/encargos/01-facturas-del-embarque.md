# Encargo 01: consolidar las facturas del embarque

## Contexto

BuildReq (React + tRPC + Postgres) tiene un módulo de compras extranjeras. Una **nacionalización** (tabla `foreignShipments`, también llamada embarque) junta recepciones de órdenes extranjeras y gastos de importación, y calcula el costo nacionalizado en lempiras por artículo y por proyecto.

Hoy la tasa de cambio sale de un selector, `rateSource` (`receipt` o `transit`). Ese selector toma la tasa de la orden de compra o la del documento en tránsito, que es uno solo por orden. El negocio decidió lo siguiente:

1. **La tasa de cambio es la de cada factura del proveedor, según su fecha.** Una nacionalización consolida **varias facturas**: una factura del proveedor por cada recepción incluida, con su propio número, fecha y tasa, más las facturas de gastos de importación (los cargos, cada uno con su documento de soporte). El selector `rateSource` desaparece.
2. **Costos ya no revisa ni redistribuye el embarque.** El ajuste por consumo se hará en otro módulo, al cierre del mes. El flujo del embarque queda así: Compras lo arma y lo envía a Contabilidad, y Contabilidad lo contabiliza. Desaparecen la acción `approve` (la aprobación de Costos) y la redistribución por consumo del embarque (`saveConsumption`).

## Reglas

- **Puede crear o modificar:**
  - `shared/foreign-purchases.ts` y `shared/foreign-shipment-invoices.ts` (nuevo).
  - `server/foreignPurchases.ts` y `server/routers/foreignPurchases.ts`.
  - `drizzle/20261217000100_foreign_shipment_invoices.sql` (nuevo) y `drizzle/foreign-purchases-schema.ts`.
  - `scripts/migrate-foreign-purchases.ts` (agregar la migración nueva a su lista).
  - `scripts/test-foreign-purchases-db.ts`, `scripts/test-foreign-receipt-stock-db.ts` y `scripts/test-virtual-invoice-consumption-db.ts`: adaptarlos al flujo nuevo sin debilitar lo que verifican del stock, las tasas, el redondeo, los permisos y la contabilización.
  - `client/src/components/foreign-purchases/Shipment.tsx`.
  - `client/src/components/foreign-purchases/ConsumptionReview.tsx`: puede borrarse si queda sin uso. **No borre** `ConsumptionEditor.tsx`, porque lo usa otro módulo.
  - `server/erpSync/foreignPilot.ts`, solo si deja de compilar.
- **No debe tocar:**
  - `server/foreignShipmentInvoices.test.ts` ni nada en `docs/encargos/`.
  - Las migraciones existentes (`drizzle/20261210*.sql`).
  - El flujo de recepciones y facturas: `server/routers/receipts.ts`, `client/src/pages/Recepciones.tsx`, `client/src/pages/Facturas.tsx`.
  - `server/virtualInvoiceConsumption.ts` y `client/src/components/foreign-purchases/VirtualInvoiceReview.tsx`, que corresponden a otro encargo.
- **Dependencias:** ninguna nueva.
- **Textos visibles:** español, trato de usted, como el resto del módulo (por ejemplo «Indique la referencia…»).
- **Convenciones:**
  - Migración: copie el estilo de `drizzle/20261210000400_foreign_purchases.sql`. Debe ser idempotente (`IF NOT EXISTS`), estar envuelta en `BEGIN; … COMMIT;`, tener RLS activado, quitar permisos a `anon` y `authenticated`, y conceder a `service_role` como las tablas vecinas.
  - Montos con aritmética decimal en `bigint`, como `shared/foreign-purchase-cost.ts`; nunca `number` para dinero.

## Qué construir

### 1. Datos: una factura del proveedor por recepción del embarque

Migración `drizzle/20261217000100_foreign_shipment_invoices.sql`:

```sql
CREATE TABLE IF NOT EXISTS public."foreignShipmentInvoices" (
  "shipmentId" integer NOT NULL,
  "receiptId" integer NOT NULL,
  reference varchar(100) NOT NULL CHECK (btrim(reference) <> ''),
  "documentDate" date NOT NULL,
  "exchangeRate" numeric(18,8) NOT NULL CHECK ("exchangeRate" > 0),
  PRIMARY KEY ("shipmentId", "receiptId"),
  FOREIGN KEY ("shipmentId", "receiptId")
    REFERENCES public."foreignShipmentReceipts"("shipmentId", "receiptId") ON DELETE CASCADE
);
```

En la misma migración:

- `foreignShipments."rateSource"` pasa a admitir NULL. Elimine su restricción CHECK, si existe, de forma idempotente. El código nuevo no lee ni escribe esa columna; los embarques nuevos la dejan en NULL.
- No agregue triggers nuevos.

Refleje la tabla y el cambio de columna en `drizzle/foreign-purchases-schema.ts`. Agregue la migración a la lista de `scripts/migrate-foreign-purchases.ts`. Las pruebas de base que aplican migraciones deben aplicar también esta, dos veces, como hacen con las otras.

### 2. Función pura `shared/foreign-shipment-invoices.ts`

```ts
export type SupplierInvoiceInput = {
  receiptId: number;
  receiptNumber: string;
  orderNumber: string;
  reference: string;
  documentDate: string; // YYYY-MM-DD
  currency: "USD" | "HNL";
  exchangeRate: string; // lempiras por USD; "1" en HNL
  lines: { quantity: string; unitPrice: string }[];
};
export type ChargeInvoiceInput = {
  document: string;
  tagName: string;
  orderNumber: string | null; // null = el gasto aplica a todo el embarque
  amount: string; // bruto en HNL
  recoverableTax: string; // ISV recuperable en HNL
};
export type ConsolidatedShipmentInvoices = {
  supplier: (Omit<SupplierInvoiceInput, "lines"> & {
    amountCurrency: string;
    amountHnl: string;
  })[];
  charges: (ChargeInvoiceInput & { costHnl: string })[];
  totals: { merchandiseHnl: string; chargesHnl: string; totalHnl: string };
};
export const SUPPLIER_INVOICE_REQUIRED =
  "Registre la factura del proveedor de cada recepción: número, fecha y tasa.";
export function consolidateShipmentInvoices(
  supplier: SupplierInvoiceInput[],
  charges: ChargeInvoiceInput[]
): ConsolidatedShipmentInvoices;
```

Reglas:

- **Por línea:**
  - `round2(quantity × unitPrice)` se suma a `amountCurrency`.
  - `round2(quantity × unitPrice × exchangeRate)` se suma a `amountHnl`.
  - `round2` es redondeo half-up a centavos, igual al cálculo de la base en `calculateForeignPurchaseCost`. Así, `totals.merchandiseHnl` coincide al centavo con la base del snapshot del embarque.
- **Gastos:** `costHnl = amount − recoverableTax`.
- **Totales:**
  - `merchandiseHnl = Σ amountHnl`
  - `chargesHnl = Σ costHnl`
  - `totalHnl = merchandiseHnl + chargesHnl`
- **Formato:** todo importe se devuelve como texto con exactamente 2 decimales (`"2400.00"`). Se conserva el orden de entrada.
- **Error:** si una factura del proveedor tiene `reference` vacía o solo con espacios, una `documentDate` que no es una fecha válida `YYYY-MM-DD`, o `exchangeRate` no positiva, lance `Error(SUPPLIER_INVOICE_REQUIRED)`.

### 3. Validación compartida (`shared/foreign-purchases.ts`)

- **`shipmentInput`:**
  - Elimine `rateSource`.
  - Agregue `invoices: z.array(z.object({ receiptId: foreignId, reference: z.string().trim().min(1).max(100), documentDate: date, exchangeRate: positive(9, 8) })).min(1).max(80)`. Use los mismos validadores que `transitInput`.
- **`shipmentAction.action`:** queda `z.enum(["submit", "return", "post"])`.
- **`consumptionInput`:** elimínelo si queda sin uso.

### 4. Servidor (`server/foreignPurchases.ts` y su router)

- **`saveShipment`:**
  - Exige exactamente una entrada de `invoices` por cada `receiptIds`, sin repetidas ni sobrantes. Si no se cumple, falla con «Cada recepción del embarque debe tener una sola factura del proveedor.»
  - Guarda las facturas en `foreignShipmentInvoices` dentro de la misma transacción, reemplazando las anteriores del embarque.
  - En recepciones en HNL guarda la tasa 1, sin importar el valor recibido.
- **`readSources`:**
  - La tasa de cada línea es `1` si la recepción es en HNL; si no, la de `foreignShipmentInvoices` de esa recepción en ese embarque.
  - Si falta, falla con `SUPPLIER_INVOICE_REQUIRED`.
  - Ya no recibe `rateSource`.
- **`getShipment`:**
  - Devuelve, además de lo actual, `invoices: ConsolidatedShipmentInvoices`, armado con `consolidateShipmentInvoices` sobre las mismas líneas del cálculo.
  - Devuelve también `receiptInvoices: { receiptId, reference, documentDate, exchangeRate, currency }[]` para el formulario.
  - `totals.totalHnl` y `invoices.totals.totalHnl` deben ser iguales.
  - Ya no devuelve `rateSource` ni `availableProjects`.
- **`eligibleReceipts`:** cada recepción trae `currency` y sugerencias para el formulario:
  - `suggestedReference = receipts.invoiceNumber ?? documento en tránsito.reference ?? ""`
  - `suggestedDocumentDate = receipts.documentDate::date ?? documento en tránsito.documentDate ?? null`
  - `suggestedExchangeRate`: `"1"` en HNL. En USD, la tasa del documento en tránsito de su orden si existe; si no, la tasa de la recepción.
- **`transition`:**
  - **`submit`:** `draft → approved`, con capacidad `prepare`. Debe hacer las validaciones que hoy hace `approve` (proyecto destino inactivo, etiqueta sin cuenta, recepciones válidas) y guardar el snapshot. Su evento se registra como `submit`.
  - **`return`:** `approved → draft` (capacidad `post`) y `review → draft` (capacidad `prepare` o `post`, solo para embarques antiguos que quedaron en revisión).
  - **`post`:** sin cambios.
  - **Acción `approve`:** deja de existir.
- **Lo que se elimina:**
  - `saveConsumption` y su procedimiento en el router.
  - La lectura de `foreignConsumptionAllocations` en el cálculo: el importe por proyecto sigue las cantidades recibidas.
  - La tabla `foreignConsumptionAllocations` no se borra.
- **Gates SQL de facturas:** no cambian. Una factura de recepción pasa a `pendiente_contabilizar` con el embarque `approved` y a `registrada` solo con `posted`.

### 5. Pantalla (`client/src/components/foreign-purchases/Shipment.tsx`)

- **«Datos del embarque»:** solo queda «Referencia del embarque». Se elimina el campo «Fuente de la tasa de cambio».
- **Factura de cada recepción.** Debajo de cada recepción elegida en «Recepciones del embarque» aparece un bloque «Factura del proveedor» con tres campos:
  - «Número de factura» (`id="invoice-reference-<receiptId>"`).
  - «Fecha del documento» (`type="date"`, `id="invoice-date-<receiptId>"`).
  - «Tasa en HNL por USD» (`id="invoice-rate-<receiptId>"`).

  Los campos se llenan con las sugerencias de `eligibleReceipts` o con lo guardado. En HNL la tasa muestra 1 y queda deshabilitada. Al guardar, si falta un dato, aparece «Registre la factura del proveedor de cada recepción: número, fecha y tasa.» y no se envía nada.
- **Panel nuevo «Facturas del embarque».** Usa el mismo componente `Contents` que los demás paneles y aparece en el detalle del embarque, antes de «Costo nacionalizado». Lleva dos tablas y un pie:
  - **«Facturas del proveedor».** Columnas: Factura, Orden y recepción, Fecha, Monto (moneda y `amountCurrency`), Tasa, En L (`amountHnl`).
  - **«Facturas de gastos».** Columnas: Documento, Etiqueta, Aplica a («Todo el embarque» o el número de orden), Bruto L, ISV recuperable, Al costo.
  - **Pie.** Tres renglones: «Mercancía», «Gastos al costo» y **«Costo nacionalizado»** (en negrita) con `invoices.totals`.
- **Texto de la tasa.** Se elimina «Tasa aplicada desde…». Donde hoy se muestra la tasa de cada recepción, se muestra «Factura <reference> · tasa <exchangeRate>».
- **Botones y estados:**
  - En borrador, el botón de envío se llama «Enviar a Contabilidad».
  - Se eliminan «Aprobar reparto» y «Redistribuir costo por consumo».
  - Etiquetas de estado: `draft` «Borrador», `review` «En revisión (anterior)», `approved` «Enviado a Contabilidad», `posted` «Contabilizado».
- **Modal «Contabilizar nacionalización»:**
  - «Importe por proyecto de consumo» pasa a «Importe por proyecto».
  - La casilla dice «Confirmo las facturas, las tasas, los cargos, el impuesto recuperable, el costo total y el importe por proyecto de este embarque.»
- **Historial:** sigue mostrando los eventos antiguos, incluidos los de redistribución.

## Errores y casos borde

| Situación | Resultado | Texto visible |
|---|---|---|
| Falta número, fecha o tasa de una factura del proveedor | No se guarda | «Registre la factura del proveedor de cada recepción: número, fecha y tasa.» |
| `invoices` con una recepción repetida, sobrante o faltante | No se guarda | «Cada recepción del embarque debe tener una sola factura del proveedor.» |
| Recepción en HNL | Tasa 1, campo deshabilitado | — |
| Se quita una recepción del embarque | Su factura se borra (cascade) | — |
| Acción `approve` enviada al servidor | Rechazada por validación | — |
| Embarque antiguo en `review` | Compras o Contabilidad lo devuelven a borrador | — |

## Criterios de aceptación

1. `node_modules/.bin/vitest run server/foreignShipmentInvoices.test.ts server/foreignPurchaseCost.test.ts` pasa completo.
2. `node_modules/.bin/tsc --noEmit -p .` termina sin errores.
3. Con `FOREIGN_TEST_ADMIN_URL=postgresql://postgres@127.0.0.1:55432/postgres`, `node_modules/.bin/tsx scripts/test-foreign-purchases-db.ts` pasa, y su script actualizado verifica al menos lo siguiente:
   - Un embarque con dos recepciones en USD de órdenes distintas, con facturas de tasas 26.5 y 27.1, calcula la base de cada línea con la tasa de su factura y no con la de la orden (27.0405).
   - Guardar sin la factura de una recepción falla con el texto exacto del caso borde.
   - `submit` deja el embarque en `approved`. Contabilidad lo contabiliza con `post`. La acción `approve` ya no existe.
   - `getShipment(...).invoices.totals.totalHnl` es igual a `totals.totalHnl`.
   - El stock físico sigue intacto, como hoy.
4. `node_modules/.bin/tsx scripts/test-foreign-receipt-stock-db.ts`, con `FOREIGN_STOCK_TEST_ADMIN_URL` igual a la URL anterior, también pasa.
5. Con un embarque en borrador, los bloques «Factura del proveedor» se ven debajo de cada recepción, ya no existe el selector de la tasa, y el panel «Facturas del embarque» suma lo mismo que «Costo nacionalizado».

Si en su entorno no puede conectarse a `127.0.0.1:55432`, dígalo en el informe. Las pruebas de base las correrá el revisor.

## Fuera de alcance

- La revisión de consumo por factura (`virtualInvoiceConsumption`) y su gate SQL: corresponden a otro encargo.
- El cierre mensual de bodega virtual.
- Cambiar la tasa de la recepción o de la factura en Recepciones o en Facturas.
- Enviar algo a SAP.

## Rondas de corrección

### Ronda 2: embarques antiguos y formato del panel

Hallazgos de la revisión (diff y uso en el navegador):

1. **Embarques antiguos ya enviados o contabilizados (`approved` o `posted`).** Su `snapshot` no trae `invoices`. Hoy `shipmentData` lo recalcula y `getShipment` falla con `SUPPLIER_INVOICE_REQUIRED`, porque esos embarques no tienen filas en `foreignShipmentInvoices`.
   - **Qué se espera:** si existe `snapshot` y no trae `invoices`, se usa el snapshot guardado sin recalcular. Se le agrega:
     - `invoices` con `supplier: []`;
     - en `charges`, los gastos del snapshot consolidados como en `consolidateShipmentInvoices`;
     - `totals: { merchandiseHnl: snapshot.totals.baseHnl, chargesHnl: snapshot.totals.chargesHnl, totalHnl: snapshot.totals.totalHnl }`.
   - **Bandera:** `getShipment` devuelve `legacyInvoices: true`; en los demás casos, `false`.
   - **Panel «Facturas del embarque»:** muestra arriba «Este embarque se calculó antes de registrar las facturas del proveedor por separado. Se muestran las tasas con las que se calculó.» y, en lugar de la tabla de facturas del proveedor, lista `snapshot.rates` («REC-0034 · tasa 25.0000»).
   - **`post`:** un embarque antiguo en `approved` se sigue pudiendo contabilizar con su snapshot.
   - **Prueba de base** (en `scripts/test-foreign-purchases-db.ts`): quite con SQL la clave `invoices` del snapshot de un embarque `approved` (`snapshot = snapshot - 'invoices'`) y verifique que `getShipment` responde, con `legacyInvoices` en `true` y `invoices.totals.totalHnl` igual a `totals.totalHnl`, y que Contabilidad lo contabiliza con `post`.
2. **Montos.** En «Facturas del embarque», los importes de las columnas En L, Bruto L, ISV recuperable y Al costo se muestran con el mismo formateador de dinero que los totales del panel, con separador de miles (`L 2,400.00`). El monto en moneda queda como hoy (`USD 96.00`), pero con separador de miles.
3. **Fechas.** La fecha de cada factura se muestra como `dd/mm/aaaa` (`10/12/2026`), como el resto de la app. El campo de fecha del formulario sigue siendo `type="date"`.
4. **Tasas.** Exporte desde `shared/foreign-shipment-invoices.ts` la función `formatExchangeRate(value: string): string` y úsela en todos los lugares donde se muestra una tasa: el panel, el texto «Factura … · tasa …», el modal de contabilizar y el valor sugerido que precarga el campo «Tasa en HNL por USD».
   - Muestra al menos 4 decimales y quita los ceros sobrantes después del cuarto: `"25.00000000"` → `"25.0000"`, `"24.5"` → `"24.5000"`, `"24.81234567"` → `"24.81234567"`, `"1"` → `"1.0000"`.
   - Las pruebas nuevas están en `server/foreignShipmentInvoices.test.ts` (bloque `formatExchangeRate`).
