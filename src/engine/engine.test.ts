import { describe, expect, it } from "vitest";
import { makeRound, type BoardContent } from "@/shared/board";
import { GameHistory } from "./history";
import { FINAL_WAGER_CEILING, finalWagersMissing, replay, resolveDailyDoubles } from "./reducer";
import { DEFAULT_SETTINGS, HARD_MAX_AUDIENCE, HARD_MAX_PLAYERS, storedSettings, type GameAction, type LogEntry, type Settings } from "./types";
import { buildView } from "./views";

function board(): BoardContent {
  const r1 = makeRound("single", 2, [100, 200]);
  const r2 = makeRound("double", 2, [200, 400]);
  for (const r of [r1, r2])
    r.categories.forEach((c, ci) => {
      c.name = `Cat ${ci}`;
      c.clues.forEach((q, qi) => {
        q.text = `clue ${ci}-${qi}`;
        q.answer = `answer ${ci}-${qi}`;
      });
    });
  return { rounds: [r1, r2], final: { category: "Final cat", text: "final clue", answer: "final answer" } };
}

function game(settings: Partial<Settings> = {}) {
  const b = board();
  const g = new GameHistory({ board: b, settings: { ...DEFAULT_SETTINGS, ...settings } });
  let t = 1_000;
  const host = (action: GameAction) => g.dispatch(action, "host:u1", (t += 10));
  const player = (action: GameAction, at?: number) => g.dispatch(action, `player:${"playerId" in action ? action.playerId : "?"}`, at ?? (t += 10));
  const clue = (round: number, cat: number, row: number) => b.rounds[round].categories[cat].clues[row].id;
  const now = () => t;
  const tick = (ms: number) => (t += ms);
  return { g, host, player, clue, now, tick, b };
}

/** The Final as it was before those rules became settings. */
const CLASSIC_FINAL: Partial<Settings> = { finalEveryone: false, finalAnyWager: false };

function withPlayers(settings: Partial<Settings> = {}, dd: Record<number, string[]> = {}) {
  const ctx = game(settings);
  ctx.player({ type: "player/join", playerId: "a", name: "Ann", signature: null });
  ctx.player({ type: "player/join", playerId: "b", name: "Bob", signature: null });
  ctx.player({ type: "player/join", playerId: "c", name: "Cy", signature: null });
  ctx.host({ type: "game/start", dailyDoubles: dd });
  return ctx;
}

describe("scoring", () => {
  it("adds value for correct and subtracts for incorrect; scores go negative", () => {
    const { g, host, player, clue } = withPlayers();
    host({ type: "clue/open", clueId: clue(0, 0, 1) });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "a" });
    host({ type: "clue/judge", correct: false });
    expect(g.state.scores.a).toBe(-200);
    player({ type: "player/buzz", playerId: "b" });
    host({ type: "clue/judge", correct: true });
    expect(g.state.scores.b).toBe(200);
    expect(g.state.controlId).toBe("b");
    expect(g.state.clue?.stage).toBe("revealed");
    host({ type: "clue/close" });
    expect(g.state.phase).toBe("board");
    expect(g.state.used[clue(0, 0, 1)]).toBe(true);
  });

  it("manual adjust and set", () => {
    const { g, host } = withPlayers();
    host({ type: "score/adjust", contestantId: "c", delta: 300 });
    host({ type: "score/set", contestantId: "a", score: -50 });
    expect(g.state.scores).toMatchObject({ a: -50, b: 0, c: 300 });
    expect(g.state.scoreEvents).toHaveLength(2);
  });

  it("team mode scores accrue to teams", () => {
    const ctx = game({ mode: "team" });
    ctx.host({ type: "team/create", teamId: "t1", name: "Red", color: "#f00" });
    ctx.host({ type: "team/create", teamId: "t2", name: "Blue", color: "#00f" });
    ctx.player({ type: "player/join", playerId: "a", name: "Ann", signature: null, teamId: "t1" });
    ctx.player({ type: "player/join", playerId: "b", name: "Bob", signature: null });
    ctx.host({ type: "team/assign", playerId: "b", teamId: "t2" });
    ctx.host({ type: "game/start", dailyDoubles: {} });
    ctx.host({ type: "clue/open", clueId: ctx.clue(0, 1, 0) });
    ctx.host({ type: "buzzers/unlock" });
    ctx.player({ type: "player/buzz", playerId: "a" });
    ctx.host({ type: "clue/judge", correct: true });
    expect(ctx.g.state.scores.t1).toBe(100);
    expect(ctx.g.state.scores.a).toBe(0);
    expect(ctx.g.state.controlId).toBe("t1");
  });
});

