import type pg from "pg";
import { pool, withTenant } from "./db";
import { AppConfig, parseValue, type FieldDef } from "./config";
import { Policy, isValidPair, type Rule, type RecordRef } from "./policy";
import { log } from "./log";

export class HttpError extends Error { constructor(readonly status: number, msg: string) { super(msg); } }
const notFound = () => new HttpError(404, "Not found");
const forbidden = () => new HttpError(403, "Forbidden");

export interface Ctx { c: pg.PoolClient; tenantId: string; tenantSlug: string; tenantName: string; userId: string; policy: Policy }
export interface App { id: string; slug: string; name: string; config: AppConfig }
interface Row { id: string; app_id: string; data: Record<string, unknown>; state: string; created_by: string; created_at: Date; updated_at: Date; version: number }

export async function loadPolicy(c: pg.PoolClient, userId: string): Promise<Policy | null> {
  const m = await c.query("SELECT roles FROM memberships WHERE user_id=$1", [userId]);
  if (!m.rowCount) return null;
  const rules = (await c.query("SELECT app_id, role, effect, action, scope, field, transition, condition FROM policies")).rows as Rule[];
  return new Policy(rules, { userId, roles: m.rows[0].roles });
}

/** Every request goes through here: tenant resolved, RLS scoped, membership required, policy loaded once. */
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
  const r = await pool().query("SELECT slug, name FROM tenants ORDER BY name");
  const out: { slug: string; name: string }[] = [];
  for (const t of r.rows) {
    try { await withCtx(t.slug, userId, async () => {}); out.push(t); } catch { /* not a member */ }
  }
  return out;
}

async function audit(ctx: Ctx, action: string, recordId: string | null, detail: Record<string, unknown> = {}) {
  await ctx.c.query("INSERT INTO audit_log(tenant_id, actor_id, action, record_id, detail) VALUES ($1,$2,$3,$4,$5)",
    [ctx.tenantId, ctx.userId, action, recordId, detail]);
  log("info", "audit", { tenant: ctx.tenantSlug, user: ctx.userId, action, record: recordId ?? undefined });
}

// ---------- apps ----------
export async function listApps(ctx: Ctx): Promise<App[]> {
  const r = await ctx.c.query("SELECT id, slug, name, config FROM apps ORDER BY name");
  return r.rows.filter((a) => ctx.policy.canOpenApp(a.id)).map((a) => ({ ...a, config: AppConfig.parse(a.config) }));
}
export async function getApp(ctx: Ctx, slug: string): Promise<App> {
  const r = await ctx.c.query("SELECT id, slug, name, config FROM apps WHERE slug=$1", [slug]);
  if (!r.rowCount || !ctx.policy.canOpenApp(r.rows[0].id)) throw notFound();
  return { ...r.rows[0], config: AppConfig.parse(r.rows[0].config) };
}

// ---------- records (Form + Workflow) ----------
export interface View {
  id: string; state: string; created_by: string; created_at: string; updated_at: string; version: number;
  data: Record<string, unknown>;          // ONLY fields the viewer may see; hidden keys are absent
  fields: FieldDef[];                     // visible field definitions
  can: { edit: boolean; comment: boolean; editable: string[]; transitions: { name: string; label: string }[] };
}

