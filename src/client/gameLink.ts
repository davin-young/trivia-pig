import type { GameView } from "@/engine/views";
import type { FxEvent } from "@/shared/protocol";
import { ClockSync } from "@/shared/clockSync";
import { decodeInk, inkAsRefs, WIRE_LEVEL, WIRE_INK } from "@/shared/inkWire";
import { applyPatch, type Patch } from "@/shared/patch";
import type { Drawing } from "@/shared/strokes";

/**
 * Everything a screen does with its connection that is about time and size, kept apart from
 * React so the page, the tests and the benchmark (scripts/bench-buzz.ts) all run the same code:
 *
 *  - putting the state together from the patches the server sends (shared/patch.ts);
 *  - reading the server's clock (shared/clockSync.ts);
 *  - lighting the buzzer at the moment the server named, on every screen at once, in place of
 *    whenever each screen's message happens to land;
 *  - stamping a press with the time it was made, so a press held up on its way to the server
 *    still counts from when the thumb came down;
 *  - timing all of the above and telling the server, so it can be looked at afterwards.
 */

/** The part of a Socket.IO socket used here. The benchmark puts a slow link behind the same shape. */
export interface LinkSocket {
  on(event: string, fn: (...args: never[]) => void): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  readonly connected: boolean;
}

export interface LinkOptions {
  role: "display" | "host" | "player";
  /** This device's own clock in ms. It only has to tick steadily: the server's answers give it meaning. */
  clock?: () => number;
  onView: (view: GameView) => void;
  onFx?: (fx: FxEvent) => void;
  /** This screen lost its place and asked for the whole state again. */
  onResync?: (why: string) => void;
  /**
   * This phone has a press in the race that is on (true), or may press (false). A race ends when
   * someone gets in: if their answer is wrong the buzzers open again, on the same clue, and
   * everyone who lost the first race is free to press in the next.
   */
  onPressed?: (pressed: boolean) => void;
  /**
   * The buzzers open in `inMs` from now (called a moment ahead, with the clock read afresh), or
   * null: that opening is over or called off. For lighting the page without waiting for a timer
   * (PlayerClient sets an animation going that runs even while the page is busy).
   */
  onOpening?: (o: { clue: string; inMs: number } | null) => void;
  /** A few facts about the page and the device for the detailed record: cores, memory, kind of network. */
  facts?: () => Record<string, number | string | boolean>;
  /** Behave like a screen from before patches, clock reading and stamped presses (benchmark baseline only). */
  legacy?: boolean;
}

export interface BuzzAck {
  ok: boolean;
  error?: string;
  data?: { accepted: boolean; first: boolean; locked: boolean; early?: boolean };
}

/** What the server is told after a clue, for its timing records. All in ms. */
export interface PerfReport {
  /** How long after the server opened the buzzers this screen showed it. */
  openLag?: number;
  /** The buzzer was lit from the server's advance notice, not from the state arriving. */
  armed?: boolean;
  /** Press to the server's answer landing. */
  ack?: number;
  /** Press to this screen knowing who got in. */
  result?: number;
  /** The last state message: from landing to on the glass. */
  paint?: number;
  /** How long the page kept the press waiting before it got to it (see inputTime.ts). */
  input?: number;
  /** How well this screen knows the server's clock (plus or minus). */
  clockErr?: number;
  rtt?: number;
}

const PING_QUIET_MS = 5_000;
/** While a clue is being read: often enough to keep a phone's radio awake and its clock reading fresh. */
const PING_HOT_MS = 250;
const HELD_PRESS_MS = 1_500;
/**
 * While the buzzers are open and this phone has not pressed, it says so (see `beat`): often
 * for the first moments, when nearly every press comes, then less often.
 */
const BEAT_FAST_MS = 12;
const BEAT_FAST_FOR_MS = 1_500;
const BEAT_MS = 30;
/** A beat this late means the page was busy: a press may be waiting its turn behind it. */
const BEAT_LATE_MS = 8;
/** ...for this long in all. After that nobody is racing any more. */
const BEAT_FOR_MS = 6_000;
/** A buzzer lit ahead of the state goes dark again if the state never follows. */
const LIT_GRACE_MS = 3_000;
/**
 * From far off, the timer for the agreed moment is set again this close to it, with the clock
 * read afresh. The page is told then, too: long enough ahead to set its own lighting going
 * (PlayerClient measures a few frames first).
 */
