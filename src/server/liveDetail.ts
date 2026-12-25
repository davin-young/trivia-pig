import { gameNow } from "@/shared/clock";
import { contestantOf, own } from "@/engine/reducer";
import type { HeldBuzz } from "./buzzQueue";
import { metrics } from "./metrics";
import { logDetail } from "./log";
import type { GameSocket } from "./liveTypes";
import type { LiveGame } from "./live";

/**
 * The detailed record of every race (docs/BUZZER.md, "The detailed record"). On unless
 * BUZZ_DETAIL_LOG is "off": the screens are then told to stop sending theirs, too.
 */
const DETAIL_LOG = !/^(off|0|false|no)$/i.test(process.env.BUZZ_DETAIL_LOG ?? "");
const r1 = (n: number) => Math.round(n * 10) / 10;
/** How many clues back a screen's detailed record is still taken (a screen keeps six unsent), and how many it may send beyond one a clue. */
const RECENT_CLUES = 12;
const DETAIL_SPARE = 8;
/** For each clue that comes up, the game takes this many records beyond one a screen; a record's steps are at most this long as text. */
const DETAIL_GAME_SPARE = 4;
const DETAIL_MAX_SCREENS = 40;
const DETAIL_KEPT_CLUES = 6;
const DETAIL_MAX_CHARS = 6000;

// ------------------------------------------------------------ detailed records
//
// What happened in a race, in full, for reading afterwards (docs/BUZZER.md, "The detailed
// record"). Gathered as plain figures while the race is on, which costs next to nothing; put
// into words and written only once it is over (see LogGate in log.ts).

/** The detailed records of one live game (split out of live.ts; the game calls in at each moment). */
export class RaceRecords {
  /** The last few clues that were up (a screen's record is taken for these only), the one up now, and how many have come up. */
  private recentClues: string[] = [];
  private clueUp: string | null = null;
  private showings = 0;
  /** How many more detailed records the game takes from its screens for now, and for how many clues its share is still to be added. */
  private detailsLeft = 0;
  private detailsDue = 0;

  constructor(private game: LiveGame) {}

  /** The clue that is up after a change (null: none). */
  noteClue(up: string | null) {
    if (up !== this.clueUp) {
      this.clueUp = up;
      if (up) {
        this.showings++;
        if (this.recentClues.push(up) > RECENT_CLUES) this.recentClues.shift();
        this.detailsDue++;
      }
    }
  }

  /** One screen's link as the server knows it. */
  private linkOf(s: GameSocket) {
    const net = s.data.net;
    const pid = s.data.playerId ?? undefined;
    const b = net?.beats;
    return {
      role: s.data.role,
      p: pid,
      name: pid ? own(this.game.state.players, pid)?.name : undefined,
      dev: s.data.device,
      wire: s.data.wire ?? 1,
      away: s.data.away || undefined,
      rtt: net ? r1(net.rtt.value) : undefined,
      rttHigh: net ? r1(net.rttHigh) : undefined,
      clockErr: net?.clock.ready ? r1(net.clock.error) : undefined,
      synced: net?.synced,
      credit: net?.credit,
      beats: b && b.n ? { n: b.n, gap: r1(b.gap), lag: Number.isFinite(b.lagMin) ? [r1(b.lagMin), r1(b.lagMax)] : undefined } : undefined,
    };
  }

  /** The buzzers have just opened (for the first time on this clue, or again after a wrong answer). */
  private openNoted: number | null = null;
  noteOpened(notice: { clueId: string; at: number; toldAt: number } | null) {
    const c = this.game.state.clue;
    if (!c || c.stage !== "open" || c.openedAt === null || c.openedAt === this.openNoted) return;
    this.openNoted = c.openedAt;
    // (The step that opens them can be dated a millisecond or two off the instant the screens were told.)
    const n = notice && notice.clueId === c.id && Math.abs(notice.at - c.openedAt) <= 50 ? notice : null;
    const now = gameNow();
    for (const s of this.game.sockets.values()) s.data.net?.resetBeats();
    if (!DETAIL_LOG) return;
    logDetail("buzz.open", {
      game: this.game.code,
      clue: c.id,
      race: c.attempted.length + 1,
      openedAt: c.openedAt,
      // How far ahead the screens were told the instant (null: they were not, and each lit when the news reached it).
      noticeMs: n ? n.at - n.toldAt : null,
      // How long after the instant the server's own step ran.
      lateMs: r1(now - c.openedAt),
      loopLagMs: metrics.recentMax("loop.lag", 3),
      screens: [...this.game.sockets.values()].map((s) => this.linkOf(s)),
    });
  }

