import { gameNow } from "@/shared/clock";
import type { Server, Socket } from "socket.io";
import type { HostRole, Prisma } from "@prisma/client";
import { nanoid } from "nanoid";
import { GameHistory } from "@/engine/history";
import { activePlayers, contestantOf, own, resolveDailyDoubles, type Cue } from "@/engine/reducer";
import { storedSettings, type GameAction, type GameState, type LogEntry, type Settings, type Setup } from "@/engine/types";
import { buildView, type Audience, type GameView } from "@/engine/views";
import { encodeInk, inkAsRefs, WIRE_INK, WIRE_PATCH } from "@/shared/inkWire";
import { applyPatch, diff, type Patch } from "@/shared/patch";
import { boardContentSchema, findClue } from "@/shared/board";
import { BOT_NAMES, TEAM_COLORS, type BuzzDecision, type DiagView, type HostIntent, type PresenceStatus, type PresenceView, type ScreenPerf } from "@/shared/protocol";
export type { BuzzDecision, DiagView, ScreenPerf };
import { computeAwards } from "@/engine/awards";
import { prisma } from "./db";
import { BUZZ_WINDOW_MS, EARLY_GRACE_MS, decideAt, type HeldBuzz, type NetStats } from "./buzzQueue";
import { metrics } from "./metrics";
import { watchTokenFor } from "./watchToken";
import { recordResults } from "./playerResults";
import { LobbyGames } from "./lobbyGames";
import type { LobbyGameKind, TapInput, TapResult } from "@/shared/minigames";
import { logDetail, logEvent } from "./log";
import { serverSteps, type Slot } from "./autoHost";
import { PushAlerts } from "./push";

export interface SocketData {
  role: "display" | "host" | "player";
  gameId: string;
  code: string;
  userId?: string;
  hostRole?: HostRole;
  playerId?: string | null;
  /** A display socket that is only watching: it is not the room's big screen. */
  spectator?: boolean;
  /** Connected with a watch token instead of the room code: never sent the room code. */
  viaWatch?: boolean;
  /** How the screen wants the state sent (WIRE_LEVEL); unset for a tab from before an update. */
  wire?: number;
  /** A host screen with the step history open: the only time the history is sent. */
  history?: boolean;
  /** A big screen that said whether its sound can be heard. Unset: it never said (a tab from before an update, or one muted on purpose). */
  soundOn?: boolean;
  /** What the server has measured about this screen's link. */
  net?: NetStats;
  /** A host screen with the Speed panel open: it is sent the timing figures while it is. */
  diag?: boolean;
  /** A phone whose page is hidden, by its own word: it cannot press, so no decision waits for it. */
  away?: boolean;
  /** The last timings this screen reported about itself. */
  perf?: ScreenPerf;
  /** "iPhone Safari", "Android Chrome": for the detailed timing records. */
  device?: string;
  /** Detailed records taken from this screen lately: how many, and since when (a limit, see detailFrom). */
  /** Detailed records this screen has sent, and how many clues had come up in the game when it connected. */
  details?: { n: number; base: number };
}

/** The view for someone who came in through a watch link: the same game, without the way in to play. */
export function withoutRoomCode(view: GameView): GameView {
  return { ...view, code: "", showJoinQr: false, settings: { ...view.settings, hideCode: true } };
}
export type GameSocket = Socket<Record<string, never>, Record<string, never>, Record<string, never>, SocketData>;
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
/** A race, for holding back what can wait: from this long before an opening that was told far ahead, to this long after it with nobody in. */
export const RACE_AHEAD_MS = 3000;
export const RACE_OPEN_MS = 15_000;
const NO_INK: ReadonlySet<number> = new Set();
/** A phone the server has no measurements of yet is waited for as long as the old fixed window. */
const UNKNOWN_LINK = { credit: BUZZ_WINDOW_MS, quietUntil: 0 };
/**
 * A wrong answer takes effect this long after the host rules, at an instant every screen is
 * told ahead: long enough for the slowest link in the room, within these bounds (see ruleWrong).
 */
/**
 * Small messages sent behind a notice of the opening, this long after it. The notice is the
 * last thing sent to a phone for a while, and a network stack learns that its last packet was
 * lost only from a timer: 200 ms and more, longer than the notice after a wrong answer gives.
 * A packet behind it shows the gap at once, and the notice is sent again in about one round
 * trip (RFC 8985). The phone does the same behind a press (GUARD_AFTER_MS in gameLink.ts).
 */
export const NOTICE_GUARD_MS = [4, 12];
export const REOPEN_LEAD_MIN_MS = 100;
export const REOPEN_LEAD_MAX_MS = 250;
/** A press this long after an opening that was called off is let go without a penalty: the phone had lit. */
const ARM_GRACE_MS = 1_500;
/** Buzzers due to open on their own this long ago missed their moment: they open now instead. */
const OPEN_MISSED_MS = 250;
/** Presses that come after someone has got in are told to the screens in batches this far apart. */
export const LATE_BATCH_MS = 120;

const RECONNECT_GRACE_MS = 20_000;
/** Name and drawing entries one player may add to a game's log (the first join counts). */
export const MAX_PROFILE_CHANGES = 20;
/** Written answers one player may add to a game's log; far more than any real game needs. */
export const MAX_ANSWER_ENTRIES = 300;
const BOT_GUESSES = ["What is... 42?", "Who is Beep Boop?", "What is electricity?", "I was told there would be no math", "What is a toaster?", "Who is my creator?"];
const NOBODY_RETURN_MS = 4_000;
/** The host's "open buzzers" takes effect after a random wait in this range, so nobody can time the press. */
export const OPEN_DELAY_MIN_MS = 300;
export const OPEN_DELAY_MAX_MS = 1_000;

/** Summary stored on the Game row for dashboards/history (full state is rebuilt from the log). */
export function summarize(s: GameState) {
  const players = s.playerOrder.map((id) => s.players[id]).filter((p) => !p.removed && !p.audience);
  return {
    phase: s.phase,
    roundIndex: s.roundIndex,
    mode: s.settings.mode,
    scores: s.scores,
    players: players.map((p) => ({ id: p.id, name: p.name, teamId: p.teamId })),
    teams: s.teams,
    // Kept here so the season leaderboard can show buzz speed without replaying every game.
    reactions: Object.fromEntries(players.filter((p) => s.reactions?.[p.id]?.buzzes).map((p) => [p.id, s.reactions![p.id]])),
    awards: s.phase === "finished" ? computeAwards(s) : [],
  };
}

export class LiveGame {
  sockets = new Map<string, GameSocket>();
  playerLastSeen = new Map<string, number>();
  private saveTimer: NodeJS.Timeout | null = null;
  private saving: Promise<void> = Promise.resolve();
  private timers = new Map<string, NodeJS.Timeout>();
  dirty = false;
  /** When the game last changed (steady clock); lets a deploy wait for a quiet moment. */
  lastActivity = gameNow();
  private saveFailures = 0;
  /** Presses waiting for the decision of who got in. */
  private held: HeldBuzz[] = [];
  private heldOrder = 0;
  /** The moment the buzzers will open, told to the screens ahead of time so they all light together. */
  private armed: { clueId: string; at: number; sent: boolean; cancelled: boolean; out?: string } | null = null;
  /** A wrong answer that takes effect at `at`, when the buzzers open again (see ruleWrong). */
  private ruling: { clueId: string; playerId: string; at: number; done: Promise<boolean>; resolve: (ok: boolean) => void } | null = null;
  /** The last opening that screens were told of and that was then called off: some may have lit for an instant. */
  private calledOff: { clueId: string; at: number } | null = null;
  /** The last few decisions, for the Speed panel. */
  private decisions: BuzzDecision[] = [];
  /** Effects of changes made together, sent once at the end. */
  private batching: Cue[] | null = null;
  /** Stands in for "last seen" for players who have not connected since this process loaded the game. */
  private loadedAt = gameNow();
  private buzzTimer: NodeJS.Timeout | null = null;
  /** Lock-screen alerts for players whose phone is away (see push.ts). */
  readonly push: PushAlerts;

  constructor(
    public readonly id: string,
    public readonly code: string,
    public readonly ownerId: string,
    public readonly boardId: string | null,
    public title: string,
    public history: GameHistory,
    private manager: GameManager,
  ) {
    this.push = new PushAlerts(code);
  }

  get state() {
    return this.history.state;
  }

  // ------------------------------------------------------------- dispatching

  dispatch(action: GameAction, by: string, at = gameNow()): { ok: boolean; fx: Cue[] } {
    const res = this.history.dispatch(action, by, at);
    // One line per step, next to the connection lines, so a game reads as a single timeline.
    // (The full actions are in the database; drawings and text stay out of the log.)
    const a = action as { playerId?: unknown; contestantId?: unknown; clueId?: unknown; correct?: unknown; delta?: unknown };
    const ids = { player: a.playerId, contestant: a.contestantId, clue: a.clueId, correct: a.correct, delta: a.delta };
    if (!res.ok) {
      // Buzzes that do nothing are logged where they arrive (with the reason); bots are noise.
      if (action.type !== "player/buzz" && !by.startsWith("player:bot_")) logEvent("action.rejected", { game: this.code, type: action.type, by, ...ids, phase: this.state.phase, stage: this.state.clue?.stage });
      return { ok: false, fx: [] };
    }
    logEvent("action", { game: this.code, seq: res.entry?.seq, type: action.type, by, ...ids });
    this.afterChange(res.fx, action);
    return { ok: true, fx: res.fx };
  }

