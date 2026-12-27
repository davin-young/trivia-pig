// What a screen reader is told as the game moves on: one short sentence for where things stand.
// Worked out from what this phone is shown, so it can say nothing the screen does not.

import { contestantName, formatScore, ordinal, playerName } from "@/components/game";
import type { GameView } from "@/engine/views";
import { standingOf } from "./standing";

const dollars = (n: number) => formatScore(n).replace("-", "minus ");

export function spokenState(view: GameView): string {
  const me = view.me;
  if (!me) return "";
  const c = view.clue;
  const f = view.final;
  if (view.paused) return "Paused";
  if (view.phase === "finished") {
    const { place, tied } = standingOf(me.contestantId, view.settings.mode === "team" ? view.teams.map((t) => t.id) : view.players.map((p) => p.id), view.scores);
    return place ? `Game over. ${place === 1 ? (tied ? "You tied for first" : "You won") : `You finished ${tied ? "tied for " : ""}${ordinal(place)}`}` : "Game over";
  }
  if (view.onBreak) return "Break time";
  if (view.phase === "lobby") return view.startingAt ? "The game is about to start" : "";
  if (view.vote?.canVote) return `Was ${contestantName(view, view.vote.contestantId)} right? Vote now`;
  if (view.phase === "final" && f) {
    if (f.stage === "category") return `Final. The category is ${f.category}.${me.finalEligible ? " Enter your wager" : ""}`;
    if (f.stage === "clue") return `Final clue: ${f.text ?? ""}`;
    if (f.stage === "writing") return me.finalEligible ? "The timer is running. Write your answer" : "The timer is running";
    return f.stage === "closed" ? "Pencils down" : f.answer ? `The answer: ${f.answer}` : "";
  }
  if (!c) {
    if (view.roundComplete) return "Round complete";
    if (!view.controlId) return "";
    return view.controlId === me.contestantId ? "Your pick" : `${contestantName(view, view.controlId)} picks the next clue`;
  }
  if (c.stage === "revealed") return c.practice ? "" : `The answer: ${c.answer ?? ""}`;
  if (c.dailyDouble?.wager === null) return c.dailyDouble.contestantId === me.contestantId ? "Daily Double! It is yours. Make your wager" : `Daily Double for ${contestantName(view, c.dailyDouble.contestantId)}`;
  const clue = c.practice ? (c.text ?? "") : `${c.category}, ${dollars(c.value)}. ${c.text ?? ""}`;
  if (c.allPlay) return c.allPlay.stage === "writing" ? `Everybody plays. ${clue}` : "Pencils down";
  if (view.settings.mode === "team" && !me.contestantId) return "Pick a team to play";
  if (c.dailyDouble) return `Clue: ${clue}`;
  if (c.answering) return c.answering === me.playerId ? "You are first. Answer now" : `${playerName(view, c.answering)} was first`;
  if (c.stage === "open") {
    if (me.contestantId && c.attempted.includes(me.contestantId) && !view.settings.allowRebuzz) return "Buzzers open for the others";
    return c.steal ? "Buzzers open. Buzz to steal it" : "Buzzers open";
  }
  return `Clue: ${clue}`;
}

/** What a change in the score is called. */
export function spokenScore(change: number): string {
  return change > 0 ? `Plus ${dollars(change)}` : `Minus ${dollars(-change)}`;
}
