import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { leadLine, loadPublicSeason } from "@/server/season";
import { SEASONS } from "@/server/leaderboard";
import { APP_NAME } from "@/shared/app";
import { linkPreview } from "@/shared/site";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ season?: string; mode?: string }> };

function money(n: number) {
  return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US");
}

/** "Sam's trivia season", or without a name when the host has none. */
const seasonTitle = (host: string) => (host ? `${host}’s trivia season` : "Trivia season");

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { season, mode } = await searchParams;
  const data = await loadPublicSeason((await params).token, season, mode);
  const base: Metadata = { title: "Season standings", robots: { index: false } };
  if (!data) return base;
  const title = seasonTitle(data.host);
  const description = data.rows.length ? `${leadLine(data.rows)}. ${data.season.label}, ${data.counted} game${data.counted === 1 ? "" : "s"}.` : `Season standings on ${APP_NAME}.`;
  return { ...base, title, ...linkPreview(title, description) };
}

/** Public, read-only season standings: for the TV before the game and the group chat after it. Off until the host shares it. */
export default async function PublicSeason({ params, searchParams }: Props) {
  const { token } = await params;
  const sp = await searchParams;
  const data = await loadPublicSeason(token, sp.season, sp.mode);
  if (!data) notFound();
  const { rows, season, mode, counted } = data;
  const href = (patch: { season?: string; mode?: string }) => `/season/${token}?${new URLSearchParams({ season: season.id, mode, ...patch })}`;
  const tab = (active: boolean) => `flex min-h-11 items-center px-3 xl:px-5 ${active ? "bg-white/15 font-semibold" : "text-white/75 hover:bg-white/5"}`;
  const num = "px-2 py-2.5 text-right tabular-nums sm:px-4 xl:py-4";
  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl flex-col gap-5 px-4 py-8 xl:max-w-6xl xl:gap-8">
      <header className="text-center">
        <Link href="/" className="inline-flex items-center gap-2 font-bold text-white/70 xl:text-2xl">
          <span className="text-2xl xl:text-4xl">🐷</span>
          <span className="cat-text">{APP_NAME}</span>
        </Link>
        <h1 className="cat-text mt-2 text-3xl break-words sm:text-4xl xl:text-6xl">{seasonTitle(data.host)}</h1>
        <p className="mt-1 text-sm text-white/60 xl:mt-3 xl:text-2xl">
          {season.label} · {counted} {mode === "team" ? "team " : ""}game{counted === 1 ? "" : "s"}
        </p>
      </header>

      {!rows.length ? (
        <div className="card text-center text-white/70 xl:text-2xl">No {mode === "team" ? "team " : ""}games in this period yet.</div>
      ) : (
        <div className="card overflow-x-auto !p-0">
          <table className="w-full max-sm:text-sm xl:text-3xl">
            <thead className="bg-panel-2 text-left text-sm text-white/60 xl:text-xl">
              <tr>
                <th className="w-10 py-2 pl-3 xl:w-20 xl:pl-6">#</th>
                <th className="sticky left-0 z-10 bg-panel-2 px-2 py-2 sm:px-4">{mode === "team" ? "Team" : "Player"}</th>
                <th className="px-2 py-2 text-right sm:px-4">Wins</th>
                <th className="px-2 py-2 text-right sm:px-4">Total</th>
                <th className="px-2 py-2 text-right sm:px-4">Games</th>
                <th className="px-2 py-2 pr-3 text-right max-sm:hidden sm:px-4 xl:pr-6">Best</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.name} className="border-t border-line">
                  <td className="py-2.5 pl-3 text-white/60 xl:pl-6">{i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : i + 1}</td>
                  <td className="sticky left-0 z-10 max-w-32 truncate bg-panel px-2 py-2.5 font-semibold sm:max-w-xs sm:px-4 xl:max-w-lg">{r.name}</td>
                  <td className={`${num} font-bold text-gold`}>{r.wins}</td>
                  <td className={`${num} ${r.total < 0 ? "text-red-400" : ""}`}>{money(r.total)}</td>
                  <td className={num}>{r.games}</td>
                  <td className={`${num} pr-3 max-sm:hidden xl:pr-6`}>{money(r.best)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <nav aria-label="Period and type" className="flex flex-wrap justify-center gap-3 text-sm xl:text-xl">
        <div className="flex overflow-x-auto rounded-lg border border-line">
          {SEASONS.map((s) => (
            <Link key={s.id} href={href({ season: s.id })} aria-current={s.id === season.id ? "page" : undefined} className={`${tab(s.id === season.id)} shrink-0`}>
              {s.label.replace("Last ", "")}
            </Link>
          ))}
        </div>
        <div className="flex overflow-hidden rounded-lg border border-line">
          <Link href={href({ mode: "solo" })} aria-current={mode === "solo" ? "page" : undefined} className={tab(mode === "solo")}>Players</Link>
          <Link href={href({ mode: "team" })} aria-current={mode === "team" ? "page" : undefined} className={tab(mode === "team")}>Teams</Link>
        </div>
      </nav>
    </main>
  );
}
