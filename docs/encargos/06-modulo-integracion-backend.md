# Encargo 06: backend del módulo «Integración SAP» y campos nuevos

## Contexto

BuildReq (BR) envía documentos a SAP por medio de ERP Sync. La cola vive en las tablas `private.erp_sync_operations`, `private.erp_sync_attempts`, `private.erp_sync_links` y `private.erp_sync_control`; ver `drizzle/20261201000000_erp_sync.sql` y `server/erpSync/store.ts`.

Este encargo agrega dos cosas:

1. **Un router tRPC `erpSync`** para supervisar la cola: resumen, listado, detalle, revalidación, pausa y carga de grupos financieros.
2. **El paso de dos campos nuevos** por los routers existentes:
   - `suppliers.isLocal`;
   - `financialGroups.sapAccountCode`.

   El grupo financiero de cada tipo de retención ya se guarda en `financialNoteConcepts`, desde `server/routers/retentions.ts`, así que no se toca.

## Reglas

- **Puede crear:**
  - `server/erpSync/admin.ts`
  - `server/routers/erpSync.ts`
- **Puede modificar:**
  - `server/routers.ts`: solo registrar `erpSync: erpSyncRouter`.
  - `server/routers/suppliers.ts` y `server/routers/financialGroups.ts`: solo agregar el campo nuevo a la entrada de create y update y pasarlo a `db`.
  - `server/db.ts`: solo `createSupplier`, `updateSupplier`, `createFinancialGroup` y `updateFinancialGroup`, si hace falta para aceptar y guardar el campo nuevo.
- **No debe tocar:**
  - `server/erpSync/*.test.ts`
  - los demás archivos de `server/erpSync/`
  - `drizzle/`
  - `client/`
  - `docs/`
- **Dependencias:** ninguna nueva.
- **Convenciones:**
  - Seguir el estilo de `server/routers/financialGroups.ts`: `protectedProcedure`, `zod`, `TRPCError` y textos en español.
  - SQL con el tag `sql` y `getDb()`, como en `server/erpSync/store.ts`.

## Qué construir

### Permisos del router `erpSync`

El usuario llega en `ctx.user`, con `role` (`"admin"` o `"user"`) y `buildreqRole`.

| Permiso | Quién lo tiene | Mensaje si no lo tiene (`FORBIDDEN`) |
| --- | --- | --- |
| **Ver** | `role === "admin"` o `buildreqRole` ∈ {`contable`, `financiero`, `administracion_central`} | `"No tiene permisos para ver la integración SAP."` |
| **Gestionar** | `role === "admin"` o `buildreqRole === "contable"` | `"No tiene permisos para gestionar la integración SAP."` |
| **Controlar** | Solo `role === "admin"` | `"Solo un administrador puede pausar o reanudar la integración SAP."` |

### `server/routers/erpSync.ts`

```ts
export const erpSyncRouter = router({
  status: protectedProcedure.query(...),                       // Ver
  list: protectedProcedure.input(listInput).query(...),        // Ver
  detail: protectedProcedure.input(z.object({ id: z.number().int().positive() })).query(...), // Ver
  revalidate: protectedProcedure.input(z.object({ id: z.number().int().positive() })).mutation(...), // Gestionar
  enqueueFinancialGroups: protectedProcedure.mutation(...),    // Gestionar
  pause: protectedProcedure.input(z.object({ reason: z.string().trim().min(3).max(300) })).mutation(...), // Controlar
  resume: protectedProcedure.mutation(...),                    // Controlar
});
```

La entrada de `list` es:

```ts
const listInput = z.object({
  status: z.enum(["pending","waiting_dependency","blocked","uncertain","accepted","synced","review","dead"]).optional(),
  kind: z.enum(["supplier.upsert","item.upsert","invoice.create","retention.create","credit_note.create","payment.create","reconciliation.create"]).optional(),
  search: z.string().trim().max(100).optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.union([z.literal(25), z.literal(50), z.literal(100)]).default(25),
});
```

**Comportamiento de cada procedimiento.** Cada uno revisa primero el permiso y después delega en `server/erpSync/admin.ts`:

| Procedimiento | Llama a | Detalle |
| --- | --- | --- |
| `status` | `getErpSyncStatus()` | |
| `list` | `listErpSyncOperations(input)` | Recibe la entrada ya validada. |
| `detail` | `getErpSyncOperationDetail(id)` | Si devuelve `null`: `NOT_FOUND` con `"La operación no existe."`. |
| `revalidate` | `revalidateErpSyncOperation(id)` | Si devuelve `null`: `NOT_FOUND` con `"La operación no existe."`. Si lanza `ErpSyncAdminError`: `BAD_REQUEST` con su mensaje. |
| `enqueueFinancialGroups` | `enqueueFinancialGroupItems()` | |
| `pause` | `pauseErpSync(\`${reason} (usuario ${ctx.user.id})\`)` | |
| `resume` | `resumeErpSync()` | |

### `server/erpSync/admin.ts`

