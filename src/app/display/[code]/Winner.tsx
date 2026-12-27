"use client";

// The end of the game: the champion, the confetti and the runners-up.

import { useEffect, useMemo } from "react";
import type { GameView } from "@/engine/views";
import { Ink } from "@/components/Ink";
import { Signature, contestants, formatScore, useOrigin } from "@/components/game";
import { Qr } from "@/components/Qr";
import { FitBox } from "./Clue";

export function WinnerScreen({ view }: { view: GameView }) {
  const ranked = useMemo(() => [...contestants(view)].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0)), [view]);
  const top = ranked[0];
  const winners = ranked.filter((c) => (view.scores[c.id] ?? 0) === (view.scores[top?.id ?? ""] ?? 0));
  const rest = ranked.slice(winners.length);
  const origin = useOrigin();
  useEffect(() => {
    const end = Date.now() + 4500;
    const colors = ["#ffcf3f", "#ffffff", "#4ff0b1", "#ff5d73", "#7bdff2"];
    let raf = 0;
    let gone = false;
    void import("canvas-confetti")
      .then(({ default: confetti }) => {
        const frame = () => {
          if (gone) return;
          confetti({ particleCount: 5, angle: 60, spread: 70, origin: { x: 0, y: 0.7 }, colors });
          confetti({ particleCount: 5, angle: 120, spread: 70, origin: { x: 1, y: 0.7 }, colors });
          if (Date.now() < end) raf = requestAnimationFrame(frame);
        };
        frame();
      })
      .catch(() => {});
    return () => {
      gone = true;
      cancelAnimationFrame(raf);
    };
  }, []);
  return (
    <div className="flex h-full flex-col items-center overflow-hidden bg-gradient-to-b from-[var(--board)] to-[var(--board-edge)] p-[3vmin]">
      {/* Shrinks to fit: a big room on a laptop screen (less wide than a TV) needs an extra row of cards. */}
      <FitBox>
      <div className="cat-text text-[4vmin] text-white/70">{winners.length > 1 ? "It's a tie!" : "Our champion"}</div>
      <div className="flex gap-[3vmin]">
        {winners.map((w) => (
          <div key={w.id} className="anim-pop flex flex-col items-center">
            <div className="aspect-[5/2] w-[42vmin] rounded-[1.5vmin] bg-[var(--board-deep)] p-[1vmin] text-[6vmin] shadow-2xl ring-[0.5vmin] ring-gold">
              {view.settings.mode === "team" ? <div className="cat-text grid h-full place-items-center text-center" style={{ color: w.color }}>{w.name}</div> : <Signature player={w.players[0]} className="h-full w-full" />}
            </div>
            <div className="money mt-[1vmin] text-[6.5vmin]">{formatScore(view.scores[w.id] ?? 0)}</div>
          </div>
        ))}
      </div>
      {!!view.awards?.length && (
        <div className="flex max-w-[96vw] flex-wrap justify-center gap-[1.6vmin]">
          {view.awards.map((a, i) => (
            <div key={a.id} className="anim-pop flex w-[30vmin] watch:min-w-[150px] flex-col items-center rounded-[1.4vmin] bg-black/30 px-[1.5vmin] py-[1.4vmin] text-center ring-1 ring-white/15" style={{ animationDelay: `${1.2 + i * 0.5}s` }}>
              <div className="text-[5vmin] leading-none">{a.emoji}</div>
              <div className="cat-text mt-[0.6vmin] text-[2.2vmin] watch:text-[max(13px,2.2vmin)] text-gold">{a.title}</div>
              <div className="text-[2.6vmin] watch:text-[max(14px,2.6vmin)] font-bold">{a.name}</div>
              <div className="text-[1.6vmin] watch:text-[max(12px,1.6vmin)] text-white/65">{a.detail}</div>
            </div>
          ))}
        </div>
      )}
      <div className="flex max-w-[96vw] flex-wrap items-stretch justify-center gap-[1.4vmin]">
        {rest.slice(0, GALLERY_MAX).map((c, i) => (
          <div key={c.id} className="anim-pop flex w-[20vmin] flex-col watch:max-sm:w-full watch:max-sm:flex-row watch:max-sm:items-center watch:max-sm:gap-3 watch:sm:min-w-[130px] rounded-[1.2vmin] bg-[var(--board-deep)] p-[0.7vmin] ring-1 ring-white/15" style={{ animationDelay: `${0.4 + i * 0.12}s` }}>
            <div className="relative aspect-[5/2] w-full rounded-[0.8vmin] bg-black/25 text-[2.2vmin] watch:text-[max(12px,2.2vmin)] watch:max-sm:w-24 watch:max-sm:shrink-0">
              {view.settings.mode === "team" || !c.players[0] ? (
                <div className="cat-text grid h-full place-items-center text-center" style={{ color: c.color }}>{c.name}</div>
              ) : (
                <Signature player={c.players[0]} className="h-full w-full" />
              )}
              {c.players[0]?.avatar && view.settings.mode !== "team" && (
                <div className="absolute -right-[0.8vmin] -top-[0.8vmin] h-[4.4vmin] w-[4.4vmin] rounded-full bg-[var(--board-deep)] ring-1 ring-white/30">
                  <Ink drawing={c.players[0].avatar} className="h-full w-full" />
                </div>
              )}
            </div>
            <div className="mt-[0.5vmin] flex items-baseline gap-[0.8vmin] text-[1.8vmin] watch:text-[max(12px,1.8vmin)] watch:max-sm:mt-0 watch:max-sm:min-w-0 watch:max-sm:flex-1 watch:max-sm:gap-2 watch:max-sm:text-sm">
              <span className="text-white/50">#{i + winners.length + 1}</span>
              <span className="min-w-0 flex-1 truncate font-semibold">{c.name}</span>
              <span>{(view.awards ?? []).filter((a) => a.winnerId === c.id || c.players.some((p) => p.id === a.winnerId)).map((a) => a.emoji).join("")}</span>
              <span className={`money ${(view.scores[c.id] ?? 0) < 0 ? "!text-red-400" : ""}`}>{formatScore(view.scores[c.id] ?? 0)}</span>
            </div>
          </div>
        ))}
        {rest.length > GALLERY_MAX && <div className="grid place-items-center px-[2vmin] text-[2.2vmin] text-white/60">+{rest.length - GALLERY_MAX} more</div>}
        {/* In the row with the cards, so it can never sit on top of one. */}
        {origin && view.gameId && !view.settings.hideCode && (
          <div className="flex items-center gap-[1.2vmin] rounded-[1.2vmin] bg-black/55 p-[1vmin] pr-[1.6vmin]">
            <Qr value={`${origin}/r/${view.gameId}`} className="w-[11vmin] rounded-[0.6vmin] bg-white p-[0.4vmin] [&>svg]:h-auto [&>svg]:w-full" />
            <div className="text-[1.8vmin] watch:text-[max(12px,1.8vmin)] leading-snug text-white/80">
              Scan to keep
              <br />
              the results
            </div>
          </div>
        )}
      </div>
      </FitBox>
    </div>
  );
}

/** Runner-up cards shown under the champion before it turns into a count. */
const GALLERY_MAX = 21;
