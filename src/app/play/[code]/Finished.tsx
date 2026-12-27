"use client";

// The end of the game on a phone. Fetched apart from the page (see lazyParts.tsx).

import { useEffect } from "react";
import { haptic } from "@/client/haptics";
import { contestantName, formatScore, ordinal } from "@/components/game";
import type { GameView } from "@/engine/views";
import { Center } from "./shared";
import { standingOf } from "./standing";
import { phoneSound } from "./phoneSounds";

export function Finished({ view }: { view: GameView }) {
  const me = view.me!;
  const ids = view.settings.mode === "team" ? view.teams.map((t) => t.id) : view.players.filter((p) => !p.removed).map((p) => p.id);
  const ranked = [...ids].sort((a, b) => (view.scores[b] ?? 0) - (view.scores[a] ?? 0));
  const { place, tied } = standingOf(me.contestantId, ids, view.scores);
  const won = place === 1;
  useEffect(() => {
    phoneSound(won ? "fanfare" : "applause");
  }, [won]);
  useEffect(() => {
    if (!won || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    haptic([60, 60, 60, 60, 200]);
    // Fetched only now: one player in a game ever sees it, so it is not part of every phone's page.
    let over = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    void import("canvas-confetti")
      .then(({ default: confetti }) => {
        if (over) return;
        void confetti({ particleCount: 140, spread: 80, origin: { y: 0.35 } });
        t = setTimeout(() => void confetti({ particleCount: 90, spread: 110, origin: { y: 0.5 } }), 700);
      })
      .catch(() => {});
    return () => {
      over = true;
      clearTimeout(t);
    };
  }, [won]);
  const medals = ["🥇", "🥈", "🥉"];
  return (
    <Center inline>
      <div className="text-6xl">{won ? "🏆" : place === 2 ? "🥈" : place === 3 ? "🥉" : "👏"}</div>
      <h2 className="text-2xl font-bold">{won ? (tied ? "It's a tie! You share the win" : "You won!") : place ? `${tied ? "Tied for" : "You finished"} ${ordinal(place)} of ${ranked.length}` : "Game over"}</h2>
      <div className="money text-5xl">{formatScore(view.scores[me.contestantId ?? ""] ?? 0)}</div>
      {ranked.length > 1 && (
        <ol className="flex w-full max-w-xs flex-col gap-1.5 text-left">
          {ranked.slice(0, 3).map((id) => (
            <li key={id} className={`flex items-center gap-3 rounded-xl px-3 py-2 ${id === me.contestantId ? "bg-gold/15 ring-1 ring-gold" : "bg-white/5"}`}>
              <span className="text-xl">{medals[standingOf(id, ids, view.scores).place - 1]}</span>
              <span className="min-w-0 flex-1 truncate font-semibold">{contestantName(view, id)}</span>
              <span className="money text-lg tabular-nums">{formatScore(view.scores[id] ?? 0)}</span>
            </li>
          ))}
        </ol>
      )}
      {(view.awards ?? [])
        .filter((a) => a.winnerId === me.playerId || a.winnerId === me.contestantId)
        .map((a) => (
          <div key={a.id} className="w-full max-w-xs rounded-xl bg-white/10 p-3">
            <div className="text-3xl">{a.emoji}</div>
            <div className="font-bold text-gold">{a.title}</div>
            <div className="text-sm text-white/70">{a.detail}</div>
          </div>
        ))}
      {view.gameId && (
        <a href={`/r/${view.gameId}`} className="btn-ghost w-full max-w-xs">See the full results</a>
      )}
      <p className="text-white/60">Thanks for playing! Stay here — if the host starts a rematch you&apos;ll be moved automatically.</p>
    </Center>
  );
}
