import { describe, expect, it } from "vitest";
import { makeRound, type BoardContent } from "@/shared/board";
import { GameHistory } from "./history";
import { DEFAULT_SETTINGS, type GameAction, type Settings } from "./types";
import { buildView } from "./views";
import { serverSteps, pickClue, AUTO } from "@/server/autoHost";

function setup(settings: Partial<Settings> = {}, names: [string, string][] = [["a", "Ann"], ["b", "Bob"], ["c", "Cy"]]) {
  const r1 = makeRound("single", 2, [100, 200]);
  r1.categories.forEach((c, ci) =>
    c.clues.forEach((q, qi) => {
      q.text = `clue ${ci} ${qi}`;
      q.answer = `secret ${ci}-${qi}`;
    }),
  );
  const b: BoardContent = { rounds: [r1], final: { category: "F", text: "final clue", answer: "The Nile" } };
  const g = new GameHistory({ board: b, settings: { ...DEFAULT_SETTINGS, ...settings } });
  let t = 10_000;
  const host = (action: GameAction) => g.dispatch(action, "host:u1", (t += 10));
  const player = (action: GameAction) => g.dispatch(action, "player:x", (t += 10));
  const clue = (cat: number, row: number) => b.rounds[0].categories[cat].clues[row].id;
  for (const [id, name] of names) player({ type: "player/join", playerId: id, name, signature: null });
  host({ type: "game/start", dailyDoubles: {} });
  return { g, host, player, clue, now: () => t, tick: (ms: number) => (t += ms) };
}
const view = (g: GameHistory, audience: "host" | "display" | "player", playerId?: string) => buildView(g.state, { audience, code: "X", title: "", playerId });
const everyone = new Set(["a", "b", "c"]);

describe("steal window", () => {
  it("opens a timed steal after a wrong answer, and shows the answer when nobody steals", () => {
    const { g, host, player, clue, now } = setup({ stealSec: 5 });
    host({ type: "clue/open", clueId: clue(0, 0) });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "a" });
    host({ type: "clue/judge", correct: false });
    expect(g.state.clue?.steal).toBe(true);
    expect(g.state.timer?.label).toBe("steal");
    expect(view(g, "display").clue?.steal).toBe(true);
    const step = serverSteps(g.state, everyone, now()).steal!;
    expect(step.delayMs).toBeGreaterThanOrEqual(5000);
    expect(step.action()).toEqual({ type: "clue/reveal" });
    // Bob steals: the steal timer gives way to the answer timer.
    player({ type: "player/buzz", playerId: "b" });
    expect(g.state.clue?.answering).toBe("b");
    expect(view(g, "display").clue?.steal).toBe(false);
    expect(serverSteps(g.state, everyone, now()).steal).toBeUndefined();
  });

  it("has no steal when nobody is left to buzz, or when it is turned off", () => {
    const solo = setup({ stealSec: 5 }, [["a", "Ann"]]);
    solo.host({ type: "clue/open", clueId: solo.clue(0, 0) });
    solo.host({ type: "buzzers/unlock" });
    solo.player({ type: "player/buzz", playerId: "a" });
    solo.host({ type: "clue/judge", correct: false });
    expect(solo.g.state.clue?.steal).toBeFalsy();

    const off = setup({ stealSec: 0 });
    off.host({ type: "clue/open", clueId: off.clue(0, 0) });
    off.host({ type: "buzzers/unlock" });
    off.player({ type: "player/buzz", playerId: "a" });
    off.host({ type: "clue/judge", correct: false });
    expect(off.g.state.timer).toBeNull();
  });
});

describe("vote judging", () => {
  it("lets the other players vote, shows them the answer, and judges by majority", () => {
    const { g, host, player, clue, now, tick } = setup({ judging: "vote" });
    host({ type: "clue/open", clueId: clue(0, 1) });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "a" });
    expect(g.state.vote?.contestantId).toBe("a");
    expect(view(g, "player", "b").vote).toMatchObject({ canVote: true, answer: "secret 0-1", voters: 2 });
    expect(view(g, "player", "a").vote).toMatchObject({ canVote: false, answer: null });
    expect(view(g, "display").vote?.answer).toBeNull();
    // Ann can't vote on herself while others can.
    expect(player({ type: "player/vote", playerId: "a", correct: true }).ok).toBe(false);
    player({ type: "player/vote", playerId: "b", correct: true });
    expect(serverSteps(g.state, everyone, now()).vote!.delayMs).toBeGreaterThan(1000);
    player({ type: "player/vote", playerId: "c", correct: false });
    const step = serverSteps(g.state, everyone, now()).vote!;
    expect(step.delayMs).toBeLessThan(1000); // everyone online voted
    expect(step.action()).toEqual({ type: "clue/judge", correct: true, playerId: "a" }); // tie goes to the player
    tick(1000);
    host(step.action());
    expect(g.state.scores.a).toBe(200);
    expect(g.state.vote).toBeNull();
  });

  it("ends the clue on a wrong vote (voters saw the answer), and reveals with no penalty when nobody voted", () => {
    const { g, host, player, clue, now } = setup({ judging: "vote" });
    host({ type: "clue/open", clueId: clue(0, 0) });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "a" });
    player({ type: "player/vote", playerId: "b", correct: false });
    host(serverSteps(g.state, new Set(["b"]), now()).vote!.action());
    expect(g.state.scores.a).toBe(-100);
    expect(g.state.clue?.stage).toBe("revealed");

    const quiet = setup({ judging: "vote" });
    quiet.host({ type: "clue/open", clueId: quiet.clue(0, 0) });
    quiet.host({ type: "buzzers/unlock" });
    quiet.player({ type: "player/buzz", playerId: "a" });
    expect(serverSteps(quiet.g.state, everyone, quiet.now()).vote!.action()).toEqual({ type: "clue/reveal" });
  });

  it("lets a lone player judge themself", () => {
    const { g, host, player, clue } = setup({ judging: "vote" }, [["a", "Ann"]]);
    host({ type: "clue/open", clueId: clue(0, 0) });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "a" });
    expect(view(g, "player", "a").vote?.canVote).toBe(true);
    expect(player({ type: "player/vote", playerId: "a", correct: true }).ok).toBe(true);
  });
});

