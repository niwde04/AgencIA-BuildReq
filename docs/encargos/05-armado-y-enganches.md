# Encargo 05: armado de documentos desde BR, enganches y arranque del worker

## Contexto

BuildReq (BR) envía documentos a SAP por medio de ERP Sync. En `server/erpSync/` ya existen:

| Archivo | Contenido |
| --- | --- |
| `client.ts` | Cliente HTTP |
| `mappers.ts` | Mapeadores puros |
| `policy.ts` | Estados y decisiones |
| `worker.ts` | `processOperation`, con el tipo `BuildResult` |
| `store.ts` | Cola en `private.erp_sync_*` y `enqueueErpSyncOperation` |
| `runner.ts` | `startErpSyncWorker({ buildPayload })` |

Falta el `buildPayload` real: leer los datos de BR, resolver dependencias y producir un `BuildResult`. También faltan los enganches que encolan las operaciones al contabilizar.

El trabajo se divide en dos partes:

1. **`assemble.ts`:** funciones **puras**. Reciben datos ya leídos y los vínculos con ERP Sync, y devuelven un `BuildResult`. Las pruebas cubren esta parte.
2. **`loaders.ts`:** consultas a la base que llenan esas estructuras. Este encargo no tiene una base de prueba disponible, así que esta parte no lleva pruebas automáticas y se revisará a mano.

Todo queda apagado si `ERP_SYNC_ENABLED` no es `"true"`. Con la integración apagada, la contabilización de BR debe comportarse **exactamente** igual que hoy.

## Reglas

- **Puede crear:**
  - `server/erpSync/assemble.ts`
  - `server/erpSync/loaders.ts`
  - `server/erpSync/capture.ts`
- **Puede modificar:**
  - `server/db.ts`: solo la función `accountInvoice`, agregando una llamada.
  - `server/treasury.ts`: solo el punto donde un pago pasa a `"contabilizada"`, agregando una llamada.
  - `server/_core/index.ts`: solo el arranque del worker.
- **No debe tocar:**
  - `server/erpSync/*.test.ts`
  - los demás archivos de `server/erpSync/`
  - `drizzle/`
  - `docs/`
- **Dependencias:** ninguna nueva.
- **Convenciones:**
  - TypeScript estricto, ESM, imports relativos sin extensión, textos en español.
  - Las consultas usan Drizzle o el tag `sql`, como el resto de `server/db.ts`. Nada de concatenar valores en SQL.

## Qué construir

### 1. `server/erpSync/assemble.ts` (puro)

```ts
import type { BuildResult } from "./worker";
import type { BrDocumentLine } from "./mappers";

export const PENDING_REMOTE_ID = "00000000-0000-0000-0000-000000000000";
export type LinkLookup = (entityType: string, entityId: string) => string | null;

/** Fecha de BR a "YYYY-MM-DD" con la misma convención de la pantalla de facturas: parte UTC (toISOString). */
export function toBrDate(value: Date | null): string | null;

export type SupplierSource = { id: number; supplierCode: string | null; name: string | null; rtn: string | null; isActive: boolean; isLocal: boolean | null };
export type FinancialGroupSource = { financialGroupCode: string; financialGroupDescription: string; isActive: boolean; sapAccountCode: string | null };
export type FiscalSource = { fiscalNumber: string | null; authorizationCode: string | null; rangeStart: string | null; rangeEnd: string | null; issuanceDeadline: Date | null };

export type InvoiceSource = {
  id: number; code: string | null; currency: string; cancelled: boolean;
  supplier: SupplierSource | null; projectCode: string | null;
  postingDate: Date | null; dueDate: Date | null;
  isFiscalDocument: boolean; fiscal: FiscalSource;
  lines: BrDocumentLine[]; taxErpCodes: Record<string, string>;
};

export type RetentionSource = {
  invoiceId: number; code: string | null; cancelled: boolean; projectCode: string | null;
  documentDate: Date | null; fiscal: FiscalSource;
  lines: Array<{ retentionCode: string; percentage: string | null; amount: string }>;
  retentionGroups: Record<string, { code: string; description: string }>;
};

export type PaymentSource = {
  id: number; code: string | null; currency: string; cancelled: boolean;
  supplier: SupplierSource | null; projectCode: string | null;
  postingDate: Date | null; transferDate: Date | null;
  bankReference: string | null; transferAccount: string | null;
  total: string; allocations: Array<{ invoiceId: number; amount: string }>;
};

export function assembleSupplierBuild(src: SupplierSource | null): BuildResult;
export function assembleFinancialGroupBuild(src: FinancialGroupSource | null): BuildResult;
export function assembleInvoiceBuild(src: InvoiceSource | null, links: LinkLookup): BuildResult;
export function assembleRetentionBuild(src: RetentionSource | null, links: LinkLookup): BuildResult;
export function assemblePaymentBuild(src: PaymentSource | null, links: LinkLookup): BuildResult;
export function unsupportedBuild(kind: "credit_note.create" | "reconciliation.create"): BuildResult;
```

