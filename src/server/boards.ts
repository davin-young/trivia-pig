import type { Board, Prisma, User } from "@prisma/client";
import { boardContentSchema, newId, normalizeRound, type BoardContent } from "@/shared/board";
import { prisma } from "./db";
import { canEditBoard, hostRoleFor, visibleOwnerIds } from "./access";
import { lastPlayedByBoard } from "./played";

export async function boardForUser(id: string, user: User, mode: "view" | "edit"): Promise<Board | null> {
  const board = await prisma.board.findUnique({ where: { id } });
  if (!board) return null;
  if (mode === "edit") return (await canEditBoard(user.id, board.ownerId)) ? board : null;
  // Super-admins can look at anyone's board (preview, practice, export, history, copy), not edit it.
  if (user.isAdmin) return board;
  return (await hostRoleFor(user.id, board.ownerId)) ? board : null;
}

/**
 * A board to play next in a room. For a signed-in host, any board they may host (or, for a
 * super-admin, look at). A device let in by a pairing code runs one owner's game, so it gets that
 * owner's boards (`onlyOwner`) and not everything the person who paired it can open.
 */
export async function boardForNext(id: string, user: User, onlyOwner: string | null): Promise<Board | null> {
  const board = await prisma.board.findUnique({ where: { id } });
  if (!board || board.status === "TRASHED") return null;
  if (onlyOwner) return board.ownerId === onlyOwner ? board : null;
  // Hosting and editing take the same role: a scorekeeper sees no boards, so they cannot start one either.
  return user.isAdmin || (await canEditBoard(user.id, board.ownerId)) ? board : null;
}

/** The list to pick that board from: never played first, then the one played longest ago. */
export async function boardsForNext(user: User, onlyOwner: string | null): Promise<{ id: string; title: string; lastPlayedAt: Date | null }[]> {
  const owners = onlyOwner ? [onlyOwner] : (await visibleOwnerIds(user.id)).filter((o) => o.role !== "SCOREKEEPER").map((o) => o.ownerId);
  const [boards, played] = await Promise.all([
    prisma.board.findMany({ where: { ownerId: { in: owners }, status: "ACTIVE" }, orderBy: { updatedAt: "desc" }, take: 500, select: { id: true, title: true } }),
    lastPlayedByBoard(owners),
  ]);
  return freshFirst(boards.map((b) => ({ id: b.id, title: b.title, lastPlayedAt: played.get(b.id)?.at ?? null })));
}

export function freshFirst<T extends { lastPlayedAt: Date | null }>(boards: T[]): T[] {
  return [...boards].sort((a, b) => (a.lastPlayedAt?.getTime() ?? 0) - (b.lastPlayedAt?.getTime() ?? 0));
}

export function parseContent(raw: unknown): BoardContent {
  const parsed = boardContentSchema.parse(raw);
  return { ...parsed, rounds: parsed.rounds.map(normalizeRound) };
}

/** Fresh ids everywhere: used when copying so two boards never share clue ids. */
export function reId(content: BoardContent): BoardContent {
  return {
    ...content,
    rounds: content.rounds.map((r) => ({
      ...r,
      id: newId("r"),
      categories: r.categories.map((c) => ({ ...c, id: newId("k"), clues: c.clues.map((q) => ({ ...q, id: newId("q") })) })),
    })),
  };
}

const VERSION_INTERVAL_MS = 10 * 60_000;

/** Save a version snapshot at most every 10 minutes during autosave (and always when forced). */
export async function maybeSnapshot(board: Board, force = false, label = "") {
  if (!force) {
    const last = await prisma.boardVersion.findFirst({ where: { boardId: board.id }, orderBy: { createdAt: "desc" } });
    if (last && Date.now() - last.createdAt.getTime() < VERSION_INTERVAL_MS) return;
  }
  await prisma.boardVersion.create({ data: { boardId: board.id, title: board.title, content: board.content as Prisma.InputJsonValue, label } });
  const old = await prisma.boardVersion.findMany({ where: { boardId: board.id }, orderBy: { createdAt: "desc" }, skip: 100, select: { id: true } });
  if (old.length) await prisma.boardVersion.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
}

export function boardSummary(b: Board & { owner?: { name: string; email: string } }) {
  const content = b.content as unknown as BoardContent;
  return {
    id: b.id,
    title: b.title,
    description: b.description,
    tags: b.tags,
    folder: b.folder,
    status: b.status,
    ownerId: b.ownerId,
    ownerName: b.owner?.name,
    updatedAt: b.updatedAt,
    createdAt: b.createdAt,
    trashedAt: b.trashedAt,
    shareToken: b.shareToken,
    shareMode: b.shareMode,
    listed: b.listed,
    rounds: content?.rounds?.map((r) => `${r.categories.length}×${r.values.length}`) ?? [],
    hasFinal: !!content?.final,
  };
}
export type BoardSummary = ReturnType<typeof boardSummary>;
