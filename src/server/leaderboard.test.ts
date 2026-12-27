import { describe, expect, it } from "vitest";
import { buildLeaderboard, countedGames, summaryReactions, type FinishedGame } from "./leaderboard";

const g = (id: string, standings: [string, number][], mode: "solo" | "team" = "solo"): FinishedGame => ({ id, mode, standings: standings.map(([name, score]) => ({ name, score })) });

describe("season leaderboard", () => {
  it("aggregates by name, ignoring case and spacing", () => {
    const rows = buildLeaderboard([
      g("1", [["Maya", 1200], ["Jonas", 800], ["Priya", -200]]),
      g("2", [["maya ", 400], ["JONAS", 900]]),
      g("3", [["Priya", 1000], ["Maya", 1000], ["Jonas", 100]]),
    ]);
    const maya = rows.find((r) => r.key === "maya")!;
    expect(maya).toMatchObject({ games: 3, wins: 2, total: 2600, best: 1200, average: 867 });
    expect(maya.winRate).toBeCloseTo(2 / 3);
    expect(rows.find((r) => r.key === "priya")).toMatchObject({ games: 2, wins: 1, total: 800 });
    expect(rows.map((r) => r.key)).toEqual(["maya", "jonas", "priya"]);
  });

  it("ties share the win, and solo test games are ignored", () => {
    const rows = buildLeaderboard([g("1", [["A", 500], ["B", 500]]), g("2", [["A", 9999]])]);
    expect(rows.find((r) => r.key === "a")).toMatchObject({ games: 1, wins: 1, total: 500 });
    expect(rows.find((r) => r.key === "b")).toMatchObject({ games: 1, wins: 1 });
  });

  it("a game that ended with everyone on nothing counts for nobody", () => {
    const rows = buildLeaderboard([g("1", [["A", 500], ["B", -300]], "team"), g("2", [["A", 0], ["B", 0]], "team"), g("3", [["A", 0], ["B", 0]], "team")], "team");
    expect(rows.find((r) => r.key === "a")).toMatchObject({ games: 1, wins: 1 });
    expect(rows.find((r) => r.key === "b")).toMatchObject({ games: 1, wins: 0 });
  });

  it("practice bots are not in the season, and a rehearsal against them is not a game", () => {
    const withBots = (id: string, people: [string, number][]): FinishedGame => ({
      id,
      mode: "solo",
      standings: [{ id: "bot_abc", name: "Botty McBuzz", score: 5000 }, ...people.map(([name, score]) => ({ id: `p_${name}`, name, score }))],
    });
    const games = [withBots("1", [["Ann", 300], ["Bob", 100]]), withBots("2", [["Ann", 9000]]), withBots("3", [["Ann", 0], ["Bob", 0]])];
    const rows = buildLeaderboard(games);
    expect(rows.map((r) => [r.key, r.games, r.wins])).toEqual([["ann", 1, 1], ["bob", 1, 0]]);
    expect(countedGames(games, "solo").map((x) => x.id)).toEqual(["1"]);
  });

  it("keeps team games separate from individual games", () => {
    const games = [g("1", [["Red", 300], ["Blue", 100]], "team"), g("2", [["Ann", 300], ["Bob", 100]])];
    expect(buildLeaderboard(games, "team").map((r) => r.name)).toEqual(["Red", "Blue"]);
    expect(buildLeaderboard(games, "solo").map((r) => r.name)).toEqual(["Ann", "Bob"]);
  });

  it("counts podium finishes for the top three only", () => {
    const rows = buildLeaderboard([g("1", [["A", 4], ["B", 3], ["C", 2], ["D", 1]])]);
    expect(rows.map((r) => [r.key, r.podiums])).toEqual([["a", 1], ["b", 1], ["c", 1], ["d", 0]]);
  });
});

describe("leaderboard buzz speed", () => {
  const timed = (id: string, standings: [string, number, [number, number, number]?][]): FinishedGame => ({
    id,
    mode: "solo",
    standings: standings.map(([name, score, r]) => ({ name, score, reaction: r ? { buzzes: r[0], totalMs: r[1], fastestMs: r[2] } : undefined })),
  });

  it("takes the best buzz and a per-buzz average across timed games", () => {
    const rows = buildLeaderboard([
      timed("1", [["Ann", 500, [2, 1000, 300]], ["Bob", 100, [1, 900, 900]]]),
      timed("2", [["ann", 200, [3, 1200, 250]], ["Bob", 400]]),
    ]);
    expect(rows.find((r) => r.key === "ann")).toMatchObject({ fastestMs: 250, averageMs: 440, buzzes: 5 });
    expect(rows.find((r) => r.key === "bob")).toMatchObject({ fastestMs: 900, averageMs: 900, buzzes: 1, games: 2 });
  });

  it("leaves buzz times empty for games played before they were recorded", () => {
    const rows = buildLeaderboard([g("1", [["Ann", 500], ["Bob", 100]]), timed("2", [["Ann", 1, [0, 0, 0]], ["Bob", 0]])]);
    for (const r of rows) expect(r).toMatchObject({ fastestMs: null, averageMs: null, buzzes: 0 });
  });
});

describe("summaryReactions", () => {
  const base = { phase: "finished", roundIndex: 0, scores: {}, teams: [] };
  const players = [
    { id: "p1", name: "Ann", teamId: "red" },
    { id: "p2", name: "Bob", teamId: "red" },
    { id: "p3", name: "Cy", teamId: "blue" },
  ];
  const reactions = { p1: { buzzes: 2, totalMs: 800, fastestMs: 300 }, p2: { buzzes: 1, totalMs: 250, fastestMs: 250 } };

  it("reads player times as stored, and nothing from older summaries", () => {
    expect(summaryReactions({ ...base, mode: "solo", players, reactions })).toEqual(reactions);
    expect(summaryReactions({ ...base, mode: "solo", players })).toEqual({});
  });

  it("combines a team's players", () => {
    expect(summaryReactions({ ...base, mode: "team", players, reactions })).toEqual({ red: { buzzes: 3, totalMs: 1050, fastestMs: 250 } });
  });
});
