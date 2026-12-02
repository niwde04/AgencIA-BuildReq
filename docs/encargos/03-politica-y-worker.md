# Encargo 03: política de reintentos y procesamiento de operaciones

## Contexto

BuildReq (BR) envía documentos a ERP Sync, el middleware de SAP. Ya existen:

- `server/erpSync/client.ts`: cliente HTTP. Devuelve `ErpSyncResult` con `kind`: `ok`, `not_found`, `rejected`, `conflict`, `unauthorized`, `rate_limited`, `transient`, `uncertain` o `disabled`.
- `server/erpSync/mappers.ts`: funciones puras que arman los cuerpos.

Cada envío pendiente es una **operación** guardada en una tabla de cola (*outbox*). Ese almacenamiento se hace en otro encargo; aquí llega como dependencia inyectada.

Este encargo crea:

- la **política**: funciones puras que deciden el siguiente estado de una operación;
- el **procesador**: ejecuta una operación con dependencias inyectadas.

Hay tres reglas que no se negocian, porque la API no permite borrar ni anular documentos en SAP:

1. Un envío con resultado incierto **nunca** se repite a ciegas. Primero se busca el documento por su código.
2. ERP Sync rechaza con 409 un `code` (o `external_reference`) repetido. Por eso, si la búsqueda por código no encuentra el documento, reenviarlo es seguro.
3. Antes de cada POST se marca que el envío empezó. Si el proceso se cae después de ese punto, la operación queda incierta.

## Reglas

- **Puede crear:**
  - `server/erpSync/policy.ts`
  - `server/erpSync/worker.ts`
- **No debe tocar:**
  - `server/erpSync/*.test.ts`
  - `client.ts`, `types.ts`, `money.ts` y `mappers.ts` (solo importar)
  - `docs/`
  - nada fuera de `server/erpSync/`
- **Dependencias:** ninguna nueva. Nada de temporizadores reales: la hora sale de `deps.now()` y el azar de `deps.random()`.
- **Convenciones:** TypeScript estricto, ESM, imports relativos sin extensión, exports con nombre, textos en español.

## Qué construir

### Tipos (en `policy.ts`, exportados)

```ts
export type ErpSyncOperationKind =
  | "supplier.upsert" | "item.upsert" | "invoice.create" | "retention.create"
  | "credit_note.create" | "payment.create" | "reconciliation.create";

export type ErpSyncOperationStatus =
  | "pending"            // lista para enviarse cuando llegue nextRunAt
  | "waiting_dependency" // espera a que otra entidad exista en ERP Sync
  | "blocked"            // datos inválidos: requiere corrección en BR
  | "uncertain"          // no se sabe si ERP Sync la creó: hay que verificar por código
  | "accepted"           // ERP Sync la aceptó; falta confirmación de SAP
  | "synced"             // confirmada
  | "review"             // requiere revisión humana (diferencias, SAP no confirmó, montos distintos)
  | "dead";              // reintentos seguros agotados

export type ErpSyncOperation = {
  id: number;
  kind: ErpSyncOperationKind;
  entityType: string;     // p. ej. "invoice", "supplier", "financial_group"
  entityId: string;       // id local como texto (los grupos financieros usan su código)
  status: ErpSyncOperationStatus;
  attempts: number;       // envíos o verificaciones fallidas acumuladas
  remoteId: string | null;
  sendStartedAt: Date | null;
  acceptedAt: Date | null;
  createdAt: Date;
};

export type ErpSyncDecision = {
  status: ErpSyncOperationStatus;
  attempts: number;
  nextRunAt: Date | null;   // null = no se vuelve a procesar sola
  remoteId: string | null;
  lastError: string | null;
  acceptedAt: Date | null;
  pauseConnection: boolean; // true = clave rechazada: pausar la conexión completa
};
```

### `policy.ts`: funciones puras

```ts
export const MAX_ATTEMPTS = 8;
export const RETRY_DELAYS_MS = [15_000, 60_000, 300_000, 900_000, 3_600_000, 10_800_000, 21_600_000];

/** Espera antes del intento número attempts + 1, con variación de ±20 %. null si ya no quedan intentos. */
export function retryDelayMs(attempts: number, random: () => number): number | null;

/** Cuándo volver a consultar la confirmación de SAP para una operación aceptada. */
export function confirmationCheckAt(acceptedAt: Date, now: Date): Date | null;

export function decideAfterSend(op: ErpSyncOperation, result: ErpSyncResult<CreatedRef>, now: Date, random: () => number): ErpSyncDecision;

export function decideAfterLookup(op: ErpSyncOperation, result: ErpSyncResult<{ id: string }>, now: Date, random: () => number): ErpSyncDecision;

export class CircuitBreaker {
  constructor(options?: { threshold?: number; openMs?: number }); // por defecto 5 y 300000
  canSend(now: Date): boolean;
  recordSuccess(): void;
  recordFailure(now: Date): void;
}
```