const AIM_MS = 160;
/**
 * Small messages sent behind a press, this long after it. If the press's packet is lost on the
 * way, the packets behind it are how the phone's network stack finds out at once and sends it
 * again (RFC 8985). A packet with nothing behind it waits for a timer instead: 200 ms and more.
 */
const GUARD_AFTER_MS = [8, 20, 40];

/**
 * A screen's step-by-step record of one clue: when it was told of the opening, when it lit, how
 * late its own timers ran, the press and its answer. Kept in memory while the clue is on, which
 * costs one small array an entry, and sent to the server only once the clue is over, to be read
 * when someone asks "what happened there?" (docs/BUZZER.md, "The detailed record").
 */
interface Trail {
  clue: string;
  /** This screen's clock at the first entry, and what the server's clock was then as this screen knew it when the clue ended. */
  t0: number;
  at?: number | null;
  /** [ms since t0, what, ...figures] */
  ev: (number | string | boolean | null)[][];
  dropped: number;
  /** "Still not pressed" messages sent, when the last one went, and the longest gap between two. */
  beats: number;
  lastBeat: number;
  gap: number;
}
const TRAIL_MAX = 150;
/**
 * A finished record goes this long after its clue is over, each screen at its own moment in
 * the span so a room of phones does not send as one, and only if no race is on by then: the
 * records of the last few clues wait for the next quiet moment.
 */
const DETAIL_AFTER_MS = [300, 1500];
const DETAIL_KEEP = 6;
const r1 = (n: number) => Math.round(n * 10) / 10;

const defaultClock = () => (typeof performance !== "undefined" ? performance.timeOrigin + performance.now() : Date.now());

export class GameLink {
  /** The server's clock minus ours. */
  readonly sync = new ClockSync();
  private readonly clock: () => number;
  private readonly lean: boolean;

  /** The state as it came off the wire (drawings may be numbers), and the count of the last message applied. */
  private wire: GameView | null = null;
  private seq = 0;
  private ink: ReadonlyMap<number, Drawing> = new Map();
  /** The state with whole drawings, before the lit buzzer is put on top. */
  private whole: GameView | null = null;
  view: GameView | null = null;
  /** Until the first clock reading: the difference a state message's own time suggests. */
  private rough = 0;

  private askedAt = -Infinity;
  /** A patch could not be applied: waiting for the state to come whole. */
  private lost = false;
  private lostTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setTimeout> | null = null;
  private armTimer: ReturnType<typeof setTimeout> | null = null;
  private litTimer: ReturnType<typeof setTimeout> | null = null;
  private armed: Told | null = null;
  private lit: (Told & { shown: number }) | null = null;
  /**
   * Who played the "buzzers open" cue for this opening: this screen, at the agreed moment, or
   * the server's own cue. Whichever comes second is not played. Null once that opening is over.
   */
  private openCue: "screen" | "server" | null = null;
  private held: { payload: unknown; at: number; done: (a: BuzzAck) => void } | null = null;
  private disposed = false;
  private beatTimer: ReturnType<typeof setTimeout> | null = null;
  private beatSince = 0;
  /** The clue this phone has a press out for, in the race that is on (see onPressed). */
  private pressedFor: string | null = null;
  private presses = 0;
  /** The page is hidden. */
  private hidden = false;
  /** The server has been told so at some time: a connection that comes back may still believe it. */
  private saidHidden = false;

  /** Timing of the clue on screen, sent to the server once it is over. */
  private perf: PerfReport & { clue?: string; pressAt?: number; shownOpenAt?: number } = {};
  /** The record of the clue on screen, and those of clues that are over and not yet sent. */
  private trail: Trail | null = null;
  private finished: Trail[] = [];
  private detailTimer: ReturnType<typeof setTimeout> | null = null;
  /** The server keeps no such records: stop making them. */
  private detailOff = false;
  /** Counted here so the page can show them. */
  stats = { states: 0, patches: 0, resyncs: 0, lastHandleMs: 0 };