#### Vínculos

Se consultan con `links(entityType, entityId)`.

| `entityType` | `entityId` |
| --- | --- |
| `"supplier"` | `String(supplier.id)` |
| `"financial_group"` | Código del grupo |
| `"invoice"` | `String(invoiceId)` |

#### `toBrDate`

- `null` → `null`.
- Cualquier otra fecha → `value.toISOString().slice(0, 10)`.

#### `assembleSupplierBuild`

- Si `src` es `null`: `invalid`, con `["El proveedor ya no existe en BuildReq."]`.
- Si no, aplica `mapSupplier`:
  - con errores, devuelve `invalid` con esos errores;
  - si sale bien, devuelve `ready` con `{ body: payload, lookupCode: payload.code }`.

#### `assembleFinancialGroupBuild`

- Si `src` es `null`: `invalid`, con `["El grupo financiero ya no existe en BuildReq."]`.
- Si no, aplica `mapFinancialGroupItem` y devuelve `ready` con `lookupCode: payload.code`, o `invalid` con sus errores.

#### `assembleInvoiceBuild`

1. Si `src` es `null`: `invalid` con `["La factura ya no existe en BuildReq."]`.
2. Si `src.cancelled`: `invalid` con `["La factura está anulada en BuildReq."]`.
3. Si `src.supplier` es `null`: `invalid` con `["La factura no tiene proveedor."]`.
4. Se arman los datos fiscales:
   - si `isFiscalDocument` es `false`, los cinco campos van en `null`;
   - si es `true`, salen de `src.fiscal`, con `issuanceDeadline` pasado por `toBrDate`.
5. `supplierErpId = links("supplier", String(supplier.id))`.
6. Se llama a `mapInvoice` con estos datos:
   - `supplierErpId ?? PENDING_REMOTE_ID`;
   - `supplierName: supplier.name` y `supplierRtn: supplier.rtn`;
   - las fechas pasadas por `toBrDate`.

   Si devuelve errores, la respuesta es `invalid` con esos errores.
7. Se arman las dependencias, en este orden:
   - Si falta `supplierErpId`: `{ kind: "supplier.upsert", entityType: "supplier", entityId: String(supplier.id) }`.
   - Por cada `item_code` distinto de `payload.lines`, en orden de aparición, que no tenga vínculo `"financial_group"`: `{ kind: "item.upsert", entityType: "financial_group", entityId: item_code }`.
8. Si hay dependencias, la respuesta es `waiting`.
   - `message` junta con un espacio las partes que apliquen:
     - `"El proveedor <supplierCode> todavía no está registrado en ERP Sync."`;
     - `"Faltan grupos financieros en ERP Sync: <códigos separados por ', '>."`.
   - `dependencies` lleva la lista del paso 7.
9. Si no hay dependencias, la respuesta es `ready`, con `{ body: payload, lookupCode: payload.code }`.

#### `assembleRetentionBuild`

1. Si `src` es `null`: `invalid` con `["La retención ya no existe en BuildReq."]`.
2. Si `src.cancelled`: `invalid` con `["La retención está anulada en BuildReq."]`.
3. Las líneas de BR pueden repetir `retentionCode`, porque BR guarda una fila por artículo. Se agrupan por `retentionCode`, en orden de primera aparición:
   - `amount` es la suma exacta: con `toTenThousandths` de `./money`, escrita con 4 decimales, por ejemplo `"160.0000"`;
   - `percentage` es el de la fila.
   - Si un mismo código trae porcentajes distintos, la respuesta es `invalid` con `["La retención <código> tiene porcentajes distintos en la misma factura."]`.
   - Un porcentaje `null` se pasa como `""`, y el mapeador lo rechazará.
4. `invoiceErpId = links("invoice", String(src.invoiceId))`.
5. Se llama a `mapRetention` con estos datos:
   - `invoiceErpId ?? PENDING_REMOTE_ID`;
   - `postingDate` y `dueDate` iguales a `toBrDate(src.documentDate)`;
   - `fiscal` con `issuanceDeadline` pasado por `toBrDate`;
   - `lines` = `[{ retentionTaxCode: retentionCode, ratePercent, amount }]`.

   Si devuelve errores, la respuesta es `invalid`.
