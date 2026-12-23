import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileSink, HOLD_CHECK_MS, LogGate, MAX_HELD_LINES, MAX_HOLD_MS, clean, deviceOf, lineOf, route } from "./log";

describe("event log", () => {
  it("trims what it is given", () => {
    const out = clean({ a: "x".repeat(1000), b: { c: { d: { e: 1 } } }, list: Array.from({ length: 50 }, (_, i) => i), err: new Error("boom") }) as Record<string, unknown>;
    expect((out.a as string).length).toBe(301);
    expect(out.b).toEqual({});
    expect(out.list).toHaveLength(20);
    expect(out.err).toBe("boom");
  });
  it("keeps a forged line break inside one JSON line", () => {
    expect(JSON.stringify(clean({ msg: 'a\n{"ev":"fake"}' }))).not.toContain("\n");
  });
  it("names devices", () => {
    expect(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1")).toBe("iPhone Safari");
    expect(deviceOf("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36")).toBe("Android Chrome");
    expect(deviceOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0")).toBe("Windows Edge");
    expect(deviceOf(undefined)).toBe("unknown");
  });
});

describe("when a log line is written", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function gate() {
    const written: string[][] = [];
    const released: [number, number][] = [];
    const state = { busy: false };
    const g = new LogGate((lines) => written.push(lines), Date.now, (n, ms) => released.push([n, ms]));
    g.holdWhile(() => state.busy);
    return { g, written, released, state };
  }

  it("is a moment after it was made, never in the middle of what made it, and with the others made meanwhile", () => {
    const { g, written, released } = gate();
    g.write("a");
    g.write("b");
    expect(written).toEqual([]);
    vi.advanceTimersByTime(HOLD_CHECK_MS);
    expect(written).toEqual([["a", "b"]]);
    expect(released).toEqual([[2, HOLD_CHECK_MS]]);
    g.write("c");
    expect(written).toHaveLength(1);
    vi.advanceTimersByTime(HOLD_CHECK_MS);
    expect(written).toEqual([["a", "b"], ["c"]]);
  });

  it("is not during a buzzer race: everything goes in one go and in order just after it", () => {
    const { g, written, released, state } = gate();
    g.write("before");
    state.busy = true;
    g.write("a");
    g.write(() => "b");
    vi.advanceTimersByTime(3000);
    expect(written).toEqual([]);
    expect(g.waiting).toBe(3);
    state.busy = false;
    g.write("c");
    expect(written).toEqual([]);
    vi.advanceTimersByTime(HOLD_CHECK_MS);
    expect(written).toEqual([["before", "a", "b", "c"]]);
    expect(released).toHaveLength(1);
    expect(released[0][0]).toBe(4);
    expect(released[0][1]).toBeGreaterThanOrEqual(3000);
  });

  it("does not put a detailed record into words until it is written", () => {
    const { g, written, state } = gate();
    const words = vi.fn(() => "detail");
    state.busy = true;
    g.write(words);
    vi.advanceTimersByTime(1000);
    expect(words).not.toHaveBeenCalled();
    state.busy = false;
    vi.advanceTimersByTime(250);
    expect(words).toHaveBeenCalledTimes(1);
    expect(written).toEqual([["detail"]]);
  });

  it("never holds lines longer than its limit, or more of them than its limit", () => {
    const { g, written, state } = gate();
    state.busy = true;
    g.write("a");
    vi.advanceTimersByTime(MAX_HOLD_MS - 500);
    expect(written).toEqual([]);
    vi.advanceTimersByTime(800);
    expect(written).toEqual([["a"]]);
    for (let i = 0; i < MAX_HELD_LINES; i++) g.write("x");
    expect(written.at(-1)).toHaveLength(MAX_HELD_LINES);
    expect(g.waiting).toBe(0);
  });

  it("lets everything out at once when it is told to hold nothing any more, or asked to (the server is stopping)", () => {
    const { g, written, state } = gate();
    state.busy = true;
    g.write("a");
    g.holdWhile(null);
    expect(written).toEqual([["a"]]);
    g.write("b");
    g.release();
    expect(written).toEqual([["a"], ["b"]]);
    g.release();
    expect(written).toHaveLength(2);
  });

  it("survives a record that cannot be put into words and a check that throws", () => {
    const { g, written } = gate();
    g.holdWhile(() => {
      throw new Error("cannot tell");
    });
    g.write("a");
    g.write(() => {
      throw new Error("no words");
    });
    g.write("b");
    vi.advanceTimersByTime(HOLD_CHECK_MS);
    expect(written).toEqual([["a", "b"]]);
  });
});

describe("where a log line goes", () => {
  const lines = [{ text: "plain" }, { text: "long", detail: true }, { text: "plain 2" }];

  it("is stdout and the file, and for the detailed records the file only, to keep stdout short", () => {
    expect(route(lines, true)).toEqual({ shown: ["plain", "plain 2"], filed: ["plain", "long", "plain 2"] });
  });

  it("is stdout for everything when there is no log folder, or it cannot be written to", () => {
    expect(route(lines, false)).toEqual({ shown: ["plain", "long", "plain 2"], filed: [] });
  });

  it("keeps its own time and name whatever a screen sent along", () => {
    const line = JSON.parse(lineOf("2026-12-23T00:00:00.000Z", "clue.detail", { game: "ABCDE", ev: [[0, "state"]], t: 5, steps: [1] })) as Record<string, unknown>;
    expect(line).toEqual({ t: "2026-12-23T00:00:00.000Z", ev: "clue.detail", game: "ABCDE", steps: [1] });
    expect(Object.keys(line).slice(0, 2)).toEqual(["t", "ev"]);
  });
});

describe("the log file", () => {
  it("gets what it is given when asked to write, and says when it cannot", async () => {
    const { mkdtemp, readFile, readdir, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "tp-log-"));
    const sink = new FileSink(join(dir, "logs"));
    sink.write("one");
    sink.write("two");
    await sink.flush();
    const [name] = await readdir(join(dir, "logs"));
    expect(name).toMatch(/^events-\d{4}-\d{2}-\d{2}\.jsonl$/);
    expect(await readFile(join(dir, "logs", name), "utf8")).toBe("one\ntwo\n");
    expect(sink.isBroken).toBe(false);
    // A folder that cannot be made (a file is in the way): it gives up, and says so, so the lines can go to stdout instead.
    await writeFile(join(dir, "taken"), "x");
    const bad = new FileSink(join(dir, "taken", "logs"));
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    bad.write("lost");
    await bad.flush();
    expect(bad.isBroken).toBe(true);
    expect(said).toHaveBeenCalled();
    said.mockRestore();
  });
});
