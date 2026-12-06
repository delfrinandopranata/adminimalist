import { readdirSync } from "node:fs";
import { join } from "node:path";
import { pool } from "@/lib/db";

// Readiness: DB reachable, all migrations applied, a worker heartbeat in the last 60s. Exposes counts only.
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const expected = readdirSync(join(process.cwd(), "migrations")).filter((f) => f.endsWith(".sql")).length;
    const [m, j, w] = await Promise.all([
      pool().query("SELECT count(*)::int n FROM schema_migrations"),
      pool().query("SELECT count(*) FILTER (WHERE status='pending')::int AS pending, count(*) FILTER (WHERE status='dead')::int AS dead, count(*) FILTER (WHERE status='running' AND locked_at < now() - interval '5 minutes')::int AS stuck FROM jobs"),
      pool().query("SELECT count(*)::int AS live, extract(epoch FROM now() - max(seen_at))::int AS last_seen_s FROM worker_heartbeats WHERE seen_at > now() - interval '60 seconds'"),
    ]);
    const migrations = { applied: m.rows[0].n, expected };
    const ok = migrations.applied >= expected && w.rows[0].live > 0;
    return Response.json({ ok, db: "up", migrations, jobs: j.rows[0], workers: w.rows[0] }, { status: ok ? 200 : 503 });
  } catch {
    return Response.json({ ok: false, db: "down" }, { status: 503 });
  }
}