describe("buzzer ordering", () => {
  it("first buzz after unlock wins; later buzzes are recorded in order", () => {
    const { g, host, player, clue, now } = withPlayers();
    host({ type: "clue/open", clueId: clue(0, 0, 0) });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "c" }, now() + 1);
    player({ type: "player/buzz", playerId: "a" }, now() + 2);
    player({ type: "player/buzz", playerId: "b" }, now() + 3);
    expect(g.state.clue?.answering).toBe("c");
    expect(g.state.clue?.buzzes.map((b) => b.playerId)).toEqual(["c", "a", "b"]);
  });

  it("records every buzzer's reaction time, not only the winner's", () => {
    const { g, host, player, clue, now } = withPlayers();
    host({ type: "clue/open", clueId: clue(0, 0, 0) });
    host({ type: "buzzers/unlock" });
    const opened = now();
    player({ type: "player/buzz", playerId: "c" }, opened + 150);
    player({ type: "player/buzz", playerId: "a" }, opened + 240);
    expect(g.state.reactions?.c).toEqual({ buzzes: 1, totalMs: 150, fastestMs: 150 });
    expect(g.state.reactions?.a).toEqual({ buzzes: 1, totalMs: 240, fastestMs: 240 });
    expect(g.state.reactions?.b).toBeUndefined();
    expect(g.state.buzzStats.a).toBeUndefined(); // the awards still count only wins
  });

  it("buzzes before unlock are rejected and trigger an early-buzz lockout", () => {
    const { g, host, player, clue, now } = withPlayers({ earlyBuzzLockoutMs: 500 });
    host({ type: "clue/open", clueId: clue(0, 0, 0) });
    const early = now() + 1;
    player({ type: "player/buzz", playerId: "a" }, early);
    expect(g.state.clue?.answering).toBeNull();
    expect(g.state.clue?.lockouts.a).toBe(early + 500);
    host({ type: "buzzers/unlock" });
    const r1 = g.dispatch({ type: "player/buzz", playerId: "a" }, "player:a", early + 100);
    expect(r1.ok).toBe(false);
    const r2 = g.dispatch({ type: "player/buzz", playerId: "b" }, "player:b", early + 120);
    expect(r2.ok).toBe(true);
    expect(g.state.clue?.answering).toBe("b");
  });

  it("no lockout when the penalty is disabled", () => {
    const { g, host, player, clue } = withPlayers({ earlyBuzzLockoutMs: 0 });
    host({ type: "clue/open", clueId: clue(0, 0, 0) });
    const r = player({ type: "player/buzz", playerId: "a" });
    expect(r.ok).toBe(false);
    expect(g.state.clue?.lockouts).toEqual({});
  });

  it("wrong answerers cannot rebuzz unless allowed", () => {
    const { g, host, player, clue } = withPlayers({ allowRebuzz: false });
    host({ type: "clue/open", clueId: clue(0, 0, 0) });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "a" });
    host({ type: "clue/judge", correct: false });
    expect(player({ type: "player/buzz", playerId: "a" }).ok).toBe(false);
    expect(player({ type: "player/buzz", playerId: "b" }).ok).toBe(true);

    const two = withPlayers({ allowRebuzz: true });
    two.host({ type: "clue/open", clueId: two.clue(0, 0, 0) });
    two.host({ type: "buzzers/unlock" });
    two.player({ type: "player/buzz", playerId: "a" });
    two.host({ type: "clue/judge", correct: false });
    expect(two.player({ type: "player/buzz", playerId: "a" }).ok).toBe(true);
  });

  it("starts the answer timer on buzz", () => {
    const { g, host, player, clue, now } = withPlayers({ answerTimerSec: 5 });
    host({ type: "clue/open", clueId: clue(0, 0, 0) });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "a" });
    expect(g.state.timer?.endsAt).toBe(now() + 5000);
  });

  it("locked buzzers reject buzzes", () => {
    const { g, host, player, clue } = withPlayers({ earlyBuzzLockoutMs: 0 });
    host({ type: "clue/open", clueId: clue(0, 0, 0) });
    host({ type: "buzzers/unlock" });
    host({ type: "buzzers/lock" });
    expect(player({ type: "player/buzz", playerId: "a" }).ok).toBe(false);
    expect(g.state.clue?.answering).toBeNull();
  });
});

describe("wagers", () => {
  it("daily double: wager capped at max(score, round max)", () => {
    const ctx = game();
    const dd = ctx.clue(0, 1, 1);
    ctx.player({ type: "player/join", playerId: "a", name: "Ann", signature: null });
    ctx.host({ type: "game/start", dailyDoubles: { 0: [dd] } });
    ctx.host({ type: "clue/open", clueId: dd });
    expect(ctx.g.state.clue?.dailyDouble).toEqual({ contestantId: "a", wager: null });
    // display hides clue text until the wager is in
    const disp = buildView(ctx.g.state, { audience: "display", code: "X", title: "" });
    expect(disp.clue?.text).toBeNull();
    expect(ctx.host({ type: "dd/wager", amount: 201 }).ok).toBe(false); // round max is 200, score 0
    expect(ctx.host({ type: "dd/wager", amount: 200 }).ok).toBe(true);
    ctx.host({ type: "clue/judge", correct: true });
    expect(ctx.g.state.scores.a).toBe(200);
  });

  it("daily double: players cannot buzz", () => {
    const ctx = game();
    const dd = ctx.clue(0, 0, 0);
    ctx.player({ type: "player/join", playerId: "a", name: "Ann", signature: null });
    ctx.host({ type: "game/start", dailyDoubles: { 0: [dd] } });
    ctx.host({ type: "clue/open", clueId: dd });
    expect(ctx.host({ type: "buzzers/unlock" }).ok).toBe(false);
    expect(ctx.player({ type: "player/buzz", playerId: "a" }).ok).toBe(false);
  });

  it("classic Final rules: only positive scores play, and a wager is checked against the score", () => {
    const { g, host, player } = withPlayers(CLASSIC_FINAL);
    host({ type: "score/set", contestantId: "a", score: 500 });
    host({ type: "final/start" });
    expect(g.state.final?.eligible).toEqual(["a"]);
    expect(player({ type: "player/finalWager", playerId: "a", amount: 501 }).ok).toBe(false);
    expect(player({ type: "player/finalWager", playerId: "a", amount: -1 }).ok).toBe(false);
    expect(player({ type: "player/finalWager", playerId: "a", amount: 500 }).ok).toBe(true);
    // ineligible player (score 0) can't wager
    expect(player({ type: "player/finalWager", playerId: "b", amount: 0 }).ok).toBe(false);
  });

  it("random daily doubles respect count and avoid duplicates", () => {
    const b = board();
    let seed = 1;
    const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const dds = resolveDailyDoubles(b, { ...DEFAULT_SETTINGS, dailyDoublePlacement: "random", dailyDoublesSingle: 1, dailyDoublesDouble: 2 }, rand);
    expect(dds[0]).toHaveLength(1);
    expect(dds[1]).toHaveLength(2);
    expect(new Set(dds[1]).size).toBe(2);
  });
});

