import { findClue } from "@/shared/board";
import { gameNow } from "@/shared/clock";
import { applyAction, own, replay, type Cue } from "./reducer";
import { PLAYER_ACTIONS, type ActionType, type GameAction, type GameState, type LogEntry, type RulingFix, type RulingKind, type Setup } from "./types";

/**
 * An event-sourced game: a setup plus an append-only action log.
 * State is always `replay(setup, activeLog)`, so undoing *any* step is just
 * flagging it and replaying. Undo itself is reversible (redo).
 */
export class GameHistory {
  readonly setup: Setup;
  log: LogEntry[];
  state: GameState;

  constructor(setup: Setup, log: LogEntry[] = []) {
    this.setup = setup;
    this.log = log;
    this.state = replay(setup, log);
  }

  /** The game has started but nothing has been played yet: no clue opened, no points moved. */
  get canReturnToLobby(): boolean {
    const s = this.state;
    return s.phase === "board" && s.roundIndex === 0 && !s.clue && s.scoreEvents.length === 0 && Object.keys(s.used).length === 0;
  }

  /**
   * Take a game that was started too early back to the lobby, by undoing the start. Everyone
   * who joined stays. Only while nothing has been played.
   */
  backToLobby(): boolean {
    if (!this.canReturnToLobby) return false;
    const start = this.log.findLast((e) => !e.undone && e.action.type === "game/start");
    if (!start) return false;
    // The "starting in..." countdown that led to the start goes too: left in place it has
    // already run out, and the game would start again at once.
    for (const e of this.log) {
      if (e.seq < start.seq && !e.undone && (e.action.type === "game/countdown" || e.action.type === "game/countdownCancel")) e.undone = true;
    }
    return this.setUndone(start.seq, true) && this.state.phase === "lobby" && !this.state.startingAt;
  }

  /**
   * Take back the host's Final ruling for one contestant: the ruling itself and, if the wager
   * was already shown, the points that came with it. Their answer stays on screen, ready to be
   * ruled on again. Done by undoing those steps, so the score history stays clean.
   */
  undoFinalRuling(contestantId: string): boolean {
    const s = this.state;
    const r = s.final && own(s.final.revealed, contestantId);
    if (s.phase !== "final" || !r || r.judged === null) return false;
    let changed = false;
    for (let i = this.log.length - 1; i >= 0; i--) {
      const e = this.log[i];
      if (e.undone) continue;
      const a = e.action;
      // Stop at the step that began this Final: rulings from an earlier try are not ours to touch.
      if (a.type === "final/start" || a.type === "game/start" || a.type === "round/set") break;
      if ((a.type === "final/judge" || a.type === "final/showWager") && a.contestantId === contestantId) {
        e.undone = true;
        changed = true;
      }
    }
    if (!changed) return false;
    this.rebuild();
    return true;
  }

  get nextSeq(): number {
    return (this.log.at(-1)?.seq ?? 0) + 1;
  }

  /** Apply a resolved action. Rejected actions are not recorded. */
  dispatch(action: GameAction, by: string, at: number = gameNow()): { ok: boolean; entry?: LogEntry; fx: Cue[] } {
    const entry: LogEntry = { seq: this.nextSeq, at, by, action };
    const fx: Cue[] = [];
    const ok = applyAction(this.state, entry, fx);
    if (!ok) return { ok: false, fx: [] };
    this.log.push(entry);
    return { ok: true, entry, fx };
  }

  /** Undo (or redo, with undone=false) a specific step, then rebuild state. */
  setUndone(seq: number, undone: boolean): boolean {
    const entry = this.log.find((e) => e.seq === seq);
    if (!entry || !!entry.undone === undone) return false;
    this.mark(entry, undone);
    this.rebuild();
    return true;
  }

  private mark(entry: LogEntry, undone: boolean) {
    entry.undone = undone;
    // A ruling that is taken back takes its later corrections with it.
    if (undone) for (const e of this.log) if (e.action.type === "ruling/fix" && e.action.seq === entry.seq) e.undone = true;
  }

  /**
   * What "Undo" takes back next: the newest step by a host that still stands, or all of them
   * when it was one press that made several ("mark these 12 right"). Empty: nothing to undo.
   */
  lastSteps(filter: (e: LogEntry) => boolean = undoable): LogEntry[] {
    const i = this.log.findLastIndex((e) => !e.undone && filter(e));
    if (i < 0) return [];
    const last = this.log[i];
    if (!TOGETHER.has(last.action.type)) return [last];
    const out = [last];
    for (let j = i - 1; j >= 0; j--) {
      const e = this.log[j];
      if (e.at !== last.at || e.by !== last.by || e.action.type !== last.action.type) break;
      if (!e.undone) out.push(e);
    }
    return out;
  }