  /**
   * A press. While the buzzers are open it is held for a moment, in case a press made earlier
   * is still on its way from a slower phone; then the earliest press wins. `at` is when the
   * press was made (from the phone's own stamp when it has one), `arrivedAt` when it got here.
   *
   * How long it is held is worked out for the phones in the room (see decideAt in buzzQueue.ts):
   * a room of quick links is decided in a few milliseconds, where it used to be 80 every time.
   */
  buzz(playerId: string, press: { arrivedAt?: number; at?: number; stamped?: boolean; clueId?: string } = {}): Promise<boolean> {
    const now = press.arrivedAt ?? gameNow();
    const c = this.state.clue;
    const by = `player:${playerId}`;
    // Pressed for a clue that is gone (the press was stuck on a bad link): not this clue's business.
    if (press.clueId && c?.id !== press.clueId) return Promise.resolve(false);
    if (!this.state.settings.fairBuzz || !c) {
      const open = c?.stage === "open";
      const ok = this.dispatch({ type: "player/buzz", playerId }, by, now).ok;
      // "Latency-fair buzzing" is off: the first press to arrive is in, and that is the whole decision.
      if (ok && open && this.state.clue?.answering === playerId) this.noteDecision([{ playerId, arrivedAt: now, at: now, stamped: false, order: 0, resolve: () => {} }], [true], gameNow(), "first to arrive");
      return Promise.resolve(ok);
    }
    const at = Math.min(now, press.at ?? now);
    const stamped = !!press.stamped;
    const lit = (o: { clueId: string; at: number } | null) => stamped && !!o && o.clueId === c.id && at >= o.at - EARLY_GRACE_MS && at <= o.at + ARM_GRACE_MS;
    if (c.stage === "reading") {
      // This phone lit at the agreed moment and the opening is a hair away: the press waits for it.
      if (this.armed && !this.armed.cancelled && lit(this.armed)) return this.hold(playerId, now, Math.max(at, this.armed.at), stamped);
      // The host called it off (or put it at another moment) just as this phone lit: no penalty.
      if (lit(this.calledOff)) return Promise.resolve(false);
      return Promise.resolve(this.dispatch({ type: "player/buzz", playerId }, by, this.notBefore(at)).ok);
    }
    // Made before the buzzers opened, and only got here after: still too early.
    if (stamped && c.openedAt !== null && at < c.openedAt - EARLY_GRACE_MS && (c.stage === "open" || c.stage === "answering")) {
      // The buzzers are open again after a wrong answer, and this press was for the race before
      // (it was stuck on a bad link): it lost that one, and it is not early for this one.
      if (c.attempted.length) return Promise.resolve(false);
      return Promise.resolve(this.dispatch({ type: "player/buzz", playerId, early: true }, by, this.notBefore(at)).ok);
    }
    if (c.stage === "open") {
      // A press that cannot count (locked out, already had a turn, a second tap) is not worth holding anyone up for.
      const contestant = contestantOf(this.state, playerId);
      const counts =
        !!contestant &&
        (own(c.lockouts, playerId) ?? 0) <= at &&
        (this.state.settings.allowRebuzz || !c.attempted.includes(contestant)) &&
        !c.buzzes.some((b) => b.playerId === playerId) &&
        !this.held.some((b) => b.playerId === playerId);
      return counts ? this.hold(playerId, now, at, stamped) : Promise.resolve(false);
    }
    if (c.stage === "answering") {
      // A wrong answer is a hair from taking effect, and this phone lit at the agreed moment: the press waits for it.
      if (this.ruling && this.armed && !this.armed.cancelled && this.armed.clueId === c.id) {
        if (lit(this.armed)) return this.hold(playerId, now, Math.max(at, this.armed.at), stamped);
        // Pressed before the agreed moment by the server's reckoning (that phone's clock is off, or
        // not known): turned down without a penalty, so the phone is free to press again. Written
        // down as a late press it would be dropped when the ruling lands, with the phone left on "Buzzed!".
        return Promise.resolve(false);
      }
      return Promise.resolve(this.holdLate(playerId, c, at));
    }
    return Promise.resolve(this.dispatch({ type: "player/buzz", playerId }, by, this.notBefore(at)).ok);
  }

  /**
   * A press after someone has got in. It is still written down (that phone is shown how far
   * behind it was, and the host sees the order), but nobody is waiting on it: a dozen thumbs
   * landing in the same quarter second go out as one message to each screen, not a dozen.
   */
  private late: { playerId: string; clue: string; at: number }[] = [];
  private holdLate(playerId: string, c: NonNullable<GameState["clue"]>, at: number): boolean {
    const contestant = contestantOf(this.state, playerId);
    const counts =
      !!contestant &&
      !this.state.paused &&
      (own(c.lockouts, playerId) ?? 0) <= at &&
      (this.state.settings.allowRebuzz || !c.attempted.includes(contestant)) &&
      !c.buzzes.some((b) => b.playerId === playerId) &&
      !this.late.some((b) => b.playerId === playerId && b.clue === c.id);
    if (!counts) return false;
    this.late.push({ playerId, clue: c.id, at });
    if (!this.timers.has("lateBuzzes")) this.later("lateBuzzes", LATE_BATCH_MS, () => this.flushLate());
    return true;
  }

  private flushLate() {
    this.cancel("lateBuzzes");
    const batch = this.late;
    this.late = [];
    // Only while that same answer is still being given: once the buzzers are open again, an old press is not a new buzz.
    const still = (b: { clue: string }) => this.state.clue?.id === b.clue && this.state.clue.stage === "answering";
    if (!batch.some(still)) return;
    batch.sort((a, b) => a.at - b.at);
    this.together(() => {
      for (const b of batch) if (still(b)) this.dispatch({ type: "player/buzz", playerId: b.playerId }, `player:${b.playerId}`, this.notBefore(b.at));
    });
  }

  /** The log only ever moves forward in time. */
  private notBefore(at: number): number {
    return Math.max(at, this.history.log.at(-1)?.at ?? 0);
  }

  private hold(playerId: string, arrivedAt: number, at: number, stamped: boolean): Promise<boolean> {
    return new Promise((resolve) => {
      this.held.push({ playerId, arrivedAt, at, stamped, order: this.heldOrder++, resolve });
      this.settle();
    });
  }

  /** The phones that could still turn up with a press for this clue. */
  private *stillOut(leaderAt: number): Iterable<GameSocket> {
    const c = this.state.clue;
    if (!c) return;
    const holding = new Set(this.held.map((b) => b.playerId));
    for (const s of this.sockets.values()) {
      const pid = s.data.playerId;
      if (s.data.role !== "player" || !pid || holding.has(pid)) continue;
      const contestant = contestantOf(this.state, pid);
      if (!contestant || (!this.state.settings.allowRebuzz && c.attempted.includes(contestant))) continue;
      // Locked out past the leader's press: no press of theirs before it can count.
      if ((own(c.lockouts, pid) ?? 0) > leaderAt || c.buzzes.some((b) => b.playerId === pid)) continue;
      // Its page is hidden (the phone is locked, or its owner is in another app): nobody can press on it.
      if (s.data.away) continue;
      yield s;
    }
  }

  /** Decide who got in as soon as nobody can still turn up with an earlier press. Safe to call at any time. */
  private settle() {
    if (!this.held.length) return;
    const c = this.state.clue;
    // Held for an opening that is a moment away: open() comes back here.
    if (c?.stage === "reading" && this.armed && !this.armed.cancelled && this.armed.clueId === c.id) return;
    // Held for a wrong answer that is a moment from taking effect: ruleWrong comes back here.
    if (c?.stage === "answering" && this.ruling && this.armed && !this.armed.cancelled && this.armed.clueId === c.id) return;
    if (this.buzzTimer) clearTimeout(this.buzzTimer);
    this.buzzTimer = null;
    if (c?.stage !== "open") return this.flushBuzzes();
    const leaderAt = Math.max(c.openedAt ?? 0, Math.min(...this.held.map((b) => b.at)));
    // Until every phone still out has been heard from or given up on, and never longer than the host's limit.
    const firstIn = Math.max(c.openedAt ?? 0, Math.min(...this.held.map((b) => b.arrivedAt)));
    const out = [...this.stillOut(leaderAt)];
    const heardBy = decideAt(
      leaderAt,
      out.map((s) => s.data.net ?? UNKNOWN_LINK),
    );
    const limit = firstIn + this.state.settings.buzzMaxWaitMs;
    this.plan = { leaderAt, heardBy, limit, out };
    const wait = Math.min(heardBy, limit) - gameNow();
    if (wait <= 0) return this.flushBuzzes();
    this.buzzTimer = setTimeout(() => {
      this.buzzTimer = null;
      this.flushBuzzes();
    }, wait);
  }