describe("undo history", () => {
  it("undoes any step (not just the last) and replays", () => {
    const { g, host, player, clue } = withPlayers();
    host({ type: "score/adjust", contestantId: "a", delta: 100 }); // will undo this one
    const target = g.log.at(-1)!.seq;
    host({ type: "clue/open", clueId: clue(0, 0, 0) });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "b" });
    host({ type: "clue/judge", correct: true });
    expect(g.state.scores).toMatchObject({ a: 100, b: 100 });
    g.setUndone(target, true);
    expect(g.state.scores).toMatchObject({ a: 0, b: 100 });
    expect(g.state.clue?.stage).toBe("revealed");
    g.setUndone(target, false); // redo
    expect(g.state.scores.a).toBe(100);
  });

  it("undoing an earlier step makes dependent later steps no-ops on replay", () => {
    const { g, host, player, clue } = withPlayers();
    host({ type: "clue/open", clueId: clue(0, 0, 0) });
    const openSeq = g.log.at(-1)!.seq;
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "a" });
    host({ type: "clue/judge", correct: true });
    g.setUndone(openSeq, true);
    expect(g.state.phase).toBe("board");
    expect(g.state.scores.a).toBe(0);
    expect(g.state.used[clue(0, 0, 0)]).toBeUndefined();
  });

  it("undoLast skips player actions and keeps version monotonic", () => {
    const { g, host, player, clue } = withPlayers();
    host({ type: "clue/open", clueId: clue(0, 0, 0) });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "a" });
    const v = g.state.version;
    const undone = g.undoLast();
    expect(undone?.action.type).toBe("buzzers/unlock");
    expect(g.state.version).toBeGreaterThan(v);
    expect(g.state.clue?.stage).toBe("reading");
  });

  it("rejected actions are not logged", () => {
    const { g, host } = withPlayers();
    const n = g.log.length;
    expect(host({ type: "clue/close" }).ok).toBe(false);
    expect(g.log.length).toBe(n);
  });
});

describe("back to lobby", () => {
  it("returns an untouched game to the lobby and keeps everyone, including a late joiner", () => {
    const { g, player, host } = withPlayers();
    player({ type: "player/join", playerId: "d", name: "Di", signature: null });
    expect(g.canReturnToLobby).toBe(true);
    expect(g.backToLobby()).toBe(true);
    expect(g.state.phase).toBe("lobby");
    expect(Object.keys(g.state.players).sort()).toEqual(["a", "b", "c", "d"]);
    expect(host({ type: "game/start", dailyDoubles: {} }).ok).toBe(true);
    expect(g.state.phase).toBe("board");
  });

  it("also clears the countdown that led to the start, so the game does not start again", () => {
    const { g, player, host, now } = game();
    player({ type: "player/join", playerId: "a", name: "Ann", signature: null });
    host({ type: "game/countdown", endsAt: now() + 5000 });
    host({ type: "game/start", dailyDoubles: {} });
    expect(g.state.phase).toBe("board");
    expect(g.backToLobby()).toBe(true);
    expect(g.state.phase).toBe("lobby");
    expect(g.state.startingAt).toBeNull();
    expect(host({ type: "game/countdown", endsAt: now() + 5000 }).ok).toBe(true);
  });

  it("refuses once a clue has been opened or points have moved", () => {
    const opened = withPlayers();
    opened.host({ type: "clue/open", clueId: opened.clue(0, 0, 0) });
    expect(opened.g.backToLobby()).toBe(false);
    expect(opened.g.state.phase).toBe("clue");

    const scored = withPlayers();
    scored.host({ type: "score/adjust", contestantId: "a", delta: 100 });
    expect(scored.g.backToLobby()).toBe(false);

    const lobby = game();
    expect(lobby.g.backToLobby()).toBe(false);
  });
});

