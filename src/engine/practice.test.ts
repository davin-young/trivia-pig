import { describe, expect, it } from "vitest";
import { makeRound, type BoardContent } from "@/shared/board";
import { serverSteps } from "@/server/autoHost";
import { buildResults } from "@/server/results";
import { GameHistory } from "./history";
import { DEFAULT_SETTINGS, PRACTICE_CLUE_ID, type GameAction, type Settings } from "./types";
import { buildView, PRACTICE_TEXT } from "./views";

function lobby(settings: Partial<Settings> = {}) {
  const r1 = makeRound("single", 2, [100, 200]);
  r1.categories.forEach((c, ci) => c.clues.forEach((q, qi) => ((q.text = `clue ${ci} ${qi}`), (q.answer = `secret ${ci}-${qi}`))));
  const board: BoardContent = { rounds: [r1], final: { category: "F", text: "final clue", answer: "The Nile" } };
  const setup = { board, settings: { ...DEFAULT_SETTINGS, ...settings } };
  const g = new GameHistory(setup);
  let t = 10_000;
  const host = (action: GameAction) => g.dispatch(action, "host:u1", (t += 10));
  const player = (action: GameAction) => g.dispatch(action, "player:x", (t += 10));
  for (const [id, name] of [["a", "Ann"], ["b", "Bob"], ["c", "Cy"]]) player({ type: "player/join", playerId: id, name, signature: null });
  return { g, setup, board, host, player, now: () => t };
}

describe("practice buzz", () => {
  it("runs the real buzzer from the lobby and goes back to the lobby", () => {
    const { g, host, player } = lobby();
    expect(host({ type: "practice/start" }).ok).toBe(true);
    expect(g.state.phase).toBe("clue");
    expect(g.state.clue).toMatchObject({ id: PRACTICE_CLUE_ID, practice: true, stage: "reading", value: 0 });

    // Pressing before the buzzers open is an early buzz, as on a real clue.
    player({ type: "player/buzz", playerId: "c" });
    expect(g.state.clue?.lockouts.c).toBeGreaterThan(0);

    expect(host({ type: "buzzers/unlock" }).ok).toBe(true);
    player({ type: "player/buzz", playerId: "a" });
    player({ type: "player/buzz", playerId: "b" });
    expect(g.state.clue).toMatchObject({ stage: "answering", answering: "a" });
    // Everyone who presses is in the order, so the host sees every phone work.
    expect(g.state.clue?.buzzes.map((b) => b.playerId)).toEqual(["a", "b"]);
    // No answer timer and no vote: there is nothing to answer.
    expect(g.state.timer).toBeNull();
    expect(g.state.vote ?? null).toBeNull();

    expect(host({ type: "clue/close" }).ok).toBe(true);
    expect(g.state.phase).toBe("lobby");
    expect(g.state.clue).toBeNull();
    expect(g.state.used).toEqual({});
  });

  it("leaves nothing behind for the scores, the stats or the results", () => {
    const { g, setup, host, player } = lobby({ judging: "vote" });
    host({ type: "practice/start" });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "a" });
    expect(g.state.vote ?? null).toBeNull();
    // Nothing to judge or reveal.
    expect(host({ type: "clue/judge", correct: true }).ok).toBe(false);
    expect(host({ type: "clue/judge", correct: false }).ok).toBe(false);
    expect(host({ type: "clue/reveal" }).ok).toBe(false);
    expect(host({ type: "clue/nobody" }).ok).toBe(false);
    host({ type: "clue/close" });
    expect(g.state.scores).toEqual({ a: 0, b: 0, c: 0 });
    expect(g.state.scoreEvents).toEqual([]);
    expect(g.state.buzzStats).toEqual({});
    expect(g.state.reactions ?? {}).toEqual({});
    const res = buildResults(setup, g.log);
    expect(res.speed).toEqual([]);
    expect(res.clueRows).toEqual([]);
  });

  it("goes again from the top, and the game starts only from the lobby", () => {
    const { g, host, player } = lobby();
    host({ type: "practice/start" });
    host({ type: "buzzers/unlock" });
    player({ type: "player/buzz", playerId: "a" });
    expect(host({ type: "practice/start" }).ok).toBe(true);
    expect(g.state.clue).toMatchObject({ stage: "reading", buzzes: [], answering: null });
    // Not a way into the game: starting, rounds and the Final wait for the lobby.
    expect(host({ type: "game/start", dailyDoubles: {} }).ok).toBe(false);
    expect(host({ type: "round/set", index: 0 }).ok).toBe(false);
    expect(host({ type: "final/start" }).ok).toBe(false);
    host({ type: "clue/close" });
    expect(host({ type: "game/start", dailyDoubles: {} }).ok).toBe(true);
    expect(g.state.phase).toBe("board");
    // And never in the middle of a game.
    expect(host({ type: "practice/start" }).ok).toBe(false);
  });

  it("is not offered while the game counts down to its start", () => {
    const { host, now } = lobby();
    host({ type: "game/countdown", endsAt: now() + 5000 });
    expect(host({ type: "practice/start" }).ok).toBe(false);
  });

  it("lets a late phone join although late joining is off", () => {
    const { g, host, player } = lobby({ allowLateJoin: false });
    host({ type: "practice/start" });
    expect(player({ type: "player/join", playerId: "d", name: "Di", signature: null }).ok).toBe(true);
    expect(g.state.players.d).toBeTruthy();
  });

  it("shows every screen a practice card and no board", () => {
    const { g, host } = lobby();
    host({ type: "practice/start" });
    for (const audience of ["display", "player", "host"] as const) {
      const v = buildView(g.state, { audience, code: "X", title: "", playerId: "a" });
      expect(v.clue).toMatchObject({ practice: true, text: PRACTICE_TEXT, category: "Practice" });
      if (audience !== "host") expect(v.board).toBeNull();
    }
    const real = lobby();
    real.host({ type: "game/start", dailyDoubles: {} });
    real.host({ type: "clue/open", clueId: real.board.rounds[0].categories[0].clues[0].id });
    expect(buildView(real.g.state, { audience: "player", code: "X", title: "", playerId: "a" }).clue?.practice).toBeUndefined();
  });

  it("is left alone by the auto-host", () => {
    const { g, host, now } = lobby({ autoHost: true });
    host({ type: "practice/start" });
    host({ type: "buzzers/unlock" });
    expect(serverSteps(g.state, new Set(["a", "b", "c"]), now()).auto).toBeUndefined();
  });

  it("is undone like any other step", () => {
    const { g, host } = lobby();
    const start = host({ type: "practice/start" });
    expect(start.ok).toBe(true);
    const seq = g.log.at(-1)!.seq;
    expect(g.setUndone(seq, true)).toBeTruthy();
    expect(g.state.phase).toBe("lobby");
    expect(g.state.clue).toBeNull();
  });
});