### `worker.ts`

```ts
export type BuildResult =
  | { kind: "ready"; body: unknown; lookupCode: string; expectedTotal?: string }
  | { kind: "waiting"; message: string; dependencies: Array<{ kind: ErpSyncOperationKind; entityType: string; entityId: string }> }
  | { kind: "invalid"; errors: string[] };

export type ErpSyncWorkerDeps = {
  client: ErpSyncClient;
  buildPayload(op: ErpSyncOperation): Promise<BuildResult>;
  markSendStarted(opId: number, at: Date): Promise<boolean>; // false = se perdió la reserva
  saveDecision(opId: number, decision: ErpSyncDecision): Promise<boolean>; // false = se perdió la reserva
  saveLink(entityType: string, entityId: string, remoteId: string): Promise<void>;
  enqueue(kind: ErpSyncOperationKind, entityType: string, entityId: string): Promise<void>;
  now(): Date;
  random(): number;
  breaker: CircuitBreaker;
};

export async function processOperation(op: ErpSyncOperation, deps: ErpSyncWorkerDeps): Promise<ErpSyncDecision | null>;
```

## Comportamiento

### `retryDelayMs(attempts, random)`

- Si `attempts >= MAX_ATTEMPTS - 1` (ya se usaron los 8 intentos, contando el primero), devuelve `null`.
- Si no, toma `base = RETRY_DELAYS_MS[attempts]` y devuelve `Math.round(base * (0.8 + 0.4 * random()))`.

Ejemplos:

- `retryDelayMs(0, () => 0.5) === 15000`
- `retryDelayMs(0, () => 0) === 12000`
- `retryDelayMs(6, () => 1) === 25920000`
- `retryDelayMs(7, …) === null`

### `confirmationCheckAt(acceptedAt, now)`

Sea `elapsed = now − acceptedAt`, en milisegundos.

- Si `elapsed >= 24 h`, devuelve `null`: ya no se espera más.
- Si `elapsed < 15 s`, devuelve `acceptedAt + 15 s`.
- Si `elapsed < 30 min`, devuelve `now + 1 min`.
- En cualquier otro caso, devuelve `now + 5 min`.

### `decideAfterSend(op, result, now, random)`: resultado de un POST

Por defecto, la decisión conserva `attempts`, `remoteId` y `acceptedAt` de `op`, con `pauseConnection: false`.

| `result.kind` | `status` | `attempts` | `nextRunAt` | `lastError` | Otros campos |
| --- | --- | --- | --- | --- | --- |
| `ok` | `accepted` | igual | `now + 15 s` | `null` | `remoteId = result.data.id`; `acceptedAt = now` |
| `disabled` | `pending` | igual | `now + 5 min` | `result.message` | |
| `rejected` | `blocked` | igual | `null` | `"ERP Sync rechazó los datos: " + message` | |
| `not_found` | `blocked` | igual | `null` | `"ERP Sync no encontró una referencia del documento: " + message` | |
| `conflict` | `uncertain` | igual | `now + 15 s` | `"ERP Sync indica que el documento ya existe: " + message` | |
| `unauthorized` | `pending` | igual | `now + 5 min` | `"ERP Sync rechazó la clave: " + message` | `pauseConnection: true` |
| `rate_limited` | `pending` | igual | `now + (retryAfterSeconds ?? 60) s` | `message` | |
| `uncertain` | `uncertain` | `+1` | `now + 60 s` | `"No se sabe si ERP Sync recibió el documento: " + message` | |
| `transient` | `pending` | `+1` | `now + retryDelayMs(op.attempts, random)` | `message` | Si `retryDelayMs` es `null`: `status = dead`, `nextRunAt = null`, `lastError = "Se agotaron los reintentos: " + message` |

### `decideAfterLookup(op, result, now, random)`: búsqueda por código de una operación `uncertain`

