import "dotenv/config";
import { readFile } from "node:fs/promises";
import { Client } from "pg";

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL es obligatoria");
  const migration = await readFile(
    new URL("../drizzle/20261210000300_article_isv_retention.sql", import.meta.url),
    "utf8"
  );
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(migration);
    console.log("Esquema de retención de ISV del 15 % listo.");
  } finally {
    await client.end();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
