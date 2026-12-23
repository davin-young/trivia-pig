import { ClockSync } from "@/shared/clockSync";

/**
 * Latency-fair buzzing.
 *
 * "First packet to arrive wins" punishes players on slow Wi-Fi or mobile data.
 * Instead, the server measures each phone's round-trip time itself (so clients
 * can't lie about it), estimates when the button was actually pressed
 * (arrival − RTT/2, capped at the hold window), and holds the first buzz for a short window so a
 * slightly-later packet from an earlier press can still win.
 */

/** How long the first buzz waits for competing buzzes before a winner is picked. */
export const BUZZ_WINDOW_MS = 80;
/**
 * Never credit a player with more than this much one-way latency. It equals the window, so a
 * buzz that only just made the window can never be dated before the buzz that opened it.
 */
export const MAX_COMPENSATION_MS = BUZZ_WINDOW_MS;

export interface PendingBuzz<T = unknown> {
  playerId: string;
  /** Server clock when the packet arrived. */
  arrivedAt: number;
  /** Server-measured round trip in ms (0 if unknown). */
  rttMs: number;
  /** Arrival order, to break exact ties deterministically. */
  order: number;
  payload: T;
}

/** Estimated moment the player pressed the button, on the server's clock. */
export function pressedAt(arrivedAt: number, rttMs: number, floor = 0): number {
  const oneWay = Math.min(MAX_COMPENSATION_MS, Math.max(0, rttMs) / 2);
  return Math.max(floor, Math.round(arrivedAt - oneWay));
}

/** Sort a window of buzzes by estimated press time (earliest first). */
export function orderBuzzes<T>(pending: PendingBuzz<T>[], floor = 0): (PendingBuzz<T> & { at: number })[] {
  return pending
    .map((b) => ({ ...b, at: pressedAt(b.arrivedAt, b.rttMs, floor) }))
    .sort((a, b) => a.at - b.at || a.order - b.order);
}

/**
 * Rolling round-trip estimate: the smallest of the last few samples. A phone can answer a
 * probe late but never early, so the minimum is the hardest figure to inflate.
 */
export class RttTracker {
  private samples: number[] = [];
  constructor(private size = 5) {}
  add(ms: number) {
    if (!Number.isFinite(ms) || ms < 0 || ms > 5000) return;
    this.samples.push(ms);
    if (this.samples.length > this.size) this.samples.shift();
  }
  get value(): number {
    return this.samples.length ? Math.min(...this.samples) : 0;
  }
}

// ---------------------------------------------------------------------------
// Stamped presses
//
// A current phone stamps each press with its own clock and tells the server that clock in its
// answers to the server's probes. From its probes the server knows how the two clocks relate
// to within a few milliseconds, so it can date a press to when the thumb came down, however
// long this particular message took. A stall on the way no longer costs the player the buzz.
//
// The server still trusts only what it measured: a press is never dated after it arrived, and
// never more than the phone's `credit` before, and that credit comes from the server's own
// round trips to that phone.
// ---------------------------------------------------------------------------

/** The most any press is dated before it arrived. */
export const MAX_CREDIT_MS = 150;
/** Even the quickest link is allowed this much: clocks and timers are only good to a few ms. */
export const MIN_CREDIT_MS = 25;
/** A stamped press this close before the opening counts as on time. */
export const EARLY_GRACE_MS = 30;
/**
 * A phone's clock is used only when the server has it boxed in this tightly. The box is half
 * a round trip wide either way; the estimate in the middle of it is much better than that
 * unless the link is far slower one way than the other.
 */
export const MAX_CLOCK_ERROR_MS = 150;
/** "Still not pressed as of t" is taken as t less this, for clocks a few ms out. */
const QUIET_MARGIN_MS = 5;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** What the server knows about one screen's link, all of it from its own probes. */
export class NetStats {
  readonly rtt = new RttTracker();
  /** The device's clock minus the server's. */
  readonly clock = new ClockSync();
  private recent: number[] = [];
  /**
   * The latest moment (server clock) at which this phone is known not to have pressed: it sent
   * something after that, and a press before it would have arrived first on the same connection.
   */
  quietUntil = 0;

