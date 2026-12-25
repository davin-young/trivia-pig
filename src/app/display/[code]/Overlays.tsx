"use client";

// Things drawn over (or instead of) the game: scores, announcements, the join QR,
// the paused and be-right-back screens, and the sound and fullscreen buttons.

import { useEffect, useState } from "react";
import { sound } from "@/client/sound";
import type { GameView } from "@/engine/views";
import { Signature, contestants, formatScore, useOrigin } from "@/components/game";
import { Qr } from "@/components/Qr";

export function ScoresOverlay({ view }: { view: GameView }) {
  const ranked = [...contestants(view)].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0));
  const n = ranked.length;
  // Everyone has to be on the screen: more columns and lower rows as the room grows.
  const cols = n <= 6 ? 1 : n <= 14 ? 2 : n <= 27 ? 3 : 4;
  const rows = Math.max(1, Math.ceil(n / cols));
  // One row's height: the screen less the title and margins, shared out. Everything in a row is sized from it.
  const rowH = `min(11.4vmin, calc((100vh - 24vmin) / ${rows} - 1.4vmin))`;
  return (
    <div className="fixed inset-0 z-30 flex flex-col items-center justify-center overflow-hidden bg-[var(--board-edge)]/95 p-[4vmin]">
      <div className="cat-text mb-[3vmin] shrink-0 text-[6vmin] leading-none text-gold">Scoreboard</div>
      <div
        className={`grid grid-flow-col gap-x-[2.5vmin] gap-y-[1.4vmin] ${cols === 1 ? "w-[min(90vw,140vh)]" : "w-[min(95vw,178vh)]"}`}
        style={{ gridTemplateRows: `repeat(${rows}, ${rowH})`, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, fontSize: rowH }}
      >
        {ranked.map((c, i) => (
          <div key={c.id} className="anim-pop flex min-w-0 items-center gap-[0.22em] rounded-[0.13em] bg-[var(--board)] px-[0.26em]" style={{ animationDelay: `${Math.min(i * 60, 1200)}ms` }}>
            <div className="w-[0.6em] shrink-0">
              <div className="cat-text text-[0.36em] text-white/60">{i + 1}</div>
            </div>
            <div className="h-[80%] min-w-0 flex-1">
              <div className="h-full text-[0.36em]">
                {view.settings.mode === "team" ? <div className="cat-text flex h-full items-center truncate" style={{ color: c.color }}>{c.name}</div> : <Signature player={c.players[0]} className="h-full w-full" />}
              </div>
            </div>
            <div className={`money shrink-0 text-[0.52em] ${(view.scores[c.id] ?? 0) < 0 ? "!text-red-400" : ""}`}>{formatScore(view.scores[c.id] ?? 0)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Announcement({ text }: { text: string }) {
  return (
    <div className="anim-pop fixed inset-x-[5vw] top-[5vh] z-40 rounded-[2vmin] border-[0.4vmin] border-gold bg-black/85 px-[4vmin] py-[3vmin] text-center text-[5vmin] font-bold shadow-2xl">
      {text}
    </div>
  );
}

/** Is the way in shown while the game is played? (People who only watch are never sent the code.) */
export function joinQrShown(view: GameView) {
  return view.showJoinQr && !view.settings.hideCode && !!view.code;
}

/**
 * The way in while the game is played: always in the same place, at the left end of the row
 * of podiums, so it never covers the board and people know where to look.
 */
export function JoinQrSlot({ code }: { code: string }) {
  const origin = useOrigin();
  // As tall as the row allows, with the room code under it.
  const size = "min(20vmin, calc(19vh - 6.1vmin))";
  return (
    <div className="flex shrink-0 flex-col items-center justify-between rounded-[1vmin] bg-black/55 px-[0.6vmin] py-[0.5vmin] ring-1 ring-white/20" aria-label={`Scan to join. Room code ${code}`}>
      <div className="overflow-hidden rounded-[0.5vmin] bg-white" style={{ width: size, height: size }}>
        {origin && <Qr value={`${origin}/join?code=${code}`} className="h-full w-full [&>svg]:h-full [&>svg]:w-full" />}
      </div>
      <div className="money text-[2.5vmin] leading-none tracking-widest">{code}</div>
    </div>
  );
}

export function PausedOverlay() {
  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-black/70">
      <div className="cat-text text-[10vmin] text-gold">Paused</div>
    </div>
  );
}

export function BrbScreen({ title }: { title: string }) {
  return (
    <div className="fixed inset-0 z-40 flex flex-col items-center justify-center gap-[2vmin] bg-gradient-to-b from-[var(--board)] to-[var(--board-edge)]">
      <div className="cat-text text-[11vmin] text-gold">Be right back</div>
      <div className="text-[3vmin] text-white/70">{title}</div>
    </div>
  );
}

export function EnableSound({ onEnable }: { onEnable: () => void }) {
  return (
    <button onClick={onEnable} className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-[2vmin] bg-black/80 text-white">
      <span className="text-[10vmin]">🔊</span>
      <span className="cat-text text-[5vmin]">Click to enable sound</span>
      <span className="text-[2.4vmin] text-white/60">Browsers need one click before a page can play audio.</span>
    </button>
  );
}

export function FullscreenButton() {
  const [fs, setFs] = useState(false);
  useEffect(() => {
    const on = () => setFs(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  return (
    <button
      onClick={() => (fs ? document.exitFullscreen() : document.documentElement.requestFullscreen?.())}
      className="fixed bottom-[1vmin] right-[1vmin] z-50 rounded-lg bg-black/40 px-3 py-1.5 text-sm text-white/40 opacity-30 transition hover:opacity-100"
      title="Toggle fullscreen (F)"
    >
      {fs ? "Exit fullscreen" : "⛶ Fullscreen"}
    </button>
  );
}
