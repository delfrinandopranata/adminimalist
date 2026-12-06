// Liveness: the web process is up. Does not touch dependencies (avoid restart storms on DB blips).
export const dynamic = "force-dynamic";
export function GET() {
  return Response.json({ ok: true, service: "web", commit: process.env.GIT_SHA ?? "unknown" });
}