  constructor(
    private socket: LinkSocket,
    private opts: LinkOptions,
  ) {
    this.clock = opts.clock ?? defaultClock;
    this.lean = !opts.legacy;
    const on = (event: string, fn: (...args: never[]) => void) => socket.on(event, fn);

    on("state", ((sent: GameView) => {
      const t = this.clock();
      this.stats.states++;
      this.wire = sent;
      this.seq = 0;
      this.lost = false;
      if (this.lostTimer) clearTimeout(this.lostTimer);
      this.lostTimer = null;
      this.rough = sent.serverNow - t;
      this.take(t);
    }) as never);
    on("d", ((n: number, patch: Patch) => {
      const t = this.clock();
      // Out of step: nothing more can be applied until the state has come whole again.
      if (this.lost || !this.wire || n !== this.seq + 1) return this.resync(this.wire ? "missed a change" : "no state yet");
      this.stats.patches++;
      this.wire = applyPatch(this.wire, patch);
      this.seq = n;
      this.take(t);
    }) as never);
    // The server's own measurement of the round trip. A current screen answers with its clock.
    on("rtt", ((ack?: (clock?: number) => void) => ack?.(this.lean ? this.clock() : undefined)) as never);
    on("arm", ((a: { c: string; at: number | null; out?: string }) => this.onArm(a)) as never);
    on("fx", ((fx: FxEvent) => {
      if (fx.cue === "buzzersOpen") {
        // This screen already played the opening from the advance notice.
        if (this.openCue === "screen") return;
        this.openCue = "server";
      }
      this.opts.onFx?.(fx);
    }) as never);
    on("disconnect", ((why: unknown) => this.note("dc", typeof why === "string" ? why.slice(0, 24) : null)) as never);
    on("connect", (() => {
      this.note("rc");
      this.burst();
      // A new connection knows nothing of this page; one that came back may know what is no longer so.
      if (this.hidden || this.saidHidden) this.sayAway();
      const h = this.held;
      this.held = null;
      if (h && this.clock() - h.at <= HELD_PRESS_MS) this.send(h.payload, h.done);
      else h?.done({ ok: false, error: "Not connected — reconnecting…" });
    }) as never);
    if (socket.connected) this.burst();
  }

  // ------------------------------------------------------------------ clock

  /** The server's clock, now. */
  now = (): number => this.clock() + (this.sync.ready ? this.sync.offset : this.rough);

  private ping() {
    if (!this.lean || !this.socket.connected) return;
    const t0 = this.clock();
    this.socket.emit("clock", (server: unknown) => {
      if (typeof server !== "number") return;
      const was = this.sync.ready ? this.sync.offset : null;
      this.sync.add(t0, this.clock(), server);
      // A reading that moved the clock by a millisecond or more while a clue is on is worth a line.
      if (this.trail && (was === null || Math.abs(this.sync.offset - was) >= 1)) this.note("clock", was === null ? null : r1(this.sync.offset - was), r1(this.sync.error), Math.round(this.clock() - t0));
      // A notice that came before the first reading of the clock can be acted on now.
      if (this.armed && !this.armTimer) this.aim();
    });
  }

  /** A few readings close together: on connecting, and when the page comes back from sleep. */
  burst() {
    if (!this.lean || this.disposed) return;
    for (const ms of [0, 60, 140, 260, 420]) setTimeout(() => !this.disposed && this.ping(), ms);
    this.schedulePing();
  }

  /**
   * The page is back in front. Its clock may have stood still while it slept; fresh readings
   * that disagree with the old ones push them out (see ClockSync), so a few now is all it takes.
   */
  wake() {
    this.burst();
  }

  private get hot(): boolean {
    const c = this.whole?.clue;
    return !!c && !this.whole?.paused && (c.stage === "reading" || c.stage === "open");
  }

  private schedulePing() {
    if (this.pingTimer) clearTimeout(this.pingTimer);
    if (!this.lean || this.disposed) return;
    this.pingTimer = setTimeout(
      () => {
        this.ping();
        this.schedulePing();
      },
      this.hot ? PING_HOT_MS : PING_QUIET_MS,
    );
  }

  // ------------------------------------------------------------------ state

