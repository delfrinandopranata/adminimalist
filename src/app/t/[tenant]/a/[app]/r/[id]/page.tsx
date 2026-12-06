import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { addComment, getApp, getRecord, listComments, transition, updateRecord, withCtx, workflowHistory } from "@/lib/service";
import { act, guard } from "@/lib/pages";
import { ErrorBox, FieldInput, formInput } from "@/components/FieldInput";

async function run(here: string, tenant: string, fn: Parameters<typeof withCtx>[2]) {
  await act(here, async () => { await withCtx(tenant, await requireUser(), fn); });
}

export const dynamic = "force-dynamic";
type P = { params: Promise<{ tenant: string; app: string; id: string }>; searchParams: Promise<{ error?: string }> };
export default async function RecordPage({ params, searchParams }: P) {
  const { tenant, app: slug, id } = await params;
  const { error } = await searchParams;
  const uid = await requireUser();
  const here = `/t/${tenant}/a/${slug}/r/${id}`;
  const d = await guard(() => withCtx(tenant, uid, async (ctx) => {
    const app = await getApp(ctx, slug);
    return { app, rec: await getRecord(ctx, app, id), comments: await listComments(ctx, app, id), history: await workflowHistory(ctx, app, id) };
  }));
  const { rec, app } = d;
  const editable = rec.can.editable;

  async function save(fd: FormData) {
    "use server";
    await run(here, tenant, async (ctx) => { const a = await getApp(ctx, slug); await updateRecord(ctx, a, id, formInput(fd, editable), Number(fd.get("_version"))); });
  }
  async function move(fd: FormData) {
    "use server";
    await run(here, tenant, async (ctx) => { const a = await getApp(ctx, slug); await transition(ctx, a, id, String(fd.get("transition")), String(fd.get("_state"))); });
  }
  async function comment(fd: FormData) {
    "use server";
    await run(here, tenant, async (ctx) => { const a = await getApp(ctx, slug); await addComment(ctx, a, id, String(fd.get("body") ?? "")); });
  }
  const title = String(rec.data[app.config.title_field] ?? app.name);
  return (
    <>
      <p><Link href={`/t/${tenant}/a/${slug}`}>← {app.name}</Link></p>
      <h1>{title} <span className="badge" data-testid="state">{rec.state}</span></h1>
      <ErrorBox error={error} />
      <div className="card">
        <table><tbody>
          {rec.fields.map((f) => <tr key={f.name}><th style={{ width: 240 }}>{f.label}</th><td data-testid={`v-${f.name}`}>{String(rec.data[f.name] ?? "")}</td></tr>)}
        </tbody></table>
        {rec.can.transitions.length > 0 && (
          <form action={move}>
            <input type="hidden" name="_state" value={rec.state} />
            {rec.can.transitions.map((t) => <button key={t.name} type="submit" name="transition" value={t.name}>{t.label}</button>)}
          </form>)}
      </div>
      {rec.can.edit && (
        <form className="card" action={save}>
          <h2>Edit</h2>
          <input type="hidden" name="_version" value={rec.version} />
          {rec.fields.filter((f) => rec.can.editable.includes(f.name)).map((f) => <FieldInput key={f.name} f={f} value={rec.data[f.name]} />)}
          <button type="submit">Save</button>
        </form>)}
      <div className="card">
        <h2>History</h2>
        <table><tbody>{d.history.map((h, i) => <tr key={i}><td>{new Date(h.created_at).toISOString().replace("T", " ").slice(0, 19)}</td><td>{h.actor}</td><td>{h.transition}</td><td>{h.from_state ?? "—"} → {h.to_state}</td></tr>)}</tbody></table>
        <p className="muted">Form version {rec.form_version}</p>
      </div>
      <div className="card">
        <h2>Comments</h2>
        {d.comments.map((c) => <p key={c.id}><strong>{c.author}</strong>: {c.body}</p>)}
        {d.comments.length === 0 && <p className="muted">No comments yet.</p>}
        {rec.can.comment && (
          <form action={comment}>
            <label htmlFor="body">Add comment</label><textarea id="body" name="body" rows={2} />
            <button type="submit">Comment</button>
          </form>)}
      </div>
    </>
  );
}
