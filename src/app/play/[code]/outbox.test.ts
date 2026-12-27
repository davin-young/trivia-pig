import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ack } from "@/shared/protocol";
import { Outbox, type SaveState } from "./outbox";

const ok: Ack = { ok: true };
const no = (error: string): Ack => ({ ok: false, error });
const OFFLINE = "Not connected — reconnecting…";

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }));
afterEach(() => void vi.useRealTimers());

function setup(answer: (n: number, value: string) => Ack | Promise<Ack>) {
  const sent: string[] = [];
  const told: [SaveState, string | null][] = [];
  const box = new Outbox<string>(
    async (v) => {
      sent.push(v);
      return answer(sent.length, v);
    },
    (s, m) => told.push([s, m]),
    650,
  );
  return { box, sent, told, state: () => told.at(-1) };
}

describe("getting what a player wrote to the server", () => {
  it("waits for a pause and sends only the newest", async () => {
    const { box, sent, state } = setup(() => ok);
    box.put("m", 900);
    await vi.advanceTimersByTimeAsync(500);
    box.put("mi", 900);
    await vi.advanceTimersByTimeAsync(899);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(["mi"]);
    expect(state()).toEqual(["saved", null]);
  });

  it("keeps an answer written with no connection and sends it when that is back, however long it takes", async () => {
    let online = false;
    const { box, sent, state, told } = setup(() => (online ? ok : no(OFFLINE)));
    box.put("charlotte", 900);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state()).toEqual(["waiting", null]);
    // It says so once and stays with it, instead of flashing "saving" at every try.
    expect(told.filter(([s]) => s === "saving")).toHaveLength(1);
    online = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state()).toEqual(["saved", null]);
    expect(sent.at(-1)).toBe("charlotte");
    const n = sent.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toHaveLength(n);
  });

  it("sends the newest words, not the ones that failed", async () => {
    let online = false;
    const { box, sent } = setup(() => (online ? ok : no("No response from server")));
    box.put("old");
    await vi.advanceTimersByTimeAsync(100);
    box.put("new", 900);
    online = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent).toEqual(["old", "new"]);
  });

  it("tries again after 'Slow down', but not for ever", async () => {
    const { box, sent, state } = setup(() => no("Slow down"));
    box.put("x");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sent).toHaveLength(7);
    expect(state()).toEqual(["error", "Slow down"]);
  });

  it("takes a real refusal as final", async () => {
    const { box, sent, state } = setup(() => no("Answers are closed"));
    box.put("x");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sent).toHaveLength(1);
    expect(state()).toEqual(["error", "Answers are closed"]);
  });

  it("sends at once on flush, and nothing after drop or stop", async () => {
    const a = setup(() => ok);
    a.box.put("400", 700);
    a.box.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(a.sent).toEqual(["400"]);
    a.box.flush();
    a.box.put("500", 700);
    expect(a.box.pending).toBe(true);
    a.box.drop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(a.sent).toEqual(["400"]);
    expect(a.box.pending).toBe(false);
    a.box.put("600", 700);
    a.box.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(a.sent).toEqual(["400"]);
    a.box.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(a.sent).toEqual(["400", "600"]);
  });
});
