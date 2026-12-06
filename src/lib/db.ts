import pg from "pg";

declare global { var __admPool: pg.Pool | undefined }

export function pool(): pg.Pool {
  if (!globalThis.__admPool) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
    globalThis.__admPool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.DB_POOL_MAX ?? 10) });
  }
  return globalThis.__admPool;
}

/** Runs fn in a transaction scoped to one tenant; RLS hides every other tenant's rows. */
export async function withTenant<T>(tenantId: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool().connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
