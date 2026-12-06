import { requireUser } from "@/lib/auth";
import { addMember, addPolicy, deletePolicy, listAudit, listMembers, listPolicies, setRoles, withCtx } from "@/lib/service";
import { act, guard } from "@/lib/pages";
import { ErrorBox } from "@/components/FieldInput";

export const dynamic = "force-dynamic";
const roles = (s: FormDataEntryValue | null) => String(s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

export default async function Admin({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ error?: string }> }) {
  const { tenant } = await params;
  const { error } = await searchParams;
  const uid = await requireUser();
  const here = `/t/${tenant}/admin`;
  const d = await guard(() => withCtx(tenant, uid, async (ctx) => ({ members: await listMembers(ctx), policies: await listPolicies(ctx), audit: await listAudit(ctx) })));

  async function saveRoles(fd: FormData) {
    "use server";
    await act(here, async () => { await withCtx(tenant, await requireUser(), (ctx) => setRoles(ctx, String(fd.get("user")), roles(fd.get("roles")))); });
  }
  async function invite(fd: FormData) {
    "use server";
    await act(here, async () => { await withCtx(tenant, await requireUser(), (ctx) => addMember(ctx, String(fd.get("email")), roles(fd.get("roles")))); });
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
      <ErrorBox error={error} />
      <div className="card"><h2>Members</h2>
        <table><thead><tr><th>Email</th><th>Roles (comma separated)</th></tr></thead><tbody>
          {d.members.map((m) => <tr key={m.id}><td>{m.email}</td><td>
            <form className="row" action={saveRoles}><input type="hidden" name="user" value={m.id} /><input name="roles" aria-label={`roles for ${m.email}`} defaultValue={m.roles.join(", ")} /><button type="submit">Save</button></form></td></tr>)}
        </tbody></table>
        <form className="row" action={invite}><input name="email" placeholder="existing user email" /><input name="roles" placeholder="roles" /><button type="submit">Add member</button></form>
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
