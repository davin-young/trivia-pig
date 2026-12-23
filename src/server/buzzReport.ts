/**
 * Reads the detailed record of a game's buzzer races out of the event log and lays it out race
 * by race (docs/BUZZER.md, "The detailed record"; `npm run buzz:report`).
 *
 * The lines it reads:
 *   buzz.open     the buzzers opened: how far ahead the screens were told, every screen's link
 *   buzz.detail   who got in: every press, when it was made and when it came, who was still out
 *   clue.detail   one screen's own account of the clue, step by step
 *
 * Every time shown with a sign (+212, −540) is in ms after the buzzers FIRST opened on that
 * clue, on the server's clock; a screen's own steps are put on it by that screen's reading of
 * the server's clock, good to the "±" shown. The "reaction" of a press is counted from the
 * opening of its own race.
 */

type Link = { role?: string; p?: string; name?: string; dev?: string; wire?: number; away?: boolean; rtt?: number; rttHigh?: number; clockErr?: number; synced?: boolean; credit?: number; beats?: { n: number; gap: number; lag?: [number, number] } };
type Open = { t: string; game: string; clue: string; race: number; openedAt: number; noticeMs: number | null; lateMs: number; loopLagMs: number; screens: Link[] };
type Press = Link & { atMs: number; arrivedMs: number; datedBackMs: number; stamped: boolean; counted: boolean };
type Decision = { t: string; game: string; clue: string; race: number; openedAt: number; winner: string | null; decidedMs: number; why: string; limitMs: number; loopLagMs: number; presses: Press[]; out: (Link & { quietMs: number | null })[]; idle?: (Link & { why: string })[] };
type Entry = [number, string, ...(number | string | boolean | null)[]];
type Screen = { t: string; game: string; role: string; p?: string; name?: string; dev?: string; serverRtt?: number; serverClockErr?: number; inRace?: boolean; clue: string; t0: number | null; clock?: { err?: number; rtt?: number; resets?: number }; page?: Record<string, number | string | boolean>; beats?: [number, number]; steps: Entry[]; dropped?: number };

const n = (v: number | null | undefined, digits = 0) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(digits).replace(/^-(0(\.0+)?)$/, "$1") : "?");
const signed = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(Math.abs(v) < 100 ? 1 : 0)}` : "?");
const who = (l: { name?: string; p?: string; role?: string }) => l.name ?? l.p ?? l.role ?? "?";
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 23);
const pad = (s: string, w: number) => (s.length >= w ? `${s} ` : s + " ".repeat(w - s.length));

const WHY: Record<string, string> = {
  heard: "every phone still out had been heard from",
  allowance: "a phone still out, given up on when its allowance ran out",
  "nobody out": "nothing: nobody else could press",
  "at once": "nothing",
  "first to arrive": "nothing: latency-fair buzzing is off, so the first press to arrive is in",
};
const IDLE: Record<string, string> = {
  hidden: "page hidden",
  audience: "in the audience",
  "could not press": "could not press on this clue any more",
  "not asked": "not looked at",
};

/** What an entry of a screen's record means, in a few words. */
export function stepWords(e: Entry): string {
  const [, what, a, b, c] = e;
  switch (what) {
    case "state":
      return a === "open" ? `state says open (${n(b as number)} ms after it did)` : a === "answering" ? `state: ${b === "me" ? "this player is in" : "someone else is in"}` : `state: ${String(a)}`;
    case "arm":
      return a === null && b === undefined ? "the opening is called off" : `told the buzzers open${b ? " again" : ""} in ${n(a as number)} ms`;
    case "aim":
      return `timer set for the instant, ${n(a as number)} ms ahead`;
    case "anim":
      return `light set going ${n(a as number)} ms ahead (head start ${n(b as number, 1)} ms, frames ${n(c as number, 1)} ms)`;
    case "no-anim":
      return "no browser-run light: the animation clock is not the page's";
    case "lit":
      return `LIT by its own timer, ${signed(a as number)} ms off the instant`;
    case "unlit":
      return a === "open" ? `its own timer came ${signed(b as number)} ms off the instant, after the state had already said open` : `its own timer had nothing to light (${a === "gone" ? "the clue was gone" : String(a)})`;
    case "frame":
      return `the page's own next frame began ${n(a as number, 1)} ms after the instant`;
    case "press":
      return `PRESS (the page kept it waiting ${n(a as number, 1)} ms; the button showed "${String(b)}")`;
    case "ack":
      return `server answered ${n(a as number)} ms after the press: ${b === 1 ? "counted" : b === 0 ? "did not count" : String(b)}${c ? ", locked out" : ""}`;
    case "result":
      return `knew who got in ${n(a as number)} ms after the press`;
    case "paint":
      return `that was on the glass ${n(a as number)} ms later`;
    case "busy":
      return `page was held up for ${n(a as number)} ms`;
    case "clock":
      return a === null ? `first reading of the server's clock (±${n(b as number, 1)} ms)` : `clock reading moved its idea of the server's clock by ${signed(a as number)} ms (now ±${n(b as number, 1)}, round trip ${n(c as number)})`;
    case "hidden":
      return "page went out of sight";
    case "shown":
      return "page came back";
    case "dc":
      return `connection dropped (${String(a)})`;
    case "rc":
      return "connected";
    case "paused":
      return "game paused";
    case "resumed":
      return "game carried on";
    case "resync":
      return `lost its place and asked for the whole state (${String(a)})`;
    default:
      return [what, a, b, c].filter((x) => x !== undefined).join(" ");
  }
}