```ts
export class ErpSyncAdminError extends Error {}

export type ErpSyncOperationRow = {
  id: number; kind: ErpSyncOperationKind; entityType: string; entityId: string;
  status: ErpSyncOperationStatus; attempts: number; nextRunAt: Date; remoteId: string | null;
  lastError: string | null; sendStartedAt: Date | null; acceptedAt: Date | null;
  createdAt: Date; updatedAt: Date;
};

export async function getErpSyncStatus(): Promise<{
  enabled: boolean; writesEnabled: boolean; paused: boolean; pausedReason: string | null;
  counts: Record<ErpSyncOperationStatus, number>;
}>;
export async function listErpSyncOperations(input: {...listInput}): Promise<{ rows: ErpSyncOperationRow[]; total: number }>;
export async function getErpSyncOperationDetail(id: number): Promise<{
  operation: ErpSyncOperationRow;
  history: Array<{ status: string; attempts: number; remoteId: string | null; lastError: string | null; createdAt: Date }>;
} | null>;
export async function revalidateErpSyncOperation(id: number): Promise<{ status: ErpSyncOperationStatus } | null>;
export async function enqueueFinancialGroupItems(): Promise<{ enqueued: number; skippedWithoutAccount: number }>;
export async function pauseErpSync(reason: string): Promise<void>;
export async function resumeErpSync(): Promise<void>;
export function revalidatedStatus(op: { kind: ErpSyncOperationKind; remoteId: string | null; sendStartedAt: Date | null }): ErpSyncOperationStatus;
```

**`getErpSyncStatus`**

- `enabled` y `writesEnabled` salen de `readErpSyncConfig()`.
- `paused` y `pausedReason` salen de `private.erp_sync_control`.
- `counts` trae los ocho estados, en 0 los que no tienen filas.

**`listErpSyncOperations`**

- Filtra por `status` y por `kind`, si vienen.
- `search` busca en `entity_id` o en `last_error` con `ILIKE '%…%'` como parámetro. Los caracteres `%` y `_` del texto se escapan.
- Ordena por `updated_at DESC, id DESC`, con `LIMIT pageSize OFFSET (page − 1) × pageSize`.
- `total` cuenta con los mismos filtros.

**`getErpSyncOperationDetail`**

- Devuelve la operación y las últimas 50 filas de `private.erp_sync_attempts`, con `ORDER BY created_at DESC, id DESC`.

**`revalidatedStatus(op)`**, función pura que decide a qué estado vuelve una operación:

1. Si `kind` es `supplier.upsert` o `item.upsert` → `pending`. El camino maestro busca antes de crear.
2. Si no, y `remoteId` no es `null` → `accepted`. Ya existe en ERP Sync: solo se vuelve a consultar la confirmación.
3. Si no, y `sendStartedAt` no es `null` → `uncertain`. Pudo haber llegado: se verifica por código antes de reenviar.
4. Si no → `pending`.

**`revalidateErpSyncOperation(id)`**, en una transacción:

1. Lee la operación con `FOR UPDATE`. Si no existe, devuelve `null`.
2. Si `status` no está en {`blocked`, `dead`, `review`, `waiting_dependency`}, lanza `ErpSyncAdminError("Solo se pueden revalidar operaciones bloqueadas, en revisión, en espera o en cola muerta.")`.
3. Si `lease_expires_at` es futuro, lanza `ErpSyncAdminError("La operación se está procesando; intente de nuevo en unos minutos.")`.
4. Actualiza la operación:
   - `status = revalidatedStatus(...)`;
   - `next_run_at = now()`;
   - `last_error = null`;
   - `attempts = 0` si venía de `dead`; si no, se conserva;
   - `accepted_at = now()` si el nuevo estado es `accepted`, para reiniciar la ventana de 24 h;
   - `lease_token = null`, `lease_expires_at = null` y `updated_at = now()`.
5. Inserta una fila en `private.erp_sync_attempts` con el nuevo estado y `last_error = 'Revalidada manualmente.'`.
6. Devuelve `{ status }`.

**`enqueueFinancialGroupItems`**

- Encola `item.upsert` para `("financial_group", financialGroupCode)` de cada grupo activo con `sapAccountCode` no vacío. Usa `ON CONFLICT … DO NOTHING`, igual que `enqueueErpSyncOperation`.
- Devuelve dos cuentas:
  - `enqueued`: filas realmente insertadas;
  - `skippedWithoutAccount`: grupos activos sin cuenta.

**`pauseErpSync` y `resumeErpSync`**

- Actualizan `private.erp_sync_control` (fila 1), igual que `pause` y `resume` en `store.ts`.

### Campos nuevos en routers existentes

| Router | Campo en create y update | Normalización |
| --- | --- | --- |
| `suppliers` | `isLocal: z.boolean().nullable().optional()` | En update, si viene `undefined` no se cambia. |
| `financialGroups` | `sapAccountCode: z.string().trim().max(50).nullable().optional()` | `""` → `null`. |

Cada campo se pasa al `db.create*` o `db.update*` correspondiente con el mismo nombre (`isLocal`, `sapAccountCode`). Se guardan en la columna del mismo nombre, que ya existe en `drizzle/schema.ts`.

## Criterios de aceptación

1. `npx vitest run server/erpSync` pasa completo.
2. `npx vitest run server/buildreq.test.ts` sigue pasando como antes.
3. `npx tsc --noEmit -p .` termina sin errores.

## Fuera de alcance

- Pantallas: van en otro encargo.
- Encolar proveedores en lote.
- Aplicar migraciones.
