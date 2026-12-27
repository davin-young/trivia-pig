import type { HostRole, Prisma } from "@prisma/client";
import { prisma } from "./db";
import { visibleOwnerIds } from "./access";

/** A game nobody has touched for this long is probably forgotten, not running. */
export const FORGOTTEN_AFTER_MS = 24 * 3600_000;

/** Its last saved step (or its start) is recent enough to be tonight's game. */
export function isRecent(game: { updatedAt: Date }, now = Date.now()): boolean {
  return now - game.updatedAt.getTime() < FORGOTTEN_AFTER_MS;
}

/** "At least one person joined": the summary's list of players is there and not empty. */
export const SOMEBODY_JOINED = { NOT: { state: { path: ["players"], equals: [] } } } satisfies Prisma.GameWhereInput;

export interface OpenGame {
  id: string;
  code: string;
  boardTitle: string;
  role: HostRole;
  /** Whose game it is, when that is not the person asking. */
  ownerName: string | null;
}

/** The games this person is running, or helps to run, right now: newest first. */
export async function openGamesFor(userId: string, take = 3): Promise<OpenGame[]> {
  const roles = new Map((await visibleOwnerIds(userId)).map((o) => [o.ownerId, o.role]));
  const games = await prisma.game.findMany({
    where: { ownerId: { in: [...roles.keys()] }, status: { in: ["LOBBY", "ACTIVE"] }, updatedAt: { gt: new Date(Date.now() - FORGOTTEN_AFTER_MS) } },
    orderBy: { updatedAt: "desc" },
    take,
    select: { id: true, code: true, boardTitle: true, ownerId: true, owner: { select: { name: true } } },
  });
  return games.map((g) => ({
    id: g.id,
    code: g.code,
    boardTitle: g.boardTitle,
    role: roles.get(g.ownerId) ?? "SCOREKEEPER",
    ownerName: g.ownerId === userId ? null : g.owner.name || "Another host",
  }));
}
