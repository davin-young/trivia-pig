import { z } from "zod";
import { prisma } from "@/server/db";
import { cookieOptions, err, json } from "@/server/session";
import { createGame, nextGameFrom } from "@/server/games";
import { gameLog, gameSetup } from "@/server/gameAccess";
import { boardForNext, parseContent } from "@/server/boards";
import { getManager } from "@/server/live";
import { nextGameRequest } from "@/server/hostRequest";
import { grantCookieName } from "@/server/pairing";
import { pairing } from "@/server/pairingStore";

const body = z.object({
  sameBoard: z.boolean().optional(),
  boardId: z.string().min(1).max(100).optional(),
  /** "drop": only the teams come along, everyone signs in again. */
  players: z.enum(["keep", "drop"]).default("keep"),
});

/**
 * The next game for this room: same players (and teams), same settings, fresh scores, same or
 * another board. Phones and screens follow by themselves. Works from the lobby too, to swap a
 * board that was picked by mistake.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const found = await nextGameRequest((await ctx.params).id);
  if (found instanceof Response) return found;
  const { game, who, user } = found;
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return err("Invalid rematch");

  // Use the live in-memory log if the game is loaded (it may not be flushed yet).
  const live = getManager().cached(game.id);
  if (live) await live.flush();
  const setup = live?.history.setup ?? gameSetup(game);
  const log = live?.history.log ?? gameLog(game);

  let content = setup.board;
  let title = game.boardTitle;
  let boardId = game.boardId;
  if (parsed.data.boardId && !parsed.data.sameBoard) {
    const board = await boardForNext(parsed.data.boardId, user, who.grantUntil ? game.ownerId : null);
    if (!board) return err("Board not found", 404);
    try {
      content = parseContent(board.content);
    } catch {
      return err("That board has invalid content");
    }
    title = board.title;
    boardId = board.id;
  } else if (parsed.data.sameBoard !== false && game.boardId) {
    // Pick up any typo fixes saved to the board since the game started.
    const board = await prisma.board.findUnique({ where: { id: game.boardId } });
    if (board && board.status !== "TRASHED") {
      try {
        content = parseContent(board.content);
        title = board.title;
      } catch {
        /* keep the snapshot */
      }
    }
  }

  const carried = nextGameFrom(setup, log, parsed.data.players);
  const next = await createGame({
    ownerId: game.ownerId,
    boardId,
    title,
    content,
    settings: carried.settings,
    initialLog: carried.log,
    // A quick game stays quick (cutting this game's own, already cut copy again changes nothing).
    quick: setup.quick,
  });

  // Same reconnect tokens, so every phone slots straight into the new game, and its saved
  // player with it: the second game of a night counts on their card like the first.
  const players = parsed.data.players === "keep" ? await prisma.gamePlayer.findMany({ where: { gameId: game.id } }) : [];
  if (players.length) {
    await prisma.gamePlayer.createMany({
      data: players.map((p) => ({ gameId: next.id, playerId: p.playerId, tokenHash: p.tokenHash, profileId: p.profileId })),
      skipDuplicates: true,
    });
  }
  // Last, because a phone that wakes up now is sent to the new game by this: its seat must be there.
  await prisma.game.update({ where: { id: next.id }, data: { rematchOfId: game.id } });

  if (game.status !== "FINISHED") {
    if (live) live.dispatch({ type: "game/end" }, `host:${user.id}`);
    else await prisma.game.update({ where: { id: game.id }, data: { status: "FINISHED", finishedAt: new Date() } });
  }
  live?.redirectAll(next.code, next.id);

  const res = json({ id: next.id, code: next.code });
  if (who.grantUntil) {
    // A paired device goes to /host/<new code> by itself after this answer: let it in there.
    const token = await pairing.grant(next.id, who.userId, who.hostRole, who.grantUntil);
    res.cookies.set(grantCookieName(next.code), token, cookieOptions(Math.max(1, Math.floor((who.grantUntil.getTime() - Date.now()) / 1000))));
  }
  return res;
}
