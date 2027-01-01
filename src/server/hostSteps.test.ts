import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameHistory } from "@/engine/history";
import { DEFAULT_SETTINGS, type Settings } from "@/engine/types";
import { makeRound } from "@/shared/board";
import type { Ack, HostIntent } from "@/shared/protocol";
import { LiveGame, type GameManager, type GameSocket } from "./live";
import { hostHandlers, refusal } from "./socket";

const ink = { v: 1 as const, w: 600, h: 240, strokes: [{ c: "#fff", s: 8, p: [[1, 1, 0.5], [9, 9, 0.5]] as [number, number, number][] }] };

let games: LiveGame[] = [];
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const g of games) g.dispose();
  games = [];
  vi.useRealTimers();
});

function live(settings: Partial<Settings> = {}) {
  const round = makeRound("single", 2, [100, 200]);
  round.categories.forEach((c) => ((c.name = "Rivers"), c.clues.forEach((q) => ((q.text = "clue"), (q.answer = "Nile")))));
  const history = new GameHistory({ board: { rounds: [round], final: { category: "F", text: "t", answer: "a" } }, settings: { ...DEFAULT_SETTINGS, startCountdownSec: 0, lobbyGame: false, ...settings } });
  const game = new LiveGame("g1", "ABCDE", "owner", null, "Test", history, { scheduleEvict() {} } as unknown as GameManager);
  games.push(game);
  for (const [id, name] of [["a", "Ann"], ["b", "Bob"], ["c", "Cy"]]) game.dispatch({ type: "player/join", playerId: id, name, signature: settings.familyMode ? ink : null }, `player:${id}`);
  const sent: { event: string; body: unknown }[] = [];
  const as = (hostRole: "HOST" | "SCOREKEEPER") => ({ id: hostRole, data: { role: "host", gameId: "g1", code: "ABCDE", userId: "u", hostRole }, emit: (event: string, body: unknown) => sent.push({ event, body }), disconnect() {} }) as unknown as GameSocket;
  const socket = as("HOST");
  game.attach(socket);
  const call = (event: keyof typeof hostHandlers, payload: unknown, who = socket) => hostHandlers[event]!(game, who, payload as never) as Promise<Ack> | Ack;
  const act = (action: HostIntent, who = socket) => call("host:action", { action }, who);
  const clue = (cat: number, row: number) => round.categories[cat].clues[row].id;
  return { game, sent, call, act, clue, keeper: as("SCOREKEEPER") };
}

/** A clue with Ann in and her answer ruled right. */
async function answered(settings: Partial<Settings> = {}) {
  const x = live(settings);
  await x.act({ type: "game/start" });
  await x.act({ type: "clue/open", clueId: x.clue(0, 0) });
  x.game.dispatch({ type: "buzzers/unlock" }, "host:u");
  x.game.dispatch({ type: "player/buzz", playerId: "a" }, "player:a");
  await x.act({ type: "clue/judge", correct: true });
  return x;
}

describe("a ruling with nobody named", () => {
  it("is written down with the player who was answering", async () => {
    const { game } = await answered();
    expect(game.history.log.at(-1)?.action).toEqual({ type: "clue/judge", correct: true, playerId: "a" });
  });
});

describe("one press for many people", () => {
  async function judging() {
    const x = live();
    await x.act({ type: "game/start" });
    await x.act({ type: "clue/open", clueId: x.clue(0, 0), allPlay: true });
    await x.act({ type: "allPlay/close" });
    return x;
  }

  it("rules on several all-play answers with one message and one sound, and one undo", async () => {
    const { game, act, call, sent } = await judging();
    sent.length = 0;
    expect(await act({ type: "allPlay/judgeMany", contestantIds: ["a", "b", "b", "nobody"], correct: true })).toEqual({ ok: true });
    expect(game.state.scores).toMatchObject({ a: 100, b: 100, c: 0 });
    expect(sent.filter((s) => s.event === "state")).toHaveLength(1);
    expect(sent.filter((s) => s.event === "fx")).toHaveLength(1);
    expect(await call("host:undoLast", {})).toEqual({ ok: true, data: { undid: "2 rulings" } });
    expect(game.state.scores).toMatchObject({ a: 0, b: 0 });
  });

  it("does not turn over an answer that was ruled on already, and lets a scorekeeper do it", async () => {
    const { game, act, keeper } = await judging();
    await act({ type: "allPlay/judge", contestantId: "a", correct: false });
    expect(await act({ type: "allPlay/judgeMany", contestantIds: ["a", "b"], correct: true }, keeper)).toEqual({ ok: true });
    expect(game.state.scores).toMatchObject({ a: 0, b: 100 });
    expect(await act({ type: "allPlay/judgeMany", contestantIds: ["a", "b"], correct: true })).toMatchObject({ ok: false });
  });

  it("rules on Final answers only once they are up, and leaves paid ones alone", async () => {
    const { game, act } = live();
    await act({ type: "game/start" });
    await act({ type: "final/start" });
    await act({ type: "final/startTimer" });
    await act({ type: "final/close" });
    expect(await act({ type: "final/judgeMany", contestantIds: ["a", "b"], correct: true })).toMatchObject({ ok: false });
    await act({ type: "final/revealAll" });
    await act({ type: "final/judge", contestantId: "a", correct: false });
    expect(await act({ type: "final/judgeMany", contestantIds: ["a", "b"], correct: true })).toEqual({ ok: true });
    expect(game.state.final?.revealed).toMatchObject({ a: { judged: false }, b: { judged: true }, c: { judged: null } });
  });

  it("approves the drawings the host named and no others", async () => {
    const { game, act, keeper } = live({ familyMode: true });
    expect(await act({ type: "player/approveAll", playerIds: ["a", "b"] }, keeper)).toMatchObject({ ok: false });
    expect(await act({ type: "player/approveAll", playerIds: ["a", "b"] })).toEqual({ ok: true });
    expect(["a", "b", "c"].map((id) => game.state.players[id].signatureHidden)).toEqual([false, false, true]);
    expect(await act({ type: "player/approveAll", playerIds: ["a", "b"] })).toMatchObject({ ok: false });
  });
});

