import { notFound, redirect } from "next/navigation";
import { HttpError } from "./service";

/** For server components: 401 -> login, 404 -> not-found page, other HttpErrors rethrown as a message. */
export async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) redirect("/login");
    if (e instanceof HttpError && (e.status === 404 || e.status === 403)) notFound();
    throw e;
  }
}

/** For server actions: user-facing errors are shown on the page via ?error=. */
export async function act(back: string, fn: () => Promise<string | void>) {
  let to: string | void;
  try {
    to = await fn();
  } catch (e) {
    if (e instanceof HttpError) redirect(`${back}${back.includes("?") ? "&" : "?"}error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  redirect(to ?? back);
}
