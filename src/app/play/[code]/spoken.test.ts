import { describe, expect, it } from "vitest";
import { GameHistory } from "@/engine/history";
import { buildView } from "@/engine/views";
import { DEFAULT_SETTINGS, type GameAction, type Settings } from "@/engine/types";
import { makeRound } from "@/shared/board";
import { spokenScore, spokenState } from "./spoken";

function game(settings: Partial<Settings> = {}) {
  const board = { rounds: [makeRound("single", 1, [100, 200])], final: { category: "Pigs", text: "Final clue text", answer: "final secret" } };
  board.rounds[0].categories[0].name = "Farm";
  for (const q of board.rounds[0].categories[0].clues) Object.assign(q, { text: "It says oink", answer: "a secret pig" });
  const g = new GameHistory({ board, settings: { ...DEFAULT_SETTINGS, ...settings } });
  let t = 1_000;
  const act = (a: GameAction, by = "host:h") => expect(g.dispatch(a, by, (t += 1_000)).ok, a.type).toBe(true);
  act({ type: "player/join", playerId: "a", name: "Ann", signature: null });
  act({ type: "player/join", playerId: "b", name: "Bob", signature: null });
  const say = (playerId: string) => spokenState(buildView(g.state, { audience: "player", code: "ABCDE", title: "", playerId }));
  return { g, act, say, clue: (i: number) => board.rounds[0].categories[0].clues[i].id };
}

describe("what a screen reader is told", () => {
  it("follows a clue from start to finish, and never says an answer early", () => {
    const { act, say, clue } = game();
    expect(say("a")).toBe("");
    act({ type: "game/start", dailyDoubles: {} });
    act({ type: "clue/open", clueId: clue(0) });
    expect(say("a")).toBe("Clue: Farm, $100. It says oink");
    act({ type: "buzzers/unlock" });
    expect(say("a")).toBe("Buzzers open");
    act({ type: "player/buzz", playerId: "b" });
    expect(say("a")).toBe("Bob was first");
    expect(say("b")).toBe("You are first. Answer now");
    act({ type: "clue/judge", correct: false });
    expect(say("a")).toBe("Buzzers open. Buzz to steal it");
    expect(say("b")).toBe("Buzzers open for the others");
    act({ type: "clue/reveal" });
    expect(say("a")).toBe("The answer: a secret pig");
  });

  it("tells the finder of a Daily Double, and a player with no team", () => {
    const dd = game();
    dd.act({ type: "game/start", dailyDoubles: { 0: [dd.clue(1)] } });
    dd.act({ type: "control/set", contestantId: "a" });
    expect(dd.say("a")).toBe("Your pick");
    expect(dd.say("b")).toBe("Ann picks the next clue");
    dd.act({ type: "clue/open", clueId: dd.clue(1) });
    expect(dd.say("a")).toContain("Make your wager");
    expect(dd.say("b")).toBe("Daily Double for Ann");

    const team = game({ mode: "team" });
    team.act({ type: "game/start", dailyDoubles: {} });
    team.act({ type: "clue/open", clueId: team.clue(0) });
    expect(team.say("a")).toBe("Pick a team to play");
  });

  it("calls points by their name", () => {
    expect(spokenScore(1200)).toBe("Plus $1,200");
    expect(spokenScore(-100)).toBe("Minus $100");
  });
});