  /** Undo the most recent non-undone step issued by a host (not players). */
  undoLast(filter?: (e: LogEntry) => boolean): LogEntry | null {
    const steps = this.lastSteps(filter);
    if (!steps.length) return null;
    for (const e of steps) this.mark(e, true);
    this.rebuild();
    return steps[0];
  }

  rebuild() {
    const version = this.state.version;
    this.state = replay(this.setup, this.log);
    // keep the version monotonic so clients always see a change
    this.state.version = Math.max(this.state.version, version + 1);
  }
}

/** Steps the host makes for several people with one press; they carry the same time, and are undone together. */
const TOGETHER: ReadonlySet<ActionType> = new Set(["allPlay/judge", "final/judge", "final/showWager", "player/hideSignature"]);

/**
 * Steps that "Undo" may take back: the host's and the server's, never a player's own. The people
 * and teams carried over from the last game were written down by the server too: undoing those
 * would throw somebody out of the room with no way to put them back.
 */
function undoable(e: LogEntry): boolean {
  if (e.by.startsWith("player:")) return false;
  return !(e.by === "system" && (e.action.type === "player/join" || e.action.type === "team/create"));
}

/** A ruling the host can still change after its clue is over. */
export interface Ruling {
  contestantId: string;
  clueId: string | null;
  kind: RulingKind;
  amount: number;
  /** How it stands now. */
  now: RulingFix;
}

/** One line of the host's history. */
export interface HistoryLine {
  entry: LogEntry;
  label: string;
  /** Rulings and changes of score: what a host looks for when a score is wrong. */
  points: boolean;
  ruling?: Ruling;
}

const money = (n: number) => `$${Math.abs(n).toLocaleString("en-US")}`;
const signed = (n: number) => `${n < 0 ? "\u2212" : "+"}${money(n)}`;

/**
 * The whole log as lines for the host, each ruling with its clue, its player and its points.
 * Walks the log with the clue of that moment in hand; the points come from the score events.
 */
export function historyLines(log: LogEntry[], s: GameState): HistoryLine[] {
  const events = new Map(s.scoreEvents.map((e) => [e.seq, e]));
  const nameOf = (id: string) => s.teams.find((t) => t.id === id)?.name ?? own(s.players, id)?.name ?? "contestant";
  const clueName = (id: string) => {
    const f = findClue(s.board, id);
    return f ? `${f.category.name || "Clue"} ${money(f.value)}` : "a clue";
  };
  /** The correction that stands for each corrected ruling. */
  const fixes = new Map<number, Extract<GameAction, { type: "ruling/fix" }>>();
  for (const e of log) if (!e.undone && e.action.type === "ruling/fix") fixes.set(e.action.seq, e.action);

  const out: HistoryLine[] = [];
  /** The clue that is up at this point of the log, and the last one opened even if that was undone (for the names of undone steps). */
  let clueId: string | null = null;
  let named: string | null = null;
  let opening = 0;
  /** The line of each contestant's all-play ruling on this opening of the clue, and which opening each ruling is from. */
  let allPlay = new Map<string, HistoryLine>();
  const openingOf = new Map<HistoryLine, number>();
  /** What each ruling was about, for the lines that say one was changed. */
  const about = new Map<number, string>();
  const verdict = (now: RulingFix) => (now === "none" ? "no points" : now);

  for (const entry of log) {
    const a = entry.action;
    const line: HistoryLine = { entry, label: describeAction(a, s), points: POINTS.has(a.type) };
    out.push(line);
    const e = events.get(entry.seq);
    const fix = entry.undone ? undefined : fixes.get(entry.seq);
    const standing = (ruling: Ruling) => {
      line.ruling = ruling;
      openingOf.set(line, opening);
    };
    switch (a.type) {
      case "clue/open":
      case "player/pick":
        line.label = `${a.type === "player/pick" ? `${nameOf(a.playerId)} picked` : "Opened"} ${clueName(a.clueId)}${a.type === "clue/open" && a.allPlay ? " for everyone" : ""}`;
        named = a.clueId;
        if (!entry.undone) {
          clueId = a.clueId;
          opening++;
          allPlay = new Map();
        }
        break;
      case "clue/judge": {
        const id = e?.clueId ?? named;
        const dd = fix ? fix.kind === "dd" : !!e?.kind.startsWith("dd-");
        const where = id ? `${clueName(id)}${dd ? ", Daily Double" : ""}` : "A clue";
        if (!e) {
          line.label = `${where}: ${a.playerId ? nameOf(a.playerId) : "marked"} ${a.correct ? "right" : "wrong"}`;
          break;
        }
        const now: RulingFix = fix ? fix.to : a.correct ? "right" : "wrong";
        about.set(entry.seq, `${where}: ${nameOf(e.contestantId)}`);
        line.label = `${about.get(entry.seq)} ${verdict(now)}${e.delta ? `, ${signed(e.delta)}` : ""}`;
        standing({ contestantId: e.contestantId, clueId: e.clueId, kind: dd ? "dd" : "clue", amount: fix ? fix.amount : Math.abs(e.delta), now });
        break;
      }
      case "allPlay/judge": {
        const stands = !!e || s.allPlayWrong?.[entry.seq] === a.contestantId;
        const id = e?.clueId ?? (stands ? clueId : named);
        const now: RulingFix = fix ? fix.to : a.correct ? "right" : "wrong";
        about.set(entry.seq, `${id ? clueName(id) : "All-play"}: ${nameOf(a.contestantId)}`);
        line.label = `${about.get(entry.seq)} ${verdict(now)}${e?.delta ? `, ${signed(e.delta)}` : ""}`;
        if (!stands || !id) break;
        // Ruled on twice: the second ruling already put the first one right, so only Undo is offered.
        const before = allPlay.get(a.contestantId);
        if (before) delete before.ruling;
        else standing({ contestantId: a.contestantId, clueId: id, kind: "allplay", amount: findClue(s.board, id)?.value ?? 0, now });
        allPlay.set(a.contestantId, line);
        break;
      }
      case "final/judge":
        line.label = `Final: ${nameOf(a.contestantId)} ${a.correct ? "right" : "wrong"}`;
        break;
      case "final/showWager": {
        if (!e) break;
        const now: RulingFix = e.kind === "final-correct" ? "right" : "wrong";
        about.set(entry.seq, `Final: ${nameOf(a.contestantId)}`);
        line.label = `${about.get(entry.seq)} ${now}, ${signed(e.delta)}`;
        if (e.delta) standing({ contestantId: a.contestantId, clueId: null, kind: "final", amount: Math.abs(e.delta), now });
        break;
      }
      case "dd/wager":
        line.label = `Daily Double wager ${money(a.amount)}${a.contestantId ? ` for ${nameOf(a.contestantId)}` : ""}`;
        break;
      case "ruling/fix":
        line.label = `Changed to ${verdict(a.to)}: ${about.get(a.seq) ?? nameOf(a.contestantId)}`;
        break;
    }
  }
  // While its clue is still up, a ruling is undone and made again there, with the buzzers and all.
  if (s.clue) for (const line of out) if (line.ruling && line.ruling.kind !== "final" && openingOf.get(line) === opening) delete line.ruling;
  return out;
}

