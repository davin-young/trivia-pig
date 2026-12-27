import Link from "next/link";
import { AppNav } from "@/components/AppNav";
import { ShareSeason } from "@/components/dashboard/ShareSeason";
import { requireUser } from "@/server/session";
import { visibleOwnerIds } from "@/server/access";
import { SEASONS } from "@/server/leaderboard";
import { loadSeason } from "@/server/season";

export const metadata = { title: "Leaderboard" };
export const dynamic = "force-dynamic";

function money(n: number) {
  return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US");
}

const secs = (ms: number | null) => (ms === null ? "—" : `${(ms / 1000).toFixed(2)}s`);

export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<{ season?: string; mode?: string }> }) {
  const sp = await searchParams;
  const user = await requireUser("/dashboard/leaderboard");
  const owners = (await visibleOwnerIds(user.id)).map((o) => o.ownerId);
  const { season, mode, rows, counted } = await loadSeason(owners, sp);
  const timed = rows.flatMap((r) => (r.fastestMs === null ? [] : [r.fastestMs]));
  const fastest = timed.length ? Math.min(...timed) : null;
  const href = (patch: { season?: string; mode?: string }) => {
    const p = new URLSearchParams({ season: season.id, mode, ...patch });
    return `/dashboard/leaderboard?${p}`;
  };
  const tab = (active: boolean) => `px-3 py-1.5 ${active ? "bg-white/15" : "hover:bg-white/5"}`;

  return (
    <>
      <AppNav user={user} active="leaderboard" />
      <main className="mx-auto flex max-w-4xl flex-col gap-4 px-4 py-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="mr-auto text-2xl font-bold">🏆 Leaderboard</h1>
          <div className="flex overflow-hidden rounded-lg border border-line text-sm">
            {SEASONS.map((s) => (
              <Link key={s.id} href={href({ season: s.id })} className={tab(s.id === season.id)}>
                {s.label}
              </Link>
            ))}
          </div>
          <div className="flex overflow-hidden rounded-lg border border-line text-sm">
            <Link href={href({ mode: "solo" })} className={tab(mode === "solo")}>Players</Link>
            <Link href={href({ mode: "team" })} className={tab(mode === "team")}>Teams</Link>
          </div>
        </div>
        <p className="text-sm text-white/50">
          {counted} finished {mode === "team" ? "team " : ""}game{counted === 1 ? "" : "s"} counted. {mode === "team" ? "Teams" : "Players"} are matched by name, so ask regulars to join with the same name each time.
        </p>

        <div className="flex flex-col gap-1">
          <ShareSeason path={user.seasonToken ? `/season/${user.seasonToken}` : null} query={new URLSearchParams({ season: season.id, mode }).toString()} />
          <p className="text-xs text-white/50">
            {user.seasonToken ? "Anyone with the link can see names, wins and scores" : "Makes a page anyone with the link can open, for the TV or a group chat: names, wins and scores"}
            {owners.length > 1 ? ", from your own games only (this table also has the hosts you help)." : "."}
          </p>
        </div>

        {!rows.length ? (
          <div className="card text-white/60">No finished games in this period yet. Play one and the standings show up here.</div>
        ) : (
          <div className="card overflow-x-auto !p-0">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-panel-2 text-left text-white/60">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="sticky left-0 z-10 bg-panel-2 px-3 py-2">{mode === "team" ? "Team" : "Player"}</th>
                  <th className="px-3 py-2 text-right">Wins</th>
                  <th className="px-3 py-2 text-right">Total</th>
                  <th className="px-3 py-2 text-right">Games</th>
                  <th className="px-3 py-2 text-right">Win rate</th>
                  <th className="px-3 py-2 text-right">Podiums</th>
                  <th className="px-3 py-2 text-right">Average</th>
                  <th className="px-3 py-2 text-right">Best</th>
                  <th className="px-3 py-2 text-right" title="Quickest press after the buzzers opened">Best buzz</th>
                  <th className="px-3 py-2 text-right" title="Average time from the buzzers opening to a press">Avg buzz</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.key} className="border-t border-line">
                    <td className="px-3 py-2 text-white/50">{i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : i + 1}</td>
                    <td className="sticky left-0 z-10 max-w-40 truncate bg-panel px-3 py-2 font-semibold sm:max-w-xs">{r.name}</td>
                    <td className="px-3 py-2 text-right font-semibold text-gold">{r.wins}</td>
                    <td className={`px-3 py-2 text-right tabular-nums ${r.total < 0 ? "text-red-400" : ""}`}>{money(r.total)}</td>
                    <td className="px-3 py-2 text-right">{r.games}</td>
                    <td className="px-3 py-2 text-right">{Math.round(r.winRate * 100)}%</td>
                    <td className="px-3 py-2 text-right">{r.podiums}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(r.average)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(r.best)}</td>
                    <td className={`px-3 py-2 text-right tabular-nums ${r.fastestMs !== null && r.fastestMs === fastest ? "font-semibold text-gold" : r.fastestMs === null ? "text-white/50" : ""}`}>{secs(r.fastestMs)}</td>
                    <td className={`px-3 py-2 text-right tabular-nums ${r.averageMs === null ? "text-white/50" : ""}`}>{secs(r.averageMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > 0 && <p className="text-xs text-white/55">Buzz times run from the buzzers opening to the press. Games played before they were recorded show “—”.</p>}
      </main>
    </>
  );
}
