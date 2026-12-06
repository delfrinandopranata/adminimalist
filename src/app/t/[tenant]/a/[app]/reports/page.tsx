import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { getApp, HttpError, listExports, requestExport, runReport, withCtx } from "@/lib/service";
import { act, guard } from "@/lib/pages";
import { queryFrom } from "@/lib/query";
import { ErrorBox } from "@/components/FieldInput";

export const dynamic = "force-dynamic";
type SP = Record<string, string | string[] | undefined>;
type P = { params: Promise<{ tenant: string; app: string }>; searchParams: Promise<SP> };
export default async function Reports({ params, searchParams }: P) {
  const { tenant, app: slug } = await params;
  const sp = await searchParams;
  const query = queryFrom(sp);
  const uid = await requireUser();
  const here = `/t/${tenant}/a/${slug}/reports`;
  const d = await guard(() => withCtx(tenant, uid, async (ctx) => {
    const app = await getApp(ctx, slug);
    const canReport = ctx.policy.canAppAction("report", app.id), canExport = ctx.policy.canAppAction("export", app.id);
    if (!canReport && !canExport) throw new HttpError(403, "Forbidden");
    return { app, canExport,
      reports: canReport ? await Promise.all(app.config.reports.map((r) => runReport(ctx, app, r.name, query))) : [],
      exports: canExport ? await listExports(ctx, app) : [] };
  }));
  async function generate() {
    "use server";
    await act(here, async () => { await withCtx(tenant, await requireUser(), async (ctx) => { await requestExport(ctx, await getApp(ctx, slug), query); }); });
  }
  const cfg = d.app.config;
  return (
    <>
      <p><Link href={`/t/${tenant}/a/${slug}`}>← {d.app.name}</Link></p>
      <h1>{d.app.name} reports</h1>
      <ErrorBox error={typeof sp.error === "string" ? sp.error : undefined} />
      <form className="row" action={here}>
        <select name="state" aria-label="State" defaultValue={query.state ?? ""}><option value="">Any state</option>{cfg.workflow.states.map((s) => <option key={s}>{s}</option>)}</select>
        <button type="submit">Apply filter</button>
      </form>
      {d.reports.map((r) => (
        <div className="card" key={r.def.name}>
          <h2>{r.def.label}</h2>
          <table><thead><tr><th>{r.def.group_by}</th><th>Count</th>{r.def.sum && <th>Total {r.def.sum}</th>}</tr></thead>
            <tbody>{r.rows.map((x) => <tr key={x.group}><td>{x.group}</td><td>{x.count}</td>{r.def.sum && <td>{x.sum}</td>}</tr>)}
              {r.rows.length === 0 && <tr><td colSpan={3} className="muted">No data</td></tr>}</tbody></table>
        </div>))}
      {d.canExport && (
        <div className="card">
          <h2>Exports</h2>
          <form action={generate}><button type="submit">Generate CSV export</button></form>
          <p className="muted">Exports are generated in the background with your current permissions and expire after 24 hours.</p>
          <table><tbody>{d.exports.map((e) => (
            <tr key={e.id} data-testid="export-row"><td>{new Date(e.created_at).toISOString().slice(0, 19)}</td><td>{e.status}</td><td>{e.row_count ?? ""}</td>
              <td>{e.status === "ready" ? <a href={`/api/t/${tenant}/a/${slug}/exports/${e.id}`}>Download</a> : e.error ?? ""}</td></tr>))}</tbody></table>
        </div>)}
    </>
  );
}
