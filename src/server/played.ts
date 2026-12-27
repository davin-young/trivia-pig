/** Was a finished game really played, and when was each board last played? */

import { gameSummary, type GameSummary } from "./gameAccess";
import { prisma } from "./db";

/**
 * A game counts as played once anybody has a score. A lobby that was swapped for another
 * board, or a rematch that was ended before the first clue, is stored as finished too.
 */
export function wasPlayed(sum: Pick<GameSummary, "scores">): boolean {
  return Object.values(sum.scores).some((score) => score !== 0);
}

export interface LastPlayed {
  /** When the newest played game on this board ended. */
  at: Date;
  /** How many of the games looked at were played on it. */
  times: number;
}

/** The newest finished games of these hosts, by board. Looks at the last 500 games. */
export async function lastPlayedByBoard(ownerIds: string[]): Promise<Map<string, LastPlayed>> {
  const games = await prisma.game.findMany({
    where: { ownerId: { in: ownerIds }, status: "FINISHED", boardId: { not: null }, finishedAt: { not: null } },
    orderBy: { finishedAt: "desc" },
    take: 500,
    select: { boardId: true, finishedAt: true, state: true },
  });
  const out = new Map<string, LastPlayed>();
  for (const g of games) {
    if (!g.boardId || !g.finishedAt || !wasPlayed(gameSummary(g))) continue;
    const seen = out.get(g.boardId);
    if (seen) seen.times++;
    else out.set(g.boardId, { at: g.finishedAt, times: 1 });
  }
  return out;
}
