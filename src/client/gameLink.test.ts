import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameView } from "@/engine/views";
import { GameLink, type BuzzAck, type LinkSocket } from "./gameLink";

/** A stand-in for the connection: the test plays the server. */
function wire() {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const sent: [string, ...unknown[]][] = [];
  const state = { ahead: null as number | null };
  const socket = {
    connected: true,
    on: (event: string, fn: (...args: never[]) => void) => handlers.set(event, fn as (...args: unknown[]) => void),
    emit: (event: string, ...args: unknown[]) => {
      // "What time is it there?" is answered on the spot once the test has said how far ahead the server is.
      if (event === "clock" && state.ahead !== null) return (args[0] as (n: number) => void)(Date.now() + state.ahead);
      sent.push([event, ...args]);
    },
  };
  return {
    socket: socket as LinkSocket & { connected: boolean },
    sent,
    state,
    of: (event: string) => sent.filter((m) => m[0] === event),
    /** The server says something. */
    say: (event: string, ...args: unknown[]) => handlers.get(event)?.(...args),
  };
}

const view = (over: Partial<GameView> = {}): GameView =>
  ({
    audience: "player",
    phase: "clue",
    paused: false,
    players: [],
    settings: { allowRebuzz: false },
    scores: { a: 0 },
    serverNow: 0,
    version: 1,
    clue: { id: "c1", stage: "reading", answering: null, buzzes: [], openedAt: null, attempted: [], dailyDouble: null, allPlay: null, autoUnlockAt: null },
    me: { playerId: "a", contestantId: "a", canBuzz: false, lockedUntil: 0 },
    ...over,
  }) as unknown as GameView;

/** This device's clock: the test's time, plus however far out the device is. */
let skew = 0;
const clock = () => Date.now() + skew;

function linked(role: "player" | "display" = "player") {
  const w = wire();
  const views: GameView[] = [];
  const fx: string[] = [];
  const asked: string[] = [];
  const pressed: boolean[] = [];
  const link = new GameLink(w.socket, { role, clock, onView: (v) => views.push(v), onFx: (e) => fx.push(e.cue), onResync: (why) => asked.push(why), onPressed: (p) => pressed.push(p) });
  return { ...w, link, views, fx, asked, pressed };
}

/** Let the first readings of the server's clock land: it is `ahead` ms ahead of the test's own time. */
function readClock(s: ReturnType<typeof linked>, ahead: number) {
  s.state.ahead = ahead;
  vi.advanceTimersByTime(500);
}

beforeEach(() => {
  vi.useFakeTimers();
  skew = 0;
});
afterEach(() => vi.useRealTimers());

describe("putting the state together", () => {
  it("applies each patch to the state before it", () => {
    const s = linked();
    s.say("state", view());
    s.say("d", 1, { scores: { a: [200] } });
    s.say("d", 2, { clue: { stage: ["open"], openedAt: [5] } });
    expect(s.link.view?.scores.a).toBe(200);
    expect(s.link.view?.clue).toMatchObject({ stage: "open", openedAt: 5 });
    expect(s.views).toHaveLength(3);
    expect(s.link.stats).toMatchObject({ states: 1, patches: 2, resyncs: 0 });
  });

  it("asks for the whole state when a patch is missing, applies nothing until it comes, and keeps asking", () => {
    const s = linked();
    s.say("state", view());
    s.say("d", 1, { scores: { a: [100] } });
    s.say("d", 3, { scores: { a: [300] } });
    expect(s.of("state:resync")).toHaveLength(1);
    expect(s.asked).toEqual(["missed a change"]);
    // The next one in line is no use either: the one before it was never applied.
    s.say("d", 4, { scores: { a: [400] } });
    expect(s.link.view?.scores.a).toBe(100);
    expect(s.of("state:resync")).toHaveLength(1);
    // No answer: it asks again by itself.
    vi.advanceTimersByTime(2100);
    expect(s.of("state:resync")).toHaveLength(2);
    s.say("state", view({ scores: { a: 400 } }));
    s.say("d", 1, { scores: { a: [500] } });
    expect(s.link.view?.scores.a).toBe(500);
    vi.advanceTimersByTime(10_000);
    expect(s.of("state:resync")).toHaveLength(2);
  });

  it("keeps asking the second time it loses its place, too", () => {
    const s = linked();
    s.say("state", view());
    s.say("d", 5, {});
    s.say("state", view());
    vi.advanceTimersByTime(3000);
    expect(s.asked).toHaveLength(1);
    s.say("d", 5, {});
    expect(s.asked).toHaveLength(2);
    // The answer never comes: it asks again.
    vi.advanceTimersByTime(2100);
    expect(s.asked).toHaveLength(3);
  });

  it("asks when a patch arrives before any state", () => {
    const s = linked();
    s.say("d", 1, { scores: { a: [1] } });
    expect(s.asked).toEqual(["no state yet"]);
  });
});

