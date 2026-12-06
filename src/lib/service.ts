import type pg from "pg";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { pool, withTenant } from "./db";
import { AppConfig, parseValue, type FieldDef } from "./config";
import { Policy, isValidPair, type Rule, type RecordRef } from "./policy";
import { log } from "./log";

export class HttpError extends Error { constructor(readonly status: number, msg: string) { super(msg); } }
const notFound = () => new HttpError(404, "Not found");
const forbidden = () => new HttpError(403, "Forbidden");

export interface Ctx { c: pg.PoolClient; tenantId: string; tenantSlug: string; tenantName: string; userId: string; policy: Policy }
export interface App { id: string; slug: string; name: string; version: number; config: AppConfig; versions: Map<number, AppConfig> }
export interface Row { id: string; app_id: string; data: Record<string, unknown>; state: string; created_by: string; created_at: Date; updated_at: Date; version: number; form_version: number }

export const EXPORT_RETENTION_HOURS = Number(process.env.EXPORT_RETENTION_HOURS ?? 24);

/** Loads the caller's policy. Deactivated or missing membership => no policy (no access at all). */
export async function loadPolicy(c: pg.PoolClient, userId: string): Promise<Policy | null> {
  const m = await c.query("SELECT roles FROM memberships WHERE user_id=$1 AND status='active'", [userId]);
  if (!m.rowCount) return null;
  const rules = (await c.query("SELECT app_id, role, effect, action, scope, field, transition, condition FROM policies")).rows as Rule[];
  return new Policy(rules, { userId, roles: m.rows[0].roles });
}

/** Fingerprint of everything that determines a user's access; changes when roles, status, or policies change. */
export async function accessFingerprint(c: pg.PoolClient, userId: string): Promise<string> {
  const r = await c.query(
    `SELECT (SELECT coalesce(string_agg(r, ',' ORDER BY r), '') || ':' || status FROM memberships m, unnest(m.roles) r WHERE m.user_id=$1 GROUP BY status) AS m,
            (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') || ':' || coalesce(sum(hashtext(id::text)), 0) FROM policies) AS p`, [userId]);
  return createHash("sha256").update(`${r.rows[0].m}|${r.rows[0].p}`).digest("hex");
}

/** Every request goes through here: tenant resolved, RLS scoped, active membership required, policy loaded once. */
export async function withCtx<T>(tenantSlug: string, userId: string | undefined, fn: (ctx: Ctx) => Promise<T>): Promise<T> {
  if (!userId) throw new HttpError(401, "Unauthenticated");
  const t = await pool().query("SELECT id, slug, name FROM tenants WHERE slug=$1", [tenantSlug]);
  if (!t.rowCount) throw notFound();
  const tenant = t.rows[0];
  return withTenant(tenant.id, async (c) => {
    const policy = await loadPolicy(c, userId);
    if (!policy) throw notFound(); // non-members cannot even learn the workspace exists
    return fn({ c, tenantId: tenant.id, tenantSlug: tenant.slug, tenantName: tenant.name, userId, policy });
  });
}

export async function tenantsForUser(userId: string) {
  return (await pool().query("SELECT slug, name FROM tenants_for_user($1)", [userId])).rows as { slug: string; name: string }[];
}

async function audit(ctx: Ctx, action: string, recordId: string | null, detail: Record<string, unknown> = {}) {
  await ctx.c.query("INSERT INTO audit_log(tenant_id, actor_id, action, record_id, detail) VALUES ($1,$2,$3,$4,$5)",
    [ctx.tenantId, ctx.userId, action, recordId, detail]);
  log("info", "audit", { tenant: ctx.tenantSlug, user: ctx.userId, action, record: recordId ?? undefined });
}

// ---------- apps (published versions) ----------
async function hydrate(c: pg.PoolClient, a: { id: string; slug: string; name: string; published_version: number }): Promise<App> {
  const vs = await c.query("SELECT version, config FROM app_versions WHERE app_id=$1", [a.id]);
  const versions = new Map<number, AppConfig>(vs.rows.map((v) => [v.version, AppConfig.parse(v.config)]));
  return { id: a.id, slug: a.slug, name: a.name, version: a.published_version, config: versions.get(a.published_version)!, versions };
}
export async function listApps(ctx: Ctx): Promise<{ id: string; slug: string; name: string }[]> {
  const r = await ctx.c.query("SELECT id, slug, name FROM apps WHERE published_version IS NOT NULL ORDER BY name");
  return r.rows.filter((a) => ctx.policy.canOpenApp(a.id));
}
export async function getApp(ctx: Ctx, slug: string): Promise<App> {
  const r = await ctx.c.query("SELECT id, slug, name, published_version FROM apps WHERE slug=$1 AND published_version IS NOT NULL", [slug]);
  if (!r.rowCount || !ctx.policy.canOpenApp(r.rows[0].id)) throw notFound();
  return hydrate(ctx.c, r.rows[0]);
}
const schemaOf = (app: App, row: { form_version: number }) => app.versions.get(row.form_version) ?? app.config;

