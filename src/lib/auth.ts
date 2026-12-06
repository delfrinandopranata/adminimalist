import type { NextAuthOptions } from "next-auth";
import { getServerSession } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { redirect } from "next/navigation";
import { pool } from "./db";
import { log } from "./log";

// Simple per-email login throttle (per process). Put a shared limiter at the edge for multi-instance deploys.
const attempts = new Map<string, { n: number; until: number }>();
function throttled(email: string) {
  const a = attempts.get(email);
  return !!a && a.n >= 5 && a.until > Date.now();
}
function fail(email: string) {
  const a = attempts.get(email) ?? { n: 0, until: 0 };
  a.n = a.until < Date.now() ? 1 : a.n + 1;
  a.until = Date.now() + 15 * 60_000;
  attempts.set(email, a);
}

export const authOptions: NextAuthOptions = {
  session: { strategy: "jwt", maxAge: 8 * 3600 },
  pages: { signIn: "/login" },
  providers: [
    Credentials({
      credentials: { email: { type: "email" }, password: { type: "password" } },
      async authorize(creds) {
        const email = String(creds?.email ?? "").trim().toLowerCase();
        const password = String(creds?.password ?? "");
        if (!email || !password || throttled(email)) return null;
        const r = await pool().query("SELECT id, email, name, password_hash FROM users WHERE email=$1", [email]);
        const ok = r.rowCount ? await bcrypt.compare(password, r.rows[0].password_hash) : false;
        if (!ok) { fail(email); log("warn", "login failed"); return null; }
        attempts.delete(email);
        return { id: r.rows[0].id, email: r.rows[0].email, name: r.rows[0].name };
      },
    }),
  ],
  callbacks: {
    jwt({ token, user }) { if (user) token.uid = user.id; return token; },
    session({ session, token }) { (session as { uid?: string }).uid = token.uid as string; return session; },
  },
};

export async function currentUserId(): Promise<string | undefined> {
  const s = await getServerSession(authOptions);
  return (s as { uid?: string } | null)?.uid;
}
export async function requireUser(): Promise<string> {
  const id = await currentUserId();
  if (!id) redirect("/login");
  return id;
}
