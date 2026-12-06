import { randomUUID } from "node:crypto";
import { requireUser } from "@/lib/auth";
import { createRecord, getApp, HttpError, withCtx } from "@/lib/service";
import { act, guard } from "@/lib/pages";
import { ErrorBox, FieldInput, formInput } from "@/components/FieldInput";

export const dynamic = "force-dynamic";
type P = { params: Promise<{ tenant: string; app: string }>; searchParams: Promise<{ error?: string }> };
export default async function NewRecord({ params, searchParams }: P) {
  const { tenant, app: slug } = await params;
  const { error } = await searchParams;
  const uid = await requireUser();
  const base = `/t/${tenant}/a/${slug}`;
  const d = await guard(() => withCtx(tenant, uid, async (ctx) => {
    const app = await getApp(ctx, slug);
    if (!ctx.policy.canAppAction("create", app.id)) throw new HttpError(404, "Not found");
    const ref = { app_id: app.id, created_by: uid, state: app.config.workflow.initial };
    return { app, fields: app.config.fields.filter((f) => ctx.policy.canEditField(ref, f.name)) };
  }));
  async function save(fd: FormData) {
    "use server";
    const user = await requireUser();
    await act(`${base}/new`, () => withCtx(tenant, user, async (ctx) => {
      const app = await getApp(ctx, slug);
      const v = await createRecord(ctx, app, formInput(fd, d.fields.map((f) => f.name)), String(fd.get("_idem") ?? "") || undefined);
      return `${base}/r/${v.id}`;
    }));
  }
  return (
    <>
      <h1>New {d.app.name}</h1>
      <ErrorBox error={error} />
      <p className="muted">Form version {d.app.version}</p>
      <form className="card" action={save}>
        {/* one key per rendered form: double-submits and retries create a single record */}
        <input type="hidden" name="_idem" value={randomUUID()} />
        {d.fields.map((f) => <FieldInput key={f.name} f={f} />)}
        <button type="submit">Create</button>
      </form>
    </>
  );
}
