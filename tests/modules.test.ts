import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChildProcess } from "node:child_process";
import pg from "pg";
import { pool } from "../src/lib/db";
import * as S from "../src/lib/service";
import { as, drainJobs, startWorker, uid } from "./helpers";

let worker: ChildProcess;
let admin: pg.Client;
beforeAll(async () => {
  worker = startWorker();
  admin = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await admin.connect();
});
afterAll(async () => { worker.kill("SIGTERM"); await admin.end(); await pool().end(); globalThis.__admPool = undefined; });

const newExpense = (title: string, extra: Record<string, unknown> = {}) =>
  ({ title, amount: "10", category: "meals", bank_account: "ACC-" + title, ...extra });

describe("Forms: versioning, publishing, idempotent submissions", () => {
  it("publishing a new version keeps historical submissions readable under their original schema", async () => {
    const def = {
      fields: [{ name: "place", label: "Place", type: "text", required: true }, { name: "nights", label: "Nights", type: "number", required: true }],
      list_fields: ["place"], title_field: "place",
      workflow: { initial: "draft", states: ["draft", "done"], transitions: [{ name: "finish", label: "Finish", from: ["draft"], to: "done" }] },
    };
    await as("admin", "acme", async (ctx) => {
      await S.createApp(ctx, "visits", "Site Visit", JSON.stringify(def));
      for (const p of [{ action: "view", scope: "app" }, { action: "create", scope: "app" }, { action: "view", scope: "record", own: true },
        { action: "edit", scope: "record", own: true }, { action: "view", scope: "field", field: "*" }, { action: "edit", scope: "field", field: "*", own: true }])
        await S.addPolicy(ctx, { app_slug: "visits", role: "employee", effect: "allow", ...p });
    });
    await expect(as("alice", "acme", (ctx) => S.getApp(ctx, "visits"))).rejects.toMatchObject({ status: 404 }); // unpublished draft is not live
    expect(await as("admin", "acme", (ctx) => S.publish(ctx, "visits"))).toBe(1);
    const old = await as("alice", "acme", async (ctx) => S.createRecord(ctx, await S.getApp(ctx, "visits"), { place: "Old schema", nights: "2" }));
    expect(old.form_version).toBe(1);
    const v2 = { ...def, fields: [def.fields[0], { name: "purpose", label: "Purpose", type: "select", required: true, options: ["sales", "support"] }] };
    await as("admin", "acme", (ctx) => S.saveDraft(ctx, "visits", JSON.stringify(v2)));
    expect((await as("alice", "acme", async (ctx) => S.getApp(ctx, "visits"))).version).toBe(1); // saved draft not live yet
    expect(await as("admin", "acme", (ctx) => S.publish(ctx, "visits"))).toBe(2);
    await as("alice", "acme", async (ctx) => {
      const app = await S.getApp(ctx, "visits");
      const histo = await S.getRecord(ctx, app, old.id);
      expect(histo.form_version).toBe(1);
      expect(histo.data.nights).toBe(2);                                // removed field still readable on old record
      expect(histo.fields.map((f) => f.name)).toContain("nights");
      await expect(S.createRecord(ctx, app, { place: "x", nights: "1" })).rejects.toMatchObject({ status: 403 }); // not in published schema
      const err = await S.createRecord(ctx, app, { place: "x" }).catch((e) => e);
      expect(err.status).toBe(422);
      expect(err.message).toContain("Purpose is required");              // actionable validation message
      const nv = await S.createRecord(ctx, app, { place: "New schema", purpose: "sales" });
      expect(nv.form_version).toBe(2);
      expect((await S.updateRecord(ctx, app, old.id, { nights: "3" })).data.nights).toBe(3); // old record edits validate against v1
    });
  });

  it("rejects invalid definitions with actionable errors", async () => {
    const e = await as("admin", "acme", (ctx) => S.saveDraft(ctx, "leave", JSON.stringify({ fields: [{ name: "a", label: "A", type: "text" }], list_fields: ["zzz"], title_field: "a", workflow: { initial: "x", states: ["draft"], transitions: [] } }))).catch((x) => x);
    expect(e.status).toBe(422);
    expect(e.message).toContain('unknown field "zzz"');
    expect(e.message).toContain("initial state");
  });

  it("duplicate retries with the same idempotency key create one record (sequential and concurrent)", async () => {
    const key = "idem-" + Date.now();
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => as("alice", "acme", async (ctx) => S.createRecord(ctx, await S.getApp(ctx, "expenses"), newExpense("Idem"), key))));
    expect(new Set([a.id, b.id, c.id]).size).toBe(1);
    const d = await as("alice", "acme", async (ctx) => S.createRecord(ctx, await S.getApp(ctx, "expenses"), newExpense("Idem"), key));
    expect(d.id).toBe(a.id);
    const n = (await admin.query("SELECT count(*)::int n FROM records WHERE idempotency_key=$1", [key])).rows[0].n;
    expect(n).toBe(1);
  });
});

