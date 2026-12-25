"use client";

import { useEffect, useState } from "react";

/** Pages that are part of a running game: these recover on their own, nobody is asked to tap. */
const LIVE = /^\/(play|display|host|watch|overlay)\//;
const KEY = "tp:crash";
const WINDOW_MS = 120_000;
const MAX_TRIES = 3;

/** Recovery attempts in the last two minutes (kept per tab, so a broken page cannot loop for ever). */
function recentTries(now: number): number[] {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((t): t is number => typeof t === "number" && now - t < WINDOW_MS) : [];
  } catch {
    return [];
  }
}

function report(kind: string, data: Record<string, string | number>) {
  try {
    navigator.sendBeacon?.("/api/client-log", new Blob([JSON.stringify({ kind, path: location.pathname, data })], { type: "application/json" }));
  } catch {}
}

/**
 * What a page shows when its code throws while drawing (app/error.tsx and app/global-error.tsx).
 *
 * In a game (phone, big screen, host) the page tries again by itself: first it redraws in
 * place, which keeps the connection, then it reloads, at most three attempts in two minutes.
 * The game is kept on the server, so a reload brings the player back where they were. Other
 * pages, and a game page that keeps failing, show a "Try again" button.
 *
 * Every crash is sent to the server's event log (client.crash) with the message.
 */
export function CrashScreen({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [auto, setAuto] = useState(false);

  useEffect(() => {
    const now = Date.now();
    const tries = recentTries(now);
    const live = LIVE.test(location.pathname);
    const recover = live && tries.length < MAX_TRIES;
    report("crash", { msg: String(error.message).slice(0, 200), digest: error.digest ?? "", tries: tries.length, auto: recover ? 1 : 0 });
    if (!recover) return;
    setAuto(true);
    try {
      sessionStorage.setItem(KEY, JSON.stringify([...tries, now]));
    } catch {
      return;
    }
    // First attempt redraws in place; later ones load the page afresh.
    const t = setTimeout(() => (tries.length === 0 ? reset() : location.reload()), 800 + tries.length * 700);
    return () => clearTimeout(t);
  }, [error, reset]);

  return (
    <main className="grid min-h-dvh place-items-center p-6" style={{ background: "#0b0f24", color: "#fff", fontFamily: "system-ui, sans-serif" }}>
      <div className="card max-w-sm text-center" role="alert">
        <div className="text-5xl" aria-hidden>
          🐷
        </div>
        {auto ? (
          <>
            <h1 className="my-2 text-xl font-bold">Getting you back in…</h1>
            <p className="mb-4 text-white/70">This page hit a problem and is reloading. Your place in the game is kept.</p>
          </>
        ) : (
          <>
            <h1 className="my-2 text-xl font-bold">Something went wrong</h1>
            <p className="mb-4 text-white/70">This page hit a problem. Trying again usually fixes it.</p>
          </>
        )}
        <div className="flex justify-center gap-2">
          <button type="button" className="btn-primary" onClick={() => location.reload()}>
            {auto ? "Reload now" : "Try again"}
          </button>
          {!auto && (
            // A plain link on purpose: after a crash the next page should load afresh.
            // eslint-disable-next-line @next/next/no-html-link-for-pages
            <a href="/" className="btn-ghost">
              Home
            </a>
          )}
        </div>
      </div>
    </main>
  );
}
