// Bounded-performance check over HTTP against a running web + worker (synthetic data only).
// Usage: DATABASE_ADMIN_URL=... BASE_URL=http://localhost:3000 PERF_RECORDS=5000 npx tsx scripts/perf.ts
import pg from "pg";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const N = Number(process.env.PERF_RECORDS ?? 5000);
const PW = "demo-password-1";
const BOUNDS_MS: Record<string, number> = { create: 500, approve: 500, list: 1500, report: 1500, export_end_to_end: 15000 };

async function login(email: string) {
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`);
  const jar = (csrfRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]);
  const { csrfToken } = await csrfRes.json();
  const r = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: jar.join("; ") },
    body: new URLSearchParams({ csrfToken, email, password: PW, json: "true" }),
  });
  jar.push(...(r.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]));
  if (!jar.some((c) => c.includes("session-token"))) throw new Error("login failed for " + email);
  return jar.join("; ");
}
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];
async function timed(fn: () => Promise<Response>) {
  const t = performance.now();
  const r = await fn();
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${await r.text()}`);
  return { ms: performance.now() - t, body: await r.text() };
}

const admin = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
await admin.connect();
const ids = (await admin.query(`SELECT t.id AS tenant, a.id AS app, u.id AS alice FROM tenants t JOIN apps a ON a.tenant_id=t.id AND a.slug='expenses' JOIN users u ON u.email='alice@acme.test' WHERE t.slug='acme'`)).rows[0];
const existing = (await admin.query("SELECT count(*)::int n FROM records WHERE app_id=$1", [ids.app])).rows[0].n;
if (existing < N) {
  await admin.query(`INSERT INTO records(tenant_id, app_id, data, state, created_by, form_version)
    SELECT $1, $2, jsonb_build_object('title','Perf '||g,'amount',(g%500)+1,'category',(ARRAY['travel','meals','equipment','other'])[1+g%4],'bank_account','PERF-'||g), 
           (ARRAY['submitted','approved','paid'])[1+g%3], $3, 1 FROM generate_series(1,$4) g`, [ids.tenant, ids.app, ids.alice, N - existing]);
}
const total = (await admin.query("SELECT count(*)::int n FROM records WHERE app_id=$1", [ids.app])).rows[0].n;
const alice = await login("alice@acme.test"), mark = await login("mark@acme.test");
const results: Record<string, number[]> = { create: [], approve: [], list: [], report: [], export_end_to_end: [] };
const created: string[] = [];
for (let i = 0; i < 40; i++) {
  const r = await timed(() => fetch(`${BASE}/api/t/acme/a/expenses/records`, { method: "POST", headers: { cookie: alice, "content-type": "application/json" },
    body: JSON.stringify({ data: { title: "Perf new " + i, amount: 10, category: "travel", bank_account: "X" }, idempotency_key: `perf-${Date.now()}-${i}` }) }));
  results.create.push(r.ms);
  const id = JSON.parse(r.body).id;
  created.push(id);
  await timed(() => fetch(`${BASE}/api/t/acme/a/expenses/records/${id}/transition`, { method: "POST", headers: { cookie: alice, "content-type": "application/json" }, body: JSON.stringify({ transition: "submit" }) }));
}
for (const id of created) {
  results.approve.push((await timed(() => fetch(`${BASE}/api/t/acme/a/expenses/records/${id}/transition`, { method: "POST", headers: { cookie: mark, "content-type": "application/json" }, body: JSON.stringify({ transition: "approve" }) }))).ms);
}
for (let i = 0; i < 20; i++) {
  results.list.push((await timed(() => fetch(`${BASE}/api/t/acme/a/expenses/records?state=approved&f.category=travel&page=${1 + i}&pageSize=50`, { headers: { cookie: mark } }))).ms);
  results.report.push((await timed(() => fetch(`${BASE}/api/t/acme/a/expenses/reports/by_category?state=approved`, { headers: { cookie: mark } }))).ms);
}
for (let i = 0; i < 3; i++) {
  const t = performance.now();
  const ex = JSON.parse((await timed(() => fetch(`${BASE}/api/t/acme/a/expenses/exports`, { method: "POST", headers: { cookie: mark } }))).body);
  for (;;) {
    const r = await fetch(`${BASE}/api/t/acme/a/expenses/exports/${ex.id}`, { headers: { cookie: mark } });
    if (r.ok) { const csv = await r.text(); if (csv.includes("PERF-")) throw new Error("hidden value in export"); break; }
    if (r.status !== 409) throw new Error("export failed " + r.status);
    await new Promise((res) => setTimeout(res, 100));
  }
  results.export_end_to_end.push(performance.now() - t);
}
await admin.end();
let ok = true;
console.log(`workload: ${total} expense records in tenant acme; manager sees submitted/approved/paid; sequential requests`);
for (const [k, xs] of Object.entries(results)) {
  const p95 = pct(xs, 95);
  const pass = p95 <= BOUNDS_MS[k];
  ok &&= pass;
  console.log(`${k.padEnd(18)} n=${String(xs.length).padStart(3)} p50=${pct(xs, 50).toFixed(0).padStart(6)}ms p95=${p95.toFixed(0).padStart(6)}ms bound=${BOUNDS_MS[k]}ms ${pass ? "PASS" : "FAIL"}`);
}
process.exit(ok ? 0 : 1);
