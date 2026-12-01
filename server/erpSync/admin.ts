import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { readErpSyncConfig } from "./client";
import type { ErpSyncOperationKind, ErpSyncOperationStatus } from "./policy";

export class ErpSyncAdminError extends Error {}

export type ErpSyncOperationRow = {
  id: number;
  kind: ErpSyncOperationKind;
  entityType: string;
  entityId: string;
  status: ErpSyncOperationStatus;
  attempts: number;
  nextRunAt: Date;
  remoteId: string | null;
  lastError: string | null;
  sendStartedAt: Date | null;
  acceptedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

type OperationRow = {
  id: string | number;
  kind: ErpSyncOperationKind;
  entity_type: string;
  entity_id: string;
  status: ErpSyncOperationStatus;
  attempts: string | number;
  next_run_at: Date | string;
  remote_id: string | null;
  last_error: string | null;
  send_started_at: Date | string | null;
  accepted_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

type HistoryRow = {
  status: string;
  attempts: string | number;
  remote_id: string | null;
  last_error: string | null;
  created_at: Date | string;
};

async function requireDb() {
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible.");
  return db;
}

function toOperation(row: OperationRow): ErpSyncOperationRow {
  return {
    id: Number(row.id),
    kind: row.kind,
    entityType: row.entity_type,
    entityId: String(row.entity_id),
    status: row.status,
    attempts: Number(row.attempts),
    nextRunAt: new Date(row.next_run_at),
    remoteId: row.remote_id,
    lastError: row.last_error,
    sendStartedAt:
      row.send_started_at === null ? null : new Date(row.send_started_at),
    acceptedAt: row.accepted_at === null ? null : new Date(row.accepted_at),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export async function getErpSyncStatus(): Promise<{
  enabled: boolean;
  writesEnabled: boolean;
  paused: boolean;
  pausedReason: string | null;
  counts: Record<ErpSyncOperationStatus, number>;
}> {
  const { enabled, writesEnabled } = readErpSyncConfig();
  const db = await requireDb();
  const [control, totals] = await Promise.all([
    db.execute<{ paused: boolean; paused_reason: string | null }>(sql`
      SELECT paused, paused_reason FROM private.erp_sync_control WHERE id = 1
    `),
    db.execute<{ status: ErpSyncOperationStatus; count: string | number }>(sql`
      SELECT status, count(*) AS count FROM private.erp_sync_operations GROUP BY status
    `),
  ]);
  const counts: Record<ErpSyncOperationStatus, number> = {
    pending: 0,
    waiting_dependency: 0,
    blocked: 0,
    uncertain: 0,
    accepted: 0,
    synced: 0,
    review: 0,
    dead: 0,
    awaiting_approval: 0,
    cancelled: 0,
    fix_in_sap: 0,
  };
  for (const row of totals.rows) counts[row.status] = Number(row.count);
  return {
    enabled,
    writesEnabled,
    paused: control.rows[0]?.paused ?? false,
    pausedReason: control.rows[0]?.paused_reason ?? null,
    counts,
  };
}

export async function listErpSyncOperations(input: {
  status?: ErpSyncOperationStatus;
  kind?: ErpSyncOperationKind;
  search?: string;
  page: number;
  pageSize: 25 | 50 | 100;
}): Promise<{ rows: ErpSyncOperationRow[]; total: number }> {
  const db = await requireDb();
  const filters = [sql`true`];
  if (input.status) filters.push(sql`status = ${input.status}`);
  if (input.kind) filters.push(sql`kind = ${input.kind}`);
  if (input.search) {
    const pattern = `%${input.search.replace(/[!%_]/g, "!$&")}%`;
    filters.push(
      sql`(entity_id ILIKE ${pattern} ESCAPE '!' OR last_error ILIKE ${pattern} ESCAPE '!')`
    );
  }
  const where = sql.join(filters, sql` AND `);
  const [operations, total] = await Promise.all([
    db.execute<OperationRow>(sql`
      SELECT * FROM private.erp_sync_operations WHERE ${where}
      ORDER BY updated_at DESC, id DESC
      LIMIT ${input.pageSize} OFFSET ${(input.page - 1) * input.pageSize}
    `),
    db.execute<{ total: string | number }>(sql`
      SELECT count(*) AS total FROM private.erp_sync_operations WHERE ${where}
    `),
  ]);
  return {
    rows: operations.rows.map(toOperation),
    total: Number(total.rows[0].total),
  };
}

export async function getErpSyncOperationDetail(id: number): Promise<{
  operation: ErpSyncOperationRow;
  history: Array<{
    status: string;
    attempts: number;
    remoteId: string | null;
    lastError: string | null;
    createdAt: Date;
  }>;
} | null> {
  const db = await requireDb();
  const result = await db.execute<OperationRow>(sql`
    SELECT * FROM private.erp_sync_operations WHERE id = ${id}
  `);
  if (!result.rows[0]) return null;
  const history = await db.execute<HistoryRow>(sql`
    SELECT status, attempts, remote_id, last_error, created_at
    FROM private.erp_sync_attempts WHERE operation_id = ${id}
    ORDER BY created_at DESC, id DESC LIMIT 50
  `);
  return {
    operation: toOperation(result.rows[0]),
    history: history.rows.map(row => ({
      status: row.status,
      attempts: Number(row.attempts),
      remoteId: row.remote_id,
      lastError: row.last_error,
      createdAt: new Date(row.created_at),
    })),
  };
}

export function revalidatedStatus(op: {
  kind: ErpSyncOperationKind;
  remoteId: string | null;
  sendStartedAt: Date | null;
}): ErpSyncOperationStatus {
  if (op.kind === "supplier.upsert" || op.kind === "item.upsert")
    return "pending";
  if (op.remoteId !== null) return "accepted";
  if (op.sendStartedAt !== null) return "uncertain";
  return "pending";
}

export async function revalidateErpSyncOperation(id: number): Promise<{
  status: ErpSyncOperationStatus;
} | null> {
  const db = await requireDb();
  return db.transaction(async tx => {
    const result = await tx.execute<
      OperationRow & { lease_active: boolean | null }
    >(sql`
      SELECT *, lease_expires_at > now() AS lease_active
      FROM private.erp_sync_operations WHERE id = ${id} FOR UPDATE
    `);
    const row = result.rows[0];
    if (!row) return null;
    if (
      !["blocked", "dead", "review", "waiting_dependency"].includes(row.status)
    ) {
      throw new ErpSyncAdminError(
        "Solo se pueden revalidar operaciones bloqueadas, en revisión, en espera o en cola muerta."
      );
    }
    if (row.lease_active) {
      throw new ErpSyncAdminError(
        "La operación se está procesando; intente de nuevo en unos minutos."
      );
    }
    const status = revalidatedStatus(toOperation(row));
    const attempts = row.status === "dead" ? 0 : Number(row.attempts);
    await tx.execute(sql`
      UPDATE private.erp_sync_operations
      SET status = ${status}, next_run_at = now(), last_error = null,
          attempts = ${attempts},
          accepted_at = CASE WHEN ${status} = 'accepted' THEN now() ELSE accepted_at END,
          lease_token = null, lease_expires_at = null, updated_at = now()
      WHERE id = ${id}
    `);
    await tx.execute(sql`
      INSERT INTO private.erp_sync_attempts
        (operation_id, status, attempts, remote_id, last_error)
      VALUES (${id}, ${status}, ${attempts}, ${row.remote_id}, 'Revalidada manualmente.')
    `);
    return { status };
  });
}

export async function enqueueFinancialGroupItems(): Promise<{
  enqueued: number;
  skippedWithoutAccount: number;
}> {
  const db = await requireDb();
  const result = await db.execute<{
    enqueued: string | number;
    skipped_without_account: string | number;
  }>(sql`
    WITH active_groups AS (
      SELECT "financialGroupCode", nullif(btrim("sapAccountCode"), '') AS account
      FROM public."financialGroups" WHERE "isActive" = true
    ), inserted AS (
      INSERT INTO private.erp_sync_operations (kind, entity_type, entity_id)
      SELECT 'item.upsert', 'financial_group', "financialGroupCode"
      FROM active_groups WHERE account IS NOT NULL
      ON CONFLICT ON CONSTRAINT erp_sync_operations_identity_key DO NOTHING
      RETURNING id
    )
    SELECT (SELECT count(*) FROM inserted) AS enqueued,
           (SELECT count(*) FROM active_groups WHERE account IS NULL) AS skipped_without_account
  `);
  return {
    enqueued: Number(result.rows[0].enqueued),
    skippedWithoutAccount: Number(result.rows[0].skipped_without_account),
  };
}

export async function pauseErpSync(reason: string): Promise<void> {
  const db = await requireDb();
  await db.execute(sql`
    UPDATE private.erp_sync_control
    SET paused = true, paused_reason = ${reason}, paused_at = now(), updated_at = now()
    WHERE id = 1
  `);
}

export async function resumeErpSync(): Promise<void> {
  const db = await requireDb();
  await db.execute(sql`
    UPDATE private.erp_sync_control
    SET paused = false, paused_reason = null, paused_at = null, updated_at = now()
    WHERE id = 1
  `);
}
