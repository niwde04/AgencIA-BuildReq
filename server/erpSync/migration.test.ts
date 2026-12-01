import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("migración ERP Sync", () => {
  const migration = readFileSync(
    new URL("../../drizzle/20261201000000_erp_sync.sql", import.meta.url),
    "utf8"
  );
  const lower = migration.toLowerCase();

  it("es transaccional, idempotente y sin borrados", () => {
    expect(lower).toMatch(/^\s*(--[^\n]*\n\s*)*begin;/);
    expect(lower.trim().endsWith("commit;")).toBe(true);
    expect(lower).toContain("create schema if not exists private");
    expect(lower).not.toMatch(/\bdrop\s+(table|column|schema)\b/);
    expect(lower).not.toContain("truncate");
    expect(lower.match(/create table if not exists private\.erp_sync_/g)).toHaveLength(4);
  });

  it("crea la cola con identidad única, estados válidos y reserva", () => {
    expect(migration).toContain("private.erp_sync_operations");
    expect(migration).toContain("erp_sync_operations_identity_key");
    expect(lower).toMatch(/unique\s*\(\s*kind\s*,\s*entity_type\s*,\s*entity_id\s*\)/);
    for (const status of ["pending", "waiting_dependency", "blocked", "uncertain", "accepted", "synced", "review", "dead"]) {
      expect(migration).toContain(`'${status}'`);
    }
    for (const kind of ["supplier.upsert", "item.upsert", "invoice.create", "retention.create", "credit_note.create", "payment.create", "reconciliation.create"]) {
      expect(migration).toContain(`'${kind}'`);
    }
    for (const column of ["lease_token", "lease_expires_at", "send_started_at", "accepted_at", "remote_id", "next_run_at"]) {
      expect(lower).toContain(column);
    }
    expect(migration).toContain("erp_sync_operations_due_idx");
  });

  it("crea historial, vínculos y control con una sola fila", () => {
    expect(migration).toContain("private.erp_sync_attempts");
    expect(lower).toContain("on delete cascade");
    expect(migration).toContain("private.erp_sync_links");
    expect(lower).toMatch(/primary key\s*\(\s*entity_type\s*,\s*entity_id\s*\)/);
    expect(migration).toContain("private.erp_sync_control");
    expect(lower).toMatch(/check\s*\(\s*id\s*=\s*1\s*\)/);
    expect(lower).toMatch(/insert into private\.erp_sync_control\s*\(\s*id\s*\)\s*values\s*\(\s*1\s*\)\s*on conflict/);
  });

  it("agrega las columnas nuevas sin romper datos existentes", () => {
    expect(migration).toMatch(/ALTER TABLE (public\.)?"?suppliers"? ADD COLUMN IF NOT EXISTS "isLocal" boolean/i);
    expect(migration).toMatch(/ALTER TABLE (public\.)?"financialGroups" ADD COLUMN IF NOT EXISTS "sapAccountCode" varchar\(50\)/i);
    expect(migration).toMatch(/ALTER TABLE (public\.)?"taxRetentions" ADD COLUMN IF NOT EXISTS "financialGroupCode" varchar\(20\)/i);
    expect(migration).toContain("taxRetentions_financialGroupCode_fk");
    expect(lower).toContain("pg_constraint");
    expect(lower).toContain("on update cascade");
    expect(lower).toContain("on delete set null");
    expect(lower).not.toMatch(/"isLocal" boolean[^,;\n]*not null/i);
  });

  it("quita permisos a los roles de la Data API si existen", () => {
    expect(lower).toContain("pg_roles");
    expect(lower).toMatch(/revoke all on/);
    expect(lower).toContain("anon");
    expect(lower).toContain("authenticated");
  });
});