// ---------- records (Form + Workflow) ----------
export interface View {
  id: string; state: string; created_by: string; created_at: string; updated_at: string; version: number; form_version: number;
  data: Record<string, unknown>;          // ONLY fields the viewer may see; hidden keys are absent
  fields: FieldDef[];                     // visible field definitions, from the record's own schema version
  can: { edit: boolean; comment: boolean; editable: string[]; transitions: { name: string; label: string }[] };
}

export function redact(policy: Policy, app: App, row: Row): View {
  const ref: RecordRef = row;
  const schema = schemaOf(app, row);
  const fields = schema.fields.filter((f) => policy.canViewField(ref, f.name));
  const data: Record<string, unknown> = {};
  for (const f of fields) data[f.name] = row.data[f.name] ?? null;
  const editable = fields.filter((f) => policy.canEditField(ref, f.name)).map((f) => f.name);
  return {
    id: row.id, state: row.state, created_by: row.created_by, version: row.version, form_version: row.form_version,
    created_at: new Date(row.created_at).toISOString(), updated_at: new Date(row.updated_at).toISOString(),
    data, fields,
    can: {
      edit: editable.length > 0 && policy.canEditRecord(ref),
      comment: policy.canComment(ref),
      editable,
      transitions: app.config.workflow.transitions
        .filter((t) => t.from.includes(row.state) && policy.canTransition(ref, t.name))
        .map((t) => ({ name: t.name, label: t.label })),
    },
  };
}

// In-process policy evaluation over an app's records; the supported size per app is bounded (see docs/operations.md).
export const MAX_RECORDS_PER_APP = Number(process.env.MAX_RECORDS_PER_APP ?? 20000);
export async function visibleRows(c: pg.PoolClient, policy: Policy, app: App): Promise<Row[]> {
  const r = await c.query("SELECT * FROM records WHERE app_id=$1 ORDER BY created_at DESC, id LIMIT $2", [app.id, MAX_RECORDS_PER_APP + 1]);
  if (r.rowCount! > MAX_RECORDS_PER_APP) {
    // Never return a silently truncated (and therefore wrong) list, total, aggregate, or export.
    log("error", "app exceeds supported record count", { app: app.slug });
    throw new HttpError(503, "This app has more records than this deployment supports; contact your operator");
  }
  return (r.rows as Row[]).filter((row) => policy.canViewRecord(row));
}

export interface Query { q?: string; state?: string; filters?: Record<string, string>; page?: number; pageSize?: number }

/**
 * Record-level and cell-level permissions are applied BEFORE search, filtering, sorting, counting and paging,
 * so hidden values cannot be probed and totals only count what the caller may see.
 */
export function applyQuery(policy: Policy, app: App, rows: Row[], q: Query): View[] {
  const filters = Object.entries(q.filters ?? {}).filter(([, v]) => v !== "");
  for (const [k] of filters) {
    // A field the caller cannot see is reported exactly like a field that does not exist.
    const inSchema = app.config.fields.some((f) => f.name === k);
    if (!inSchema || (rows.length > 0 && !rows.some((r) => policy.canViewField(r, k)))) throw new HttpError(400, `Unknown filter field: ${k}`);
  }
  const needle = (q.q ?? "").trim().toLowerCase();
  return rows.map((r) => redact(policy, app, r)).filter((v) => {
    if (q.state && v.state !== q.state) return false;
    for (const [k, val] of filters) if (!(k in v.data) || String(v.data[k] ?? "").toLowerCase() !== val.toLowerCase()) return false;
    if (needle && ![v.state, ...Object.values(v.data)].some((x) => x != null && String(x).toLowerCase().includes(needle))) return false;
    return true;
  });
}

