import "dotenv/config";
import { readFileSync } from "node:fs";
import { Client } from "pg";

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const target = new URL(process.env.DATABASE_URL);
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10_000,
  });

  try {
    await client.connect();
    await client.query(
      readFileSync(
        new URL(
          "../drizzle/20261203000000_article_cost_history.sql",
          import.meta.url
        ),
        "utf8"
      )
    );
    const table = await client.query(
      `select c.relrowsecurity as "rowSecurity",
              (select count(*)::int from information_schema.columns
                where table_schema = 'public' and table_name = 'articleCostHistory') as "columns",
              (select count(*)::int from "articleCostHistory") as "rows"
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = 'articleCostHistory'`
    );
    const [info] = table.rows;
    if (!info || info.rowSecurity !== true || info.columns !== 26) {
      throw new Error(
        "La tabla articleCostHistory no quedó creada como se esperaba."
      );
    }
    console.log(
      JSON.stringify(
        {
          migration: "20261203000000_article_cost_history",
          host: target.hostname,
          database: target.pathname.slice(1),
          table: "articleCostHistory",
          columns: info.columns,
          rows: info.rows,
          rowSecurity: info.rowSecurity,
        },
        null,
        2
      )
    );
  } finally {
    await client.end();
  }
}

main().catch(error => {
  console.error("Article cost history migration failed", {
    code: error.code,
    message: error.message,
  });
  process.exitCode = 1;
});
