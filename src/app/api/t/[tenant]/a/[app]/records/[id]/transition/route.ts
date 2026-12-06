import { currentUserId } from "@/lib/auth";
import { api } from "@/lib/http";
import { getApp, transition, withCtx } from "@/lib/service";

type P = { params: Promise<{ tenant: string; app: string; id: string }> };
/** POST {transition, expected_state?} — expected_state makes client retries idempotent. */
export async function POST(req: Request, { params }: P) {
  const { tenant, app, id } = await params;
  return api(async () => {
    const body = await req.json().catch(() => ({}));
    return withCtx(tenant, await currentUserId(), async (ctx) =>
      transition(ctx, await getApp(ctx, app), id, String(body?.transition ?? ""), body?.expected_state ? String(body.expected_state) : undefined));
  });
}
