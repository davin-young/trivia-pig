import { gameNow } from "@/shared/clock";
import type { Socket } from "socket.io";
import { GameHistory, historyLines } from "@/engine/history";
import { activePlayers, contestantOf, own, resolveDailyDoubles, type Cue } from "@/engine/reducer";
import type { GameAction, GameState, RulingFix } from "@/engine/types";
import { buildView, type Audience, type GameView } from "@/engine/views";
import { encodeInk, inkAsRefs, WIRE_INK, WIRE_PATCH } from "@/shared/inkWire";
import { applyPatch, diff, type Patch } from "@/shared/patch";
import type { BuzzDecision, DiagView, HostIntent, LinkGrade, PresenceView, ScreenPerf } from "@/shared/protocol";
export type { BuzzDecision, DiagView, ScreenPerf };
import { EARLY_GRACE_MS, decideAt, type HeldBuzz } from "./buzzQueue";
import { metrics } from "./metrics";
import { watchTokenFor } from "./watchToken";
import { sendToNext } from "./nextGame";
import { LobbyGames } from "./lobbyGames";
import type { LobbyGameKind, TapInput, TapResult } from "@/shared/minigames";
import { logEvent } from "./log";
import { serverSteps, type Slot } from "./autoHost";
import { PushAlerts } from "./push";
import type { GameManager } from "./gameManager";
import { withoutRoomCode, type GameSocket } from "./liveTypes";
import {
  ARM_GRACE_MS,
  LATE_BATCH_MS,
  LINK_CHECK_MS,
  MAX_ANSWER_ENTRIES,
  MAX_PROFILE_CHANGES,
  NO_INK,
  NOBODY_RETURN_MS,
  NOTICE_GUARD_MS,
  OPEN_DELAY_MAX_MS,
  OPEN_DELAY_MIN_MS,
  OPEN_MISSED_MS,
  RACE_AHEAD_MS,
  RACE_OPEN_MS,
  RECONNECT_GRACE_MS,
  REOPEN_LEAD_MAX_MS,
  REOPEN_LEAD_MIN_MS,
  UNKNOWN_LINK,
} from "./liveConstants";
import { RaceRecords } from "./liveDetail";
import { diagView, TimingFigures } from "./liveDiag";
import { Bots } from "./liveBots";
import { resolveIntent } from "./liveIntents";
import { inLobby, LobbyPlay, miniOn } from "./liveLobby";
import { linkGrades, presenceView } from "./livePresence";
import { GameSaver } from "./liveSave";

export { summarize, withoutRoomCode, type GameSocket, type SocketData } from "./liveTypes";
export { LATE_BATCH_MS, MAX_ANSWER_ENTRIES, MAX_PROFILE_CHANGES, NOTICE_GUARD_MS, OPEN_DELAY_MAX_MS, OPEN_DELAY_MIN_MS, RACE_AHEAD_MS, RACE_OPEN_MS, REOPEN_LEAD_MAX_MS, REOPEN_LEAD_MIN_MS } from "./liveConstants";
export { GameManager, getManager } from "./gameManager";

export class LiveGame {
  sockets = new Map<string, GameSocket>();
  playerLastSeen = new Map<string, number>();
  /** Not private: the parts of the game in other files (liveBots.ts, liveDiag.ts, liveLobby.ts, liveSave.ts) set timers too. */
  timers = new Map<string, NodeJS.Timeout>();
  /** When the game last changed (steady clock); lets a deploy wait for a quiet moment. */
  lastActivity = gameNow();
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
  // What happened in a race, in full, for reading afterwards: see liveDetail.ts.
  private records = new RaceRecords(this);

  /** The buzzers have just opened (for the first time on this clue, or again after a wrong answer). */
  private noteOpened() {
    this.records.noteOpened(this.notice);
  }

  /** Who got in has just been decided. */
  private noteDecision(batch: HeldBuzz[], results: boolean[], decidedAt: number, how?: string) {
    const plan = this.plan;
    this.plan = null;
    this.records.noteDecision(plan, batch, results, decidedAt, how);
  }

  /** A screen's own step-by-step record of the clue that just ended (see Trail in client/gameLink.ts). */
  detailFrom(socket: GameSocket, detail: Record<string, unknown>): boolean {
    return this.records.detailFrom(socket, detail);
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
    if (undone && this.history.log.find((e) => e.seq === seq)?.action.type === "clue/close") this.stayHere();
    this.afterChange([], null);
    return true;
  }

