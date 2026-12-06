import type pg from "pg";
import bcrypt from "bcryptjs";
import type { AppConfig } from "../src/lib/config";

export const DEMO_PASSWORD = "demo-password-1";

export const expenseConfig: AppConfig = {
  fields: [
    { name: "title", label: "Title", type: "text", required: true },
    { name: "amount", label: "Amount", type: "number", required: true },
    { name: "category", label: "Category", type: "select", required: true, options: ["travel", "meals", "equipment", "other"] },
    { name: "justification", label: "Justification", type: "textarea", required: false },
    { name: "bank_account", label: "Reimbursement bank account", type: "text", required: true },
    { name: "approver_note", label: "Approver note", type: "textarea", required: false },
  ],
  list_fields: ["title", "amount", "category"],
  title_field: "title",
  workflow: {
    initial: "draft",
    states: ["draft", "submitted", "approved", "rejected", "paid"],
    transitions: [
      { name: "submit", label: "Submit", from: ["draft"], to: "submitted", notify_roles: ["manager"] },
      { name: "approve", label: "Approve", from: ["submitted"], to: "approved", notify_roles: ["finance"] },
      { name: "reject", label: "Reject", from: ["submitted"], to: "rejected", notify_roles: [] },
      { name: "pay", label: "Mark paid", from: ["approved"], to: "paid", notify_roles: [] },
    ],
  },
  reports: [
    { name: "by_category", label: "Spend by category", group_by: "category", sum: "amount" },
    { name: "by_state", label: "Requests by state", group_by: "state", sum: "amount" },
  ],
  notification_template: "{{title}} ({{amount}}) is now {{state}}. Account: {{bank_account}}",
};

export const leaveConfig: AppConfig = {
  fields: [
    { name: "reason", label: "Summary", type: "text", required: true },
    { name: "leave_type", label: "Leave type", type: "select", required: true, options: ["vacation", "sick", "parental"] },
    { name: "start_date", label: "Start date", type: "date", required: true },
    { name: "days", label: "Days", type: "number", required: true },
    { name: "medical_note", label: "Medical note", type: "textarea", required: false },
  ],
  list_fields: ["reason", "leave_type", "start_date", "days"],
  title_field: "reason",
  workflow: {
    initial: "draft",
    states: ["draft", "submitted", "approved", "rejected"],
    transitions: [
      { name: "submit", label: "Submit", from: ["draft"], to: "submitted", notify_roles: ["manager", "hr"] },
      { name: "approve", label: "Approve", from: ["submitted"], to: "approved", notify_roles: ["hr"] },
      { name: "reject", label: "Reject", from: ["submitted"], to: "rejected", notify_roles: [] },
    ],
  },
  reports: [{ name: "by_type", label: "Days by leave type", group_by: "leave_type", sum: "days" }],
  notification_template: "{{reason}}: {{days}} day(s) from {{start_date}} is {{state}}. Note: {{medical_note}}",
};

type P = { role: string; effect?: "allow" | "deny"; action: string; scope: string; field?: string; transition?: string; own?: boolean; states?: string[] };
const expensePolicies: P[] = [
  // employee: own requests only; edit only while draft; never writes the approver note
  { role: "employee", action: "view", scope: "app" }, { role: "employee", action: "create", scope: "app" },
  { role: "employee", action: "view", scope: "record", own: true },
  { role: "employee", action: "edit", scope: "record", own: true, states: ["draft"] },
  { role: "employee", action: "view", scope: "field", field: "*" },
  // Explicit per-field grants (not a deny): a deny would also bind managers who hold the employee role.
  ...["title", "amount", "category", "justification", "bank_account"].map((field) =>
    ({ role: "employee", action: "edit", scope: "field", field, own: true, states: ["draft"] })),
  { role: "employee", action: "transition", scope: "record", transition: "submit", own: true },
  { role: "employee", action: "comment", scope: "record", own: true },
  // manager: sees submitted+ requests, but NEVER the bank account
  { role: "manager", action: "view", scope: "app" },
  { role: "manager", action: "view", scope: "record", states: ["submitted", "approved", "rejected", "paid"] },
  { role: "manager", action: "view", scope: "field", field: "*" },
  { role: "manager", effect: "deny", action: "view", scope: "field", field: "bank_account" },
  { role: "manager", action: "edit", scope: "record", states: ["submitted"] },
  { role: "manager", action: "edit", scope: "field", field: "approver_note" },
  { role: "manager", action: "transition", scope: "record", transition: "approve" },
  { role: "manager", action: "transition", scope: "record", transition: "reject" },
  { role: "manager", action: "comment", scope: "record" },
  { role: "manager", action: "report", scope: "app" }, { role: "manager", action: "export", scope: "app" },
  // finance: sees approved/paid incl. bank account, pays
  { role: "finance", action: "view", scope: "app" },
  { role: "finance", action: "view", scope: "record", states: ["approved", "paid"] },
  { role: "finance", action: "view", scope: "field", field: "*" },
  { role: "finance", action: "transition", scope: "record", transition: "pay" },
  { role: "finance", action: "comment", scope: "record" },
  { role: "finance", action: "report", scope: "app" }, { role: "finance", action: "export", scope: "app" },
];
const leavePolicies: P[] = [
  { role: "employee", action: "view", scope: "app" }, { role: "employee", action: "create", scope: "app" },
  { role: "employee", action: "view", scope: "record", own: true },
  { role: "employee", action: "edit", scope: "record", own: true, states: ["draft"] },
  { role: "employee", action: "view", scope: "field", field: "*" },
  { role: "employee", action: "edit", scope: "field", field: "*", own: true, states: ["draft"] }, // conditions on cells too: roles combine
  { role: "employee", action: "transition", scope: "record", transition: "submit", own: true },
  { role: "employee", action: "comment", scope: "record", own: true },
  { role: "manager", action: "view", scope: "app" },
  { role: "manager", action: "view", scope: "record", states: ["submitted", "approved", "rejected"] },
  { role: "manager", action: "view", scope: "field", field: "*" },
  { role: "manager", effect: "deny", action: "view", scope: "field", field: "medical_note" },
  { role: "manager", action: "transition", scope: "record", transition: "approve" },
  { role: "manager", action: "transition", scope: "record", transition: "reject" },
  { role: "manager", action: "comment", scope: "record" },
  { role: "manager", action: "report", scope: "app" }, { role: "manager", action: "export", scope: "app" },
  { role: "hr", action: "view", scope: "app" },
  { role: "hr", action: "view", scope: "record", states: ["submitted", "approved", "rejected"] },
  { role: "hr", action: "view", scope: "field", field: "*" },
  { role: "hr", action: "report", scope: "app" },
];