  /** What the decision now being waited for is waiting on, and for which phones (for the detailed record). */
  private plan: { leaderAt: number; heardBy: number; limit: number; out: GameSocket[] } | null = null;

  /**
   * A buzzer race is on, or a moment from starting: from the opening being planned (the screens
   * have been told the instant) until someone is in or the buzzers are shut. Nothing that can
   * wait is done meanwhile: no log line is written (server.ts, holdLogWhile), and the screens
   * keep their detailed timing records to themselves until the clue is over.
   *
   * This is asked for every game five times a second while log lines are waiting, and one game
   * saying yes holds the log of them all: so it is never yes for long (see the two limits).
   */
  get racing(): boolean {
    const c = this.state.clue;
    if (!c || this.state.paused) return false;
    if (this.held.length > 0 || this.opening || this.ruling) return true;
    const now = gameNow();
    // Told seconds ahead (a clue that opens by itself when it has been read): only the last of them count.
    if (this.armed && !this.armed.cancelled && this.armed.at - now < RACE_AHEAD_MS) return true;
    // Buzzers left open with nobody pressing (a hard clue, a game someone walked away from) are
    // not a race for ever: what can wait has waited long enough.
    return c.stage === "open" && now - (c.openedAt ?? now) < RACE_OPEN_MS;
  }

  /** A phone that has not pressed was heard from: it may be the one the decision was waiting for. */
  heardFrom() {
    if (this.held.length) this.settle();
  }

  /** A clue is being read or its buzzers are open: the moments when timing matters. */
  get hot(): boolean {
    const c = this.state.clue;
    return !!c && !this.state.paused && (c.stage === "reading" || c.stage === "open");
  }

  /** The host pressed "open buzzers" and the random wait is running. */
  private opening: Promise<boolean> | null = null;

  /**
   * Open the buzzers a random moment after the host asks, so players react to the buzzers and
   * not to the host's hand or voice. Nothing is sent to players or the display during the wait,
   * and a press in it is an early buzz. Resolves once they are open (or the moment has passed,
   * e.g. the host closed the clue); a second press during the wait joins the first.
   */
  openBuzzers(by: string): Promise<boolean> {
    if (this.opening) return this.opening;
    const c = this.state.clue;
    // Not a moment when buzzers can open: let the engine turn it down right away.
    if (!c || c.stage !== "reading" || c.dailyDouble || c.allPlay) return Promise.resolve(this.dispatch({ type: "buzzers/unlock" }, by).ok);
    const id = c.id;
    const wasPaused = this.state.paused;
    const delay = OPEN_DELAY_MIN_MS + Math.random() * (OPEN_DELAY_MAX_MS - OPEN_DELAY_MIN_MS);
    const at = gameNow() + Math.round(delay);
    this.arm(id, at);
    this.opening = new Promise((resolve) => {
      this.later("openBuzzers", delay, () => {
        this.opening = null;
        const cur = this.state.clue;
        const still = cur?.id === id && cur.stage === "reading" && (wasPaused || !this.state.paused);
        if (!still) this.disarm();
        resolve(still ? this.open(by, at) : true);
      });
    });
    return this.opening;
  }

  /**
   * Open the buzzers as of `at`, the moment that was planned (the timer that brings us here
   * runs a few milliseconds late, and the screens lit at the planned moment, not at this one).
   */
  private open(by: string, at: number): boolean {
    metrics.observe("open.late", gameNow() - at);
    // From here the state itself says "open": the notice has done its work.
    const told = this.armed;
    this.armed = null;
    const ok = this.dispatch({ type: "buzzers/unlock" }, by, this.notBefore(at)).ok;
    if (!ok && told) {
      this.armed = told;
      this.disarm();
    }
    // Presses made in the instant between the planned moment and now were waiting for this.
    this.settle();
    return ok;
  }

  /**
   * Tell every screen when the buzzers will open, ahead of time, so they all light at that
   * instant on their own clocks. Before, each lit when its message landed: a phone on a slow
   * link saw "BUZZ!" a quarter of a second after one on a fast link, and the host's screen
   * could trail them both.
   *
   * The notice goes out the moment the opening is planned, the whole wait ahead. The more
   * notice a phone has, the longer its link can stall without making it late (a notice sent
   * 60 ms ahead is late on any phone whose Wi-Fi hiccups for 100). A page shows nothing until
   * the moment, so the wait is as secret to the people in the room as it was; a page that has
   * been tampered with could use 60 ms of notice as well as a second of it (docs/BUZZER.md).
   */
  private arm(clueId: string, at: number, out?: string) {
    const cur = this.armed;
    if (cur && !cur.cancelled && cur.clueId === clueId && cur.at === at) return;
    this.disarm();
    const armed = (this.armed = { clueId, at, sent: true, cancelled: false, out });
    this.notice = { clueId, at, toldAt: gameNow() };
    metrics.observe("open.lead", at - gameNow());
    for (const s of this.sockets.values()) this.tellArmed(s);
    NOTICE_GUARD_MS.forEach((ms, i) =>
      this.later(`guard${i}`, ms, () => {
        if (this.armed !== armed || armed.cancelled) return;
        for (const s of this.sockets.values()) if ((s.data.wire ?? 1) >= WIRE_PATCH) (s as Socket).emit("g");
      }),
    );
  }

  /** The last opening the screens were told of ahead, and when they were told (for the detailed record). */
  private notice: { clueId: string; at: number; toldAt: number } | null = null;
  /** The last few clues that were up (a screen's record is taken for these only), the one up now, and how many have come up. */
  private recentClues: string[] = [];
  private clueUp: string | null = null;
  private showings = 0;
  /** How many more detailed records the game takes from its screens for now, and for how many clues its share is still to be added. */
  private detailsLeft = 0;
  private detailsDue = 0;

  /** The opening that is planned, to one screen (every screen when it is planned; a screen that connects meanwhile). */
  private tellArmed(s: GameSocket) {
    const a = this.armed;
    if (a && !a.cancelled && a.at > gameNow() && (s.data.wire ?? 1) >= WIRE_PATCH) (s as Socket).emit("arm", a.out ? { c: a.clueId, at: a.at, out: a.out } : { c: a.clueId, at: a.at });
  }

  /**
   * Rule the answer wrong. That opens the buzzers again, and the phones race again. If the
   * ruling took effect at once, each phone would light when the news reached it: the one on
   * the quickest link first, by as much as its link is quicker, and it would win the second
   * race on its link and not on its thumb. So the ruling takes effect a moment from now, at an
   * instant every screen is told ahead, exactly as when the buzzers first open; until then no
   * screen shows anything of it. The host's own voice is the only cue before it, and everybody
   * in the room hears that at once.
   *
   * Resolves when the ruling has taken effect (false: it could not, or the host did something
   * else to the clue meanwhile). Pressing "wrong" twice is one ruling.
   */
  ruleWrong(action: Extract<GameAction, { type: "clue/judge" }>, by: string): Promise<boolean> {
    const c = this.state.clue;
    const playerId = action.playerId ?? c?.answering ?? null;
    const lead = this.reopenLead();
    const now = c && this.state.settings.fairBuzz && c.stage === "answering" && !!playerId && c.answering === playerId && !c.dailyDouble && !c.allPlay && !this.state.paused && lead > 0;
    if (!c || !playerId || !now) return Promise.resolve(this.dispatch(action, by).ok);
    const pending = this.ruling;
    if (pending && pending.clueId === c.id && pending.playerId === playerId) return pending.done;
    this.dropRuling();
    const at = gameNow() + lead;
    let resolve!: (ok: boolean) => void;
    const done = new Promise<boolean>((r) => (resolve = r));
    const ruling = (this.ruling = { clueId: c.id, playerId, at, done, resolve });
    this.arm(c.id, at, contestantOf(this.state, playerId) ?? undefined);
    this.later("ruling", lead, () => {
      if (this.ruling !== ruling) return;
      this.ruling = null;
      metrics.observe("open.late", gameNow() - at);
      // From here the state itself says "open": the notice has done its work.
      const told = this.armed;
      this.armed = null;
      // It is that player's answer that is wrong, whoever may be answering by now.
      const cur = this.state.clue;
      const ok = cur?.id === ruling.clueId && cur.stage === "answering" && cur.answering === playerId && this.dispatch({ ...action, playerId }, by, this.notBefore(at)).ok;
      if (!ok && told) {
        this.armed = told;
        this.disarm();
      }
      // Presses made in the instant between the planned moment and now were waiting for this.
      this.settle();
      resolve(ok);
    });
    return done;
  }

