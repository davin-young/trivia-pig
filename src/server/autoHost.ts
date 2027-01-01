import { isPlayable } from "@/shared/board";
import { answersMatch } from "@/shared/answerMatch";
import { contestantOf, finalWagersMissing, maxDailyDoubleWager, roundComplete, voteOutcome, voters } from "@/engine/reducer";
import type { GameAction, GameState } from "@/engine/types";

/**
 * What the server does next by itself. Pure: given the state, who is online and the time, it
 * names the next action and when to take it. `key` identifies the situation, so the caller arms
 * one timer per situation and a reaction or a cheer does not keep pushing the step back.
 */
export interface Step {
  key: string;
  delayMs: number;
  /** Built when the timer fires, so random picks use the state of that moment. */
  action: () => GameAction;
}

/** Each kind of step runs on its own timer. */
export type Slot = "steal" | "vote" | "auto";

export const AUTO = {
  /** A player in control gets this long to pick a clue on their phone. */
  pickMs: 15_000,
  /** Nobody in control (or they are away): the server picks after this pause. */
  quickPickMs: 3_500,
  /** Buzzers open with nobody buzzing: show the answer. */
  openMs: 10_000,
  /** The answer on screen before going back to the board. */
  revealMs: 5_000,
  ddWagerMs: 20_000,
  roundBreakMs: 5_000,
  finalWagerMs: 30_000,
  finalClueMs: 6_000,
  finalStepMs: 3_500,
  endMs: 8_000,
} as const;

export function serverSteps(s: GameState, online: ReadonlySet<string>, now: number, rand: () => number = Math.random): Partial<Record<Slot, Step>> {
  const out: Partial<Record<Slot, Step>> = {};
  const c = s.clue;
  if (s.paused) return out;

  // A wrong answer opened a steal window: show the answer when it runs out.
  if (c && c.stage === "open" && s.timer?.label === "steal") {
    out.steal = { key: `steal:${c.id}:${s.timer.endsAt}`, delayMs: Math.max(0, s.timer.endsAt - now) + 300, action: () => ({ type: "clue/reveal" }) };
  }

  // Players are voting: count once everyone online has voted, or when time is up.
  const v = s.vote;
  if (v) {
    const here = voters(s, v).filter((id) => online.has(id));
    const done = here.length > 0 && here.every((id) => v.votes[id] !== undefined);
    out.vote = {
      key: `vote:${v.kind}:${v.contestantId}:${v.endsAt}:${done}`,
      delayMs: done ? 700 : Math.max(0, v.endsAt - now),
      action: () => voteResult(s),
    };
  }

  if (!s.settings.autoHost) return out;
  const auto = autoStep(s, online, rand);
  if (auto) out.auto = auto;
  return out;
}

/** The judgement a vote ended with. Nobody voted: no score change on a clue, the typed answer decides a Final. */
export function voteResult(s: GameState): GameAction {
  const v = s.vote!;
  const outcome = voteOutcome(v);
  if (v.kind === "final") {
    const typed = s.final?.typed[v.contestantId] ?? "";
    const correct = outcome ?? (!!typed && answersMatch(typed, s.board.final?.answer ?? ""));
    return { type: "final/judge", contestantId: v.contestantId, correct };
  }
  if (outcome === null) return { type: "clue/reveal" };
  return { type: "clue/judge", correct: outcome, ...(v.playerId ? { playerId: v.playerId } : {}) };
}

