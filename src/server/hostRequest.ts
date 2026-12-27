import "server-only";
import type { Game, User } from "@prisma/client";
import { cookies } from "next/headers";
import { hostRoleFor } from "./access";
import { prisma } from "./db";
import { grantCookieName } from "./pairing";
import { pairing } from "./pairingStore";
import { currentUser, err } from "./session";
import { hostIdentity, mayStartNext, type HostIdentity } from "./socketAuth";

/**
 * For the routes that lead from one game to the next: the game, and who is asking. A signed-in
 * host or co-host may, and so may a device paired with this game as one (the host running the
 * night from a phone). Anyone else gets the same answer as for a game that does not exist.
 */
export async function nextGameRequest(gameId: string): Promise<{ game: Game; who: HostIdentity; user: User } | Response> {
  const signedIn = await currentUser();
  const game = await prisma.game.findUnique({ where: { id: gameId } });
  const grant = game && (await cookies()).get(grantCookieName(game.code))?.value;
  if (!signedIn && !grant) return err("Not signed in", 401);
  const who = game && (await hostIdentity(game, { userId: signedIn?.id ?? null, grant }, { hostRoleFor, verifyGrant: (t, id) => pairing.verifyGrant(t, id) }));
  if (!game || !mayStartNext(who)) return err("Game not found", 404);
  const user = who.userId === signedIn?.id ? signedIn : await prisma.user.findUnique({ where: { id: who.userId } });
  return user ? { game, who, user } : err("Game not found", 404);
}
