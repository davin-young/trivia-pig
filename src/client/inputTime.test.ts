import { describe, expect, it } from "vitest";
import { InputTimer, MAX_INPUT_WAIT_MS } from "./inputTime";

describe("how long a touch waited for the page", () => {
  it("is the gap between the event's own time and its handler running", () => {
    const t = new InputTimer();
    t.note(1000, 1001);
    expect(t.waited(5000, 5018)).toBe(18);
  });

  it("is believed on the strength of the press itself when that was handled at once", () => {
    const t = new InputTimer();
    expect(t.waited(5000, 5002)).toBe(2);
  });

  it("is not believed until some event has been handled promptly: the clocks may not agree", () => {
    const t = new InputTimer();
    expect(t.waited(5000, 5030)).toBe(0);
    // Every event 30 ms "late": that is drift, not a busy page.
    expect(t.waited(6000, 6031)).toBe(0);
    expect(t.waited(7000, 7045)).toBe(0);
  });

  it("is not believed when the event's clock runs ahead, or is another clock altogether", () => {
    const t = new InputTimer();
    t.note(1000, 1001);
    expect(t.waited(5010, 5000)).toBe(0);
    expect(t.waited(1_797_883_729_299, 5000)).toBe(0);
    expect(t.waited(Number.NaN, 5000)).toBe(0);
    // And once it has been seen running ahead, nothing is believed for a while.
    expect(t.waited(6000, 6010)).toBe(0);
  });

  it("is capped, however long the page hung", () => {
    const t = new InputTimer();
    t.note(1000, 1001);
    expect(t.waited(5000, 5200)).toBe(MAX_INPUT_WAIT_MS);
    expect(t.waited(6000, 6400)).toBe(0);
  });

  it("forgets what it saw long ago, and everything when the page has slept", () => {
    const t = new InputTimer();
    t.note(1000, 1001);
    expect(t.waited(200_000, 200_020)).toBe(0);
    t.note(201_000, 201_001);
    expect(t.waited(202_000, 202_020)).toBe(20);
    t.reset();
    expect(t.waited(203_000, 203_020)).toBe(0);
  });
});
