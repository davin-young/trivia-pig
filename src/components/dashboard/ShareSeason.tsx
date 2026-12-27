"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { call } from "./actions";

/** The public standings link: off until the host makes it, and off again with one button. `query` keeps the view on screen. */
export function ShareSeason({ path, query }: { path: string | null; query: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const say = (text: string) => {
    setMsg(text);
    setTimeout(() => setMsg(null), 4000);
  };

  async function share() {
    setBusy(true);
    const r = await call("/api/me/season", "POST").catch(() => null);
    setBusy(false);
    if (!r?.ok) return say(typeof r?.data.error === "string" ? r.data.error : "Couldn't make the link. Try again.");
    const url = `${r.data.url}?${query}`;
    router.refresh();
    try {
      await navigator.clipboard.writeText(url);
      say("Link copied. Anyone with it can see these names and scores.");
    } catch {
      say("The link is ready: open it with the button here.");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={path ? "btn-ghost !px-3 !py-1.5 text-sm max-sm:min-h-11" : "btn-primary !px-3 !py-1.5 text-sm max-sm:min-h-11"} disabled={busy} onClick={share}>
        {path ? "Copy public link" : "🔗 Share standings"}
      </button>
      {path && (
        <>
          <a className="btn-ghost !px-3 !py-1.5 text-sm max-sm:min-h-11" href={`${path}?${query}`} target="_blank" rel="noreferrer">Open it ↗</a>
          <button
            type="button"
            className="btn-ghost !px-3 !py-1.5 text-sm max-sm:min-h-11"
            disabled={busy}
            onClick={async () => {
              if (!confirm("Stop sharing? The link stops working for everyone who has it.")) return;
              setBusy(true);
              const r = await call("/api/me/season", "DELETE").catch(() => null);
              setBusy(false);
              say(r?.ok ? "Sharing is off. The old link no longer works." : "Couldn't stop sharing. Try again.");
              router.refresh();
            }}
          >
            Stop sharing
          </button>
        </>
      )}
      <span role="status" className="text-sm text-white/70">{msg}</span>
    </div>
  );
}
