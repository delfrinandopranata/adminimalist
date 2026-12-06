import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

// Runs pending SQL migrations as the owner role, then grants the non-owner app role (subject to RLS).
export async function migrate(url = process.env.DATABASE_ADMIN_URL!, appRole = process.env.APP_DB_ROLE ?? "adm_app", appPassword = process.env.APP_DB_PASSWORD ?? "adm_app") {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock(424242)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const dir = join(import.meta.dirname, "..", "migrations");
    const done = new Set((await client.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      if (done.has(f)) continue;
      await client.query("BEGIN");
      await client.query(readFileSync(join(dir, f), "utf8"));
      await client.query("INSERT INTO schema_migrations(name) VALUES ($1)", [f]);
      await client.query("COMMIT");
      console.log("applied", f);
    }
    const exists = await client.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [appRole]);
    if (!exists.rowCount) await client.query(`CREATE ROLE ${client.escapeIdentifier(appRole)} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${client.escapeLiteral(appPassword)}`);
    const r = client.escapeIdentifier(appRole);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${r}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${r}`);
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${r}`);
  } finally {
    await client.query("SELECT pg_advisory_unlock(424242)").catch(() => {});
    await client.end();
  }
}

if (process.argv[1]?.endsWith("migrate.ts")) {
  migrate().then(() => console.log("migrations complete"), (e) => { console.error(e); process.exit(1); });
}