  /** How far ahead the screens are told of a reopening: 0 when no screen in the room can be told. */
  private reopenLead(): number {
    let slowest = -1;
    for (const s of this.sockets.values()) {
      if (s.data.role !== "player" || (s.data.wire ?? 1) < WIRE_PATCH || s.data.away) continue;
      slowest = Math.max(slowest, (s.data.net?.rttHigh ?? 0) / 2);
    }
    return slowest < 0 ? 0 : Math.min(REOPEN_LEAD_MAX_MS, Math.max(REOPEN_LEAD_MIN_MS, Math.ceil(slowest) + 30));
  }

  /** The wrong answer that was about to take effect will not (the host did something else to the clue). */
  private dropRuling(answer = false) {
    const r = this.ruling;
    if (!r) return;
    this.ruling = null;
    this.cancel("ruling");
    this.disarm();
    // The buzzers are open by another road (the one answering was removed, say), and a press was
    // waiting for the ruling: it is decided like any other. Not from here: a change is under way.
    if (this.held.length) this.later("heldForRuling", 0, () => this.settle());
    r.resolve(answer);
  }

  /** The opening that screens were told about is not going to happen. */
  private disarm() {
    const a = this.armed;
    if (!a || a.cancelled) return;
    a.cancelled = true;
    // A phone whose link is stalled may still light at that moment: a press made then is not held against it.
    if (a.sent) this.calledOff = { clueId: a.clueId, at: a.at };
    if (a.sent) for (const s of this.sockets.values()) if ((s.data.wire ?? 1) >= WIRE_PATCH) (s as Socket).emit("arm", { c: a.clueId, at: null });
    // Presses that were waiting for it: let them go, without a penalty.
    if (this.state.clue?.stage !== "open") {
      for (const b of this.held) b.resolve(false);
      this.held = [];
    }
  }

  private flushBuzzes() {
    if (this.buzzTimer) clearTimeout(this.buzzTimer);
    this.buzzTimer = null;
    const batch = this.held;
    this.held = [];
    if (!batch.length) return;
    const decidedAt = gameNow();
    const clue = this.state.clue?.id ?? "";
    // The host shut the buzzers again in the instant these were held: they were not early, so no penalty.
    if (this.state.clue?.stage === "reading") {
      this.plan = null;
      return batch.forEach((b) => b.resolve(false));
    }
    batch.sort((a, b) => a.at - b.at || a.order - b.order);
    // A press can't be dated before the action that opened the buzzers.
    const floor = this.history.log.at(-1)?.at ?? 0;
    const results: boolean[] = [];
    // Every press in the decision becomes one message to each screen, not one message a press.
    this.together(() => {
      for (const b of batch) results.push(this.dispatch({ type: "player/buzz", playerId: b.playerId }, `player:${b.playerId}`, Math.max(floor, b.at)).ok);
    });
    batch.forEach((b, i) => b.resolve(results[i]));
    const waitMs = decidedAt - Math.min(...batch.map((b) => b.arrivedAt));
    const decision: BuzzDecision = {
      clue,
      winner: this.state.clue?.answering ?? null,
      held: batch.length,
      waitMs,
      marginMs: batch.length > 1 ? batch[1].at - batch[0].at : null,
      stamped: batch.filter((b) => b.stamped).length,
    };
    this.decisions.push(decision);
    if (this.decisions.length > 12) this.decisions.shift();
    metrics.observe("buzz.wait", waitMs);
    metrics.observe("buzz.held", batch.length);
    for (const b of batch) metrics.observe("buzz.credit", b.arrivedAt - b.at);
    logEvent("buzz.decided", { game: this.code, ...decision, creditMs: Math.max(...batch.map((b) => b.arrivedAt - b.at)) });
    this.noteDecision(batch, results, decidedAt);
  }

  // ------------------------------------------------------------ detailed records
  //
  // What happened in a race, in full, for reading afterwards (docs/BUZZER.md, "The detailed
  // record"). Gathered as plain figures while the race is on, which costs next to nothing; put
  // into words and written only once it is over (see LogGate in log.ts).

