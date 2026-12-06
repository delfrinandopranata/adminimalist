import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { getApp, HttpError, listRecords, withCtx } from "@/lib/service";
import { guard } from "@/lib/pages";
import { queryFrom } from "@/lib/query";
import { ErrorBox } from "@/components/FieldInput";

export const dynamic = "force-dynamic";
type SP = Record<string, string | string[] | undefined>;
type P = { params: Promise<{ tenant: string; app: string }>; searchParams: Promise<SP> };
export default async function AppHome({ params, searchParams }: P) {
  const { tenant, app: slug } = await params;
  const sp = await searchParams;
  const query = queryFrom(sp);
  const uid = await requireUser();
  const d = await guard(() => withCtx(tenant, uid, async (ctx) => {
    const app = await getApp(ctx, slug);
    let res, error: string | undefined;
    try { res = await listRecords(ctx, app, query); }
    catch (e) { if (!(e instanceof HttpError) || e.status !== 400) throw e; error = e.message; res = await listRecords(ctx, app, {}); }
    return { app, res, error,
      can: { create: ctx.policy.canAppAction("create", app.id), report: ctx.policy.canAppAction("report", app.id) || ctx.policy.canAppAction("export", app.id) } };
  }));
  const cfg = d.app.config;
  const cols = cfg.list_fields.map((n) => cfg.fields.find((f) => f.name === n)!).filter(Boolean);
  const filterable = cfg.fields.filter((f) => f.type === "select");
  const base = `/t/${tenant}/a/${slug}`;
  const pageHref = (p: number) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (typeof v === "string" && k !== "page") u.set(k, v);
    u.set("page", String(p));
    return `${base}?${u}`;
  };
  return (
    <>
      <h1>{d.app.name}</h1>
      <ErrorBox error={d.error} />
      <div className="row">
        <form className="row" action={base} style={{ flex: 1 }}>
          <input name="q" defaultValue={query.q} placeholder="Search" aria-label="Search" />
          <select name="state" aria-label="State" defaultValue={query.state ?? ""}><option value="">Any state</option>{cfg.workflow.states.map((s) => <option key={s}>{s}</option>)}</select>
          {filterable.map((f) => (
            <select key={f.name} name={`f.${f.name}`} aria-label={f.label} defaultValue={query.filters?.[f.name] ?? ""}>
              <option value="">Any {f.label.toLowerCase()}</option>{f.options?.map((o) => <option key={o}>{o}</option>)}
            </select>))}
          <button type="submit">Search</button>
        </form>
        {d.can.create && <Link href={`${base}/new`}>New {d.app.name}</Link>}
        {d.can.report && <Link href={`${base}/reports`}>Reports &amp; exports</Link>}
      </div>
      <p className="muted" data-testid="total">{d.res.total} record(s)</p>
      <table>
        <thead><tr>{cols.map((c) => <th key={c.name}>{c.label}</th>)}<th>State</th></tr></thead>
        <tbody>
          {d.res.items.map((r) => (
            <tr key={r.id}>
              {cols.map((c, i) => <td key={c.name}>{i === 0 ? <Link href={`${base}/r/${r.id}`}>{String(r.data[c.name] ?? "(untitled)")}</Link> : c.name in r.data ? String(r.data[c.name] ?? "") : "—"}</td>)}
              <td><span className="badge">{r.state}</span></td>
            </tr>))}
          {d.res.items.length === 0 && <tr><td colSpan={cols.length + 1} className="muted">No records{d.can.create ? " yet — create the first one." : "."}</td></tr>}
        </tbody>
      </table>
      {d.res.pages > 1 && (
        <p>Page {d.res.page} of {d.res.pages}{" "}
          {d.res.page > 1 && <Link href={pageHref(d.res.page - 1)}>Previous</Link>}{" "}
          {d.res.page < d.res.pages && <Link href={pageHref(d.res.page + 1)}>Next</Link>}</p>)}
    </>
  );
}
