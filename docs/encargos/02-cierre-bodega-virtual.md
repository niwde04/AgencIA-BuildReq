# Encargo 02: cierre mensual de bodega virtual por consumo

## Contexto

En BuildReq (React + tRPC + Postgres), las compras de varias obras entran a una **bodega virtual** (`warehouses."isSharedWarehouse" = true`) y se reparten por proyecto al comprar. Ese reparto es el planificado: por cantidades en el material, por porcentaje en los servicios.

Al cierre de cada mes, el área de Costos compara lo que entró a la bodega virtual con el reporte de consumo real de cada obra y ajusta el costo por proyecto. Es el **último paso** del proceso y ocurre después de que Contabilidad contabilizó.

Hoy ese ajuste se hace por factura (`server/virtualInvoiceConsumption.ts`) y se hacía por línea de embarque. Este encargo crea el **cierre mensual por bodega virtual**, que lo reemplaza. Otro encargo retirará después la revisión por factura: **no la toque aquí**.

El ajuste **no mueve existencias** ni envía nada a SAP. Registra, por mes y por bodega, cuánto costo asume cada proyecto según su consumo.

## Reglas

- **Puede crear:**
  - `shared/virtual-warehouse-close.ts`
  - `server/virtualWarehouseClose.ts`
  - `server/routers/virtualWarehouseClose.ts`
  - `drizzle/20261217000200_virtual_warehouse_close.sql`
  - `drizzle/virtual-warehouse-close-schema.ts`
  - `client/src/pages/CierreBodegaVirtual.tsx`
  - `scripts/test-virtual-warehouse-close-db.ts`
- **Puede modificar:**
  - `server/routers.ts`: registrar el router.
  - `client/src/App.tsx`: ruta.
  - `client/src/components/DashboardLayout.tsx`: entrada del menú.
  - `drizzle.config.ts`: agregar el esquema.
  - `scripts/migrate-foreign-purchases.ts`: agregar la migración a la lista.
  - `package.json`: solo agregar el script `test:virtual-warehouse-close:db`.
  - `client/src/components/foreign-purchases/ConsumptionEditor.tsx`: solo si hace falta para reutilizarlo sin romper a quien ya lo usa.
- **No debe tocar:**
  - `server/virtualWarehouseClose.test.ts` ni nada en `docs/encargos/`.
  - Las migraciones existentes.
  - `server/virtualInvoiceConsumption.ts`, `VirtualInvoiceReview.tsx` y los flujos de recepciones, facturas y embarques.
- **Dependencias:** ninguna nueva.
- **Textos visibles:** español con trato de usted.
- **Convenciones:**
  - Migración: siga `drizzle/20261210000800_virtual_invoice_consumption.sql`. Debe ser idempotente, ir entre `BEGIN; … COMMIT;`, con RLS, sin permisos para `anon` ni `authenticated`, y con permisos para `service_role`.
  - Servidor: siga `server/virtualInvoiceConsumption.ts` y `server/foreignPurchases.ts`: SQL con `sql\`\``, transacciones, `fail`/`conflict` con TRPCError, revisión optimista.
  - Dinero: use aritmética decimal en `bigint`. Para repartir el costo de una línea entre proyectos, reutilice `calculateConsumptionDistribution` de `shared/foreign-purchase-cost.ts`, con sus mismos mensajes de error.

## Qué construir

### 1. Datos

Migración `drizzle/20261217000200_virtual_warehouse_close.sql`:

