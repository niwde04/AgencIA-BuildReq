import { sql } from "drizzle-orm";
import { getDb } from "../db";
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

/** Para usar dentro de una transacción existente, por ejemplo al contabilizar una factura. */
export async function enqueueErpSyncOperation(
  executor: { execute: (query: ReturnType<typeof sql>) => Promise<unknown> },
  kind: ErpSyncOperationKind,
  entityType: string,
  entityId: string,
): Promise<void> {
  await executor.execute(sql`
    INSERT INTO private.erp_sync_operations (kind, entity_type, entity_id)
    VALUES (${kind}, ${entityType}, ${entityId})
    ON CONFLICT ON CONSTRAINT erp_sync_operations_identity_key DO NOTHING
  `);
}

type OperationRow = {
  id: string | number;
  kind: ErpSyncOperationKind;
  entity_type: string;
  entity_id: string;
  status: ErpSyncOperation["status"];
  attempts: string | number;
  remote_id: string | null;
  approved_hash: string | null;
  send_started_at: Date | string | null;
  accepted_at: Date | string | null;
  created_at: Date | string;
  next_run_at: Date | string;
  lease_token: string;
};

async function requireDb() {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  return db;
}

export function createErpSyncStore(): ErpSyncStore {
  return {
    async isPaused() {
      const db = await requireDb();
      const result = await db.execute<{ paused: boolean }>(sql`
        SELECT paused FROM private.erp_sync_control WHERE id = 1
      `);
      return result.rows[0]?.paused ?? false;
    },

    async pause(reason) {
      const db = await requireDb();
      await db.execute(sql`
        UPDATE private.erp_sync_control
        SET paused = true, paused_reason = ${reason}, paused_at = now(), updated_at = now()
        WHERE id = 1
      `);
    },

    async resume() {
      const db = await requireDb();
      await db.execute(sql`
        UPDATE private.erp_sync_control
        SET paused = false, paused_reason = null, paused_at = null, updated_at = now()
        WHERE id = 1
      `);
    },

    async claimDue(limit, leaseMs, now) {
      const db = await requireDb();
      const result = await db.execute<OperationRow>(sql`
        WITH due AS (
          SELECT id FROM private.erp_sync_operations
          WHERE status IN ('pending', 'waiting_dependency', 'uncertain', 'accepted')
            AND next_run_at <= ${now}
            AND (lease_expires_at IS NULL OR lease_expires_at < ${now})
          ORDER BY next_run_at, id
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE private.erp_sync_operations AS operations
        SET lease_token = gen_random_uuid(),
            lease_expires_at = ${now}::timestamptz + ${leaseMs}::int * interval '1 millisecond',
            updated_at = now()
        FROM due
        WHERE operations.id = due.id
        RETURNING operations.*
      `);
      // UPDATE RETURNING no garantiza el orden del CTE.
      return result.rows.sort((a, b) =>
        new Date(a.next_run_at).getTime() - new Date(b.next_run_at).getTime()
          || Number(a.id) - Number(b.id)
      ).map(row => ({
        op: {
          id: Number(row.id),
          kind: row.kind,
          entityType: row.entity_type,
          entityId: String(row.entity_id),
          status: row.status,
          attempts: Number(row.attempts),
          remoteId: row.remote_id,
          approvedHash: row.approved_hash,
          sendStartedAt: row.send_started_at === null ? null : new Date(row.send_started_at),
          acceptedAt: row.accepted_at === null ? null : new Date(row.accepted_at),
          createdAt: new Date(row.created_at),
        },
        leaseToken: row.lease_token,
      }));
    },

    async markSendStarted(opId, leaseToken, at) {
      const db = await requireDb();
      const result = await db.execute(sql`
        UPDATE private.erp_sync_operations
        SET send_started_at = ${at}, status = 'uncertain',
            next_run_at = ${at}::timestamptz + interval '2 minutes', updated_at = now()
        WHERE id = ${opId} AND lease_token = ${leaseToken} AND lease_expires_at > ${at}
        RETURNING id
      `);
      return result.rows.length > 0;
    },

    async saveDecision(opId, leaseToken, decision) {
      const db = await requireDb();
      const approvalUpdates: ReturnType<typeof sql>[] = [];
      if (decision.prepared) {
        const { body, hash, review } = decision.prepared;
        approvalUpdates.push(sql`
          prepared_payload = ${JSON.stringify(body)}::jsonb,
          prepared_hash = ${hash},
          prepared_review = ${JSON.stringify(review)}::jsonb,
          prepared_at = now()
        `);
      }
      if (decision.clearApproval === true) {
        approvalUpdates.push(sql`
          approved_hash = null, approved_by = null, approved_at = null
        `);
      }
      return db.transaction(async tx => {
        const result = await tx.execute(sql`
          UPDATE private.erp_sync_operations
          SET status = ${decision.status}, attempts = ${decision.attempts},
              next_run_at = coalesce(${decision.nextRunAt}::timestamptz, now()),
              remote_id = ${decision.remoteId}, last_error = ${decision.lastError},
              accepted_at = ${decision.acceptedAt}, updated_at = now(),
              lease_token = null, lease_expires_at = null
              ${approvalUpdates.length ? sql`, ${sql.join(approvalUpdates, sql`, `)}` : sql``}
          WHERE id = ${opId} AND lease_token = ${leaseToken}
          RETURNING id
        `);
        if (result.rows.length === 0) return false;
        await tx.execute(sql`
          INSERT INTO private.erp_sync_attempts
            (operation_id, status, attempts, remote_id, last_error)
          VALUES (${opId}, ${decision.status}, ${decision.attempts},
                  ${decision.remoteId}, ${decision.lastError})
        `);
        return true;
      });
    },

    async getLink(entityType, entityId) {
      const db = await requireDb();
      const result = await db.execute<{ remote_id: string }>(sql`
        SELECT remote_id FROM private.erp_sync_links
        WHERE entity_type = ${entityType} AND entity_id = ${entityId}
      `);
      return result.rows[0]?.remote_id ?? null;
    },

    async saveLink(entityType, entityId, remoteId) {
      const db = await requireDb();
      await db.execute(sql`
        INSERT INTO private.erp_sync_links (entity_type, entity_id, remote_id)
        VALUES (${entityType}, ${entityId}, ${remoteId})
        ON CONFLICT (entity_type, entity_id)
        DO UPDATE SET remote_id = EXCLUDED.remote_id, updated_at = now()
      `);
    },

    async enqueue(kind, entityType, entityId) {
      await enqueueErpSyncOperation(await requireDb(), kind, entityType, entityId);
    },
  };
}
