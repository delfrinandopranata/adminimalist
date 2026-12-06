import { currentUserId } from "@/lib/auth";
import { api } from "@/lib/http";
import { getApp, getRecord, updateRecord, withCtx } from "@/lib/service";

type P = { params: Promise<{ tenant: string; app: string; id: string }> };
export async function GET(_req: Request, { params }: P) {
  const { tenant, app, id } = await params;
  return api(async () => withCtx(tenant, await currentUserId(), async (ctx) => getRecord(ctx, await getApp(ctx, app), id)));
}
export async function PATCH(req: Request, { params }: P) {
  const { tenant, app, id } = await params;
  return api(async () => {
    const body = await req.json().catch(() => ({}));
    return withCtx(tenant, await currentUserId(), async (ctx) => updateRecord(ctx, await getApp(ctx, app), id, body?.data ?? {}, body?.version));
  });
}