  /** One screen's link as the server knows it. */
  private linkOf(s: GameSocket) {
    const net = s.data.net;
    const pid = s.data.playerId ?? undefined;
    const b = net?.beats;
    return {
      role: s.data.role,
      p: pid,
      name: pid ? own(this.state.players, pid)?.name : undefined,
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
  private noteOpened() {
    const c = this.state.clue;
    if (!c || c.stage !== "open" || c.openedAt === null || c.openedAt === this.openNoted) return;
    this.openNoted = c.openedAt;
    // (The step that opens them can be dated a millisecond or two off the instant the screens were told.)
    const n = this.notice && this.notice.clueId === c.id && Math.abs(this.notice.at - c.openedAt) <= 50 ? this.notice : null;
    const now = gameNow();
    for (const s of this.sockets.values()) s.data.net?.resetBeats();
    if (!DETAIL_LOG) return;
    logDetail("buzz.open", {
      game: this.code,
      clue: c.id,
      race: c.attempted.length + 1,
      openedAt: c.openedAt,
      // How far ahead the screens were told the instant (null: they were not, and each lit when the news reached it).
      noticeMs: n ? n.at - n.toldAt : null,
      // How long after the instant the server's own step ran.
      lateMs: r1(now - c.openedAt),
      loopLagMs: metrics.recentMax("loop.lag", 3),
      screens: [...this.sockets.values()].map((s) => this.linkOf(s)),
    });
  }

  /** Who got in has just been decided. */
  private noteDecision(batch: HeldBuzz[], results: boolean[], decidedAt: number, how?: string) {
    const c = this.state.clue;
    const opened = c?.openedAt ?? 0;
    const plan = this.plan;
    this.plan = null;
    if (!DETAIL_LOG) return;
    const pressed = new Set(batch.map((b) => b.playerId));
    const waited = new Set(plan?.out);
    const others = [...this.sockets.values()].filter((s) => s.data.role === "player" && !!s.data.playerId && !pressed.has(s.data.playerId));
    const link = (pid: string) => {
      for (const s of this.sockets.values()) if (s.data.playerId === pid && s.data.role === "player") return this.linkOf(s);
      return undefined;
    };
    logDetail("buzz.detail", {
      game: this.code,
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
      limitMs: this.state.settings.buzzMaxWaitMs,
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
        .map((s) => ({ ...this.linkOf(s), why: s.data.away ? "hidden" : !contestantOf(this.state, s.data.playerId!) ? "audience" : plan ? "could not press" : "not asked" })),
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
      const share = Math.min(this.sockets.size, DETAIL_MAX_SCREENS) + DETAIL_GAME_SPARE;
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
    const inRace = this.racing;
    metrics.observe("detail.inRace", inRace ? 1 : 0);
    logDetail("clue.detail", { game: this.code, role, p, name, dev, serverRtt: rtt, serverClockErr: clockErr, inRace: inRace || undefined, ...rest, steps });
    return true;
  }

  /** Make several changes and tell the screens once, at the end. */
  private together(fn: () => void) {
    if (this.batching) return fn();
    const fx: Cue[] = (this.batching = []);
    try {
      fn();
    } finally {
      this.batching = null;
      this.broadcast();
      for (const cue of fx) this.emitFx(cue);
    }
  }

  setUndone(seq: number, undone: boolean): boolean {
    if (!this.history.setUndone(seq, undone)) return false;
    this.afterChange([], null);
    return true;
  }

  undoLast(): boolean {
    // "Wrong", then "undo" in the same breath: the ruling has yet to take effect, and it is what the host means to take back.
    if (this.ruling) {
      this.dropRuling(true);
      return true;
    }
    if (!this.history.undoLast()) return false;
    this.afterChange([], null);
    return true;
  }

  backToLobby(): boolean {
    if (!this.history.backToLobby()) return false;
    this.afterChange([], null);
    return true;
  }

  /**
   * Reveal the wager of everyone the host has ruled on, and update their scores, in one go.
   * Each is its own step in the log, so one ruling can still be taken back on its own.
   */
  showAllFinalWagers(by: string): number {
    const f = this.state.final;
    if (this.state.phase !== "final" || !f || f.stage !== "reveal") return 0;
    const fx: Cue[] = [];
    let last: GameAction | null = null;
    let n = 0;
    for (const id of [...f.order]) {
      const r = own(f.revealed, id);
      if (!r || r.judged === null || r.wager) continue;
      const action: GameAction = { type: "final/showWager", contestantId: id };
      const res = this.history.dispatch(action, by);
      if (!res.ok) continue;
      logEvent("action", { game: this.code, seq: res.entry?.seq, type: action.type, by, contestant: id });
      // One sound for the lot, not one each on top of each other.
      if (!n) fx.push(...res.fx);
      last = action;
      n++;
    }
    if (n) this.afterChange(fx, last);
    return n;
  }

  undoFinalRuling(contestantId: string): boolean {
    if (!this.history.undoFinalRuling(contestantId)) return false;
    logEvent("final.undoRuling", { game: this.code, contestant: contestantId });
    this.afterChange([], null);
    return true;
  }

  private afterChange(fx: Cue[], action: GameAction | null) {
    this.lastActivity = gameNow();
    this.scheduleSave();
    if (this.batching) this.batching.push(...fx);
    else {
      this.broadcast();
      for (const cue of fx) this.emitFx(cue);
    }
    if (action) this.scheduleAutomation(action);
    this.syncTimers();
    const up = this.state.clue?.id ?? null;
    if (up !== this.clueUp) {
      this.clueUp = up;
      if (up) {
        this.showings++;
        if (this.recentClues.push(up) > RECENT_CLUES) this.recentClues.shift();
        this.detailsDue++;
      }
    }
    this.noteOpened();
    if (action?.type === "player/kick" || action?.type === "player/ban") {
      this.kickSockets(action.playerId, action.type);
      this.mini.drop(action.playerId);
    }
    // Lobby games follow the lobby (and a mid-game break): tell everyone when it opens, closes, or the host switches them on or off.
    const lobbyNow = this.inLobby;
    if (lobbyNow !== this.wasLobby || action?.type === "settings/update") {
      if (!lobbyNow) this.mini.stop();
      this.wasLobby = lobbyNow;
      this.broadcastMini();
    }
    if (action?.type === "settings/update" && !this.state.settings.spectators) this.dropSpectators();
    this.push.notify(this.state, new Set([...this.sockets.values()].map((s) => s.data.playerId)));
  }

  /** Server-driven follow-ups: "nobody got it" returns to the board; Final closes when time's up. */
  private scheduleAutomation(action: GameAction) {
    if (action.type === "clue/nobody") {
      const clueId = this.state.clue?.id;
      this.later("nobody", NOBODY_RETURN_MS, () => {
        if (this.state.clue?.id === clueId && this.state.clue?.nobody) this.dispatch({ type: "clue/close" }, "system");
      });
    }
    if (action.type === "final/startTimer") this.scheduleFinalClose();
  }

  /**
   * Re-arm server-driven timers after the process restarted mid-game (the
   * timers lived in memory; the state they act on came back from the log).
   */
  restoreAutomation() {
    this.scheduleFinalClose();
    this.syncTimers();
    const c = this.state.clue;
    if (c?.nobody) {
      const clueId = c.id;
      this.later("nobody", NOBODY_RETURN_MS, () => {
        if (this.state.clue?.id === clueId && this.state.clue?.nobody) this.dispatch({ type: "clue/close" }, "system");
      });
    }
  }

  /**
   * Arm timers that follow from the current state (safe to call after every
   * change, undo, or restart; each callback re-checks the state when it fires).
   */
  private syncTimers() {
    const c = this.state.clue;
    // A wrong answer on its way stands only while that player is still the one answering that clue.
    const r = this.ruling;
    if (r && !(c && c.id === r.clueId && c.stage === "answering" && c.answering === r.playerId)) this.dropRuling();
    if (c && c.stage === "reading" && c.autoUnlockAt && !c.allPlay && !c.dailyDouble && !this.state.paused) {
      const id = c.id;
      // Long past (the server was down at that moment): they open now, and reaction times count from now.
      const at = gameNow() - c.autoUnlockAt > OPEN_MISSED_MS ? gameNow() : c.autoUnlockAt;
      if (!this.opening) this.arm(id, at);
      this.later("autoUnlock", Math.max(0, at - gameNow()), () => {
        const cur = this.state.clue;
        if (this.opening) return; // the host just pressed "open": their random wait decides
        if (cur?.id === id && cur.stage === "reading" && cur.autoUnlockAt && !this.state.paused) this.open("system", at);
      });
    } else {
      this.cancel("autoUnlock");
      // An opening the screens were told about that is no longer coming (paused, closed).
      if (!this.opening && !this.ruling) this.disarm();
    }
    if (c?.allPlay?.stage === "writing") {
      const id = c.id;
      this.later("allPlay", Math.max(0, c.allPlay.endsAt - gameNow() + 1600), () => {
        if (this.state.clue?.id === id && this.state.clue.allPlay?.stage === "writing") this.dispatch({ type: "allPlay/close" }, "system");
      });
    } else this.cancel("allPlay");
    const startingAt = this.state.phase === "lobby" ? this.state.startingAt : null;
    if (startingAt) {
      this.later("start", Math.max(0, startingAt - gameNow()), () => {
        if (this.state.phase === "lobby" && this.state.startingAt === startingAt) this.startNow("system");
      });
    } else this.cancel("start");
    this.driveSteps();
    this.driveBots();
  }

  // ----------------------------------------------- steal, vote and auto-host

  /** The situation each slot's timer was armed for, so unrelated changes don't restart it. */
  private stepKeys: Partial<Record<Slot, string>> = {};

  private onlinePlayers(): Set<string> {
    return new Set([...this.sockets.values()].filter((s) => s.data.role === "player" && s.data.playerId).map((s) => s.data.playerId!));
  }

  private driveSteps() {
    const steps = serverSteps(this.state, this.onlinePlayers(), gameNow());
    for (const slot of ["steal", "vote", "auto"] as const) {
      const step = steps[slot];
      const timer = `step:${slot}`;
      if (!step) {
        delete this.stepKeys[slot];
        this.cancel(timer);
        continue;
      }
      if (this.stepKeys[slot] === step.key) continue;
      this.stepKeys[slot] = step.key;
      this.later(timer, step.delayMs, () => {
        delete this.stepKeys[slot];
        const now = serverSteps(this.state, this.onlinePlayers(), gameNow())[slot];
        if (now?.key === step.key) this.dispatch(now.action(), "system");
        else this.syncTimers();
      });
    }
  }

  // ------------------------------------------------------------------ start

  private startNow(by: string): boolean {
    return this.dispatch({ type: "game/start", dailyDoubles: resolveDailyDoubles(this.state.board, this.state.settings) }, by).ok;
  }

  /**
   * Start the game: with the countdown setting on, the first request starts the
   * countdown and a second one (or `now`) skips it.
   */
  requestStart(by: string, now: boolean): boolean {
    const s = this.state;
    if (s.phase !== "lobby") return false;
    const sec = s.settings.startCountdownSec;
    if (sec > 0 && !s.startingAt && !now) return this.dispatch({ type: "game/countdown", endsAt: gameNow() + sec * 1000 }, by).ok;
    return this.startNow(by);
  }

  /**
   * Seats whose phone has been gone for longer than the reconnect grace (for "that's me" on
   * the join screen). A seat that only just dropped is still its owner's to come back to.
   */
  emptySeats(now = gameNow()): { id: string; name: string }[] {
    const online = new Set([...this.sockets.values()].map((s) => s.data.playerId).filter(Boolean));
    return activePlayers(this.state)
      .filter((p) => !p.bot && !online.has(p.id) && now - (this.playerLastSeen.get(p.id) ?? this.loadedAt) >= RECONNECT_GRACE_MS)
      .map((p) => ({ id: p.id, name: p.name }));
  }

  /** False once a player has used up their name and drawing changes, so one phone cannot grow the log without end. */
  canChangeProfile(playerId: string): boolean {
    let n = 0;
    for (const e of this.history.log) {
      if ((e.action.type === "player/join" || e.action.type === "player/signature") && e.action.playerId === playerId) n++;
    }
    return n < MAX_PROFILE_CHANGES;
  }

  private cancel(key: string) {
    const t = this.timers.get(key);
    if (t) clearTimeout(t);
    this.timers.delete(key);
  }

  // ------------------------------------------------------------------- bots

  /** Things each bot has already decided to do, so a state change never double-books them. */
  private botPlans = new Set<string>();

  private bots() {
    return activePlayers(this.state).filter((p) => p.bot);
  }

  addBots(count: number, by: string): number {
    let added = 0;
    const taken = new Set(activePlayers(this.state).map((p) => p.name));
    for (let i = 0; i < count; i++) {
      const name = BOT_NAMES.find((n) => !taken.has(n)) ?? `Bot ${nanoid(3)}`;
      taken.add(name);
      const playerId = `bot_${nanoid(8)}`;
      if (this.dispatch({ type: "player/join", playerId, name, signature: null, bot: true }, by).ok) added++;
    }
    return added;
  }

  removeBots(by: string): number {
    let n = 0;
    for (const b of this.bots()) if (this.dispatch({ type: "player/kick", playerId: b.id }, by).ok) n++;
    return n;
  }

  /** Practice bots: buzz with human-ish delays, write all-play and Final answers, place wagers. */
  private driveBots() {
    const s = this.state;
    const bots = this.bots();
    if (!bots.length || s.paused) return;
    const plan = (key: string, minMs: number, maxMs: number, fn: () => void) => {
      if (this.botPlans.has(key)) return;
      this.botPlans.add(key);
      if (this.botPlans.size > 5000) this.botPlans.clear();
      this.later(`bot:${key}`, minMs + Math.random() * (maxMs - minMs), fn);
    };
    const c = s.clue;
    if (c && !c.dailyDouble && !c.allPlay && c.stage === "open") {
      for (const b of bots) {
        // Each bot decides once per opening of the buzzers; about 2 in 3 go for it.
        plan(`buzz:${c.id}:${c.attempted.length}:${b.id}`, 450, 3200, () => {
          const cur = this.state.clue;
          if (cur?.id === c.id && cur.stage === "open" && Math.random() < 0.67) void this.buzz(b.id);
        });
      }
    }
    if (c?.allPlay?.stage === "writing") {
      for (const b of bots) {
        plan(`allplay:${c.id}:${b.id}`, 2000, Math.max(2500, Math.min(9000, c.allPlay.endsAt - gameNow() - 500)), () => {
          this.dispatch({ type: "player/allPlayAnswer", playerId: b.id, drawing: null, typed: BOT_GUESSES[Math.floor(Math.random() * BOT_GUESSES.length)] }, `player:${b.id}`);
        });
      }
    }
    const f = s.final;
    if (f && ["category", "clue", "writing"].includes(f.stage)) {
      for (const b of bots) {
        const cid = s.settings.mode === "team" ? b.teamId : b.id;
        if (!cid || !f.eligible.includes(cid)) continue;
        if (f.wagers[cid] === undefined && s.settings.mode !== "team") {
          plan(`wager:${b.id}`, 1500, 5000, () => {
            const max = Math.max(0, this.state.scores[cid] ?? 0);
            this.dispatch({ type: "player/finalWager", playerId: b.id, amount: Math.round((Math.random() * max) / 50) * 50 }, `player:${b.id}`);
          });
        }
        if (f.stage === "writing" && s.settings.mode !== "team") {
          plan(`final:${b.id}`, 3000, 9000, () => {
            this.dispatch({ type: "player/finalAnswer", playerId: b.id, drawing: null, typed: BOT_GUESSES[Math.floor(Math.random() * BOT_GUESSES.length)] }, `player:${b.id}`);
          });
        }
      }
    }
  }

  scheduleFinalClose() {
    const f = this.state.final;
    if (!f || f.stage !== "writing" || f.endsAt === null) return;
    this.later("final", Math.max(0, f.endsAt - gameNow() + 1600), () => {
      if (this.state.final?.stage === "writing") this.dispatch({ type: "final/close" }, "system");
    });
  }

  private later(key: string, ms: number, fn: () => void) {
    const prev = this.timers.get(key);
    if (prev) clearTimeout(prev);
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        fn();
      }, ms),
    );
  }

  /** Turn a validated host intent into a fully-resolved engine action. */
  resolveIntent(intent: HostIntent): GameAction | null {
    const s = this.state;
    switch (intent.type) {
      case "team/create":
        return {
          type: "team/create",
          teamId: `t_${nanoid(8)}`,
          name: intent.name,
          color: intent.color ?? TEAM_COLORS[s.teams.length % TEAM_COLORS.length],
        };
      case "team/autoBalance": {
        if (!s.teams.length) return null;
        const players = activePlayers(s).map((p) => p.id);
        for (let i = players.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [players[i], players[j]] = [players[j], players[i]];
        }
        const assignments: Record<string, string> = {};
        players.forEach((pid, i) => (assignments[pid] = s.teams[i % s.teams.length].id));
        return { type: "team/autoBalance", assignments };
      }
      case "game/start":
        return { type: "game/start", dailyDoubles: resolveDailyDoubles(s.board, s.settings) };
      case "game/cancelStart":
        return { type: "game/countdownCancel" };
      case "clue/edit": {
        const { saveToBoard, ...rest } = intent;
        if (saveToBoard) void this.saveClueEditToBoard(rest.clueId, rest.text, rest.answer);
        return rest;
      }
      case "final/edit": {
        const { saveToBoard, ...rest } = intent;
        if (saveToBoard) void this.saveFinalEditToBoard(rest);
        return rest;
      }
      case "settings/update":
        return { type: "settings/update", settings: intent.settings as Partial<Settings> };
      default:
        return intent as GameAction;
    }
  }

  private async saveClueEditToBoard(clueId: string, text?: string, answer?: string) {
    if (!this.boardId) return;
    const board = await prisma.board.findUnique({ where: { id: this.boardId } });
    const parsed = board && boardContentSchema.safeParse(board.content);
    if (!parsed || !parsed.success) return;
    const found = findClue(parsed.data, clueId);
    if (!found) return;
    if (text !== undefined) found.clue.text = text;
    if (answer !== undefined) found.clue.answer = answer;
    await prisma.board.update({ where: { id: this.boardId }, data: { content: parsed.data as Prisma.InputJsonValue, rev: { increment: 1 } } });
  }

  private async saveFinalEditToBoard(edit: { category?: string; text?: string; answer?: string }) {
    if (!this.boardId) return;
    const board = await prisma.board.findUnique({ where: { id: this.boardId } });
    const parsed = board && boardContentSchema.safeParse(board.content);
    if (!parsed || !parsed.success || !parsed.data.final) return;
    Object.assign(parsed.data.final, Object.fromEntries(Object.entries(edit).filter(([, v]) => v !== undefined)));
    await prisma.board.update({ where: { id: this.boardId }, data: { content: parsed.data as Prisma.InputJsonValue, rev: { increment: 1 } } });
  }

  // ------------------------------------------------------------ broadcasting

  viewFor(audience: Audience, playerId?: string, withHistory = true): GameView {
    return buildView(this.state, {
      audience,
      code: this.code,
      gameId: this.id,
      title: this.title,
      playerId,
      log: audience === "host" && withHistory ? this.history.log : undefined,
      watchToken: audience === "host" ? watchTokenFor(this.id) : undefined,
    });
  }

  /** Per screen: the drawings in the last state it was sent (see inkWire.ts). */
  private inkHad = new WeakMap<GameSocket, Set<number>>();
  /** Per screen that takes patches: the state it has now, and how many patches it has been sent since it got one whole. */
  private sentTo = new WeakMap<GameSocket, { n: number; view: GameView }>();

  /**
   * Send one screen the state. Every screen has to hear a change at the same moment, so the
   * host's and the big screen's messages are kept as small as a phone's: handwriting goes whole
   * only the first time, and the step history only while a host has it open.
   */
  private emitState(socket: GameSocket, cache?: Map<string, GameView>) {
    const d = socket.data;
    const lean = (d.wire ?? 1) >= WIRE_INK;
    const withHistory = d.role === "host" && (!lean || !!d.history);
    const key = `${d.role === "player" ? `p:${d.playerId ?? ""}` : d.role}${d.viaWatch ? ":w" : ""}${withHistory ? ":h" : ""}`;
    let view = cache?.get(key);
    if (!view) {
      view = this.viewFor(d.role, d.playerId ?? undefined, withHistory);
      if (d.viaWatch) view = withoutRoomCode(view);
      cache?.set(key, view);
    }
    let wholeInk = 0;
    if (lean) {
      const sent = encodeInk(view, this.inkHad.get(socket) ?? NO_INK);
      this.inkHad.set(socket, sent.has);
      wholeInk = sent.whole;
      view = sent.view;
    }
    if ((d.wire ?? 1) >= WIRE_PATCH) {
      // What this screen holds is kept as a copy of our own, in the form it has after the trip
      // (plain JSON, every drawing a number). A view shares objects with the live game, which
      // changes in place: compared with an old view, a new buzz would look like no change at all.
      const asHeld = (v: GameView) => (wholeInk ? inkAsRefs(v) : v);
      const last = this.sentTo.get(socket);
      if (last) {
        // Only what changed (shared/patch.ts). The time of sending is not a change: these screens read the clock on their own.
        const patch = diff(last.view, { ...view, serverNow: last.view.serverNow });
        if (!patch) return;
        last.view = asHeld(applyPatch(last.view, JSON.parse(JSON.stringify(patch)) as Patch));
        (socket as Socket).emit("d", ++last.n, patch);
        return;
      }
      this.sentTo.set(socket, { n: 0, view: asHeld(JSON.parse(JSON.stringify(view)) as GameView) });
    }
    (socket as Socket).emit("state", view);
  }

  broadcast() {
    const done = metrics.timer("broadcast");
    const cache = new Map<string, GameView>();
    // Phones first: who presses when is decided by what the phones show.
    for (const socket of this.sockets.values()) if (socket.data.role === "player") this.emitState(socket, cache);
    for (const socket of this.sockets.values()) if (socket.data.role !== "player") this.emitState(socket, cache);
    done();
  }

  /** The state for a screen that has just connected, or lost its place: everything whole. */
  sendState(socket: GameSocket) {
    this.inkHad.delete(socket);
    this.sentTo.delete(socket);
    this.emitState(socket);
    if (this.miniOn) (socket as Socket).emit("mini", this.mini.view(gameNow(), socket.data.role !== "player", socket.data.playerId ?? null));
  }

  // ------------------------------------------------------------ timing figures

  /** A screen says how the last clue went on its side. */
  perfFrom(socket: GameSocket, perf: ScreenPerf) {
    socket.data.perf = perf;
    const role = socket.data.role;
    if (perf.openLag !== undefined) metrics.observe(`client.${role}.openLag`, perf.openLag);
    if (perf.clockErr !== undefined) metrics.observe(`client.${role}.clockErr`, perf.clockErr);
    for (const key of ["ack", "result", "paint", "input"] as const) if (perf[key] !== undefined) metrics.observe(`client.${role}.${key}`, perf[key]!);
    this.perfSeen.push({ role, ...perf });
    // One line for the clue in the event log, once every screen has had its say.
    if (!this.timers.has("perfLog"))
      this.later("perfLog", 1500, () => {
        const seen = this.perfSeen;
        this.perfSeen = [];
        const of = (key: "openLag" | "ack" | "result" | "paint", role?: string) => seen.filter((p) => (!role || p.role === role) && p[key] !== undefined).map((p) => p[key]!).sort((a, b) => a - b);
        const mid = (a: number[]) => (a.length ? a[Math.floor(a.length / 2)] : undefined);
        const lags = of("openLag", "player");
        logEvent("clue.timing", {
          game: this.code,
          screens: seen.length,
          armed: seen.filter((p) => p.armed).length,
          phoneOpenLagMid: mid(lags),
          phoneOpenLagMax: lags.at(-1),
          hostOpenLag: mid(of("openLag", "host")),
          displayOpenLag: mid(of("openLag", "display")),
          ackMid: mid(of("ack")),
          resultMid: mid(of("result")),
          paintMid: mid(of("paint")),
        });
      });
  }
  private perfSeen: (ScreenPerf & { role: string })[] = [];

  /** A host opened or closed the Speed panel: the figures go out now and every two seconds while it is open. */
  setDiag(socket: GameSocket, on: boolean) {
    socket.data.diag = on;
    if (on) this.sendDiag();
  }

  private sendDiag() {
    const watching = [...this.sockets.values()].filter((s) => s.data.role === "host" && s.data.diag);
    if (!watching.length) return this.cancel("diag");
    const view = this.diagView();
    for (const s of watching) (s as Socket).emit("diag", view);
    this.later("diag", 2000, () => this.sendDiag());
  }

  diagView(): DiagView {
    const brief = (name: string) => {
      const s = metrics.get(name);
      return s ? { p50: s.p50, p90: s.p90, max: s.max } : null;
    };
    const wire: DiagView["wire"] = {};
    for (const [name, s] of Object.entries(metrics.snapshot("wire.out."))) wire[name.slice("wire.out.".length)] = { n: s.n, mean: s.mean, max: s.max, sum: s.sum };
    return {
      screens: [...this.sockets.values()].map((s) => {
        const net = s.data.net;
        return {
          role: s.data.role,
          playerId: s.data.playerId ?? undefined,
          wire: s.data.wire ?? 1,
          rtt: Math.round(net?.rtt.value ?? 0),
          rttHigh: Math.round(net?.rttHigh ?? 0),
          clockErr: net?.synced ? Math.round(net.clock.error * 10) / 10 : null,
          credit: net?.credit ?? BUZZ_WINDOW_MS,
          away: s.data.away || undefined,
          perf: s.data.perf ?? null,
        };
      }),
      decisions: this.decisions,
      wire,
      broadcastMs: brief("broadcast"),
      waitMs: brief("buzz.wait"),
      // The worst of the last five minutes: one stall long ago is not this game's news.
      loopMs: metrics.get("loop.lag") ? { ...brief("loop.lag")!, max: metrics.recentMax("loop.lag", 150) } : null,
    };
  }

  /** A host opened or closed the step history: send it now, and with every change while it is open. */
  setHistory(socket: GameSocket, on: boolean) {
    if (!!socket.data.history === on) return;
    socket.data.history = on;
    if (on) this.emitState(socket);
  }

  // ------------------------------------------------------------ lobby games
  private mini = new LobbyGames();
  private wasLobby = true;
  private miniSentAt = 0;
  /** The lobby is on every screen: before the game starts, or during a break in the middle of it. */
  private get inLobby() {
    return this.state.phase === "lobby" || this.state.onBreak;
  }
  private get miniOn() {
    return this.inLobby && this.state.settings.lobbyGame;
  }

  /** Everyone in the lobby with their phone connected plays the lobby games. */
  private miniRoster() {
    const online = new Set([...this.sockets.values()].filter((s) => s.data.role === "player").map((s) => s.data.playerId));
    const here = Object.values(this.state.players).filter((p) => !p.removed && !p.audience);
    this.mini.headcount = here.length;
    this.mini.roster = here.filter((p) => online.has(p.id)).map((p) => p.id);
  }

  /** A player tapped in a lobby game. It never touches the game log. */
  miniTap(playerId: string, input: TapInput): TapResult | null {
    if (!this.miniOn) return null;
    this.miniRoster();
    const before = this.mini.view(gameNow()).round?.phase;
    const { changed, data } = this.mini.tap(playerId, input, gameNow());
    if (!changed) return data;
    const after = this.mini.view(gameNow()).round?.phase;
    // A new phase goes out at once; progress is sent at most ~8 times a second.
    const wait = before !== after ? 0 : Math.max(0, 120 - (gameNow() - this.miniSentAt));
    if (wait === 0) this.broadcastMini();
    else if (!this.timers.has("mini")) this.later("mini", wait, () => this.broadcastMini());
    return data;
  }

  /** The host picks a game, switches shuffling, restarts the round or stops it. */
  miniControl(opts: { kind?: LobbyGameKind; mix?: boolean; restart?: boolean; stop?: boolean; hide?: string }): boolean {
    if (!this.miniOn) return false;
    this.miniRoster();
    this.mini.configure(opts);
    if (opts.hide) this.mini.hide(opts.hide, gameNow());
    if (opts.stop) this.mini.stop();
    if (opts.restart) this.mini.restart(gameNow());
    this.broadcastMini();
    return true;
  }

  broadcastMini() {
    this.cancel("mini");
    const now = gameNow();
    this.miniSentAt = now;
    const on = this.miniOn;
    const forScreens = on ? this.mini.view(now, true) : null;
    // Each phone gets its own picture: some games tell a player things nobody else may see.
    for (const socket of this.sockets.values()) {
      const mine = socket.data.role === "player";
      (socket as Socket).emit("mini", !on ? null : mine ? this.mini.view(now, false, socket.data.playerId ?? null) : forScreens);
    }
    // Come back at the next step: the countdown ending, GO, time running out, the result clearing.
    const next = on ? this.mini.tick(now) : null;
    if (next !== null) this.later("miniStep", Math.max(50, next - now + 20), () => this.broadcastMini());
    else this.cancel("miniStep");
  }

  emitFx(cue: Cue) {
    for (const socket of this.sockets.values()) {
      const d = socket.data;
      const playerCue = "playerId" in cue && d.role === "player" && d.playerId === cue.playerId;
      if (d.role === "display" || (d.role === "host" && cue.cue !== "earlyBuzz") || playerCue) (socket as Socket).emit("fx", cue);
    }
  }

  /** Ephemeral emoji reaction: shown on displays, never stored. */
  emitReaction(playerId: string, emoji: string) {
    for (const socket of this.sockets.values()) if (socket.data.role === "display") (socket as Socket).emit("fx", { cue: "react", id: emoji, playerId });
  }

  emitSound(id: string) {
    // Hosts get it too: their device plays it when no big screen is connected (see HostClient).
    for (const socket of this.sockets.values()) if (socket.data.role === "display" || socket.data.role === "host") (socket as Socket).emit("fx", { cue: "sfx", id });
  }

  private kickSockets(playerId: string, reason: string) {
    for (const socket of this.sockets.values()) {
      if (socket.data.role === "player" && socket.data.playerId === playerId) {
        (socket as Socket).emit("kicked", { reason: reason === "player/ban" ? "banned" : "kicked" });
        socket.disconnect(true);
      }
    }
  }

  /** False once a player has sent an unreasonable number of written answers (each one is logged). */
  canSubmitAnswer(playerId: string): boolean {
    let n = 0;
    for (const e of this.history.log) {
      if ((e.action.type === "player/finalAnswer" || e.action.type === "player/allPlayAnswer") && e.action.playerId === playerId) n++;
    }
    return n < MAX_ANSWER_ENTRIES;
  }

  /** Watching was switched off: the watch link and overlays stop receiving the game. */
  private dropSpectators() {
    for (const socket of this.sockets.values()) if (socket.data.role === "display" && socket.data.spectator) socket.disconnect(true);
  }

  /** Send everyone to the next game. Watch-link viewers get its watch token, never its room code. */
  redirectAll(newCode: string, newGameId: string) {
    const token = watchTokenFor(newGameId);
    for (const socket of this.sockets.values()) (socket as Socket).emit("redirect", { code: socket.data.viaWatch ? token : newCode });
  }

  // ---------------------------------------------------------------- presence

  attach(socket: GameSocket) {
    this.sockets.set(socket.id, socket);
    if (socket.data.playerId) this.playerLastSeen.delete(socket.data.playerId);
    this.sendState(socket);
    this.tellArmed(socket);
    this.broadcastPresence();
    this.driveSteps();
  }

  detach(socket: GameSocket) {
    this.sockets.delete(socket.id);
    const pid = socket.data.playerId;
    if (pid && ![...this.sockets.values()].some((s) => s.data.playerId === pid)) {
      this.playerLastSeen.set(pid, gameNow());
      this.later(`presence:${pid}`, RECONNECT_GRACE_MS + 100, () => this.broadcastPresence());
    }
    this.broadcastPresence();
    this.driveSteps();
    if (this.sockets.size === 0) this.manager.scheduleEvict(this);
  }

  /** A player socket just joined/rejoined: bind it to its player id. */
  bindPlayer(socket: GameSocket, playerId: string) {
    socket.data.playerId = playerId;
    this.playerLastSeen.delete(playerId);
    this.sendState(socket);
    this.broadcastPresence();
  }

  presence(): PresenceView {
    const now = gameNow();
    const sockets = [...this.sockets.values()];
    const screens = sockets.filter((s) => s.data.role === "display" && !s.data.spectator);
    const displays = screens.length;
    const spectators = sockets.filter((s) => s.data.role === "display" && s.data.spectator).length;
    const hostCounts = new Map<string, number>();
    for (const s of sockets) if (s.data.role === "host") hostCounts.set(s.data.hostRole ?? "HOST", (hostCounts.get(s.data.hostRole ?? "HOST") ?? 0) + 1);
    const online = new Set(sockets.filter((s) => s.data.role === "player" && s.data.playerId).map((s) => s.data.playerId!));
    const players: Record<string, PresenceStatus> = {};
    for (const id of this.state.playerOrder) {
      if (online.has(id) || this.state.players[id]?.bot) players[id] = "online";
      else {
        const last = this.playerLastSeen.get(id);
        players[id] = last && now - last < RECONNECT_GRACE_MS ? "reconnecting" : "offline";
      }
    }
    return {
      display: displays > 0 ? "online" : "offline",
      displays,
      // Silent only when every big screen has said so: one that never said is taken to be heard.
      displaySilent: displays > 0 && screens.every((s) => s.data.soundOn === false),
      spectators,
      hosts: [...hostCounts].map(([role, count]) => ({ role, count })),
      players,
      saveFailing: this.saveFailures >= 2,
    };
  }

  /** A big screen reports whether it can be heard, so a host's device can play the sounds when none can. */
  setDisplaySound(socket: GameSocket, on: boolean) {
    if (socket.data.role !== "display" || socket.data.spectator || socket.data.soundOn === on) return;
    socket.data.soundOn = on;
    this.broadcastPresence();
  }

  broadcastPresence() {
    const p = this.presence();
    for (const s of this.sockets.values()) if (s.data.role !== "player") (s as Socket).emit("presence", p);
  }

  // ------------------------------------------------------------- persistence

  scheduleSave(delayMs = 300) {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, delayMs);
  }

