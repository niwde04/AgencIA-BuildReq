import "dotenv/config";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { getDb } from "../server/db";

async function main() {
  const quality = process.argv.includes("--quality");
  const baseMigration =
    "../drizzle/20261001155841_invoice_accounting_reversal.sql";
  const qualityMigration =
    "../drizzle/20261130000000_invoice_quality_reversal.sql";
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  try {
    await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(20261001,155841)`);
      await tx.execute(sql`set local lock_timeout='10s'`);
      const installed = await tx.execute(sql`select
        to_regprocedure('private.invoice_quality_reversal_active(integer)') is not null as quality`);
      const migrations = quality ? [qualityMigration] : [baseMigration];
      // Reapplying the base migration replaces its original three-argument function.
      if (!quality && installed.rows[0]?.quality)
        migrations.push(qualityMigration);
      for (const migration of migrations) {
        await tx.execute(
          sql.raw(readFileSync(new URL(migration, import.meta.url), "utf8"))
        );
      }
    });
    console.log(
      quality
        ? "Invoice quality reversal migration applied."
        : "Invoice reversal migration applied."
    );
  } finally {
    await (db as any).$client?.end();
  }
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
