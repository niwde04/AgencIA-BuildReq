# Encargo 09: aprobar, anular, restaurar y «Corregir en SAP»

## Contexto

BuildReq (BR) envía documentos a SAP por medio de ERP Sync. El worker ya se detiene antes de enviar (`server/erpSync/worker.ts`):

- Deja cada operación en `awaiting_approval` y devuelve en la decisión un `prepared` con la copia exacta de lo que enviaría, su huella (`hash`) y los datos de revisión (`review`).
- Solo envía si `op.approvedHash` coincide con la huella de lo que arma en ese momento.
- `decision.clearApproval === true` significa que se debe borrar la aprobación anterior.

Este encargo agrega tres cosas:

1. Guardar en la base lo preparado y lo aprobado.
2. Las acciones de supervisión que pidió el usuario: aprobar (uno o varios), anular antes del envío con un motivo, restaurar una anulada, marcar «Corregir en SAP» lo que ya llegó a SAP y está mal, y resolver esa marca.
3. Los procedimientos del router para esas acciones.

**Decisiones del usuario:**

- Todos los documentos requieren aprobación.
- Aprueban y anulan solo los perfiles `contable` y administrador, que es el mismo permiso «Gestionar» que ya usa `revalidate`.
- Lo que ya llegó a SAP no se anula desde BR, porque la API no lo permite: se marca «Corregir en SAP» con una nota.

## Reglas

- **Puede modificar:**
  - `drizzle/20261201000000_erp_sync.sql`: todavía no se aplicó en ninguna base, así que se edita directamente, sin crear otra migración.
  - `server/erpSync/store.ts`
  - `server/erpSync/admin.ts`
  - `server/routers/erpSync.ts`
- **No debe tocar:**
  - `server/erpSync/*.test.ts`
  - `policy.ts`, `worker.ts`, `client.ts`, `assemble.ts` y `mappers.ts`
  - `client/`
  - `docs/`
- **Convenciones:** SQL con el tag `sql`, siempre parametrizado. Textos en español. El estilo de `server/erpSync/admin.ts` y `server/routers/erpSync.ts`.

## Qué construir

### 1. Migración (editar el archivo existente)

- **`CHECK` de `status` en `private.erp_sync_operations`:** agregar `'awaiting_approval'`, `'cancelled'` y `'fix_in_sap'`.
- **Columnas nuevas en `private.erp_sync_operations`**, dentro del mismo `CREATE TABLE`:

  | Columna | Tipo |
  | --- | --- |
  | `prepared_payload` | `jsonb` |
  | `prepared_hash` | `text` |
  | `prepared_review` | `jsonb` |
  | `prepared_at` | `timestamptz` |
  | `approved_hash` | `text` |
  | `approved_by` | `integer` |
  | `approved_at` | `timestamptz` |
  | `cancelled_by` | `integer` |
  | `cancelled_at` | `timestamptz` |
  | `cancel_reason` | `text` |
  | `fix_note` | `text` |
  | `fix_marked_by` | `integer` |
  | `fix_marked_at` | `timestamptz` |

- **Columnas nuevas en `private.erp_sync_attempts`:**

  | Columna | Tipo |
  | --- | --- |
  | `actor_id` | `integer` |
  | `note` | `text` |

### 2. `store.ts`

- **`claimDue`:** llena `op.approvedHash` con `approved_hash`.
- **`saveDecision`:** además de lo que ya hace:
  - Si `decision.prepared` viene: `prepared_payload = ${JSON.stringify(body)}::jsonb`, `prepared_hash = hash`, `prepared_review = ${JSON.stringify(review)}::jsonb` y `prepared_at = now()`.
  - Si `decision.clearApproval === true`: `approved_hash = null`, `approved_by = null` y `approved_at = null`.
  - Si no viene ninguno de los dos, esas columnas no se tocan.

### 3. `admin.ts`

**Funciones puras exportadas:**

