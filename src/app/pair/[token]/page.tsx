import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { prisma } from "@/server/db";
import { pairing } from "@/server/pairingStore";
import { APP_NAME } from "@/shared/app";
import { PairForm } from "./PairForm";

export const dynamic = "force-dynamic";

const title = `Host controls for a ${APP_NAME} game`;
const description = "Open this on the device that should run the game. The link works once.";
/** Fixed text: whoever sees the link in a chat learns nothing about the game. */
export const metadata: Metadata = {
  title: { absolute: title },
  description,
  robots: { index: false },
  openGraph: { title, description },
  twitter: { card: "summary", title, description },
};

const ACCESS = { HOST: "host controls", COHOST: "co-host controls", SCOREKEEPER: "scorekeeper controls" } as const;

/**
 * Where the host's pairing QR and link lead. Opening it does not use the link up, because chat
 * apps open every link they are sent to draw a preview: the form does, and it sends itself.
 */
export default async function PairPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const offer = await pairing.peek(token);
  const game = offer && (await prisma.game.findUnique({ where: { id: offer.gameId }, select: { boardTitle: true } }));
  if (!offer || !game) redirect("/pair-expired");
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="card w-full max-w-sm text-center">
        <div className="text-5xl">🎙️</div>
        <h1 className="my-2 text-xl font-bold">
          Take the {ACCESS[offer.role]} for {game.boardTitle}?
        </h1>
        <p className="mb-4 text-white/70">This device can then run the game, with no password.</p>
        <PairForm token={token} />
      </div>
    </main>
  );
}