describe("back to the board by itself", () => {
  it("waits for the host unless a time is set", async () => {
    const { game } = await answered();
    vi.advanceTimersByTime(60_000);
    expect(game.state.phase).toBe("clue");
    expect(game.viewFor("host").clue?.returnAt).toBeUndefined();
  });

  it("goes back after the time set, and only the host's screen counts down", async () => {
    const { game } = await answered({ autoReturnSec: 5 });
    const at = game.viewFor("host").clue?.returnAt;
    expect(at).toBeGreaterThan(0);
    expect(game.viewFor("display").clue).not.toHaveProperty("returnAt");
    vi.advanceTimersByTime(3000);
    game.dispatch({ type: "score/adjust", contestantId: "b", delta: 100 }, "host:u"); // does not start it again
    expect(game.viewFor("host").clue?.returnAt).toBe(at);
    vi.advanceTimersByTime(1990);
    expect(game.state.phase).toBe("clue");
    vi.advanceTimersByTime(20);
    expect(game.state.phase).toBe("board");
  });

  it("stays when the host says so, and after the return was undone", async () => {
    const { game, call } = await answered({ autoReturnSec: 5 });
    expect(await call("host:stay", {})).toEqual({ ok: true });
    expect(await call("host:stay", {})).toMatchObject({ ok: false });
    vi.advanceTimersByTime(60_000);
    expect(game.state.phase).toBe("clue");
    game.dispatch({ type: "clue/close" }, "host:u");
    await call("host:undoLast", {});
    expect(game.state.phase).toBe("clue");
    vi.advanceTimersByTime(60_000);
    expect(game.state.phase).toBe("clue");
  });

  it("still goes back after 'nobody got it', and undoing that return stays on the clue", async () => {
    const { game, act, call, clue } = live();
    await act({ type: "game/start" });
    await act({ type: "clue/open", clueId: clue(0, 0) });
    await act({ type: "clue/nobody" });
    expect(game.viewFor("host").clue?.returnAt).toBeGreaterThan(0);
    vi.advanceTimersByTime(5000);
    expect(game.state.phase).toBe("board");
    expect(await call("host:undoLast", {})).toEqual({ ok: true, data: { undid: "Back to board" } });
    expect(game.viewFor("host").clue?.returnAt).toBeUndefined();
    vi.advanceTimersByTime(60_000);
    expect(game.state.phase).toBe("clue");
  });

  it("does not hurry a paused game, an all-play clue or auto-host's own pace", async () => {
    const paused = await answered({ autoReturnSec: 5 });
    await paused.act({ type: "game/pause", paused: true });
    vi.advanceTimersByTime(60_000);
    expect(paused.game.state.phase).toBe("clue");
    const all = live({ autoReturnSec: 5 });
    await all.act({ type: "game/start" });
    await all.act({ type: "clue/open", clueId: all.clue(0, 0), allPlay: true });
    await all.act({ type: "clue/reveal" });
    vi.advanceTimersByTime(60_000);
    expect(all.game.state.phase).toBe("clue");
  });
});

