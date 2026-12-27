import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiUser, err, json } from "@/server/session";
import { hostRoleFor } from "@/server/access";
import { gameForUser, gameSummary } from "@/server/gameAccess";
import { getManager } from "@/server/live";
import { gameKind, lastPlayedGame, savedKind } from "@/server/games";

/**
 * What the "Start game" dialog offers, asked when it opens so that it is true at that moment:
 * `?board=` the host's saved choices, their last game, and any room with people waiting in it;
 * `?rematch=` who was in that game.
 */
export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (user instanceof Response) return user;
  const rematchId = req.nextUrl.searchParams.get("rematch");
  if (rematchId) {
    const found = await gameForUser(rematchId, user, ["HOST", "COHOST"]);
    if (!found) return err("Game not found", 404);
    const live = getManager().cached(rematchId);
    const sum = gameSummary(found.game);
    return json({
      rematch: {
        finishedAt: found.game.status === "FINISHED" ? (found.game.finishedAt ?? found.game.updatedAt) : null,
        players: sum.players.length,
        teams: sum.teams.length,
        people: live?.peopleHere() ?? 0,
      },
    });
  }
  const board = await prisma.board.findUnique({ where: { id: req.nextUrl.searchParams.get("board") ?? "" }, select: { ownerId: true, owner: { select: { gameDefaults: true } } } });
  const role = board && (await hostRoleFor(user.id, board.ownerId));
  if (!board || (role !== "HOST" && role !== "COHOST")) return err("Board not found", 404);
  const last = await lastPlayedGame(board.ownerId);
  return json({
    defaults: savedKind(board.owner),
    last: last && { id: last.id, finishedAt: last.finishedAt, ...gameKind(last) },
    // A room whose game was really under way ends when it is moved: the dialog says so.
    rooms: getManager()
      .rooms([board.ownerId])
      .slice(0, 3)
      .map((r) => ({ id: r.id, code: r.code, title: r.title, people: r.people, playing: r.phase !== "lobby" && r.phase !== "finished" })),
  });
}
