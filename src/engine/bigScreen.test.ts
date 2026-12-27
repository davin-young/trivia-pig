import { describe, expect, it } from "vitest";
import { makeRound, type BoardContent } from "@/shared/board";
import { BREAK_TIMER } from "@/shared/lists";
import { hostIntentSchema } from "@/shared/protocol";
import { GameHistory } from "./history";
import { DEFAULT_SETTINGS, type GameAction, type Settings } from "./types";
import { buildView } from "./views";

// What the engine keeps for the big screen: who ended the clue, the break countdown, announcements.

function setup(settings: Partial<Settings> = {}, dd: Record<number, string[]> | ((b: BoardContent) => Record<number, string[]>) = {}) {
  const r1 = makeRound("single", 2, [100, 200]);
  for (const c of r1.categories) c.clues.forEach((q, i) => Object.assign(q, { text: `clue ${i}`, answer: `secret ${i}` }));
  const b: BoardContent = { rounds: [r1], final: null };
  const g = new GameHistory({ board: b, settings: { ...DEFAULT_SETTINGS, ...settings } });
  let t = 1_000;
  const host = (action: GameAction, at?: number) => g.dispatch(action, "host:u1", at ?? (t += 10));
  for (const [id, name] of [["a", "Ann"], ["b", "Bob"], ["c", "Cy"]]) g.dispatch({ type: "player/join", playerId: id, name, signature: null }, `player:${id}`, (t += 10));
  const buzz = (id: string) => g.dispatch({ type: "player/buzz", playerId: id }, `player:${id}`, (t += 10));
  host({ type: "game/start", dailyDoubles: typeof dd === "function" ? dd(b) : dd });
  const clue = (cat: number, row: number) => b.rounds[0].categories[cat].clues[row].id;
  const view = (audience: "display" | "player" = "display") => buildView(g.state, { audience, code: "ABCDE", title: "t", playerId: audience === "player" ? "b" : undefined });
  return { g, host, buzz, clue, view, now: () => t };
}

describe("the ruling that ended a clue", () => {
  it("names who was right and what they won, on screen once the answer is up", () => {
    const { host, buzz, clue, view } = setup();
    host({ type: "clue/open", clueId: clue(0, 1) });
    host({ type: "buzzers/unlock" });
    buzz("a");
    host({ type: "clue/judge", correct: false });
    expect(view().clue?.result).toBeUndefined();
    buzz("b");
    host({ type: "clue/judge", correct: true });
    expect(view().clue?.result).toEqual({ contestantId: "b", correct: true, points: 200 });
  });

  it("names nobody when the answer is only shown", () => {
    const { host, buzz, clue, view } = setup();
    host({ type: "clue/open", clueId: clue(0, 0) });
    host({ type: "buzzers/unlock" });
    buzz("a");
    host({ type: "clue/reveal" });
    expect(view().clue).toMatchObject({ stage: "revealed" });
    expect(view().clue).not.toHaveProperty("result");
  });

  it("carries a Daily Double's wager, right or wrong", () => {
    for (const correct of [true, false]) {
      const { host, clue, view } = setup({}, (b) => ({ 0: [b.rounds[0].categories[0].clues[0].id] }));
      host({ type: "control/set", contestantId: "c" });
      host({ type: "clue/open", clueId: clue(0, 0) });
      host({ type: "dd/wager", amount: 150 });
      host({ type: "clue/judge", correct });
      expect(view().clue?.result).toEqual({ contestantId: "c", correct, points: 150 });
    }
  });

  it("goes with the ruling when that is undone", () => {
    const { g, host, buzz, clue, view } = setup();
    host({ type: "clue/open", clueId: clue(0, 0) });
    host({ type: "buzzers/unlock" });
    buzz("a");
    host({ type: "clue/judge", correct: true });
    g.setUndone(g.log.at(-1)!.seq, true);
    expect(view().clue).not.toHaveProperty("result");
  });
});

describe("the break countdown", () => {
  it("can be half an hour, and not more", () => {
    expect(hostIntentSchema.safeParse({ type: "timer/start", seconds: 1800, label: BREAK_TIMER }).success).toBe(true);
    expect(hostIntentSchema.safeParse({ type: "timer/start", seconds: 1801, label: BREAK_TIMER }).success).toBe(false);
  });

  it("goes when the break ends, and another timer does not", () => {
    const { g, host } = setup();
    host({ type: "break/set", on: true });
    host({ type: "timer/start", seconds: 600, label: BREAK_TIMER });
    expect(g.state.timer?.label).toBe("break");
    host({ type: "break/set", on: false });
    expect(g.state.timer).toBeNull();

    host({ type: "break/set", on: true });
    host({ type: "timer/start", seconds: 60 });
    host({ type: "break/set", on: false });
    expect(g.state.timer?.label).toBe("timer");
  });

  it("goes with the be-right-back screen, unless a break is still on", () => {
    const { g, host } = setup();
    host({ type: "screen/set", screen: "brb" });
    host({ type: "timer/start", seconds: 600, label: BREAK_TIMER });
    host({ type: "screen/set", screen: "none" });
    expect(g.state.timer).toBeNull();

    host({ type: "break/set", on: true });
    host({ type: "screen/set", screen: "brb" });
    host({ type: "timer/start", seconds: 600, label: BREAK_TIMER });
    host({ type: "screen/set", screen: "none" });
    expect(g.state.timer?.label).toBe("break");
  });
});

describe("announcements", () => {
  it("are taken down by the next clue", () => {
    const { g, host, clue } = setup();
    host({ type: "announce", text: "Kitchen closes in ten minutes" });
    expect(g.state.announcement).not.toBeNull();
    host({ type: "clue/open", clueId: clue(0, 0) });
    expect(g.state.announcement).toBeNull();
  });

  it("stay for one clue more in a game that runs itself, when they are only seconds old", () => {
    const { g, host, clue, now } = setup({ autoHost: true });
    host({ type: "announce", text: "Kitchen closes in ten minutes" });
    host({ type: "clue/open", clueId: clue(0, 0) });
    expect(g.state.announcement).not.toBeNull();
    host({ type: "clue/close" });
    host({ type: "clue/open", clueId: clue(0, 1) }, now() + 20_000);
    expect(g.state.announcement).toBeNull();
  });
});