  /** Ask for the whole state. Not more than once every two seconds, and again until it comes. */
  private resync(why: string) {
    this.note("resync", why.slice(0, 24));
    this.lost = true;
    const wait = 2000 - (this.clock() - this.askedAt);
    if (wait > 0) {
      this.lostTimer ??= setTimeout(() => {
        this.lostTimer = null;
        if (this.lost && !this.disposed) this.resync(why);
      }, wait + 20);
      return;
    }
    this.askedAt = this.clock();
    this.stats.resyncs++;
    this.opts.onResync?.(why);
    this.socket.emit("state:resync", {});
    this.lostTimer ??= setTimeout(() => {
      this.lostTimer = null;
      if (this.lost && !this.disposed) this.resync(why);
    }, 2020);
  }

  private take(landed: number) {
    const wasHot = this.hot;
    const got = decodeInk(this.wire!, this.ink);
    this.ink = got.keep;
    // Keep the state the way the server keeps it for this screen: drawings as numbers.
    if (got.whole && this.lean) this.wire = inkAsRefs(this.wire!);
    // A number this screen has no drawing for: it lost its place. Ask for the state whole.
    if (got.missing) this.resync("missing drawing");
    const before = this.whole;
    this.whole = got.view;
    // The state is only now saying what this screen showed at the agreed moment, or has yet to
    // say it: that is the race this phone is already in, not a new one.
    const lit = this.lit;
    const is = got.view.clue;
    const same = !!lit && !!is && is.id === lit.c && (pending(is, lit) || (is.stage === "open" && is.openedAt !== null && Math.abs(is.openedAt - lit.at) < 50));
    if (raceOver(before, got.view) && !same) {
      this.openCue = null;
      this.setPressed(null);
      // A new race may already be on (both messages landed together): say "still not pressed" afresh.
      if (this.beatTimer) clearTimeout(this.beatTimer);
      this.beatTimer = null;
    }
    this.track(before, got.view, landed);
    if (this.hot !== wasHot) this.schedulePing();
    this.present();
    if (this.finished.length && !this.detailTimer) this.sendDetailSoon();
    this.stats.lastHandleMs = this.clock() - landed;
  }

  /** Give the page the state, with the buzzer lit if its moment has come before the state said so. */
  private present() {
    const v = this.whole;
    if (!v) return;
    const c = v.clue;
    const lit = this.lit;
    if (lit && (!c || c.id !== lit.c || !pending(c, lit) || this.clock() - lit.shown > LIT_GRACE_MS)) {
      // The state caught up (or the clue is gone): nothing to add any more.
      if (!c || c.id !== lit.c || !pending(c, lit)) this.lit = null;
      this.view = v;
    } else if (lit && c && !v.paused) {
      // After a wrong answer: that turn is over, and whoever had it has had their go.
      const attempted = lit.out && !c.attempted.includes(lit.out) ? [...c.attempted, lit.out] : c.attempted;
      this.view = { ...v, clue: { ...c, stage: "open", openedAt: lit.at, buzzes: [], autoUnlockAt: null, answering: null, attempted } };
      if (lit.out) this.view.timer = null;
      if (v.me) this.view.me = { ...v.me, canBuzz: !!v.me.contestantId && !c.dailyDouble && !c.allPlay && (v.settings.allowRebuzz || !attempted.includes(v.me.contestantId)) };
    } else this.view = v;
    this.beat();
    this.opts.onView(this.view);
  }

  /**
   * "Still not pressed." When someone buzzes, the server has to be sure no earlier press is on
   * its way from a slower phone before it says who got in. It used to wait a fixed time for
   * that. A phone that keeps saying "not me, as of now" lets it stop waiting for that phone
   * the moment the word arrives: a press made earlier would have arrived first.
   */
  private beat() {
    const v = this.view;
    const c = v?.clue;
    const want = this.lean && this.opts.role === "player" && !!c && c.stage === "open" && !!v?.me?.canBuzz && this.pressedFor !== c.id && this.sync.ready && this.socket.connected && !this.hidden;
    if (!want) {
      if (this.beatTimer) clearTimeout(this.beatTimer);
      this.beatTimer = null;
      return;
    }
    if (this.beatTimer) return;
    this.beatSince = this.clock();
    // (The silence between two races is not a gap between messages.)
    if (this.trail) this.trail.lastBeat = 0;
    let due = this.beatSince;
    const say = () => {
      const now = this.clock();
      const since = now - this.beatSince;
      // The timer is left set when it runs out, so it does not start again for this opening.
      if (since > BEAT_FOR_MS || !this.socket.connected || this.disposed) return;
      // When the page was busy a thumb may have come down meanwhile, and that press is dated from
      // the thumb (inputTime.ts). So a late beat speaks only for the time it was meant for.
      this.socket.emit("h", Math.round((now - due > BEAT_LATE_MS ? due : now) * 10) / 10);
      const t = this.trail;
      if (t) {
        if (t.lastBeat && now - t.lastBeat > t.gap) t.gap = now - t.lastBeat;
        t.lastBeat = now;
        t.beats++;
      }
      const gap = since < BEAT_FAST_FOR_MS ? BEAT_FAST_MS : BEAT_MS;
      due = now + gap;
      this.beatTimer = setTimeout(say, gap);
    };
    say();
  }

