"use client";

import { useState } from "react";
import { APP_NAME } from "@/components/game";

const ERRORS: Record<string, string> = {
  link: "That sign-in link is invalid or expired.",
  sso: "Single sign-on failed. Try again, or check the server log.",
  role: "Your account isn't allowed to host games here. Ask an admin for access.",
};

export default function LoginForm({
  next,
  intro,
  startWithSignup,
  allowSignup,
  firstRun,
  error,
  sso,
  localAuth,
}: {
  next: string;
  intro: string;
  startWithSignup: boolean;
  allowSignup: boolean;
  firstRun: boolean;
  error: string | null;
  sso: { label: string } | null;
  localAuth: boolean;
}) {
  const [mode, setMode] = useState<"login" | "signup" | "magic">(firstRun || (startWithSignup && !error) ? "signup" : "login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(error ? (ERRORS[error] ?? null) : null);
  const [devLink, setDevLink] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const url = mode === "login" ? "/api/auth/login" : mode === "signup" ? "/api/auth/signup" : "/api/auth/magic";
    const body = mode === "magic" ? { email, next } : mode === "signup" ? { email, password, name } : { email, password };
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setMsg(data.error ?? "That did not work. Check your connection and try again.");
    if (mode === "magic") {
      setMsg(data.sent ? "Check your email for a sign-in link." : "Email isn't configured on this server — the sign-in link was printed to the server log.");
      if (data.devLink) setDevLink(data.devLink);
      return;
    }
    window.location.href = next;
  }

  return (
    <div className="card w-full max-w-sm">
      <div className="mb-4 text-center">
        <div className="text-4xl">🐷</div>
        <h1 className="cat-text text-3xl">{APP_NAME}</h1>
        <p className="text-sm text-white/60">{firstRun ? "Create the first (admin) account" : intro}</p>
      </div>
      {sso && (
        <>
          <a href={`/api/auth/oidc/login?next=${encodeURIComponent(next)}`} className="btn-primary w-full py-3 text-lg">
            🔐 Sign in with {sso.label}
          </a>
          {localAuth && <div className="my-4 text-center text-xs uppercase tracking-widest text-white/50">or</div>}
          {!localAuth && msg && <div className="mt-3 rounded-lg bg-white/10 p-2 text-sm">{msg}</div>}
        </>
      )}
      {localAuth && (
      <>
      <form onSubmit={submit} className="flex flex-col gap-3">
        {mode === "signup" && <input className="input" placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />}
        <input className="input" type="email" required placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        {mode !== "magic" && (
          <input className="input" type="password" required minLength={mode === "signup" ? 8 : 1} placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "signup" ? "new-password" : "current-password"} />
        )}
        {msg && <div className="rounded-lg bg-white/10 p-2 text-sm">{msg}</div>}
        {devLink && <a className="break-all text-sm text-gold underline" href={devLink}>Dev: open sign-in link</a>}
        <button className="btn-primary py-3" disabled={busy}>
          {busy ? "…" : mode === "login" ? "Sign in" : mode === "signup" ? "Create account" : "Email me a sign-in link"}
        </button>
      </form>
      <div className="mt-4 flex flex-col items-center text-sm text-white/60">
        {mode !== "magic" && <button type="button" className="min-h-11 underline sm:min-h-0 sm:py-1" onClick={() => setMode("magic")}>{mode === "signup" ? "Get a sign-in link by email instead" : "Forgot your password? Get a sign-in link"}</button>}
        {mode !== "login" && !firstRun && <button type="button" className="min-h-11 underline sm:min-h-0 sm:py-1" onClick={() => setMode("login")}>Sign in with password</button>}
        {mode !== "signup" && allowSignup && <button type="button" className="min-h-11 underline sm:min-h-0 sm:py-1" onClick={() => setMode("signup")}>Create an account</button>}
      </div>
      </>
      )}
    </div>
  );
}
