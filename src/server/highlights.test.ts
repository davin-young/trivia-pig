import { describe, expect, it } from "vitest";
import { makeRound, type BoardContent } from "@/shared/board";
import { replay } from "@/engine/reducer";
import { DEFAULT_SETTINGS, type GameAction, type LogEntry, type Setup } from "@/engine/types";
import { buildHighlights } from "./highlights";

function setup(): Setup {
  const r1 = makeRound("single", 2, [100, 200]);
  r1.categories.forEach((c, ci) => {
    c.name = `Cat ${ci}`;
    c.clues.forEach((q, qi) => {
      q.text = `secret clue ${ci}-${qi}`;
      q.answer = `secret answer ${ci}-${qi}`;
    });
  });
  const board: BoardContent = { rounds: [r1], final: { category: "Rivers", text: "secret final", answer: "secret final answer", media: null, answerMedia: null } };
  return { board, settings: DEFAULT_SETTINGS };
}

/** Actions with times: a number before an action moves the clock forward by that many ms. */
function log(items: (GameAction | number)[]): LogEntry[] {
  let at = 1_000;
  const out: LogEntry[] = [];
  for (const it of items) {
    if (typeof it === "number") at += it;
    else out.push({ seq: out.length + 1, at: (at += 10), by: "host:u", action: it });
  }
  return out;
}

const s = setup();
const clue = (cat: number, row: number) => s.board.rounds[0].categories[cat].clues[row].id;
const answer = (clueId: string, playerId: string, correct: boolean, ms = 500): (GameAction | number)[] => [
  { type: "clue/open", clueId },
  { type: "buzzers/unlock" },
  ms - 10,
  { type: "player/buzz", playerId },
  { type: "clue/judge", correct },
  ...(correct ? [] : ([{ type: "clue/nobody" }] as GameAction[])),
  { type: "clue/close" },
];
const join: GameAction[] = [
  { type: "player/join", playerId: "a", name: "Ann", signature: null },
  { type: "player/join", playerId: "b", name: "Bob", signature: null },
  { type: "game/start", dailyDoubles: {} },
];
const final = (wagers: Record<string, number>, right: Record<string, boolean>): GameAction[] => [
  { type: "final/start" },
  ...Object.entries(wagers).map(([playerId, amount]) => ({ type: "player/finalWager", playerId, amount }) as GameAction),
  { type: "final/showClue" },
  { type: "final/startTimer" },
  { type: "final/close" },
  ...Object.entries(right).flatMap(([contestantId, correct]) => [
      { type: "final/reveal", contestantId },
      { type: "final/judge", contestantId, correct },
      { type: "final/showWager", contestantId },
    ] as GameAction[]),
  { type: "game/end" },
];

describe("game highlights", () => {
  const state = replay(
    s,
    log([
      ...join,
      ...answer(clue(0, 0), "a", true, 420), // Ann 100
      ...answer(clue(0, 1), "b", true, 180), // Bob 200, takes the lead
      ...answer(clue(1, 1), "b", false, 900), // Bob 0, nobody gets Cat 1 for 200
      { type: "clue/open", clueId: clue(1, 0) }, // nobody rings in on Cat 1 for 100
      { type: "clue/nobody" },
      { type: "clue/close" },
      ...final({ a: 100, b: 0 }, { a: false, b: false }),
    ]),
  );
  const byId = Object.fromEntries(buildHighlights(state).map((h) => [h.id, h]));

  it("finds the biggest swing and the fastest buzz", () => {
    expect(byId.swing).toMatchObject({ value: "+$200", detail: "Bob · Cat 0 for $200" });
    expect(byId.fastest).toMatchObject({ value: "0.18s", detail: expect.stringContaining("Bob") });
  });

  it("prefers the clue people got wrong over the one nobody tried", () => {
    expect(byId.nobody).toMatchObject({ value: "Cat 1 for $200", detail: "1 wrong answer · 1 more nobody got" });
  });

  it("calls out a bad Final wager and a lead lost on the last clue", () => {
    expect(byId.finalWorst).toMatchObject({ value: "-$100", detail: "Ann bet $100 of $100 and missed" });
    expect(byId.finalBest).toBeUndefined();
    // Ann led going in, finished tied with Bob at 0: no single winner, so no flip or lead card.
    expect(byId.finalFlip).toBeUndefined();
    expect(byId.lead).toBeUndefined();
  });

  it("keeps clue text out unless asked", () => {
    expect(JSON.stringify(buildHighlights(state))).not.toMatch(/secret/);
    const own = buildHighlights(state, { clueText: true });
    expect(own.find((h) => h.id === "swing")?.clue).toEqual({ text: "secret clue 0-1", answer: "secret answer 0-1" });
    expect(own.find((h) => h.id === "nobody")?.clue?.answer).toBe("secret answer 1-1");
  });

  it("spots a steal in the Final and counts lead changes", () => {
    const st = replay(
      s,
      log([
        ...join,
        ...answer(clue(0, 1), "a", true), // Ann 200
        ...answer(clue(0, 0), "b", true), // Bob 100
        ...final({ a: 0, b: 100 }, { a: false, b: true }), // both finish on 200
      ]),
    );
    // Bob ties Ann, so nobody wins outright.
    expect(buildHighlights(st).some((h) => h.id === "finalFlip")).toBe(false);

    const steal = replay(
      s,
      log([
        ...join,
        ...answer(clue(0, 1), "a", true), // Ann 200
        ...answer(clue(1, 1), "b", true), // Bob 200, tied
        ...answer(clue(0, 0), "a", true), // Ann 300
        ...answer(clue(1, 0), "b", true), // Bob 300, tied
        ...final({ a: 300, b: 300 }, { a: false, b: true }),
      ]),
    );
    const h = Object.fromEntries(buildHighlights(steal).map((x) => [x.id, x]));
    expect(h.finalFlip).toMatchObject({ value: "Bob", detail: "Broke the tie on the last clue" });
    expect(h.finalBest).toMatchObject({ value: "+$300", detail: "Bob bet $300 of $300 and got it" });
    expect(h.lead).toMatchObject({ value: "1", detail: "Bob took it for good on the Final" });
    // The Final has its own wager cards, so the swing stays on the board.
    expect(h.swing).toMatchObject({ value: "+$200" });
  });

  it("names a wire-to-wire winner", () => {
    const st = replay(s, log([...join, ...answer(clue(0, 0), "a", true), ...answer(clue(0, 1), "a", true), ...answer(clue(1, 0), "b", true), { type: "game/end" }]));
    expect(buildHighlights(st).find((h) => h.id === "lead")).toMatchObject({ title: "Wire to wire", value: "Ann" });
  });
});
