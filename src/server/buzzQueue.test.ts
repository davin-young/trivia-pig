import { describe, expect, it } from "vitest";
import { BUZZ_WINDOW_MS, MAX_COMPENSATION_MS, NetStats, RttTracker, orderBuzzes, pressedAt } from "./buzzQueue";

describe("latency-fair buzz ordering", () => {
  it("a slow connection that pressed first beats a fast one that arrived first", () => {
    // Fast phone: pressed at 1000, 10 ms one-way → arrives 1010.
    // Slow phone: pressed at 980, 60 ms one-way → arrives 1040.
    const ordered = orderBuzzes([
      { playerId: "fast", arrivedAt: 1010, rttMs: 20, order: 0, payload: null },
      { playerId: "slow", arrivedAt: 1040, rttMs: 120, order: 1, payload: null },
    ]);
    expect(ordered.map((b) => b.playerId)).toEqual(["slow", "fast"]);
    expect(ordered[0].at).toBe(980);
  });

  it("caps compensation so a huge (or faked) latency can't win everything", () => {
    expect(pressedAt(10_000, 60_000)).toBe(10_000 - MAX_COMPENSATION_MS);
    const ordered = orderBuzzes([
      { playerId: "honest", arrivedAt: 1000, rttMs: 20, order: 0, payload: null },
      { playerId: "laggy", arrivedAt: 1170, rttMs: 9999, order: 1, payload: null },
    ]);
    expect(ordered[0].playerId).toBe("honest");
  });

  it("never dates a press before the floor (e.g. when buzzers opened)", () => {
    expect(pressedAt(1005, 200, 1000)).toBe(1000);
  });

  it("breaks exact ties by arrival order and treats unknown RTT as zero", () => {
    const ordered = orderBuzzes([
      { playerId: "b", arrivedAt: 500, rttMs: 0, order: 1, payload: null },
      { playerId: "a", arrivedAt: 500, rttMs: 0, order: 0, payload: null },
    ]);
    expect(ordered.map((b) => b.playerId)).toEqual(["a", "b"]);
    expect(pressedAt(500, -5)).toBe(500);
  });

  it("RTT tracker uses the smallest recent sample and ignores junk", () => {
    const t = new RttTracker(5);
    expect(t.value).toBe(0);
    [40, 42, 900, 41, 39].forEach((n) => t.add(n));
    expect(t.value).toBe(39);
    t.add(NaN);
    t.add(-1);
    expect(t.value).toBe(39);
    // One honest probe is enough to undo a run of delayed replies.
    [900, 900, 900, 900].forEach((n) => t.add(n));
    expect(t.value).toBe(39);
  });

  it("an inflated latency arriving at the end of the window cannot beat the buzz that opened it", () => {
    const ordered = orderBuzzes([
      { playerId: "honest", arrivedAt: 1000, rttMs: 0, order: 0, payload: null },
      { playerId: "cheat", arrivedAt: 1000 + BUZZ_WINDOW_MS, rttMs: 5000, order: 1, payload: null },
    ]);
    expect(ordered.map((b) => b.playerId)).toEqual(["honest", "cheat"]);
  });
});

describe("how a phone's 'still not pressed' messages came in", () => {
  it("is counted, with the longest silence and how long they took, and starts over for each race", () => {
    const net = new NetStats();
    for (let i = 0; i < 3; i++) net.probe(1000 - 20, 1000, 990);
    expect(net.synced).toBe(true);
    net.heard(2000, 1996);
    net.heard(2012, 2003);
    net.heard(2060, 2040);
    expect(net.beats.n).toBe(3);
    expect(net.beats.gap).toBe(48);
    expect(net.beats.lagMin).toBeLessThan(net.beats.lagMax);
    expect(net.beats.lagMax - net.beats.lagMin).toBe(16);
    net.resetBeats();
    expect(net.beats).toMatchObject({ n: 0, gap: 0 });
    // A clock read a touch off on a quick link: the stamps land a hair after the arrivals, and that is what is said.
    const quick = new NetStats();
    for (let i = 0; i < 3; i++) quick.probe(1000 - 2, 1000, 1004);
    quick.heard(2000, 2008);
    quick.heard(2012, 2021);
    expect(quick.beats.lagMax).toBeLessThan(0);
    expect(quick.beats.lagMin).toBeLessThan(quick.beats.lagMax);
    // A phone whose clock is not known is still counted; only how long its messages took is not.
    const blind = new NetStats();
    blind.heard(10, 5);
    blind.heard(40, 30);
    expect(blind.beats).toMatchObject({ n: 2, gap: 30 });
    expect(Number.isFinite(blind.beats.lagMin) || Number.isFinite(blind.beats.lagMax)).toBe(false);
  });
});

