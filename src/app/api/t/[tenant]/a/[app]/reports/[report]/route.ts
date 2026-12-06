import { currentUserId } from "@/lib/auth";
import { api } from "@/lib/http";
import { queryFrom } from "@/lib/query";
import { getApp, runReport, withCtx } from "@/lib/service";

type P = { params: Promise<{ tenant: string; app: string; report: string }> };
export async function GET(req: Request, { params }: P) {
  const { tenant, app, report } = await params;
  const q = queryFrom(new URL(req.url).searchParams);
  return api(async () => withCtx(tenant, await currentUserId(), async (ctx) => runReport(ctx, await getApp(ctx, app), report, q)));
}
