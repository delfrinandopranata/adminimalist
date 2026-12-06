import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChildProcess } from "node:child_process";
import pg from "pg";
import { pool, withTenant } from "../src/lib/db";
import * as S from "../src/lib/service";
import { as, drainJobs, startWorker, uid } from "./helpers";

const SECRET = "DE89-3704-0044-0532-0130-00";
let worker: ChildProcess;
let expenseId: string;

beforeAll(() => { worker = startWorker(); });
afterAll(async () => { worker.kill("SIGTERM"); await pool().end(); globalThis.__admPool = undefined; });

describe("Expense Request end-to-end (service layer, real PostgreSQL + real worker)", () => {
  it("employee creates a draft and can see their own bank account", async () => {
    const v = await as("alice", "acme", async (ctx) => S.createRecord(ctx, await S.getApp(ctx, "expenses"),
      { title: "Berlin trip", amount: "420.50", category: "travel", justification: "Customer visit", bank_account: SECRET }));
    expenseId = v.id;
    expect(v.state).toBe("draft");
    expect(v.data.bank_account).toBe(SECRET);
    expect(v.data.amount).toBe(420.5);
    expect(v.can.editable).not.toContain("approver_note");
    expect(v.can.transitions.map((t) => t.name)).toEqual(["submit"]);
  });

  it("validates input server-side", async () => {
    await expect(as("alice", "acme", async (ctx) => S.createRecord(ctx, await S.getApp(ctx, "expenses"), { title: "x", amount: "abc", category: "travel", bank_account: "1" })))
      .rejects.toMatchObject({ status: 422 });
    await expect(as("alice", "acme", async (ctx) => S.createRecord(ctx, await S.getApp(ctx, "expenses"), { title: "x", amount: "1", category: "travel", bank_account: "1", approver_note: "self-approved" })))
      .rejects.toMatchObject({ status: 403 });
  });

  it("manager cannot see drafts", async () => {
    await expect(as("mark", "acme", async (ctx) => S.getRecord(ctx, await S.getApp(ctx, "expenses"), expenseId))).rejects.toMatchObject({ status: 404 });
  });

  it("employee submits; cannot edit after submit; cannot approve", async () => {
    const v = await as("alice", "acme", async (ctx) => S.transition(ctx, await S.getApp(ctx, "expenses"), expenseId, "submit"));
    expect(v.state).toBe("submitted");
    expect(v.can.edit).toBe(false);
    await expect(as("alice", "acme", async (ctx) => S.updateRecord(ctx, await S.getApp(ctx, "expenses"), expenseId, { amount: 1 }))).rejects.toMatchObject({ status: 403 });
    await expect(as("alice", "acme", async (ctx) => S.transition(ctx, await S.getApp(ctx, "expenses"), expenseId, "approve"))).rejects.toMatchObject({ status: 403 });
  });

  it("manager sees the request but never the hidden bank account — record, list, search, report, export", async () => {
    await as("mark", "acme", async (ctx) => {
      const app = await S.getApp(ctx, "expenses");
      const rec = await S.getRecord(ctx, app, expenseId);
      expect(rec.data.title).toBe("Berlin trip");
      expect("bank_account" in rec.data).toBe(false);
      expect(rec.fields.map((f) => f.name)).not.toContain("bank_account");
      expect(JSON.stringify(await S.listRecords(ctx, app))).not.toContain(SECRET);
      expect((await S.listRecords(ctx, app, "DE89")).total).toBe(0);         // cannot probe hidden values via search
      expect((await S.listRecords(ctx, app, "berlin")).total).toBe(1);
      // filtering on a hidden field fails exactly like filtering on a non-existent field (no inference)
      const e1 = await S.listRecords(ctx, app, { filters: { bank_account: SECRET } }).catch((e) => e);
      const e2 = await S.listRecords(ctx, app, { filters: { no_such_field: "x" } }).catch((e) => e);
      expect(e1.status).toBe(400);
      expect(e1.message.replace("bank_account", "X")).toBe(e2.message.replace("no_such_field", "X"));
      expect(JSON.stringify(await S.runReport(ctx, app, "by_category"))).not.toContain(SECRET);
      const views = (await S.listRecords(ctx, app)).items;
      const csv = S.buildCsv(app, views);
      expect(csv).not.toContain(SECRET);
      expect(csv.split("\n")[0]).not.toContain("bank_account");
    });
  });

  it("manager can only write the approver note (edit requires view, other cells read-only), then approves", async () => {
    await as("mark", "acme", async (ctx) => {
      const app = await S.getApp(ctx, "expenses");
      await expect(S.updateRecord(ctx, app, expenseId, { bank_account: "attacker" })).rejects.toMatchObject({ status: 403 });
      await expect(S.updateRecord(ctx, app, expenseId, { amount: 5 })).rejects.toMatchObject({ status: 403 });
    });
    await as("mark", "acme", async (ctx) => {
      const app = await S.getApp(ctx, "expenses");
      const v = await S.updateRecord(ctx, app, expenseId, { approver_note: "OK within policy" });
      expect(v.data.approver_note).toBe("OK within policy");
      await expect(S.updateRecord(ctx, app, expenseId, { approver_note: "stale" }, 1)).rejects.toMatchObject({ status: 409 });
      await S.addComment(ctx, app, expenseId, "Approved, thanks");
      expect((await S.transition(ctx, app, expenseId, "approve")).state).toBe("approved");
    });
  });

  it("finance sees the bank account and pays", async () => {
    await as("fiona", "acme", async (ctx) => {
      const app = await S.getApp(ctx, "expenses");
      const v = await S.getRecord(ctx, app, expenseId);
      expect(v.data.bank_account).toBe(SECRET);
      expect((await S.transition(ctx, app, expenseId, "pay")).state).toBe("paid");
      await expect(S.transition(ctx, app, expenseId, "pay")).rejects.toMatchObject({ status: 409 });
    });
  });

  it("worker delivers notifications rendered per-recipient with hidden fields redacted", async () => {
    await drainJobs();
    const admin = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
    await admin.connect();
    const rows = (await admin.query("SELECT u.email, n.subject, n.body FROM notifications n JOIN users u ON u.id=n.user_id WHERE n.record_id=$1", [expenseId])).rows;
    const dead = (await admin.query("SELECT count(*)::int n FROM jobs WHERE status<>'done'")).rows[0].n;
    const auditText = JSON.stringify((await admin.query("SELECT detail FROM audit_log")).rows);
    await admin.end();
    expect(dead).toBe(0);
    const forMark = rows.filter((r) => r.email === "mark@acme.test");
    const forAlice = rows.filter((r) => r.email === "alice@acme.test");
    const forFiona = rows.filter((r) => r.email === "fiona@acme.test");
    expect(forMark.length).toBeGreaterThan(0);
    for (const n of forMark) { expect(n.body).not.toContain(SECRET); expect(n.body).toContain("[restricted]"); }
    expect(forAlice.some((n) => n.body.includes(SECRET))).toBe(true);    // owner may see their own value
    expect(forFiona.some((n) => n.subject.includes("Approve"))).toBe(true);
    expect(auditText).not.toContain(SECRET);                              // logs never store values
    expect(auditText).toContain("bank_account");                          // ...only field names
  });
});

