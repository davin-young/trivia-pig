"use client";

// Team games: choosing your team on the phone, and what a player with no team sees where the
// buzzer would be.

import { useState } from "react";
import type { GameView } from "@/engine/views";
import type { Emit } from "./shared";

/** In a team game and on no team: nothing this player does counts yet. */
export const needsTeam = (view: GameView) => view.settings.mode === "team" && !!view.me && !view.me.audience && !view.me.contestantId;

export function TeamButtons({ view, chosen, onPick, disabled }: { view: GameView; chosen: string | null; onPick: (teamId: string) => void; disabled?: boolean }) {
  return (
    <div className="grid grid-cols-2 gap-2" role="group" aria-label="Teams">
      {view.teams.map((t) => (
        <button
          key={t.id}
          type="button"
          disabled={disabled}
          aria-pressed={chosen === t.id}
          onClick={() => onPick(t.id)}
          className={`btn-ghost min-h-11 min-w-0 !px-2 ${chosen === t.id ? "!border-gold !bg-gold/15 ring-1 ring-gold" : ""}`}
        >
          <span className="truncate" style={{ color: t.color }}>{t.name}</span>
          {chosen === t.id && <span aria-hidden> ✓</span>}
        </button>
      ))}
    </div>
  );
}

/** The team row in the lobby, and at any time for a player who has none. */
export function TeamPicker({ view, emit }: { view: GameView; emit: Emit }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const current = view.me!.contestantId;
  if (view.settings.mode !== "team") return null;
  if (!view.teams.length) return <div className="card text-center text-white/70">This is a team game. The host has not made the teams yet.</div>;
  return (
    <section className={`rounded-2xl border p-3 text-left ${current ? "border-line bg-white/5" : "border-gold/60 bg-gold/10"}`}>
      <div className="mb-2 text-sm font-semibold">{current ? "Your team" : "Pick a team to play"}</div>
      <TeamButtons
        view={view}
        chosen={current}
        disabled={busy}
        onPick={async (teamId) => {
          if (teamId === current) return;
          setBusy(true);
          const r = await emit("player:team", { teamId });
          setBusy(false);
          setMsg(r.ok ? null : r.error);
        }}
      />
      {msg && <div className="mt-2 text-sm text-red-300" role="alert">{msg}</div>}
    </section>
  );
}

/** A clue is on, and this player is on no team: the clue, and a button that says why it is dead. */
export function NoTeamBuzzer({ view }: { view: GameView }) {
  const c = view.clue;
  return (
    <div className="flex flex-1 flex-col gap-4">
      {c && !c.dailyDouble && (
        <div className="rounded-xl bg-[var(--board)] p-3 text-center">
          <div className="text-xs uppercase text-white/60">{c.practice ? "Practice · no points" : <>{c.category} · ${c.value}</>}</div>
          <div className="mt-1 text-base text-white/90">{c.text}</div>
        </div>
      )}
      <button type="button" disabled className="grid min-h-[30vh] flex-1 place-items-center rounded-[2rem] border-4 border-black/25 bg-neutral-700 px-6 text-3xl font-black text-white/60 uppercase">
        {view.teams.length ? "Pick a team to play" : "Waiting for teams"}
      </button>
    </div>
  );
}
