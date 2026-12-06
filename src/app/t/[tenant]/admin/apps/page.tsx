import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { createApp, listAllApps, withCtx } from "@/lib/service";
import { act, guard } from "@/lib/pages";
import { ErrorBox } from "@/components/FieldInput";

export const dynamic = "force-dynamic";
const STARTER = JSON.stringify({
  fields: [{ name: "title", label: "Title", type: "text", required: true }],
  list_fields: ["title"], title_field: "title",
  workflow: { initial: "draft", states: ["draft", "submitted", "approved", "rejected"], transitions: [
    { name: "submit", label: "Submit", from: ["draft"], to: "submitted", notify_roles: ["manager"] },
    { name: "approve", label: "Approve", from: ["submitted"], to: "approved", notify_roles: [] },
    { name: "reject", label: "Reject", from: ["submitted"], to: "rejected", notify_roles: [] }] },
  reports: [{ name: "by_state", label: "By state", group_by: "state" }],
  notification_template: "{{title}} is now {{state}}",
}, null, 2);

export default async function AppsAdmin({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ error?: string }> }) {
  const { tenant } = await params;
  const { error } = await searchParams;
  const uid = await requireUser();
  const here = `/t/${tenant}/admin/apps`;
  const apps = await guard(() => withCtx(tenant, uid, listAllApps));
  async function create(fd: FormData) {
    "use server";
    await act(here, async () => {
      const slug = String(fd.get("slug") ?? "");
      await withCtx(tenant, await requireUser(), (ctx) => createApp(ctx, slug, String(fd.get("name") ?? ""), String(fd.get("definition") ?? "")));
      return `${here}/${slug}`;
    });
  }
  return (
    <>
      <h1>Apps &amp; forms</h1>
      <ErrorBox error={error} />
      <table><thead><tr><th>App</th><th>Published version</th></tr></thead><tbody>
        {apps.map((a) => <tr key={a.id}><td><Link href={`${here}/${a.slug}`}>{a.name}</Link></td><td>{a.published_version ?? "unpublished draft"}</td></tr>)}
      </tbody></table>
      <form className="card" action={create}>
        <h2>New app</h2>
        <label htmlFor="slug">Slug</label><input id="slug" name="slug" />
        <label htmlFor="name">Name</label><input id="name" name="name" />
        <label htmlFor="definition">Definition (form fields, workflow, reports, notification template)</label>
        <textarea id="definition" name="definition" rows={14} defaultValue={STARTER} style={{ fontFamily: "monospace" }} />
        <button type="submit">Create draft</button>
      </form>
    </>
  );
}
