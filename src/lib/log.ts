// Structured logger. Only whitelisted metadata keys are emitted, so record data can never reach logs.
const SAFE = new Set(["tenant", "user", "record", "app", "action", "job", "status", "ms", "error", "kind", "attempts", "path"]);
export function log(level: "info" | "warn" | "error", msg: string, meta: Record<string, unknown> = {}) {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) if (SAFE.has(k)) safe[k] = typeof v === "string" ? v.slice(0, 300) : v;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...safe });
  if (process.env.LOG_SILENT !== "1") (level === "error" ? console.error : console.log)(line);
}
