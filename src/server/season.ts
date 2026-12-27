import { cache } from "react";
import { prisma } from "./db";
import { gameSummary, summaryStandings } from "./gameAccess";
import { buildLeaderboard, SEASONS, summaryReactions, type SeasonId } from "./leaderboard";
import { wasPlayed } from "./played";

/** Season standings for some hosts' games: the dashboard's leaderboard and the public link share this. */
export async function loadSeason(ownerIds: string[], pick: { season?: string; mode?: string }) {
  const season = SEASONS.find((s) => s.id === (pick.season as SeasonId)) ?? SEASONS[1];
  const mode = pick.mode === "team" ? ("team" as const) : ("solo" as const);
  const since = season.days ? new Date(Date.now() - season.days * 86_400_000) : undefined;
  const games = await prisma.game.findMany({
    where: { ownerId: { in: ownerIds }, status: "FINISHED", ...(since ? { finishedAt: { gte: since } } : {}) },
    orderBy: { finishedAt: "desc" },
    take: 1000,
    select: { id: true, state: true },
  });
  // A rematch that was ended unplayed is stored as finished with everybody on 0: not a win for all.
  const finished = games
    .map((g) => ({ id: g.id, sum: gameSummary(g) }))
    .filter((g) => wasPlayed(g.sum))
    .map(({ id, sum }) => {
      const reactions = summaryReactions(sum);
      return { id, mode: sum.mode, standings: summaryStandings(sum).map((s) => ({ ...s, reaction: reactions[s.id] })) };
    });
  return {
    season,
    mode,
    rows: buildLeaderboard(finished, mode),
    counted: finished.filter((g) => g.mode === mode && g.standings.length >= 2).length,
  };
}

/** What a stranger may see of a season: names and scores, from this one host's own games. */
export interface PublicRow {
  name: string;
  wins: number;
  games: number;
  total: number;
  best: number;
}

const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * The season behind a public link, or null when there is none (never shared, or sharing was
 * stopped). Only games this host owns: people who play at another host they help did not ask to
 * be on this page.
 */
export const loadPublicSeason = cache(async (token: string, season?: string, mode?: string) => {
  if (!TOKEN.test(token)) return null;
  const host = await prisma.user.findUnique({ where: { seasonToken: token }, select: { id: true, name: true } });
  if (!host) return null;
  const data = await loadSeason([host.id], { season, mode });
  const rows: PublicRow[] = data.rows.map((r) => ({ name: r.name, wins: r.wins, games: r.games, total: r.total, best: r.best }));
  return { host: host.name, season: data.season, mode: data.mode, counted: data.counted, rows };
});

/** "Ann leads with 5 wins", for the link's preview. */
export function leadLine(rows: { name: string; wins: number }[]): string {
  const top = rows[0];
  if (!top?.wins) return "Nobody has won a game yet";
  const level = rows.filter((r) => r.wins === top.wins).map((r) => r.name);
  const wins = `${top.wins} win${top.wins === 1 ? "" : "s"}`;
  if (level.length === 1) return `${top.name} leads with ${wins}`;
  return level.length <= 3 ? `${level.join(" & ")} share the lead with ${wins}` : `${level.length} share the lead with ${wins}`;
}
