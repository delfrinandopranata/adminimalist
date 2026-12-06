import { pool } from "@/lib/db";

export const dynamic = "force-dynamic";
export async function GET() {
  try {
    await pool().query("SELECT 1");
    const q = await pool().query("SELECT count(*) FILTER (WHERE status='pending')::int AS pending, count(*) FILTER (WHERE status='dead')::int AS dead FROM jobs");
    return Response.json({ ok: true, db: "up", jobs: q.rows[0] });
  } catch {
    return Response.json({ ok: false, db: "down" }, { status: 503 });
  }
}
