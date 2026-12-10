import "dotenv/config";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

const migrationFiles = [
  "20261210000000_secondary_financial_groups.sql",
  "20261210000100_project_secondary_financial_group.sql",
  "20261210000200_order_financial_classification.sql",
];

export async function migrateSecondaryFinancialGroups(client: Client) {
  for (const name of migrationFiles) {
    await client.query(
      await readFile(new URL(`../drizzle/${name}`, import.meta.url), "utf8")
    );
  }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL es obligatoria");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  try {
    await client.connect();
    await client.query("SET lock_timeout = '10s'");
    await client.query(
      "SELECT pg_advisory_lock(hashtextextended('buildreq:secondary-financial-groups', 0))"
    );
    await migrateSecondaryFinancialGroups(client);
    console.log("Migración de grupos financieros secundarios completada.");
  } finally {
    await client.end();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
