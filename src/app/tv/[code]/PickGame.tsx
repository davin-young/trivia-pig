"use client";

import { useState } from "react";
import { call } from "@/components/dashboard/actions";

export function PickGame({ code, games }: { code: string; games: { id: string; code: string; title: string; owner: string | null }[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [shown, setShown] = useState<{ code: string; title: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (shown) {
    return (
      <div className="text-center" role="status">
        <div className="text-5xl">📺</div>
        <h1 className="my-2 text-2xl font-bold">The TV is opening {shown.title}</h1>
        <p className="mb-4 text-sm text-white/70">Click once on the TV to turn its sound on.</p>
        <a href={`/host/${shown.code}`} className="btn-primary w-full py-3 text-lg">Host controls</a>
      </div>
    );
  }
  return (
    <>
      <h1 className="text-2xl font-bold">Show which game on the TV?</h1>
      <p className="mb-4 text-sm text-white/70">
        TV code <b className="tracking-widest text-white">{code}</b>. Check that it is the one on your TV.
      </p>
      <div className="flex flex-col gap-2">
        {games.map((g, i) => (
          <button
            key={g.id}
            type="button"
            disabled={busy !== null}
            className={`${i === 0 ? "btn-primary" : "btn-ghost"} min-h-14 !justify-between text-left`}
            onClick={async () => {
              setBusy(g.id);
              setError(null);
              const r = await call("/api/tv/connect", "POST", { code, gameId: g.id }).catch(() => null);
              setBusy(null);
              if (r?.ok) setShown(g);
              else setError(typeof r?.data.error === "string" ? r.data.error : "Couldn't reach the server. Try again.");
            }}
          >
            <span className="min-w-0">
              <span className="block truncate">{g.title}</span>
              {g.owner && <span className="block truncate text-xs font-normal opacity-70">{g.owner}’s game</span>}
            </span>
            <span className="tracking-widest">{busy === g.id ? "…" : g.code}</span>
          </button>
        ))}
      </div>
      {error && <p role="alert" className="mt-3 rounded-lg bg-red-600/20 p-2 text-sm text-red-300">{error}</p>}
    </>
  );
}
