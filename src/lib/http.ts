import { NextResponse } from "next/server";
import { HttpError } from "./service";
import { log } from "./log";

/** Maps service errors to JSON responses without leaking internals. */
export async function api(fn: () => Promise<unknown>): Promise<Response> {
  try {
    const out = await fn();
    return out instanceof Response ? out : NextResponse.json(out);
  } catch (e) {
    if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
    log("error", "unhandled api error", { error: String((e as Error)?.message ?? e) });
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
