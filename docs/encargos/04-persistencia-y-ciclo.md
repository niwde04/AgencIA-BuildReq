# Encargo 04: persistencia de la cola ERP Sync y ciclo del worker

## Contexto

BuildReq (BR) envía documentos a SAP por medio de ERP Sync. En `server/erpSync/` ya existen estos módulos:

- `client.ts`: cliente HTTP.
- `mappers.ts`: cuerpos de cada documento.
- `policy.ts`: estados, decisiones y circuito de protección.
- `worker.ts`: `processOperation(op, deps)` procesa una operación con dependencias inyectadas.

Falta guardar la cola en PostgreSQL (Supabase) y el ciclo que la recorre. Las tablas de integración van en el esquema **`private`**, que no queda expuesto por la Data API. El proyecto ya lo usa: ver `drizzle/20260930120000_retention_documents.sql` y las consultas a `private.invoice_quality_corrections` en `server/invoiceReversals.ts`. Se accede con SQL directo mediante el tag `sql` de `drizzle-orm`, igual que en ese archivo.

**Seguridad:** esta migración **no se aplica** a ninguna base en este encargo. No ejecutes nada contra `DATABASE_URL`.

## Reglas

- **Puede crear:**
  - `drizzle/20261201000000_erp_sync.sql`
  - `server/erpSync/store.ts`
  - `server/erpSync/runner.ts`
- **Puede modificar:**
  - `drizzle/schema.ts`: solo agregar las tres columnas indicadas.
  - `.env.example`: solo la sección ERP SYNC.
- **No debe tocar:**
  - `server/erpSync/*.test.ts`
  - `client.ts`, `types.ts`, `money.ts`, `mappers.ts`, `policy.ts` y `worker.ts`
  - `docs/`
  - `server/_core/index.ts`
  - cualquier router
- **Dependencias:** ninguna nueva.
- **Convenciones:**
  - Migraciones idempotentes (`IF NOT EXISTS`), sin `DROP` de datos.
  - SQL con el tag `sql` de `drizzle-orm` y `getDb()` de `server/db.ts`. Ver `server/invoiceReversals.ts`.
  - Textos en español.

## Qué construir

### 1. Migración `drizzle/20261201000000_erp_sync.sql`

Todo dentro de `BEGIN; … COMMIT;`.

1. `CREATE SCHEMA IF NOT EXISTS private;`
2. **Tabla `private.erp_sync_operations`:**

   | Columna | Tipo y restricciones |
   | --- | --- |
   | `id` | `bigserial primary key` |
   | `kind` | `text not null`, con `CHECK` sobre: `'supplier.upsert'`, `'item.upsert'`, `'invoice.create'`, `'retention.create'`, `'credit_note.create'`, `'payment.create'`, `'reconciliation.create'` |
   | `entity_type` | `text not null` |
   | `entity_id` | `text not null` |
   | `status` | `text not null default 'pending'`, con `CHECK` sobre: `'pending'`, `'waiting_dependency'`, `'blocked'`, `'uncertain'`, `'accepted'`, `'synced'`, `'review'`, `'dead'` |
   | `attempts` | `integer not null default 0` |
   | `next_run_at` | `timestamptz not null default now()` |
   | `remote_id` | `uuid` |
   | `last_error` | `text` |
   | `send_started_at` | `timestamptz` |
   | `accepted_at` | `timestamptz` |
   | `lease_token` | `uuid` |
   | `lease_expires_at` | `timestamptz` |
   | `created_at` | `timestamptz not null default now()` |
   | `updated_at` | `timestamptz not null default now()` |

   Además:
   - una restricción única con nombre `erp_sync_operations_identity_key` sobre `(kind, entity_type, entity_id)`;
   - el índice `erp_sync_operations_due_idx` sobre `(status, next_run_at)`.

3. **Tabla `private.erp_sync_attempts`**, historial de decisiones:

   | Columna | Tipo y restricciones |
   | --- | --- |
   | `id` | `bigserial primary key` |
   | `operation_id` | `bigint not null references private.erp_sync_operations(id) on delete cascade` |
   | `status` | `text not null` |
   | `attempts` | `integer not null` |
   | `remote_id` | `uuid` |
   | `last_error` | `text` |
   | `created_at` | `timestamptz not null default now()` |

   Lleva el índice `erp_sync_attempts_operation_idx` sobre `(operation_id, created_at)`.

4. **Tabla `private.erp_sync_links`:**

   | Columna | Tipo y restricciones |
   | --- | --- |
   | `entity_type` | `text not null` |
   | `entity_id` | `text not null` |
   | `remote_id` | `uuid not null` |
   | `created_at` | `timestamptz not null default now()` |
   | `updated_at` | `timestamptz not null default now()` |

   Clave primaria: `(entity_type, entity_id)`.

5. **Tabla `private.erp_sync_control`:**

   | Columna | Tipo y restricciones |
   | --- | --- |
   | `id` | `smallint primary key check (id = 1)` |
   | `paused` | `boolean not null default false` |
   | `paused_reason` | `text` |
   | `paused_at` | `timestamptz` |
   | `cutoff_at` | `timestamptz` |
   | `updated_at` | `timestamptz not null default now()` |

   Después: `INSERT INTO private.erp_sync_control (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`.

