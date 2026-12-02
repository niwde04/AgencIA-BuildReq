import "dotenv/config";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

export const supplierCreditMigrations = [
  "20261201000000_supplier_credits.sql",
  "20261201000100_supplier_credit_evidence.sql",
  "20261201000200_supplier_note_returns.sql",
] as const;

export async function installSupplierCreditSchema(client: Client) {
  for (const name of supplierCreditMigrations) {
    await client.query(
      readFileSync(new URL(`../drizzle/${name}`, import.meta.url), "utf8")
    );
  }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL es obligatoria");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  try {
    await client.connect();
    await client.query("set lock_timeout='10s'; set statement_timeout='60s'");
    await client.query(
      "select pg_advisory_lock(hashtextextended('buildreq:supplier-credit-migration',0))"
    );
    await installSupplierCreditSchema(client);
    console.log("Esquema de créditos de proveedor verificado.");
  } finally {
    await client.end();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
