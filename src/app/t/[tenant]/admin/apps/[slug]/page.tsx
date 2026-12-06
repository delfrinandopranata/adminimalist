import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { getDraft, previewDraft, publish, saveDraft, withCtx } from "@/lib/service";
import { act, guard } from "@/lib/pages";
import { ErrorBox, FieldInput } from "@/components/FieldInput";

export const dynamic = "force-dynamic";
type P = { params: Promise<{ tenant: string; slug: string }>; searchParams: Promise<{ error?: string; published?: string }> };
export default async function AppEditor({ params, searchParams }: P) {
  const { tenant, slug } = await params;
  const { error, published } = await searchParams;
  const uid = await requireUser();
  const here = `/t/${tenant}/admin/apps/${slug}`;
  const d = await guard(() => withCtx(tenant, uid, async (ctx) => ({ draft: await getDraft(ctx, slug), preview: await previewDraft(ctx, slug) })));
  async function save(fd: FormData) {
    "use server";
    await act(here, async () => { await withCtx(tenant, await requireUser(), (ctx) => saveDraft(ctx, slug, String(fd.get("definition") ?? ""))); });
  }
  async function doPublish() {
    "use server";
    await act(here, async () => {
      const v = await withCtx(tenant, await requireUser(), (ctx) => publish(ctx, slug));
      return `${here}?published=${v}`;
    });
  }
  return (
    <>
      <p><Link href={`/t/${tenant}/admin/apps`}>← Apps</Link></p>
      <h1>{d.draft.name}</h1>
      <ErrorBox error={error} />
      {published && <div className="card" role="status">Published version {published}. New submissions use it; existing records keep their original version.</div>}
      <p>Published version: <strong data-testid="published-version">{d.draft.published_version ?? "none"}</strong>.
        Versions: {d.draft.versions.map((v: { version: number }) => v.version).join(", ") || "none"}</p>
      <div className="row" style={{ alignItems: "start" }}>
        <form className="card" action={save} style={{ flex: 1 }}>
          <h2>Draft definition</h2>
          <textarea name="definition" aria-label="definition" rows={28} defaultValue={JSON.stringify(d.draft.config, null, 2)} style={{ fontFamily: "monospace", fontSize: 12 }} />
          <button type="submit">Save draft</button>
        </form>
        <div className="card" style={{ flex: 1 }}>
          <h2>Preview</h2>
          <fieldset disabled>{d.preview.fields.map((f) => <FieldInput key={f.name} f={f} />)}</fieldset>
          <p className="muted">Workflow: {d.preview.workflow.transitions.map((t) => `${t.from.join("/")} →${t.label}→ ${t.to}`).join("; ")}</p>
          <p className="muted">Notification: {d.preview.notification_template}</p>
          <form action={doPublish}><button type="submit">Publish draft</button></form>
        </div>
      </div>
    </>
  );
}
