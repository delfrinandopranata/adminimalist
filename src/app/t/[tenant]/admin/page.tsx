import { requireUser } from "@/lib/auth";
import Link from "next/link";
import { addPolicy, deletePolicy, invite, listAudit, listInvitations, listMembers, listPolicies, revokeInvitation, setMemberStatus, setRoles, withCtx } from "@/lib/service";
import { act, guard } from "@/lib/pages";
import { ErrorBox } from "@/components/FieldInput";

export const dynamic = "force-dynamic";
const roles = (s: FormDataEntryValue | null) => String(s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

export default async function Admin({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ error?: string; invited?: string }> }) {
  const { tenant } = await params;
  const { error, invited } = await searchParams;
  const uid = await requireUser();
  const here = `/t/${tenant}/admin`;
  const d = await guard(() => withCtx(tenant, uid, async (ctx) => ({ members: await listMembers(ctx), invitations: await listInvitations(ctx), policies: await listPolicies(ctx), audit: await listAudit(ctx) })));

  async function saveRoles(fd: FormData) {
    "use server";
    await act(here, async () => { await withCtx(tenant, await requireUser(), (ctx) => setRoles(ctx, String(fd.get("user")), roles(fd.get("roles")))); });
  }
  async function sendInvite(fd: FormData) {
    "use server";
    await act(here, async () => {
      const r = await withCtx(tenant, await requireUser(), (ctx) => invite(ctx, String(fd.get("email")), roles(fd.get("roles"))));
      return `${here}?invited=${encodeURIComponent(r.link)}`;
    });
  }
  async function setStatus(fd: FormData) {
    "use server";
    await act(here, async () => { await withCtx(tenant, await requireUser(), (ctx) => setMemberStatus(ctx, String(fd.get("user")), fd.get("status") === "active" ? "active" : "deactivated")); });
  }
  async function revoke(fd: FormData) {
    "use server";
    await act(here, async () => { await withCtx(tenant, await requireUser(), (ctx) => revokeInvitation(ctx, String(fd.get("id")))); });
  }
  async function newPolicy(fd: FormData) {
    "use server";
    await act(here, async () => {
      await withCtx(tenant, await requireUser(), (ctx) => addPolicy(ctx, {
        app_slug: String(fd.get("app") || "") || undefined, role: String(fd.get("role")), effect: String(fd.get("effect")),
        action: String(fd.get("action")), scope: String(fd.get("scope")), field: String(fd.get("field") || "") || undefined,
        transition: String(fd.get("transition") || "") || undefined, own: fd.get("own") === "on", states: roles(fd.get("states")),
      }));
    });
  }
  async function removePolicy(fd: FormData) {
    "use server";
    await act(here, async () => { await withCtx(tenant, await requireUser(), (ctx) => deletePolicy(ctx, String(fd.get("id")))); });
  }
  return (
    <>
      <h1>Administration</h1>
      <p><Link href={`${here}/apps`}>Apps &amp; forms</Link> · <Link href={`${here}/ops`}>Operations</Link></p>
      <ErrorBox error={error} />
      {invited && <div className="card" data-testid="invite-link">Invitation sent. Link (shown once): <code>{invited}</code></div>}
      <div className="card"><h2>Members</h2>
        <table><thead><tr><th>Email</th><th>Roles (comma separated)</th><th>Status</th></tr></thead><tbody>
          {d.members.map((m) => <tr key={m.id}><td>{m.email}</td><td>
            <form className="row" action={saveRoles}><input type="hidden" name="user" value={m.id} /><input name="roles" aria-label={`roles for ${m.email}`} defaultValue={m.roles.join(", ")} /><button type="submit">Save</button></form></td>
            <td><form action={setStatus}><input type="hidden" name="user" value={m.id} /><input type="hidden" name="status" value={m.status === "active" ? "deactivated" : "active"} />
              {m.status} <button type="submit">{m.status === "active" ? "Deactivate" : "Reactivate"}</button></form></td></tr>)}
        </tbody></table>
        <h3>Invitations</h3>
        <form className="row" action={sendInvite}><input name="email" placeholder="email" aria-label="invite email" /><input name="roles" placeholder="roles" aria-label="invite roles" /><button type="submit">Invite</button></form>
        <table><tbody>{d.invitations.map((i) => <tr key={i.id}><td>{i.email}</td><td>{i.roles.join(", ")}</td>
          <td>{i.accepted_at ? "accepted" : i.revoked_at ? "revoked" : new Date(i.expires_at) < new Date() ? "expired" : "pending"}</td>
          <td>{!i.accepted_at && !i.revoked_at && <form action={revoke}><input type="hidden" name="id" value={i.id} /><button type="submit">Revoke</button></form>}</td></tr>)}</tbody></table>
      </div>
      <div className="card"><h2>Policies</h2>
        <p className="muted">Deny by default. A matching deny always wins. Editing also requires viewing.</p>
        <table><thead><tr><th>App</th><th>Role</th><th>Effect</th><th>Action</th><th>Scope</th><th>Field / transition</th><th>Condition</th><th /></tr></thead><tbody>
          {d.policies.map((p) => <tr key={p.id}><td>{p.app_slug ?? "(all)"}</td><td>{p.role}</td><td>{p.effect}</td><td>{p.action}</td><td>{p.scope}</td><td>{p.field ?? p.transition ?? ""}</td><td>{JSON.stringify(p.condition)}</td>
            <td><form action={removePolicy}><input type="hidden" name="id" value={p.id} /><button type="submit">Delete</button></form></td></tr>)}
        </tbody></table>
        <form action={newPolicy} className="row" style={{ flexWrap: "wrap" }}>
          <input name="app" placeholder="app slug (blank=all)" /><input name="role" placeholder="role" />
          <select name="effect" aria-label="effect"><option>allow</option><option>deny</option></select>
          <select name="action" aria-label="action">{["view", "create", "edit", "transition", "comment", "report", "export", "admin"].map((a) => <option key={a}>{a}</option>)}</select>
          <select name="scope" aria-label="scope">{["app", "record", "field", "workspace"].map((a) => <option key={a}>{a}</option>)}</select>
          <input name="field" placeholder="field (field scope)" /><input name="transition" placeholder="transition" />
          <input name="states" placeholder="states (comma)" /><label><input type="checkbox" name="own" style={{ width: "auto" }} /> own only</label>
          <button type="submit">Add policy</button>
        </form>
      </div>
      <div className="card"><h2>Audit log</h2>
        <table><tbody>{d.audit.map((a, i) => <tr key={i}><td>{new Date(a.created_at).toISOString()}</td><td>{a.email}</td><td>{a.action}</td><td>{JSON.stringify(a.detail)}</td></tr>)}</tbody></table>
      </div>
    </>
  );
}
