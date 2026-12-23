import { describe, expect, it } from "vitest";
import { ClockSync } from "./clockSync";

/** One exchange with a clock that is `offset` ahead of ours, over a link that takes `out` ms there and `back` ms back. */
function exchange(sync: ClockSync, t0: number, offset: number, out: number, back: number) {
  sync.add(t0, t0 + out + back, t0 + out + offset);
}

describe("reading another machine's clock", () => {
  it("knows nothing before the first exchange", () => {
    const sync = new ClockSync();
    expect(sync.ready).toBe(false);
    expect(sync.offset).toBe(0);
    expect(sync.error).toBe(Infinity);
  });

  it("boxes the offset in by one round trip", () => {
    const sync = new ClockSync();
    exchange(sync, 1000, 5000, 20, 20);
    expect(sync.offset).toBe(5000);
    expect(sync.error).toBe(20);
    expect(sync.rtt).toBe(40);
    expect(sync.toRemote(2000)).toBe(7000);
    expect(sync.toLocal(7000)).toBe(2000);
  });

  it("is never further off than it says, however lopsided the link", () => {
    for (const [out, back] of [[5, 95], [95, 5], [0, 60], [60, 0]]) {
      const sync = new ClockSync();
      exchange(sync, 1000, -123_456, out, back);
      expect(Math.abs(sync.offset - -123_456)).toBeLessThanOrEqual(sync.error);
    }
  });

  it("gets tighter with every exchange, and a slow one never makes it worse", () => {
    const sync = new ClockSync();
    exchange(sync, 1000, 777, 40, 5);
    const first = sync.error;
    exchange(sync, 1100, 777, 4, 30);
    const second = sync.error;
    expect(second).toBeLessThan(first);
    expect(Math.abs(sync.offset - 777)).toBeLessThanOrEqual(second);
    // Half a second on, a slow exchange adds nothing; the old ones have only loosened by a hair.
    exchange(sync, 1200, 777, 200, 300);
    expect(sync.error).toBeLessThanOrEqual(second + 0.2);
    expect(Math.abs(sync.offset - 777)).toBeLessThanOrEqual(sync.error);
  });

  it("starts over when the clock jumps (a phone that slept)", () => {
    const sync = new ClockSync();
    exchange(sync, 1000, 500, 5, 5);
    exchange(sync, 1100, 500, 5, 5);
    // The other clock is suddenly 3 seconds further ahead.
    exchange(sync, 1200, 3500, 5, 5);
    expect(sync.resets).toBe(1);
    expect(Math.abs(sync.offset - 3500)).toBeLessThanOrEqual(5);
    expect(sync.samples).toBe(1);
  });

  it("lets old readings loosen, for clocks that tick at slightly different rates", () => {
    const sync = new ClockSync();
    exchange(sync, 0, 100, 1, 1);
    // A minute on, the other clock has gained 6 ms: still one consistent picture.
    exchange(sync, 60_000, 106, 1, 1);
    expect(sync.resets).toBe(0);
    expect(Math.abs(sync.offset - 106)).toBeLessThanOrEqual(1);
  });

  it("ignores nonsense", () => {
    const sync = new ClockSync();
    sync.add(1000, 900, 5); // answered before it was asked
    sync.add(1000, 99_000, 5); // a round trip of over a minute
    sync.add(1000, 1010, Number.NaN);
    expect(sync.ready).toBe(false);
  });

  it("reports the slowest recent round trip", () => {
    const sync = new ClockSync();
    exchange(sync, 0, 0, 5, 5);
    exchange(sync, 100, 0, 40, 40);
    exchange(sync, 200, 0, 6, 6);
    expect(sync.rtt).toBe(10);
    expect(sync.rttHigh).toBe(80);
  });
});
