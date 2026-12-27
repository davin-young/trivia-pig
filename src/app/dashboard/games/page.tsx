import Link from "next/link";
import { AppNav } from "@/components/AppNav";
import { LocalTime } from "@/components/LocalTime";
import { ShareButton } from "@/components/ShareButton";
import { CsvLink } from "@/components/ViewerTime";
import { ActionButton } from "@/components/dashboard/actions";
import { prisma } from "@/server/db";
import { requireUser } from "@/server/session";
import { visibleOwnerIds } from "@/server/access";
import { gameSummary, summaryStandings } from "@/server/gameAccess";
import { wasPlayed } from "@/server/played";
import { APP_NAME } from "@/shared/app";
import { winLine } from "@/shared/recapText";

export const metadata = { title: "Game history" };
export const dynamic = "force-dynamic";

export default async function GamesHistory({ searchParams }: { searchParams: Promise<{ unplayed?: string }> }) {
  const user = await requireUser("/dashboard/games");
  const showUnplayed = (await searchParams).unplayed === "1";
  const roles = new Map((await visibleOwnerIds(user.id)).map((o) => [o.ownerId, o.role]));
  const finished = (
    await prisma.game.findMany({
      where: { ownerId: { in: [...roles.keys()] }, status: "FINISHED" },
      orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
      take: 200,
      // Not the whole row: setup and actions hold every board and every step of every game.
      select: { id: true, code: true, ownerId: true, boardTitle: true, state: true, createdAt: true, finishedAt: true, owner: { select: { name: true } } },
    })
  ).map((g) => ({ ...g, sum: gameSummary(g) }));
  // Lobbies nobody joined and rematches ended before the first clue would bury the real evenings.
  const unplayed = finished.filter((g) => !wasPlayed(g.sum)).length;
  const games = showUnplayed ? finished : finished.filter((g) => wasPlayed(g.sum));

  return (
    <>
      <AppNav user={user} active="games" />
      <main className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6">
        <h1 className="text-2xl font-bold">Game history</h1>
        {!games.length && <div className="card text-white/60">No finished games yet.</div>}
        {unplayed > 0 && (
          <p className="text-sm text-white/60">
            {showUnplayed
              ? `Showing ${unplayed} game${unplayed === 1 ? "" : "s"} that ${unplayed === 1 ? "was" : "were"} never played. `
              : `${unplayed} game${unplayed === 1 ? " that was" : "s that were"} never played ${unplayed === 1 ? "is" : "are"} hidden. `}
            <Link href={showUnplayed ? "/dashboard/games" : "/dashboard/games?unplayed=1"} className="inline-block py-2 underline underline-offset-2 hover:text-white">
              {showUnplayed ? "Hide" : "Show"}
            </Link>
          </p>
        )}
        <div className="flex flex-col gap-2">
          {games.map((g) => {
            const sum = g.sum;
            const canHost = roles.get(g.ownerId) !== "SCOREKEEPER";
            const standings = summaryStandings(sum);
            const top = standings[0];
            const winners = top ? standings.filter((s) => s.score === top.score) : [];
            return (
              <div key={g.id} className="card flex flex-wrap items-center gap-4 !p-3">
                <div className="min-w-40">
                  <div className="font-semibold">{g.boardTitle}</div>
                  <div className="text-xs text-white/50">
                    <LocalTime at={g.finishedAt ?? g.createdAt} /> · <span className="tracking-widest">{g.code}</span>
                    {sum.mode === "team" && " · teams"}
                    {g.ownerId !== user.id && ` · ${g.owner.name || "another host"}’s game`}
                  </div>
                </div>
                <div className="min-w-0 flex-1 text-sm max-sm:basis-full">
                  {winners.length > 0 ? (
                    <div>
                      🏆 <b>{winners.map((w) => w.name).join(" & ")}</b> <span className="money">${top.score.toLocaleString()}</span>
                    </div>
                  ) : (
                    <div className="text-white/50">No players</div>
                  )}
                  <div className="truncate text-xs text-white/50">
                    {standings.map((s) => `${s.name} ${s.score < 0 ? "-$" : "$"}${Math.abs(s.score).toLocaleString()}`).join(" · ")}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 [&>*]:max-sm:min-h-11">
                  <Link href={`/results/${g.id}`} className="btn-ghost !px-3 !py-1.5 text-sm">Results</Link>
                  {standings.length > 0 && (
                    <ShareButton className="btn-ghost !px-3 !py-1.5 text-sm" label="Share" url={`/r/${g.id}`} title={`${g.boardTitle}: results`} text={winLine(standings, g.boardTitle, APP_NAME)} />
                  )}
                  <CsvLink gameId={g.id} iso={(g.finishedAt ?? g.createdAt).toISOString()} className="btn-ghost !px-3 !py-1.5 text-sm">CSV</CsvLink>
                  {canHost && <Link href={`/dashboard?rematch=${g.id}`} className="btn-ghost !px-3 !py-1.5 text-sm">Rematch</Link>}
                  {g.ownerId === user.id && (
                    <ActionButton url={`/api/games/${g.id}`} method="DELETE" confirmText="Delete this game's history? This can't be undone." className="btn-ghost !px-3 !py-1.5 text-sm text-red-300">
                      Delete
                    </ActionButton>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </main>
    </>
  );
}