  /** True while the latest state has not reached the database. */
  get unsaved() {
    return this.dirty || this.saveFailures > 0;
  }

  flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dirty) return this.saving;
    this.dirty = false;
    const s = this.state;
    const status = s.phase === "lobby" ? "LOBBY" : s.phase === "finished" ? "FINISHED" : "ACTIVE";
    const data = {
      actions: this.history.log as unknown as Prisma.InputJsonValue,
      state: summarize(s) as unknown as Prisma.InputJsonValue,
      status,
      finishedAt: s.phase === "finished" ? new Date(s.finishedAt ?? Date.now()) : null,
    } as const;
    this.saving = this.saving
      .then(() => prisma.game.update({ where: { id: this.id }, data }))
      .then(() => {
        if (this.saveFailures) console.log(`[game ${this.code}] save recovered after ${this.saveFailures} failed attempt(s)`);
        const wasFailing = this.saveFailures >= 2;
        this.saveFailures = 0;
        if (wasFailing) this.broadcastPresence();
        this.syncResults(s);
      })
      .catch((err) => {
        // Database hiccup: keep the game running from memory and keep retrying
        // (1s, 2s, 4s ... capped at 15s) until the write lands.
        this.saveFailures++;
        console.error("[game %s] save failed (attempt %d)", this.code, this.saveFailures, err instanceof Error ? err.message : err);
        logEvent("game.saveFailed", { game: this.code, attempt: this.saveFailures, error: err instanceof Error ? err.message : String(err) });
        this.dirty = true;
        // Tell the host once it is clearly not a blip, so they are not surprised later.
        if (this.saveFailures === 2) this.broadcastPresence();
        if (!this.disposed) this.scheduleSave(Math.min(15_000, 1000 * 2 ** Math.min(this.saveFailures - 1, 4)));
      });
    return this.saving;
  }

  /** null until the first save: a game loaded after a restart may have results to take back. */
  private resultsSaved: boolean | null = null;

  /**
   * Saved players get their result when the game ends, and lose it again if the end is
   * undone. A failure here never disturbs the game: it is logged and retried on the next save.
   */
  private syncResults(s: GameState) {
    const finished = s.phase === "finished";
    if (!finished && this.resultsSaved === false) return;
    recordResults(this.id, this.title, s).then(
      () => (this.resultsSaved = finished),
      (err) => console.error("[game %s] could not save player results", this.code, err instanceof Error ? err.message : err),
    );
  }

  private disposed = false;

  dispose() {
    this.disposed = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.buzzTimer) clearTimeout(this.buzzTimer);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}