describe("reading the server's clock", () => {
  it("asks a few times on connecting, then now and then, and often while a clue is live", () => {
    const s = linked();
    vi.advanceTimersByTime(500);
    expect(s.of("clock")).toHaveLength(5);
    s.say("state", view({ clue: null, phase: "board" }));
    vi.advanceTimersByTime(20_000);
    expect(s.of("clock").length).toBeLessThan(11);
    const quiet = s.of("clock").length;
    s.say("state", view());
    vi.advanceTimersByTime(2000);
    expect(s.of("clock").length - quiet).toBeGreaterThanOrEqual(7);
  });

  it("tells the time on the server, whatever this device's own clock says", () => {
    skew = -3_600_000; // the phone thinks it is an hour ago
    const s = linked();
    readClock(s, 250);
    expect(Math.round(s.link.now() - Date.now())).toBe(250);
    expect(s.link.sync.error).toBeLessThan(1);
  });

  it("makes do with the time in the state until the first reading is in", () => {
    const s = linked();
    s.say("state", view({ serverNow: Date.now() + 900 }));
    expect(Math.round(s.link.now() - Date.now())).toBe(900);
  });

  it("answers the server's round-trip probe with its own clock", () => {
    skew = 42_000;
    const s = linked();
    const ack = vi.fn();
    s.say("rtt", ack);
    expect(ack).toHaveBeenCalledWith(Date.now() + 42_000);
  });
});