6. Se arman las dependencias, en este orden:
   - Si falta la factura: `{ kind: "invoice.create", entityType: "invoice", entityId: String(invoiceId) }`.
   - Por cada `item_code` distinto de `body.lines` sin vínculo `"financial_group"`: `item.upsert`.
7. Si hay dependencias, la respuesta es `waiting`. `message` junta con un espacio las partes que apliquen:
   - `"La factura todavía no está registrada en ERP Sync."`;
   - `"Faltan grupos financieros en ERP Sync: <códigos>."`.
8. Si no hay dependencias, la respuesta es `ready`, con `{ body, lookupCode: body.code, expectedTotal }`.

#### `assemblePaymentBuild`

1. Si `src` es `null`: `invalid` con `["El pago ya no existe en BuildReq."]`.
2. Si `src.cancelled`: `invalid` con `["El pago está anulado en BuildReq."]`.
3. Si `src.supplier` es `null`: `invalid` con `["El pago no tiene proveedor."]`.
4. Se llama a `mapPayment` con estos datos:
   - el vínculo del proveedor, o `PENDING_REMOTE_ID`;
   - cada asignación con el vínculo de su factura, o `PENDING_REMOTE_ID`;
   - las fechas pasadas por `toBrDate`.

   Si devuelve errores, la respuesta es `invalid`.
5. Se arman las dependencias, en este orden:
   - el proveedor, si falta;
   - `invoice.create` por cada `invoiceId` distinto sin vínculo, en orden de aparición.
6. Si hay dependencias, la respuesta es `waiting`. `message` junta con un espacio las partes que apliquen:
   - `"El proveedor <supplierCode> todavía no está registrado en ERP Sync."`;
   - `"Faltan facturas en ERP Sync: <ids separados por ', '>."`.
7. Si no hay dependencias, la respuesta es `ready`, con `lookupCode: body.code`.

#### `unsupportedBuild`

Devuelve `invalid`, según el tipo:

- `credit_note.create`: `["El envío de notas de crédito todavía no está conectado en BuildReq."]`.
- `reconciliation.create`: `["El envío de conciliaciones todavía no está conectado en BuildReq."]`.

### 2. `server/erpSync/loaders.ts` (base de datos)

```ts
export function createBuildPayload(): (op: ErpSyncOperation) => Promise<BuildResult>;
```

Para cada operación:

1. Lee la fuente con `getDb()` de `../db`.
2. Precarga los vínculos que necesita desde `private.erp_sync_links`, con una consulta `WHERE (entity_type, entity_id) IN (…)` o equivalente.
3. Llama a la función `assemble*` correspondiente.

| `op.kind` | Fuente |
| --- | --- |
| `supplier.upsert` | `suppliers` por `id = Number(op.entityId)` |
| `item.upsert` | `financialGroups` por `financialGroupCode = op.entityId` |
| `invoice.create` | Ver la tabla siguiente |
| `retention.create` | Ver la tabla de retención |
| `payment.create` | Ver la tabla de pago |
| `credit_note.create`, `reconciliation.create` | `unsupportedBuild` |

**Datos de una factura** (`invoices.id = Number(op.entityId)`):

| Campo | Origen |
| --- | --- |
| `code` | `invoices.invoiceDocumentNumber` |
| `cancelled` | `invoices.status === "anulada"` |
| `currency` | `invoices.currency` |
| `projectCode` | `projects.sapProjectCode` del `projectId` |
| `postingDate` | `invoices.postingDate` |
| `dueDate` | `invoices.documentDueDate` |
| `isFiscalDocument` | `invoices.isFiscalDocument` |
| `fiscal` | `invoiceNumber`, `cai`, `documentRangeStart`, `documentRangeEnd` y `emissionDeadline` de `invoices` |
| `lines` | Filas de `invoiceItems`, unidas con `sapCatalog` por `itemCode = currentSapItemCode` y con `financialGroups`. Cada una da `{ itemCode: currentSapItemCode ?? itemName, financialGroupCode, financialGroupDescription, taxCode, total }`. `total` es el `decimal` como texto. |
| `taxErpCodes` | `{ [salesTaxes.taxCode]: salesTaxes.erpCode }` de todas las filas de `salesTaxes` con `erpCode` no nulo |

**Datos de una retención** (`op.entityId` es el id de la factura):

