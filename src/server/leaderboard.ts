/** Season leaderboard: aggregate finished games by player (or team) name. Pure, unit tested. */

import type { ReactionStat } from "@/engine/types";
import { BOT_ID_PREFIX } from "@/shared/lists";
import type { GameSummary } from "./gameAccess";

export interface FinishedGame {
  id: string;
  mode: "solo" | "team";
  /** Final standings, any order. `reaction` is absent on games saved before buzz times were kept. */
  standings: { id?: string; name: string; score: number; reaction?: ReactionStat }[];
}

export interface LeaderRow {
  key: string;
  name: string;
  games: number;
  wins: number;
  podiums: number;
  total: number;
  average: number;
  best: number;
  /** Share of games won, 0..1. */
  winRate: number;
  /** Buzz times across the games that recorded them (null when none did). */
  fastestMs: number | null;
  averageMs: number | null;
  buzzes: number;
}

const norm = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * The games that count, with the contestants that count. Practice bots do not play for the
 * season. A game with fewer than two people or teams was a solo test, and one that ended with
 * everybody on nothing was never played (a rematch ended before its first clue).
 */
export function countedGames(games: FinishedGame[], mode: "solo" | "team"): FinishedGame[] {
  return games
    .filter((g) => g.mode === mode)
    .map((g) => ({ ...g, standings: g.standings.filter((s) => !s.id?.startsWith(BOT_ID_PREFIX)) }))
    .filter((g) => g.standings.length >= 2 && g.standings.some((s) => s.score !== 0));
}

/**
 * People are matched by name (case and spacing ignored), since players never
 * make accounts. Ties share the win.
 */
export function buildLeaderboard(games: FinishedGame[], mode: "solo" | "team" = "solo"): LeaderRow[] {
  const rows = new Map<string, LeaderRow>();
  const buzzMs = new Map<string, number>();
  for (const g of countedGames(games, mode)) {
    const sorted = [...g.standings].sort((a, b) => b.score - a.score);
    const top = sorted[0].score;
    const seen = new Set<string>();
    sorted.forEach((s, i) => {
      const key = norm(s.name);
      if (!key || seen.has(key)) return; // two "Sam"s in one game: count the better one
      seen.add(key);
      const row = rows.get(key) ?? { key, name: s.name.trim(), games: 0, wins: 0, podiums: 0, total: 0, average: 0, best: s.score, winRate: 0, fastestMs: null, averageMs: null, buzzes: 0 };
      row.games++;
      row.total += s.score;
      row.best = Math.max(row.best, s.score);
      if (s.score === top) row.wins++;
      if (s.reaction?.buzzes) {
        row.buzzes += s.reaction.buzzes;
        buzzMs.set(key, (buzzMs.get(key) ?? 0) + s.reaction.totalMs);
        row.fastestMs = Math.min(row.fastestMs ?? Infinity, s.reaction.fastestMs);
      }
      // Rank counts everyone strictly ahead, so ties share a podium place.
      if (sorted.filter((o) => o.score > s.score).length < 3 || i < 3) row.podiums++;
      rows.set(key, row);
    });
  }
  const list = [...rows.values()];
  for (const r of list) {
    r.average = Math.round(r.total / r.games);
    r.winRate = r.wins / r.games;
    if (r.buzzes) r.averageMs = Math.round((buzzMs.get(r.key) ?? 0) / r.buzzes);
  }
  return list.sort((a, b) => b.wins - a.wins || b.total - a.total || b.games - a.games || a.name.localeCompare(b.name));
}

/** Buzz reaction times per contestant from a summary: a team's are its players' combined. */
export function summaryReactions(sum: GameSummary): Record<string, ReactionStat> {
  const out: Record<string, ReactionStat> = {};
  for (const p of sum.players) {
    const r = sum.reactions?.[p.id];
    const key = sum.mode === "team" ? p.teamId : p.id;
    if (!r?.buzzes || !key) continue;
    const agg = out[key];
    out[key] = agg ? { buzzes: agg.buzzes + r.buzzes, totalMs: agg.totalMs + r.totalMs, fastestMs: Math.min(agg.fastestMs, r.fastestMs) } : { ...r };
  }
  return out;
}

export const SEASONS = [
  { id: "30", label: "Last 30 days", days: 30 },
  { id: "90", label: "Last 90 days", days: 90 },
  { id: "365", label: "Last 12 months", days: 365 },
  { id: "all", label: "All time", days: null },
] as const;
export type SeasonId = (typeof SEASONS)[number]["id"];
