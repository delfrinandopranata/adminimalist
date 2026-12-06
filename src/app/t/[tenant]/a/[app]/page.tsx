import { requireUser } from "@/lib/auth";
import { getApp, listRecords, withCtx } from "@/lib/service";
import { guard } from "@/lib/pages";

export const dynamic = "force-dynamic";
type P = { params: Promise<{ tenant: string; app: string }>; searchParams: Promise<{ q?: string }> };
export default async function AppHome({ params, searchParams }: P) {
  const { tenant, app: slug } = await params;
  const { q = "" } = await searchParams;
  const uid = await requireUser();
  const d = await guard(() => withCtx(tenant, uid, async (ctx) => {
    const app = await getApp(ctx, slug);
    return { app, rows: await listRecords(ctx, app, q),
      can: { create: ctx.policy.canAppAction("create", app.id), report: ctx.policy.canAppAction("report", app.id), export: ctx.policy.canAppAction("export", app.id) } };
  }));
  const cols = d.app.config.list_fields.map((n) => d.app.config.fields.find((f) => f.name === n)!).filter(Boolean);
  const base = `/t/${tenant}/a/${slug}`;
  return (
    <>
      <h1>{d.app.name}</h1>
      <div className="row">
        <form className="row" action={base} style={{ flex: 1 }}>
          <input name="q" defaultValue={q} placeholder="Search" aria-label="Search" />
          <button type="submit">Search</button>
        </form>
        {d.can.create && <a href={`${base}/new`}>New {d.app.name}</a>}
        {d.can.report && <a href={`${base}/reports`}>Reports</a>}
        {d.can.export && <a href={`/api/t/${tenant}/a/${slug}/export`}>Export CSV</a>}
      </div>
      <table style={{ marginTop: 12 }}>
        <thead><tr>{cols.map((c) => <th key={c.name}>{c.label}</th>)}<th>State</th></tr></thead>
        <tbody>
          {d.rows.map((r) => (
            <tr key={r.id}>
              {cols.map((c, i) => <td key={c.name}>{i === 0 ? <a href={`${base}/r/${r.id}`}>{String(r.data[c.name] ?? "(untitled)")}</a> : c.name in r.data ? String(r.data[c.name] ?? "") : "—"}</td>)}
              <td><span className="badge">{r.state}</span></td>
            </tr>))}
          {d.rows.length === 0 && <tr><td colSpan={cols.length + 1} className="muted">No records</td></tr>}
        </tbody>
      </table>
    </>
  );
}