describe("the agreed moment", () => {
  it("lights the buzzer then, on a device whose clock is far out, and gives way to the state when it comes", () => {
    skew = 5_000_000;
    const s = linked();
    readClock(s, 0);
    s.say("state", view());
    const at = Date.now() + 120;
    s.say("arm", { c: "c1", at });
    vi.advanceTimersByTime(119);
    expect(s.link.view?.clue?.stage).toBe("reading");
    vi.advanceTimersByTime(2);
    expect(s.link.view?.clue).toMatchObject({ stage: "open", openedAt: at });
    expect(s.link.view?.me?.canBuzz).toBe(true);
    // The server's state lands 80 ms later and says the same.
    vi.advanceTimersByTime(80);
    s.say("d", 1, { clue: { stage: ["open"], openedAt: [at] }, me: { canBuzz: [true] } });
    expect(s.link.view?.clue).toMatchObject({ stage: "open", openedAt: at });
  });

  it("plays the opening on a big screen then, and not a second time when the server's cue lands", () => {
    const s = linked("display");
    readClock(s, 0);
    s.say("state", view({ me: undefined }));
    s.say("arm", { c: "c1", at: Date.now() + 50 });
    vi.advanceTimersByTime(51);
    expect(s.fx).toEqual(["buzzersOpen"]);
    s.say("fx", { cue: "buzzersOpen" });
    s.say("fx", { cue: "buzz", playerId: "a" });
    expect(s.fx).toEqual(["buzzersOpen", "buzz"]);
  });

  it("plays the opening again when the buzzers are shut and opened once more on the same clue", () => {
    const s = linked("display");
    readClock(s, 0);
    s.say("state", view({ me: undefined }));
    const openOnce = (n: number) => {
      const at = Date.now() + 50;
      s.say("arm", { c: "c1", at });
      vi.advanceTimersByTime(51);
      s.say("d", n, { clue: { stage: ["open"], openedAt: [at] } });
      s.say("fx", { cue: "buzzersOpen" });
    };
    openOnce(1);
    expect(s.fx).toEqual(["buzzersOpen"]);
    s.say("d", 2, { clue: { stage: ["reading"], openedAt: [null] } });
    openOnce(3);
    expect(s.fx).toEqual(["buzzersOpen", "buzzersOpen"]);
    // Called off just after the screen lit, then opened for real.
    s.say("d", 4, { clue: { stage: ["reading"], openedAt: [null] } });
    s.say("arm", { c: "c1", at: Date.now() + 50 });
    vi.advanceTimersByTime(51);
    s.say("arm", { c: "c1", at: null });
    openOnce(5);
    expect(s.fx).toHaveLength(4);
  });

  it("leaves the opening to the server's cue on a screen that could not light by itself", () => {
    const s = linked("display");
    s.say("state", view({ me: undefined }));
    s.say("arm", { c: "c1", at: Date.now() + 50 });
    vi.advanceTimersByTime(60);
    s.say("fx", { cue: "buzzersOpen" });
    expect(s.fx).toEqual(["buzzersOpen"]);
  });

  it("does nothing when the host calls it off, or the clue is gone, or the game is paused", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", view());
    s.say("arm", { c: "c1", at: Date.now() + 50 });
    s.say("arm", { c: "c1", at: null });
    vi.advanceTimersByTime(100);
    expect(s.link.view?.clue?.stage).toBe("reading");

    s.say("arm", { c: "c1", at: Date.now() + 50 });
    s.say("d", 1, { clue: [null], phase: ["board"] });
    vi.advanceTimersByTime(100);
    expect(s.link.view?.clue).toBeNull();

    s.say("state", view({ paused: true }));
    s.say("arm", { c: "c1", at: Date.now() + 50 });
    vi.advanceTimersByTime(100);
    expect(s.link.view?.clue?.stage).toBe("reading");
  });

  it("waits for the state when it has no reading of the server's clock", () => {
    const s = linked();
    s.say("state", view());
    s.say("arm", { c: "c1", at: Date.now() + 50 });
    vi.advanceTimersByTime(100);
    expect(s.link.view?.clue?.stage).toBe("reading");
  });

  it("goes dark again if the state never follows", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", view());
    s.say("arm", { c: "c1", at: Date.now() + 10 });
    vi.advanceTimersByTime(11);
    expect(s.link.view?.clue?.stage).toBe("open");
    vi.advanceTimersByTime(3100);
    expect(s.link.view?.clue?.stage).toBe("reading");
  });
});

