import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { linkGrade } from "@/shared/protocol";
import { buzzSummary, gameLogText } from "./buzzSummary";
import { lineOf } from "./log";

const T = Date.parse("2026-12-23T20:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const link = (p: string, name: string, over: Record<string, unknown> = {}) => ({ role: "player", p, name, dev: "iPhone Safari", wire: 3, rtt: 40, rttHigh: 60, clockErr: 2.5, synced: true, credit: 80, ...over });
const press = (l: Record<string, unknown>, atMs: number, arrivedMs: number, over: Record<string, unknown> = {}) => ({ ...l, atMs, arrivedMs, datedBackMs: arrivedMs - atMs, stamped: true, counted: true, ...over });

/** A practice race, then two real ones. Bob is on a poor link and wins the second on his press, not his packet. */
function game(code = "ABCDE") {
  const ann = link("a", "Ann");
  const bob = link("b", "Bob", { dev: "Android Chrome", rtt: 210, rttHigh: 380, credit: 150 });
  const host = { role: "host", dev: "Mac Chrome", wire: 3, rtt: 5, rttHigh: 9, synced: true, credit: 25 };
  const open = (clue: string, at: number, over: Record<string, unknown> = {}) => lineOf(iso(at + 2), "buzz.open", { game: code, clue, race: 1, openedAt: at, noticeMs: 500, lateMs: 2, loopLagMs: 3, screens: [ann, bob, host], ...over });
  return [
    open("practice", T),
    lineOf(iso(T + 400), "buzz.detail", { game: code, clue: "practice", race: 1, openedAt: T, winner: "a", decidedMs: 400, why: "heard", limitMs: 150, presses: [press(ann, 300, 330)], out: [bob], idle: [] }),
    open("q1", T + 60_000),
    lineOf(iso(T + 60_400), "buzz.detail", { game: code, clue: "q1", race: 1, openedAt: T + 60_000, winner: "a", decidedMs: 340, why: "heard", limitMs: 150, presses: [press(ann, 250, 280)], out: [bob], idle: [] }),
    open("q2", T + 120_000, { screens: [ann, { ...bob, away: true }, host] }),
    lineOf(iso(T + 120_500), "buzz.detail", {
      game: code,
      clue: "q2",
      race: 1,
      openedAt: T + 120_000,
      winner: "b",
      decidedMs: 470,
      why: "allowance",
      limitMs: 150,
      // Bob pressed 12 ms before Ann; his press arrived 108 ms after hers.
      presses: [press(ann, 262, 292), press(bob, 250, 400), press(link("c", "Cy"), 300, 320, { stamped: false, counted: false })],
      out: [],
      idle: [],
    }),
    lineOf(iso(T + 125_000), "clue.detail", { game: code, role: "player", p: "a", name: "Ann", dev: "iPhone Safari", clue: "q2", t0: T + 118_000, steps: [[0, "state", "reading"], [2000, "lit", 0.4, 0], [2262, "press", 0, "open"], [2340, "ack", 78, 0]] }),
    lineOf(iso(T + 125_100), "clue.detail", { game: code, role: "player", p: "b", name: "Bob", dev: "Android Chrome", clue: "q2", t0: T + 118_000, steps: [[0, "state", "reading"], [500, "dc", "transport close"], [900, "rc"], [1200, "busy", 120], [1300, "busy", 20], [2003, "lit", -3.1, 0], [2250, "press", 0, "open"], [2500, "ack", 250, 1]] }),
    lineOf(iso(T + 125_200), "clue.detail", { game: code, role: "display", dev: "Mac Chrome", clue: "q2", t0: T + 118_000, steps: [[2000, "lit", 40, 0]] }),
    lineOf(iso(T + 1000), "action", { game: code, type: "clue/open" }),
    "not json",
  ].join("\n");
}

describe("buzzSummary", () => {
  it("is null when the log has no race of the game", () => {
    expect(buzzSummary(game("OTHER"), "ABCDE")).toBeNull();
    expect(buzzSummary("", "ABCDE")).toBeNull();
  });

  it("counts the races and finds the close ones", () => {
    const s = buzzSummary(game(), "ABCDE")!;
    expect(s).toMatchObject({ races: 2, practiceRaces: 1, decided: 2, contested: 1, wonOnPressNotArrival: 1, notToldAhead: 0 });
    expect(s.closest).toEqual({ ms: 12, first: "Bob", second: "Ann" });
    // Phones only: the big screen's own figure is not a phone lighting.
    expect(s.lit).toEqual({ mid: 1.8, max: 3.1, n: 2 });
    expect(s.answer).toEqual({ mid: 164, max: 250, n: 2 });
    // First press in until decided: 70, 60, and 178 on the race that waited for Bob.
    expect(s.wait).toMatchObject({ max: 178, n: 3 });
  });

  it("says how each player's connection did, worst first", () => {
    const s = buzzSummary(game(), "ABCDE")!;
    expect(s.players.map((p) => p.name)).toEqual(["Bob", "Ann", "Cy"]);
    expect(s.players[0]).toMatchObject({ id: "b", device: "Android Chrome", rttMid: 210, rttHigh: 380, grade: "poor", presses: 1, wins: 1, datedBackMid: 150, away: 1, drops: 1, holdUps: 1, unstamped: 0 });
    expect(s.players[1]).toMatchObject({ id: "a", grade: "good", presses: 3, wins: 2, datedBackMid: 30, drops: 0, holdUps: 0 });
    expect(s.players[2]).toMatchObject({ id: "c", presses: 1, wins: 0, unstamped: 1, datedBackMid: 20 });
  });

  it("keeps out a game that had the same code on another day", () => {
    expect(buzzSummary(game(), "ABCDE", T + 86_400_000, T + 2 * 86_400_000)).toBeNull();
    expect(buzzSummary(game(), "ABCDE", T - 1000, T + 61_000)).toMatchObject({ races: 1, practiceRaces: 1 });
  });

  it("counts an opening the phones were not told of ahead", () => {
    const text = lineOf(iso(T), "buzz.open", { game: "ABCDE", clue: "q1", race: 1, openedAt: T, noticeMs: null, lateMs: 0, screens: [link("a", "Ann")] });
    expect(buzzSummary(text, "ABCDE")).toMatchObject({ races: 1, notToldAhead: 1, lit: null, closest: null });
  });
});

describe("gameLogText", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tp-buzzsum-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, "events-2026-12-23.jsonl"), `${game()}\n${game("OTHER")}\n`);
  writeFileSync(path.join(dir, "events-2026-12-01.jsonl"), `${game()}\n`);
  writeFileSync(path.join(dir, "notes.txt"), game());

  it("reads the game's lines from the days around it", async () => {
    const text = await gameLogText("ABCDE", new Date(T), new Date(T + 3_600_000), dir);
    expect(text!.split("\n").length).toBe(game().split("\n").length - 1);
    expect(text).not.toContain("OTHER");
    expect(buzzSummary(text!, "ABCDE")).toMatchObject({ races: 2 });
  });

  it("is null without log files, and empty for a game that is not in them", async () => {
    expect(await gameLogText("ABCDE", new Date(T), new Date(T), "")).toBeNull();
    expect(await gameLogText("ABCDE", new Date(T), new Date(T), path.join(dir, "missing"))).toBeNull();
    expect(await gameLogText("../etc", new Date(T), new Date(T), dir)).toBeNull();
    expect(await gameLogText("ZZZZZ", new Date(T), new Date(T), dir)).toBe("");
  });
});

describe("linkGrade", () => {
  it("grades a link by its slowest recent round trip", () => {
    expect([20, 129, 130, 299, 300, 2000].map(linkGrade)).toEqual(["good", "good", "fair", "fair", "poor", "poor"]);
  });
});