/** The report for game `code` from the text of one or more event-log files; `only` narrows it to one clue. */
export function buzzReport(text: string, code: string, only: string | null = null): string {
  const opens: Open[] = [];
  const decisions: Decision[] = [];
  const screens: Screen[] = [];
  for (const line of text.split("\n")) {
    if (!line.includes('"ev":"buzz.') && !line.includes('"ev":"clue.detail"')) continue;
    let o: { ev?: string; game?: string };
    try {
      o = JSON.parse(line) as typeof o;
    } catch {
      continue;
    }
    if (o.game !== code) continue;
    if (o.ev === "buzz.open") opens.push(o as unknown as Open);
    else if (o.ev === "buzz.detail") decisions.push(o as unknown as Decision);
    else if (o.ev === "clue.detail") screens.push(o as unknown as Screen);
  }
  const out: string[] = [];
  const say = (s = "") => out.push(s);

  // Each time a clue was up is told on its own (a clue comes up again after an undo): a new
  // showing starts where the count of races on the clue starts over.
  type Showing = { clue: string; first: number | null; races: Open[]; orphans: Decision[]; screens: Screen[]; when: number };
  const showings: Showing[] = [];
  for (const clue of new Set([...opens, ...decisions, ...screens].map((x) => x.clue))) {
    if (only && clue !== only) continue;
    const mine: Showing[] = [];
    const lastFrom = (at: number) => mine.filter((g) => g.first !== null && g.first <= at).at(-1) ?? mine[0];
    for (const o of opens.filter((x) => x.clue === clue).sort((a, b) => a.openedAt - b.openedAt)) {
      const cur = mine.at(-1);
      if (cur && o.race > cur.races.at(-1)!.race) cur.races.push(o);
      else mine.push({ clue, first: o.openedAt, races: [o], orphans: [], screens: [], when: o.openedAt });
    }
    // With records cut short, a decision can be there without its opening.
    for (const d of decisions.filter((x) => x.clue === clue && !opens.some((o) => o.clue === clue && o.openedAt === x.openedAt))) {
      const g = lastFrom(d.openedAt);
      if (g) g.orphans.push(d);
      else mine.push({ clue, first: d.openedAt, races: [], orphans: [d], screens: [], when: d.openedAt });
    }
    for (const sc of screens.filter((x) => x.clue === clue)) {
      const at = sc.t0 !== null ? sc.t0 + (sc.steps?.at(-1)?.[0] ?? 0) : Date.parse(sc.t);
      const g = lastFrom(at);
      if (g) g.screens.push(sc);
      else mine.push({ clue, first: null, races: [], orphans: [], screens: [sc], when: at });
    }
    showings.push(...mine);
  }
  showings.sort((a, b) => a.when - b.when);
  if (!showings.length) return `Nothing in the detailed record for ${code}${only ? ` clue ${only}` : ""}. (Is BUZZ_DETAIL_LOG off, or was the game before this was added?)\n`;
  say(`Game ${code}: ${showings.length} clue(s) with a detailed record.`);
  say("Times with a sign are ms after the buzzers first opened on the clue; a press's reaction is counted from the opening of its own race.");
  say();

  for (const { clue, first, races, orphans, screens: accounts } of showings) {
    say(`━━ clue ${clue}${first !== null ? `   buzzers first opened ${clock(first)} UTC` : "   (the buzzers never opened)"}`);

    const decided = (d: Decision, offset: number) => {
      const winner = d.winner ? who(d.presses.find((p) => p.p === d.winner) ?? { p: d.winner }) : null;
      const why = d.why === "limit" ? `the host's limit of ${d.limitMs} ms` : (WHY[d.why] ?? d.why);
      say(`    Decided ${n(d.decidedMs)} ms after this opening (${signed(offset + d.decidedMs)}). It waited for: ${why}. ${winner ? `${winner} got in.` : "Nobody got in."}`);
      say(`    ${pad("press", 16)}${pad("reaction", 10)}${pad("made", 9)}${pad("arrived", 9)}${pad("dated back", 12)}${pad("by", 12)}${pad("counted", 9)}'still not pressed' messages before it`);
      for (const p of d.presses) {
        const b = p.beats ? `${p.beats.n}, longest gap ${n(p.beats.gap)} ms${p.beats.lag ? `, took ${n(p.beats.lag[0])} to ${n(p.beats.lag[1])} ms to arrive` : ""}` : "none";
        say(`    ${pad(who(p), 16)}${pad(`${n(p.atMs)} ms`, 10)}${pad(signed(offset + p.atMs), 9)}${pad(signed(offset + p.arrivedMs), 9)}${pad(`${n(p.datedBackMs)} ms`, 12)}${pad(p.stamped ? "its stamp" : "round trip", 12)}${pad(p.counted ? "yes" : "no", 9)}${b}`);
      }
      for (const s of d.out) {
        const beats = s.beats ? `; ${s.beats.n} messages, longest gap ${n(s.beats.gap)} ms` : "";
        const known =
          s.quietMs !== null
            ? `last known not to have pressed at ${signed(offset + s.quietMs)}`
            : s.synced === false
              ? "its clock was not known, so its messages could not be used: it got its whole allowance"
              : "never heard from: it got its whole allowance";
        say(`    ${pad(who(s), 16)}did not press; waited for (allowance ${n(s.credit)} ms); ${known}${beats}`);
      }
      for (const s of d.idle ?? []) say(`    ${pad(who(s), 16)}did not press; not waited for (${IDLE[s.why] ?? s.why})`);
    };

    for (const o of races) {
      const offset = first === null ? 0 : o.openedAt - first;
      say();
      say(`  Race ${o.race}${offset ? ` (opened again at ${signed(offset)})` : ""}: ${o.noticeMs === null ? "screens were NOT told ahead (each lit when the news reached it)" : `screens told ${n(o.noticeMs)} ms ahead`}; the server's own step ran ${n(o.lateMs, 1)} ms after the instant${o.loopLagMs >= 20 ? `; the server had run up to ${n(o.loopLagMs)} ms behind just before` : ""}`);
      say(`    ${pad("screen", 16)}${pad("device", 18)}${pad("round trip", 14)}${pad("clock ±", 9)}${pad("allowance", 11)}notes`);
      for (const s of o.screens) {
        const notes = [s.wire !== undefined && s.wire < 3 ? "old page: not told ahead" : "", s.away ? "page hidden" : "", s.synced === false ? "clock not known" : ""].filter(Boolean).join(", ");
        say(`    ${pad(who(s), 16)}${pad(s.dev ?? "?", 18)}${pad(`${n(s.rtt)} / ${n(s.rttHigh)} ms`, 14)}${pad(n(s.clockErr, 1), 9)}${pad(s.credit !== undefined ? `${s.credit} ms` : "?", 11)}${notes}`);
      }
      const d = decisions.find((x) => x.clue === clue && x.openedAt === o.openedAt);
      if (d) decided(d, offset);
      else say("    No decision is on record for this race: nobody got in before the buzzers shut.");
    }
    for (const d of orphans) {
      say();
      say(`  Race ${d.race}: its opening is not on record.`);
      decided(d, first === null ? 0 : d.openedAt - first);
    }

    const mine = accounts.sort((a, b) => (a.role === b.role ? who(a).localeCompare(who(b)) : a.role === "player" ? -1 : b.role === "player" ? 1 : a.role.localeCompare(b.role)));
    if (mine.length) {
      say();
      say("  Each screen's own account:");
    }
    for (const s of mine) {
      const base = s.t0 !== null && first !== null ? s.t0 - first : null;
      const page = s.page ? Object.entries(s.page).map(([k, v]) => `${k} ${String(v)}`).join(", ") : "";
      say();
      say(`    ${who(s)} (${s.role}, ${s.dev ?? "?"}): its clock reading ±${n(s.clock?.err, 1)} ms, round trip ${n(s.clock?.rtt)} ms${s.clock?.resets ? `, threw out old clock readings ${s.clock.resets}×` : ""}${s.beats ? `; sent ${s.beats[0]} 'still not pressed', longest gap ${s.beats[1]} ms` : ""}${s.inRace ? "; THIS RECORD ARRIVED WHILE A RACE WAS ON" : ""}`);
      if (page) say(`      ${page}`);
      if (base === null) say(`      (the times below are ms after this screen's first step: ${first === null ? "the buzzers never opened here" : "it could not be put on the server's clock"})`);
      for (const e of s.steps ?? []) say(`      ${pad(base === null ? n(e[0], 1) : signed(base + e[0]), 10)}${stepWords(e)}`);
      if (s.dropped) say(`      … and ${s.dropped} more steps that were not kept`);
    }
    say();
  }
  return `${out.join("\n")}\n`;
}
