import { BUZZ_WINDOW_MS } from "./buzzQueue";

/** A race, for holding back what can wait: from this long before an opening that was told far ahead, to this long after it with nobody in. */
export const RACE_AHEAD_MS = 3000;
export const RACE_OPEN_MS = 15_000;
export const NO_INK: ReadonlySet<number> = new Set();
/** A phone the server has no measurements of yet is waited for as long as the old fixed window. */
export const UNKNOWN_LINK = { credit: BUZZ_WINDOW_MS, quietUntil: 0 };
/**
 * A wrong answer takes effect this long after the host rules, at an instant every screen is
 * told ahead: long enough for the slowest link in the room, within these bounds (see ruleWrong).
 */
/**
 * Small messages sent behind a notice of the opening, this long after it. The notice is the
 * last thing sent to a phone for a while, and a network stack learns that its last packet was
 * lost only from a timer: 200 ms and more, longer than the notice after a wrong answer gives.
 * A packet behind it shows the gap at once, and the notice is sent again in about one round
 * trip (RFC 8985). The phone does the same behind a press (GUARD_AFTER_MS in gameLink.ts).
 */
export const NOTICE_GUARD_MS = [4, 12];
export const REOPEN_LEAD_MIN_MS = 100;
export const REOPEN_LEAD_MAX_MS = 250;
/** A press this long after an opening that was called off is let go without a penalty: the phone had lit. */
export const ARM_GRACE_MS = 1_500;
/** Buzzers due to open on their own this long ago missed their moment: they open now instead. */
export const OPEN_MISSED_MS = 250;
/** Presses that come after someone has got in are told to the screens in batches this far apart. */
export const LATE_BATCH_MS = 120;

export const RECONNECT_GRACE_MS = 20_000;
/** How often a game looks whether a phone's link grade has changed, to tell the hosts. */
export const LINK_CHECK_MS = 5_000;
/** How long after a game ends its buzzer summary is worked out and saved with the game. */
export const BUZZ_SUMMARY_AFTER_MS = 15_000;
/** Name and drawing entries one player may add to a game's log (the first join counts). */
export const MAX_PROFILE_CHANGES = 20;
/** Written answers one player may add to a game's log; far more than any real game needs. */
export const MAX_ANSWER_ENTRIES = 300;
export const NOBODY_RETURN_MS = 4_000;
/** The host's "open buzzers" takes effect after a random wait in this range, so nobody can time the press. */
export const OPEN_DELAY_MIN_MS = 300;
export const OPEN_DELAY_MAX_MS = 1_000;