```ts
/** null si se puede anular; si no, el motivo en español. */
export function cancelBlockReason(op: { status: string; remoteId: string | null }): string | null;
/** null si se puede marcar «Corregir en SAP»; si no, el motivo. */
export function fixInSapBlockReason(op: { status: string; remoteId: string | null }): string | null;
```

**`cancelBlockReason`**, en este orden:

1. Si `remoteId` no es `null`: `"La operación ya llegó a ERP Sync; márquela como «Corregir en SAP»."`.
2. Si `status === "uncertain"`: `"La operación pudo haber llegado a ERP Sync; espere a que se verifique."`.
3. Si `status === "cancelled"`: `"La operación ya está anulada."`.
4. Si `status` no está en {`awaiting_approval`, `pending`, `waiting_dependency`, `blocked`, `dead`}: `"Esta operación no se puede anular en su estado actual."`.
5. En otro caso, `null`.

**`fixInSapBlockReason`**, en este orden:

1. Si `status === "fix_in_sap"`: `"La operación ya está marcada para corregir en SAP."`.
2. Si `remoteId` es `null` o `status` no está en {`accepted`, `synced`, `review`}: `"Solo se pueden marcar operaciones que ya llegaron a ERP Sync."`.
3. En otro caso, `null`.

**Funciones con base de datos.** Cada una corre en una transacción y lee la operación con `FOR UPDATE`:

```ts
export async function approveErpSyncOperations(ids: number[], actorId: number):
  Promise<{ approved: number[]; skipped: Array<{ id: number; reason: string }> }>;
export async function cancelErpSyncOperation(id: number, reason: string, actorId: number): Promise<{ status: "cancelled" } | null>;
export async function restoreErpSyncOperation(id: number, actorId: number): Promise<{ status: "pending" } | null>;
export async function markErpSyncFixInSap(id: number, note: string, actorId: number): Promise<{ status: "fix_in_sap" } | null>;
export async function resolveErpSyncFixInSap(id: number, note: string, actorId: number): Promise<{ status: "synced" } | null>;
```

Reglas comunes:

- Si la operación no existe, devuelven `null`. En `approve…`, una operación inexistente va a `skipped` con `"La operación no existe."`.
- Si hay una reserva activa (`lease_expires_at > now()`), lanzan `ErpSyncAdminError("La operación se está procesando; intente de nuevo en unos minutos.")`. En `approve…`, el caso va a `skipped` con ese texto.
- Cada acción inserta una fila en `private.erp_sync_attempts` con el nuevo `status`, `attempts`, `remote_id`, `actor_id` y `note`.

**Cada acción:**

- **`approve`:** procesa cada id por separado y omite los repetidos.
  - Si `status !== "awaiting_approval"` o `prepared_hash` es `null`, el id va a `skipped` con `"Solo se pueden aprobar operaciones por aprobar."`.
  - Si no, actualiza:
    - `approved_hash = prepared_hash`, `approved_by = actorId` y `approved_at = now()`;
    - `status = 'pending'`, `next_run_at = now()` y `last_error = null`.

    La nota del historial es `"Aprobada."`.
- **`cancel`:**
  - Si `cancelBlockReason(...)` no es `null`, lanza `ErpSyncAdminError` con ese texto.
  - Si no, actualiza:
    - `status = 'cancelled'`, `cancelled_by = actorId`, `cancelled_at = now()` y `cancel_reason = reason`;
    - `lease_token = null` y `lease_expires_at = null`.

    La nota del historial es `"Anulada: <reason>"`.
- **`restore`:**
  - Solo desde `cancelled`. Si no, lanza `ErpSyncAdminError("Solo se pueden restaurar operaciones anuladas.")`.
  - Actualiza:
    - `status = 'pending'` y `next_run_at = now()`;
    - `cancelled_by`, `cancelled_at` y `cancel_reason` a `null`;
    - `approved_hash`, `approved_by` y `approved_at` a `null`: se tendrá que aprobar de nuevo.

    La nota del historial es `"Restaurada."`.
