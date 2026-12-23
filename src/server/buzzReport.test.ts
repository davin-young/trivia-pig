import { describe, expect, it } from "vitest";
import { buzzReport } from "./buzzReport";
import { lineOf } from "./log";

const T = Date.parse("2026-12-23T20:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const link = (p: string, name: string, over: Record<string, unknown> = {}) => ({ role: "player", p, name, dev: "iPhone Safari", wire: 3, rtt: 20, rttHigh: 45, clockErr: 2.5, synced: true, credit: 70, ...over });

/** A clue with two races: Ann gets in and is wrong, the buzzers open again nine seconds on and Bob gets in. */
function game(code = "ABCDE") {
  const screens = [link("a", "Ann"), link("b", "Bob"), link("c", "Cy"), link("z", "Zed"), { role: "host", dev: "Mac Chrome", wire: 3, rtt: 5, rttHigh: 9, clockErr: 0.5, synced: true, credit: 25 }];
  return [
    lineOf(iso(T + 2), "buzz.open", { game: code, clue: "q1", race: 1, openedAt: T, noticeMs: 540, lateMs: 2, loopLagMs: 3, screens }),
    lineOf(iso(T + 290), "buzz.detail", {
      game: code,
      clue: "q1",
      race: 1,
      openedAt: T,
      winner: "a",
      decidedMs: 290,
      why: "allowance",
      limitMs: 150,
      loopLagMs: 3,
      presses: [{ ...link("a", "Ann", { beats: { n: 14, gap: 31, lag: [12, 40] } }), atMs: 212, arrivedMs: 240, datedBackMs: 28, stamped: true, counted: true }],
      out: [{ ...link("b", "Bob"), quietMs: 205 }, { ...link("c", "Cy", { synced: false }), quietMs: null }],
      idle: [{ ...link("z", "Zed"), why: "audience" }],
    }),
    lineOf(iso(T + 9003), "buzz.open", { game: code, clue: "q1", race: 2, openedAt: T + 9000, noticeMs: 100, lateMs: 3, loopLagMs: 44, screens }),
    lineOf(iso(T + 9230), "buzz.detail", {
      game: code,
      clue: "q1",
      race: 2,
      openedAt: T + 9000,
      winner: "b",
      decidedMs: 230,
      why: "heard",
      limitMs: 150,
      loopLagMs: 4,
      presses: [{ ...link("b", "Bob"), atMs: 180, arrivedMs: 200, datedBackMs: 20, stamped: true, counted: true }],
      out: [{ ...link("c", "Cy"), quietMs: 185 }],
      idle: [{ ...link("a", "Ann"), why: "could not press" }, { ...link("z", "Zed", { away: true }), why: "hidden" }],
    }),
    lineOf(iso(T + 12_000), "clue.detail", {
      game: code,
      role: "player",
      p: "b",
      name: "Bob",
      dev: "iPhone Safari",
      clue: "q1",
      t0: T - 1500,
      clock: { err: 2.5, rtt: 20, resets: 0 },
      page: { cores: 6, net: "4g" },
      beats: [31, 44],
      steps: [[0, "state", "reading"], [960, "arm", 540, 0], [1500.4, "lit", 0.4, 0], [10_680, "press", 0.6, "open"], [10_721, "ack", 41, 1, 0]],
    }),
  ];
}

describe("the report of a game's buzzer races", () => {
  it("lays out each race, with every time on the clue's one clock", () => {
    const text = buzzReport(game().join("\n"), "ABCDE");
    expect(text).toContain("Game ABCDE: 1 clue(s) with a detailed record.");
    expect(text).toContain("━━ clue q1   buzzers first opened 20:00:00.000 UTC");
    expect(text).toContain("Race 1: screens told 540 ms ahead; the server's own step ran 2.0 ms after the instant");
    expect(text).toMatch(/Decided 290 ms after this opening \(\+290\)\. It waited for: a phone still out, given up on when its allowance ran out\. Ann got in\./);
    expect(text).toMatch(/Ann +212 ms +\+212 +\+240 +28 ms +its stamp +yes +14, longest gap 31 ms, took 12 to 40 ms to arrive/);
    // The second race: reaction from its own opening, the other times from the first.
    expect(text).toContain("Race 2 (opened again at +9000): screens told 100 ms ahead; the server's own step ran 3.0 ms after the instant; the server had run up to 44 ms behind just before");
    expect(text).toMatch(/Decided 230 ms after this opening \(\+9230\)\. It waited for: every phone still out had been heard from\. Bob got in\./);
    expect(text).toMatch(/Bob +180 ms +\+9180 +\+9200 +20 ms/);
    // And the same press in Bob's own account lands on the same moment.
    expect(text).toMatch(/\+9180 +PRESS \(the page kept it waiting 0\.6 ms; the button showed "open"\)/);
    expect(text).toMatch(/−540 +told the buzzers open in 540 ms/);
    expect(text).toMatch(/\+0\.4 +LIT by its own timer, \+0\.4 ms off the instant/);
    expect(text).toMatch(/\+9221 +server answered 41 ms after the press: counted/);
    expect(text).toContain("Bob (player, iPhone Safari): its clock reading ±2.5 ms, round trip 20 ms; sent 31 'still not pressed', longest gap 44 ms");
  });

  it("says which phones the decision waited for, and which it did not and why", () => {
    const text = buzzReport(game().join("\n"), "ABCDE");
    expect(text).toMatch(/Bob +did not press; waited for \(allowance 70 ms\); last known not to have pressed at \+205/);
    expect(text).toMatch(/Cy +did not press; waited for \(allowance 70 ms\); its clock was not known, so its messages could not be used: it got its whole allowance/);
    expect(text).toMatch(/Zed +did not press; not waited for \(in the audience\)/);
    expect(text).toMatch(/Cy +did not press; waited for \(allowance 70 ms\); last known not to have pressed at \+9185/);
    expect(text).toMatch(/Ann +did not press; not waited for \(could not press on this clue any more\)/);
    expect(text).toMatch(/Zed +did not press; not waited for \(page hidden\)/);
    expect(text).not.toMatch(/Zed .*waited for \(allowance/);
  });

  it("does not say nobody got in when the record just is not there, and tells a clue that came up twice apart", () => {
    const lines = game();
    // Latency-fair buzzing off: a decision by the first press to arrive.
    const off = lineOf(iso(T + 60_150), "buzz.detail", { game: "ABCDE", clue: "q2", race: 1, openedAt: T + 60_000, winner: "c", decidedMs: 150, why: "first to arrive", limitMs: 150, loopLagMs: 1, presses: [{ ...link("c", "Cy"), atMs: 150, arrivedMs: 150, datedBackMs: 0, stamped: false, counted: true }], out: [], idle: [{ ...link("a", "Ann"), why: "not asked" }] });
    const openOnly = lineOf(iso(T + 60_001), "buzz.open", { game: "ABCDE", clue: "q2", race: 1, openedAt: T + 60_000, noticeMs: null, lateMs: 1, loopLagMs: 1, screens: [link("c", "Cy", { wire: 2, synced: false })] });
    // The first clue again, after an undo, and this time nobody presses.
    const again = lineOf(iso(T + 120_001), "buzz.open", { game: "ABCDE", clue: "q1", race: 1, openedAt: T + 120_000, noticeMs: 300, lateMs: 1, loopLagMs: 1, screens: [] });
    const text = buzzReport([...lines, openOnly, off, again, "not json", lineOf(iso(T), "buzz.open", { game: "OTHER", clue: "elsewhere", race: 1, openedAt: T, noticeMs: 1, lateMs: 1, loopLagMs: 1, screens: [] })].join("\n"), "ABCDE");
    expect(text).toContain("Game ABCDE: 3 clue(s) with a detailed record.");
    expect(text.match(/━━ clue q1/g)).toHaveLength(2);
    expect(text.indexOf("━━ clue q2")).toBeGreaterThan(text.indexOf("━━ clue q1"));
    expect(text.lastIndexOf("━━ clue q1")).toBeGreaterThan(text.indexOf("━━ clue q2"));
    expect(text).toContain("Race 1: screens were NOT told ahead (each lit when the news reached it)");
    expect(text).toMatch(/Cy +iPhone Safari +20 \/ 45 ms +2\.5 +70 ms +old page: not told ahead, clock not known/);
    expect(text).toContain("It waited for: nothing: latency-fair buzzing is off, so the first press to arrive is in. Cy got in.");
    expect(text).toMatch(/Ann +did not press; not waited for \(not looked at\)/);
    // The second showing of q1 has its own zero and no decision; Bob's account stays with the first.
    const last = text.slice(text.lastIndexOf("━━ clue q1"));
    expect(last).toContain("buzzers first opened 20:02:00.000 UTC");
    expect(last).toContain("No decision is on record for this race: nobody got in before the buzzers shut.");
    expect(last).not.toContain("Bob (player");
    expect(text).not.toContain("elsewhere");
    // One clue only, and a game with nothing.
    expect(buzzReport(lines.join("\n"), "ABCDE", "q9")).toContain("Nothing in the detailed record for ABCDE clue q9.");
    expect(buzzReport(lines.join("\n"), "NOPE1")).toContain("Nothing in the detailed record for NOPE1.");
  });

  it("shows a screen that never read the server's clock in its own time, and a record that came in a race", () => {
    const blind = lineOf(iso(T + 12_500), "clue.detail", { game: "ABCDE", role: "display", dev: "Mac Chrome", clue: "q1", t0: null, inRace: true, steps: [[0, "state", "reading"], [1503, "state", "open", 3]], dropped: 4 });
    const text = buzzReport([...game(), blind].join("\n"), "ABCDE");
    expect(text).toContain("display (display, Mac Chrome): its clock reading ±? ms, round trip ? ms; THIS RECORD ARRIVED WHILE A RACE WAS ON");
    expect(text).toContain("(the times below are ms after this screen's first step: it could not be put on the server's clock)");
    expect(text).toMatch(/1503\.0 +state says open \(3 ms after it did\)/);
    expect(text).toContain("… and 4 more steps that were not kept");
    // A clue whose buzzers never opened has no zero to count from, whatever the screen's clock.
    const unopened = lineOf(iso(T + 200_000), "clue.detail", { game: "ABCDE", role: "player", p: "a", name: "Ann", clue: "q7", t0: T + 190_000, steps: [[0, "state", "reading"], [503.2, "press", 0.3, "reading"]] });
    const quiet = buzzReport(unopened, "ABCDE");
    expect(quiet).toContain("━━ clue q7   (the buzzers never opened)");
    expect(quiet).toContain("(the times below are ms after this screen's first step: the buzzers never opened here)");
    expect(quiet).toMatch(/503\.2 +PRESS \(the page kept it waiting 0\.3 ms; the button showed "reading"\)/);
  });
});