| Campo | Origen |
| --- | --- |
| `lines` | Filas de `invoiceRetentions` de esa factura: `{ retentionCode, percentage, amount }` |
| `retentionGroups` | `{ [taxRetentions.taxCode]: { code, description } }`. La asociación **ya existe** en BR: `financialNoteConcepts.financialGroupCode`, unida con `financialNoteConcepts.retentionCatalogId = taxRetentions.id`. Ver `syncRetentionConcept` en `server/financialNotes.ts`. `code` y `description` salen de `financialGroups`. Solo entran las retenciones con grupo asignado. **No uses** una columna `taxRetentions.financialGroupCode`: no existe. |
| `code` | Número del documento de retención activo de la factura (tabla de documentos de retención de `drizzle/retention-documents-schema.ts`, columna `documentNumber`); si no hay, `invoices.retentionReceiptNumber` |
| `documentDate` | Fecha de ese documento; si no hay, `invoices.retentionDocumentDate` |
| `cancelled` | `true` si el documento de retención está anulado |
| `fiscal` | `retentionReceiptNumber`, `retentionCai`, `retentionDocumentRangeStart`, `retentionDocumentRangeEnd` y `retentionEmissionDeadline` de `invoices` |
| `projectCode` | `sapProjectCode` del proyecto de la factura |

**Datos de un pago** (`op.entityId` es el id del ítem de pago de Tesorería que se contabilizó):

| Campo | Origen |
| --- | --- |
| `total` | `bankPaidAmount` |
| `transferDate` | `bankPaidDate` |
| `bankReference` | `bankReference` |
| `postingDate` | `accountedAt` |
| Asignaciones | Una sola: la factura del ítem con el mismo monto |
| `code` | `"PAG-" + id con 8 dígitos` (por ejemplo `PAG-00000042`) |
| `currency` | La de la factura |
| `transferAccount` | Siempre `null` por ahora: BR no registra la cuenta de origen, así que el mapeador bloqueará el pago con su mensaje |
| `cancelled` | `true` si el ítem está revertido o anulado |

Revisá el esquema real en `drizzle/schema.ts` y en `server/treasury.ts`. Si un nombre de columna de esta especificación no existe, usá el equivalente más cercano y anotalo en el informe.

### 3. `server/erpSync/capture.ts`

```ts
export async function captureAccountedInvoice(tx: Executor, invoiceId: number, env?: Record<string, string | undefined>): Promise<void>;
export async function captureAccountedPayment(tx: Executor, paymentItemId: number, env?: Record<string, string | undefined>): Promise<void>;
```

`Executor` es cualquier objeto con `execute`, igual que en `enqueueErpSyncOperation`.

- Si `readErpSyncConfig(env ?? process.env).enabled` es `false`, ambas funciones salen **sin ejecutar ninguna consulta**.
- **`captureAccountedInvoice`:**
  - encola `invoice.create` para `("invoice", String(invoiceId))`;
  - si la factura tiene al menos una fila en `invoiceRetentions`, encola también `retention.create` para `("invoice", String(invoiceId))`.
- **`captureAccountedPayment`:** encola `payment.create` para `("payment", String(paymentItemId))`.

### 4. Enganches

- **`server/db.ts`, `accountInvoice`:** dentro de la transacción, justo después de `createInvoiceRetentionDocument(tx, updated.id)` y **antes** del `return` anticipado de `qualityOnlyReversal`, agregar:

  ```ts
  const { captureAccountedInvoice } = await import("./erpSync/capture");
  await captureAccountedInvoice(tx, updated.id);
  ```

  Así, si la cola falla, la contabilización se revierte. Ese es el patrón *outbox* transaccional.
- **`server/treasury.ts`:** en la transacción donde un ítem de pago queda `status: "contabilizada"` con `accountedAt: now`, agregar la llamada equivalente a `captureAccountedPayment(tx, <id del ítem>)`.
- **`server/_core/index.ts`:** después de `server.listen(...)`, agregar:

  ```ts
  const { startErpSyncWorker } = await import("../erpSync/runner");
  const { createBuildPayload } = await import("../erpSync/loaders");
  startErpSyncWorker({ buildPayload: createBuildPayload() });
  ```

  Si la integración está apagada, `startErpSyncWorker` devuelve `null` y no hace nada.

## Criterios de aceptación

1. `npx vitest run server/erpSync` pasa completo.
2. `npx vitest run server/invoiceAccounting.test.ts server/treasury.test.ts` sigue pasando igual que antes, si esos archivos existen.
3. `npx tsc --noEmit -p .` termina sin errores.
4. Con `ERP_SYNC_ENABLED` sin definir, `accountInvoice` y la contabilización de Tesorería no ejecutan ninguna consulta nueva.

## Fuera de alcance

- Pantallas.
- Notas de crédito y conciliaciones: quedan como no conectadas.
- La retención de calidad.
- Aplicar migraciones.
