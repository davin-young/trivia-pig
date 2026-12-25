import { describe, expect, it, vi } from "vitest";
import { SingleCopy, type LockConn } from "./singleCopy";

/** A pretend database with one advisory lock. */
function db() {
  let holder: object | null = null;
  let down = false;
  const conns: { drop: () => void }[] = [];
  const open = (): LockConn => {
    const me = {};
    const on: Record<string, (() => void)[]> = { error: [], end: [] };
    conns.push({
      drop: () => {
        if (holder === me) holder = null;
        for (const fn of on.end) fn();
      },
    });
    return {
      connect: async () => {
        if (down) throw new Error("down");
      },
      query: async () => {
        if (holder && holder !== me) return { rows: [{ got: false }] };
        holder = me;
        return { rows: [{ got: true }] };
      },
      end: async () => {
        if (holder === me) holder = null;
      },
      on: (ev, fn) => void on[ev].push(fn),
    };
  };
  return { open, conns, setDown: (v: boolean) => (down = v), holder: () => holder };
}

describe("one copy of the server per database", () => {
  it("the first copy serves; a second waits as a standby and takes over when the first stops", async () => {
    vi.useFakeTimers();
    const d = db();
    const a = new SingleCopy(d.open, 1000, false);
    const b = new SingleCopy(d.open, 1000, false);
    expect(await a.start()).toBe("only");
    expect(await b.start()).toBe("standby");
    expect(b.serving).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(b.state).toBe("standby");
    await a.stop();
    await vi.advanceTimersByTimeAsync(1100);
    expect(b.state).toBe("only");
    expect(b.serving).toBe(true);
    await b.stop();
    vi.useRealTimers();
  });

  it("a copy that loses its connection keeps serving and takes the lock back", async () => {
    vi.useFakeTimers();
    const d = db();
    const a = new SingleCopy(d.open, 1000, false);
    await a.start();
    d.setDown(true);
    d.conns[0].drop();
    expect(a.serving).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(a.state).toBe("only"); // the database being away is not a second copy
    d.setDown(false);
    await vi.advanceTimersByTimeAsync(1100);
    expect(a.state).toBe("only");
    expect(d.holder()).not.toBeNull();
    await a.stop();
    vi.useRealTimers();
  });

  it("says so when another copy took the lock while this one was cut off", async () => {
    vi.useFakeTimers();
    const d = db();
    const a = new SingleCopy(d.open, 1000, false);
    const b = new SingleCopy(d.open, 1000, false);
    await a.start();
    await b.start();
    d.conns[0].drop(); // a's connection goes; b gets in first
    await vi.advanceTimersByTimeAsync(0);
    await b.stop();
    const c = new SingleCopy(d.open, 60_000, false);
    expect(await c.start()).toBe("only");
    await vi.advanceTimersByTimeAsync(1100);
    expect(a.state).toBe("twoCopies");
    expect(a.serving).toBe(true);
    await c.stop();
    await vi.advanceTimersByTimeAsync(1100);
    expect(a.state).toBe("only");
    await a.stop();
    vi.useRealTimers();
  });

  it("can be switched off", async () => {
    const d = db();
    const a = new SingleCopy(d.open, 1000, true);
    expect(await a.start()).toBe("off");
    expect(a.serving).toBe(true);
    expect(d.conns.length).toBe(0);
  });
});
