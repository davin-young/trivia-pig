import { nanoid } from "nanoid";
import type { Prisma, User } from "@prisma/client";
import { newId, type BoardContent, type Category, type Clue, type Media } from "@/shared/board";
import { prisma } from "./db";
import { visibleOwnerIds } from "./access";
import { boardForUser, parseContent } from "./boards";
import { isSafeKey, putObject, readObject, sniffMedia } from "./storage";

export interface CategorySource {
  boardId: string;
  title: string;
  owner: string;
  mine: boolean;
  categories: { id: string; name: string; round: string; clues: number }[];
}

/**
 * Boards whose categories this user may copy: their own, their team's (anyone who
 * invited them), and for a super-admin every board on the site. Trashed boards are left out.
 */
export async function categorySources(user: User): Promise<CategorySource[]> {
  const where: Prisma.BoardWhereInput = { status: { not: "TRASHED" } };
  if (!user.isAdmin) where.ownerId = { in: (await visibleOwnerIds(user.id)).map((o) => o.ownerId) };
  const boards = await prisma.board.findMany({
    where,
    select: { id: true, title: true, ownerId: true, content: true, owner: { select: { name: true, email: true } } },
    orderBy: { updatedAt: "desc" },
    take: 500,
  });
  return boards
    .map((b) => {
      const content = b.content as unknown as BoardContent;
      const categories = (content?.rounds ?? []).flatMap((r) =>
        r.categories.map((c) => ({ id: c.id, name: c.name, round: r.name, clues: c.clues.filter((q) => q.text || q.answer || q.media).length })),
      );
      return { boardId: b.id, title: b.title, owner: b.owner.name || b.owner.email, mine: b.ownerId === user.id, categories: categories.filter((c) => c.clues > 0) };
    })
    .filter((b) => b.categories.length > 0)
    .sort((a, b) => Number(b.mine) - Number(a.mine));
}

/** Copy an uploaded file into the user's own storage, so their board keeps working if the original owner deletes it. */
async function adoptMedia(user: User, media: Media | null | undefined, cache: Map<string, string>): Promise<Media | null> {
  if (!media) return null;
  const key = media.url.startsWith("/media/") ? media.url.slice("/media/".length) : null;
  if (!key || !isSafeKey(key) || key.startsWith(`${user.id}/`)) return media;
  const done = cache.get(key);
  if (done) return { ...media, url: done };
  const buf = await readObject(key);
  const kind = buf ? sniffMedia(buf) : null;
  if (!buf || !kind) return media; // missing or unrecognised: keep pointing at the original
  const newKey = `${user.id}/${nanoid(16)}.${kind.ext}`;
  await putObject(newKey, buf, kind.mime);
  const original = await prisma.media.findFirst({ where: { key }, select: { filename: true } });
  await prisma.media.create({ data: { ownerId: user.id, key: newKey, mime: kind.mime, size: buf.length, filename: original?.filename ?? "" } });
  const url = `/media/${newKey}`;
  cache.set(key, url);
  return { ...media, url };
}

/**
 * A copy of one category from a board the user can view, ready to drop into their own board:
 * fresh ids, the chosen clues in the chosen order, and uploads copied into the user's storage.
 */
export async function copyCategory(user: User, boardId: string, categoryId: string, clueIds?: string[]): Promise<Category | null> {
  const board = await boardForUser(boardId, user, "view");
  if (!board || board.status === "TRASHED") return null;
  const content = parseContent(board.content);
  const source = content.rounds.flatMap((r) => r.categories).find((c) => c.id === categoryId);
  if (!source) return null;
  const picked: Clue[] = clueIds ? clueIds.map((id) => source.clues.find((q) => q.id === id)).filter((q): q is Clue => !!q) : source.clues;
  const cache = new Map<string, string>();
  const clues: Clue[] = [];
  for (const q of picked) {
    clues.push({
      ...q,
      id: newId("q"),
      dailyDouble: false,
      media: await adoptMedia(user, q.media, cache),
      answerMedia: await adoptMedia(user, q.answerMedia, cache),
    });
  }
  return { id: newId("k"), name: source.name, clues };
}