export async function listRecords(ctx: Ctx, app: App, q: Query | string = {}) {
  const query = typeof q === "string" ? { q } : q;
  const all = applyQuery(ctx.policy, app, await visibleRows(ctx.c, ctx.policy, app), query);
  const pageSize = Math.min(Math.max(Number(query.pageSize) || 25, 1), 100);
  const pages = Math.max(1, Math.ceil(all.length / pageSize));
  const page = Math.min(Math.max(Number(query.page) || 1, 1), pages);
  return { items: all.slice((page - 1) * pageSize, page * pageSize), total: all.length, page, pages, pageSize };
}

async function loadRow(ctx: Ctx, app: App, id: string, lock = false): Promise<Row> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw notFound();
  const r = await ctx.c.query(`SELECT * FROM records WHERE id=$1 AND app_id=$2${lock ? " FOR UPDATE" : ""}`, [id, app.id]);
  if (!r.rowCount || !ctx.policy.canViewRecord(r.rows[0])) throw notFound();
  return r.rows[0];
}

export async function getRecord(ctx: Ctx, app: App, id: string): Promise<View> {
  return redact(ctx.policy, app, await loadRow(ctx, app, id));
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function applyInput(policy: Policy, schema: AppConfig, ref: RecordRef, input: Record<string, unknown>, base: Record<string, unknown>, creating: boolean) {
  const out = { ...base };
  const errors: string[] = [];
  const known = new Map(schema.fields.map((f) => [f.name, f]));
  for (const key of Object.keys(input)) {
    const f = known.get(key);
    // Unknown and non-writable fields get the same response, so field existence cannot be inferred.
    if (!f || !policy.canEditField(ref, key)) throw new HttpError(403, `Field "${key}" cannot be written`);
    const p = parseValue(f, input[key]);
    if (!p.ok) errors.push(p.error); else out[key] = p.value;
  }
  for (const f of schema.fields) {
    if (f.required && policy.canEditField(ref, f.name) && (creating || has(input, f.name)) && (out[f.name] == null || out[f.name] === "")) {
      if (!errors.some((e) => e.startsWith(f.label))) errors.push(`${f.label} is required`);
    }
  }
  if (errors.length) throw new HttpError(422, errors.join("; "));
  return out;
}

async function workflowEvent(ctx: Ctx, row: Row, transition: string, from: string | null, to: string) {
  const r = await ctx.c.query(
    "INSERT INTO workflow_events(tenant_id, record_id, actor_id, transition, from_state, to_state, form_version) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
    [ctx.tenantId, row.id, ctx.userId, transition, from, to, row.form_version]);
  return r.rows[0].id as string;
}

async function enqueueNotify(ctx: Ctx, app: App, row: Row, eventId: string, event: string, roles: string[]) {
  await ctx.c.query("INSERT INTO jobs(tenant_id, kind, payload, dedup_key) VALUES ($1,'notify',$2,$3) ON CONFLICT DO NOTHING",
    [ctx.tenantId, { record_id: row.id, app_id: app.id, roles, include_creator: true, actor_id: ctx.userId, event, event_id: eventId }, `notify:${eventId}`]);
}

/**
 * Validates against the PUBLISHED schema and the caller's cell permissions. The schema version is stored on the record.
 * A repeated idempotency key returns the original record instead of creating a duplicate.
 */
export async function createRecord(ctx: Ctx, app: App, input: Record<string, unknown>, idempotencyKey?: string): Promise<View> {
  if (!ctx.policy.canAppAction("create", app.id)) throw forbidden();
  const key = idempotencyKey ? String(idempotencyKey).slice(0, 100) : null;
  if (key) {
    const ex = await ctx.c.query("SELECT * FROM records WHERE app_id=$1 AND created_by=$2 AND idempotency_key=$3", [app.id, ctx.userId, key]);
    if (ex.rowCount) return redact(ctx.policy, app, ex.rows[0]);
  }
  const ref: RecordRef = { app_id: app.id, created_by: ctx.userId, state: app.config.workflow.initial };
  const data = applyInput(ctx.policy, app.config, ref, input, {}, true);
  const r = await ctx.c.query(
    `INSERT INTO records(tenant_id, app_id, data, state, created_by, form_version, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (tenant_id, app_id, created_by, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING *`,
    [ctx.tenantId, app.id, data, ref.state, ctx.userId, app.version, key]);
  if (!r.rowCount) { // concurrent duplicate retry won the race
    const ex = await ctx.c.query("SELECT * FROM records WHERE app_id=$1 AND created_by=$2 AND idempotency_key=$3", [app.id, ctx.userId, key]);
    return redact(ctx.policy, app, ex.rows[0]);
  }
  const row: Row = r.rows[0];
  await workflowEvent(ctx, row, "create", null, row.state);
  await audit(ctx, "record.create", row.id, { app: app.slug, form_version: app.version, fields: Object.keys(input) });
  return redact(ctx.policy, app, row);
}

export async function updateRecord(ctx: Ctx, app: App, id: string, input: Record<string, unknown>, version?: number): Promise<View> {
  const row = await loadRow(ctx, app, id, true);
  if (!ctx.policy.canEditRecord(row)) throw forbidden();
  if (version != null && !Number.isNaN(version) && version !== row.version) throw new HttpError(409, "Record was changed by someone else; reload and retry");
  const data = applyInput(ctx.policy, schemaOf(app, row), row, input, row.data, false);
  const r = await ctx.c.query("UPDATE records SET data=$2, version=version+1, updated_at=now() WHERE id=$1 RETURNING *", [id, data]);
  await audit(ctx, "record.update", id, { app: app.slug, fields: Object.keys(input) });
  return redact(ctx.policy, app, r.rows[0]);
}

/**
 * Row lock + from-state check: when two approvers race, exactly one transition is recorded and the loser gets 409.
 * Passing expectedState makes client retries safe: a retry after success returns the current record unchanged.
 */
export async function transition(ctx: Ctx, app: App, id: string, name: string, expectedState?: string): Promise<View> {
  const row = await loadRow(ctx, app, id, true);
  const t = app.config.workflow.transitions.find((x) => x.name === name);
  if (!t) throw new HttpError(400, "Unknown transition");
  if (!ctx.policy.canTransition(row, name)) throw forbidden();
  if (expectedState && row.state === t.to && expectedState !== row.state) {
    const last = await ctx.c.query("SELECT actor_id, transition FROM workflow_events WHERE record_id=$1 ORDER BY created_at DESC LIMIT 1", [id]);
    if (last.rows[0]?.actor_id === ctx.userId && last.rows[0]?.transition === name) return redact(ctx.policy, app, row); // idempotent retry
  }
  if (!t.from.includes(row.state)) throw new HttpError(409, `Cannot ${t.label.toLowerCase()}: record is already ${row.state}`);
  const r = await ctx.c.query("UPDATE records SET state=$2, version=version+1, updated_at=now() WHERE id=$1 RETURNING *", [id, t.to]);
  const eventId = await workflowEvent(ctx, row, name, row.state, t.to);
  await audit(ctx, "record.transition", id, { app: app.slug, transition: name, from: row.state, to: t.to });
  await enqueueNotify(ctx, app, r.rows[0], eventId, t.label, t.notify_roles);
  return redact(ctx.policy, app, r.rows[0]);
}

/** Bulk transition: each record is authorized individually; results never reveal records the caller cannot see. */
export async function bulkTransition(ctx: Ctx, app: App, ids: string[], name: string) {
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const id of ids.slice(0, 100)) {
    await ctx.c.query("SAVEPOINT bulk");
    try { await transition(ctx, app, id, name); results.push({ id, ok: true }); await ctx.c.query("RELEASE SAVEPOINT bulk"); }
    catch (e) {
      await ctx.c.query("ROLLBACK TO SAVEPOINT bulk");
      if (!(e instanceof HttpError)) throw e;
      results.push({ id, ok: false, error: e.status === 404 ? "Not found" : e.message });
    }
  }
  return results;
}

