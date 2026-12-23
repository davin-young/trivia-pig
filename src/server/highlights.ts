import { findClue } from "@/shared/board";
import type { GameState, ScoreEvent } from "@/engine/types";
import { contestantsOf } from "./results";

export interface Highlight {
  id: "finalFlip" | "swing" | "fastest" | "finalWorst" | "nobody" | "lead" | "finalBest";
  emoji: string;
  title: string;
  /** The big line on the card: a name, an amount or a time. */
  value: string;
  /** Who and where. Category names and point values only, never clue text. */
  detail: string;
  /** The clue behind it, only when asked for (the owner's results page). */
  clue?: { text: string; answer: string };
}

const money = (n: number) => (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US");
const signed = (n: number) => (n > 0 ? "+" : "") + money(n);
const isFinal = (e: ScoreEvent) => e.kind === "final-correct" || e.kind === "final-incorrect";
const isRight = (e: ScoreEvent) => e.kind === "correct" || e.kind === "dd-correct" || e.kind === "final-correct";

/** The one contestant strictly ahead, or null on a tie. */
function leaderOf(running: Record<string, number>): string | null {
  const top = Math.max(...Object.values(running));
  const at = Object.keys(running).filter((id) => running[id] === top);
  return at.length === 1 ? at[0] : null;
}

/**
 * The moments worth retelling from a finished game, best first. Pure: built from the
 * score events and buzz times the engine already keeps. Clue text and answers are
 * left out unless `clueText` is set, since boards get reused and the recap is public.
 */
export function buildHighlights(s: GameState, opts: { clueText?: boolean } = {}): Highlight[] {
  const contestants = contestantsOf(s);
  const nameOf = (id: string) => contestants.find((c) => c.id === id)?.name ?? s.players[id]?.name ?? "Someone";
  const running: Record<string, number> = Object.fromEntries(contestants.map((c) => [c.id, 0]));

  const where = (e: ScoreEvent) => {
    const f = e.clueId ? findClue(s.board, e.clueId) : null;
    if (!f) return { label: "A clue", clue: null };
    return { label: `${f.category.name} for ${money(f.value)}${e.kind.startsWith("dd-") ? " (Daily Double)" : ""}`, clue: f.clue };
  };
  const clueOf = (c: { text: string; answer: string } | null) => (opts.clueText && c ? { clue: { text: c.text, answer: c.answer } } : {});

  let swing: ScoreEvent | null = null;
  let worst: { e: ScoreEvent; before: number } | null = null;
  let best: { e: ScoreEvent; before: number } | null = null;
  let leaderBeforeFinal: string | null | undefined;
  let leader: string | null = null;
  let leadChanges = 0;
  let tookLead: ScoreEvent | null = null;
  const gotRight = new Set<string>();
  const wrongOn = new Map<string, number>();

  for (const e of s.scoreEvents) {
    if (running[e.contestantId] === undefined) continue;
    if (isFinal(e) && leaderBeforeFinal === undefined) leaderBeforeFinal = leaderOf(running);
    const before = running[e.contestantId];
    running[e.contestantId] += e.delta;
    if (e.kind === "adjust") continue;

    // Final wagers get their own cards, so the swing is the biggest on the board.
    if (!isFinal(e) && (!swing || Math.abs(e.delta) > Math.abs(swing.delta))) swing = e;
    if (e.kind === "final-incorrect" && e.delta < 0 && (!worst || e.delta < worst.e.delta)) worst = { e, before };
    if (e.kind === "final-correct" && e.delta > 0 && (!best || e.delta > best.e.delta)) best = { e, before };
    if (e.clueId && !isFinal(e)) {
      if (isRight(e)) gotRight.add(e.clueId);
      else wrongOn.set(e.clueId, (wrongOn.get(e.clueId) ?? 0) + 1);
    }

    const now = leaderOf(running);
    if (now && now !== leader) {
      if (leader !== null) leadChanges++;
      leader = now;
      tookLead = e;
    }
  }

  const out: Highlight[] = [];
  const winner = contestants.length >= 2 ? leaderOf(running) : null;

  if (winner && leaderBeforeFinal !== undefined && leaderBeforeFinal !== winner) {
    out.push({
      id: "finalFlip",
      emoji: "🔄",
      title: "Stolen in the Final",
      value: nameOf(winner),
      detail: leaderBeforeFinal ? `Passed ${nameOf(leaderBeforeFinal)} on the last clue` : "Broke the tie on the last clue",
    });
  }

  if (swing) {
    const w = where(swing);
    out.push({ id: "swing", emoji: "💥", title: "Biggest swing", value: signed(swing.delta), detail: `${nameOf(swing.contestantId)} · ${w.label}`, ...clueOf(w.clue) });
  }

  const fastest = Object.entries(s.reactions ?? {})
    .filter(([id, r]) => r.buzzes > 0 && s.players[id])
    .sort((a, b) => a[1].fastestMs - b[1].fastestMs)[0];
  if (fastest) {
    out.push({ id: "fastest", emoji: "⚡", title: "Fastest buzz", value: `${(fastest[1].fastestMs / 1000).toFixed(2)}s`, detail: `${s.players[fastest[0]].name}, from the buzzers opening` });
  }

  if (worst) {
    out.push({
      id: "finalWorst",
      emoji: "📉",
      title: "Worst Final wager",
      value: signed(worst.e.delta),
      detail: `${nameOf(worst.e.contestantId)} bet ${money(-worst.e.delta)} of ${money(worst.before)} and missed`,
    });
  }

  // Prefer a clue people got wrong over one nobody tried; then the bigger value.
  const missed = Object.keys(s.used)
    .filter((id) => s.used[id] && !gotRight.has(id))
    .map((id) => ({ id, found: findClue(s.board, id), wrong: wrongOn.get(id) ?? 0 }))
    .filter((m) => m.found)
    .sort((a, b) => Math.sign(b.wrong) - Math.sign(a.wrong) || b.found!.value - a.found!.value || b.wrong - a.wrong);
  if (missed[0]) {
    const { found, wrong } = missed[0];
    const more = missed.length - 1;
    out.push({
      id: "nobody",
      emoji: "🤷",
      title: "The one nobody got",
      value: `${found!.category.name} for ${money(found!.value)}`,
      detail: (wrong ? `${wrong} wrong ${wrong === 1 ? "answer" : "answers"}` : "Nobody rang in") + (more ? ` · ${more} more nobody got` : ""),
      ...clueOf(found!.clue),
    });
  }

  if (winner && leader === winner && tookLead) {
    out.push(
      leadChanges === 0
        ? { id: "lead", emoji: "🏁", title: "Wire to wire", value: nameOf(winner), detail: "Led from the first points to the end" }
        : {
            id: "lead",
            emoji: "🏁",
            title: "Lead changes",
            value: String(leadChanges),
            detail: `${nameOf(winner)} took it for good on ${isFinal(tookLead) ? "the Final" : where(tookLead).label}`,
          },
    );
  }

  if (best) {
    out.push({
      id: "finalBest",
      emoji: "🎲",
      title: "Best Final wager",
      value: signed(best.e.delta),
      detail: `${nameOf(best.e.contestantId)} bet ${money(best.e.delta)} of ${money(best.before)} and got it`,
    });
  }

  return out;
}
