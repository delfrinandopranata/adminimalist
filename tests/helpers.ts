import { spawn, type ChildProcess } from "node:child_process";
import pg from "pg";
import { pool } from "../src/lib/db";
import { USERS } from "../scripts/demo";
import { withCtx, type Ctx } from "../src/lib/service";

export async function uid(who: keyof typeof USERS) {
  return (await pool().query("SELECT id FROM users WHERE email=$1", [USERS[who]])).rows[0].id as string;
}
export async function as<T>(who: keyof typeof USERS, tenant: string, fn: (ctx: Ctx) => Promise<T>) {
  return withCtx(tenant, await uid(who), fn);
}

/** Starts the real worker process against the test database. */
export function startWorker(): ChildProcess {
  return spawn(process.execPath, ["--import", "tsx", "worker/index.ts"], {
    env: { ...process.env, WORKER_POLL_MS: "50", LOG_SILENT: "1", JOB_MAX_ATTEMPTS: "3", JOB_BACKOFF_MS: "50" }, stdio: "inherit",
  });
}
export async function drainJobs(timeoutMs = 20000) {
  const admin = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await admin.connect();
  try {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const r = await admin.query("SELECT count(*)::int AS n FROM jobs WHERE status IN ('pending','running')");
      if (r.rows[0].n === 0) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("jobs did not drain");
  } finally { await admin.end(); }
}
