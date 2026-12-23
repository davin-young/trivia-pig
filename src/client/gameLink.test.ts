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

  it("told seconds ahead, sets its timer again close to the moment with the clock read afresh", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", view());
    const at = Date.now() + 4000;
    s.say("arm", { c: "c1", at });
    const soon: ({ clue: string; inMs: number } | null)[] = [];
    (s.link as unknown as { opts: { onOpening: (o: { clue: string; inMs: number } | null) => void } }).opts.onOpening = (o) => soon.push(o);
    vi.advanceTimersByTime(3000);
    // The clock turns out to be 40 ms further on than was thought: the moment is 40 ms sooner.
    s.state.ahead = 40;
    vi.advanceTimersByTime(700);
    expect(s.link.view?.clue?.stage).toBe("reading");
    expect(soon).toHaveLength(0);
    vi.advanceTimersByTime(200);
    // The page is told a moment ahead, for its own lighting...
    expect(soon).toHaveLength(1);
    expect(soon[0]).toMatchObject({ clue: "c1" });
    expect(soon[0]!.inMs).toBeGreaterThan(0);
    expect(soon[0]!.inMs).toBeLessThanOrEqual(150);
    vi.advanceTimersByTime(61);
    // ...and it lights 40 ms before the first reading would have had it.
    expect(s.link.view?.clue?.stage).toBe("open");
    expect(Date.now()).toBeLessThan(at);
    expect(soon.at(-1)).toBeNull();
  });

  it("takes back what it told the page when the notice is put at another moment, or is long past", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", view());
    const soon: unknown[] = [];
    (s.link as unknown as { opts: { onOpening: (o: unknown) => void } }).opts.onOpening = (o) => soon.push(o);
    s.say("arm", { c: "c1", at: Date.now() + 100 });
    expect(soon.at(-1)).toMatchObject({ clue: "c1" });
    // The moment is now seconds off: the page's lighting for the first must not stand.
    s.say("arm", { c: "c1", at: Date.now() + 5000 });
    expect(soon.at(-1)).toBeNull();
    // A notice that sat on a stalled link for seconds is not acted on, and the page is not left waiting on the last.
    s.say("arm", { c: "c1", at: Date.now() + 100 });
    expect(soon.at(-1)).toMatchObject({ clue: "c1" });
    s.say("arm", { c: "c1", at: Date.now() - 5000 });
    expect(soon.at(-1)).toBeNull();
    vi.advanceTimersByTime(300);
    expect(s.link.view?.clue?.stage).toBe("reading");
  });

  it("acts on a notice that came before its first reading of the clock", () => {
    const s = linked();
    s.say("state", view());
    s.say("arm", { c: "c1", at: Date.now() + 800 });
    readClock(s, 0);
    vi.advanceTimersByTime(299);
    expect(s.link.view?.clue?.stage).toBe("reading");
    vi.advanceTimersByTime(2);
    expect(s.link.view?.clue?.stage).toBe("open");
  });

  describe("after a wrong answer", () => {
    /** Bob is answering; the buzzers first opened at 900. */
    const bobAnswering = (me = "a") =>
      view({
        clue: { id: "c1", stage: "answering", answering: "b", buzzes: [{ playerId: "b", at: 1000 }], openedAt: 900, attempted: [], dailyDouble: null, allPlay: null, autoUnlockAt: null },
        me: { playerId: me, contestantId: me, canBuzz: false, lockedUntil: 0 },
        timer: { startedAt: 1000, endsAt: 9000, label: "answer" },
      } as unknown as Partial<GameView>);

    it("lights at the instant it was told, before the ruling arrives, and is in that race from then", () => {
      const s = linked();
      readClock(s, 0);
      s.say("state", bobAnswering());
      const soon: unknown[] = [];
      (s.link as unknown as { opts: { onOpening: (o: unknown) => void } }).opts.onOpening = (o) => soon.push(o);
      const at = Date.now() + 150;
      s.say("arm", { c: "c1", at, out: "b" });
      expect(soon).toHaveLength(1);
      vi.advanceTimersByTime(149);
      // Nothing of the ruling shows before the instant.
      expect(s.link.view?.clue).toMatchObject({ stage: "answering", answering: "b" });
      vi.advanceTimersByTime(2);
      expect(s.link.view?.clue).toMatchObject({ stage: "open", openedAt: at, answering: null, attempted: ["b"], buzzes: [] });
      expect(s.link.view?.me?.canBuzz).toBe(true);
      expect(s.link.view?.timer).toBeNull();
      // No "buzzers open" sound: the room has just heard the ruling.
      expect(s.fx).toEqual([]);
      vi.advanceTimersByTime(30);
      expect(s.of("h").length).toBeGreaterThan(0);

      void s.link.buzz();
      const said = s.of("h").length;
      // Something else changes meanwhile, and then the ruling itself lands: the press stands through both.
      s.say("d", 1, { scores: { b: [-100] } });
      expect(s.link.view?.clue?.stage).toBe("open");
      s.say("d", 2, { clue: { stage: ["open"], answering: [null], openedAt: [at], attempted: [["b"]], buzzes: [[]] }, timer: [null] });
      expect(s.link.view?.clue).toMatchObject({ stage: "open", openedAt: at });
      expect(s.pressed.at(-1)).toBe(true);
      vi.advanceTimersByTime(100);
      // It has pressed: it does not go back to saying "still not pressed".
      expect(s.of("h").length).toBe(said);
      // Cy got in: that is the end of this race.
      s.say("d", 3, { clue: { stage: ["answering"], answering: ["c"] } });
      expect(s.link.view?.clue).toMatchObject({ stage: "answering", answering: "c" });
      expect(s.pressed.at(-1)).toBe(false);
    });

    it("does not light the phone of the one who answered, or tell its page an opening is coming", () => {
      const s = linked();
      readClock(s, 0);
      s.say("state", bobAnswering("b"));
      const soon: unknown[] = [];
      (s.link as unknown as { opts: { onOpening: (o: unknown) => void } }).opts.onOpening = (o) => soon.push(o);
      s.say("arm", { c: "c1", at: Date.now() + 150, out: "b" });
      vi.advanceTimersByTime(151);
      expect(s.link.view?.clue).toMatchObject({ stage: "open", attempted: ["b"] });
      expect(s.link.view?.me?.canBuzz).toBe(false);
      expect(soon.filter(Boolean)).toHaveLength(0);
      vi.advanceTimersByTime(100);
      expect(s.of("h")).toHaveLength(0);
    });

    it("stays as it was when the ruling is called off, and goes dark again if the ruling never comes", () => {
      const s = linked();
      readClock(s, 0);
      s.say("state", bobAnswering());
      s.say("arm", { c: "c1", at: Date.now() + 150, out: "b" });
      s.say("arm", { c: "c1", at: null });
      vi.advanceTimersByTime(200);
      expect(s.link.view?.clue).toMatchObject({ stage: "answering", answering: "b" });

      const lost = linked();
      readClock(lost, 0);
      lost.say("state", bobAnswering());
      lost.say("arm", { c: "c1", at: Date.now() + 150, out: "b" });
      vi.advanceTimersByTime(160);
      expect(lost.link.view?.clue?.stage).toBe("open");
      vi.advanceTimersByTime(3200);
      expect(lost.link.view?.clue).toMatchObject({ stage: "answering", answering: "b" });
    });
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

  it("sends three small messages behind a press, so a lost packet is noticed at once", () => {
    const s = linked();
    s.say("state", openView());
    void s.link.buzz();
    expect(s.of("g")).toHaveLength(0);
    vi.advanceTimersByTime(45);
    expect(s.of("g")).toHaveLength(3);
    vi.advanceTimersByTime(500);
    expect(s.of("g")).toHaveLength(3);
  });

  it("tells the server when the page is hidden and when it is back, and says nothing while hidden", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", openView());
    vi.advanceTimersByTime(50);
    s.link.setHidden(true);
    s.link.setHidden(true);
    expect(s.of("a")).toEqual([["a", 1]]);
    const said = s.of("h").length;
    vi.advanceTimersByTime(200);
    expect(s.of("h").length).toBe(said);
    // A new connection is told again.
    s.say("connect");
    expect(s.of("a")).toEqual([["a", 1], ["a", 1]]);
    s.link.setHidden(false);
    expect(s.of("a").at(-1)).toEqual(["a", 0]);
    vi.advanceTimersByTime(100);
    expect(s.of("h").length).toBeGreaterThan(said);
    // A big screen has nothing to say about it.
    const tv = linked("display");
    tv.link.setHidden(true);
    expect(tv.of("a")).toHaveLength(0);
  });

  it("tells the server the page is back when it came back while the link was down", () => {
    const s = linked();
    readClock(s, 0);
    s.link.setHidden(true);
    expect(s.of("a")).toEqual([["a", 1]]);
    // The link drops; the player unlocks the phone; the same session comes back, still marked hidden on the server.
    s.socket.connected = false;
    s.link.setHidden(false);
    expect(s.of("a")).toHaveLength(1);
    s.socket.connected = true;
    s.say("connect");
    expect(s.of("a").at(-1)).toEqual(["a", 0]);
    // A page that was never hidden has nothing to take back.
    const t = linked();
    t.say("connect");
    expect(t.of("a")).toHaveLength(0);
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

describe("the detailed record of a clue", () => {
  const at = (stage: string, over: Record<string, unknown> = {}, id = "c1") =>
    view({ clue: { ...view().clue!, id, stage, ...over } as never, me: { ...view().me!, canBuzz: stage === "open" } as never });
  const details = (s: ReturnType<typeof linked>) => s.of("client:detail").map((m) => m[1] as { clue: string; t0: number | null; ev: (number | string | null)[][]; beats?: number[]; page?: unknown; clock?: unknown });
  const whats = (d: { ev: (number | string | null)[][] }) => d.ev.map((e) => e[1]);

  it("is kept to itself while the clue is on and sent a moment after it is over", () => {
    const s = linked();
    (s.link as unknown as { opts: { facts: () => Record<string, number> } }).opts.facts = () => ({ cores: 8 });
    readClock(s, 0);
    s.say("state", at("reading"));
    const opens = Date.now() + 300;
    s.say("arm", { c: "c1", at: opens });
    vi.advanceTimersByTime(301);
    expect(s.link.view?.clue?.stage).toBe("open");
    s.say("state", at("open", { openedAt: opens }));
    vi.advanceTimersByTime(60);
    void s.link.buzz();
    s.link.note("frame", 4.2);
    vi.advanceTimersByTime(40);
    s.say("state", at("answering", { openedAt: opens, answering: "a" }));
    // The server's answer to the press comes a little after the news of who got in.
    vi.advanceTimersByTime(5);
    (s.of("player:buzz")[0][2] as (a: unknown) => void)({ ok: true, data: { accepted: true } });
    vi.advanceTimersByTime(5000);
    // The race is over but the clue is not (a wrong answer would open the buzzers again): still nothing.
    expect(details(s)).toHaveLength(0);
    s.say("state", at("revealed", { openedAt: opens, answering: "a" }));
    expect(details(s)).toHaveLength(0);
    vi.advanceTimersByTime(2500);
    const sent = details(s);
    expect(sent).toHaveLength(1);
    expect(sent[0].clue).toBe("c1");
    expect(typeof sent[0].t0).toBe("number");
    expect(sent[0].page).toEqual({ cores: 8 });
    expect(sent[0].clock).toMatchObject({ resets: 0 });
    // Told of the opening, set its timer, lit, heard the state say so, pressed, heard who got in.
    for (const what of ["state", "arm", "aim", "lit", "press", "frame", "result", "ack"]) expect(whats(sent[0])).toContain(what);
    // The press, 60 ms after the buzzers opened; its answer 45 ms after it, and it counted.
    const pressed = sent[0].ev.find((e) => e[1] === "press")!;
    expect((pressed[0] as number) - (sent[0].ev.find((e) => e[1] === "lit")![0] as number)).toBeGreaterThanOrEqual(59);
    expect(sent[0].ev.find((e) => e[1] === "ack")!.slice(2)).toEqual([45, 1, 0]);
    const lit = sent[0].ev.find((e) => e[1] === "lit")!;
    expect(lit[0]).toBeGreaterThanOrEqual(300);
    expect(Math.abs(lit[2] as number)).toBeLessThanOrEqual(2);
    // "Still not pressed" was said a few times before the press.
    expect(sent[0].beats![0]).toBeGreaterThan(2);
    // Times count up from the first entry.
    const times = sent[0].ev.map((e) => e[0] as number);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    // Nothing more is sent for that clue.
    vi.advanceTimersByTime(10_000);
    expect(details(s)).toHaveLength(1);
  });

  it("waits out the next clue when that one is already on", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", at("reading"));
    s.say("state", at("revealed"));
    // The host is quick: the next clue is up before this screen's moment to send has come.
    vi.advanceTimersByTime(200);
    s.say("state", at("reading", {}, "c2"));
    vi.advanceTimersByTime(20_000);
    expect(details(s)).toHaveLength(0);
    s.say("state", at("open", { openedAt: Date.now() }, "c2"));
    vi.advanceTimersByTime(20_000);
    expect(details(s)).toHaveLength(0);
    // Between clues, both records go.
    s.say("state", view({ clue: null }));
    vi.advanceTimersByTime(2500);
    expect(details(s).map((d) => d.clue)).toEqual(["c1", "c2"]);
  });

  it("is not sent while this screen has been told of an opening that is a moment away", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", at("reading"));
    s.say("state", view({ clue: null }));
    // A stray notice for a clue this screen has yet to see: hold everything.
    s.say("arm", { c: "c9", at: Date.now() + 30_000 });
    vi.advanceTimersByTime(5000);
    expect(details(s)).toHaveLength(0);
    s.say("arm", { c: "c9", at: null });
    s.say("state", view({ clue: null }));
    vi.advanceTimersByTime(2500);
    expect(details(s)).toHaveLength(1);
  });

  it("keeps the last few when it cannot send, notes nothing between clues, and caps how long one gets", () => {
    const s = linked();
    readClock(s, 0);
    s.link.note("frame", 1);
    s.socket.connected = false;
    for (const id of ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"]) {
      s.say("state", at("reading", {}, id));
      if (id === "c8") for (let i = 0; i < 400; i++) s.link.note("busy", i);
      s.say("state", view({ clue: null }));
      vi.advanceTimersByTime(3000);
    }
    expect(details(s)).toHaveLength(0);
    s.socket.connected = true;
    s.say("state", view({ clue: null }));
    vi.advanceTimersByTime(2500);
    const sent = details(s) as unknown as { clue: string; ev: unknown[]; dropped?: number }[];
    expect(sent.map((d) => d.clue)).toEqual(["c3", "c4", "c5", "c6", "c7", "c8"]);
    expect(sent[5].ev.length).toBeLessThanOrEqual(150);
    expect(sent[5].dropped).toBeGreaterThan(200);
    expect(sent[0].ev.some((e) => (e as unknown[])[1] === "frame")).toBe(false);
  });

  it("sends nothing the server would turn the whole record away for", async () => {
    const { clientEvents } = await import("@/shared/protocol");
    const s = linked();
    (s.link as unknown as { opts: { facts: () => Record<string, unknown> } }).opts.facts = () => ({ cores: 8, netMbps: Infinity, net: "x".repeat(90), aVeryLongNameForAFact: 1, visible: true, odd: NaN });
    readClock(s, 0);
    s.say("state", at("reading"));
    s.link.note("a-name-that-is-much-too-long-to-keep", NaN, Infinity, -Infinity, 1e15);
    s.link.note("frame", 1.5, "t".repeat(200), true, null, 7, 8, 9);
    for (let i = 0; i < 400; i++) s.link.note("busy", i);
    s.say("state", view({ clue: null }));
    vi.advanceTimersByTime(2500);
    const [sent] = details(s);
    expect(clientEvents["client:detail"].safeParse(sent).success).toBe(true);
    expect(sent.page).toEqual({ cores: 8, visible: true });
    expect(sent.ev.find((e) => String(e[1]).startsWith("a-name"))).toEqual([expect.any(Number), "a-name-that-is-much-too-", null, null, null, null]);
    expect(sent.ev.find((e) => e[1] === "frame")).toEqual([expect.any(Number), "frame", 1.5, "t".repeat(24), true, null]);
    // And an ordinary record passes as it is.
    const plain = linked();
    readClock(plain, 0);
    plain.say("state", at("reading"));
    plain.say("arm", { c: "c1", at: Date.now() + 300 });
    vi.advanceTimersByTime(400);
    void plain.link.buzz();
    plain.say("state", view({ clue: null }));
    vi.advanceTimersByTime(2500);
    expect(clientEvents["client:detail"].safeParse(JSON.parse(JSON.stringify(details(plain)[0]))).success).toBe(true);
  });

  it("stops when the server says it keeps no such records", () => {
    const s = linked();
    readClock(s, 0);
    s.say("state", at("reading"));
    s.say("state", view({ clue: null }));
    vi.advanceTimersByTime(2500);
    const first = s.of("client:detail");
    expect(first).toHaveLength(1);
    (first[0][2] as (a: { ok: boolean; error?: string }) => void)({ ok: false, error: "off" });
    s.say("state", at("reading", {}, "c2"));
    s.say("state", view({ clue: null }));
    vi.advanceTimersByTime(5000);
    expect(s.of("client:detail")).toHaveLength(1);
  });

  it("is not made by a tab from before the update", () => {
    const w = wire();
    const old = new GameLink(w.socket, { role: "player", clock, legacy: true, onView: () => {} });
    w.say("state", at("reading"));
    old.note("frame", 1);
    w.say("state", view({ clue: null }));
    vi.advanceTimersByTime(5000);
    expect(w.of("client:detail")).toHaveLength(0);
    old.dispose();
  });
});