describe("Workflow: races, retries, history, bulk", () => {
  it("two concurrent approvals produce exactly one transition", async () => {
    const id = await as("alice", "acme", async (ctx) => {
      const app = await S.getApp(ctx, "expenses");
      const v = await S.createRecord(ctx, app, newExpense("Race"));
      await S.transition(ctx, app, v.id, "submit");
      return v.id;
    });
    const results = await Promise.allSettled([
      as("mark", "acme", async (ctx) => S.transition(ctx, await S.getApp(ctx, "expenses"), id, "approve")),
      as("mark", "acme", async (ctx) => S.transition(ctx, await S.getApp(ctx, "expenses"), id, "reject")),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rej = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rej.reason.status).toBe(409);
    const ev = (await admin.query("SELECT transition FROM workflow_events WHERE record_id=$1 AND transition IN ('approve','reject')", [id])).rows;
    expect(ev).toHaveLength(1);
    // client retry of the winning action with expected_state is idempotent
    const winner = ev[0].transition;
    const again = await as("mark", "acme", async (ctx) => S.transition(ctx, await S.getApp(ctx, "expenses"), id, winner, "submitted"));
    expect(again.state).toBe(winner === "approve" ? "approved" : "rejected");
    expect((await admin.query("SELECT count(*)::int n FROM workflow_events WHERE record_id=$1", [id])).rows[0].n).toBe(3);
    const hist = await as("alice", "acme", async (ctx) => S.workflowHistory(ctx, await S.getApp(ctx, "expenses"), id));
    expect(hist.map((h) => h.transition)).toEqual(["create", "submit", winner]);
    expect(hist[2].actor).toBe("Mark");
  });

  it("bulk transition authorizes each record and does not reveal invisible ones", async () => {
    const [a, b] = await as("alice", "acme", async (ctx) => {
      const app = await S.getApp(ctx, "expenses");
      const x = await S.createRecord(ctx, app, newExpense("Bulk A"));
      const y = await S.createRecord(ctx, app, newExpense("Bulk B"));
      await S.transition(ctx, app, x.id, "submit");
      return [x.id, y.id];
    });
    const res = await as("mark", "acme", async (ctx) => S.bulkTransition(ctx, await S.getApp(ctx, "expenses"), [a, b, "00000000-0000-0000-0000-000000000000"], "approve"));
    expect(res[0]).toEqual({ id: a, ok: true });
    expect(res[1]).toEqual({ id: b, ok: false, error: "Not found" });   // draft: invisible, same as non-existent
    expect(res[2]).toEqual({ id: "00000000-0000-0000-0000-000000000000", ok: false, error: "Not found" });
  });
});

describe("Communication: dedup, retry limits, operator retry, stuck jobs", () => {
  it("duplicate notify jobs for one event deliver once per recipient and channel", async () => {
    const id = await as("alice", "acme", async (ctx) => {
      const app = await S.getApp(ctx, "expenses");
      const v = await S.createRecord(ctx, app, newExpense("Dedup"));
      await S.transition(ctx, app, v.id, "submit");
      return v.id;
    });
    await drainJobs();
    const job = (await admin.query("SELECT tenant_id, payload FROM jobs WHERE payload->>'record_id'=$1 AND kind='notify'", [id])).rows[0];
    await admin.query("INSERT INTO jobs(tenant_id, kind, payload) VALUES ($1,'notify',$2)", [job.tenant_id, job.payload]); // simulated duplicate
    await drainJobs();
    const n = (await admin.query("SELECT count(*)::int n FROM notifications WHERE record_id=$1 AND user_id=$2", [id, await uid("mark")])).rows[0].n;
    expect(n).toBe(1);
    const mails = (await admin.query("SELECT count(*)::int n FROM email_outbox WHERE to_email='mark@acme.test' AND subject LIKE '%Dedup%'")).rows[0].n;
    expect(mails).toBe(1);
  });

  it("failing jobs stop at the retry limit, appear in the operator view, and can be retried", async () => {
    const t = (await admin.query("SELECT id FROM tenants WHERE slug='acme'")).rows[0].id;
    const j = (await admin.query("INSERT INTO jobs(tenant_id, kind, payload) VALUES ($1,'bogus','{}') RETURNING id", [t])).rows[0].id;
    for (let i = 0; i < 200; i++) {
      const s = (await admin.query("SELECT status FROM jobs WHERE id=$1", [j])).rows[0].status;
      if (s === "dead") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const row = (await admin.query("SELECT status, attempts, last_error FROM jobs WHERE id=$1", [j])).rows[0];
    expect(row).toMatchObject({ status: "dead", attempts: 3 });
    expect(row.last_error).toContain("unknown job kind");
    const ops = await as("admin", "acme", (ctx) => S.opsOverview(ctx));
    expect(ops.jobs.some((x) => String(x.id) === String(j))).toBe(true);
    expect((await as("eve", "globex", (ctx) => S.opsOverview(ctx))).jobs.some((x) => String(x.id) === String(j))).toBe(false); // tenant-scoped
    await expect(as("eve", "globex", (ctx) => S.retryJob(ctx, String(j)))).rejects.toMatchObject({ status: 404 });
    await as("admin", "acme", (ctx) => S.retryJob(ctx, String(j)));
    expect((await admin.query("SELECT attempts FROM jobs WHERE id=$1", [j])).rows[0].attempts).toBeLessThanOrEqual(1);
    await admin.query("DELETE FROM jobs WHERE id=$1", [j]);
  });

  it("a job stuck in running (crashed worker) is reclaimed and completed", async () => {
    const id = await as("alice", "acme", async (ctx) => {
      const app = await S.getApp(ctx, "expenses");
      const v = await S.createRecord(ctx, app, newExpense("Stuck"));
      await S.transition(ctx, app, v.id, "submit");
      return v.id;
    });
    await admin.query("UPDATE jobs SET status='running', locked_at=now() - interval '1 hour' WHERE payload->>'record_id'=$1 AND status='pending'", [id]);
    await drainJobs();
    expect((await admin.query("SELECT status FROM jobs WHERE payload->>'record_id'=$1", [id])).rows[0].status).toBe("done");
  });
});

describe("Reporting: async exports with access recheck and retention", () => {
  async function waitExport(id: string) {
    await drainJobs();
    return (await admin.query("SELECT status, row_count, error FROM exports WHERE id=$1", [id])).rows[0];
  }
  it("filters + pagination are applied after permissions; totals only count visible records", async () => {
    const r = await as("mark", "acme", async (ctx) => S.listRecords(ctx, await S.getApp(ctx, "expenses"), { pageSize: 2, page: 1 }));
    const all = (await admin.query("SELECT count(*)::int n FROM records r JOIN apps a ON a.id=r.app_id JOIN tenants t ON t.id=a.tenant_id WHERE a.slug='expenses' AND t.slug='acme' AND state<>'draft'")).rows[0].n;
    expect(r.total).toBe(all);
    expect(r.items.length).toBeLessThanOrEqual(2);
    const filtered = await as("mark", "acme", async (ctx) => S.listRecords(ctx, await S.getApp(ctx, "expenses"), { state: "approved" }));
    expect(filtered.items.every((v) => v.state === "approved")).toBe(true);
  });

  it("export is generated by the worker, then re-checked at download after a role change", async () => {
    const ex = await as("mark", "acme", async (ctx) => S.requestExport(ctx, await S.getApp(ctx, "expenses"), { state: "approved" }));
    expect((await waitExport(ex.id)).status).toBe("ready");
    const csv = await as("mark", "acme", async (ctx) => S.downloadExport(ctx, await S.getApp(ctx, "expenses"), ex.id));
    expect(csv).toContain("approved");
    expect(csv).not.toContain("ACC-");                                  // bank accounts never exported to manager
    await expect(as("fiona", "acme", async (ctx) => S.downloadExport(ctx, await S.getApp(ctx, "expenses"), ex.id))).rejects.toMatchObject({ status: 404 });
    // role change after generation => download refused
    const mark = await uid("mark");
    await as("admin", "acme", (ctx) => S.setRoles(ctx, mark, ["manager", "employee", "auditor"]));
    await expect(as("mark", "acme", async (ctx) => S.downloadExport(ctx, await S.getApp(ctx, "expenses"), ex.id))).rejects.toMatchObject({ status: 409 });
    // revoke manager role entirely => no export access at all
    await as("admin", "acme", (ctx) => S.setRoles(ctx, mark, ["employee"]));
    await expect(as("mark", "acme", async (ctx) => S.downloadExport(ctx, await S.getApp(ctx, "expenses"), ex.id))).rejects.toMatchObject({ status: 403 });
    await as("admin", "acme", (ctx) => S.setRoles(ctx, mark, ["manager", "employee"]));
  });

  it("export requested before revocation fails at generation time and is visible to operators", async () => {
    const mark = await uid("mark");
    worker.kill("SIGSTOP");
    const ex = await as("mark", "acme", async (ctx) => S.requestExport(ctx, await S.getApp(ctx, "expenses")));
    await as("admin", "acme", (ctx) => S.setRoles(ctx, mark, ["employee"]));
    worker.kill("SIGCONT");
    const r = await waitExport(ex.id);
    expect(r.status).toBe("failed");
    expect((await as("admin", "acme", (ctx) => S.opsOverview(ctx))).exports.find((e) => e.id === ex.id)?.status).toBe("failed");
    await as("admin", "acme", (ctx) => S.setRoles(ctx, mark, ["manager", "employee"]));
  });

  it("expired exports are purged and return 410", async () => {
    const ex = await as("fiona", "acme", async (ctx) => S.requestExport(ctx, await S.getApp(ctx, "expenses")));
    await waitExport(ex.id);
    await admin.query("UPDATE exports SET expires_at=now() - interval '1 minute' WHERE id=$1", [ex.id]);
    await expect(as("fiona", "acme", async (ctx) => S.downloadExport(ctx, await S.getApp(ctx, "expenses"), ex.id))).rejects.toMatchObject({ status: 410 });
    await pool().query("SELECT expire_exports()");
    expect((await admin.query("SELECT status, content FROM exports WHERE id=$1", [ex.id])).rows[0]).toEqual({ status: "expired", content: null });
  });
});

describe("User module: invitations, deactivation, revocation everywhere", () => {
  it("invite -> accept creates a member with the invited roles; tokens are single use", async () => {
    const { token } = await as("admin", "acme", (ctx) => S.invite(ctx, "newbie@acme.test", ["employee"]));
    const stored = (await admin.query("SELECT token_hash FROM invitations WHERE email='newbie@acme.test'")).rows[0].token_hash;
    expect(stored).not.toBe(token);                                     // only the hash is stored
    await expect(S.acceptInvitation(token, "Newbie", "short")).rejects.toMatchObject({ status: 422 });
    await S.acceptInvitation(token, "Newbie", "long-enough-password");
    await expect(S.acceptInvitation(token, "Newbie", "long-enough-password")).rejects.toMatchObject({ status: 410 });
    const id = (await admin.query("SELECT id FROM users WHERE email='newbie@acme.test'")).rows[0].id;
    const apps = await S.withCtx("acme", id, S.listApps);
    expect(apps.map((a) => a.slug)).toEqual(expect.arrayContaining(["expenses", "leave"]));
    expect(JSON.stringify((await as("admin", "acme", S.listAudit)).map((a) => a.action))).toContain("member.invite");
  });

  it("deactivation removes access immediately (pages, API, notifications) and is audited", async () => {
    const hana = await uid("hana");
    await as("admin", "acme", (ctx) => S.setMemberStatus(ctx, hana, "deactivated"));
    await expect(as("hana", "acme", S.listApps)).rejects.toMatchObject({ status: 404 });
    expect(await S.tenantsForUser(hana)).toEqual([]);
    const id = await as("alice", "acme", async (ctx) => {
      const app = await S.getApp(ctx, "leave");
      const v = await S.createRecord(ctx, app, { reason: "While HR away", leave_type: "vacation", start_date: "2025-06-01", days: "1" });
      await S.transition(ctx, app, v.id, "submit");
      return v.id;
    });
    await drainJobs();
    expect((await admin.query("SELECT count(*)::int n FROM notifications WHERE record_id=$1 AND user_id=$2", [id, hana])).rows[0].n).toBe(0);
    await as("admin", "acme", (ctx) => S.setMemberStatus(ctx, hana, "active"));
    expect((await as("hana", "acme", S.listApps)).length).toBeGreaterThan(0);
    const actions = (await as("admin", "acme", S.listAudit)).map((a) => a.action);
    expect(actions).toContain("member.deactivate");
    expect(actions).toContain("member.reactivate");
  });

  it("another tenant cannot view, modify, approve, or export a record", async () => {
    const id = (await admin.query("SELECT r.id FROM records r JOIN tenants t ON t.id=r.tenant_id WHERE t.slug='acme' LIMIT 1")).rows[0].id;
    await as("eve", "globex", async (ctx) => {
      const app = await S.getApp(ctx, "expenses");
      await expect(S.getRecord(ctx, app, id)).rejects.toMatchObject({ status: 404 });
      await expect(S.updateRecord(ctx, app, id, { title: "x" })).rejects.toMatchObject({ status: 404 });
      await expect(S.transition(ctx, app, id, "approve")).rejects.toMatchObject({ status: 404 });
      const ex = await S.requestExport(ctx, app);
      expect(ex.status).toBe("pending");
    });
    await drainJobs();
    const csv = await as("eve", "globex", async (ctx) => {
      const app = await S.getApp(ctx, "expenses");
      return S.downloadExport(ctx, app, (await S.listExports(ctx, app))[0].id);
    });
    expect(csv).not.toContain(id);
  });
});
