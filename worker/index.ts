import pg from "pg";
import { expireExports, processOne } from "./jobs";
import { log } from "../src/lib/log";

// Separate worker process: claims jobs with SKIP LOCKED so multiple workers are safe.
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

async function main() {
  log("info", "worker started");
  let lastSweep = 0;
  while (!stopping) {
    if (Date.now() - lastSweep > 60_000) {
      lastSweep = Date.now();
      await expireExports(pool).catch((e) => log("error", "retention sweep failed", { error: String(e?.message ?? e) }));
    }
    const did = await processOne(pool).catch((e) => { log("error", "worker loop error", { error: String(e?.message ?? e) }); return false; });
    if (!did) await new Promise((r) => setTimeout(r, Number(process.env.WORKER_POLL_MS ?? 500)));
  }
  await pool.end();
  log("info", "worker stopped");
}
main();
