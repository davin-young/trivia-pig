import { describe, expect, it } from "vitest";
import { GameHistory } from "@/engine/history";
import { replay } from "@/engine/reducer";
import { DEFAULT_SETTINGS, type GameAction, type Settings, type Setup } from "@/engine/types";
import { makeRound } from "@/shared/board";
import { freshFirst } from "./boards";
import { gameKind, nextGameFrom, savedKind } from "./games";

const ink = { v: 1 as const, w: 600, h: 240, strokes: [{ c: "#fff", s: 8, p: [[1, 1, 0.5], [9, 9, 0.5]] as [number, number, number][] }] };
const board = { rounds: [makeRound("single", 2, [100, 200])], final: null };

function game(settings: Partial<Settings> = {}) {
  const setup: Setup = { board, settings: { ...DEFAULT_SETTINGS, ...settings } };
  const g = new GameHistory(setup);
  let t = 1000;
  const act = (action: GameAction) => expect(g.dispatch(action, "host:u", (t += 10)).ok).toBe(true);
  const join = (id: string, more: Partial<Extract<GameAction, { type: "player/join" }>> = {}) => act({ type: "player/join", playerId: id, name: id.toUpperCase(), signature: ink, ...more });
  const next = (players?: "keep" | "drop") => {
    const n = nextGameFrom(setup, g.log, players);
    return { ...n, state: replay({ board, settings: n.settings }, n.log) };
  };
  return { g, act, join, next };
}

describe("the next game in the same room", () => {
  it("keeps the settings in force, not the ones the game was made with", () => {
    const { act, next } = game();
    act({ type: "settings/update", settings: { answerTimerSec: 20, stealSec: 0 } });
    act({ type: "settings/update", settings: { sound: { ...DEFAULT_SETTINGS.sound, master: 0.3 } } });
    expect(next().settings).toMatchObject({ answerTimerSec: 20, stealSec: 0, finalTimerSec: 30, sound: { master: 0.3, music: true } });
  });

  it("does not bring Final wagers of any amount along", () => {
    const { next, act } = game({ finalAnyWager: true, finalEveryone: false });
    expect(next().settings).toMatchObject({ finalAnyWager: false, finalEveryone: false });
    act({ type: "settings/update", settings: { finalAnyWager: true } });
    expect(next("drop").settings.finalAnyWager).toBe(false);
  });

  it("starts everyone on zero, in their teams, in the same order", () => {
    const { act, join, next } = game({ mode: "team" });
    act({ type: "team/create", teamId: "t1", name: "Red", color: "#f00" });
    join("a", { teamId: "t1" });
    join("b");
    act({ type: "score/adjust", contestantId: "t1", delta: 500 });
    const { state } = next();
    expect(state.phase).toBe("lobby");
    expect(state.scores.t1).toBe(0);
    expect(state.playerOrder).toEqual(["a", "b"]);
    expect(state.players.a).toMatchObject({ teamId: "t1", signature: ink, signatureHidden: false });
  });

  it("does not ask the host to approve the same drawings again, and keeps a hidden one hidden", () => {
    const { act, join, next } = game({ familyMode: true });
    join("a");
    join("b");
    act({ type: "player/hideSignature", playerId: "a", hidden: false });
    const { state } = next();
    expect(state.players.a.signatureHidden).toBe(false);
    expect(state.players.b.signatureHidden).toBe(true);
  });

  it("a drawing the host hid stays hidden without family mode too", () => {
    const { act, join, next } = game();
    join("a");
    act({ type: "player/hideSignature", playerId: "a", hidden: true });
    expect(next().state.players.a.signatureHidden).toBe(true);
  });

  it("carries bans over, leaves kicked players out, and one Undo step cannot lift a ban", () => {
    const { act, join, next } = game();
    join("bad");
    join("ann");
    join("gone");
    act({ type: "player/ban", playerId: "bad" });
    act({ type: "player/kick", playerId: "gone" });
    const { state, log } = next();
    expect(state.players.bad).toMatchObject({ banned: true, removed: true, signature: null });
    expect(state.players.gone).toBeUndefined();
    expect(state.bannedNames).toEqual(["bad"]);
    expect(log.filter((e) => e.action.type === "player/join" && e.action.playerId === "bad")).toHaveLength(1);
    expect(log.every((e) => e.action.type === "player/join")).toBe(true);
    // The same rules as before: neither their old seat nor their name gets in, until the host says so.
    const g = new GameHistory({ board, settings: state.settings }, log);
    expect(g.dispatch({ type: "player/join", playerId: "bad", name: "Bad", signature: null }, "player:bad").ok).toBe(false);
    expect(g.dispatch({ type: "player/join", playerId: "new", name: "Bad", signature: null }, "player:new").ok).toBe(false);
    expect(g.dispatch({ type: "player/restore", playerId: "bad" }, "host:u").ok).toBe(true);
    expect(g.dispatch({ type: "player/join", playerId: "new", name: "Bad", signature: null }, "player:new").ok).toBe(true);
  });

  it("nobody who was in is turned away by a limit set after they joined", () => {
    const { act, join, next } = game({ mode: "team" });
    for (const id of ["t1", "t2"]) act({ type: "team/create", teamId: id, name: id, color: "#fff" });
    for (const id of ["a", "b", "c"]) join(id);
    join("w", { audience: true, signature: null });
    act({ type: "settings/update", settings: { maxPlayers: 1, maxTeams: 1, audience: false } });
    const { state } = next();
    expect(state.playerOrder).toEqual(["a", "b", "c", "w"]);
    expect(state.teams).toHaveLength(2);
    expect(state.players.w.audience).toBe(true);
  });

  it("practice bots come back as bots", () => {
    const { join, next } = game();
    join("bot_1", { bot: true, signature: null });
    expect(next().state.players.bot_1.bot).toBe(true);
  });

  it("with \"drop\", only the settings and the teams come along", () => {
    const { act, join, next } = game({ mode: "team" });
    act({ type: "team/create", teamId: "t1", name: "Red", color: "#f00" });
    join("a", { teamId: "t1" });
    act({ type: "settings/update", settings: { answerTimerSec: 22 } });
    const { state, settings } = next("drop");
    expect(settings.answerTimerSec).toBe(22);
    expect(state.teams.map((t) => t.name)).toEqual(["Red"]);
    expect(state.playerOrder).toEqual([]);
  });
});

describe("the Start game dialog", () => {
  it("takes the saved defaults for its choices only when the host saved those", () => {
    expect(savedKind({ gameDefaults: null })).toBeNull();
    expect(savedKind({ gameDefaults: { joinQrInGame: true } })).toBeNull();
    expect(savedKind({ gameDefaults: { mode: "team", everyoneAnswers: true } })).toEqual({ teams: true, everyone: true });
  });

  it("describes last time by the settings it ended with, and names the unusual ones", () => {
    const { g, act } = game({ mode: "team" });
    act({ type: "team/create", teamId: "t1", name: "Red", color: "#f00" });
    act({ type: "settings/update", settings: { everyoneAnswers: true, hideCode: true } });
    const row = { setup: { ...g.setup, quick: true }, actions: g.log } as unknown as Parameters<typeof gameKind>[0];
    expect(gameKind(row)).toEqual({ teams: true, everyone: true, quick: true, teamCount: 1, special: ["streamer mode"] });
  });

  it("lists boards never played first, then the ones played longest ago", () => {
    const at = (n: number | null) => ({ n, lastPlayedAt: n === null ? null : new Date(n) });
    expect(freshFirst([at(300), at(null), at(100)]).map((b) => b.n)).toEqual([null, 100, 300]);
  });
});