export const USERS = {
  admin: "admin@acme.test", alice: "alice@acme.test", mark: "mark@acme.test",
  fiona: "fiona@acme.test", hana: "hana@acme.test", eve: "eve@globex.test",
};

/** Idempotent demo seed. Run with an owner/superuser connection. */
export async function seedDemo(c: pg.Client | pg.PoolClient) {
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const users: Record<string, string> = {};
  for (const [k, email] of Object.entries(USERS)) {
    const r = await c.query(
      "INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3) ON CONFLICT (email) DO UPDATE SET email=EXCLUDED.email RETURNING id",
      [email, k[0].toUpperCase() + k.slice(1), hash]);
    users[k] = r.rows[0].id;
  }
  const tenants: Record<string, string> = {};
  for (const [slug, name] of [["acme", "Acme Corp"], ["globex", "Globex"]]) {
    const r = await c.query("INSERT INTO tenants(slug, name) VALUES ($1,$2) ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name RETURNING id", [slug, name]);
    tenants[slug] = r.rows[0].id;
  }
  const member = async (t: string, u: string, roles: string[]) => c.query(
    "INSERT INTO memberships(tenant_id, user_id, roles) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, user_id) DO UPDATE SET roles=EXCLUDED.roles", [tenants[t], users[u], roles]);
  await member("acme", "admin", ["admin"]);
  await member("acme", "alice", ["employee"]);
  await member("acme", "mark", ["manager", "employee"]);
  await member("acme", "fiona", ["finance", "employee"]);
  await member("acme", "hana", ["hr", "employee"]);
  await member("globex", "eve", ["admin", "employee", "manager", "finance"]);
  await c.query("INSERT INTO policies(tenant_id, role, effect, action, scope) SELECT $1,'admin','allow','admin','workspace' WHERE NOT EXISTS (SELECT 1 FROM policies WHERE tenant_id=$1 AND action='admin')", [tenants.acme]);
  await c.query("INSERT INTO policies(tenant_id, role, effect, action, scope) SELECT $1,'admin','allow','admin','workspace' WHERE NOT EXISTS (SELECT 1 FROM policies WHERE tenant_id=$1 AND action='admin')", [tenants.globex]);
  const apps: Record<string, string> = {};
  const addApp = async (tenant: string, slug: string, name: string, config: AppConfig, policies: P[]) => {
    const ex = await c.query("SELECT id FROM apps WHERE tenant_id=$1 AND slug=$2", [tenants[tenant], slug]);
    if (ex.rowCount) { apps[`${tenant}/${slug}`] = ex.rows[0].id; return; }
    const r = await c.query("INSERT INTO apps(tenant_id, slug, name, config, published_version) VALUES ($1,$2,$3,$4,1) RETURNING id", [tenants[tenant], slug, name, config]);
    const appId = r.rows[0].id;
    await c.query("INSERT INTO app_versions(tenant_id, app_id, version, config) VALUES ($1,$2,1,$3)", [tenants[tenant], appId, config]);
    apps[`${tenant}/${slug}`] = appId;
    for (const p of policies) {
      const cond: Record<string, unknown> = {};
      if (p.own) cond.own = true;
      if (p.states) cond.states = p.states;
      await c.query("INSERT INTO policies(tenant_id, app_id, role, effect, action, scope, field, transition, condition) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [tenants[tenant], appId, p.role, p.effect ?? "allow", p.action, p.scope, p.field ?? null, p.transition ?? null, cond]);
    }
  };
  await addApp("acme", "expenses", "Expense Request", expenseConfig, expensePolicies);
  await addApp("acme", "leave", "Leave Request", leaveConfig, leavePolicies);
  await addApp("globex", "expenses", "Expense Request", expenseConfig, expensePolicies);
  return { users, tenants, apps };
}
