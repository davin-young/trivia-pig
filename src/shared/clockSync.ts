/**
 * Reading another machine's clock over a link with delay.
 *
 * One exchange: we send at `t0` on our clock, the other side answers with its clock `remote`,
 * and the answer lands at `t1` on our clock. The other side read its clock somewhere between
 * those two moments, so the difference between the clocks (theirs minus ours) is boxed in:
 *
 *     remote - t1  <=  offset  <=  remote - t0
 *
 * The box is as wide as the round trip. Every exchange gives another box, and the truth is in
 * all of them, so the estimate is the overlap of the recent ones: a few quick round trips pin
 * the offset down far better than any single one, and a slow exchange can never make it worse.
 *
 * The phone uses this to know the server's clock (to light the buzzer at the agreed moment and
 * to stamp a press). The server keeps one per phone from its own probes, so it can turn a
 * phone's stamp into server time without trusting anything but the arrival times it saw.
 */

/** Old boxes loosen by this much per second, for clocks that tick at slightly different rates. */
const DRIFT_PER_MS = 0.0002;
/** Exchanges older than this are forgotten. */
const MAX_AGE_MS = 90_000;
const KEEP = 16;

interface Box {
  /** When the exchange ended, on our clock. */
  at: number;
  lo: number;
  hi: number;
  rtt: number;
}

export class ClockSync {
  private boxes: Box[] = [];
  private lo = -Infinity;
  private hi = Infinity;
  /** How many times the boxes stopped agreeing and the old ones were thrown away (a clock that jumped, a phone that slept). */
  resets = 0;

  /** Record one exchange. Nonsense (a reply before the question, a round trip of minutes) is ignored. */
  add(t0: number, t1: number, remote: number) {
    const rtt = t1 - t0;
    if (!Number.isFinite(rtt) || !Number.isFinite(remote) || rtt < 0 || rtt > 10_000) return;
    this.boxes.push({ at: t1, lo: remote - t1, hi: remote - t0, rtt });
    if (this.boxes.length > KEEP) this.boxes.shift();
    this.settle(t1);
  }

  /** Work out the overlap as of `now` (our clock). The newest exchange always counts; older ones only while they agree with it. */
  private settle(now: number) {
    this.boxes = this.boxes.filter((b) => now - b.at <= MAX_AGE_MS);
    let lo = -Infinity;
    let hi = Infinity;
    let from = this.boxes.length;
    for (let i = this.boxes.length - 1; i >= 0; i--) {
      const b = this.boxes[i];
      const slack = (now - b.at) * DRIFT_PER_MS;
      const nextLo = Math.max(lo, b.lo - slack);
      const nextHi = Math.min(hi, b.hi + slack);
      // This exchange and the newer ones cannot all be right: the clock moved since. Drop it and everything older.
      if (nextLo > nextHi) break;
      lo = nextLo;
      hi = nextHi;
      from = i;
    }
    if (from > 0) {
      this.boxes = this.boxes.slice(from);
      this.resets++;
    }
    this.lo = lo;
    this.hi = hi;
  }

  /** At least one exchange is in. */
  get ready(): boolean {
    return this.boxes.length > 0;
  }

  /** Their clock minus ours, best estimate (0 before the first exchange). */
  get offset(): number {
    return this.ready ? (this.lo + this.hi) / 2 : 0;
  }

  /** The estimate cannot be further off than this (ms). Infinity before the first exchange. */
  get error(): number {
    return this.ready ? (this.hi - this.lo) / 2 : Infinity;
  }

  /** The quickest recent round trip (ms), 0 before the first. */
  get rtt(): number {
    return this.boxes.length ? Math.min(...this.boxes.map((b) => b.rtt)) : 0;
  }

  /** The slowest of the last few round trips (ms): how late a message from the other side can plausibly be. */
  get rttHigh(): number {
    const recent = this.boxes.slice(-6);
    return recent.length ? Math.max(...recent.map((b) => b.rtt)) : 0;
  }

  get samples(): number {
    return this.boxes.length;
  }

  /** A moment on our clock, on theirs. */
  toRemote(local: number): number {
    return local + this.offset;
  }

  /** A moment on their clock, on ours. */
  toLocal(remote: number): number {
    return remote - this.offset;
  }

  /** Forget everything (the connection was replaced, or the page slept). */
  reset() {
    this.boxes = [];
    this.lo = -Infinity;
    this.hi = Infinity;
  }
}