export class GameManager {
  private games = new Map<string, LiveGame>(); // by game id
  private loading = new Map<string, Promise<LiveGame | null>>();
  private evictTimers = new Map<string, NodeJS.Timeout>();
  io: Server | null = null;

  /** The newest non-finished game with this code, else the newest finished one. */
  async findByCode(code: string) {
    const c = code.toUpperCase();
    return (
      (await prisma.game.findFirst({ where: { code: c, status: { not: "FINISHED" } }, orderBy: { createdAt: "desc" } })) ??
      (await prisma.game.findFirst({ where: { code: c }, orderBy: { createdAt: "desc" } }))
    );
  }

  cached(gameId: string): LiveGame | undefined {
    return this.games.get(gameId);
  }

  async load(gameId: string): Promise<LiveGame | null> {
    const hit = this.games.get(gameId);
    if (hit) return hit;
    const pending = this.loading.get(gameId);
    if (pending) return pending;
    const p = (async () => {
      const row = await prisma.game.findUnique({ where: { id: gameId } });
      if (!row) return null;
      const setup = row.setup as unknown as Setup;
      setup.settings = storedSettings(setup.settings);
      const log = (row.actions as unknown as LogEntry[]) ?? [];
      const live = new LiveGame(row.id, row.code, row.ownerId, row.boardId, row.boardTitle, new GameHistory(setup, log), this);
      this.games.set(row.id, live);
      live.restoreAutomation();
      logEvent("game.load", { game: live.code, title: live.title, phase: live.state.phase, actions: log.length, players: activePlayers(live.state).length });
      return live;
    })().finally(() => this.loading.delete(gameId));
    this.loading.set(gameId, p);
    return p;
  }

