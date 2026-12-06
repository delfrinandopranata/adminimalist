import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { tenantsForUser } from "@/lib/service";

export const dynamic = "force-dynamic";
export default async function Home() {
  const uid = await requireUser();
  const ts = await tenantsForUser(uid);
  if (ts.length === 1) redirect(`/t/${ts[0].slug}`);
  return <main><h1>Your workspaces</h1>{ts.length === 0 && <p>You are not a member of any workspace.</p>}
    <ul>{ts.map((t) => <li key={t.slug}><a href={`/t/${t.slug}`}>{t.name}</a></li>)}</ul></main>;
}