6. **Columnas nuevas en tablas públicas**, todas nulas y con `ADD COLUMN IF NOT EXISTS`:
   - `public.suppliers."isLocal" boolean`: `null` significa no definido, `true` local y `false` extranjero.
   - `public."financialGroups"."sapAccountCode" varchar(50)`.
   - `public."taxRetentions"."financialGroupCode" varchar(20)`.

   Para la última, se agrega la llave foránea `"taxRetentions_financialGroupCode_fk"`, que apunta a `public."financialGroups"("financialGroupCode")` con `ON UPDATE CASCADE ON DELETE SET NULL`. Va dentro de un bloque `DO $$ … $$` que primero revisa en `pg_constraint` si ya existe.

7. **Permisos:** un bloque `DO $$ … $$` que, solo si existen los roles `anon` y `authenticated` (consultar `pg_roles`), ejecuta `REVOKE ALL` de esas cuatro tablas y de sus secuencias para ambos roles.

### 2. `drizzle/schema.ts`

Agregar solo:

- `isLocal: boolean("isLocal")` en `suppliers`;
- `sapAccountCode: varchar("sapAccountCode", { length: 50 })` en `financialGroups`;
- `financialGroupCode: varchar("financialGroupCode", { length: 20 })` en `taxRetentions`, con `.references(() => financialGroups.financialGroupCode, { onDelete: "set null", onUpdate: "cascade" })`. Si la referencia crea un ciclo de declaración, se omite y se deja solo la columna.

No cambies nada más del archivo.

### 3. `server/erpSync/store.ts`

```ts
import type { ErpSyncDecision, ErpSyncOperation, ErpSyncOperationKind } from "./policy";

export type ClaimedOperation = { op: ErpSyncOperation; leaseToken: string };

export type ErpSyncStore = {
  isPaused(): Promise<boolean>;
  pause(reason: string): Promise<void>;
  resume(): Promise<void>;
  claimDue(limit: number, leaseMs: number, now: Date): Promise<ClaimedOperation[]>;
  markSendStarted(opId: number, leaseToken: string, at: Date): Promise<boolean>;
  saveDecision(opId: number, leaseToken: string, decision: ErpSyncDecision): Promise<boolean>;
  getLink(entityType: string, entityId: string): Promise<string | null>;
  saveLink(entityType: string, entityId: string, remoteId: string): Promise<void>;
  enqueue(kind: ErpSyncOperationKind, entityType: string, entityId: string): Promise<void>;
};

/** Para usar dentro de una transacción existente (por ejemplo, al contabilizar una factura). */
export async function enqueueErpSyncOperation(
  executor: { execute: (query: ReturnType<typeof sql>) => Promise<unknown> },
  kind: ErpSyncOperationKind, entityType: string, entityId: string
): Promise<void>;

export function createErpSyncStore(): ErpSyncStore;
```

`createErpSyncStore` usa `getDb()`. Si devuelve `null`, cada método lanza `Error("DB not available")`.

**Comportamiento:**

- **`enqueue` y `enqueueErpSyncOperation`:**
  - `INSERT … (kind, entity_type, entity_id) VALUES (…) ON CONFLICT ON CONSTRAINT erp_sync_operations_identity_key DO NOTHING`.
  - Una operación existente **no** se reinicia, aunque esté bloqueada o muerta.
- **`claimDue(limit, leaseMs, now)`:** en **una** sentencia:
  1. Un CTE selecciona los `id` con estas condiciones:
     - `status IN ('pending','waiting_dependency','uncertain','accepted')`;
     - `next_run_at <= now`;
     - `lease_expires_at IS NULL OR lease_expires_at < now`.
  2. Los ordena por `next_run_at, id`, con `LIMIT limit` y `FOR UPDATE SKIP LOCKED`.
  3. Hace `UPDATE … SET lease_token = gen_random_uuid(), lease_expires_at = now + leaseMs, updated_at = now()` y `RETURNING` de todas las columnas.

  Se pasa `now` como parámetro: no se usa el `now()` de la base para estas comparaciones. Cada fila se convierte a `ErpSyncOperation`:
  - `entity_id` queda como texto;
  - las fechas quedan como `Date`;
  - `id` y `attempts` pasan a `number`.

  La función devuelve `[{ op, leaseToken }]`.
- **`markSendStarted(opId, token, at)`:**
  - Ejecuta `UPDATE … SET send_started_at = at, status = 'uncertain', next_run_at = at + interval '2 minutes', updated_at = now()`.
  - Condición: `WHERE id = opId AND lease_token = token AND lease_expires_at > at`.
  - Devuelve `true` si actualizó una fila.
  - Así, si el proceso se cae durante el POST, la operación queda `uncertain` y se verificará en lugar de reenviarse.
