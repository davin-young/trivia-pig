import { gameCode, randomToken, sha256 } from "./crypto";

/**
 * Connect a TV without typing on it. A big screen with no game yet shows a short TV code (and a
 * QR of it) and waits; a signed-in host opens that code on their phone and picks a game.
 *
 * Two secrets, one job each: the code on the glass can be read by anyone in the room and only
 * lets a signed-in host point the screen at their own game. What the screen should open is told
 * only to the screen itself, which holds the key it was given with the code. It learns the
 * address of the display page and nothing else: no session, no host access.
 *
 * Kept in memory only (there is one copy of the server, see singleCopy.ts) and forgotten after a
 * few minutes; a restart costs a waiting TV nothing but a new code.
 */
export const TV_LINK_TTL_MS = 10 * 60_000;
export const TV_CODE_LENGTH = 6;
/** Most screens waiting at once, over all addresses. */
export const MAX_TV_LINKS = 2_000;

interface TvLink {
  code: string;
  keyHash: string;
  expiresAt: number;
  /** The room code of the game to show, once a host has picked one. */
  room: string | null;
}

export type TvAnswer = { state: "waiting" } | { state: "open"; path: string } | { state: "expired" };

/** What a person typed, as a TV code: spaces and dashes do not matter. */
export function normaliseTvCode(raw: string): string | null {
  const code = raw.toUpperCase().replace(/[\s-]/g, "");
  return new RegExp(`^[A-Z0-9]{${TV_CODE_LENGTH}}$`).test(code) ? code : null;
}

export class TvLinks {
  private byCode = new Map<string, TvLink>();
  private byKey = new Map<string, TvLink>();

  constructor(
    private now: () => number = Date.now,
    private max = MAX_TV_LINKS,
  ) {}

  /** A new waiting screen, or null when too many are waiting. */
  create(): { code: string; key: string; expiresInMs: number } | null {
    this.sweep();
    if (this.byCode.size >= this.max) return null;
    let code = gameCode(TV_CODE_LENGTH);
    while (this.byCode.has(code)) code = gameCode(TV_CODE_LENGTH);
    const key = randomToken(24);
    const link: TvLink = { code, keyHash: sha256(key), expiresAt: this.now() + TV_LINK_TTL_MS, room: null };
    this.byCode.set(code, link);
    this.byKey.set(link.keyHash, link);
    return { code, key, expiresInMs: TV_LINK_TTL_MS };
  }

  /** Is a screen waiting under this code? */
  waiting(code: string): boolean {
    const link = this.byCode.get(code);
    return !!link && link.room === null && link.expiresAt > this.now();
  }

  /** Point the waiting screen at a game. The caller has checked that the person may show it. Works once per code. */
  connect(code: string, room: string): boolean {
    if (!this.waiting(code)) return false;
    this.byCode.get(code)!.room = room;
    return true;
  }

  /** The waiting screen asks what to open. Answered again if it asks again: a reply can get lost. */
  ask(key: string): TvAnswer {
    const link = key.length <= 100 ? this.byKey.get(sha256(key)) : undefined;
    if (!link || link.expiresAt <= this.now()) return { state: "expired" };
    return link.room ? { state: "open", path: `/display/${link.room}` } : { state: "waiting" };
  }

  private sweep() {
    for (const link of this.byCode.values()) {
      if (link.expiresAt > this.now()) continue;
      this.byCode.delete(link.code);
      this.byKey.delete(link.keyHash);
    }
  }
}

const g = globalThis as unknown as { __tvLinks?: TvLinks };
/** One list for the whole process: pages and routes may load this file separately. */
export function tvLinks(): TvLinks {
  return (g.__tvLinks ??= new TvLinks());
}
