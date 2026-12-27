"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { PasswordRule } from "@/server/account";
import { call } from "./actions";

type Note = { ok: boolean; text: string } | null;

function NoteLine({ note }: { note: Note }) {
  return (
    <p role="status" className={`text-sm empty:hidden ${note?.ok ? "text-green-300" : "text-red-300"}`}>{note?.text}</p>
  );
}

/** One change to the account at a time, each with its own answer next to its button. */
function useChange() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  async function send(body: unknown, done: string): Promise<boolean> {
    setBusy(true);
    setNote(null);
    const r = await call("/api/me", "PATCH", body).catch(() => null);
    setBusy(false);
    setNote(r?.ok ? { ok: true, text: done } : { ok: false, text: typeof r?.data.error === "string" ? r.data.error : "Couldn't save. Try again." });
    if (r?.ok) router.refresh();
    return !!r?.ok;
  }
  return { busy, note, setNote, send };
}

export function AccountForms({ name, email, passwordRule, hasPassword, hasDefaults }: { name: string; email: string; passwordRule: PasswordRule; hasPassword: boolean; hasDefaults: boolean }) {
  return (
    <>
      <NameForm name={name} />
      {passwordRule !== "none" && <PasswordForm email={email} askCurrent={passwordRule === "askCurrent"} hasPassword={hasPassword} />}
      <DefaultsForm hasDefaults={hasDefaults} />
    </>
  );
}

function NameForm({ name }: { name: string }) {
  const [value, setValue] = useState(name);
  const { busy, note, send } = useChange();
  return (
    <form
      className="card flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void send({ name: value }, "Saved.");
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Your name</span>
        <span className="text-sm text-white/60">Other people see it on boards you share, on your season page and in invitations.</span>
        <input className="input mt-1 min-h-11" value={value} onChange={(e) => setValue(e.target.value)} maxLength={80} required autoComplete="name" />
      </label>
      <NoteLine note={note} />
      <button className="btn-primary self-start" disabled={busy || !value.trim() || value.trim() === name}>Save name</button>
    </form>
  );
}

function PasswordForm({ email, askCurrent, hasPassword }: { email: string; askCurrent: boolean; hasPassword: boolean }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const { busy, note, send } = useChange();
  return (
    <form
      className="card flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const saved = await send({ password: { next, ...(askCurrent ? { current } : {}) } }, "New password saved. Your other devices are signed out.");
        if (saved) {
          setCurrent("");
          setNext("");
        }
      }}
    >
      <div>
        <h2 className="font-semibold">{hasPassword ? "Change your password" : "Set a password"}</h2>
        <p className="text-sm text-white/60">
          {!hasPassword
            ? "You sign in with an email link today. A password is a second way in."
            : askCurrent
              ? "Forgot the current one? Sign out and choose “Forgot your password?”: after that you can set a new one here."
              : "You just came in with an email link, so the current password is not needed."}{" "}
          Every other device is signed out.
        </p>
      </div>
      {/* For password managers: which account this is. */}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      {askCurrent && (
        <label className="flex flex-col gap-1 text-sm">
          Current password
          <input className="input min-h-11" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required maxLength={200} autoComplete="current-password" />
        </label>
      )}
      <label className="flex flex-col gap-1 text-sm">
        New password, at least 8 characters
        <input className="input min-h-11" type="password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} maxLength={200} autoComplete="new-password" />
      </label>
      <NoteLine note={note} />
      <button className="btn-primary self-start" disabled={busy}>{busy ? "Saving…" : "Save password"}</button>
    </form>
  );
}

function DefaultsForm({ hasDefaults }: { hasDefaults: boolean }) {
  const { busy, note, send } = useChange();
  return (
    <section className="card flex flex-col gap-3">
      <div>
        <h2 className="font-semibold">Game settings</h2>
        <p className="text-sm text-white/60">
          {hasDefaults ? "New games start with the settings you saved as your defaults." : "New games start with the standard settings. Save your own from Settings in a running game."}
        </p>
      </div>
      <NoteLine note={note} />
      {hasDefaults && (
        <button type="button" className="btn-ghost self-start" disabled={busy} onClick={() => confirm("Go back to the standard settings for new games?") && void send({ resetDefaults: true }, "New games use the standard settings again.")}>
          Reset my game defaults
        </button>
      )}
    </section>
  );
}