function autoStep(s: GameState, online: ReadonlySet<string>, rand: () => number): Step | null {
  const step = (key: string, delayMs: number, action: () => GameAction): Step => ({ key, delayMs, action });

  if (s.phase === "board") {
    if (roundComplete(s)) {
      const next = s.roundIndex + 1;
      return step(`round-done:${s.roundIndex}`, AUTO.roundBreakMs, () =>
        next < s.board.rounds.length ? { type: "round/set", index: next } : s.board.final ? { type: "final/start" } : { type: "game/end" },
      );
    }
    const used = Object.keys(s.used).length;
    const pickerHere = !!s.controlId && Object.values(s.players).some((p) => !p.bot && !p.removed && online.has(p.id) && contestantOf(s, p.id) === s.controlId);
    return step(`pick:${s.roundIndex}:${used}`, pickerHere ? AUTO.pickMs : AUTO.quickPickMs, () => ({ type: "clue/open", clueId: pickClue(s, rand) }));
  }

  const c = s.clue;
  // A practice buzz is the host's to run, and it is over when the host says so.
  if (c?.practice) return null;
  if (s.phase === "clue" && c) {
    if (c.stage === "revealed") return c.nobody ? null : step(`close:${c.id}`, AUTO.revealMs, () => ({ type: "clue/close" }));
    if (c.allPlay) {
      if (c.allPlay.stage !== "judging") return null;
      // Judge typed answers with the lenient matcher, one at a time, then show the answer.
      const answer = foundAnswer(s, c.id);
      const pending = Object.keys(c.allPlay.typed).find((id) => c.allPlay!.judged[id] === undefined);
      if (pending) {
        return step(`ap:${c.id}:${pending}`, 900, () => ({ type: "allPlay/judge", contestantId: pending, correct: answersMatch(c.allPlay!.typed[pending] ?? "", answer) }));
      }
      return step(`ap-reveal:${c.id}`, 2_000, () => ({ type: "clue/reveal" }));
    }
    if (c.dailyDouble) {
      if (c.dailyDouble.wager !== null) return null; // answered aloud; the host or the vote judges
      const who = c.dailyDouble.contestantId;
      return step(`dd:${c.id}`, AUTO.ddWagerMs, () => ({ type: "dd/wager", amount: Math.min(c.value, maxDailyDoubleWager(s, who)) }));
    }
    if (c.stage === "open" && s.timer?.label !== "steal") {
      return step(`open:${c.id}:${c.openedAt}`, AUTO.openMs * (s.settings.timerScale || 1), () => ({ type: "clue/reveal" }));
    }
    return null; // reading (buzzers open by themselves) or answering (host or vote judges)
  }

  const f = s.final;
  if (s.phase === "final" && f) {
    switch (f.stage) {
      case "category": {
        const wagered = f.eligible.filter((id) => f.wagers[id] !== undefined).length;
        // Nobody left who could still bet: no reason to sit out the whole wait.
        const all = finalWagersMissing(s).length === 0;
        return step(`f-cat:${wagered}`, all ? 2_500 : AUTO.finalWagerMs, () => ({ type: "final/showClue" }));
      }
      case "clue":
        return step("f-clue", AUTO.finalClueMs, () => ({ type: "final/startTimer" }));
      case "closed":
        return f.order.length ? step("f-closed", AUTO.finalStepMs, () => ({ type: "final/reveal", contestantId: f.order[0] })) : null;
      case "reveal": {
        const cur = f.current;
        const r = cur ? f.revealed[cur] : null;
        if (!cur || !r) return null;
        if (r.judged === null) return null; // the host or the vote judges
        if (!r.wager) return step(`f-wager:${cur}`, AUTO.finalStepMs, () => ({ type: "final/showWager", contestantId: cur }));
        const next = f.order.find((id) => !f.revealed[id]?.answer);
        return next ? step(`f-next:${next}`, AUTO.finalStepMs, () => ({ type: "final/reveal", contestantId: next })) : null;
      }
      case "done":
        return step("f-done", AUTO.endMs, () => ({ type: "game/end" }));
      default:
        return null; // writing: the Final timer closes it
    }
  }
  return null;
}

function foundAnswer(s: GameState, clueId: string): string {
  for (const r of s.board.rounds) for (const cat of r.categories) for (const q of cat.clues) if (q.id === clueId) return q.answer;
  return "";
}

/** The server's pick: a random category that still has clues, its cheapest one. */
export function pickClue(s: GameState, rand: () => number = Math.random): string {
  const round = s.board.rounds[s.roundIndex];
  const open = round.categories
    .map((cat) => cat.clues.map((q, row) => ({ q, row })).filter(({ q }) => isPlayable(q) && !s.used[q.id]))
    .filter((list) => list.length > 0);
  const list = open[Math.floor(rand() * open.length)] ?? [];
  return list[0]?.q.id ?? "";
}