  scheduleEvict(game: LiveGame) {
    const prev = this.evictTimers.get(game.id);
    if (prev) clearTimeout(prev);
    this.evictTimers.set(
      game.id,
      setTimeout(
        async () => {
          this.evictTimers.delete(game.id);
          if (game.sockets.size > 0) return;
          await game.flush();
          // Never drop the only copy of a game the database hasn't accepted yet.
          if (game.unsaved) return this.scheduleEvict(game);
          game.dispose();
          this.games.delete(game.id);
          logEvent("game.unload", { game: game.code, phase: game.state.phase, actions: game.history.log.length });
        },
        10 * 60_000,
      ),
    );
  }

  cancelEvict(gameId: string) {
    const t = this.evictTimers.get(gameId);
    if (t) clearTimeout(t);
    this.evictTimers.delete(gameId);
  }

  async flushAll() {
    await Promise.all([...this.games.values()].map((g) => g.flush()));
  }

  /** A buzzer race is on in some game: what can wait, waits (the event log, for one). */
  racing(): boolean {
    for (const g of this.games.values()) if (g.racing) return true;
    return false;
  }

  stats() {
    const games = [...this.games.values()];
    const live = games.filter((g) => g.state.phase !== "finished" && g.sockets.size > 0);
    return {
      games: games.length,
      sockets: games.reduce((n, g) => n + g.sockets.size, 0),
      unsaved: games.filter((g) => g.unsaved).length,
      // For deploys: devices in games that are still being played, and how long since any of
      // those games last changed (null when there is none). A finished game, or a display tab
      // left open overnight, should not hold up an update.
      playing: live.reduce((n, g) => n + g.sockets.size, 0),
      idleSec: live.length ? Math.round((gameNow() - Math.max(...live.map((g) => g.lastActivity))) / 1000) : null,
    };
  }
}

const g = globalThis as unknown as { __gameManager?: GameManager };
/** Shared between server.ts and Next route handlers (separate module graphs, same process). */
export function getManager(): GameManager {
  return (g.__gameManager ??= new GameManager());
}
