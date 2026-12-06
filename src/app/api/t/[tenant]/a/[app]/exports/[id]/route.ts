import { currentUserId } from "@/lib/auth";
import { api } from "@/lib/http";
import { downloadExport, getApp, withCtx } from "@/lib/service";

type P = { params: Promise<{ tenant: string; app: string; id: string }> };
export async function GET(_req: Request, { params }: P) {
  const { tenant, app, id } = await params;
  return api(async () => {
    const csv = await withCtx(tenant, await currentUserId(), async (ctx) => downloadExport(ctx, await getApp(ctx, app), id));
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${app}-${id.slice(0, 8)}.csv"`, "cache-control": "no-store" } });
  });
}
