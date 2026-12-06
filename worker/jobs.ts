import type pg from "pg";
import { loadPolicy, redact, visibleRows, applyQuery, buildCsv, accessFingerprint, EXPORT_RETENTION_HOURS, type App, type Row } from "../src/lib/service";
import { AppConfig } from "../src/lib/config";
import { log } from "../src/lib/log";

const MAX_ATTEMPTS = Number(process.env.JOB_MAX_ATTEMPTS ?? 5);
const BACKOFF_MS = Number(process.env.JOB_BACKOFF_MS ?? 2000);
const STUCK_AFTER = process.env.JOB_STUCK_AFTER ?? "5 minutes";

/** Claims and runs one job. Returns false when the queue is empty. Jobs stuck in 'running' (crashed worker) are reclaimed. */
export async function processOne(pool: pg.Pool): Promise<boolean> {
  const claim = await pool.query(
    `UPDATE jobs SET status='running', attempts=attempts+1, locked_at=now()
     WHERE id = (SELECT id FROM jobs
                 WHERE (status='pending' AND run_after <= now()) OR (status='running' AND locked_at < now() - $1::interval)
                 ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
     RETURNING *`, [STUCK_AFTER]);
  if (!claim.rowCount) return false;
  const job = claim.rows[0];
  const started = Date.now();
  try {
    await inTenant(pool, job.tenant_id, async (c) => {
      if (job.kind === "notify") await notify(c, job.tenant_id, job.payload);
      else if (job.kind === "export") await generateExport(c, job.payload.export_id);
      else throw new Error(`unknown job kind ${job.kind}`);
    });
    await pool.query("UPDATE jobs SET status='done', last_error=NULL, locked_at=NULL WHERE id=$1", [job.id]);
    log("info", "job done", { job: job.id, kind: job.kind, ms: Date.now() - started });
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 500);
    const dead = job.attempts >= MAX_ATTEMPTS;
    await pool.query(
      "UPDATE jobs SET status=$2, last_error=$3, locked_at=NULL, run_after=now() + make_interval(secs => $4) WHERE id=$1",
      [job.id, dead ? "dead" : "pending", msg, (BACKOFF_MS * 2 ** (job.attempts - 1)) / 1000]);
    if (dead && job.kind === "export") {
      await inTenant(pool, job.tenant_id, (c) => c.query("UPDATE exports SET status='failed', error=$2 WHERE id=$1", [job.payload.export_id, msg])).catch(() => {});
    }
    log(dead ? "error" : "warn", dead ? "job dead" : "job failed", { job: job.id, kind: job.kind, attempts: job.attempts, error: msg });
  }
  return true;
}

