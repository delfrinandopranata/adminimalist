import { currentUserId } from "@/lib/auth";
import { api } from "@/lib/http";
import { createRecord, getApp, listRecords, withCtx } from "@/lib/service";

type P = { params: Promise<{ tenant: string; app: string }> };
export async function GET(req: Request, { params }: P) {
  const { tenant, app } = await params;
  const q = new URL(req.url).searchParams.get("q") ?? "";
  return api(async () => withCtx(tenant, await currentUserId(), async (ctx) =>
    ({ records: (await listRecords(ctx, await getApp(ctx, app), q)).map((v) => ({ ...v, fields: undefined })) })));
}
export async function POST(req: Request, { params }: P) {
  const { tenant, app } = await params;
  return api(async () => {
    const body = await req.json().catch(() => ({}));
    return withCtx(tenant, await currentUserId(), async (ctx) => createRecord(ctx, await getApp(ctx, app), body?.data ?? {}));
  });
}