describe("pressing", () => {
  const openView = () => view({ clue: { id: "c1", stage: "open", answering: null, buzzes: [], openedAt: 1, attempted: [], dailyDouble: null, allPlay: null, autoUnlockAt: null } as never, me: { playerId: "a", contestantId: "a", canBuzz: true, lockedUntil: 0 } as never });

  it("stamps the press with the clue and this device's clock", async () => {
    skew = 777;
    const s = linked();
    s.say("state", openView());
    const p = s.link.buzz();
    const [, payload, ack] = s.of("player:buzz")[0];
    expect(payload).toEqual({ c: "c1", t: Date.now() + 777 });
    (ack as (a: BuzzAck) => void)({ ok: true, data: { accepted: true, first: true, locked: false } });
    expect((await p).data?.first).toBe(true);
  });

  it("dates the press from when the thumb came down, when the page says it was kept waiting", () => {
    const s = linked();
    s.say("state", openView());
    void s.link.buzz(18);
    expect(s.of("player:buzz")[0][1]).toEqual({ c: "c1", t: Date.now() - 18 });
  });

  it("keeps a press made while the connection is down, and sends it with its time when it is back within a moment", async () => {
    const s = linked();
    s.say("state", openView());
    s.socket.connected = false;
    const pressedAt = Date.now();
    const p = s.link.buzz();
    expect(s.of("player:buzz")).toHaveLength(0);
    vi.advanceTimersByTime(400);
    s.socket.connected = true;
    s.say("connect");
    const [, payload, ack] = s.of("player:buzz")[0];
    expect(payload).toEqual({ c: "c1", t: pressedAt });
    (ack as (a: BuzzAck) => void)({ ok: true, data: { accepted: true, first: false, locked: false } });
    expect((await p).ok).toBe(true);
  });

  it("lets a held press go if the connection takes too long", async () => {
    const s = linked();
    s.say("state", openView());
    s.socket.connected = false;
    const p = s.link.buzz();
    vi.advanceTimersByTime(1600);
    s.socket.connected = true;
    s.say("connect");
    expect(s.of("player:buzz")).toHaveLength(0);
    expect(await p).toEqual({ ok: false, error: "Not connected — reconnecting…" });
  });

  it("frees the button for the next race once someone is in, and says 'still not pressed' again", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", openView());
    void s.link.buzz();
    expect(s.pressed).toEqual([true]);
    (s.of("player:buzz")[0][2] as (a: BuzzAck) => void)({ ok: true, data: { accepted: true, first: false, locked: false } });
    expect(s.pressed).toEqual([true]);
    // Someone else got in...
    s.say("d", 1, { clue: { stage: ["answering"], answering: ["b"] }, me: { canBuzz: [false] } });
    expect(s.pressed).toEqual([true, false]);
    const quiet = s.of("h").length;
    vi.advanceTimersByTime(200);
    expect(s.of("h").length).toBe(quiet);
    // ...and was wrong: the same clue is open again.
    s.say("d", 2, { clue: { stage: ["open"], answering: [null], openedAt: [Date.now()] }, me: { canBuzz: [true] } });
    vi.advanceTimersByTime(200);
    expect(s.of("h").length).toBeGreaterThan(quiet + 10);
    void s.link.buzz();
    expect(s.pressed).toEqual([true, false, true]);
    expect(s.of("player:buzz")).toHaveLength(2);
  });

  it("frees the button even if it never saw who got in, only that the buzzers opened again", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", openView());
    void s.link.buzz();
    s.say("d", 1, { clue: { openedAt: [Date.now()], attempted: [["b"]] } });
    expect(s.pressed).toEqual([true, false]);
    const said = s.of("h").length;
    vi.advanceTimersByTime(100);
    expect(s.of("h").length).toBeGreaterThan(said);
  });

  it("keeps a press made as the buzzer lit when the state then says 'open'", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", view());
    const at = Date.now() + 50;
    s.say("arm", { c: "c1", at });
    vi.advanceTimersByTime(51);
    void s.link.buzz();
    s.say("d", 1, { scores: { a: [5] } });
    s.say("d", 2, { clue: { stage: ["open"], openedAt: [at + 1] }, me: { canBuzz: [true] } });
    expect(s.pressed).toEqual([true]);
  });

  it("is free to press again at once when the press was turned down", () => {
    const s = linked();
    s.say("state", view());
    void s.link.buzz();
    (s.of("player:buzz")[0][2] as (a: BuzzAck) => void)({ ok: true, data: { accepted: true, first: false, locked: true } });
    expect(s.pressed).toEqual([true, false]);
  });

  it("speaks only for the time a beat was meant for when the page was busy and it goes out late", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", openView());
    vi.advanceTimersByTime(36);
    const last = s.of("h").at(-1)![1] as number;
    // The page is held up for 60 ms: the next beat is due 12 ms after the last, and goes out after it all.
    vi.setSystemTime(Date.now() + 60);
    vi.advanceTimersByTime(12);
    const late = s.of("h").find((m) => (m[1] as number) > last)![1] as number;
    expect(late).toBe(last + 12);
    expect(Date.now()).toBeGreaterThan(late + 50);
  });

  it("says 'still not pressed' while the buzzers are open, and stops once it has pressed", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", view());
    vi.advanceTimersByTime(300);
    expect(s.of("h")).toHaveLength(0);
    s.say("d", 1, { clue: { stage: ["open"], openedAt: [Date.now()] }, me: { canBuzz: [true] } });
    vi.advanceTimersByTime(200);
    const said = s.of("h").length;
    expect(said).toBeGreaterThanOrEqual(14);
    expect(s.of("h")[0][1]).toBeTypeOf("number");
    void s.link.buzz();
    vi.advanceTimersByTime(200);
    expect(s.of("h").length).toBe(said);
  });

  it("does not go on saying it for ever when nobody buzzes, and a screen that is not a phone never does", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", openView());
    vi.advanceTimersByTime(30_000);
    expect(s.of("h").length).toBeLessThan(300);
    // Often at first, then less.
    expect(s.of("h").length).toBeGreaterThan(200);
    const tv = linked("display");
    readClock(tv, 0);
    tv.say("state", openView());
    vi.advanceTimersByTime(1000);
    expect(tv.of("h")).toHaveLength(0);
  });
});