describe("changing an old ruling from the history", () => {
  it("is for hosts, and only for a ruling whose clue is over", async () => {
    const { game, call, act, keeper } = await answered();
    const seq = game.history.log.at(-1)!.seq;
    expect(await call("host:fixRuling", { seq, to: "wrong" })).toMatchObject({ ok: false });
    await act({ type: "clue/close" });
    expect(await call("host:fixRuling", { seq, to: "wrong" }, keeper)).toMatchObject({ ok: false });
    expect(await call("host:fixRuling", { seq, to: "wrong" })).toEqual({ ok: true });
    expect(game.state.scores.a).toBe(-100);
    expect(await call("host:undoLast", {})).toEqual({ ok: true, data: { undid: "Changed to wrong: Rivers $100: Ann" } });
    expect(game.state.scores.a).toBe(100);
    expect(await call("host:fixRuling", { seq: 1, to: "wrong" })).toMatchObject({ ok: false });
  });
});

describe("a refused step", () => {
  it("says why in words for that step", async () => {
    const { act, clue } = await answered();
    expect(await act({ type: "clue/open", clueId: clue(1, 1) })).toEqual({ ok: false, error: refusal("clue/open") });
    expect(await act({ type: "clue/reveal" })).toEqual({ ok: false, error: "That clue is already closed or answered." });
    expect(await act({ type: "clue/judge", correct: true })).toEqual({ ok: false, error: "Nobody is answering right now." });
  });
});

describe("the Final waits for the wagers", () => {
  async function final() {
    const x = live();
    await x.act({ type: "game/start" });
    for (const [id, score] of [["a", 500], ["b", 300], ["c", 100]] as const) x.game.dispatch({ type: "score/set", contestantId: id, score }, "host:u");
    await x.act({ type: "final/start" });
    return x;
  }

  it("keeps the clue and the timer back until everyone has wagered", async () => {
    const { game, act } = await final();
    const waiting = { ok: false, error: "Still waiting for a wager from Ann, Bob, Cy. Enter one for them, or mark them as no wager." };
    expect(await act({ type: "final/showClue" })).toEqual(waiting);
    expect(await act({ type: "final/startTimer" })).toEqual(waiting);
    expect(game.state.final?.stage).toBe("category");
    game.dispatch({ type: "player/finalWager", playerId: "a", amount: 500 }, "player:a");
    game.dispatch({ type: "player/finalWager", playerId: "b", amount: 0 }, "player:b");
    expect(await act({ type: "final/showClue" })).toMatchObject({ ok: false, error: expect.stringContaining("from Cy.") });
    game.dispatch({ type: "player/finalWager", playerId: "c", amount: 100 }, "player:c");
    expect(await act({ type: "final/showClue" })).toEqual({ ok: true });
    expect(await act({ type: "final/startTimer" })).toEqual({ ok: true });
    expect(game.state.final?.stage).toBe("writing");
  });

  it("goes on once the host has checked the rest off, which a scorekeeper may do too", async () => {
    const { game, act, keeper } = await final();
    game.dispatch({ type: "player/finalWager", playerId: "a", amount: 200 }, "player:a");
    expect(await act({ type: "final/noWager", contestantId: "b" })).toEqual({ ok: true });
    expect(await act({ type: "final/noWager", contestantId: "c" }, keeper)).toEqual({ ok: true });
    expect(await act({ type: "final/noWager", contestantId: "c" })).toMatchObject({ ok: false });
    expect(game.state.final).toMatchObject({ wagers: { a: 200, b: 0, c: 0 }, noWager: { b: true, c: true } });
    expect(await act({ type: "final/startTimer" })).toEqual({ ok: true });
    expect(game.state.final?.stage).toBe("writing");
  });

  it("does not wait for someone who has nothing to bet", async () => {
    const x = live();
    await x.act({ type: "game/start" });
    x.game.dispatch({ type: "score/set", contestantId: "a", score: 500 }, "host:u");
    x.game.dispatch({ type: "score/set", contestantId: "b", score: -100 }, "host:u");
    await x.act({ type: "final/start" });
    expect(await x.act({ type: "final/showClue" })).toMatchObject({ ok: false, error: expect.stringContaining("from Ann.") });
    x.game.dispatch({ type: "player/finalWager", playerId: "a", amount: 500 }, "player:a");
    expect(await x.act({ type: "final/showClue" })).toEqual({ ok: true });
  });

  it("names a crowd by its size", async () => {
    const x = live();
    for (const id of ["d", "e", "f"]) x.game.dispatch({ type: "player/join", playerId: id, name: id.toUpperCase(), signature: null }, `player:${id}`);
    await x.act({ type: "game/start" });
    for (const id of ["a", "b", "c", "d", "e", "f"]) x.game.dispatch({ type: "score/set", contestantId: id, score: 100 }, "host:u");
    await x.act({ type: "final/start" });
    expect(await x.act({ type: "final/showClue" })).toMatchObject({ ok: false, error: expect.stringContaining("from 6 players.") });
  });
});