describe("final jeopardy reveal flow", () => {
  function finalGame(settings: Partial<Settings> = CLASSIC_FINAL) {
    const ctx = withPlayers(settings);
    ctx.host({ type: "score/set", contestantId: "a", score: 1000 });
    ctx.host({ type: "score/set", contestantId: "b", score: 400 });
    ctx.host({ type: "score/set", contestantId: "c", score: -200 });
    ctx.host({ type: "final/start" });
    ctx.player({ type: "player/finalWager", playerId: "a", amount: 900 });
    ctx.player({ type: "player/finalWager", playerId: "b", amount: 400 });
    ctx.host({ type: "final/showClue" });
    ctx.host({ type: "final/startTimer" });
    const ink = { v: 1 as const, w: 800, h: 450, strokes: [{ c: "#ffffff", s: 8, p: [[1, 1, 0.5] as [number, number, number]] }] };
    ctx.player({ type: "player/finalAnswer", playerId: "a", drawing: ink });
    ctx.player({ type: "player/finalAnswer", playerId: "b", drawing: ink });
    return { ...ctx, ink };
  }

  it("excludes non-positive scores, reveals lowest first, applies wagers", () => {
    const { g, host } = finalGame();
    expect(g.state.final?.eligible).toEqual(["a", "b"]);
    host({ type: "final/close" });
    expect(g.state.final?.order).toEqual(["b", "a"]);

    // display can't see answers or wagers before reveal
    let disp = buildView(g.state, { audience: "display", code: "X", title: "" });
    expect(disp.final?.answers).toEqual({});
    expect(disp.final?.wagers).toEqual({});
    expect(disp.final?.answer).toBeNull();

    host({ type: "final/reveal", contestantId: "b" });
    disp = buildView(g.state, { audience: "display", code: "X", title: "" });
    expect(Object.keys(disp.final!.answers)).toEqual(["b"]);
    // can't show wager before judging
    expect(host({ type: "final/showWager", contestantId: "b" }).ok).toBe(false);
    host({ type: "final/judge", contestantId: "b", correct: false });
    host({ type: "final/showWager", contestantId: "b" });
    expect(g.state.scores.b).toBe(0);

    host({ type: "final/reveal", contestantId: "a" });
    host({ type: "final/judge", contestantId: "a", correct: true });
    disp = buildView(g.state, { audience: "display", code: "X", title: "" });
    expect(disp.final?.answer).toBe("final answer");
    host({ type: "final/showWager", contestantId: "a" });
    expect(g.state.scores.a).toBe(1900);
    expect(g.state.final?.stage).toBe("done");
    host({ type: "game/end" });
    expect(g.state.phase).toBe("finished");
  });

  it("rejects late answers after the timer (beyond grace)", () => {
    const { g, ink } = finalGame();
    const endsAt = g.state.final!.endsAt!;
    const late = g.dispatch({ type: "player/finalAnswer", playerId: "a", drawing: ink }, "player:a", endsAt + 5000);
    expect(late.ok).toBe(false);
  });

  it("by default everyone plays the Final and nobody can wager more than they have", () => {
    const { g, host, player } = withPlayers();
    host({ type: "score/set", contestantId: "a", score: 500 });
    host({ type: "score/set", contestantId: "c", score: -200 });
    host({ type: "final/start" });
    expect(g.state.final?.eligible).toEqual(["a", "b", "c"]);
    expect(player({ type: "player/finalWager", playerId: "a", amount: 501 }).ok).toBe(false);
    expect(player({ type: "player/finalWager", playerId: "a", amount: 500 }).ok).toBe(true);
    // Nothing, or less than nothing: they play, for $0. Nobody wins the game from there.
    expect(player({ type: "player/finalWager", playerId: "b", amount: 1 }).ok).toBe(false);
    expect(player({ type: "player/finalWager", playerId: "c", amount: 6000 }).ok).toBe(false);
    expect(player({ type: "player/finalWager", playerId: "b", amount: 0 }).ok).toBe(true);
    expect(host({ type: "final/hostWager", contestantId: "c", amount: 100 }).ok).toBe(false);
    expect(buildView(g.state, { audience: "player", code: "X", title: "", playerId: "c" }).me).toMatchObject({ finalEligible: true, finalMaxWager: 0, finalWager: null });
    expect(buildView(g.state, { audience: "player", code: "X", title: "", playerId: "a" }).me).toMatchObject({ finalMaxWager: 500, finalWager: 500 });
  });

  it("the Final waits for the wager of everyone who has something to bet", () => {
    const { g, host, player } = withPlayers();
    host({ type: "score/set", contestantId: "a", score: 500 });
    host({ type: "score/set", contestantId: "b", score: 300 });
    expect(finalWagersMissing(g.state)).toEqual([]); // not in the Final yet
    host({ type: "final/start" });
    // Cy has no points, so there is nothing to wait for from him.
    expect(finalWagersMissing(g.state)).toEqual(["a", "b"]);
    expect(buildView(g.state, { audience: "host", code: "X", title: "" }).final).toMatchObject({ waitingOn: ["a", "b"], noWager: {} });
    player({ type: "player/finalWager", playerId: "a", amount: 200 });
    expect(finalWagersMissing(g.state)).toEqual(["b"]);

    // The host checks Bob off: he plays for $0 and is not waited for.
    host({ type: "final/noWager", contestantId: "b" });
    expect(finalWagersMissing(g.state)).toEqual([]);
    expect(g.state.final).toMatchObject({ wagers: { a: 200, b: 0 }, noWager: { b: true } });
    expect(buildView(g.state, { audience: "display", code: "X", title: "" }).final).toMatchObject({ waitingOn: [], noWager: { b: true }, hasWager: { a: true, b: true, c: false } });
    expect(buildView(g.state, { audience: "player", code: "X", title: "", playerId: "b" }).me).toMatchObject({ finalNoWager: true, finalWager: 0 });
    // Not twice, not over a wager that is in, and not for someone who is not playing.
    expect(host({ type: "final/noWager", contestantId: "b" }).ok).toBe(false);
    expect(host({ type: "final/noWager", contestantId: "a" }).ok).toBe(false);
    expect(host({ type: "final/noWager", contestantId: "nobody" }).ok).toBe(false);

    // Bob turns up after all: his own wager takes the place of the mark.
    player({ type: "player/finalWager", playerId: "b", amount: 300 });
    expect(g.state.final).toMatchObject({ wagers: { a: 200, b: 300 }, noWager: {} });
    expect(buildView(g.state, { audience: "player", code: "X", title: "", playerId: "b" }).me).toMatchObject({ finalNoWager: false, finalWager: 300 });

    host({ type: "final/showClue" });
    host({ type: "final/startTimer" });
    expect(finalWagersMissing(g.state)).toEqual([]);
    host({ type: "final/close" });
    // Wagers are closed with the answers.
    expect(host({ type: "final/noWager", contestantId: "c" }).ok).toBe(false);
    expect(replay(g.setup, g.log)).toMatchObject({ scores: g.state.scores, final: g.state.final });
  });

  it("someone checked off as no wager plays the Final for nothing", () => {
    const { g, host } = withPlayers();
    host({ type: "score/set", contestantId: "a", score: 500 });
    host({ type: "final/start" });
    host({ type: "final/noWager", contestantId: "a" });
    host({ type: "final/startTimer" });
    host({ type: "final/close" });
    host({ type: "final/reveal", contestantId: "a" });
    host({ type: "final/judge", contestantId: "a", correct: true });
    host({ type: "final/showWager", contestantId: "a" });
    expect(g.state.scores.a).toBe(500);
  });

  it("with the setting on, a Final wager can be any amount", () => {
    const { g, host, player } = withPlayers({ finalAnyWager: true });
    host({ type: "score/set", contestantId: "a", score: 500 });
    host({ type: "score/set", contestantId: "c", score: -200 });
    host({ type: "final/start" });
    expect(g.state.final?.eligible).toEqual(["a", "b", "c"]);
    // More than the score, from zero, and from below zero.
    expect(player({ type: "player/finalWager", playerId: "a", amount: 5000 }).ok).toBe(true);
    expect(player({ type: "player/finalWager", playerId: "b", amount: 300 }).ok).toBe(true);
    expect(player({ type: "player/finalWager", playerId: "c", amount: 1000 }).ok).toBe(true);
    expect(player({ type: "player/finalWager", playerId: "c", amount: -1 }).ok).toBe(false);
    expect(player({ type: "player/finalWager", playerId: "c", amount: FINAL_WAGER_CEILING + 1 }).ok).toBe(false);
    expect(buildView(g.state, { audience: "player", code: "X", title: "", playerId: "c" }).me).toMatchObject({ finalEligible: true, finalMaxWager: FINAL_WAGER_CEILING, finalWager: 1000 });

    host({ type: "final/startTimer" });
    host({ type: "final/close" });
    host({ type: "final/reveal", contestantId: "c" });
    host({ type: "final/judge", contestantId: "c", correct: true });
    host({ type: "final/showWager", contestantId: "c" });
    expect(g.state.scores.c).toBe(800);
    host({ type: "final/reveal", contestantId: "a" });
    host({ type: "final/judge", contestantId: "a", correct: false });
    host({ type: "final/showWager", contestantId: "a" });
    expect(g.state.scores.a).toBe(-4500);
  });

  it("a game saved before the Final rules were settings keeps the rules it was played under", () => {
    expect(storedSettings({ mode: "solo" })).toMatchObject({ finalEveryone: false, finalAnyWager: false });
    expect(storedSettings(undefined)).toMatchObject({ finalEveryone: false, finalAnyWager: false });
    expect(storedSettings({ finalEveryone: true, finalAnyWager: true })).toMatchObject({ finalEveryone: true, finalAnyWager: true });
    expect(DEFAULT_SETTINGS).toMatchObject({ finalEveryone: true, finalAnyWager: false });
  });

  it("the host can put the correct answer on the big screen once answers are closed, and take it off again", () => {
    const { g, host } = finalGame();
    const shown = () => buildView(g.state, { audience: "display", code: "X", title: "" }).final?.answer;
    // While people are still writing it would give the answer away.
    expect(host({ type: "final/showAnswer", show: true }).ok).toBe(false);
    host({ type: "final/close" });
    expect(shown()).toBeNull();
    expect(host({ type: "final/showAnswer", show: true }).ok).toBe(true);
    expect(shown()).toBe("final answer");
    expect(buildView(g.state, { audience: "player", code: "X", title: "", playerId: "a" }).final?.answer).toBe("final answer");
    expect(host({ type: "final/showAnswer", show: true }).ok).toBe(false);
    expect(host({ type: "final/showAnswer", show: false }).ok).toBe(true);
    expect(shown()).toBeNull();
  });

  it("a Final ruling can be taken back before the wager is shown", () => {
    const { g, host } = finalGame();
    host({ type: "final/close" });
    // Nothing to undo until there is a ruling.
    expect(g.undoFinalRuling("b")).toBe(false);
    host({ type: "final/reveal", contestantId: "b" });
    expect(g.undoFinalRuling("b")).toBe(false);
    host({ type: "final/judge", contestantId: "b", correct: true }); // meant to press wrong
    expect(g.undoFinalRuling("b")).toBe(true);
    expect(g.state.final?.revealed.b).toEqual({ answer: true, judged: null, wager: false });
    expect(g.state.scores.b).toBe(400);
    host({ type: "final/judge", contestantId: "b", correct: false });
    host({ type: "final/showWager", contestantId: "b" });
    expect(g.state.scores.b).toBe(0);
  });

  it("a Final ruling can be taken back after the points were given, without touching anyone else", () => {
    const { g, host } = finalGame();
    host({ type: "final/close" });
    for (const id of ["b", "a"]) {
      host({ type: "final/reveal", contestantId: id });
      host({ type: "final/judge", contestantId: id, correct: true });
      host({ type: "final/showWager", contestantId: id });
    }
    expect(g.state.scores).toMatchObject({ a: 1900, b: 800 });
    expect(g.state.final?.stage).toBe("done");

    // Bob was ruled right by mistake.
    expect(g.undoFinalRuling("b")).toBe(true);
    expect(g.state.scores).toMatchObject({ a: 1900, b: 400 });
    expect(g.state.final?.revealed.b).toEqual({ answer: true, judged: null, wager: false });
    expect(g.state.final?.revealed.a).toEqual({ answer: true, judged: true, wager: true });
    expect(g.state.final?.stage).toBe("reveal");
    // The points that were taken back leave no trace in the score history.
    expect(g.state.scoreEvents.filter((e) => e.contestantId === "b" && e.kind.startsWith("final"))).toEqual([]);

    host({ type: "final/judge", contestantId: "b", correct: false });
    host({ type: "final/showWager", contestantId: "b" });
    expect(g.state.scores).toMatchObject({ a: 1900, b: 0 });
    expect(g.state.final?.stage).toBe("done");
    expect(g.undoFinalRuling("nobody")).toBe(false);
  });

  it("every answer can go up at once, and one can still be made big", () => {
    const { g, host } = finalGame({});
    const disp = () => buildView(g.state, { audience: "display", code: "X", title: "" }).final!;
    // Not while people are still writing.
    expect(host({ type: "final/revealAll" }).ok).toBe(false);
    host({ type: "final/close" });
    expect(disp()).toMatchObject({ wall: false, answers: {}, wagers: {} });

    expect(host({ type: "final/revealAll" }).ok).toBe(true);
    expect(g.state.final).toMatchObject({ stage: "reveal", wall: true, current: null });
    expect(Object.keys(disp().answers).sort()).toEqual(["a", "b"]);
    // Wagers stay hidden until the host reveals them, and so does the correct response.
    expect(disp()).toMatchObject({ wall: true, wagers: {}, answer: null });
    // Nothing more to show.
    expect(host({ type: "final/revealAll" }).ok).toBe(false);

    // Rulings in any order, with nobody's answer shown first one by one.
    expect(host({ type: "final/judge", contestantId: "a", correct: true }).ok).toBe(true);
    expect(host({ type: "final/judge", contestantId: "c", correct: false }).ok).toBe(true);
    expect(g.state.final?.revealed).toMatchObject({ a: { judged: true, wager: false }, b: { judged: null }, c: { judged: false } });
    expect(g.state.scores).toMatchObject({ a: 1000, b: 400, c: -200 });

    // One answer made big, then back to all of them: the rulings stay.
    expect(host({ type: "final/reveal", contestantId: "b" }).ok).toBe(true);
    expect(g.state.final).toMatchObject({ wall: false, current: "b" });
    expect(host({ type: "final/revealAll" }).ok).toBe(true);
    expect(g.state.final).toMatchObject({ wall: true, current: null });
    expect(g.state.final?.revealed.a).toEqual({ answer: true, judged: true, wager: false });

    // A ruling can be taken back while every answer is up.
    expect(g.undoFinalRuling("a")).toBe(true);
    expect(g.state.final).toMatchObject({ wall: true, revealed: { a: { answer: true, judged: null, wager: false }, c: { judged: false } } });
  });

  it("a typed answer is shown with the drawing", () => {
    const { g, host, player, ink } = finalGame({});
    player({ type: "player/finalAnswer", playerId: "a", drawing: ink, typed: "What is NORAD?" });
    host({ type: "final/close" });
    const disp = () => buildView(g.state, { audience: "display", code: "X", title: "" }).final!;
    expect(disp().typed).toEqual({});
    host({ type: "final/revealAll" });
    expect(disp().typed).toEqual({ a: "What is NORAD?" });
    expect(Object.keys(disp().answers).sort()).toEqual(["a", "b"]);
  });

  it("answers shown one at a time can be joined by the rest", () => {
    const { g, host } = finalGame({});
    host({ type: "final/close" });
    host({ type: "final/reveal", contestantId: "c" });
    host({ type: "final/judge", contestantId: "c", correct: false });
    host({ type: "final/showWager", contestantId: "c" });
    expect(host({ type: "final/revealAll" }).ok).toBe(true);
    expect(g.state.final?.revealed).toEqual({
      a: { answer: true, judged: null, wager: false },
      b: { answer: true, judged: null, wager: false },
      c: { answer: true, judged: false, wager: true },
    });
    // The Final is over only when every wager has been revealed.
    expect(g.state.final?.stage).toBe("reveal");
  });

  it("undoing a ruling leaves the rulings of an earlier try at the Final alone", () => {
    const { g, host } = finalGame();
    host({ type: "final/close" });
    host({ type: "final/reveal", contestantId: "b" });
    host({ type: "final/judge", contestantId: "b", correct: true });
    const firstTry = g.log.at(-1)!.seq;
    host({ type: "round/set", index: 1 });
    host({ type: "final/start" });
    host({ type: "final/startTimer" });
    host({ type: "final/close" });
    host({ type: "final/reveal", contestantId: "b" });
    host({ type: "final/judge", contestantId: "b", correct: true });
    expect(g.undoFinalRuling("b")).toBe(true);
    expect(g.log.find((e) => e.seq === firstTry)?.undone).toBeFalsy();
    expect(g.state.final?.revealed.b?.judged).toBeNull();
  });
});

