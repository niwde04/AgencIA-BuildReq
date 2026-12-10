import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { Client, Pool } from "pg";
import { vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { getDb } from "../db";

const adminUrl = process.env.PURCHASE_REQUEST_TEST_ADMIN_URL;
export const hasLocalProcurementDatabase = Boolean(adminUrl);

export async function withLocalProcurementDatabase(
  run: (client: Client) => Promise<void>
) {
  if (
    !adminUrl ||
    !["localhost", "127.0.0.1", "[::1]"].includes(new URL(adminUrl).hostname)
  ) {
    throw new Error("Esta prueba requiere PostgreSQL local");
  }
  const name = `buildreq_sc_${randomBytes(8).toString("hex")}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    const seed = new Client({ connectionString: url.toString() });
    vi.stubEnv("DATABASE_URL", url.toString());
    try {
      await seed.connect();
      const { generateDrizzleJson, generateMigration } = createRequire(
        import.meta.url
      )("drizzle-kit/api") as typeof import("drizzle-kit/api");
      for (const ddl of await generateMigration(
        generateDrizzleJson({}),
        generateDrizzleJson(schema)
      )) {
        await seed.query(ddl);
      }
      await run(seed);
    } finally {
      const db = await getDb();
      if (db?.$client instanceof Pool) await db.$client.end();
      vi.unstubAllEnvs();
      await seed.end();
      await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    }
  } finally {
    await admin.end();
  }
}
