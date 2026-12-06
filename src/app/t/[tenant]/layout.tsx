import type { ReactNode } from "react";
import { requireUser } from "@/lib/auth";
import { withCtx } from "@/lib/service";
import { guard } from "@/lib/pages";

export default async function TenantLayout({ children, params }: { children: ReactNode; params: Promise<{ tenant: string }> }) {
  const { tenant } = await params;
  const uid = await requireUser();
  const info = await guard(() => withCtx(tenant, uid, async (ctx) => ({ name: ctx.tenantName, admin: ctx.policy.isAdmin() })));
  return (
    <>
      <header>
        <strong><a href={`/t/${tenant}`}>{info.name}</a></strong>
        <a href={`/t/${tenant}/notifications`}>Notifications</a>
        {info.admin && <a href={`/t/${tenant}/admin`}>Admin</a>}
        <span style={{ flex: 1 }} />
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- API route, full navigation intended */}
        <a href="/api/auth/signout">Sign out</a>
      </header>
      <main>{children}</main>
    </>
  );
}