  // ------------------------------------------------------------------ the agreed moment

  private onArm(a: { c: string; at: number | null; out?: string }) {
    if (!this.lean) return;
    if (this.armTimer) clearTimeout(this.armTimer);
    this.armTimer = null;
    // Another opening than the last one, or none after all.
    this.openCue = null;
    if (a.at === null) {
      // The host stopped it in the last moment.
      this.note("arm", null);
      this.armed = null;
      this.tellOpening(null);
      if (this.lit?.c === a.c) {
        this.lit = null;
        this.present();
      }
      return;
    }
    // Whatever the page was told of the opening before this one no longer holds.
    this.tellOpening(null);
    const cur = this.whole?.clue;
    this.armed = { c: a.c, at: a.at, out: a.out, prev: cur?.id === a.c ? cur.openedAt : null };
    // How far off the instant is on this screen's clock as the notice lands (null: the clock is not read yet).
    this.note("arm", this.sync.ready ? Math.round(this.sync.toLocal(a.at) - this.clock()) : null, a.out ? 1 : 0);
    // Without a clock reading there is no telling when that moment is here: wait for one, or for the state.
    if (this.sync.ready) this.aim();
  }

  /**
   * Set the timer for the agreed moment. The notice can come seconds ahead; the timer is set
   * again close to the moment, because by then the clock has been read again and a long timer
   * does not keep time as well as a short one.
   *
   * Aim for the moment itself. The clock reading can be off a few ms either way, and the
   * server allows for that: a press a hair "before" the opening still counts (EARLY_GRACE_MS).
   */
  private aim() {
    const a = this.armed;
    if (!a) return;
    const wait = this.sync.toLocal(a.at) - this.clock();
    // Long past (the notice sat on a stalled link): the state says it by now, or is about to.
    if (wait < -LIT_GRACE_MS) {
      this.armed = null;
      return void this.tellOpening(null);
    }
    if (wait > AIM_MS + 30) {
      this.armTimer = setTimeout(() => this.aim(), wait - AIM_MS);
      return;
    }
    // The timer for the instant itself is set: this far ahead.
    this.note("aim", r1(wait));
    const cur = this.whole?.clue;
    if (cur?.id === a.c && pending(cur, a) && !this.whole?.paused && this.mayPressAfter(a)) this.tellOpening({ clue: a.c, inMs: Math.max(0, wait) });
    this.armTimer = setTimeout(() => this.light(a), Math.max(0, wait));
  }

  /** Tell the page of an opening a moment away, or that the one it was told of no longer holds. */
  private toldOpening = false;
  private tellOpening(o: { clue: string; inMs: number } | null) {
    if (!o && !this.toldOpening) return;
    this.toldOpening = !!o;
    this.opts.onOpening?.(o);
  }

  /** Will this phone's player be able to press when that opening comes? */
  private mayPressAfter(a: Told): boolean {
    const v = this.whole;
    const c = v?.clue;
    const mine = v?.me?.contestantId;
    if (this.opts.role !== "player" || !v || !c || !mine || c.dailyDouble || c.allPlay) return false;
    return v.settings.allowRebuzz || (mine !== a.out && !c.attempted.includes(mine));
  }