describe("tenant isolation", () => {
  it("non-members get 404 for another workspace", async () => {
    await expect(as("eve", "acme", async () => null)).rejects.toMatchObject({ status: 404 });
    await expect(as("alice", "globex", async () => null)).rejects.toMatchObject({ status: 404 });
  });
  it("RLS hides other tenants' rows even with a raw query by id", async () => {
    const t = await pool().query("SELECT id FROM tenants WHERE slug='globex'");
    const n = await withTenant(t.rows[0].id, async (c) => (await c.query("SELECT count(*)::int n FROM records WHERE id=$1", [expenseId])).rows[0].n);
    expect(n).toBe(0);
    const none = await pool().query("SELECT count(*)::int n FROM records");    // no tenant set => nothing
    expect(none.rows[0].n).toBe(0);
  });
  it("RLS blocks writing a row into another tenant", async () => {
    const t = await pool().query("SELECT id FROM tenants ORDER BY slug");
    await expect(withTenant(t.rows[0].id, (c) => c.query("INSERT INTO comments(tenant_id, record_id, author_id, body) VALUES ($1,$2,$3,'x')", [t.rows[1].id, expenseId, t.rows[0].id])))
      .rejects.toThrow(/row-level security/);
  });
});

describe("second app: Leave Request", () => {
  it("medical note is visible to HR and the owner but hidden from the manager", async () => {
    const id = await as("alice", "acme", async (ctx) => {
      const app = await S.getApp(ctx, "leave");
      const v = await S.createRecord(ctx, app, { reason: "Flu", leave_type: "sick", start_date: "2025-03-03", days: "2", medical_note: "influenza A" });
      await S.transition(ctx, app, v.id, "submit");
      return v.id;
    });
    const mark = await as("mark", "acme", async (ctx) => S.getRecord(ctx, await S.getApp(ctx, "leave"), id));
    expect("medical_note" in mark.data).toBe(false);
    const hana = await as("hana", "acme", async (ctx) => S.getRecord(ctx, await S.getApp(ctx, "leave"), id));
    expect(hana.data.medical_note).toBe("influenza A");
    expect(hana.can.transitions).toHaveLength(0);
    await as("mark", "acme", async (ctx) => {
      const app = await S.getApp(ctx, "leave");
      expect((await S.listRecords(ctx, app, "influenza")).total).toBe(0);
      expect(S.buildCsv(app, (await S.listRecords(ctx, app)).items)).not.toContain("influenza");
      expect((await S.transition(ctx, app, id, "approve")).state).toBe("approved");
    });
    await drainJobs();
    const admin = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
    await admin.connect();
    const rows = (await admin.query("SELECT u.email, n.body FROM notifications n JOIN users u ON u.id=n.user_id WHERE record_id=$1", [id])).rows;
    await admin.end();
    expect(rows.find((r) => r.email === "mark@acme.test")?.body).not.toContain("influenza");
    expect(rows.some((r) => r.email === "hana@acme.test" && r.body.includes("influenza"))).toBe(true);
  });
});