```sql
CREATE TABLE IF NOT EXISTS public."virtualWarehouseCloses" (
  id serial PRIMARY KEY,
  period char(7) NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  "warehouseId" integer REFERENCES public.warehouses(id), -- NULL = servicios sin bodega virtual
  status text NOT NULL CHECK (status IN ('draft','approved')),
  revision integer NOT NULL CHECK (revision > 0),
  "approvedSnapshot" jsonb,
  "createdById" integer NOT NULL REFERENCES public.users(id),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "approvedById" integer REFERENCES public.users(id),
  "approvedAt" timestamptz,
  CHECK (status <> 'approved' OR ("approvedSnapshot" IS NOT NULL AND "approvedById" IS NOT NULL AND "approvedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS virtual_warehouse_close_unique
  ON public."virtualWarehouseCloses"(period, coalesce("warehouseId", 0));
CREATE TABLE IF NOT EXISTS public."virtualWarehouseCloseLines" (
  "closeId" integer NOT NULL REFERENCES public."virtualWarehouseCloses"(id) ON DELETE CASCADE,
  "sourceType" text NOT NULL CHECK ("sourceType" IN ('shipment_line','local_receipt_line','service_invoice_line')),
  "sourceId" integer NOT NULL,
  mode text NOT NULL CHECK (mode IN ('quantity','percentage')),
  allocations jsonb NOT NULL, -- [{ "projectId": n, "value": "decimal" }]
  PRIMARY KEY ("closeId", "sourceType", "sourceId")
);
CREATE TABLE IF NOT EXISTS public."virtualWarehouseCloseEvents" (
  id serial PRIMARY KEY,
  "closeId" integer NOT NULL REFERENCES public."virtualWarehouseCloses"(id),
  revision integer NOT NULL,
  action text NOT NULL CHECK (action IN ('redistribute','approve','reopen')),
  note text NOT NULL DEFAULT '',
  changes jsonb,
  "actorId" integer NOT NULL REFERENCES public.users(id),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("closeId", revision)
);
```

Refleje las tablas en `drizzle/virtual-warehouse-close-schema.ts` y regístrelo en `drizzle.config.ts`. Agregue la migración a `scripts/migrate-foreign-purchases.ts`.

### 2. Qué entra al cierre de un mes y una bodega

El mes `period` (`AAAA-MM`) se mide en hora de Honduras (UTC−6, sin horario de verano), con `closePeriodRange` de la sección 3. Cada fila del cierre es una **línea**:

| `sourceType` | `sourceId` | Origen y fecha que la ubica en el mes | Bodega | Cantidad y costo L | Reparto planificado |
|---|---|---|---|---|---|
| `shipment_line` | `receiptItemId` | `foreignLandedCosts` agrupado por `receiptItemId`. Fecha: `postedAt` | `foreignLandedCosts."warehouseId"` | Σ `quantity` y Σ `totalHnl` | `quantity` por `projectId` (modo `quantity`) |
| `local_receipt_line` | `receiptItems.id` | Líneas de recepciones de órdenes `local` en una bodega compartida. Se excluyen activo fijo, `tipoArticulo` 2 y 3 y códigos `AFT%`, y las recepciones anuladas. Fecha: `receipts."receiptDate"` | `receiptItems."warehouseId"` | `quantityReceived`. Costo: `round2(subtotal × tasa)`, con tasa 1 en HNL o `receipts."exchangeRate"` en USD | 100 % de la cantidad a `coalesce(receipts."projectId", purchaseOrders."projectId")` (modo `quantity`) |
| `service_invoice_line` | `invoiceItems.id` | Líneas de factura con filas en `foreignServiceAllocations`, de facturas no anuladas. Fecha: `receiptDate` de la recepción de la factura | `foreignOrderPlans."warehouseId"` de su orden; si es NULL, va al cierre sin bodega | Cantidad 1. Costo: `round2(Σ subtotal × tasa)`, con tasa 1 en HNL o `invoices."exchangeRate"` en USD | `percentage` de `foreignServiceAllocations` (modo `percentage`) |

Puede tomar como guía los filtros de líneas elegibles de `server/virtualInvoiceConsumption.ts` (`services`, `localLine`), pero no importe nada de ese archivo, porque otro encargo lo borrará.

**Etiqueta de cada línea** (`label`):
- Material importado: «Llanta · EMB-012 · REC-0034».
- Material local: «Cable · REC-0040».
- Servicio: «Servicio de inspección · FC-880».

### 3. Funciones puras (`shared/virtual-warehouse-close.ts`)

```ts
export const CLOSE_SOURCE_TYPES = ["shipment_line", "local_receipt_line", "service_invoice_line"] as const;
export type CloseSourceType = (typeof CLOSE_SOURCE_TYPES)[number];
export const INVALID_PERIOD = "Indique un mes válido (AAAA-MM).";
export function closePeriodRange(period: string): { start: string; end: string };
// "2026-12" → { start: "2026-12-01T06:00:00.000Z", end: "2027-01-01T06:00:00.000Z" }
// Si period no cumple ^\d{4}-(0[1-9]|1[0-2])$, lanza Error(INVALID_PERIOD).

export type CloseProjectTotal = { projectId: number; projectName: string; plannedHnl: string; consumptionHnl: string; differenceHnl: string };
export function closeTotalsByProject(
  lines: { planned: ConsumptionDistribution; consumption: ConsumptionDistribution }[],
  projects: { id: number; name: string }[]
): { byProject: CloseProjectTotal[]; plannedHnl: string; consumptionHnl: string };
```