  private light(a: Told) {
    const { c, at } = a;
    this.armTimer = null;
    this.armed = null;
    const cur = this.whole?.clue;
    if (!cur || cur.id !== c || !pending(cur, a) || this.whole?.paused) {
      // Its own timer had nothing to do: the news got here first, or the opening is off. And how late the timer was.
      this.note("unlit", this.whole?.paused ? "paused" : !cur || cur.id !== c ? "gone" : cur.stage, r1(this.clock() - this.sync.toLocal(at)));
      return void this.tellOpening(null);
    }
    this.lit = { ...a, shown: this.clock() };
    // Lit by this screen's own timer: this long after the instant, by its own clock.
    this.note("lit", r1(this.clock() - this.sync.toLocal(at)), a.out ? 1 : 0);
    this.noteOpen(c, at, true);
    // (After a wrong answer there is no "buzzers open" sound: the room has just heard the ruling.)
    if (this.opts.role !== "player" && this.openCue === null && !a.out) {
      this.openCue = "screen";
      this.opts.onFx?.({ cue: "buzzersOpen" });
    }
    this.present();
    this.tellOpening(null);
    if (this.litTimer) clearTimeout(this.litTimer);
    this.litTimer = setTimeout(() => this.lit && this.present(), LIT_GRACE_MS + 50);
  }

  // ------------------------------------------------------------------ pressing

  /**
   * The page went out of sight (the phone was locked, or its owner is in another app) or came
   * back. A hidden page cannot be pressed and stops saying "still not pressed", so the server is
   * told: otherwise every buzz in the room waits out this phone's whole allowance.
   */
  setHidden(hidden: boolean) {
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    this.note(hidden ? "hidden" : "shown");
    this.sayAway();
    this.beat();
  }

  private sayAway() {
    if (!this.lean || this.opts.role !== "player" || !this.socket.connected) return;
    if (this.hidden) this.saidHidden = true;
    this.socket.emit("a", this.hidden ? 1 : 0);
  }

  private setPressed(clue: string | null) {
    if (clue === this.pressedFor) return;
    this.pressedFor = clue;
    this.opts.onPressed?.(clue !== null);
  }

  /**
   * Press the buzzer. Stamped with this device's clock and the clue it was for. `waited` is
   * how long ago the thumb came down, when the page knows (see inputTime.ts).
   */
  buzz(waited = 0): Promise<BuzzAck> {
    const c = this.view?.clue;
    const t = this.clock() - Math.max(0, waited);
    const payload = this.lean && c ? { c: c.id, t: Math.round(t * 10) / 10 } : {};
    if (this.perf.clue === c?.id && this.perf.pressAt === undefined) {
      this.perf.pressAt = t;
      this.perf.input = Math.round(waited * 10) / 10;
    }
    // The press: how long the page kept it waiting, and what the button showed.
    this.note("press", r1(waited), c?.stage ?? null);
    // The press is on its way: nothing more to say until it is answered.
    const forClue = c?.id ?? null;
    const press = ++this.presses;
    this.setPressed(forClue);
    this.beat();
    return new Promise((resolve) => {
      let settled = false;
      const done = (a: BuzzAck) => {
        if (settled) return;
        settled = true;
        if (a.ok && this.perf.pressAt === t) this.perf.ack = this.clock() - t;
        // The server's answer: this long after the press; did it count, was it too early.
        this.note("ack", r1(this.clock() - t), a.ok ? (a.data?.accepted ? 1 : 0) : (a.error ?? "").slice(0, 24), a.ok && a.data?.locked ? 1 : 0);
        // Turned down (too early, say): this phone may press again, so it is back among the ones waited for.
        // (Unless it has pressed again since: that press is the one that stands.)
        if ((!a.ok || !a.data?.accepted || a.data.locked) && press === this.presses) {
          this.setPressed(null);
          this.beat();
        }
        resolve(a);
      };
      setTimeout(() => done({ ok: false, error: "No response from server" }), 8000);
      if (this.socket.connected) return this.send(payload, done);
      // The link dropped this instant: keep the press, with its time, for when it is back.
      if (!this.lean) return done({ ok: false, error: "Not connected — reconnecting…" });
      this.held?.done({ ok: false, error: "Not connected — reconnecting…" });
      this.held = { payload, at: t, done };
    });
  }

  private send(payload: unknown, done: (a: BuzzAck) => void) {
    this.socket.emit("player:buzz", payload, (ack: BuzzAck) => done(ack ?? { ok: false, error: "No response from server" }));
    if (!this.lean) return;
    for (const ms of GUARD_AFTER_MS) setTimeout(() => !this.disposed && this.socket.connected && this.socket.emit("g"), ms);
  }

