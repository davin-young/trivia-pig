/**
 * How long the page kept a touch waiting before its handler ran.
 *
 * A press is dated when the handler runs. If the page was busy just then (drawing a change
 * that landed the instant before, say), the thumb was down some milliseconds earlier, and in
 * a close race those milliseconds decide it. The browser stamps every input event with the
 * time it happened, on the same clock as performance.now(), so the wait can be read off.
 *
 * Not every browser keeps that promise: Safari has let the two clocks drift apart the longer a
 * page is open. So the stamp is believed only while the clocks visibly agree: some event in
 * the last couple of minutes was handled with next to no wait. Otherwise the answer is 0 and
 * the press is dated as it always was.
 */
export const MAX_INPUT_WAIT_MS = 40;
/** A recent event must have been handled this promptly for the two clocks to count as agreeing. */
const AGREE_MS = 6;
const WINDOW_MS = 120_000;

export class InputTimer {
  private seen: { at: number; lag: number }[] = [];

  /** Note an event (any input will do): `stamp` is its timeStamp, `now` performance.now() in its handler. */
  note(stamp: number, now: number) {
    const lag = now - stamp;
    if (!Number.isFinite(lag)) return;
    this.seen.push({ at: now, lag });
    if (this.seen.length > 24) this.seen.shift();
  }

  /** The wait for the event with this stamp, in ms: 0 when it cannot be told. Counts as a note too. */
  waited(stamp: number, now: number): number {
    const lag = now - stamp;
    this.note(stamp, now);
    if (!Number.isFinite(lag) || lag < 0 || lag > 250) return 0;
    const recent = this.seen.filter((s) => now - s.at <= WINDOW_MS);
    // The quickest handling lately: near zero when the clocks agree, the size of the drift when they do not.
    const floor = Math.min(...recent.map((s) => s.lag));
    if (floor < -1 || floor > AGREE_MS) return 0;
    return Math.min(MAX_INPUT_WAIT_MS, lag);
  }

  /** The page slept: what was seen before says nothing about now. */
  reset() {
    this.seen = [];
  }
}
