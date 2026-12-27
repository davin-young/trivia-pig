import type { Metadata } from "next";
import { invitePreview } from "@/server/invitePreview";
import { linkPreview } from "@/shared/site";
import PlayerClient from "./PlayerClient";

/** A join link sent to a friend shows which game it is for. */
export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const invite = await invitePreview((await params).code);
  if (!invite) return { title: "Play" };
  // The browser tab keeps its short title: these lines are for the link's preview.
  return { title: "Play", ...linkPreview(invite.title, invite.description) };
}

export default async function PlayPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <PlayerClient code={code.toUpperCase()} />;
}