async function inTenant<T>(pool: pg.Pool, tenantId: string, fn: (c: pg.PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally { c.release(); }
}

async function loadApp(c: pg.PoolClient, appId: string): Promise<App | null> {
  const a = (await c.query("SELECT id, slug, name, published_version FROM apps WHERE id=$1", [appId])).rows[0];
  if (!a) return null;
  const vs = await c.query("SELECT version, config FROM app_versions WHERE app_id=$1", [appId]);
  const versions = new Map<number, AppConfig>(vs.rows.map((v) => [v.version, AppConfig.parse(v.config)]));
  return { id: a.id, slug: a.slug, name: a.name, version: a.published_version, config: versions.get(a.published_version)!, versions };
}

interface Payload { record_id: string; app_id: string; roles: string[]; include_creator: boolean; actor_id: string; event: string; event_id?: string }

/**
 * Recipient resolution + per-recipient rendering from THEIR redacted view, re-authorized at send time.
 * dedup keys (event x recipient x channel) make retries and duplicate jobs deliver at most once.
 */
async function notify(c: pg.PoolClient, tenantId: string, p: Payload) {
  const rec: Row | undefined = (await c.query("SELECT * FROM records WHERE id=$1", [p.record_id])).rows[0];
  const app = await loadApp(c, p.app_id);
  if (!rec || !app) return;
  const members = (await c.query("SELECT m.user_id, m.roles, u.email FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.status='active'")).rows as { user_id: string; roles: string[]; email: string }[];
  const recipients = members.filter((m) => m.user_id !== p.actor_id &&
    ((p.include_creator && m.user_id === rec.created_by) || m.roles.some((r) => p.roles.includes(r))));
  const template = app.config.notification_template;
  for (const m of recipients) {
    const policy = await loadPolicy(c, m.user_id);
    if (!policy || !policy.canViewRecord(rec)) continue; // never notify someone who cannot see the record
    const view = redact(policy, app, rec);
    const values: Record<string, unknown> = { ...view.data, state: view.state, app: app.name };
    const render = (tpl: string) => tpl.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (_, k) => (k in values && values[k] != null ? String(values[k]) : "[restricted]"));
    const subject = `${app.name}: ${p.event} — ${render(`{{${app.config.title_field}}}`)}`;
    const body = render(template);
    const dedup = `${p.event_id ?? p.record_id + ":" + p.event}:${m.user_id}`;
    // inbox channel
    const ins = await c.query("INSERT INTO deliveries(tenant_id, record_id, user_id, channel, dedup_key, template_version) VALUES ($1,$2,$3,'inbox',$4,$5) ON CONFLICT DO NOTHING RETURNING id",
      [tenantId, rec.id, m.user_id, dedup, app.version]);
    if (ins.rowCount) {
      await c.query("INSERT INTO notifications(tenant_id, user_id, record_id, subject, body, dedup_key) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
        [tenantId, m.user_id, rec.id, subject, body, dedup]);
    }
    // email channel via the configured transport
    const em = await c.query("INSERT INTO deliveries(tenant_id, record_id, user_id, channel, dedup_key, template_version) VALUES ($1,$2,$3,'email',$4,$5) ON CONFLICT DO NOTHING RETURNING id",
      [tenantId, rec.id, m.user_id, dedup, app.version]);
    if (em.rowCount) await sendEmail(c, tenantId, m.email, subject, body);
  }
}

/** Transports: "test" writes to email_outbox (automated checks). Real providers are not configured in this build. */
async function sendEmail(c: pg.PoolClient, tenantId: string, to: string, subject: string, body: string) {
  const transport = process.env.EMAIL_TRANSPORT ?? "test";
  if (transport === "test") {
    await c.query("INSERT INTO email_outbox(tenant_id, to_email, subject, body) VALUES ($1,$2,$3,$4)", [tenantId, to, subject, body]);
    return;
  }
  if (transport === "fail") throw new Error("email transport unavailable (EMAIL_TRANSPORT=fail)");
  throw new Error(`email transport "${transport}" is not configured`);
}

/** Generates an export with the requester's CURRENT permissions; records an access fingerprint for download-time recheck. */
async function generateExport(c: pg.PoolClient, exportId: string) {
  const e = (await c.query("SELECT * FROM exports WHERE id=$1 FOR UPDATE", [exportId])).rows[0];
  if (!e || e.status !== "pending") return;
  const app = await loadApp(c, e.app_id);
  const policy = await loadPolicy(c, e.requested_by);
  if (!app || !policy || !policy.canAppAction("export", app.id)) {
    await c.query("UPDATE exports SET status='failed', error='Requester no longer has export access' WHERE id=$1", [exportId]);
    return;
  }
  const views = applyQuery(policy, app, await visibleRows(c, policy, app), e.filters ?? {});
  await c.query(`UPDATE exports SET status='ready', content=$2, row_count=$3, access_fingerprint=$4, expires_at=now() + make_interval(hours => $5) WHERE id=$1`,
    [exportId, buildCsv(app, views), views.length, await accessFingerprint(c, e.requested_by), EXPORT_RETENTION_HOURS]);
}

export async function expireExports(pool: pg.Pool) {
  const n = (await pool.query("SELECT expire_exports() AS n")).rows[0].n;
  if (n) log("info", "exports expired", { kind: "retention", status: String(n) });
}