describe("user module / admin", () => {
  it("admin role grants administration but no data access by itself", async () => {
    await as("admin", "acme", async (ctx) => {
      expect((await S.listMembers(ctx)).length).toBeGreaterThanOrEqual(5);
      expect(await S.listApps(ctx)).toHaveLength(0);
    });
    await expect(as("alice", "acme", (ctx) => S.listMembers(ctx))).rejects.toMatchObject({ status: 403 });
  });
  it("rejects policies with an invalid action/scope pair", async () => {
    await expect(as("admin", "acme", (ctx) => S.addPolicy(ctx, { role: "x", effect: "allow", action: "edit", scope: "app" }))).rejects.toMatchObject({ status: 422 });
  });
  it("a new deny policy takes effect immediately and wins", async () => {
    const aliceId = await uid("alice");
    await as("admin", "acme", (ctx) => S.addPolicy(ctx, { app_slug: "expenses", role: "employee", effect: "deny", action: "view", scope: "field", field: "justification" }));
    const rows = await as("alice", "acme", async (ctx) => S.listRecords(ctx, await S.getApp(ctx, "expenses")));
    expect(rows.items.every((r) => !("justification" in r.data))).toBe(true);
    expect(aliceId).toBeTruthy();
    const ps = await as("admin", "acme", (ctx) => S.listPolicies(ctx));
    const p = ps.find((x) => x.field === "justification" && x.effect === "deny");
    await as("admin", "acme", (ctx) => S.deletePolicy(ctx, p.id));
  });
});
