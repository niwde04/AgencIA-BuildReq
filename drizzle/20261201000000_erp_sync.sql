BEGIN;

CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS private.erp_sync_operations (
  id bigserial PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN (
    'supplier.upsert', 'item.upsert', 'invoice.create', 'retention.create',
    'credit_note.create', 'payment.create', 'reconciliation.create'
  )),
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'waiting_dependency', 'blocked', 'uncertain',
    'accepted', 'synced', 'review', 'dead',
    'awaiting_approval', 'cancelled', 'fix_in_sap'
  )),
  attempts integer NOT NULL DEFAULT 0,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  remote_id uuid,
  last_error text,
  send_started_at timestamptz,
  accepted_at timestamptz,
  prepared_payload jsonb,
  prepared_hash text,
  prepared_review jsonb,
  prepared_at timestamptz,
  approved_hash text,
  approved_by integer,
  approved_at timestamptz,
  cancelled_by integer,
  cancelled_at timestamptz,
  cancel_reason text,
  fix_note text,
  fix_marked_by integer,
  fix_marked_at timestamptz,
  lease_token uuid,
  lease_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT erp_sync_operations_identity_key UNIQUE (kind, entity_type, entity_id)
);

CREATE INDEX IF NOT EXISTS erp_sync_operations_due_idx
  ON private.erp_sync_operations (status, next_run_at);

CREATE TABLE IF NOT EXISTS private.erp_sync_attempts (
  id bigserial PRIMARY KEY,
  operation_id bigint NOT NULL REFERENCES private.erp_sync_operations(id) ON DELETE CASCADE,
  status text NOT NULL,
  attempts integer NOT NULL,
  remote_id uuid,
  last_error text,
  actor_id integer,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS erp_sync_attempts_operation_idx
  ON private.erp_sync_attempts (operation_id, created_at);

CREATE TABLE IF NOT EXISTS private.erp_sync_links (
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  remote_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS private.erp_sync_control (
  id smallint PRIMARY KEY CHECK (id = 1),
  paused boolean NOT NULL DEFAULT false,
  paused_reason text,
  paused_at timestamptz,
  cutoff_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO private.erp_sync_control (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.suppliers ADD COLUMN IF NOT EXISTS "isLocal" boolean;
ALTER TABLE public."financialGroups" ADD COLUMN IF NOT EXISTS "sapAccountCode" varchar(50);
-- El grupo financiero de cada tipo de retención ya vive en "financialNoteConcepts" (ver syncRetentionConcept).

-- Revocar solo los objetos de esta integración y los roles presentes.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE private.erp_sync_operations, private.erp_sync_attempts,
      private.erp_sync_links, private.erp_sync_control FROM anon;
    REVOKE ALL ON SEQUENCE private.erp_sync_operations_id_seq,
      private.erp_sync_attempts_id_seq FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE private.erp_sync_operations, private.erp_sync_attempts,
      private.erp_sync_links, private.erp_sync_control FROM authenticated;
    REVOKE ALL ON SEQUENCE private.erp_sync_operations_id_seq,
      private.erp_sync_attempts_id_seq FROM authenticated;
  END IF;
END $$;

COMMIT;
