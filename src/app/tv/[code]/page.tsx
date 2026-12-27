import Link from "next/link";
import { requireUser } from "@/server/session";
import { hit } from "@/server/rateLimit";
import { openGamesFor } from "@/server/openGames";
import { normaliseTvCode, tvLinks } from "@/server/tvLinks";
import { CodeEntry } from "@/components/CodeEntry";
import { PickGame } from "./PickGame";

export const metadata = { title: "Connect a TV" };
export const dynamic = "force-dynamic";

/** Where the QR on a waiting TV leads: the host picks which of their running games it shows. */
export default async function ConnectTvPage({ params }: { params: Promise<{ code: string }> }) {
  const raw = (await params).code;
  const code = normaliseTvCode(raw);
  const user = await requireUser(code ? `/tv/${code}` : "/tv");
  const waiting = !!code && hit(`tv-look:${user.id}`, 40, 10 * 60_000) && tvLinks().waiting(code);
  const games = waiting ? await openGamesFor(user.id, 10) : [];
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="card w-full max-w-sm">
        {!waiting ? (
          <>
            <h1 className="mb-1 text-2xl font-bold">No TV is waiting with that code</h1>
            <p className="mb-4 text-sm text-white/70">TV codes last 10 minutes and work once. Scan the QR on the TV again, or type the code it shows now.</p>
            <CodeEntry target="/tv" cta="Next" />
          </>
        ) : games.length ? (
          <PickGame code={code} games={games.map((g) => ({ id: g.id, code: g.code, title: g.boardTitle, owner: g.ownerName }))} />
        ) : (
          <>
            <h1 className="mb-1 text-2xl font-bold">Start a game first</h1>
            <p className="mb-4 text-sm text-white/70">You have no game running. Start one, then scan the TV again.</p>
          </>
        )}
        <Link href="/dashboard" className={`mt-3 w-full ${waiting && !games.length ? "btn-primary py-3" : "btn-ghost"}`}>My boards</Link>
      </div>
    </main>
  );
}
