import { open, readdir } from "node:fs/promises";
import path from "node:path";
import { PRACTICE_CLUE_ID } from "@/engine/types";
import { linkGrade, type LinkGrade } from "@/shared/protocol";

/**
 * "How the buzzer did" for one game: the detailed record of its races (docs/BUZZER.md, "The
 * detailed record") boiled down to what a host wants to know afterwards. Were the races close,
 * did every phone light together, whose connection was poor, did anything drop.
 *
 * `buzzSummary` is the arithmetic, from the text of the event log. `gameLogText` fetches that
 * text from the files in LOG_DIR. `npm run buzz:report` remains the place for every detail.
 */

type Link = { role?: string; p?: string; name?: string; dev?: string; away?: boolean; rtt?: number; rttHigh?: number; synced?: boolean; credit?: number };
type Open = { t: string; clue: string; openedAt: number; noticeMs: number | null; lateMs: number; screens: Link[] };
type Press = Link & { atMs: number; arrivedMs: number; datedBackMs: number; stamped: boolean; counted: boolean };
type Decision = { t: string; clue: string; openedAt: number; winner: string | null; decidedMs: number; why: string; presses: Press[]; out: Link[]; idle?: (Link & { why: string })[] };
type Step = [number, string, ...(number | string | boolean | null)[]];
type Account = { t: string; role: string; p?: string; name?: string; dev?: string; clue: string; steps: Step[] };

export interface Spread {
  mid: number;
  max: number;
  n: number;
}

export interface BuzzPlayerSummary {
  id: string;
  name: string;
  device: string;
  /** Round trip to the server over the game: the usual one, and the slowest seen. */
  rttMid: number | null;
  rttHigh: number | null;
  grade: LinkGrade | null;
  presses: number;
  wins: number;
  /** How far its presses were dated back for the time they spent on the way. */
  datedBackMid: number | null;
  /** Presses dated from the round trip, not by the phone's own stamp (its clock was not known well enough). */
  unstamped: number;
  /** Races its page was hidden for (locked, or in another app). */
  away: number;
  /** Times its connection dropped while a clue was up. */
  drops: number;
  /** Times its page was held up for 50 ms or more while a clue was up. */
  holdUps: number;
}

export interface BuzzSummary {
  /** Races in the game proper, and practice races before it. */
  races: number;
  practiceRaces: number;
  /** Races somebody got in on. */
  decided: number;
  /** Races with more than one press. */
  contested: number;
  /** The closest finish: how far the winner's press was ahead of the next. */
  closest: { ms: number; first: string; second: string } | null;
  /** Contested races where the winner's press reached the server after somebody else's. */
  wonOnPressNotArrival: number;
  /** How far off the agreed instant the phones lit (either side). */
  lit: Spread | null;
  /** A press until the server's answer was back on the phone. */
  answer: Spread | null;
  /** The first press arriving until the server named the winner. */
  wait: Spread | null;
  /** Openings where the phones could not be told ahead, so each lit when the news reached it. */
  notToldAhead: number;
  players: BuzzPlayerSummary[];
}

const r1 = (n: number) => Math.round(n * 10) / 10;
function spread(values: number[]): Spread | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return { mid: r1(mid), max: r1(v[v.length - 1]), n: v.length };
}

/**
 * The summary for game `code` out of event-log text. `from` and `to` (ms) keep out another game
 * that had the same room code on another day. Null when the log has no race of this game.
 */