describe("the join QR during the game", () => {
  it("goes away when the game starts unless the host keeps it, and follows the setting mid-game", () => {
    const off = withPlayers();
    expect(off.g.state.showJoinQr).toBe(false);
    const on = withPlayers({ joinQrInGame: true });
    expect(on.g.state.showJoinQr).toBe(true);
    expect(buildView(on.g.state, { audience: "display", code: "X", title: "" }).showJoinQr).toBe(true);

    off.host({ type: "settings/update", settings: { joinQrInGame: true } });
    expect(off.g.state).toMatchObject({ showJoinQr: true, settings: { joinQrInGame: true } });
    off.host({ type: "settings/update", settings: { joinQrInGame: false } });
    expect(off.g.state.showJoinQr).toBe(false);
    // Another setting changing leaves it alone.
    on.host({ type: "settings/update", settings: { reactions: false } });
    expect(on.g.state.showJoinQr).toBe(true);
    // Settings saved before this one existed keep the old behaviour.
    expect(storedSettings({ mode: "solo" }).joinQrInGame).toBe(false);
  });
});

describe("a break in the middle of the game", () => {
  it("players can redraw their name and face during a break", () => {
    const { g, host, player } = withPlayers();
    const ink = { v: 1 as const, w: 600, h: 240, strokes: [{ c: "#ffffff", s: 8, p: [[1, 1, 0.5] as [number, number, number]] }] };
    host({ type: "break/set", on: true });
    expect(player({ type: "player/signature", playerId: "a", signature: ink, avatar: ink }).ok).toBe(true);
    expect(g.state.players.a).toMatchObject({ signature: ink, avatar: ink });
    const seen = buildView(g.state, { audience: "display", code: "X", title: "" }).players.find((p) => p.id === "a");
    expect(seen).toMatchObject({ signature: ink, avatar: ink });
  });

  it("sends every screen to the lobby between clues, and the game carries on after", () => {
    const { g, host, player, clue } = withPlayers();
    const view = (audience: "display" | "player" | "host") => buildView(g.state, { audience, code: "X", title: "", playerId: "a" });
    // Not before the game has started.
    const lobby = game();
    expect(lobby.host({ type: "break/set", on: true }).ok).toBe(false);

    host({ type: "score/set", contestantId: "a", score: 300 });
    expect(host({ type: "break/set", on: true }).ok).toBe(true);
    expect(host({ type: "break/set", on: true }).ok).toBe(false);
    for (const who of ["display", "player", "host"] as const) expect(view(who)).toMatchObject({ onBreak: true, phase: "board", scores: { a: 300 } });
    // Nothing can be played while everyone is in the lobby.
    expect(host({ type: "clue/open", clueId: clue(0, 0, 0) }).ok).toBe(false);
    // People can still come in.
    expect(player({ type: "player/join", playerId: "d", name: "Di", signature: null }).ok).toBe(true);

    expect(host({ type: "break/set", on: false }).ok).toBe(true);
    expect(view("display").onBreak).toBe(false);
    expect(host({ type: "clue/open", clueId: clue(0, 0, 0) }).ok).toBe(true);
    // A clue is never interrupted.
    expect(host({ type: "break/set", on: true }).ok).toBe(false);
  });

  it("ends by itself when the host starts the next round, the Final, or ends the game", () => {
    for (const next of [{ type: "round/set", index: 1 }, { type: "final/start" }, { type: "game/end" }] as GameAction[]) {
      const { g, host } = withPlayers();
      host({ type: "break/set", on: true });
      expect(host(next).ok).toBe(true);
      expect(g.state.onBreak).toBe(false);
    }
  });

  it("is not possible during the Final or after the game", () => {
    const { host } = withPlayers();
    host({ type: "final/start" });
    expect(host({ type: "break/set", on: true }).ok).toBe(false);
    host({ type: "game/end" });
    expect(host({ type: "break/set", on: true }).ok).toBe(false);
  });
});

