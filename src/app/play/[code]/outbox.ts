// Getting what a player wrote to the server, whatever the connection does meanwhile. No React in
// here, so it can be tested on its own (outbox.test.ts); answerSaver.ts and Final.tsx use it.

import type { Ack } from "@/shared/protocol";

/** idle: changed, not sent yet. waiting: no connection, and it goes by itself when that is back. */
export type SaveState = "idle" | "saving" | "saved" | "waiting" | "error";

/** A refusal for coming too soon is tried again this many times before the player is told. */
const MAX_RETRIES = 6;
/** How often to try again while there is no connection. */
const OFFLINE_RETRY_MS = 1000;

/**
 * Did this fail because the message never got through (see `emit` in useGame.ts)? Then nothing
 * was refused, and trying again is right for as long as it takes.
 */
export const neverArrived = (error: string) => /^(not connected|no response|no answer)/i.test(error);

/**
 * Sends the newest value and only that one, so saves never queue up: one goes out at a time, at
 * most one per `gapMs`, and whatever is newest when the gap ends goes next. A value the server
 * refuses for coming too soon ("Slow down"), or that never got there, is sent again, never dropped.
 */
export class Outbox<T> {
  /** The newest value that has not reached the server. */
  private want: { value: T } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private open = true;
  private lastSent = -Infinity;
  private retries = 0;
  /** The last try found no connection: say so until one gets through, not "saving" every second. */
  private cutOff = false;

  constructor(
    private readonly send: (value: T) => Promise<Ack>,
    private readonly tell: (state: SaveState, message: string | null) => void,
    private readonly gapMs: number,
  ) {}

  /** Send this once `inMs` has passed without a newer one (0: as soon as the server will take it). */
  put(value: T, inMs = 0) {
    this.want = { value };
    this.retries = 0;
    if (inMs > 0) this.tell("idle", null);
    this.arm(inMs);
  }

  /** Whatever was waiting for a pause goes now. */
  flush() {
    if (this.want) this.arm(0);
  }

  /** Forget what has not been sent. */
  drop() {
    this.want = null;
    this.disarm();
  }

  /** Something is still on its way, or waiting to go. */
  get pending(): boolean {
    return this.busy || !!this.want;
  }

  /** The page's part that owns it came or went (React may do that twice in a row). */
  start() {
    this.open = true;
    if (this.want) this.arm(0);
  }
  stop() {
    this.open = false;
    this.disarm();
  }

  private disarm() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private arm(ms: number) {
    this.disarm();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.pump();
    }, Math.max(0, ms));
  }

  private async pump() {
    if (this.busy || !this.want) return;
    const wait = this.lastSent + this.gapMs - performance.now();
    if (wait > 0) return this.arm(wait);
    const next = this.want;
    this.want = null;
    this.busy = true;
    this.lastSent = performance.now();
    if (!this.cutOff) this.tell("saving", null);
    const r = await this.send(next.value);
    this.busy = false;
    if (!this.open) return;
    let again = this.gapMs;
    this.cutOff = !r.ok && neverArrived(r.error);
    if (r.ok) {
      this.retries = 0;
      this.tell(this.want ? "idle" : "saved", null);
    } else if (this.cutOff) {
      this.want ??= next;
      again = Math.max(again, OFFLINE_RETRY_MS);
      this.tell("waiting", null);
    } else if (r.error === "Slow down" && this.retries < MAX_RETRIES) {
      this.retries++;
      this.want ??= next;
    } else {
      this.retries = 0;
      this.tell("error", r.error);
    }
    // A newer value may have its own, longer wait running (the player is still writing): leave that.
    if (this.want && !this.timer) this.arm(again);
  }
}
