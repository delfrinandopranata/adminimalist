import pg from "pg";
import { migrate } from "../scripts/migrate";
import { seedDemo } from "../scripts/demo";

// Fresh real PostgreSQL schema for every run.
export default async function setup() {
  const admin = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://adm:adm@localhost:5432/adminimalist_test";
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await c.end();
  await migrate(admin);
  const s = new pg.Client({ connectionString: admin });
  await s.connect();
  await seedDemo(s);
  await s.end();
}