Reglas de `closeTotalsByProject`:
- Suma `totalHnl` por proyecto, tanto del reparto planificado como del consumo.
- `differenceHnl = consumptionHnl − plannedHnl`, con signo (`"-975.00"`).
- Incluye cada proyecto que aparece en cualquiera de los dos repartos y ordena por `projectName`.
- Si un proyecto no está en `projects`, usa como nombre `"Proyecto <id>"`.
- Todos los importes llevan 2 decimales.

Validación zod (mismo archivo):

```ts
export const closeKeyInput = z.object({
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, INVALID_PERIOD),
  warehouseId: foreignId.nullable(),
});
export const closeSaveInput = closeKeyInput.extend({
  revision: z.number().int().min(0),
  note: z.string().trim().min(1, "Indique el motivo o el reporte de consumo.").max(1000),
  lines: z.array(z.object({
    sourceType: z.enum(CLOSE_SOURCE_TYPES),
    sourceId: foreignId,
    mode: z.enum(["quantity", "percentage"]),
    allocations: z.array(z.object({ projectId: foreignId, value: <decimal positivo de 12 enteros y 4 decimales> })).min(1).max(4000),
  })).min(1).max(4000),
});
export const closeApproveInput = closeKeyInput.extend({ revision: z.number().int().min(0), note: z.string().trim().max(1000) });
export const closeReopenInput = closeKeyInput.extend({
  revision: z.number().int().positive(),
  note: z.string().trim().min(1, "Indique el motivo para reabrir el cierre.").max(1000),
});
```

`foreignId` se importa de `shared/foreign-purchases.ts`. Para el decimal positivo, copie el validador `positive` de ese archivo o expórtelo desde ahí sin cambiar su comportamiento.

### 4. Servidor (`server/virtualWarehouseClose.ts`) y router `virtualWarehouseClose`

**Permisos:**
- **Leer:** quien tenga `foreignPurchaseCapabilities(user).review` (superadmin, que hace de Costos) o `.post` (Contabilidad).
- **Guardar, aprobar y reabrir:** solo `review`.
- **Sin permiso:** TRPCError `FORBIDDEN` con «Su usuario no tiene permiso para esta operación de Costos.»

**Procedimientos del router** (registrado como `virtualWarehouseClose` en `server/routers.ts`):

- **`options` (query):**
  - Devuelve `{ warehouses: { id, name }[] }` con las bodegas `isSharedWarehouse`.
  - La pantalla agrega la opción «Servicios sin bodega virtual» para `warehouseId: null`.
- **`detail` (query, `closeKeyInput`):**
  - Devuelve `{ period, warehouseId, warehouseName, status: "open" | "draft" | "approved", revision, canEdit, lines, totals, projects, events }`.
  - Cada elemento de `lines` es `{ sourceType, sourceId, label, itemName, sapItemCode, quantity, costHnl, planned: ConsumptionDistribution, consumption: ConsumptionDistribution, edited: boolean }`.
  - `totals` es el resultado de `closeTotalsByProject`, más `costHnl`.
  - `projects` son los proyectos activos, `{ id, name }`, para el editor.
  - Cada elemento de `events` es `{ revision, action, note, actorName, createdAt, changes }`.
  - **Estado `open`:** no hay fila guardada; `revision` es 0 y cada línea usa como consumo su reparto planificado.
  - **Estado `draft`:** cada línea guardada usa su reparto guardado (`edited: true`). Las líneas nuevas del mes usan el planificado. Las guardadas cuyo origen ya no está en el mes se ignoran.
  - **Estado `approved`:** se responde con `approvedSnapshot`, sin recalcular.
- **`save` (mutation, `closeSaveInput`):**
  - Si no existe, crea la fila con estado `draft` y revisión 1. Si existe, exige `revision` igual a la guardada y la incrementa.
  - Reemplaza la línea guardada de cada `(sourceType, sourceId)` enviado, valida con `calculateConsumptionDistribution` y registra el evento `redistribute`, con `changes: [{ sourceType, sourceId, label, before, after }]`.
  - Devuelve `{ revision }`.
