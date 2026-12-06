import { currentUserId } from "@/lib/auth";
import { api } from "@/lib/http";
import { queryFrom } from "@/lib/query";
import { bulkTransition, createRecord, getApp, listRecords, withCtx } from "@/lib/service";

type P = { params: Promise<{ tenant: string; app: string }> };
/** GET ?q=&state=&f.<field>=&page=&pageSize= — permissions applied before filter/search/count/paging. */
export async function GET(req: Request, { params }: P) {
  const { tenant, app } = await params;
  const q = queryFrom(new URL(req.url).searchParams);
  return api(async () => withCtx(tenant, await currentUserId(), async (ctx) => {
    const r = await listRecords(ctx, await getApp(ctx, app), q);
    return { ...r, items: r.items.map((v) => ({ ...v, fields: undefined })) };
  }));
}
/** POST {data, idempotency_key} creates; POST {bulk: {ids, transition}} runs a bulk transition. */
export async function POST(req: Request, { params }: P) {
  const { tenant, app } = await params;
  return api(async () => {
    const body = await req.json().catch(() => ({}));
    const key = req.headers.get("idempotency-key") ?? body?.idempotency_key;
    return withCtx(tenant, await currentUserId(), async (ctx) => {
      const a = await getApp(ctx, app);
      if (body?.bulk) return { results: await bulkTransition(ctx, a, Array.isArray(body.bulk.ids) ? body.bulk.ids.map(String) : [], String(body.bulk.transition ?? "")) };
      return createRecord(ctx, a, body?.data ?? {}, key ?? undefined);
    });
  });
}
