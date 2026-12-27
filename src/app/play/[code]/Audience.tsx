"use client";

// The phone of someone who is only watching. Fetched apart from the page (see lazyParts.tsx).

import { useState } from "react";
import { contestants, formatScore } from "@/components/game";
import type { GameView } from "@/engine/views";
import { ReactionBar, type Emit } from "./shared";
import { PhoneBoard, usePhoneTab } from "./Between";
import { CluePhoto } from "./Buzzer";

/** Watching only: follow along, send reactions, and cheer for a contestant. */
/** `onPlay`: leave the audience and play (absent where that is not possible, as through a watch link). */
export function AudienceStage({ view, emit, onPlay }: { view: GameView; emit: Emit; onPlay?: () => Promise<string | null> }) {
  const me = view.me!;
  const [msg, setMsg] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [stuck, setStuck] = useState<string | null>(null);
  const canPlay = !!onPlay && !view.lobbyLocked && (view.phase === "lobby" || (view.phase !== "finished" && view.settings.allowLateJoin));
  const ranked = [...contestants(view)].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0));
  const c = view.clue;
  const f = view.final;
  const [tab, setTab] = usePhoneTab();
  const boardUp = !!view.board && !view.onBreak && (view.phase === "board" || view.phase === "clue");
  async function cheer(id: string) {
    const r = await emit("player:cheer", { contestantId: me.cheerFor === id ? null : id });
    setMsg(r.ok ? null : r.error);
  }
  return (
    <>
      <header className="flex items-center gap-3 border-b border-white/10 bg-[var(--board-deep)] px-4 py-2">
        <span className="rounded-full bg-white/15 px-2 py-0.5 text-xs font-semibold">👀 AUDIENCE</span>
        <span className="min-w-0 flex-1 truncate font-semibold">{me.name}</span>
        {canPlay ? (
          <button
            type="button"
            className="btn-ghost min-h-11 shrink-0 !px-3 !py-1.5 text-sm"
            disabled={moving}
            onClick={async () => {
              setMoving(true);
              setStuck(await onPlay!());
              setMoving(false);
            }}
          >
            I want to play
          </button>
        ) : (
          <span className="truncate text-sm text-white/60">{view.title}</span>
        )}
      </header>
      {stuck && <div className="bg-red-600/20 px-4 py-2 text-center text-sm text-red-300" role="alert">{stuck}</div>}
      <div className="flex flex-1 flex-col gap-4 p-4">
        <div className="card text-center">
          {view.phase === "lobby" && <p>You&apos;re in the audience. Watch the big screen: the game starts soon.</p>}
          {view.phase === "board" && <p className="text-white/70">{view.onBreak ? "☕ Break. The game carries on soon." : "Waiting for the next clue…"}</p>}
          {view.phase === "clue" && c && (
            <>
              <div className="text-sm text-white/60">{c.practice ? "Practice buzz" : <>{c.category} · {formatScore(c.value)}</>}</div>
              <p className="mt-1 text-lg font-semibold">{c.text ?? "Daily Double! Waiting for the wager…"}</p>
              <CluePhoto media={c.media} />
              {c.answer && <p className="mt-2 text-gold">{c.answer}</p>}
            </>
          )}
          {view.phase === "final" && f && (
            <>
              <div className="text-sm text-white/60">Final · {f.category}</div>
              {f.text && <p className="mt-1 text-lg font-semibold">{f.text}</p>}
              <CluePhoto media={f.media} />
              {f.answer && <p className="mt-2 text-gold">{f.answer}</p>}
            </>
          )}
          {view.phase === "finished" && <p className="text-lg font-semibold">🏁 Game over! {ranked[0] ? `${ranked[0].name} wins.` : ""}</p>}
        </div>

        {boardUp && (
          <>
            <button type="button" className="btn-ghost !py-2 text-sm" aria-expanded={tab === "board"} onClick={() => setTab(tab === "board" ? "scores" : "board")}>
              {tab === "board" ? "Hide the board" : "▦ Show the board"}
            </button>
            {tab === "board" && <PhoneBoard view={view} />}
          </>
        )}

        {ranked.length > 0 && (
          <div>
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="font-semibold">📣 Who are you cheering for?</h2>
              <span className="text-xs text-white/50">The most-cheered player wins Crowd Favorite</span>
            </div>
            <div className="flex flex-col gap-2">
              {ranked.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={me.cheerFor === r.id}
                  disabled={view.phase === "finished"}
                  onClick={() => cheer(r.id)}
                  className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left ${me.cheerFor === r.id ? "border-gold bg-gold/15" : "border-line bg-white/5"}`}
                >
                  <span className="text-xl">{me.cheerFor === r.id ? "📣" : "🤍"}</span>
                  <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: r.color }}>{r.name}</span>
                  {(view.crowd.cheers[r.id] ?? 0) > 0 && <span className="text-xs text-white/60">{view.crowd.cheers[r.id]} cheering</span>}
                  <span className={`money ${(view.scores[r.id] ?? 0) < 0 ? "!text-red-400" : ""}`}>{formatScore(view.scores[r.id] ?? 0)}</span>
                </button>
              ))}
            </div>
            {msg && <div className="mt-2 text-sm text-red-300">{msg}</div>}
          </div>
        )}
        <div className="mt-auto">{view.settings.reactions && <ReactionBar emit={emit} />}</div>
      </div>
    </>
  );
}