- **`approve` (mutation, `closeApproveInput`):**
  - Funciona desde `open` (revisión 0: crea la fila) o desde `draft`.
  - Deja el estado `approved` y guarda en `approvedSnapshot` el `detail` completo del momento: líneas con importes y totales. Registra el evento `approve`.
- **`reopen` (mutation, `closeReopenInput`):**
  - `approved → draft`: limpia `approvedSnapshot`, `approvedById` y `approvedAt`, y registra el evento `reopen` con el motivo.

Las mutaciones corren en una transacción y bloquean la fila del cierre.

### 5. Pantalla `client/src/pages/CierreBodegaVirtual.tsx`

**Ruta y menú:**
- Ruta `/cierre-bodega-virtual` en `App.tsx`.
- Entrada «Cierre de bodega virtual» en `DashboardLayout.tsx`, visible si el usuario tiene `review` o `post`.

**Encabezado:**
- Título «Cierre de bodega virtual».
- Texto: «Al cierre del mes, ajuste el costo de lo que entró a la bodega virtual según el consumo de cada obra. Las existencias no cambian.»

**Filtros:**
- «Mes»: `<input type="month" id="close-period">`. Por defecto, el mes anterior al actual en hora de Honduras.
- «Bodega»: `<select id="close-warehouse">` con las bodegas de `options` más «Servicios sin bodega virtual».
- Al lado, una insignia de estado: «Abierto», «En ajuste» o «Aprobado».

**Tabla «Movimientos del mes»:**
- Columnas: Origen (`label`), Cantidad, Costo L, Reparto planificado, Consumo y un botón «Ajustar» por línea. El botón está deshabilitado si `canEdit` es falso o el estado es `approved`.
- Las líneas con `edited` muestran la marca «Ajustado».
- Sin líneas, el mensaje es «No hay movimientos de bodega virtual en este mes.»

**Editor:**
- «Ajustar» abre el editor de consumo de una línea. Reutilice `ConsumptionEditor` de `client/src/components/foreign-purchases/ConsumptionEditor.tsx`: cantidad o porcentaje por proyecto, «Agregar proyecto», papelera y motivo.
- En los servicios, solo se permite el porcentaje.
- Al guardar llama a `save` con esa línea y refresca.

**Panel «Costo por proyecto»:**
- Columnas: Proyecto, Planificado L, Consumo L, Diferencia L, más una fila de totales.

**Botones:**
- **«Aprobar cierre»** (estado `open` o `draft`, con `canEdit`). Abre una confirmación con los totales por proyecto y una casilla «Confirmo que el consumo coincide con los reportes de las obras.»; sin la casilla marcada no se puede aprobar.
- **«Reabrir cierre»** (estado `approved`, con `canEdit`). Pide el motivo.

**Panel «Historial del cierre»:** muestra los eventos con su fecha, usuario, acción y motivo.

Debe poder usarse a 375 px de ancho sin scroll horizontal de la página. La tabla puede desplazarse dentro de su contenedor.

## Errores y casos borde

| Situación | Resultado | Texto visible |
|---|---|---|
| Usuario sin `review` intenta guardar, aprobar o reabrir | FORBIDDEN | «Su usuario no tiene permiso para esta operación de Costos.» |
| `revision` desactualizada | CONFLICT | «El cierre cambió. Actualice la pantalla antes de continuar.» |
| Guardar un cierre aprobado | CONFLICT | «El cierre está aprobado. Reábralo para ajustarlo.» |
| La cantidad o el porcentaje no suma | BAD_REQUEST | Mensaje de `calculateConsumptionDistribution` («El reparto por consumo debe sumar la cantidad recibida de la línea.» / «Los porcentajes del consumo deben sumar 100 % por línea.») |
| Servicio con modo `quantity` | BAD_REQUEST | «Los servicios se reparten por porcentaje.» |
| `sourceType`/`sourceId` que no pertenece a ese mes y bodega | BAD_REQUEST | «La línea no pertenece al cierre de este mes y bodega.» |
| Proyecto inactivo en el reparto | BAD_REQUEST | «El reparto incluye un proyecto inactivo.» |
| Aprobar sin líneas | BAD_REQUEST | «No hay movimientos de bodega virtual en este mes.» |
| Mes posterior al actual (hora de Honduras) en `save` o `approve` | BAD_REQUEST | «No se puede cerrar un mes que no ha comenzado.» |
| Reabrir sin motivo | Validación | «Indique el motivo para reabrir el cierre.» |
| Mes inválido | Validación | «Indique un mes válido (AAAA-MM).» |