  /** Who got in has just been decided. */
  noteDecision(plan: { leaderAt: number; heardBy: number; limit: number; out: GameSocket[] } | null, batch: HeldBuzz[], results: boolean[], decidedAt: number, how?: string) {
    const c = this.game.state.clue;
    const opened = c?.openedAt ?? 0;
    if (!DETAIL_LOG) return;
    const pressed = new Set(batch.map((b) => b.playerId));
    const waited = new Set(plan?.out);
    const others = [...this.game.sockets.values()].filter((s) => s.data.role === "player" && !!s.data.playerId && !pressed.has(s.data.playerId));
    const link = (pid: string) => {
      for (const s of this.game.sockets.values()) if (s.data.playerId === pid && s.data.role === "player") return this.linkOf(s);
      return undefined;
    };
    logDetail("buzz.detail", {
      game: this.game.code,
      clue: c?.id,
      race: (c?.attempted.length ?? 0) + 1,
      openedAt: opened,
      winner: c?.answering ?? null,
      // All times are ms after the buzzers opened.
      decidedMs: r1(decidedAt - opened),
      // What the decision waited for: nobody else could press ("nobody out"), every phone still
      // out was heard from ("heard"), one was given up on when its allowance ran out
      // ("allowance"), or the host's limit ("limit"). "first to arrive": latency-fair buzzing is off.
      why: how ?? (!plan ? "at once" : !plan.out.length ? "nobody out" : plan.heardBy <= plan.leaderAt ? "heard" : plan.heardBy <= plan.limit ? "allowance" : "limit"),
      limitMs: this.game.state.settings.buzzMaxWaitMs,
      loopLagMs: metrics.recentMax("loop.lag", 3),
      presses: batch.map((b, i) => ({
        ...link(b.playerId),
        p: b.playerId,
        // When it was made (by the phone's stamp if `stamped`), when it got here, and the difference.
        atMs: r1(b.at - opened),
        arrivedMs: r1(b.arrivedAt - opened),
        datedBackMs: r1(b.arrivedAt - b.at),
        stamped: b.stamped,
        counted: results[i],
      })),
      // The phones the decision had to think of, that could still have turned up with a press:
      // `quietMs` is the latest moment each is known not to have pressed (null: never known).
      out: others.filter((s) => waited.has(s)).map((s) => ({ ...this.linkOf(s), quietMs: s.data.net && s.data.net.quietUntil ? r1(s.data.net.quietUntil - opened) : null })),
      // And the phones it did not: their page was hidden, they are in the audience, or they could not press on this clue any more.
      idle: others
        .filter((s) => !waited.has(s))
        .map((s) => ({ ...this.linkOf(s), why: s.data.away ? "hidden" : !contestantOf(this.game.state, s.data.playerId!) ? "audience" : plan ? "could not press" : "not asked" })),
    });
  }

  /** A screen's own step-by-step record of the clue that just ended (see Trail in client/gameLink.ts). */
  detailFrom(socket: GameSocket, detail: Record<string, unknown>): boolean {
    if (!DETAIL_LOG) return false;
    // Only for a clue that was really up, and from one screen as many as clues have come up
    // since it connected (and the few it may have been keeping): a page cannot fill the log.
    // The game as a whole takes about one a screen for each clue, whoever sends them: connecting
    // again and again gets a page no further. And none that is longer than a real one can be.
    const d = (socket.data.details ??= { n: 0, base: this.showings });
    if (typeof detail.clue !== "string" || !this.recentClues.includes(detail.clue) || d.n >= this.showings - d.base + DETAIL_SPARE) return true;
    if (this.detailsDue) {
      // A share for each clue that has come up since, by the screens there are now. What is not
      // used does not add up for ever: a screen keeps the last six clues' records when the host
      // is too quick for it to send them, and that many clues' worth is the most there is.
      const share = Math.min(this.game.sockets.size, DETAIL_MAX_SCREENS) + DETAIL_GAME_SPARE;
      this.detailsLeft = Math.min(this.detailsLeft + this.detailsDue * share, DETAIL_KEPT_CLUES * share);
      this.detailsDue = 0;
    }
    if (this.detailsLeft <= 0 || JSON.stringify(detail.ev ?? null).length > DETAIL_MAX_CHARS) return true;
    this.detailsLeft--;
    d.n++;
    const { role, p, name, dev, rtt, clockErr } = this.linkOf(socket);
    // (`ev` is the log's own word for what a line is: the screen's entries go under `steps`.)
    const { ev: steps, ...rest } = detail;
    // A screen sends these in a quiet moment. Count the ones that land in a race all the same: there should be none.
    const inRace = this.game.racing;
    metrics.observe("detail.inRace", inRace ? 1 : 0);
    logDetail("clue.detail", { game: this.game.code, role, p, name, dev, serverRtt: rtt, serverClockErr: clockErr, inRace: inRace || undefined, ...rest, steps });
    return true;
  }
}