export async function workflowHistory(ctx: Ctx, app: App, id: string) {
  await loadRow(ctx, app, id);
  return (await ctx.c.query(
    "SELECT e.transition, e.from_state, e.to_state, e.created_at, u.name AS actor FROM workflow_events e LEFT JOIN users u ON u.id=e.actor_id WHERE record_id=$1 ORDER BY e.created_at", [id])).rows as
    { transition: string; from_state: string | null; to_state: string; created_at: Date; actor: string }[];
}

// ---------- Communication ----------
export async function listComments(ctx: Ctx, app: App, id: string) {
  await loadRow(ctx, app, id);
  const r = await ctx.c.query(
    "SELECT c.id, c.body, c.created_at, u.name AS author FROM comments c JOIN users u ON u.id=c.author_id WHERE c.record_id=$1 ORDER BY c.created_at", [id]);
  return r.rows as { id: string; body: string; created_at: Date; author: string }[];
}
export async function addComment(ctx: Ctx, app: App, id: string, body: string) {
  const row = await loadRow(ctx, app, id);
  if (!ctx.policy.canComment(row)) throw forbidden();
  const text = String(body ?? "").trim();
  if (!text || text.length > 4000) throw new HttpError(422, "Comment must be 1-4000 characters");
  const c = await ctx.c.query("INSERT INTO comments(tenant_id, record_id, author_id, body) VALUES ($1,$2,$3,$4) RETURNING id", [ctx.tenantId, id, ctx.userId, text]);
  await audit(ctx, "comment.create", id, { app: app.slug });
  await enqueueNotify(ctx, app, row, c.rows[0].id, "New comment", []);
}
export async function listNotifications(ctx: Ctx) {
  const r = await ctx.c.query("SELECT id, subject, body, record_id, created_at, read_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100", [ctx.userId]);
  return r.rows;
}