## Criterios de aceptación

1. `node_modules/.bin/vitest run server/virtualWarehouseClose.test.ts server/foreignShipmentInvoices.test.ts server/foreignPurchaseCost.test.ts` pasa completo.
2. `node_modules/.bin/tsc --noEmit -p .` termina sin errores.
3. Existe `scripts/test-virtual-warehouse-close-db.ts`, con el mismo arnés de `scripts/test-foreign-purchases-db.ts`: base temporal en `FOREIGN_TEST_ADMIN_URL` (solo localhost), esquema generado con drizzle-kit, migraciones de compras extranjeras aplicadas dos veces más la nueva. Con `FOREIGN_TEST_ADMIN_URL=postgresql://postgres@127.0.0.1:55432/postgres` pasa y verifica:
   - En diciembre de 2026, para la bodega virtual V, entran:
     - una línea de embarque contabilizada el 2026-12-10;
     - una recepción local en V;
     - un servicio de una orden extranjera cuyo plan usa V, repartido 60/40.
   - No entran:
     - un embarque contabilizado en `2026-12-01T05:59:59Z`, que es 30 de noviembre en Honduras;
     - un servicio de una orden local sin bodega, que aparece en `detail` con `warehouseId: null`.
   - Estado `open` con revisión 0, y consumo igual al planificado.
   - Contabilidad (`contable`) puede leer pero no guardar.
   - Superadmin guarda un consumo distinto: `draft`, revisión 1, evento `redistribute` con `before` y `after`.
   - Revisión desactualizada → conflicto. Suma incorrecta → mensaje de `calculateConsumptionDistribution`.
   - `approve` → `approved`. La suma de `approvedSnapshot` por proyecto es igual al costo total de las líneas. Guardar después da el conflicto de cierre aprobado.
   - `reopen` sin motivo falla; con motivo vuelve a `draft`.
   - Mes futuro → «No se puede cerrar un mes que no ha comenzado.»
   - `inventoryItems` queda idéntico antes y después de guardar y aprobar.
   - `package.json` tiene el script `"test:virtual-warehouse-close:db": "tsx scripts/test-virtual-warehouse-close-db.ts"`.
4. En la pantalla, con un cierre de ejemplo, se ven los filtros, la tabla, el editor, los totales por proyecto, la aprobación y el reabrir, con los textos exactos de esta especificación.

Si en su entorno no puede conectarse a `127.0.0.1:55432`, dígalo en el informe. Las pruebas de base las correrá el revisor.

## Fuera de alcance

- Borrar o cambiar la revisión por factura (`virtualInvoiceConsumption`) y sus gates.
- Asientos contables, envíos a SAP o exportaciones.
- Mover existencias o traslados entre bodegas.
- Cambiar el embarque o la nacionalización.

## Rondas de corrección

### Ronda 2: detalles de la pantalla

Hallazgos al usar la pantalla en el navegador. Solo cambia `client/src/pages/CierreBodegaVirtual.tsx`.

1. **Bodega por defecto.** Hoy «Bodega» arranca en «Servicios sin bodega virtual». Debe arrancar en la primera bodega de `options` (ya vienen ordenadas por nombre). «Servicios sin bodega virtual» pasa a ser la **última** opción de la lista.
   - Mientras `options` carga, no se consulta `detail` y se muestra «Cargando bodegas…».
   - Si no hay bodegas compartidas, arranca en «Servicios sin bodega virtual».
2. **Cantidad.** La columna Cantidad de «Movimientos del mes» quita los ceros sobrantes: `"4.0000"` → `4`, `"10.0000"` → `10`, `"1.2500"` → `1.25`.
3. **Mes en el editor.** El texto de referencia del editor dice «diciembre de 2026 · Bodega compartida», no «2026-12 · Bodega compartida». Use el nombre del mes en español y en minúscula.
4. **Diferencia.** Las diferencias positivas llevan signo: `L +637.40`. Las negativas se muestran `L -956.10` y el cero `L 0.00`. Aplica a la tabla «Costo por proyecto» y a la confirmación de «Aprobar cierre».
