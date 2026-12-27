import type { HostRole } from "@prisma/client";
import { handshakeSchema } from "@/shared/protocol";
import { parseCookies, sha256 } from "./crypto";
import { capGrantRole, grantCookieName } from "./pairing";
import { SESSION_COOKIE } from "./auth";
import { isWatchToken } from "./watchToken";

export interface GameRef {
  id: string;
  code: string;
  ownerId: string;
}

export interface SocketAuthDeps {
  findGame(code: string): Promise<GameRef | null>;
  /** The game a watch token was signed for (watch, overlay and audience links). */
  findGameByWatchToken(token: string): Promise<GameRef | null>;
  userIdFromSession(token: string): Promise<string | null>;
  hostRoleFor(userId: string, ownerId: string): Promise<HostRole | null>;
  verifyGrant(token: string, gameId: string): Promise<{ userId: string; role: HostRole; expiresAt?: Date } | null>;
  playerIdForToken(gameId: string, tokenHash: string): Promise<string | null>;
  /** The game's "spectators" setting: may people follow along through the watch link? */
  spectatorsAllowed(gameId: string): Promise<boolean>;
}

export type SocketIdentity =
  | { role: "display"; game: GameRef; spectator: boolean; viaWatch: boolean }
  | ({ role: "host"; game: GameRef } & HostIdentity)
  | { role: "player"; game: GameRef; playerId: string | null; viaWatch: boolean };

export class SocketAuthError extends Error {}

export interface HostIdentity {
  userId: string;
  hostRole: HostRole;
  /** Set when a pairing grant (a scanned code) let them in, not a sign-in: when that grant runs out. */
  grantUntil?: Date;
}

export interface HostCredentials {
  /** The signed-in user, if there is one. */
  userId: string | null;
  /** The game's own pairing cookie (grantCookieName), if the device has one. */
  grant: string | null | undefined;
}

/**
 * Who this device is for this game: by its sign-in, else by a pairing grant made for this very
 * game. The one place that decides it, for sockets and for the routes a paired device may use.
 */
export async function hostIdentity(game: GameRef, creds: HostCredentials, deps: Pick<SocketAuthDeps, "hostRoleFor" | "verifyGrant">): Promise<HostIdentity | null> {
  if (creds.userId) {
    const hostRole = await deps.hostRoleFor(creds.userId, game.ownerId);
    if (hostRole) return { userId: creds.userId, hostRole };
  }
  if (!creds.grant) return null;
  const g = await deps.verifyGrant(creds.grant, game.id);
  if (!g) return null;
  // A grant outlives the membership it was made from, so check that again every time.
  const hostRole = capGrantRole(g.role, await deps.hostRoleFor(g.userId, game.ownerId));
  return hostRole ? { userId: g.userId, hostRole, grantUntil: g.expiresAt } : null;
}

/** May this device start the next game? Hosts and co-hosts, signed in or paired; never a scorekeeper. */
export function mayStartNext(who: HostIdentity | null): who is HostIdentity {
  return who?.hostRole === "HOST" || who?.hostRole === "COHOST";
}

/**
 * Decide who a connecting socket is. Host identity comes ONLY from the
 * httpOnly session cookie or a game-scoped pairing grant cookie — never
 * from anything the client puts in the handshake payload.
 */
export async function authorizeSocket(rawAuth: unknown, cookieHeader: string | undefined, deps: SocketAuthDeps): Promise<SocketIdentity> {
  const parsed = handshakeSchema.safeParse(rawAuth);
  if (!parsed.success) throw new SocketAuthError("Bad handshake");
  const { role, playerToken } = parsed.data;
  // A watch token in place of the room code: its holder may watch or join the audience, no more.
  const viaWatch = isWatchToken(parsed.data.code);
  const code = parsed.data.code.toUpperCase();
  const game = viaWatch ? await deps.findGameByWatchToken(parsed.data.code) : await deps.findGame(code);
  if (!game) throw new SocketAuthError("Game not found");
  if (viaWatch && role === "host") throw new SocketAuthError("Not authorized to host this game");

  if (role === "display") {
    const spectator = viaWatch || parsed.data.watch === true;
    // The browser shows a notice too, but the setting has to hold for a client that ignores it.
    if (spectator && !(await deps.spectatorsAllowed(game.id))) throw new SocketAuthError("Not authorized: watching is turned off for this game");
    return { role, game, spectator, viaWatch };
  }

  if (role === "player") {
    const playerId = playerToken ? await deps.playerIdForToken(game.id, sha256(playerToken)) : null;
    return { role, game, playerId, viaWatch };
  }

  const cookies = parseCookies(cookieHeader);
  const session = cookies[SESSION_COOKIE];
  const userId = session ? await deps.userIdFromSession(session) : null;
  const who = await hostIdentity(game, { userId, grant: cookies[grantCookieName(game.code)] }, deps);
  if (who) return { role: "host", game, ...who };
  throw new SocketAuthError("Not authorized to host this game");
}