describe("auto-host", () => {
  it("lets only the player in control pick, and only with auto-host on", () => {
    const off = setup();
    off.host({ type: "control/set", contestantId: "a" });
    expect(off.player({ type: "player/pick", playerId: "a", clueId: off.clue(0, 0) }).ok).toBe(false);

    const { g, host, player, clue } = setup({ autoHost: true });
    host({ type: "control/set", contestantId: "a" });
    expect(player({ type: "player/pick", playerId: "b", clueId: clue(0, 0) }).ok).toBe(false);
    expect(player({ type: "player/pick", playerId: "a", clueId: clue(1, 1) }).ok).toBe(true);
    expect(g.state.clue?.id).toBe(clue(1, 1));
    expect(g.state.clue?.autoUnlockAt).not.toBeNull(); // auto-host opens the buzzers by itself
  });

  it("waits longer for a picker who is online, then picks the cheapest clue of a random category", () => {
    const { g, host, clue, now } = setup({ autoHost: true });
    host({ type: "control/set", contestantId: "a" });
    expect(serverSteps(g.state, everyone, now()).auto!.delayMs).toBe(AUTO.pickMs);
    expect(serverSteps(g.state, new Set(["b"]), now()).auto!.delayMs).toBe(AUTO.quickPickMs);
    expect(pickClue(g.state, () => 0.99)).toBe(clue(1, 0));
  });

  it("walks a clue through: no buzz shows the answer, then back to the board", () => {
    const { g, host, clue, now } = setup({ autoHost: true });
    host({ type: "clue/open", clueId: clue(0, 0) });
    host({ type: "buzzers/unlock" });
    expect(serverSteps(g.state, everyone, now()).auto!.action()).toEqual({ type: "clue/reveal" });
    host({ type: "clue/reveal" });
    expect(serverSteps(g.state, everyone, now()).auto!.action()).toEqual({ type: "clue/close" });
  });

  it("lets the Daily Double player wager from their phone, with a default when they don't", () => {
    const { g, host, player, clue, now } = setup({ autoHost: true });
    g.state.dailyDoubles[0] = [clue(0, 1)];
    host({ type: "control/set", contestantId: "a" });
    host({ type: "clue/open", clueId: clue(0, 1) });
    expect(serverSteps(g.state, everyone, now()).auto!.action()).toEqual({ type: "dd/wager", amount: 200 });
    expect(player({ type: "player/ddWager", playerId: "b", amount: 100 }).ok).toBe(false);
    expect(player({ type: "player/ddWager", playerId: "a", amount: 150 }).ok).toBe(true);
    expect(g.state.clue?.dailyDouble?.wager).toBe(150);
  });

  it("moves on to Final when the round is done, and judges a Final nobody voted on by the typed answer", () => {
    const { g, host, player, clue, now } = setup({ autoHost: true, judging: "vote" });
    for (const [c, r] of [[0, 0], [0, 1], [1, 0], [1, 1]]) host({ type: "clue/skip", clueId: clue(c, r) });
    expect(serverSteps(g.state, everyone, now()).auto!.action()).toEqual({ type: "final/start" });
    host({ type: "score/set", contestantId: "a", score: 500 });
    host({ type: "final/start" });
    player({ type: "player/finalWager", playerId: "a", amount: 100 });
    host({ type: "final/showClue" });
    host({ type: "final/startTimer" });
    player({ type: "player/finalAnswer", playerId: "a", drawing: null, typed: "what is the nile" });
    host({ type: "final/close" });
    host({ type: "final/reveal", contestantId: "a" });
    expect(g.state.vote?.kind).toBe("final");
    expect(serverSteps(g.state, everyone, now()).vote!.action()).toEqual({ type: "final/judge", contestantId: "a", correct: true });
  });
});

describe("settings changes", () => {
  it("only change the fields that were sent (zod 4 partial would fill in every default)", async () => {
    const { hostIntentSchema } = await import("@/shared/protocol");
    const r = hostIntentSchema.parse({ type: "settings/update", settings: { judging: "vote", sound: { muted: true } } });
    expect(r).toEqual({ type: "settings/update", settings: { judging: "vote", sound: { muted: true } } });
    const { g, host } = setup({ autoHost: true, answerTimerSec: 12 });
    host(r as GameAction);
    expect(g.state.settings).toMatchObject({ autoHost: true, answerTimerSec: 12, judging: "vote" });
    expect(g.state.settings.sound.master).toBe(DEFAULT_SETTINGS.sound.master);
  });
});
