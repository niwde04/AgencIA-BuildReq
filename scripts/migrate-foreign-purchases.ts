import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { Client } from "pg";

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const url = process.env.DATABASE_URL;
  const expected = process.env.FOREIGN_MIGRATION_EXPECT_HOST;
  if (!url || !expected || new URL(url).hostname !== expected) {
    throw new Error(
      "Verifique DATABASE_URL e indique el host de destino en FOREIGN_MIGRATION_EXPECT_HOST."
    );
  }
  const files = [
    "20261210000400_foreign_purchases.sql",
    "20261210000500_foreign_transfer_costs.sql",
    "20261210000600_foreign_return_allocations.sql",
    "20261210000700_foreign_consumption_allocations.sql",
    "20261210000800_virtual_invoice_consumption.sql",
    "20261217000100_foreign_shipment_invoices.sql",
    "20261217000200_virtual_warehouse_close.sql",
    "20261217000300_retire_virtual_invoice_review.sql",
    "20261221000100_foreign_cost_tag_creators.sql",
  ];
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('buildreq/foreign-purchases/migrations'))"
    );
    await client.query("CREATE SCHEMA IF NOT EXISTS private");
    await client.query(
      "CREATE TABLE IF NOT EXISTS private.buildreq_foreign_migrations (filename text primary key, checksum text not null, applied_at timestamptz not null default now())"
    );
    for (const name of files) {
      const raw = (
        await readFile(new URL("../drizzle/" + name, import.meta.url), "utf8")
      )
        .replace(/\r\n/g, "\n")
        .trim();
      const checksum = createHash("sha256").update(raw).digest("hex");
      const found = await client.query(
        "SELECT checksum FROM private.buildreq_foreign_migrations WHERE filename=$1",
        [name]
      );
      if (found.rows.length) {
        if (found.rows[0].checksum !== checksum)
          throw new Error("Cambió la migración ya aplicada " + name);
        continue;
      }
      const match = raw.match(/^BEGIN;\s*([\s\S]*)\s*COMMIT;$/i);
      if (!match)
        throw new Error("No se pudo validar la transacción de " + name);
      await client.query(match[1]);
      await client.query(
        "INSERT INTO private.buildreq_foreign_migrations(filename,checksum) VALUES ($1,$2)",
        [name, checksum]
      );
    }
    await client.query(dryRun ? "ROLLBACK" : "COMMIT");
    console.log(
      dryRun
        ? "Ensayo de migraciones revertido correctamente."
        : "Migraciones de compras extranjeras verificadas."
    );
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
