import { z } from "zod";
import { prisma } from "@/server/db";
import { apiUser, err, json } from "@/server/session";
import { createGame, nextGameFrom, userDefaults } from "@/server/games";
import { gameForUser, gameLog, gameSetup } from "@/server/gameAccess";
import { boardContentSchema } from "@/shared/board";
import { settingsPatchSchema } from "@/engine/types";
import { hostRoleFor } from "@/server/access";

const body = z.object({
  boardId: z.string().min(1),
  settings: settingsPatchSchema.optional(),
  quick: z.boolean().optional(),
  /** "Same as last time": take the settings, the length and the teams from this game, but nobody who played in it. */
  like: z.string().min(1).max(100).optional(),
});

/** Start a game from a board: snapshots the board and returns the join code. */
export async function POST(req: Request) {
  const user = await apiUser();
  if (user instanceof Response) return user;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err("Pick a board");
  const board = await prisma.board.findUnique({ where: { id: parsed.data.boardId } });
  if (!board || board.status === "TRASHED") return err("Board not found", 404);
  const role = await hostRoleFor(user.id, board.ownerId);
  if (role !== "HOST" && role !== "COHOST") return err("You can't host this board", 403);
  const content = boardContentSchema.safeParse(board.content);
  if (!content.success) return err("This board has a problem. Open it in the editor to see its checklist.");
  const make = (how: Pick<Parameters<typeof createGame>[0], "settings" | "quick" | "initialLog">) =>
    createGame({ ownerId: board.ownerId, boardId: board.id, title: board.title, content: content.data, ...how });

  if (parsed.data.like) {
    const found = await gameForUser(parsed.data.like, user, ["HOST", "COHOST"]);
    if (!found || found.game.ownerId !== board.ownerId) return err("Game not found", 404);
    const setup = gameSetup(found.game);
    const like = nextGameFrom(setup, gameLog(found.game), "drop");
    const game = await make({ settings: like.settings, quick: setup.quick, initialLog: like.log });
    return json({ id: game.id, code: game.code });
  }

  const owner = board.ownerId === user.id ? user : await prisma.user.findUniqueOrThrow({ where: { id: board.ownerId } });
  const base = userDefaults(owner);
  const patch = parsed.data.settings ?? {};
  const settings = { ...base, ...patch, sound: { ...base.sound, ...(patch.sound ?? {}) } };
  const game = await make({ settings, quick: parsed.data.quick });
  return json({ id: game.id, code: game.code });
}