| `result.kind` | Decisión |
| --- | --- |
| `ok` | `accepted`, con `remoteId = result.data.id`, `acceptedAt = now`, `nextRunAt = now + 15 s` y `lastError = null`. |
| `not_found` | El documento no existe, así que reenviarlo es seguro: `pending`, `attempts + 1`, `nextRunAt = now + retryDelayMs(op.attempts, random)` y `lastError = "El documento no llegó a ERP Sync; se reenviará."`. Si no quedan intentos: `dead`, con `nextRunAt = null` y `lastError = "Se agotaron los reintentos: el documento no llegó a ERP Sync."`. |
| `unauthorized` | Sigue `uncertain`, con `nextRunAt = now + 5 min`, `pauseConnection: true` y `lastError = "ERP Sync rechazó la clave: " + message`. |
| `disabled` y cualquier otro resultado | Sigue `uncertain`, con `nextRunAt = now + 60 s` y `lastError = "No se pudo verificar el documento en ERP Sync: " + message`. Para `disabled`, `message` es su `message`. |

### `CircuitBreaker`

- Cuenta los fallos técnicos consecutivos. Al llegar a `threshold`, se abre durante `openMs`.
- Mientras está abierto, `canSend(now)` es `false`.
- Al pasar `openMs`, `canSend` vuelve a ser `true`, pero queda en «prueba»:
  - el siguiente `recordFailure` lo reabre de inmediato;
  - un `recordSuccess` lo cierra y pone el contador en 0.
- `recordSuccess` siempre pone el contador en 0.

### `processOperation(op, deps)`

**1. Selección del camino**

| Estado o tipo | Camino |
| --- | --- |
| `op.status === "uncertain"` | Verificación |
| `op.status === "accepted"` | Confirmación |
| `op.kind` es `supplier.upsert` o `item.upsert` | Maestro |
| Cualquier otro | Documento |

**2. Circuito.** Si `deps.breaker.canSend(deps.now())` es `false`, devuelve `null` sin hacer nada: ni llamadas ni `saveDecision`.

**3. Camino documento** (`invoice.create`, `retention.create`, `credit_note.create`, `payment.create`, `reconciliation.create`)

1. `build = await deps.buildPayload(op)`.
2. Si `build.kind === "invalid"`, la decisión es:
   - `status: "blocked"`;
   - `lastError: build.errors.join(" ")`;
   - `nextRunAt: null`;
   - el resto, como en `op`.
3. Si `build.kind === "waiting"`:
   - se llama a `deps.enqueue` por cada dependencia;
   - la decisión es `waiting_dependency`, con `lastError: build.message` y `nextRunAt: now + 60 s`.
4. Si `build.kind === "ready"`:
   1. `ok = await deps.markSendStarted(op.id, now)`. Si devuelve `false`, `processOperation` devuelve `null` **sin llamar al cliente**.
   2. Se llama al método de creación que corresponde al tipo, con `build.body`:

      | Tipo | Método |
      | --- | --- |
      | `invoice.create` | `createInvoice` |
      | `retention.create` | `createRetention` |
      | `credit_note.create` | `createCreditNote` |
      | `payment.create` | `createPayment` |
      | `reconciliation.create` | `createReconciliation` |

   3. `decision = decideAfterSend(op, result, now, random)`.
   4. Si `result.kind === "ok"`, se llama a `deps.saveLink(op.entityType, op.entityId, result.data.id)`.

**4. Camino verificación** (`uncertain`)

1. `build = await deps.buildPayload(op)` para obtener `lookupCode`. Si no es `ready`, la decisión es la misma que en el camino documento.
2. Se busca con el método que corresponde al tipo:

   | Tipo | Método |
   | --- | --- |
   | `invoice.create` | `getInvoiceByCode` |
   | `retention.create` | `getRetentionByCode` |
   | `credit_note.create` | `getCreditNoteByCode` |
   | `payment.create` | `getPaymentByCode` |
   | `reconciliation.create` | `getReconciliationByReference` |
   | `supplier.upsert` | `getSupplier` |
   | `item.upsert` | `getItem` |

3. Si la búsqueda es `ok`, el `id` sale de `result.data.id`. Si `data` no es un objeto con `id` de tipo texto, se trata como `{ kind: "transient", status: 200, message: "Respuesta sin id." }`.
4. `decision = decideAfterLookup(...)`. Si la decisión es `accepted`, se llama a `saveLink`.
5. En los maestros (`supplier.upsert` e `item.upsert`), una verificación `ok` termina en `synced` en lugar de `accepted`, con `nextRunAt: null`.

**5. Camino confirmación** (`accepted`)