describe("views never leak answers", () => {
  it("display/player views omit unrevealed answers and unopened clue text", () => {
    const { g, host, player, clue } = withPlayers();
    host({ type: "clue/open", clueId: clue(0, 0, 0) });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "a" });
    for (const audience of ["display", "player"] as const) {
      const v = buildView(g.state, { audience, code: "X", title: "", playerId: "a" });
      const json = JSON.stringify(v);
      expect(v.clue?.answer).toBeNull();
      expect(json).not.toContain("answer 0-0");
      expect(json).not.toContain("clue 1-1"); // unopened clue
      expect(json).not.toContain("final answer");
      expect(v.host).toBeUndefined();
    }
    const hostView = buildView(g.state, { audience: "host", code: "X", title: "" });
    expect(hostView.clue?.answer).toBe("answer 0-0");
    host({ type: "clue/reveal" });
    expect(buildView(g.state, { audience: "display", code: "X", title: "" }).clue?.answer).toBe("answer 0-0");
  });

  it("player me.canBuzz reflects state", () => {
    const { g, host, clue } = withPlayers();
    host({ type: "clue/open", clueId: clue(0, 0, 0) });
    expect(buildView(g.state, { audience: "player", code: "X", title: "", playerId: "a" }).me?.canBuzz).toBe(false);
    host({ type: "buzzers/unlock" });
    expect(buildView(g.state, { audience: "player", code: "X", title: "", playerId: "a" }).me?.canBuzz).toBe(true);
  });
});