  // ------------------------------------------------------------------ timing

  private noteOpen(clue: string, openedAt: number, armed: boolean) {
    if (this.perf.clue !== clue) this.perf = { clue };
    if (this.perf.shownOpenAt !== undefined) return;
    this.perf.shownOpenAt = this.clock();
    this.perf.armed = armed;
    this.perf.openLag = Math.round(this.now() - openedAt);
  }

  private track(before: GameView | null, v: GameView, landed: number) {
    const c = v.clue;
    // The record of this clue: begun when it comes up, ended when it is over or gone.
    if (c && c.stage !== "revealed") this.trailFor(c.id);
    else this.endTrail();
    if (c && this.trail && (before?.clue?.id !== c.id || before.clue.stage !== c.stage || before.clue.openedAt !== c.openedAt)) {
      // What the server says the clue is at, as it lands here; for "open", how long after the opening.
      this.note("state", c.stage, c.stage === "open" && c.openedAt !== null ? Math.round(this.now() - c.openedAt) : c.stage === "answering" ? (c.answering === v.me?.playerId ? "me" : "other") : null);
    }
    if (before && before.paused !== v.paused) this.note(v.paused ? "paused" : "resumed");
    if (c && c.stage === "reading" && this.perf.clue !== c.id) this.perf = { clue: c.id };
    if (c && c.openedAt !== null && (c.stage === "open" || c.stage === "answering")) this.noteOpen(c.id, c.openedAt, false);
    // Who got in is known: that is the end of a press.
    if (c && this.perf.clue === c.id && this.perf.pressAt !== undefined && this.perf.result === undefined && c.answering && before?.clue?.answering !== c.answering) {
      this.perf.result = landed - this.perf.pressAt;
      this.note("result", r1(this.perf.result));
    }
    // The clue is over (or gone): say how it went.
    const over = this.perf.clue && (!c || c.id !== this.perf.clue || c.stage === "revealed");
    if (over && this.perf.shownOpenAt !== undefined) {
      const { openLag, armed, ack, result, paint, input } = this.perf;
      this.report({ openLag, armed, ack: round(ack), result: round(result), paint: round(paint), input });
    }
    if (over) this.perf = {};
  }

  /** The page says a state is on the glass (after its next frame). */
  painted(ms: number) {
    if (this.perf.clue && this.perf.result !== undefined && this.perf.paint === undefined) {
      this.perf.paint = ms;
      this.note("paint", r1(ms));
    }
  }

  // ------------------------------------------------------------------ the detailed record

  /**
   * Add a line to this screen's record of the clue on screen: `what`, and up to four figures.
   * Costs one small array; nothing is sent until the clue is over. Does nothing between clues.
   */
  note(what: string, ...figures: (number | string | boolean | null)[]) {
    const t = this.trail;
    if (!t) return;
    if (t.ev.length >= TRAIL_MAX) return void t.dropped++;
    // Nothing the server would turn the whole record away for: no figure that is not a number, no long text.
    t.ev.push([r1(this.clock() - t.t0), what.slice(0, 24), ...figures.slice(0, 4).map((f) => (typeof f === "number" ? (Math.abs(f) < 1e9 ? f : null) : typeof f === "string" ? f.slice(0, 24) : f))]);
  }

  private trailFor(clue: string) {
    if (this.trail?.clue === clue) return;
    this.endTrail();
    if (!this.lean || this.detailOff) return;
    this.trail = { clue, t0: this.clock(), ev: [], dropped: 0, beats: 0, lastBeat: 0, gap: 0 };
  }

  private endTrail() {
    const t = this.trail;
    if (!t) return;
    this.trail = null;
    // Placed on the server's clock now, not when it is sent: a phone that sleeps in between reads the clock afresh.
    t.at = this.sync.ready ? Math.round(t.t0 + this.sync.offset) : null;
    this.finished.push(t);
    if (this.finished.length > DETAIL_KEEP) this.finished.shift();
    this.sendDetailSoon();
  }

  private sendDetailSoon() {
    if (this.detailTimer || !this.finished.length || this.disposed) return;
    const [lo, hi] = DETAIL_AFTER_MS;
    this.detailTimer = setTimeout(
      () => {
        this.detailTimer = null;
        this.sendDetail();
      },
      lo + Math.random() * (hi - lo),
    );
  }