- **`markFixInSap`:**
  - Si `fixInSapBlockReason(...)` no es `null`, lanza `ErpSyncAdminError` con ese texto.
  - Si no, actualiza `status = 'fix_in_sap'`, `fix_note = note`, `fix_marked_by = actorId` y `fix_marked_at = now()`.

    La nota del historial es `"Corregir en SAP: <note>"`.
- **`resolveFixInSap`:**
  - Solo desde `fix_in_sap`. Si no, lanza `ErpSyncAdminError("Solo se pueden resolver operaciones marcadas para corregir en SAP.")`.
  - Actualiza `status = 'synced'`. La nota del historial es `"Corregido en SAP: <note>"`.

**Cambios en las funciones existentes:**

- **`getErpSyncStatus`:** `counts` incluye los 11 estados.
- **`revalidateErpSyncOperation`:** también acepta `awaiting_approval` (acción «Volver a armar»). Su mensaje de error pasa a ser `"Solo se pueden revalidar operaciones por aprobar, bloqueadas, en revisión, en espera o en cola muerta."`.
- **`ErpSyncOperationRow`** (en `list` y `detail`) agrega:

  ```ts
  preparedPayload: unknown | null; preparedReview: { brTotal?: string; sendTotal?: string; warnings: string[] } | null;
  preparedAt: Date | null; approved: boolean; // approved_hash no nulo e igual a prepared_hash
  approvedByName: string | null; approvedAt: Date | null;
  cancelledByName: string | null; cancelledAt: Date | null; cancelReason: string | null;
  fixNote: string | null; fixMarkedByName: string | null; fixMarkedAt: Date | null;
  ```

  Los `…ByName` salen de un `LEFT JOIN public.users` por id, con la columna `name`.
- **Historial de `detail`:** cada fila agrega `note: string | null` y `actorName: string | null`.

### 4. Router `erpSync`

Procedimientos nuevos. Todos usan el permiso **Gestionar** (`role === "admin"` o `buildreqRole === "contable"`) y pasan `ctx.user.id` como `actorId`:

| Procedimiento | Entrada | Llama a |
| --- | --- | --- |
| `approve` | `{ ids: z.array(z.number().int().positive()).min(1).max(100) }` | `approveErpSyncOperations(ids, ctx.user.id)` |
| `cancel` | `{ id, reason: z.string().trim().min(5).max(500) }` | `cancelErpSyncOperation(id, reason, ctx.user.id)` |
| `restore` | `{ id }` | `restoreErpSyncOperation(id, ctx.user.id)` |
| `markFixInSap` | `{ id, note: z.string().trim().min(5).max(1000) }` | `markErpSyncFixInSap(id, note, ctx.user.id)` |
| `resolveFixInSap` | `{ id, note: z.string().trim().min(3).max(1000) }` | `resolveErpSyncFixInSap(id, note, ctx.user.id)` |

En todos, `id` es `z.number().int().positive()`.

- Si la función devuelve `null`: `NOT_FOUND` con `"La operación no existe."`.
- Si lanza `ErpSyncAdminError`: `BAD_REQUEST` con su mensaje.
- El enum de `status` en `listInput` agrega los tres estados nuevos.
- `listInput` agrega `statuses: z.array(<el mismo enum>).min(1).max(11).optional()`. En `listErpSyncOperations`, si viene `statuses`, se filtra con `status = ANY(${statuses}::text[])`. Si vienen `status` y `statuses` a la vez, se aplican los dos.

## Criterios de aceptación

1. `npx vitest run server/erpSync` pasa completo, incluidas las pruebas existentes.
2. `npx tsc --noEmit -p .` termina sin errores.
3. Ninguna acción puede anular una operación con `remote_id` ni una `uncertain`.

## Fuera de alcance

- Pantallas.
- Aplicar la migración.
