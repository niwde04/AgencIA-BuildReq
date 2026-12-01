import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { readErpSyncConfig } from "./client";
import type {
  ErpSyncOperationKind,
  ErpSyncOperationStatus,
  ErpSyncReview,
} from "./policy";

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
  preparedPayload: unknown | null;
  preparedReview: ErpSyncReview | null;
  preparedAt: Date | null;
  approved: boolean;
  approvedByName: string | null;
  approvedAt: Date | null;
  cancelledByName: string | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  fixNote: string | null;
  fixMarkedByName: string | null;
  fixMarkedAt: Date | null;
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
  prepared_payload: unknown | null;
  prepared_hash: string | null;
  prepared_review: ErpSyncReview | null;
  prepared_at: Date | string | null;
  approved_hash: string | null;
  approved_by_name: string | null;
  approved_at: Date | string | null;
  cancelled_by_name: string | null;
  cancelled_at: Date | string | null;
  cancel_reason: string | null;
  fix_note: string | null;
  fix_marked_by_name: string | null;
  fix_marked_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

type HistoryRow = {
  status: string;
  attempts: string | number;
  remote_id: string | null;
  last_error: string | null;
  note: string | null;
  actor_name: string | null;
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
    preparedPayload: row.prepared_payload,
    preparedReview: row.prepared_review,
    preparedAt: row.prepared_at === null ? null : new Date(row.prepared_at),
    approved:
      row.approved_hash !== null && row.approved_hash === row.prepared_hash,
    approvedByName: row.approved_by_name,
    approvedAt: row.approved_at === null ? null : new Date(row.approved_at),
    cancelledByName: row.cancelled_by_name,
    cancelledAt: row.cancelled_at === null ? null : new Date(row.cancelled_at),
    cancelReason: row.cancel_reason,
    fixNote: row.fix_note,
    fixMarkedByName: row.fix_marked_by_name,
    fixMarkedAt:
      row.fix_marked_at === null ? null : new Date(row.fix_marked_at),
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

const operationSelect = sql`
  SELECT operations.*, approver.name AS approved_by_name,
         canceller.name AS cancelled_by_name, marker.name AS fix_marked_by_name
  FROM private.erp_sync_operations AS operations
  LEFT JOIN public.users AS approver ON approver.id = operations.approved_by
  LEFT JOIN public.users AS canceller ON canceller.id = operations.cancelled_by
  LEFT JOIN public.users AS marker ON marker.id = operations.fix_marked_by
`;

export async function listErpSyncOperations(input: {
  status?: ErpSyncOperationStatus;
  statuses?: ErpSyncOperationStatus[];
  kind?: ErpSyncOperationKind;
  search?: string;
  page: number;
  pageSize: 25 | 50 | 100;
}): Promise<{ rows: ErpSyncOperationRow[]; total: number }> {
  const db = await requireDb();
  const filters = [sql`true`];
  if (input.status) filters.push(sql`operations.status = ${input.status}`);
  if (input.statuses)
    filters.push(
      sql`operations.status = ANY(${sql.param(input.statuses)}::text[])`
    );
  if (input.kind) filters.push(sql`operations.kind = ${input.kind}`);
  if (input.search) {
    const pattern = `%${input.search.replace(/[!%_]/g, "!$&")}%`;
    filters.push(
      sql`(operations.entity_id ILIKE ${pattern} ESCAPE '!' OR operations.last_error ILIKE ${pattern} ESCAPE '!')`
    );
  }
  const where = sql.join(filters, sql` AND `);
  const [operations, total] = await Promise.all([
    db.execute<OperationRow>(sql`
      ${operationSelect} WHERE ${where}
      ORDER BY operations.updated_at DESC, operations.id DESC
      LIMIT ${input.pageSize} OFFSET ${(input.page - 1) * input.pageSize}
    `),
    db.execute<{ total: string | number }>(sql`
      SELECT count(*) AS total FROM private.erp_sync_operations AS operations WHERE ${where}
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
    note: string | null;
    actorName: string | null;
    createdAt: Date;
  }>;
} | null> {
  const db = await requireDb();
  const result = await db.execute<OperationRow>(sql`
    ${operationSelect} WHERE operations.id = ${id}
  `);
  if (!result.rows[0]) return null;
  const history = await db.execute<HistoryRow>(sql`
    SELECT history.status, history.attempts, history.remote_id, history.last_error,
           history.created_at, history.note, actor.name AS actor_name
    FROM private.erp_sync_attempts AS history
    LEFT JOIN public.users AS actor ON actor.id = history.actor_id
    WHERE history.operation_id = ${id}
    ORDER BY history.created_at DESC, history.id DESC LIMIT 50
  `);
  return {
    operation: toOperation(result.rows[0]),
    history: history.rows.map(row => ({
      status: row.status,
      attempts: Number(row.attempts),
      remoteId: row.remote_id,
      lastError: row.last_error,
      note: row.note,
      actorName: row.actor_name,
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

/** null si se puede anular; si no, el motivo en español. */
export function cancelBlockReason(op: {
  status: string;
  remoteId: string | null;
}): string | null {
  if (op.remoteId !== null)
    return "La operación ya llegó a ERP Sync; márquela como «Corregir en SAP».";
  if (op.status === "uncertain")
    return "La operación pudo haber llegado a ERP Sync; espere a que se verifique.";
  if (op.status === "cancelled") return "La operación ya está anulada.";
  if (
    ![
      "awaiting_approval",
      "pending",
      "waiting_dependency",
      "blocked",
      "dead",
    ].includes(op.status)
  )
    return "Esta operación no se puede anular en su estado actual.";
  return null;
}

/** null si se puede marcar «Corregir en SAP»; si no, el motivo. */
export function fixInSapBlockReason(op: {
  status: string;
  remoteId: string | null;
}): string | null {
  if (op.status === "fix_in_sap")
    return "La operación ya está marcada para corregir en SAP.";
  if (
    op.remoteId === null ||
    !["accepted", "synced", "review"].includes(op.status)
  )
    return "Solo se pueden marcar operaciones que ya llegaron a ERP Sync.";
  return null;
}

type ActionRow = {
  status: ErpSyncOperationStatus;
  attempts: string | number;
  remote_id: string | null;
  prepared_hash: string | null;
  lease_active: boolean | null;
};

async function applyAdminAction<Status extends ErpSyncOperationStatus>(
  id: number,
  actorId: number,
  prepare: (row: ActionRow) => {
    status: Status;
    updates?: ReturnType<typeof sql>;
    note: string;
  }
): Promise<{ status: Status } | null> {
  const db = await requireDb();
  return db.transaction(async tx => {
    const result = await tx.execute<ActionRow>(sql`
      SELECT status, attempts, remote_id, prepared_hash,
             lease_expires_at > now() AS lease_active
      FROM private.erp_sync_operations WHERE id = ${id} FOR UPDATE
    `);
    const row = result.rows[0];
    if (!row) return null;
    if (row.lease_active) {
      throw new ErpSyncAdminError(
        "La operación se está procesando; intente de nuevo en unos minutos."
      );
    }
    const { status, updates, note } = prepare(row);
    await tx.execute(sql`
      UPDATE private.erp_sync_operations
      SET status = ${status}, updated_at = now()
          ${updates ? sql`, ${updates}` : sql``}
      WHERE id = ${id}
    `);
    await tx.execute(sql`
      INSERT INTO private.erp_sync_attempts
        (operation_id, status, attempts, remote_id, actor_id, note)
      VALUES (${id}, ${status}, ${Number(row.attempts)}, ${row.remote_id}, ${actorId}, ${note})
    `);
    return { status };
  });
}

export async function approveErpSyncOperations(
  ids: number[],
  actorId: number
): Promise<{
  approved: number[];
  skipped: Array<{ id: number; reason: string }>;
}> {
  const approved: number[] = [];
  const skipped: Array<{ id: number; reason: string }> = [];
  for (const id of Array.from(new Set(ids))) {
    try {
      const result = await applyAdminAction(id, actorId, row => {
        if (row.status !== "awaiting_approval" || row.prepared_hash === null) {
          throw new ErpSyncAdminError(
            "Solo se pueden aprobar operaciones por aprobar."
          );
        }
        return {
          status: "pending",
          updates: sql`approved_hash = prepared_hash, approved_by = ${actorId},
                       approved_at = now(), next_run_at = now(), last_error = null`,
          note: "Aprobada.",
        };
      });
      if (result === null)
        skipped.push({ id, reason: "La operación no existe." });
      else approved.push(id);
    } catch (error) {
      if (!(error instanceof ErpSyncAdminError)) throw error;
      skipped.push({ id, reason: error.message });
    }
  }
  return { approved, skipped };
}

export async function cancelErpSyncOperation(
  id: number,
  reason: string,
  actorId: number
): Promise<{ status: "cancelled" } | null> {
  return applyAdminAction(id, actorId, row => {
    const blocked = cancelBlockReason({
      status: row.status,
      remoteId: row.remote_id,
    });
    if (blocked !== null) throw new ErpSyncAdminError(blocked);
    return {
      status: "cancelled",
      updates: sql`cancelled_by = ${actorId}, cancelled_at = now(), cancel_reason = ${reason},
                   lease_token = null, lease_expires_at = null`,
      note: `Anulada: ${reason}`,
    };
  });
}

export async function restoreErpSyncOperation(
  id: number,
  actorId: number
): Promise<{ status: "pending" } | null> {
  return applyAdminAction(id, actorId, row => {
    if (row.status !== "cancelled")
      throw new ErpSyncAdminError(
        "Solo se pueden restaurar operaciones anuladas."
      );
    return {
      status: "pending",
      updates: sql`next_run_at = now(), cancelled_by = null, cancelled_at = null,
                   cancel_reason = null, approved_hash = null, approved_by = null, approved_at = null`,
      note: "Restaurada.",
    };
  });
}

export async function markErpSyncFixInSap(
  id: number,
  note: string,
  actorId: number
): Promise<{ status: "fix_in_sap" } | null> {
  return applyAdminAction(id, actorId, row => {
    const blocked = fixInSapBlockReason({
      status: row.status,
      remoteId: row.remote_id,
    });
    if (blocked !== null) throw new ErpSyncAdminError(blocked);
    return {
      status: "fix_in_sap",
      updates: sql`fix_note = ${note}, fix_marked_by = ${actorId}, fix_marked_at = now()`,
      note: `Corregir en SAP: ${note}`,
    };
  });
}

export async function resolveErpSyncFixInSap(
  id: number,
  note: string,
  actorId: number
): Promise<{ status: "synced" } | null> {
  return applyAdminAction(id, actorId, row => {
    if (row.status !== "fix_in_sap")
      throw new ErpSyncAdminError(
        "Solo se pueden resolver operaciones marcadas para corregir en SAP."
      );
    return {
      status: "synced",
      note: `Corregido en SAP: ${note}`,
    };
  });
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
      ![
        "awaiting_approval",
        "blocked",
        "dead",
        "review",
        "waiting_dependency",
      ].includes(row.status)
    ) {
      throw new ErpSyncAdminError(
        "Solo se pueden revalidar operaciones por aprobar, bloqueadas, en revisión, en espera o en cola muerta."
      );
    }
    if (row.lease_active) {
      throw new ErpSyncAdminError(
        "La operación se está procesando; intente de nuevo en unos minutos."
      );
    }
    const status = revalidatedStatus({
      kind: row.kind,
      remoteId: row.remote_id,
      sendStartedAt:
        row.send_started_at === null ? null : new Date(row.send_started_at),
    });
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
