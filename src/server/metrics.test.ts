import { describe, expect, it } from "vitest";
import { Metrics, watchEventLoop, Series, messageName } from "./metrics";

describe("a series of measurements", () => {
  it("keeps the count, the total and the largest of everything it was given", () => {
    const s = new Series();
    for (let i = 1; i <= 1000; i++) s.add(i);
    expect(s.summary()).toMatchObject({ n: 1000, sum: 500_500, max: 1000, mean: 500.5 });
  });

  it("gives the largest of the latest few, however large an old one was", () => {
    const s = new Series();
    expect(s.recentMax(5)).toBe(0);
    s.add(90);
    for (const v of [3, 8, 5]) s.add(v);
    expect(s.recentMax(3)).toBe(8);
    expect(s.recentMax(10)).toBe(90);
    // The same once the oldest have been written over.
    for (let i = 0; i < 2000; i++) s.add(i % 7);
    s.add(40);
    s.add(2);
    expect(s.recentMax(2)).toBe(40);
    expect(s.recentMax(1)).toBe(2);
    expect(s.summary().max).toBe(90);
  });

  it("gives the middle and the high end of the latest few hundred", () => {
    const s = new Series();
    for (let i = 1; i <= 100; i++) s.add(i);
    expect(s.summary()).toMatchObject({ p50: 51, p90: 91, p99: 100 });
    // Old values fall out of the percentiles, not out of the totals.
    for (let i = 0; i < 600; i++) s.add(7);
    expect(s.summary()).toMatchObject({ p50: 7, p99: 7, max: 100, n: 700 });
  });

  it("ignores what is not a number, and is all zeros when empty", () => {
    const s = new Series();
    s.add(Number.NaN);
    s.add(Infinity);
    expect(s.summary()).toEqual({ n: 0, mean: 0, p50: 0, p90: 0, p99: 0, max: 0, sum: 0 });
  });
});

describe("the message a packet carries", () => {
  it("is read from the start of the packet", () => {
    expect(messageName('2["state",{"phase":"lobby"}]')).toBe("state");
    expect(messageName('2["d",4,{"version":[7]}]')).toBe("d");
    expect(messageName('217["player:buzz",{"c":"x","t":1}]')).toBe("player:buzz");
    expect(messageName("317[1797883729299]")).toBe("ack");
    expect(messageName("0{}")).toBe("other");
    expect(messageName("2" + "x".repeat(50))).toBe("other");
    expect(messageName(`2["${"n".repeat(60)}"]`)).toBe("other");
  });
});

describe("the figures for the whole server", () => {
  it("counts the bytes of each kind of message by who it went to", () => {
    const m = new Metrics();
    m.wire("out", "player", '2["d",1,{"version":[2]}]');
    m.wire("out", "player", '2["d",2,{"version":[3]}]');
    m.wire("out", "host", '2["state",{}]');
    m.wire("in", "player", { not: "text" });
    expect(m.get("wire.out.player.d")).toMatchObject({ n: 2, sum: 2 * ('2["d",1,{"version":[2]}]'.length + 1) });
    expect(Object.keys(m.snapshot("wire.out."))).toEqual(["wire.out.host.state", "wire.out.player.d"]);
    expect(m.get("wire.in.player.other")).toBeNull();
  });

  it("counts made-up names from a client together, so they cannot crowd out the rest", () => {
    const m = new Metrics();
    const known = new Set(["player:buzz"]);
    for (let i = 0; i < 1000; i++) m.wire("in", "player", `2["junk${i}",1]`, known);
    m.wire("in", "player", '2["player:buzz",{}]', known);
    m.wire("in", "player", "31[1]", known);
    expect(Object.keys(m.snapshot())).toEqual(["wire.in.player.ack", "wire.in.player.other", "wire.in.player.player:buzz"]);
    expect(m.get("wire.in.player.other")?.n).toBe(1000);
  });

  it("notes how late the server's own timers ran", async () => {
    const m = new Metrics();
    const stop = watchEventLoop(m, 5, 40);
    // Hold the thread for 30 ms: every timer due meanwhile is that late.
    const until = performance.now() + 30;
    while (performance.now() < until);
    await new Promise((r) => setTimeout(r, 70));
    stop();
    expect(m.get("loop.lag")!.n).toBeGreaterThanOrEqual(1);
    expect(m.get("loop.lag")!.max).toBeGreaterThan(15);
  });

  it("times a piece of work", () => {
    const m = new Metrics();
    const done = m.timer("work");
    expect(done()).toBeGreaterThanOrEqual(0);
    expect(m.get("work")?.n).toBe(1);
  });

  it("does not grow without end when names keep coming, and starts afresh on reset", () => {
    const m = new Metrics();
    for (let i = 0; i < 1000; i++) m.observe(`made.up.${i}`, 1);
    expect(Object.keys(m.snapshot()).length).toBe(400);
    m.reset();
    expect(m.snapshot()).toEqual({});
  });
});