// ---------- Report ----------
export async function runReport(ctx: Ctx, app: App, name: string, q: Query = {}) {
  if (!ctx.policy.canAppAction("report", app.id)) throw forbidden();
  const def = app.config.reports.find((r) => r.name === name);
  if (!def) throw notFound();
  const groups = new Map<string, { count: number; sum: number }>();
  // Aggregates are computed from redacted views: restricted cells never contribute a value or a group label.
  for (const v of applyQuery(ctx.policy, app, await visibleRows(ctx.c, ctx.policy, app), q)) {
    const key = def.group_by === "state" ? v.state : has(v.data, def.group_by) ? String(v.data[def.group_by] ?? "(empty)") : "(restricted)";
    const g = groups.get(key) ?? { count: 0, sum: 0 };
    g.count++;
    if (def.sum && has(v.data, def.sum)) g.sum += Number(v.data[def.sum] ?? 0) || 0;
    groups.set(key, g);
  }
  return { def, rows: [...groups.entries()].sort().map(([group, v]) => ({ group, ...v })) };
}

const csvCell = (v: unknown) => {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // formula injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function buildCsv(app: App, views: View[]): string {
  const cols = app.config.fields.filter((f) => views.some((v) => has(v.data, f.name)));
  const lines = [["id", "state", ...cols.map((c) => c.name)].map(csvCell).join(",")];
  for (const v of views) lines.push([v.id, v.state, ...cols.map((c) => (has(v.data, c.name) ? v.data[c.name] : ""))].map(csvCell).join(","));
  return lines.join("\n") + "\n";
}

export async function requestExport(ctx: Ctx, app: App, q: Query = {}) {
  if (!ctx.policy.canAppAction("export", app.id)) throw forbidden();
  applyQuery(ctx.policy, app, await visibleRows(ctx.c, ctx.policy, app), q); // validate filters up front
  const r = await ctx.c.query("INSERT INTO exports(tenant_id, app_id, requested_by, filters) VALUES ($1,$2,$3,$4) RETURNING id",
    [ctx.tenantId, app.id, ctx.userId, { q: q.q ?? "", state: q.state ?? "", filters: q.filters ?? {} }]);
  await ctx.c.query("INSERT INTO jobs(tenant_id, kind, payload) VALUES ($1,'export',$2)", [ctx.tenantId, { export_id: r.rows[0].id }]);
  await audit(ctx, "export.request", null, { app: app.slug, export: r.rows[0].id });
  return { id: r.rows[0].id as string, status: "pending" };
}
export async function listExports(ctx: Ctx, app: App) {
  return (await ctx.c.query("SELECT id, status, row_count, error, expires_at, created_at FROM exports WHERE app_id=$1 AND requested_by=$2 ORDER BY created_at DESC LIMIT 20", [app.id, ctx.userId])).rows;
}
/** Access is re-checked at download: permission must still hold AND be unchanged since the file was generated. */
export async function downloadExport(ctx: Ctx, app: App, id: string) {
  if (!ctx.policy.canAppAction("export", app.id)) throw forbidden();
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
  const r = await ctx.c.query("SELECT * FROM exports WHERE id=$1 AND app_id=$2 AND requested_by=$3", [id, app.id, ctx.userId]);
  const e = r.rows[0];
  if (!e) throw notFound();
  if (e.status === "expired" || (e.expires_at && new Date(e.expires_at) < new Date())) throw new HttpError(410, "Export expired; generate a new one");
  if (e.status !== "ready") throw new HttpError(409, `Export is ${e.status}`);
  if (e.access_fingerprint !== await accessFingerprint(ctx.c, ctx.userId)) throw new HttpError(409, "Your access changed since this export was generated; generate a new one");
  await audit(ctx, "export.download", null, { app: app.slug, export: id, rows: e.row_count });
  return e.content as string;
}

