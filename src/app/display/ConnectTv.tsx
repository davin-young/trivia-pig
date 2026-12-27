"use client";

import { useEffect, useState } from "react";
import { Qr } from "@/components/Qr";

const ASK_EVERY_MS = 2_000;
const RETRY_MS = 10_000;
/** New codes to show by itself (10 minutes each) before it waits for a click, so a forgotten tab goes quiet. */
const RENEWALS = 11;

async function post<T>(url: string, body?: unknown): Promise<T | null> {
  const res = await fetch(url, { method: "POST", cache: "no-store", headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
  return res?.ok ? ((await res.json().catch(() => null)) as T | null) : null;
}

/**
 * For a TV, where typing is slow: shows a QR and a short TV code, and opens the game the host
 * picks on their phone. The server is told nothing but "a screen is waiting", and answers only
 * with the display page to open.
 */
export function ConnectTv() {
  const [link, setLink] = useState<{ code: string; url: string } | null>(null);
  const [idle, setIdle] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    // Nobody scans a phone with itself: there the code box is enough (this part is hidden too).
    if (!window.matchMedia("(min-width: 640px)").matches) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let over = false;
    const later = (ms: number, fn: () => void) => {
      if (!over) timer = setTimeout(fn, ms);
    };
    let left = RENEWALS;
    const start = async () => {
      const made = await post<{ code: string; key: string; url: string }>("/api/tv");
      if (over) return;
      setLink(made && { code: made.code, url: made.url });
      if (made) later(ASK_EVERY_MS, () => void ask(made.key));
      else later(RETRY_MS, () => void start());
    };
    const ask = async (key: string) => {
      if (document.hidden) return later(ASK_EVERY_MS, () => void ask(key));
      const answer = await post<{ state: string; path?: string }>("/api/tv/wait", { key });
      if (over) return;
      if (answer?.state === "open" && /^\/display\/[A-Z0-9]{4,6}$/.test(answer.path ?? "")) {
        window.location.assign(answer.path!);
        return;
      }
      if (answer?.state !== "expired") return later(ASK_EVERY_MS, () => void ask(key));
      setLink(null);
      if (left-- > 0) void start();
      else setIdle(true);
    };
    void start();
    return () => {
      over = true;
      if (timer) clearTimeout(timer);
    };
  }, [round]);

  return (
    <section aria-labelledby="scan-heading" className="hidden flex-col items-center gap-4 text-center sm:flex">
      <h2 id="scan-heading" className="text-2xl font-bold xl:text-4xl">On a TV? Scan to connect</h2>
      {link ? (
        <>
          <Qr value={link.url} className="aspect-square w-56 rounded-2xl bg-white p-2 xl:w-80 [&>svg]:h-auto [&>svg]:w-full" />
          <p className="max-w-sm text-white/75 xl:max-w-md xl:text-xl">Scan it with the phone you host with, and pick your game. This screen opens it.</p>
          <p className="text-sm text-white/75 xl:text-xl">
            Or open <b className="text-white">{link.url.replace(/^https?:\/\//, "").replace(/\/[^/]*$/, "")}</b> there and type
            <span className="money mt-1 block text-4xl tracking-[0.2em] xl:text-6xl">{link.code}</span>
          </p>
        </>
      ) : idle ? (
        <button
          type="button"
          className="btn-ghost"
          onClick={() => {
            setIdle(false);
            setRound((n) => n + 1);
          }}
        >
          Show a new TV code
        </button>
      ) : (
        <div className="aspect-square w-56 rounded-2xl bg-white/5 xl:w-80" aria-hidden />
      )}
    </section>
  );
}
