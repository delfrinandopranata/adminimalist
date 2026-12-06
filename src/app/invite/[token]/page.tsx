import { redirect } from "next/navigation";
import { acceptInvitation, HttpError } from "@/lib/service";
import { ErrorBox } from "@/components/FieldInput";

export const dynamic = "force-dynamic";
export default async function Invite({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ error?: string }> }) {
  const { token } = await params;
  const { error } = await searchParams;
  async function accept(fd: FormData) {
    "use server";
    try { await acceptInvitation(token, String(fd.get("name") ?? ""), String(fd.get("password") ?? "")); }
    catch (e) { if (e instanceof HttpError) redirect(`/invite/${token}?error=${encodeURIComponent(e.message)}`); throw e; }
    redirect("/login?joined=1");
  }
  return (
    <main style={{ maxWidth: 420 }}>
      <h1>Accept invitation</h1>
      <ErrorBox error={error} />
      <form className="card" action={accept}>
        <label htmlFor="name">Your name</label><input id="name" name="name" />
        <label htmlFor="password">Password (new account: at least 10 characters; existing account: your password)</label>
        <input id="password" name="password" type="password" required />
        <button type="submit">Join workspace</button>
      </form>
    </main>
  );
}
