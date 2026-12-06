import { requireUser } from "@/lib/auth";
import { getApp, runReport, withCtx } from "@/lib/service";
import { guard } from "@/lib/pages";

export const dynamic = "force-dynamic";
type P = { params: Promise<{ tenant: string; app: string }> };
export default async function Reports({ params }: P) {
  const { tenant, app: slug } = await params;
  const uid = await requireUser();
  const d = await guard(() => withCtx(tenant, uid, async (ctx) => {
    const app = await getApp(ctx, slug);
    return { app, reports: await Promise.all(app.config.reports.map((r) => runReport(ctx, app, r.name))) };
  }));
  return (
    <>
      <p><a href={`/t/${tenant}/a/${slug}`}>← {d.app.name}</a></p>
      <h1>{d.app.name} reports</h1>
      {d.reports.map((r) => (
        <div className="card" key={r.def.name}>
          <h2>{r.def.label}</h2>
          <table><thead><tr><th>{r.def.group_by}</th><th>Count</th>{r.def.sum && <th>Total {r.def.sum}</th>}</tr></thead>
            <tbody>{r.rows.map((x) => <tr key={x.group}><td>{x.group}</td><td>{x.count}</td>{r.def.sum && <td>{x.sum}</td>}</tr>)}</tbody></table>
        </div>))}
    </>
  );
}
