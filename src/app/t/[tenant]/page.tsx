import { requireUser } from "@/lib/auth";
import { listApps, withCtx } from "@/lib/service";
import { guard } from "@/lib/pages";

export const dynamic = "force-dynamic";
export default async function Apps({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await params;
  const uid = await requireUser();
  const apps = await guard(() => withCtx(tenant, uid, listApps));
  return <><h1>Apps</h1>{apps.length === 0 && <p className="muted">No apps are shared with you.</p>}
    <ul>{apps.map((a) => <li key={a.slug}><a href={`/t/${tenant}/a/${a.slug}`}>{a.name}</a></li>)}</ul></>;
}
