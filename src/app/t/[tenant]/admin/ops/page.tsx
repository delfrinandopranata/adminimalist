import { requireUser } from "@/lib/auth";
import { opsOverview, retryJob, withCtx } from "@/lib/service";
import { act, guard } from "@/lib/pages";
import { ErrorBox } from "@/components/FieldInput";

export const dynamic = "force-dynamic";
const ts = (d: Date | null) => (d ? new Date(d).toISOString().replace("T", " ").slice(0, 19) : "");
export default async function Ops({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ error?: string }> }) {
  const { tenant } = await params;
  const { error } = await searchParams;
  const uid = await requireUser();
  const here = `/t/${tenant}/admin/ops`;
  const d = await guard(() => withCtx(tenant, uid, opsOverview));
  async function retry(fd: FormData) {
    "use server";
    await act(here, async () => { await withCtx(tenant, await requireUser(), (ctx) => retryJob(ctx, String(fd.get("id")))); });
  }
  return (
    <>
      <h1>Operations</h1>
      <ErrorBox error={error} />
      <div className="card"><h2>Failed, retrying, or stuck jobs</h2>
        <table><thead><tr><th>Job</th><th>Kind</th><th>Status</th><th>Attempts</th><th>Last error</th><th /></tr></thead><tbody>
          {d.jobs.map((j) => <tr key={j.id} data-testid="job-row"><td>{j.id}</td><td>{j.kind}</td><td>{j.status}</td><td>{j.attempts}</td><td>{j.last_error}</td>
            <td><form action={retry}><input type="hidden" name="id" value={j.id} /><button type="submit">Retry</button></form></td></tr>)}
          {d.jobs.length === 0 && <tr><td colSpan={6} className="muted">No failed or stuck jobs.</td></tr>}
        </tbody></table></div>
      <div className="card"><h2>Delivery history</h2>
        <table><thead><tr><th>Time</th><th>Recipient</th><th>Channel</th><th>Status</th><th>Template v</th></tr></thead><tbody>
          {d.deliveries.map((x, i) => <tr key={i}><td>{ts(x.created_at)}</td><td>{x.email}</td><td>{x.channel}</td><td>{x.status}</td><td>{x.template_version}</td></tr>)}
        </tbody></table></div>
      <div className="card"><h2>Exports</h2>
        <table><thead><tr><th>Time</th><th>Requested by</th><th>Status</th><th>Rows</th><th>Expires</th><th>Error</th></tr></thead><tbody>
          {d.exports.map((x) => <tr key={x.id}><td>{ts(x.created_at)}</td><td>{x.email}</td><td>{x.status}</td><td>{x.row_count}</td><td>{ts(x.expires_at)}</td><td>{x.error}</td></tr>)}
        </tbody></table></div>
    </>
  );
}
