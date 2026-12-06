import { currentUserId } from "@/lib/auth";
import { api } from "@/lib/http";
import { exportCsv, getApp, withCtx } from "@/lib/service";

type P = { params: Promise<{ tenant: string; app: string }> };
export async function GET(_req: Request, { params }: P) {
  const { tenant, app } = await params;
  return api(async () => {
    const csv = await withCtx(tenant, await currentUserId(), async (ctx) => exportCsv(ctx, await getApp(ctx, app)));
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${app}.csv"`, "cache-control": "no-store" } });
  });
}
