import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppNav } from "@/components/AppNav";
import { BoardEditor } from "@/components/builder/BoardEditor";
import { boardForUser, parseContent } from "@/server/boards";
import { currentUser, requireUser } from "@/server/session";

export const dynamic = "force-dynamic";

/** The board's own name on the tab, so several open editors can be told apart. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const user = await currentUser();
  const board = user && (await boardForUser((await params).id, user, "edit"));
  return { title: board ? `${board.title} (edit)` : "Edit board" };
}

export default async function EditBoardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser(`/boards/${id}/edit`);
  const board = await boardForUser(id, user, "edit");
  if (!board) notFound();
  let content;
  try {
    content = parseContent(board.content);
  } catch {
    content = { rounds: [], final: null };
  }
  return (
    <div className="min-h-dvh">
      <AppNav user={user} active="boards" />
      <BoardEditor
        board={{
          id: board.id,
          title: board.title,
          description: board.description,
          tags: board.tags,
          folder: board.folder,
          content,
          shareToken: board.shareToken,
          shareMode: board.shareMode,
          listed: board.listed,
          rev: board.rev,
        }}
      />
    </div>
  );
}
