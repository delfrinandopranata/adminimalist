import { requireUser } from "@/lib/auth";
import { listNotifications, withCtx } from "@/lib/service";
import { guard } from "@/lib/pages";

export const dynamic = "force-dynamic";
export default async function Notifications({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await params;
  const uid = await requireUser();
  const items = await guard(() => withCtx(tenant, uid, listNotifications));
  return <><h1>Notifications</h1>{items.length === 0 && <p className="muted">Nothing yet.</p>}
    {items.map((n) => <div className="card notification" key={n.id}><strong>{n.subject}</strong><p>{n.body}</p></div>)}</>;
}