// ---------- User module (administration) ----------
function requireAdmin(ctx: Ctx) { if (!ctx.policy.isAdmin()) throw forbidden(); }
const ROLE_RE = /^[a-z][a-z0-9_]{0,39}$/;
const cleanRoles = (roles: string[]) => {
  const clean = [...new Set(roles.map((r) => r.trim()).filter(Boolean))];
  if (clean.some((r) => !ROLE_RE.test(r))) throw new HttpError(422, "Invalid role name");
  return clean;
};

export async function listMembers(ctx: Ctx) {
  requireAdmin(ctx);
  const r = await ctx.c.query("SELECT u.id, u.email, u.name, m.roles, m.status FROM memberships m JOIN users u ON u.id=m.user_id ORDER BY u.email");
  return r.rows as { id: string; email: string; name: string; roles: string[]; status: string }[];
}
export async function setRoles(ctx: Ctx, userId: string, roles: string[]) {
  requireAdmin(ctx);
  const clean = cleanRoles(roles);
  const r = await ctx.c.query("UPDATE memberships SET roles=$2, updated_at=now() WHERE user_id=$1 RETURNING (SELECT roles FROM memberships WHERE user_id=$1) AS before", [userId, clean]);
  if (!r.rowCount) throw notFound();
  await audit(ctx, "member.roles", null, { target: userId, roles: clean });
}
export async function setMemberStatus(ctx: Ctx, userId: string, status: "active" | "deactivated") {
  requireAdmin(ctx);
  if (userId === ctx.userId && status === "deactivated") throw new HttpError(422, "You cannot deactivate yourself");
  const r = await ctx.c.query("UPDATE memberships SET status=$2, updated_at=now() WHERE user_id=$1", [userId, status]);
  if (!r.rowCount) throw notFound();
  await audit(ctx, status === "active" ? "member.reactivate" : "member.deactivate", null, { target: userId });
}
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
/** Creates an invitation; the raw token is returned once (and mailed via the communication transport). */
export async function invite(ctx: Ctx, email: string, roles: string[]) {
  requireAdmin(ctx);
  const e = String(email).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new HttpError(422, "Invalid email");
  const clean = cleanRoles(roles);
  const token = randomBytes(24).toString("base64url");
  await ctx.c.query("INSERT INTO invitations(tenant_id, email, roles, token_hash, invited_by, expires_at) VALUES ($1,$2,$3,$4,$5, now() + interval '7 days')",
    [ctx.tenantId, e, clean, hashToken(token), ctx.userId]);
  const link = `${process.env.NEXTAUTH_URL ?? ""}/invite/${token}`;
  await ctx.c.query("INSERT INTO email_outbox(tenant_id, to_email, subject, body) VALUES ($1,$2,$3,$4)",
    [ctx.tenantId, e, `You're invited to ${ctx.tenantName}`, `Accept: ${link}`]);
  await audit(ctx, "member.invite", null, { email: e, roles: clean });
  return { token, link };
}
export async function listInvitations(ctx: Ctx) {
  requireAdmin(ctx);
  return (await ctx.c.query("SELECT id, email, roles, expires_at, accepted_at, revoked_at FROM invitations ORDER BY created_at DESC LIMIT 50")).rows;
}
export async function revokeInvitation(ctx: Ctx, id: string) {
  requireAdmin(ctx);
  await ctx.c.query("UPDATE invitations SET revoked_at=now() WHERE id=$1 AND accepted_at IS NULL", [id]);
  await audit(ctx, "member.invite_revoke", null, { invitation: id });
}
/** Accepts an invitation: creates the account (or verifies the existing one's password) and activates membership. */
export async function acceptInvitation(token: string, name: string, password: string) {
  const inv = (await pool().query("SELECT * FROM invitation_by_token($1)", [hashToken(String(token))])).rows[0];
  if (!inv || inv.revoked_at || inv.accepted_at || new Date(inv.expires_at) < new Date()) throw new HttpError(410, "This invitation is invalid or has expired");
  if (String(password).length < 10) throw new HttpError(422, "Password must be at least 10 characters");
  return withTenant(inv.tenant_id, async (c) => {
    let user = (await c.query("SELECT id, password_hash FROM users WHERE email=$1", [inv.email])).rows[0];
    if (user) {
      if (!(await bcrypt.compare(String(password), user.password_hash))) throw new HttpError(422, "An account with this email exists; enter its password");
    } else {
      user = (await c.query("INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3) RETURNING id",
        [inv.email, String(name || inv.email).slice(0, 100), await bcrypt.hash(String(password), 10)])).rows[0];
    }
    const upd = await c.query("UPDATE invitations SET accepted_at=now() WHERE id=$1 AND accepted_at IS NULL", [inv.id]);
    if (!upd.rowCount) throw new HttpError(410, "This invitation was already used");
    await c.query(`INSERT INTO memberships(tenant_id, user_id, roles, status) VALUES ($1,$2,$3,'active')
      ON CONFLICT (tenant_id, user_id) DO UPDATE SET roles=EXCLUDED.roles, status='active', updated_at=now()`, [inv.tenant_id, user.id, inv.roles]);
    await c.query("INSERT INTO audit_log(tenant_id, actor_id, action, detail) VALUES ($1,$2,'member.join',$3)", [inv.tenant_id, user.id, { roles: inv.roles }]);
    return { email: inv.email as string };
  });
}