  /** One probe: sent at `t0`, answered at `t1` (server clock), with the device's clock if it gave one. */
  probe(t0: number, t1: number, deviceClock?: unknown) {
    const ms = t1 - t0;
    if (!Number.isFinite(ms) || ms < 0 || ms > 5000) return;
    this.rtt.add(ms);
    this.recent.push(ms);
    if (this.recent.length > 8) this.recent.shift();
    if (typeof deviceClock === "number" && Number.isFinite(deviceClock)) this.clock.add(t0, t1, deviceClock);
  }

  /** The slowest of the last few round trips. */
  get rttHigh(): number {
    return this.recent.length ? Math.max(...this.recent) : 0;
  }

  /** The device's clock is known well enough to believe its stamps. */
  get synced(): boolean {
    return this.clock.ready && this.clock.error <= MAX_CLOCK_ERROR_MS;
  }

  /** The most a press from this screen is dated before it arrived: its slowest recent round trip and a little. */
  get credit(): number {
    // Never measured: the old fixed window.
    if (!this.recent.length) return BUZZ_WINDOW_MS;
    return clamp(Math.ceil(this.rttHigh) + 20, MIN_CREDIT_MS, MAX_CREDIT_MS);
  }

  /** A moment on the device's clock, on the server's. Null when its clock is not known well enough. */
  toServer(stamp: unknown): number | null {
    if (typeof stamp !== "number" || !Number.isFinite(stamp) || !this.synced) return null;
    return stamp - this.clock.offset;
  }

  /** When a press that arrived at `arrivedAt` was made. `stamped` says whether the phone's own stamp was used. */
  pressed(arrivedAt: number, stamp?: unknown): { at: number; stamped: boolean } {
    const t = this.toServer(stamp);
    if (t !== null) return { at: Math.round(clamp(t, arrivedAt - this.credit, arrivedAt)), stamped: true };
    return { at: pressedAt(arrivedAt, Math.min(this.rtt.value, 2 * this.credit)), stamped: false };
  }

  /**
   * How this phone's "still not pressed" messages have come in since the buzzers last opened,
   * for the detailed record of a race: how many, the longest silence between two, and how long
   * they took to get here (least and most, by the phone's stamp). A long silence or a wide
   * spread is a link that stalls.
   */
  beats = { n: 0, last: 0, gap: 0, lagMin: Infinity, lagMax: -Infinity };
  resetBeats() {
    this.beats = { n: 0, last: 0, gap: 0, lagMin: Infinity, lagMax: -Infinity };
  }

  /** The phone said "still not pressed" at `stamp` on its clock, and that arrived at `arrivedAt`. */
  heard(arrivedAt: number, stamp: unknown) {
    const b = this.beats;
    if (b.n++ && arrivedAt - b.last > b.gap) b.gap = arrivedAt - b.last;
    b.last = arrivedAt;
    const t = this.toServer(stamp);
    if (t === null) return;
    const lag = arrivedAt - t;
    if (lag < b.lagMin) b.lagMin = lag;
    if (lag > b.lagMax) b.lagMax = lag;
    // A little pessimistic, and never later than the message itself.
    this.quietUntil = Math.max(this.quietUntil, Math.min(arrivedAt, t - Math.min(this.clock.error, QUIET_MARGIN_MS)));
  }
}

/** A press waiting for the decision. */
export interface HeldBuzz {
  playerId: string;
  /** When it arrived, and when it was made (server clock). */
  arrivedAt: number;
  at: number;
  stamped: boolean;
  order: number;
  resolve: (accepted: boolean) => void;
}

/**
 * When the decision can be made: the moment nobody still waited for can turn up with an
 * earlier press. `waiting` are the phones that could still buzz and have not: each is waited
 * for until it has been heard from since the leader pressed, or until its credit runs out.
 */
export function decideAt(leaderAt: number, waiting: Iterable<Pick<NetStats, "credit" | "quietUntil">>): number {
  let due = leaderAt;
  for (const w of waiting) if (w.quietUntil < leaderAt) due = Math.max(due, leaderAt + w.credit);
  return due;
}