  /** Take back the host's last step. Returns what it was, in words, or null when there is nothing to undo. */
  undoLast(): string | null {
    // "Wrong", then "undo" in the same breath: the ruling has yet to take effect, and it is what the host means to take back.
    if (this.ruling) {
      const name = own(this.state.players, this.ruling.playerId)?.name;
      this.dropRuling(true);
      return `${name ? `${name} ` : ""}wrong`;
    }
    const steps = this.history.lastSteps();
    if (!steps.length) return null;
    const type = steps[0].action.type;
    const many = type === "player/hideSignature" ? "drawings" : type === "final/showWager" ? "wagers" : "rulings";
    // Named before it goes: afterwards the points it moved are no longer in the state.
    const label = steps.length > 1 ? `${steps.length} ${many}` : (historyLines(this.history.log, this.state).find((l) => l.entry === steps[0])?.label ?? "");
    this.history.undoLast();
    // Back on a clue that had been closed: the host wants to be there, so it is not closed again by itself.
    if (type === "clue/close") this.stayHere();
    this.afterChange([], null);
    return label;
  }

  /** Change a ruling from earlier in the game to right, wrong or no points, and leave every other step as it is. */
  fixRuling(seq: number, to: RulingFix, by: string): boolean {
    const r = historyLines(this.history.log, this.state).find((l) => l.entry.seq === seq)?.ruling;
    if (!r) return false;
    return this.dispatch({ type: "ruling/fix", seq, to, contestantId: r.contestantId, clueId: r.clueId, kind: r.kind, amount: r.amount }, by).ok;
  }

  backToLobby(): boolean {
    if (!this.history.backToLobby()) return false;
    this.afterChange([], null);
    return true;
  }

  /**
   * One press of the host's that means the same step for several people. Each is its own step in
   * the log, so one of them can still be taken back; they carry one time, so "Undo" takes them
   * all back; and every screen hears of it once, with one sound.
   */
  private forEach(actions: GameAction[], by: string): number {
    const at = this.notBefore(gameNow());
    const fx: Cue[] = [];
    let last: GameAction | null = null;
    let n = 0;
    for (const action of actions) {
      const res = this.history.dispatch(action, by, at);
      if (!res.ok) continue;
      const a = action as { playerId?: unknown; contestantId?: unknown; correct?: unknown };
      logEvent("action", { game: this.code, seq: res.entry?.seq, type: action.type, by, player: a.playerId, contestant: a.contestantId, correct: a.correct });
      // One sound for the lot, not one each on top of each other.
      if (!n) fx.push(...res.fx);
      last = action;
      n++;
    }
    if (n) this.afterChange(fx, last);
    return n;
  }

  /** Reveal the wager of everyone the host has ruled on, and update their scores, in one go. */
  showAllFinalWagers(by: string): number {
    const f = this.state.final;
    if (this.state.phase !== "final" || !f || f.stage !== "reveal") return 0;
    const due = f.order.filter((id) => {
      const r = own(f.revealed, id);
      return r && r.judged !== null && !r.wager;
    });
    return this.forEach(due.map((contestantId) => ({ type: "final/showWager", contestantId })), by);
  }

  /** The same ruling for several all-play answers. An answer somebody has ruled on meanwhile keeps that ruling. */
  judgeAllPlay(contestantIds: string[], correct: boolean, by: string): number {
    const ap = this.state.clue?.allPlay;
    if (!ap) return 0;
    const open = [...new Set(contestantIds)].filter((id) => own(ap.judged, id) === undefined);
    return this.forEach(open.map((contestantId) => ({ type: "allPlay/judge", contestantId, correct })), by);
  }

  /** The same ruling for several Final answers that are up and not ruled on yet. */
  judgeFinal(contestantIds: string[], correct: boolean, by: string): number {
    const f = this.state.final;
    if (!f) return 0;
    const open = [...new Set(contestantIds)].filter((id) => own(f.revealed, id)?.judged === null);
    return this.forEach(open.map((contestantId) => ({ type: "final/judge", contestantId, correct })), by);
  }