export function buzzSummary(text: string, code: string, from = -Infinity, to = Infinity): BuzzSummary | null {
  const opens: Open[] = [];
  const decisions: Decision[] = [];
  const accounts: Account[] = [];
  for (const line of text.split("\n")) {
    if (!line.includes('"ev":"buzz.') && !line.includes('"ev":"clue.detail"')) continue;
    let o: { ev?: string; game?: string; t?: string };
    try {
      o = JSON.parse(line) as typeof o;
    } catch {
      continue;
    }
    if (o.game !== code) continue;
    const at = Date.parse(o.t ?? "");
    if (!(at >= from && at <= to)) continue;
    if (o.ev === "buzz.open") opens.push(o as unknown as Open);
    else if (o.ev === "buzz.detail") decisions.push(o as unknown as Decision);
    else if (o.ev === "clue.detail") accounts.push(o as unknown as Account);
  }
  if (!opens.length && !decisions.length) return null;

  const practice = (x: { clue: string }) => x.clue === PRACTICE_CLUE_ID;
  const players = new Map<string, { name: string; device: string; rtt: number[]; high: number[]; back: number[]; presses: number; wins: number; unstamped: number; away: number; drops: number; holdUps: number }>();
  const player = (l: Link) => {
    if (l.role !== "player" || !l.p) return null;
    let p = players.get(l.p);
    if (!p) players.set(l.p, (p = { name: l.name ?? l.p, device: l.dev ?? "", rtt: [], high: [], back: [], presses: 0, wins: 0, unstamped: 0, away: 0, drops: 0, holdUps: 0 }));
    if (l.name) p.name = l.name;
    if (l.dev) p.device = l.dev;
    return p;
  };
  const link = (l: Link) => {
    const p = player(l);
    if (!p) return;
    if (typeof l.rtt === "number" && l.rtt > 0) p.rtt.push(l.rtt);
    if (typeof l.rttHigh === "number" && l.rttHigh > 0) p.high.push(l.rttHigh);
  };

  let notToldAhead = 0;
  for (const o of opens) {
    if (o.noticeMs === null) notToldAhead++;
    for (const s of o.screens ?? []) {
      link(s);
      if (s.away) player(s)!.away++;
    }
  }

  let contested = 0;
  let wonOnPressNotArrival = 0;
  let closest: BuzzSummary["closest"] = null;
  const waits: number[] = [];
  for (const d of decisions) {
    const counted = (d.presses ?? []).filter((p) => p.counted).sort((a, b) => a.atMs - b.atMs);
    for (const p of d.presses ?? []) {
      const who = player(p);
      if (!who) continue;
      link(p);
      who.presses++;
      if (p.p === d.winner) who.wins++;
      who.back.push(p.datedBackMs);
      if (!p.stamped) who.unstamped++;
    }
    for (const s of d.out ?? []) link(s);
    if (counted.length) waits.push(d.decidedMs - Math.min(...counted.map((p) => p.arrivedMs)));
    if (counted.length < 2) continue;
    contested++;
    const [first, second] = counted;
    const ms = r1(second.atMs - first.atMs);
    if (!closest || ms < closest.ms) closest = { ms, first: first.name ?? first.p ?? "?", second: second.name ?? second.p ?? "?" };
    const winner = counted.find((p) => p.p === d.winner);
    if (winner && counted.some((p) => p !== winner && p.arrivedMs < winner.arrivedMs)) wonOnPressNotArrival++;
  }

  const lit: number[] = [];
  const answer: number[] = [];
  for (const a of accounts) {
    const who = a.role === "player" ? player({ role: "player", p: a.p, name: a.name, dev: a.dev }) : null;
    for (const [, what, x] of a.steps ?? []) {
      if (a.role === "player" && what === "lit" && typeof x === "number") lit.push(Math.abs(x));
      else if (a.role === "player" && what === "ack" && typeof x === "number") answer.push(x);
      else if (who && what === "dc") who.drops++;
      else if (who && what === "busy" && typeof x === "number" && x >= 50) who.holdUps++;
    }
  }

  return {
    races: opens.filter((o) => !practice(o)).length,
    practiceRaces: opens.filter(practice).length,
    decided: decisions.filter((d) => d.winner && !practice(d)).length,
    contested,
    closest,
    wonOnPressNotArrival,
    lit: spread(lit),
    answer: spread(answer),
    wait: spread(waits),
    notToldAhead,
    players: [...players.entries()]
      .map(([id, p]) => {
        const rtt = spread(p.rtt);
        const high = p.high.length ? Math.round(Math.max(...p.high)) : null;
        // Graded on the slow end of its usual link, not on the one worst moment of the night.
        const usualHigh = spread(p.high);
        return {
          id,
          name: p.name,
          device: p.device,
          rttMid: rtt ? Math.round(rtt.mid) : null,
          rttHigh: high,
          grade: usualHigh ? linkGrade(usualHigh.mid) : null,
          presses: p.presses,
          wins: p.wins,
          datedBackMid: spread(p.back)?.mid ?? null,
          unstamped: p.unstamped,
          away: p.away,
          drops: p.drops,
          holdUps: p.holdUps,
        };
      })
      .sort((a, b) => (b.rttHigh ?? 0) - (a.rttHigh ?? 0)),
  };
}

/** The most log text read for one summary: a long night with a big room stays well under it. */
const MAX_LOG_BYTES = 64 * 1024 * 1024;

/**
 * The event-log lines of game `code` from the daily files in LOG_DIR, for the days from `from`
 * to `to`. Null when the server keeps no log files (LOG_DIR is not set) or they cannot be read.
 */
export async function gameLogText(code: string, from: Date, to: Date, dir = process.env.LOG_DIR): Promise<string | null> {
  if (!dir || !/^[A-Z0-9]{3,12}$/.test(code)) return null;
  const day = (d: Date) => d.toISOString().slice(0, 10);
  // A day either side: the files turn over at midnight UTC, and the last records are written a little after the game.
  const first = day(new Date(from.getTime() - 86_400_000));
  const last = day(new Date(to.getTime() + 86_400_000));
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => /^events-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort();
  } catch {
    return null;
  }
  const needle = `"game":"${code}"`;
  const out: string[] = [];
  let budget = MAX_LOG_BYTES;
  for (const name of names) {
    const date = name.slice(7, 17);
    if (date < first || date > last) continue;
    try {
      // One open file for the size check and the read, so the file measured is the file read.
      const file = await open(path.join(dir, name), "r");
      try {
        const size = (await file.stat()).size;
        if (size > budget) break;
        budget -= size;
        for (const line of (await file.readFile("utf8")).split("\n")) if (line.includes(needle)) out.push(line);
      } finally {
        await file.close();
      }
    } catch {
      // A file that went away (logs are kept two weeks) is a day with nothing to say.
    }
  }
  return out.join("\n");
}
