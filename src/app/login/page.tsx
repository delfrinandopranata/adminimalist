"use client";
import { signIn } from "next-auth/react";
import { useState } from "react";
import { useRouter } from "next/navigation";

export default function Login() {
  const [error, setError] = useState("");
  const router = useRouter();
  return (
    <main style={{ maxWidth: 380 }}>
      <h1>Adminimalist</h1>
      <form className="card" onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const r = await signIn("credentials", { email: f.get("email"), password: f.get("password"), redirect: false });
        if (r?.ok) { router.push("/"); router.refresh(); } else setError("Invalid email or password");
      }}>
        {error && <div className="error" role="alert">{error}</div>}
        <label htmlFor="email">Email</label><input id="email" name="email" type="email" required />
        <label htmlFor="password">Password</label><input id="password" name="password" type="password" required />
        <button type="submit">Sign in</button>
      </form>
    </main>
  );
}