export function redact(policy: Policy, app: App, row: Row): View {
  const ref: RecordRef = row;
  const fields = app.config.fields.filter((f) => policy.canViewField(ref, f.name));
  const data: Record<string, unknown> = {};
  for (const f of fields) data[f.name] = row.data[f.name] ?? null;
  const editable = fields.filter((f) => policy.canEditField(ref, f.name)).map((f) => f.name);
  return {
    id: row.id, state: row.state, created_by: row.created_by, version: row.version,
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

async function visibleRows(ctx: Ctx, app: App): Promise<Row[]> {
  const r = await ctx.c.query("SELECT * FROM records WHERE app_id=$1 ORDER BY created_at DESC LIMIT 5000", [app.id]);
  return (r.rows as Row[]).filter((row) => ctx.policy.canViewRecord(row));
}

/** Search matches only against values the viewer can see, so hidden values cannot be probed. */
export async function listRecords(ctx: Ctx, app: App, q = ""): Promise<View[]> {
  const needle = q.trim().toLowerCase();
  const views = (await visibleRows(ctx, app)).map((r) => redact(ctx.policy, app, r));
  if (!needle) return views;
  return views.filter((v) => [v.state, ...Object.values(v.data)].some((x) => x != null && String(x).toLowerCase().includes(needle)));
}

async function loadRow(ctx: Ctx, app: App, id: string, lock = false): Promise<Row> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
  const r = await ctx.c.query(`SELECT * FROM records WHERE id=$1 AND app_id=$2${lock ? " FOR UPDATE" : ""}`, [id, app.id]);
  if (!r.rowCount || !ctx.policy.canViewRecord(r.rows[0])) throw notFound();
  return r.rows[0];
}

export async function getRecord(ctx: Ctx, app: App, id: string): Promise<View> {
  return redact(ctx.policy, app, await loadRow(ctx, app, id));
}

function applyInput(policy: Policy, app: App, ref: RecordRef, input: Record<string, unknown>, base: Record<string, unknown>, creating: boolean) {
  const out = { ...base };
  const errors: string[] = [];
  const known = new Map(app.config.fields.map((f) => [f.name, f]));
  for (const key of Object.keys(input)) {
    const f = known.get(key);
    if (!f) throw new HttpError(400, `Unknown field ${key}`);
    if (!policy.canEditField(ref, key)) throw forbidden(); // no silent writes to hidden/read-only cells
    const p = parseValue(f, input[key]);
    if (!p.ok) errors.push(p.error); else out[key] = p.value;
  }
  for (const f of app.config.fields) {
    if (f.required && policy.canEditField(ref, f.name) && (creating || key(input, f.name)) && (out[f.name] == null || out[f.name] === "")) {
      if (!errors.some((e) => e.startsWith(f.label))) errors.push(`${f.label} is required`);
    }
  }
  if (errors.length) throw new HttpError(422, errors.join("; "));
  return out;
}
const key = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export async function createRecord(ctx: Ctx, app: App, input: Record<string, unknown>): Promise<View> {
  if (!ctx.policy.canAppAction("create", app.id)) throw forbidden();
  const ref: RecordRef = { app_id: app.id, created_by: ctx.userId, state: app.config.workflow.initial };
  const data = applyInput(ctx.policy, app, ref, input, {}, true);
  const r = await ctx.c.query(
    "INSERT INTO records(tenant_id, app_id, data, state, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *",
    [ctx.tenantId, app.id, data, ref.state, ctx.userId]);
  await audit(ctx, "record.create", r.rows[0].id, { app: app.slug, fields: Object.keys(input) });
  return redact(ctx.policy, app, r.rows[0]);
}

export async function updateRecord(ctx: Ctx, app: App, id: string, input: Record<string, unknown>, version?: number): Promise<View> {
  const row = await loadRow(ctx, app, id, true);
  if (!ctx.policy.canEditRecord(row)) throw forbidden();
  if (version != null && version !== row.version) throw new HttpError(409, "Record was changed by someone else; reload and retry");
  const data = applyInput(ctx.policy, app, row, input, row.data, false);
  const r = await ctx.c.query("UPDATE records SET data=$2, version=version+1, updated_at=now() WHERE id=$1 RETURNING *", [id, data]);
  await audit(ctx, "record.update", id, { app: app.slug, fields: Object.keys(input) });
  return redact(ctx.policy, app, r.rows[0]);
}

export async function transition(ctx: Ctx, app: App, id: string, name: string): Promise<View> {
  const row = await loadRow(ctx, app, id, true);
  const t = app.config.workflow.transitions.find((x) => x.name === name);
  if (!t) throw new HttpError(400, "Unknown transition");
  if (!ctx.policy.canTransition(row, name)) throw forbidden();
  if (!t.from.includes(row.state)) throw new HttpError(409, `Cannot ${t.label} from state ${row.state}`);
  const r = await ctx.c.query("UPDATE records SET state=$2, version=version+1, updated_at=now() WHERE id=$1 RETURNING *", [id, t.to]);
  await audit(ctx, "record.transition", id, { app: app.slug, transition: name, from: row.state, to: t.to });
  await ctx.c.query("INSERT INTO jobs(tenant_id, kind, payload) VALUES ($1,'notify',$2)",
    [ctx.tenantId, { record_id: id, app_id: app.id, roles: t.notify_roles, include_creator: true, actor_id: ctx.userId, event: t.label }]);
  return redact(ctx.policy, app, r.rows[0]);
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
  await ctx.c.query("INSERT INTO comments(tenant_id, record_id, author_id, body) VALUES ($1,$2,$3,$4)", [ctx.tenantId, id, ctx.userId, text]);
  await audit(ctx, "comment.create", id, { app: app.slug });
  await ctx.c.query("INSERT INTO jobs(tenant_id, kind, payload) VALUES ($1,'notify',$2)",
    [ctx.tenantId, { record_id: id, app_id: app.id, roles: [], include_creator: true, actor_id: ctx.userId, event: "New comment" }]);
}
export async function listNotifications(ctx: Ctx) {
  const r = await ctx.c.query("SELECT id, subject, body, record_id, created_at, read_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100", [ctx.userId]);
  return r.rows;
}

// ---------- Report ----------
export async function runReport(ctx: Ctx, app: App, name: string) {
  if (!ctx.policy.canAppAction("report", app.id)) throw forbidden();
  const def = app.config.reports.find((r) => r.name === name);
  if (!def) throw notFound();
  const groups = new Map<string, { count: number; sum: number }>();
  for (const row of await visibleRows(ctx, app)) {
    // Group/sum only on cells the viewer can see; restricted cells never contribute values.
    const key = def.group_by === "state" ? row.state
      : ctx.policy.canViewField(row, def.group_by) ? String(row.data[def.group_by] ?? "(empty)") : "(restricted)";
    const g = groups.get(key) ?? { count: 0, sum: 0 };
    g.count++;
    if (def.sum && ctx.policy.canViewField(row, def.sum)) g.sum += Number(row.data[def.sum] ?? 0) || 0;
    groups.set(key, g);
  }
  return { def, rows: [...groups.entries()].sort().map(([group, v]) => ({ group, ...v })) };
}

const csvCell = (v: unknown) => {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // formula injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export async function exportCsv(ctx: Ctx, app: App): Promise<string> {
  if (!ctx.policy.canAppAction("export", app.id)) throw forbidden();
  const views = (await visibleRows(ctx, app)).map((r) => redact(ctx.policy, app, r));
  const cols = app.config.fields.filter((f) => views.some((v) => key(v.data, f.name)));
  const lines = [["id", "state", ...cols.map((c) => c.name)].map(csvCell).join(",")];
  for (const v of views) lines.push([v.id, v.state, ...cols.map((c) => (key(v.data, c.name) ? v.data[c.name] : ""))].map(csvCell).join(","));
  await audit(ctx, "export.csv", null, { app: app.slug, rows: views.length });
  return lines.join("\n") + "\n";
}

// ---------- User module (administration) ----------
function requireAdmin(ctx: Ctx) { if (!ctx.policy.isAdmin()) throw forbidden(); }
export async function listMembers(ctx: Ctx) {
  requireAdmin(ctx);
  const r = await ctx.c.query("SELECT u.id, u.email, u.name, m.roles FROM memberships m JOIN users u ON u.id=m.user_id ORDER BY u.email");
  return r.rows as { id: string; email: string; name: string; roles: string[] }[];
}
const ROLE_RE = /^[a-z][a-z0-9_]{0,39}$/;
export async function setRoles(ctx: Ctx, userId: string, roles: string[]) {
  requireAdmin(ctx);
  const clean = [...new Set(roles.map((r) => r.trim()).filter(Boolean))];
  if (clean.some((r) => !ROLE_RE.test(r))) throw new HttpError(422, "Invalid role name");
  const r = await ctx.c.query("UPDATE memberships SET roles=$2 WHERE user_id=$1", [userId, clean]);
  if (!r.rowCount) throw notFound();
  await audit(ctx, "member.roles", null, { target: userId, roles: clean });
}
export async function addMember(ctx: Ctx, email: string, roles: string[]) {
  requireAdmin(ctx);
  const u = await ctx.c.query("SELECT id FROM users WHERE email=lower($1)", [email.trim()]);
  if (!u.rowCount) throw new HttpError(404, "No user with that email has signed up");
  await ctx.c.query("INSERT INTO memberships(tenant_id, user_id, roles) VALUES ($1,$2,'{}') ON CONFLICT DO NOTHING", [ctx.tenantId, u.rows[0].id]);
  await setRoles(ctx, u.rows[0].id, roles);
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
  await audit(ctx, "policy.add", null, { role: p.role, effect: p.effect, action: p.action, scope: p.scope });
}
export async function deletePolicy(ctx: Ctx, id: string) {
  requireAdmin(ctx);
  await ctx.c.query("DELETE FROM policies WHERE id=$1", [id]);
  await audit(ctx, "policy.delete", null, { policy: id });
}
export async function listAudit(ctx: Ctx) {
  requireAdmin(ctx);
  return (await ctx.c.query("SELECT a.action, a.record_id, a.detail, a.created_at, u.email FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 200")).rows;
}
