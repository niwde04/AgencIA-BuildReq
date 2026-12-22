import "dotenv/config";
import { backfillArticleCostHistory } from "../server/articleCostHistory";
import { getDb } from "../server/db";

// Without --apply the preview uses a read-only transaction.
async function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter(arg => arg !== "--apply");
  if (unknown.length > 0) {
    throw new Error(`Argumento desconocido: ${unknown.join(" ")}`);
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const target = new URL(process.env.DATABASE_URL);
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  try {
    const result = await backfillArticleCostHistory(db, {
      apply: args.includes("--apply"),
    });
    console.log(
      JSON.stringify(
        {
          host: target.hostname,
          database: target.pathname.slice(1),
          ...result,
        },
        null,
        2
      )
    );
  } finally {
    await (db as any).$client?.end();
  }
}

main().catch(error => {
  console.error("Article cost history backfill failed", {
    code: error.code,
    message: error.message,
  });
  process.exitCode = 1;
});
