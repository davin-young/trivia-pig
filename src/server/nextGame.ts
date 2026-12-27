import type { HostRole } from "@prisma/client";
import type { Socket } from "socket.io";
import { prisma } from "./db";
import { hostRoleFor } from "./access";
import { capGrantRole } from "./pairing";
import { pairing } from "./pairingStore";
import { watchTokenFor } from "./watchToken";
import type { LiveGame } from "./live";
import type { GameSocket, SocketData } from "./liveTypes";

/** Moving a room, screen by screen, from one game to the next. */

export interface NextGame {
  id: string;
  code: string;
}

/** Further than any night goes; it only stops a loop in the data from running for ever. */
const MAX_HOPS = 50;

type FindRematch = (gameId: string) => Promise<(NextGame & { finished: boolean }) | null>;

const findRematch: FindRematch = async (gameId) => {
  const g = await prisma.game.findFirst({ where: { rematchOfId: gameId }, orderBy: { createdAt: "desc" }, select: { id: true, code: true, status: true } });
  return g && { id: g.id, code: g.code, finished: g.status === "FINISHED" };
};

/** The game this room is in now: the newest rematch of the newest rematch… Null when that one is over too, or there is none. */
export async function newestRematch(gameId: string, find: FindRematch = findRematch): Promise<NextGame | null> {
  let last: Awaited<ReturnType<FindRematch>> = null;
  for (let hops = 0, id = gameId; hops < MAX_HOPS; hops++) {
    const next = await find(id);
    if (!next) break;
    last = next;
    id = next.id;
  }
  return last && !last.finished ? { id: last.id, code: last.code } : null;
}

export interface FollowDeps {
  hostRoleFor(userId: string, ownerId: string): Promise<HostRole | null>;
  issue(gameId: string, userId: string, role: HostRole, grantUntil: Date): Promise<{ token: string }>;
  now(): number;
}
const followDeps: FollowDeps = { hostRoleFor, issue: (...a) => pairing.issue(...a), now: Date.now };

/**
 * A device that runs the game by a scanned code has no sign-in to open the next game with. It
 * gets a one-time code of its own for that game: the same person, no more than the role they
 * hold today, and no longer than the first scan was good for. Null when it has no right to one.
 */
export async function pairForNext(who: Pick<SocketData, "role" | "userId" | "hostRole" | "grantUntil">, ownerId: string, nextGameId: string, deps: FollowDeps = followDeps): Promise<string | null> {
  if (who.role !== "host" || !who.grantUntil || !who.userId || !who.hostRole) return null;
  if (who.grantUntil.getTime() <= deps.now()) return null;
  const role = capGrantRole(who.hostRole, await deps.hostRoleFor(who.userId, ownerId));
  if (!role) return null;
  const { token } = await deps.issue(nextGameId, who.userId, role, who.grantUntil);
  return `/pair/${token}`;
}

/** Tell one screen where the room went. Watch-link viewers get a watch token, never the room code. */
export async function sendToNext(socket: GameSocket, ownerId: string, next: NextGame, deps?: FollowDeps): Promise<void> {
  const to = socket as unknown as Socket;
  if (socket.data.viaWatch) return void to.emit("redirect", { code: watchTokenFor(next.id) });
  // Everyone but a paired device goes at once, in the order they are here.
  if (!socket.data.grantUntil) return void to.emit("redirect", { code: next.code });
  const pair = await pairForNext(socket.data, ownerId, next.id, deps).catch((err) => {
    console.error("[game %s] could not pair a device for the next game", socket.data.code, err);
    return null;
  });
  to.emit("redirect", pair ? { code: next.code, pair } : { code: next.code });
}

/**
 * A screen has connected to a finished game. If the room has gone on to another one while it was
 * asleep, send it after them. A signed-in host is left where they are: they may have opened the
 * old game on purpose, to look at it or to undo its end.
 */
export async function catchUp(game: LiveGame, socket: GameSocket): Promise<void> {
  if (socket.data.role === "host" && !socket.data.grantUntil) return;
  try {
    const next = await newestRematch(game.id);
    if (next && game.state.phase === "finished") await sendToNext(socket, game.ownerId, next);
  } catch (err) {
    console.error("[game %s] could not look for the next game", game.code, err);
  }
}