1. Se consulta `deps.client.getFinancials(type, op.remoteId!)`.

   | Tipo | `type` |
   | --- | --- |
   | `invoice.create` | `"invoice"` |
   | `retention.create` | `"retention"` |
   | `credit_note.create` | `"credit_note"` |
   | `payment.create` | `"payment"` |

   `reconciliation.create` no tiene consulta financiera: pasa directo a `synced`, con `nextRunAt: null` y `lastError: null`.
2. Si la consulta es `ok`:
   - **En `retention.create`:** se llama a `buildPayload` para obtener `expectedTotal`. Si es `ready` y trae `expectedTotal`, se compara con `compareRetentionTotal(expectedTotal, data.booked_total)` de `./mappers`.
     - Si `matches` es `false`, la decisión es `review` con `lastError: "SAP registró <booked_total> y BuildReq calculó <expectedTotal> (diferencia <difference>)."`.
     - Si coincide, la decisión es `synced`.
   - **En los demás tipos:** `synced`, con `nextRunAt: null` y `lastError: null`.
3. Si la consulta no es `ok`:
   - Se calcula `next = confirmationCheckAt(op.acceptedAt ?? now, now)`.
   - Si `next` es `null`, la decisión es `review` con `lastError: "SAP no confirmó el documento en 24 horas."` y `nextRunAt: null`.
   - Si no, la operación sigue `accepted`, con `nextRunAt: next` y `lastError: null`. Si la consulta fue `unauthorized`, además `pauseConnection: true`.

**6. Camino maestro** (`supplier.upsert` e `item.upsert`)

1. `build = await deps.buildPayload(op)`. Los casos `invalid` y `waiting` se tratan igual que en el camino documento.
2. Con `ready`, el cuerpo es `NewSupplier` o `NewItem` y `lookupCode` es su código.
3. Se busca con `getSupplier(code)` o `getItem(code)`.
4. **Si la búsqueda es `not_found`:**
   1. `markSendStarted`. Si devuelve `false`, el resultado es `null`.
   2. Se crea con `createSupplier` o `createItem`.
   3. `decision = decideAfterSend(...)`.
   4. Si es `ok`, la decisión pasa a `synced`, con `nextRunAt: null` y `acceptedAt: now`, y se llama a `saveLink`.
5. **Si la búsqueda es `ok`**, se compara el cuerpo con lo remoto:
   - **Proveedor:** con `diffSupplier(body, remoto)` de `./mappers`.
     - Sin diferencias: `synced`, con `remoteId` = id remoto, `saveLink` y `nextRunAt: null`.
     - Con diferencias: `review`, con `remoteId` = id remoto, `saveLink` y `lastError: "Diferencias con ERP Sync: <campos separados por ', '>."`. **No** se actualiza.
   - **Ítem:** se compara `description`, `is_active` y `sap_account_code`.
     - Si alguno difiere, se llama a `updateItem(code, { description, is_active, sap_account_code })`.
     - Si la actualización da `ok`, o no había diferencias: `synced`, con `saveLink`.
     - Si la actualización no da `ok`, se usa `decideAfterSend(op, resultadoDelPut, …)`. Si ese resultado fuera `ok`, no aplica.
6. **Si la búsqueda da otro resultado** (`transient`, `unauthorized`, etc.), se usa la tabla de `decideAfterSend`, con dos excepciones:
   - `transient` reintenta con espera, igual que en la tabla;
   - un `uncertain` de un GET no puede ocurrir.

**7. Al final de cualquier camino que llamó al cliente**

- Si algún resultado fue `ok`, `not_found`, `rejected` o `conflict`: `deps.breaker.recordSuccess()`.
- Si alguno fue `transient` o `uncertain`: `deps.breaker.recordFailure(now)`.
- Se usa el **último** resultado del cliente en ese camino.

**8. Guardado**

- `saved = await deps.saveDecision(op.id, decision)`.
- Si `saved` es `false`, devuelve `null`: se perdió la reserva y no cuenta.
- Si no, devuelve `decision`.

## Criterios de aceptación

1. `npx vitest run server/erpSync` pasa completo, incluidas las pruebas de encargos anteriores.
2. `npx tsc --noEmit -p .` no muestra errores en `server/erpSync/`.
3. Ningún camino llama a un método `create*` sin haber llamado antes a `markSendStarted` y recibido `true`.

## Fuera de alcance

- Tablas, consultas SQL, reservas con `FOR UPDATE SKIP LOCKED` y el ciclo con temporizador: otro encargo.
- La lectura de datos de BR (`buildPayload` real): otro encargo.