  /** No race is on or about to be: the moment for what can wait. */
  private get quiet(): boolean {
    const c = this.whole?.clue;
    return !this.armed && !this.lit && (!c || c.stage === "revealed");
  }

  /** Send the finished records, unless a race is on again: then they wait (take() comes back here). */
  private sendDetail() {
    if (!this.finished.length || this.disposed || !this.quiet || !this.socket.connected) return;
    let page: Record<string, number | string | boolean> | undefined;
    try {
      // (The same care as in note(): at most 16 short facts, every number a real one.)
      const facts = Object.entries(this.opts.facts?.() ?? {}).filter(([k, v]) => k.length <= 12 && (typeof v === "boolean" || (typeof v === "number" && Math.abs(v) < 1e9) || (typeof v === "string" && v.length <= 40)));
      if (facts.length) page = Object.fromEntries(facts.slice(0, 16));
    } catch {
      page = undefined;
    }
    const sane = (n: number) => (n >= 0 && n < 1e7 ? n : undefined);
    const clock = this.sync.ready ? { err: sane(r1(this.sync.error)), rtt: sane(Math.round(this.sync.rtt)), resets: sane(this.sync.resets) } : undefined;
    for (const t of this.finished.splice(0)) {
      // When the record began, on the server's clock (null: this screen never read that clock).
      const t0 = t.at ?? (this.sync.ready ? Math.round(t.t0 + this.sync.offset) : null);
      this.socket.emit(
        "client:detail",
        { clue: t.clue.slice(0, 40), t0: t0 !== null && t0 >= 0 && t0 < 1e14 ? t0 : null, clock, page, beats: t.beats ? [t.beats, Math.round(t.gap)] : undefined, ev: t.ev, dropped: t.dropped || undefined },
        (ack?: { ok: boolean; error?: string }) => {
          if (ack && !ack.ok && ack.error === "off") this.detailOff = true;
        },
      );
    }
  }

  private report(r: PerfReport) {
    if (!this.lean || !this.socket.connected) return;
    this.socket.emit("client:perf", { ...r, clockErr: this.sync.ready ? Math.round(this.sync.error * 10) / 10 : undefined, rtt: this.sync.ready ? Math.round(this.sync.rtt) : undefined });
  }

  /** What to put in the connection's handshake. */
  static wire(legacy = false): number {
    return legacy ? WIRE_INK : WIRE_LEVEL;
  }

  dispose() {
    this.disposed = true;
    for (const t of [this.pingTimer, this.armTimer, this.litTimer, this.lostTimer, this.detailTimer]) if (t) clearTimeout(t);
    if (this.beatTimer) clearTimeout(this.beatTimer);
    this.held?.done({ ok: false, error: "Not connected — reconnecting…" });
    this.held = null;
  }
}

/**
 * The race for the buzzer that was on in `before` is not on any more: someone got in, the host
 * shut the buzzers, the clue is done, or the buzzers have opened once more since (`openedAt`
 * moves each time, so this holds even for a screen that never saw the state in between).
 * A press made as the buzzer lit, before the state said "open", is in the race that follows.
 */
/**
 * An opening this screen was told of ahead of time. `out`: it comes after a wrong answer, and
 * that contestant's turn is over; `prev` is when the buzzers opened before, to tell the two
 * races apart.
 */
type Told = { c: string; at: number; out?: string; prev?: number | null };

/**
 * Is the clue still waiting for that opening? Being read; or, after a wrong answer, still with
 * the one who answered (the ruling shows on no screen before its moment).
 */
function pending(c: NonNullable<GameView["clue"]>, o: Told): boolean {
  return o.out ? c.stage === "answering" && c.openedAt === (o.prev ?? null) : c.stage === "reading";
}

function raceOver(before: GameView | null, now: GameView): boolean {
  const was = before?.clue;
  const is = now.clue;
  if (!is || is.id !== was?.id) return true;
  if (is.stage === "answering" || is.stage === "revealed") return true;
  return was.openedAt !== null && was.openedAt !== is.openedAt;
}

const round = (n: number | undefined) => (n === undefined ? undefined : Math.round(n));