- **`saveDecision(opId, token, decision)`:** en una transacción:
  1. `UPDATE` de `status`, `attempts`, `next_run_at = coalesce(decision.nextRunAt, now())`, `remote_id`, `last_error`, `accepted_at`, `updated_at = now()`, `lease_token = null` y `lease_expires_at = null`, con `WHERE id = opId AND lease_token = token`.
  2. Si no actualizó ninguna fila, devuelve `false` sin insertar nada.
  3. Si actualizó, inserta en `private.erp_sync_attempts` (`operation_id`, `status`, `attempts`, `remote_id`, `last_error`) y devuelve `true`.
- **`getLink`:** devuelve `remote_id` o `null`.
- **`saveLink`:** upsert por `(entity_type, entity_id)`; si ya existe, actualiza `remote_id` y `updated_at`.
- **`isPaused`:** lee `paused` de la fila `id = 1`. Si no hay fila, devuelve `false`.
- **`pause(reason)`:** `paused = true`, `paused_reason = reason`, `paused_at = now()`.
- **`resume()`:** `paused = false`, `paused_reason = null`, `paused_at = null`.

### 4. `server/erpSync/runner.ts`

```ts
import type { ErpSyncClient } from "./client";
import type { CircuitBreaker } from "./policy";
import type { ErpSyncStore } from "./store";
import type { BuildResult } from "./worker";

export const LEASE_MS = 120_000;

export type ErpSyncCycleInput = {
  store: ErpSyncStore;
  client: ErpSyncClient;
  buildPayload: (op: ErpSyncOperation) => Promise<BuildResult>;
  breaker: CircuitBreaker;
  now: () => Date;
  random: () => number;
  batchSize?: number; // por defecto 5
};

export async function runErpSyncCycle(input: ErpSyncCycleInput): Promise<{ processed: number; paused: boolean }>;

export function startErpSyncWorker(options: {
  buildPayload: (op: ErpSyncOperation) => Promise<BuildResult>;
  env?: Record<string, string | undefined>;
  store?: ErpSyncStore;
  intervalMs?: number;
  log?: (message: string) => void;
}): { stop(): void } | null;
```

**`runErpSyncCycle`:**

1. Si `await store.isPaused()`, devuelve `{ processed: 0, paused: true }` sin reclamar nada.
2. `claimed = await store.claimDue(batchSize ?? 5, LEASE_MS, now())`.
3. Procesa las operaciones en orden, **una por vez**: nunca en paralelo. Para cada `{ op, leaseToken }`:
   1. Arma un `ErpSyncWorkerDeps` donde:
      - `markSendStarted(id, at)` llama a `store.markSendStarted(id, leaseToken, at)`;
      - `saveDecision(id, d)` llama a `store.saveDecision(id, leaseToken, d)`;
      - `saveLink` y `enqueue` delegan al `store`;
      - `client`, `buildPayload`, `now`, `random` y `breaker` vienen de `input`.
   2. Llama a `processOperation(op, deps)`. Si lanza una excepción:
      - se captura;
      - se intenta `store.saveDecision(op.id, leaseToken, d)` con `d` igual al estado actual de `op` (mismos `status`, `attempts`, `remoteId` y `acceptedAt`), más `nextRunAt = now() + 60 s`, `lastError = "Error interno al procesar: " + mensaje` y `pauseConnection: false`;
      - se sigue con la siguiente operación.
   3. Si el resultado no es `null`, suma 1 a `processed`.
   4. Si `decision.pauseConnection` es `true`:
      - llama a `store.pause(decision.lastError ?? "ERP Sync rechazó la clave.")`;
      - **deja de procesar** las restantes, cuya reserva vencerá sola;
      - devuelve `{ processed, paused: true }`.
4. Devuelve `{ processed, paused: false }`.

**`startErpSyncWorker`:**

1. Lee `readErpSyncConfig(options.env ?? process.env)`. Si `enabled` es `false`, devuelve `null` sin crear temporizadores.
2. Si está habilitada, crea:
   - el cliente con `createErpSyncClient(config)`;
   - el `store` con `options.store ?? createErpSyncStore()`;
   - un `CircuitBreaker` nuevo.
3. Ejecuta `runErpSyncCycle` cada `options.intervalMs ?? 5000` ms con `setInterval`:
   - si el ciclo anterior todavía corre, el nuevo se salta;
   - los errores del ciclo se registran con `options.log ?? console.warn` y nunca incluyen la clave.
4. Devuelve `{ stop }`, que hace `clearInterval`.

### 5. `.env.example`

En la sección ERP SYNC, agregar con comentarios breves:

```
ERP_SYNC_ENABLED=false
ERP_SYNC_WRITES_ENABLED=false
ERP_SYNC_TIMEOUT_MS=30000
```

## Criterios de aceptación

1. `npx vitest run server/erpSync` pasa completo.
2. `npx tsc --noEmit -p .` termina sin errores.
3. La migración no contiene `DROP` ni `TRUNCATE`, y ejecutarla dos veces no falla, porque todo es idempotente.
4. Ninguna sentencia de `store.ts` concatena valores en el SQL: todo va como parámetro del tag `sql`.

## Fuera de alcance

- Aplicar la migración.
- Leer datos de BR para armar los cuerpos (`buildPayload` real).
- Los enganches en la contabilización.
- Las pantallas.
- El arranque del worker en `server/_core/index.ts`.