describe("lobby & players", () => {
  it("respects lobby lock, max players, late joins and bans", () => {
    const ctx = game({ maxPlayers: 2, allowLateJoin: false });
    expect(ctx.player({ type: "player/join", playerId: "a", name: "Ann", signature: null }).ok).toBe(true);
    ctx.host({ type: "lobby/lock", locked: true });
    expect(ctx.player({ type: "player/join", playerId: "b", name: "Bob", signature: null }).ok).toBe(false);
    ctx.host({ type: "lobby/lock", locked: false });
    expect(ctx.player({ type: "player/join", playerId: "b", name: "Bob", signature: null }).ok).toBe(true);
    expect(ctx.player({ type: "player/join", playerId: "c", name: "Cy", signature: null }).ok).toBe(false);
    ctx.host({ type: "player/ban", playerId: "b" });
    expect(ctx.player({ type: "player/join", playerId: "d", name: " bob ", signature: null }).ok).toBe(false);
    // reconnect keeps score and spot
    ctx.host({ type: "score/adjust", contestantId: "a", delta: 300 });
    expect(ctx.player({ type: "player/join", playerId: "a", name: "Ann", signature: null }).ok).toBe(true);
    expect(ctx.g.state.scores.a).toBe(300);
    expect(ctx.g.state.players.a.index).toBe(0);
    ctx.host({ type: "game/start", dailyDoubles: {} });
    expect(ctx.player({ type: "player/join", playerId: "e", name: "Eve", signature: null }).ok).toBe(false);
  });
});