export async function listPolicies(ctx: Ctx) {
  requireAdmin(ctx);
  const r = await ctx.c.query("SELECT p.*, a.slug AS app_slug FROM policies p LEFT JOIN apps a ON a.id=p.app_id ORDER BY a.slug NULLS FIRST, p.role, p.action, p.scope");
  return r.rows;
}
export async function addPolicy(ctx: Ctx, p: { app_slug?: string; role: string; effect: string; action: string; scope: string; field?: string; transition?: string; own?: boolean; states?: string[] }) {
  requireAdmin(ctx);
  if (!ROLE_RE.test(p.role)) throw new HttpError(422, "Invalid role");
  if (!["allow", "deny"].includes(p.effect)) throw new HttpError(422, "Invalid effect");
  if (!isValidPair(p.action, p.scope)) throw new HttpError(422, `Action "${p.action}" cannot be paired with scope "${p.scope}"`);
  let appId: string | null = null;
  if (p.app_slug) {
    const a = await ctx.c.query("SELECT id FROM apps WHERE slug=$1", [p.app_slug]);
    if (!a.rowCount) throw new HttpError(422, "Unknown app");
    appId = a.rows[0].id;
  }
  const condition: Record<string, unknown> = {};
  if (p.own) condition.own = true;
  if (p.states?.length) condition.states = p.states;
  await ctx.c.query(
    "INSERT INTO policies(tenant_id, app_id, role, effect, action, scope, field, transition, condition) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [ctx.tenantId, appId, p.role, p.effect, p.action, p.scope, p.scope === "field" ? p.field || "*" : null, p.action === "transition" ? p.transition || null : null, condition]);
  await audit(ctx, "policy.add", null, { app: p.app_slug ?? null, role: p.role, effect: p.effect, action: p.action, scope: p.scope, field: p.field ?? null });
}
export async function deletePolicy(ctx: Ctx, id: string) {
  requireAdmin(ctx);
  await ctx.c.query("DELETE FROM policies WHERE id=$1", [id]);
  await ctx.c.query("UPDATE policies SET updated_at=now() WHERE id = (SELECT id FROM policies LIMIT 1)"); // bump fingerprint
  await audit(ctx, "policy.delete", null, { policy: id });
}
export async function listAudit(ctx: Ctx) {
  requireAdmin(ctx);
  return (await ctx.c.query("SELECT a.action, a.record_id, a.detail, a.created_at, u.email FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 200")).rows;
}

// ---------- Form builder (admin): draft -> preview -> publish ----------
export async function listAllApps(ctx: Ctx) {
  requireAdmin(ctx);
  return (await ctx.c.query("SELECT id, slug, name, published_version, config FROM apps ORDER BY name")).rows;
}
export async function getDraft(ctx: Ctx, slug: string) {
  requireAdmin(ctx);
  const r = await ctx.c.query("SELECT id, slug, name, published_version, config FROM apps WHERE slug=$1", [slug]);
  if (!r.rowCount) throw notFound();
  const versions = (await ctx.c.query("SELECT version, published_at FROM app_versions WHERE app_id=$1 ORDER BY version DESC", [r.rows[0].id])).rows;
  return { ...r.rows[0], versions };
}
function parseConfig(json: string): AppConfig {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { throw new HttpError(422, "Definition is not valid JSON"); }
  const p = AppConfig.safeParse(raw);
  if (!p.success) throw new HttpError(422, p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const c = p.data;
  const names = new Set(c.fields.map((f) => f.name));
  const problems: string[] = [];
  if (names.size !== c.fields.length) problems.push("field names must be unique");
  for (const n of [...c.list_fields, c.title_field]) if (!names.has(n)) problems.push(`unknown field "${n}"`);
  if (!c.workflow.states.includes(c.workflow.initial)) problems.push("initial state must be listed in states");
  for (const t of c.workflow.transitions) for (const s of [...t.from, t.to]) if (!c.workflow.states.includes(s)) problems.push(`transition ${t.name}: unknown state "${s}"`);
  for (const r of c.reports) if (r.group_by !== "state" && !names.has(r.group_by)) problems.push(`report ${r.name}: unknown field "${r.group_by}"`);
  for (const f of c.fields) if (f.type === "select" && !f.options?.length) problems.push(`field ${f.name}: select needs options`);
  if (problems.length) throw new HttpError(422, problems.join("; "));
  return c;
}
export async function createApp(ctx: Ctx, slug: string, name: string, json: string) {
  requireAdmin(ctx);
  if (!/^[a-z0-9-]{2,40}$/.test(slug)) throw new HttpError(422, "Slug must be 2-40 lowercase letters, digits or dashes");
  const config = parseConfig(json);
  const r = await ctx.c.query("INSERT INTO apps(tenant_id, slug, name, config) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id", [ctx.tenantId, slug, String(name).slice(0, 100), config]);
  if (!r.rowCount) throw new HttpError(409, "An app with this slug already exists");
  await audit(ctx, "app.create", null, { app: slug });
}
export async function saveDraft(ctx: Ctx, slug: string, json: string) {
  requireAdmin(ctx);
  const config = parseConfig(json);
  const r = await ctx.c.query("UPDATE apps SET config=$2 WHERE slug=$1", [slug, config]);
  if (!r.rowCount) throw notFound();
  await audit(ctx, "app.draft_save", null, { app: slug });
  return config;
}
export async function previewDraft(ctx: Ctx, slug: string) {
  const d = await getDraft(ctx, slug);
  return parseConfig(JSON.stringify(d.config));
}
export async function publish(ctx: Ctx, slug: string) {
  requireAdmin(ctx);
  const a = (await ctx.c.query("SELECT id, config FROM apps WHERE slug=$1 FOR UPDATE", [slug])).rows[0];
  if (!a) throw notFound();
  const config = parseConfig(JSON.stringify(a.config));
  const v = (await ctx.c.query("SELECT coalesce(max(version),0)+1 AS v FROM app_versions WHERE app_id=$1", [a.id])).rows[0].v;
  await ctx.c.query("INSERT INTO app_versions(tenant_id, app_id, version, config, published_by) VALUES ($1,$2,$3,$4,$5)", [ctx.tenantId, a.id, v, config, ctx.userId]);
  await ctx.c.query("UPDATE apps SET published_version=$2 WHERE id=$1", [a.id, v]);
  await audit(ctx, "app.publish", null, { app: slug, version: v });
  return v as number;
}

// ---------- Operations (admin): failed/stuck jobs, deliveries, exports ----------
export async function opsOverview(ctx: Ctx) {
  requireAdmin(ctx);
  // jobs has no RLS (worker claims across tenants), so always filter by tenant explicitly.
  const jobs = (await ctx.c.query(
    `SELECT id, kind, status, attempts, last_error, created_at, run_after, locked_at FROM jobs
     WHERE tenant_id=$1 AND (status='dead' OR (status='pending' AND attempts>0) OR (status='running' AND locked_at < now() - interval '5 minutes'))
     ORDER BY id DESC LIMIT 100`, [ctx.tenantId])).rows;
  const deliveries = (await ctx.c.query(
    "SELECT d.created_at, d.channel, d.status, d.template_version, d.error, u.email, d.record_id FROM deliveries d JOIN users u ON u.id=d.user_id ORDER BY d.created_at DESC LIMIT 100")).rows;
  const exports = (await ctx.c.query("SELECT e.id, e.status, e.error, e.row_count, e.created_at, e.expires_at, u.email FROM exports e JOIN users u ON u.id=e.requested_by ORDER BY e.created_at DESC LIMIT 50")).rows;
  return { jobs, deliveries, exports };
}
export async function retryJob(ctx: Ctx, id: string) {
  requireAdmin(ctx);
  const r = await ctx.c.query("UPDATE jobs SET status='pending', attempts=0, run_after=now(), locked_at=NULL WHERE id=$1 AND tenant_id=$2 AND status IN ('dead','running','pending') RETURNING id", [id, ctx.tenantId]);
  if (!r.rowCount) throw notFound();
  await audit(ctx, "job.retry", null, { job: id });
}
