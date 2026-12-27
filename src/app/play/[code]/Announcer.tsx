"use client";

// The one place the phone page speaks to a screen reader about the game. Always in the page, so
// the reader has it before there is anything to say. It is kept out of Buzzer.tsx: the buzzer's
// button and its light know nothing of it.

import { useEffect, useRef, useState } from "react";
import type { GameView } from "@/engine/views";
import { spokenScore, spokenState } from "./spoken";

export function Announcer({ view }: { view: GameView }) {
  const state = spokenState(view);
  const score = view.me?.contestantId ? (view.scores[view.me.contestantId] ?? 0) : null;
  const [said, setSaid] = useState("");
  const last = useRef<{ state: string; score: number | null }>({ state: "", score });
  useEffect(() => {
    const before = last.current;
    last.current = { state, score };
    const news = [
      // A new team brings its own score: that is not points won or lost.
      score !== null && before.score !== null && score !== before.score ? spokenScore(score - before.score) : "",
      state !== before.state ? state : "",
    ].filter(Boolean);
    if (!news.length) return;
    const text = news.join(". ");
    // The same words twice in a row are no change to a reader: a space that shows nothing makes it one.
    setSaid((cur) => (cur === text ? `${text}\u00a0` : text));
  }, [state, score]);
  return <p className="sr-only" role="status" aria-live="assertive">{said}</p>;
}