describe("ids that name Object.prototype members", () => {
  const BAD = ["__proto__", "constructor", "prototype", "toString"];
  const clean = () => {
    const proto = Object.prototype as Record<string, unknown>;
    const ctor = Object as unknown as Record<string, unknown>;
    return ["name", "removed", "banned", "signature", "signatureHidden", "teamId", "wager", "judged", "answer"].every((k) => !(k in proto) && (k === "name" || !(k in ctor)));
  };

  it("are rejected by every action that looks a player, score or team up by id", () => {
    const { g, host, player, clue } = withPlayers({ mode: "solo" });
    host({ type: "team/create", teamId: "t1", name: "Red", color: "#f00" });
    for (const id of BAD) {
      const actions: GameAction[] = [
        { type: "player/rename", playerId: id, name: "x" },
        { type: "player/hideSignature", playerId: id, hidden: true },
        { type: "player/resetSignature", playerId: id },
        { type: "player/kick", playerId: id },
        { type: "player/ban", playerId: id },
        { type: "player/restore", playerId: id },
        { type: "team/assign", playerId: id, teamId: "t1" },
        { type: "team/autoBalance", assignments: { [id]: "t1" } },
        { type: "player/signature", playerId: id, signature: null },
        { type: "player/cheer", playerId: id, contestantId: "a" },
        { type: "player/buzz", playerId: id },
        { type: "score/adjust", contestantId: id, delta: 5 },
        { type: "score/set", contestantId: id, score: 5 },
        { type: "control/set", contestantId: id },
      ];
      for (const action of actions) {
        const res = action.type.startsWith("player/") && !["player/rename", "player/hideSignature", "player/resetSignature", "player/kick", "player/ban", "player/restore"].includes(action.type) ? player(action) : host(action);
        // autoBalance succeeds as a whole; it just skips the id.
        if (action.type !== "team/autoBalance") expect(res.ok, `${action.type} ${id}`).toBe(false);
      }
    }
    expect(player({ type: "player/join", playerId: "__proto__", name: "Eve", signature: null }).ok).toBe(false);
    expect(host({ type: "team/create", teamId: "__proto__", name: "Evil", color: "#000" }).ok).toBe(false);
    // Final: a wager reveal for an id that is not a contestant.
    host({ type: "score/adjust", contestantId: "a", delta: 100 });
    host({ type: "final/start" });
    host({ type: "final/showClue" });
    host({ type: "final/startTimer" });
    host({ type: "final/close" });
    host({ type: "final/reveal", contestantId: "a" });
    for (const id of BAD) {
      expect(host({ type: "final/judge", contestantId: id, correct: true }).ok).toBe(false);
      expect(host({ type: "final/showWager", contestantId: id }).ok).toBe(false);
      expect(host({ type: "final/hostWager", contestantId: id, amount: 0 }).ok).toBe(false);
    }
    expect(clean()).toBe(true);
    expect(Object.keys(g.state.players)).toEqual(["a", "b", "c"]);
    expect(Object.keys(g.state.scores).sort()).toEqual(["a", "b", "c", "t1"]);
    void clue;
  });

  it("are skipped when an old saved log is replayed", () => {
    const b = board();
    const entry = (seq: number, action: GameAction): LogEntry => ({ seq, at: 1000 + seq, by: "host:u1", action });
    const log: LogEntry[] = [
      entry(1, { type: "player/join", playerId: "a", name: "Ann", signature: null }),
      entry(2, { type: "player/rename", playerId: "__proto__", name: "pwned" }),
      entry(3, { type: "player/kick", playerId: "constructor" }),
      entry(4, { type: "player/ban", playerId: "__proto__" }),
      entry(5, { type: "score/adjust", contestantId: "__proto__", delta: 100 }),
      entry(6, { type: "player/rename", playerId: "a", name: "Anna" }),
    ];
    const g = new GameHistory({ board: b, settings: DEFAULT_SETTINGS }, log);
    expect(clean()).toBe(true);
    expect(g.state.players.a.name).toBe("Anna");
    expect(g.state.bannedNames).toEqual([]);
    expect(g.state.scoreEvents).toEqual([]);
    expect(({} as { name?: string }).name).toBeUndefined();
  });
});

describe("hard limits on a room", () => {
  it("applies a ceiling to players and audience while the host's own limit is 0", () => {
    const ctx = game({ maxPlayers: 0, maxAudience: 0 });
    for (let i = 0; i < HARD_MAX_PLAYERS; i++) ctx.player({ type: "player/join", playerId: `p${i}`, name: `P${i}`, signature: null });
    expect(ctx.player({ type: "player/join", playerId: "extra", name: "Extra", signature: null }).ok).toBe(false);
    ctx.host({ type: "player/kick", playerId: "p0" });
    expect(ctx.player({ type: "player/join", playerId: "extra", name: "Extra", signature: null }).ok).toBe(true);
    // An explicit limit from the host still wins.
    ctx.host({ type: "settings/update", settings: { maxPlayers: HARD_MAX_PLAYERS + 1 } });
    expect(ctx.player({ type: "player/join", playerId: "one-more", name: "One More", signature: null }).ok).toBe(true);

    const crowd = game();
    const s = crowd.g.state;
    for (let i = 0; i < HARD_MAX_AUDIENCE; i++) {
      s.players[`w${i}`] = { id: `w${i}`, name: `W${i}`, signature: null, signatureHidden: false, teamId: null, joinedAt: 0, index: i, removed: false, banned: false, audience: true };
      s.playerOrder.push(`w${i}`);
    }
    expect(crowd.player({ type: "player/join", playerId: "w-extra", name: "Extra", signature: null, audience: true }).ok).toBe(false);
  });
});

