import type { Query } from "./service";

/** Parses ?q=&state=&page=&pageSize=&f.<field>=value into a Query. */
export function queryFrom(sp: URLSearchParams | Record<string, string | string[] | undefined>): Query {
  const get = (k: string) => (sp instanceof URLSearchParams ? sp.get(k) : (Array.isArray(sp[k]) ? sp[k]![0] : sp[k])) ?? "";
  const keys = sp instanceof URLSearchParams ? [...sp.keys()] : Object.keys(sp);
  const filters: Record<string, string> = {};
  for (const k of keys) if (k.startsWith("f.") && get(k)) filters[k.slice(2)] = get(k);
  return { q: get("q"), state: get("state") || undefined, filters, page: Number(get("page")) || 1, pageSize: Number(get("pageSize")) || 25 };
}