  /** Let the drawings the host has looked at onto the big screen. */
  approveDrawings(playerIds: string[], by: string): number {
    const hidden = [...new Set(playerIds)].filter((id) => own(this.state.players, id)?.signatureHidden);
    return this.forEach(hidden.map((playerId) => ({ type: "player/hideSignature", playerId, hidden: false })), by);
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
    this.planReturn(); // before the screens are told: the host's shows the countdown
    if (this.batching) this.batching.push(...fx);
    else {
      this.broadcast();
      for (const cue of fx) this.emitFx(cue);
    }
    if (action) this.scheduleAutomation(action);
    this.syncTimers();
    this.records.noteClue(this.state.clue?.id ?? null);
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

  /** Server-driven follow-ups: the Final closes when time's up. */
  private scheduleAutomation(action: GameAction) {
    if (action.type === "final/startTimer") this.scheduleFinalClose();
  }

  /**
   * Re-arm server-driven timers after the process restarted mid-game (the
   * timers lived in memory; the state they act on came back from the log).
   */
  restoreAutomation() {
    this.scheduleFinalClose();
    this.planReturn();
    this.syncTimers();
  }

  /** The return to the board that is counting down, and the clue the host asked to stay on instead. */
  private returning: { clueId: string; wait: number; at: number } | null = null;
  private stayOn: string | null = null;

  /**
   * Back to the board by itself once the answer is up: always after "nobody got it", and after
   * any answer when the host has set a time for it. Safe to call after every change: a countdown
   * that is running is left alone, and one that no longer fits is dropped.
   */
  private planReturn() {
    const c = this.state.clue;
    const { autoHost, autoReturnSec } = this.state.settings;
    if (this.stayOn !== c?.id) this.stayOn = null;
    let wait = 0;
    if (c && !c.practice && c.stage === "revealed" && this.stayOn !== c.id) {
      if (c.nobody) wait = NOBODY_RETURN_MS;
      // All-play answers are still being ruled on, and auto-host has a pace of its own.
      else if (!c.allPlay && !autoHost && !this.state.paused) wait = autoReturnSec * 1000;
    }
    if (!c || !wait) {
      this.returning = null;
      return this.cancel("return");
    }
    if (this.returning?.clueId === c.id && this.returning.wait === wait) return;
    const plan = (this.returning = { clueId: c.id, wait, at: gameNow() + wait });
    this.later("return", wait, () => {
      if (this.returning !== plan) return;
      this.returning = null;
      this.dispatch({ type: "clue/close" }, "system");
    });
  }

  private stayHere() {
    this.stayOn = this.state.clue?.id ?? null;
  }

  /** The host wants to talk about this answer: no going back to the board by itself. */
  stayOnClue(): boolean {
    if (!this.returning) return false;
    this.stayHere();
    this.planReturn();
    this.broadcast();
    return true;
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
      const a = e.action;
      if ((a.type === "player/join" || a.type === "player/signature" || (a.type === "player/rename" && e.by === `player:${playerId}`)) && a.playerId === playerId) n++;
    }
    return n < MAX_PROFILE_CHANGES;
  }

  /** Not private: see `timers`. */
  cancel(key: string) {
    const t = this.timers.get(key);
    if (t) clearTimeout(t);
    this.timers.delete(key);
  }

  // ------------------------------------------------------------------- bots
  //
  // See liveBots.ts.
  private bots = new Bots(this);

  addBots(count: number, by: string): number {
    return this.bots.add(count, by);
  }

  removeBots(by: string): number {
    return this.bots.remove(by);
  }

  /** Practice bots: buzz with human-ish delays, write all-play and Final answers, place wagers. */
  private driveBots() {
    this.bots.drive();
  }

  scheduleFinalClose() {
    const f = this.state.final;
    if (!f || f.stage !== "writing" || f.endsAt === null) return;
    this.later("final", Math.max(0, f.endsAt - gameNow() + 1600), () => {
      if (this.state.final?.stage === "writing") this.dispatch({ type: "final/close" }, "system");
    });
  }

