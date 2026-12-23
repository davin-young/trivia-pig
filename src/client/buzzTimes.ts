/**
 * The presses on a clue as every screen shows them: fastest first, each with how long after
 * the buzzers opened it was made, and how far behind the first it came.
 *
 * In one place so the big screen, the host's screen and the phone can never show different
 * figures for the same press. All of it is in the times the server judged by.
 */
export interface BuzzTime {
  playerId: string;
  /** Ms after the buzzers opened. */
  ms: number;
  /** Ms behind the first press (0 for the first). */
  behind: number;
}

export function buzzTimes(c: { openedAt: number | null; buzzes: readonly { playerId: string; at: number }[] } | null | undefined): BuzzTime[] {
  if (!c || !c.buzzes.length) return [];
  const ranked = [...c.buzzes].sort((a, b) => a.at - b.at);
  // Buzzers that were never opened by the clock (a game from before the time was kept): count from the first press.
  const opened = c.openedAt ?? ranked[0].at;
  return ranked.map((b) => ({ playerId: b.playerId, ms: Math.max(0, b.at - opened), behind: b.at - ranked[0].at }));
}
