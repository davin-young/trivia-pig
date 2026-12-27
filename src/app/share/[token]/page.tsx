import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/server/db";
import { parseContent } from "@/server/boards";
import { countClues, sharedBoardLine } from "@/shared/boardLine";
import { currentUser } from "@/server/session";
import { BoardPreview } from "@/components/builder/BoardPreview";
import { APP_NAME } from "@/shared/app";
import { linkPreview } from "@/shared/site";
import { CopyBoardButton } from "./CopyBoardButton";

export const dynamic = "force-dynamic";

/** The board behind a share link, or null. One query for the page and its preview text. */
const sharedBoard = cache(async (token: string) => {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(token)) return null;
  const board = await prisma.board.findUnique({ where: { shareToken: token }, include: { owner: { select: { name: true } } } });
  if (!board || board.status === "TRASHED") return null;
  try {
    return { ...board, content: parseContent(board.content) };
  } catch {
    return null;
  }
});

/** Which board it is, for the link's preview. Category names appear; clues and answers never do. */
export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const board = await sharedBoard((await params).token);
  const base: Metadata = { title: "Shared board", robots: { index: false } };
  if (!board) return base;
  return { ...base, title: board.title, ...linkPreview(board.title, sharedBoardLine(board.content, board.owner.name)) };
}

export default async function SharedBoardPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const board = await sharedBoard(token);
  if (!board) notFound();
  const user = await currentUser();
  const { content } = board;
  const clueCount = countClues(content);
  return (
    <div className="min-h-dvh">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 py-4">
        <Link href="/" className="text-2xl" title={APP_NAME}>
          🐷
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-bold">{board.title}</h1>
          <p className="text-sm text-white/60">
            Shared by {board.owner.name || "a host"} · {content.rounds.length} round{content.rounds.length === 1 ? "" : "s"} · {clueCount} clues
            {content.final ? " · Final" : ""}
          </p>
          {board.description && <p className="mt-1 text-sm text-white/70">{board.description}</p>}
        </div>
        <Link href={`/share/${token}/practice`} className="btn-ghost" title="Play this board alone against the clock">🎯 Practice solo</Link>
        {board.shareMode === "COPY" && <CopyBoardButton token={token} signedIn={!!user} />}
      </div>
      <div className="h-[80dvh] overflow-hidden border-y border-line">
        <BoardPreview content={content} title={board.title} />
      </div>
      <p className="px-4 py-3 text-center text-xs text-white/40">Click a clue to see it, click again for the answer. Spoiler warning: this shows every answer.</p>
    </div>
  );
}
