import type pg from "pg";
import { AppConfig } from "../src/lib/config";
import { loadPolicy, redact, type App } from "../src/lib/service";
import { log } from "../src/lib/log";

const MAX_ATTEMPTS = 5;

/** Claims and runs one job. Returns false when the queue is empty. */
export async function processOne(pool: pg.Pool): Promise<boolean> {
  const claim = await pool.query(
    `UPDATE jobs SET status='running', attempts=attempts+1
     WHERE id = (SELECT id FROM jobs WHERE status='pending' AND run_after <= now() ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
     RETURNING *`);
  if (!claim.rowCount) return false;
  const job = claim.rows[0];
  const started = Date.now();
  try {
    if (job.kind !== "notify") throw new Error(`unknown job kind ${job.kind}`);
    await notify(pool, job.tenant_id, job.payload);
    await pool.query("UPDATE jobs SET status='done', last_error=NULL WHERE id=$1", [job.id]);
    log("info", "job done", { job: job.id, kind: job.kind, ms: Date.now() - started });
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 500);
    const dead = job.attempts >= MAX_ATTEMPTS;
    await pool.query(
      "UPDATE jobs SET status=$2, last_error=$3, run_after=now() + make_interval(secs => $4) WHERE id=$1",
      [job.id, dead ? "dead" : "pending", msg, 2 ** job.attempts]);
    log(dead ? "error" : "warn", "job failed", { job: job.id, kind: job.kind, attempts: job.attempts, error: msg });
  }
  return true;
}

interface Payload { record_id: string; app_id: string; roles: string[]; include_creator: boolean; actor_id: string; event: string }

/** Each recipient's message is rendered from THEIR redacted view, re-authorized at send time. */
async function notify(pool: pg.Pool, tenantId: string, p: Payload) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const rec = (await c.query("SELECT * FROM records WHERE id=$1", [p.record_id])).rows[0];
    const a = (await c.query("SELECT id, slug, name, config FROM apps WHERE id=$1", [p.app_id])).rows[0];
    if (!rec || !a) { await c.query("COMMIT"); return; }
    const app: App = { ...a, config: AppConfig.parse(a.config) };
    const members = (await c.query("SELECT user_id, roles FROM memberships")).rows as { user_id: string; roles: string[] }[];
    const recipients = members.filter((m) => m.user_id !== p.actor_id &&
      ((p.include_creator && m.user_id === rec.created_by) || m.roles.some((r) => p.roles.includes(r))));
    for (const m of recipients) {
      const policy = await loadPolicy(c, m.user_id);
      if (!policy || !policy.canViewRecord(rec)) continue; // never notify someone who cannot see the record
      const view = redact(policy, app, rec);
      const values: Record<string, unknown> = { ...view.data, state: view.state, app: app.name };
      const render = (tpl: string) => tpl.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (_, k) => (k in values && values[k] != null ? String(values[k]) : "[restricted]"));
      const title = render(`{{${app.config.title_field}}}`);
      await c.query(
        "INSERT INTO notifications(tenant_id, user_id, record_id, subject, body) VALUES ($1,$2,$3,$4,$5)",
        [tenantId, m.user_id, rec.id, `${app.name}: ${p.event} — ${title}`, render(app.config.notification_template)]);
    }
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