  /** Not private: see `timers`. */
  later(key: string, ms: number, fn: () => void) {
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

  /** Turn a validated host intent into a fully-resolved engine action (see liveIntents.ts). */
  resolveIntent(intent: HostIntent): GameAction | null {
    return resolveIntent(this.state, this.boardId, intent);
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
      returnAt: audience === "host" ? this.returning?.at : undefined,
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
  //
  // See liveDiag.ts.
  private figures = new TimingFigures(this);

  /** A screen says how the last clue went on its side. */
  perfFrom(socket: GameSocket, perf: ScreenPerf) {
    this.figures.perfFrom(socket, perf);
  }

  /** A host opened or closed the Speed panel: the figures go out now and every two seconds while it is open. */
  setDiag(socket: GameSocket, on: boolean) {
    this.figures.setDiag(socket, on);
  }

  diagView(): DiagView {
    return diagView(this.sockets.values(), this.decisions);
  }

  /** A host opened or closed the step history: send it now, and with every change while it is open. */
  setHistory(socket: GameSocket, on: boolean) {
    if (!!socket.data.history === on) return;
    socket.data.history = on;
    if (on) this.emitState(socket);
  }

  // ------------------------------------------------------------ lobby games
  //
  // How they reach the screens: see liveLobby.ts.
  private mini = new LobbyGames();
  private lobby = new LobbyPlay(this, this.mini);
  private wasLobby = true;
  /** The lobby is on every screen: before the game starts, or during a break in the middle of it. */
  private get inLobby() {
    return inLobby(this.state);
  }
  private get miniOn() {
    return miniOn(this.state);
  }

  /** A player tapped in a lobby game. It never touches the game log. */
  miniTap(playerId: string, input: TapInput): TapResult | null {
    return this.lobby.tap(playerId, input);
  }

  /** The host picks a game, switches shuffling, restarts the round or stops it. */
  miniControl(opts: { kind?: LobbyGameKind; mix?: boolean; restart?: boolean; stop?: boolean; hide?: string }): boolean {
    return this.lobby.control(opts);
  }

  broadcastMini() {
    this.lobby.broadcast();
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

  /** The room was sent on to another game: a page still here is a leftover, not a room with people in it. */
  movedOn = false;

  /** Send everyone to the next game. Watch-link viewers get its watch token, never its room code. */
  redirectAll(newCode: string, newGameId: string) {
    this.movedOn = true;
    for (const socket of this.sockets.values()) void sendToNext(socket, this.ownerId, { id: newGameId, code: newCode });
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

  /** How many players and audience members have a phone connected right now, waiting for what comes next. */
  peopleHere(): number {
    if (this.movedOn && this.state.phase === "finished") return 0;
    return new Set([...this.sockets.values()].filter((s) => s.data.role === "player" && s.data.playerId).map((s) => s.data.playerId)).size;
  }

  presence(): PresenceView {
    return presenceView(this.state, this.sockets, this.playerLastSeen, this.saver.saveFailures >= 2);
  }

  /** Each connected phone's link, graded from the round trips the server has measured to it (see livePresence.ts). */
  private linkGrades(): Record<string, LinkGrade> {
    return linkGrades(this.sockets);
  }
  private linksSent = "";

  /**
   * Links get better and worse as a game goes on, and nothing else tells the hosts: look every
   * few seconds while a host is here, and send the presence again when a grade has changed.
   * Never while a race is on: it can wait.
   */
  private watchLinks() {
    if (this.timers.has("links") || ![...this.sockets.values()].some((s) => s.data.role === "host")) return;
    this.later("links", LINK_CHECK_MS, () => {
      if (!this.racing && JSON.stringify(this.linkGrades()) !== this.linksSent) this.broadcastPresence();
      this.watchLinks();
    });
  }

  /** A big screen reports whether it can be heard, so a host's device can play the sounds when none can. */
  setDisplaySound(socket: GameSocket, on: boolean) {
    if (socket.data.role !== "display" || socket.data.spectator || socket.data.soundOn === on) return;
    socket.data.soundOn = on;
    this.broadcastPresence();
  }

  broadcastPresence() {
    const p = this.presence();
    this.linksSent = JSON.stringify(p.links ?? {});
    this.watchLinks();
    for (const s of this.sockets.values()) if (s.data.role !== "player") (s as Socket).emit("presence", p);
  }

  // ------------------------------------------------------------- persistence
  //
  // See liveSave.ts.
  private saver = new GameSaver(this);

  get dirty() {
    return this.saver.dirty;
  }

  scheduleSave(delayMs = 300) {
    this.saver.schedule(delayMs);
  }

  /** True while the latest state has not reached the database. */
  get unsaved() {
    return this.saver.unsaved;
  }

  flush(): Promise<void> {
    return this.saver.flush();
  }

  dispose() {
    this.saver.dispose();
    if (this.buzzTimer) clearTimeout(this.buzzTimer);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}