/** The steps behind "Rulings and scores" in the history. */
const POINTS: ReadonlySet<ActionType> = new Set(["clue/judge", "allPlay/judge", "dd/wager", "player/ddWager", "score/adjust", "score/set", "final/judge", "final/showWager", "final/hostWager", "final/noWager", "ruling/fix"]);

/** What the host's history panel is sent: the last 300 steps, and every ruling and change of score before them. */
export function historyItems(log: LogEntry[], s: GameState) {
  const lines = historyLines(log, s);
  const from = Math.max(0, lines.length - 300);
  return lines
    .filter((l, i) => i >= from || l.points)
    .slice(-600)
    .map(({ entry: e, label, points, ruling }) => ({
      seq: e.seq,
      at: e.at,
      label,
      by: e.by,
      undone: !!e.undone,
      player: PLAYER_ACTIONS.has(e.action.type),
      ...(points ? { points } : {}),
      ...(ruling ? { ruling: { now: ruling.now, can: (ruling.kind === "final" || ruling.kind === "allplay" ? (["right", "wrong"] as const) : (["right", "wrong", "none"] as const)).filter((x) => x !== ruling.now) } } : {}),
    }));
}

/** Human-readable label for the host's history list. */
export function describeAction(a: GameAction, state: GameState): string {
  const pname = (id: string) => state.players[id]?.name || "player";
  const cname = (id: string | null | undefined) =>
    !id ? "nobody" : state.teams.find((t) => t.id === id)?.name ?? state.players[id]?.name ?? "contestant";
  switch (a.type) {
    case "player/join":
      if (a.carried?.banned) return `${a.name || "Player"} is still banned`;
      return a.audience ? `${a.name || "Someone"} joined the audience` : `${a.name || "Player"} joined`;
    case "player/signature":
      return `${pname(a.playerId)} redrew their name`;
    case "player/cheer":
      return a.contestantId ? `${pname(a.playerId)} is cheering for ${cname(a.contestantId)}` : `${pname(a.playerId)} stopped cheering`;
    case "game/countdown":
      return "Started the countdown";
    case "game/countdownCancel":
      return "Cancelled the countdown";
    case "player/buzz":
      return `${pname(a.playerId)} buzzed`;
    case "player/finalWager":
      return `${pname(a.playerId)} wagered`;
    case "player/finalAnswer":
      return `${pname(a.playerId)} submitted Final answer`;
    case "settings/update":
      return "Changed settings";
    case "lobby/lock":
      return a.locked ? "Locked lobby" : "Unlocked lobby";
    case "player/rename":
      return `Renamed player to ${a.name}`;
    case "player/resetSignature":
      return `Reset ${pname(a.playerId)}'s drawing`;
    case "player/hideSignature":
      return `${a.hidden ? "Hid" : "Showed"} ${pname(a.playerId)}'s drawing`;
    case "player/kick":
      return `Kicked ${pname(a.playerId)}`;
    case "player/ban":
      return `Banned ${pname(a.playerId)}`;
    case "player/restore":
      return `Restored ${pname(a.playerId)}`;
    case "team/create":
      return `Created team ${a.name}`;
    case "team/rename":
      return `Renamed team to ${a.name}`;
    case "team/delete":
      return `Deleted team`;
    case "team/assign":
      return `Moved ${pname(a.playerId)} to ${cname(a.teamId)}`;
    case "team/autoBalance":
      return "Auto-balanced teams";
    case "game/start":
      return "Started game";
    case "practice/start":
      return "Practice buzz";
    case "clue/open":
      return a.allPlay ? "Opened clue (all-play)" : "Opened clue";
    case "allPlay/close":
      return "Closed all-play answers";
    case "allPlay/judge":
      return `All-play: ${cname(a.contestantId)} ${a.correct ? "correct" : "incorrect"}`;
    case "player/allPlayAnswer":
      return `${pname(a.playerId)} answered`;
    case "player/pick":
      return `${pname(a.playerId)} picked a clue`;
    case "player/ddWager":
      return `${pname(a.playerId)} wagered $${a.amount.toLocaleString()} on the Daily Double`;
    case "player/vote":
      return `${pname(a.playerId)} voted ${a.correct ? "right" : "wrong"}`;
    case "buzzers/unlock":
      return "Unlocked buzzers";
    case "buzzers/lock":
      return "Locked buzzers";
    case "clue/judge":
      return `Marked ${a.correct ? "correct" : "incorrect"}${a.playerId ? ` (${pname(a.playerId)})` : ""}`;
    case "clue/reveal":
      return "Revealed answer";
    case "clue/nobody":
      return "Nobody got it";
    case "clue/close":
      return "Back to board";
    case "dd/wager":
      return `Daily Double wager ${a.amount}`;
    case "clue/skip":
      return "Skipped clue";
    case "clue/setUsed":
      return a.used ? "Marked clue used" : "Marked clue unused";
    case "clue/edit":
      return "Edited clue";
    case "final/edit":
      return "Edited Final Jeopardy";
    case "control/set":
      return `Gave control to ${cname(a.contestantId)}`;
    case "score/adjust":
      return `${a.delta > 0 ? "+" : ""}${a.delta} to ${cname(a.contestantId)}`;
    case "score/set":
      return `Set ${cname(a.contestantId)} to ${a.score}`;
    case "ruling/fix":
      return `Changed a ruling for ${cname(a.contestantId)}`;
    case "game/pause":
      return a.paused ? "Paused" : "Resumed";
    case "screen/set":
      return `Display: ${a.screen}`;
    case "announce":
      return a.text ? `Announcement: ${a.text}` : "Cleared announcement";
    case "qr/show":
      return a.show ? "Showed join QR" : "Hid join QR";
    case "timer/start":
      return `Timer ${a.seconds}s`;
    case "timer/stop":
      return "Stopped timer";
    case "round/set":
      return `Round ${a.index + 1}`;
    case "final/start":
      return "Final Jeopardy";
    case "final/showClue":
      return "Showed Final clue";
    case "final/startTimer":
      return "Started Final timer";
    case "final/close":
      return "Closed Final answers";
    case "final/reveal":
      return `Revealed ${cname(a.contestantId)}'s answer`;
    case "final/revealAll":
      return "Showed all the Final answers";
    case "final/judge":
      return `${cname(a.contestantId)}: ${a.correct ? "correct" : "incorrect"}`;
    case "final/showWager":
      return `Revealed ${cname(a.contestantId)}'s wager`;
    case "final/hostWager":
      return `Entered wager for ${cname(a.contestantId)}`;
    case "final/noWager":
      return `Marked ${cname(a.contestantId)} as no wager`;
    case "final/showAnswer":
      return a.show ? "Showed the Final answer" : "Hid the Final answer";
    case "break/set":
      return a.on ? "Break: back to the lobby" : "Break over";
    case "game/end":
      return "Ended game";
    case "board/resetUsed":
      return "Reset used clues";
  }
}
