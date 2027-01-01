import { findClue, isPlayable } from "@/shared/board";
import type { BoardContent } from "@/shared/board";
import type { Drawing } from "@/shared/strokes";
import { BREAK_TIMER } from "@/shared/lists";
import {
  DEFAULT_SETTINGS,
  PRACTICE_CLUE_ID,
  HARD_MAX_AUDIENCE,
  HARD_MAX_PLAYERS,
  type ActiveClue,
  type FinalState,
  type GameAction,
  type GameState,
  type LogEntry,
  type ScoreEvent,
  type Settings,
  type Setup,
  type Vote,
} from "./types";
import { readingTimeMs } from "./reading";
import { pickDailyDoubles } from "@/shared/dailyDoubles";

// Kept importable from here; it lives in reading.ts so the big screen can use it without the engine.
export { readingTimeMs };

/** Sound / animation cues produced while applying an action. */
export type Cue =
  | { cue: "join"; playerId: string }
  | { cue: "boardFill" }
  | { cue: "clueOpen" }
  | { cue: "buzzersOpen" }
  | { cue: "dailyDouble" }
  | { cue: "buzz"; playerId: string }
  | { cue: "earlyBuzz"; playerId: string }
  | { cue: "correct" }
  | { cue: "incorrect" }
  | { cue: "steal" }
  | { cue: "vote" }
  | { cue: "reveal" }
  | { cue: "roundTransition" }
  | { cue: "finalStart" }
  | { cue: "think" }
  | { cue: "thinkStop" }
  | { cue: "finalReveal" }
  | { cue: "finalWager" }
  | { cue: "gameOver" }
  | { cue: "announce" };

export function initialState(setup: Setup): GameState {
  return {
    phase: "lobby",
    onBreak: false,
    settings: { ...DEFAULT_SETTINGS, ...setup.settings },
    board: structuredClone(setup.board),
    roundIndex: 0,
    dailyDoubles: {},
    used: {},
    players: {},
    playerOrder: [],
    teams: [],
    scores: {},
    controlId: null,
    clue: null,
    final: null,
    timer: null,
    paused: false,
    screen: "none",
    announcement: null,
    showJoinQr: true,
    lobbyLocked: false,
    bannedNames: [],
    scoreEvents: [],
    buzzStats: {},
    reactions: {},
    startingAt: null,
    audiencePicks: {},
    startedAt: null,
    finishedAt: null,
    version: 0,
  };
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/**
 * Own-property lookup. Ids arrive from clients and from saved logs, so "__proto__" or
 * "constructor" must never resolve to something on Object.prototype.
 */
export function own<T>(rec: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

/** Ids that would reach the prototype if used as a key. */
export const UNSAFE_IDS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export function normName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/** People playing (not removed, not audience). */
export function activePlayers(s: GameState) {
  return s.playerOrder.map((id) => s.players[id]).filter((p) => p && !p.removed && !p.audience);
}

/** People watching as audience. */
export function audienceMembers(s: GameState) {
  return s.playerOrder.map((id) => s.players[id]).filter((p) => p && !p.removed && p.audience);
}

/** The "VIP": the first human player in the room, who may start the game from their phone. */
export function vipOf(s: GameState): string | null {
  if (!s.settings.vipStart) return null;
  return activePlayers(s).find((p) => !p.bot)?.id ?? null;
}

/** Every timer length goes through this so the "extended timers" setting applies everywhere. */
export function scaled(s: GameState, ms: number): number {
  return Math.round(ms * (s.settings.timerScale || 1));
}

/** The id that scores attach to: the player in solo mode, their team in team mode. */
export function contestantOf(s: GameState, playerId: string): string | null {
  const p = own(s.players, playerId);
  if (!p || p.removed || p.audience) return null;
  if (s.settings.mode === "team") return p.teamId && s.teams.some((t) => t.id === p.teamId) ? p.teamId : null;
  return p.id;
}

export function contestantIds(s: GameState): string[] {
  if (s.settings.mode === "team") return s.teams.map((t) => t.id);
  return activePlayers(s).map((p) => p.id);
}

export function isContestant(s: GameState, id: string): boolean {
  return contestantIds(s).includes(id);
}

export function scoreOf(s: GameState, contestantId: string): number {
  return own(s.scores, contestantId) ?? 0;
}

export function roundMaxValue(board: BoardContent, roundIndex: number): number {
  const r = board.rounds[roundIndex];
  return r ? Math.max(0, ...r.values) : 0;
}

/** Max Daily Double wager: your score, or the round's top value if that's higher. */
export function maxDailyDoubleWager(s: GameState, contestantId: string): number {
  return Math.max(scoreOf(s, contestantId), roundMaxValue(s.board, s.roundIndex));
}

/** The most anyone can wager when wagers are not tied to the score (the largest amount a message may carry). */
export const FINAL_WAGER_CEILING = 10_000_000;

/** Max Final wager: no more than your score, or with the finalAnyWager setting on any amount. */
export function maxFinalWager(s: GameState, contestantId: string): number {
  return s.settings.finalAnyWager ? FINAL_WAGER_CEILING : Math.max(0, scoreOf(s, contestantId));
}

/**
 * Contestants the Final is still waiting on for a wager: those who play it, could bet something,
 * and have neither wagered nor been marked "no wager" by the host. The host's "show the clue"
 * and "start the timer" wait for this to be empty (src/server/socket.ts), so nobody is left
 * playing for $0 only because the host moved on too soon.
 */
export function finalWagersMissing(s: GameState): string[] {
  const f = s.final;
  if (s.phase !== "final" || !f || (f.stage !== "category" && f.stage !== "clue")) return [];
  return f.eligible.filter((id) => own(f.wagers, id) === undefined && maxFinalWager(s, id) > 0);
}

function addScore(s: GameState, entry: LogEntry, contestantId: string, delta: number, kind: ScoreEvent["kind"], clueId: string | null) {
  s.scores[contestantId] = scoreOf(s, contestantId) + delta;
  s.scoreEvents.push({
    seq: entry.seq,
    contestantId,
    delta,
    clueId,
    round: clueId ? s.roundIndex : null,
    kind,
    at: entry.at,
  });
}

/** Read-aloud says the category and value first, and a voice is slower than reading. */
export const READ_ALOUD_EXTRA_MS = 2_500;

function clueInCurrentRound(s: GameState, clueId: string) {
  const found = findClue(s.board, clueId);
  if (!found || found.round !== s.roundIndex) return null;
  return found;
}

function lowestScorer(s: GameState): string | null {
  const ids = contestantIds(s);
  if (!ids.length) return null;
  return ids.reduce((lo, id) => (scoreOf(s, id) < scoreOf(s, lo) ? id : lo), ids[0]);
}

/** The game has not started: the lobby, or a practice buzz from it. */
export function beforeStart(s: GameState): boolean {
  return s.phase === "lobby" || !!s.clue?.practice;
}

function closeClue(s: GameState) {
  const practice = !!s.clue?.practice;
  if (s.clue && !practice) s.used[s.clue.id] = true;
  s.clue = null;
  s.timer = null;
  s.vote = null;
  s.phase = practice ? "lobby" : "board";
}

/** A break is over: its countdown goes with it. */
function clearBreakTimer(s: GameState) {
  if (s.timer?.label === BREAK_TIMER) s.timer = null;
}

/** Auto-host: an announcement younger than this is not cleared by the next clue. */
const AUTO_ANNOUNCE_MS = 12_000;

/** Seconds the other players get to vote, on top of the answer timer. */
export const VOTE_MS = 10_000;

function openVote(s: GameState, fx: Cue[], v: Omit<Vote, "votes">) {
  s.vote = { ...v, votes: {} };
  fx.push({ cue: "vote" });
}

/**
 * Who may vote on an answer: every human player not on the contestant being judged. With nobody
 * else in the game (one phone, or one team), the contestant judges themself.
 */
export function voters(s: GameState, v: Pick<Vote, "contestantId">): string[] {
  const humans = activePlayers(s).filter((p) => !p.bot);
  const others = humans.filter((p) => contestantOf(s, p.id) !== v.contestantId);
  return (others.length ? others : humans.filter((p) => contestantOf(s, p.id) === v.contestantId)).map((p) => p.id);
}

/** Majority wins and a tie goes to the player; null when nobody voted. */
export function voteOutcome(v: Vote): boolean | null {
  const all = Object.values(v.votes);
  if (!all.length) return null;
  const yes = all.filter(Boolean).length;
  return yes * 2 >= all.length;
}

/** Contestants who could still buzz on this clue. */
function canStillBuzz(s: GameState, c: ActiveClue): string[] {
  return contestantIds(s).filter((id) => s.settings.allowRebuzz || !c.attempted.includes(id));
}

/** Keep a written answer. A `whole` one also takes away what it leaves out: the player erased it. */
function writeAnswer(s: GameState, to: Pick<FinalState, "answers" | "typed" | "writers">, contestant: string, a: { playerId: string; drawing: Drawing | null; typed?: string; whole?: boolean }) {
  if (a.drawing) to.answers[contestant] = a.drawing;
  else if (a.whole) delete to.answers[contestant];
  if (a.whole && !a.typed) delete to.typed[contestant];
  else if (a.typed !== undefined) to.typed[contestant] = a.typed;
  if (s.settings.mode === "team") (to.writers ??= {})[contestant] = a.playerId;
}

function mergeSettings(cur: Settings, patch: Partial<Settings>): Settings {
  return { ...cur, ...patch, sound: { ...cur.sound, ...(patch.sound ?? {}) } };
}

// ---------------------------------------------------------------------------
// reducer: mutates `s` in place, returns false if the action was rejected/no-op
// ---------------------------------------------------------------------------

export function applyAction(s: GameState, entry: LogEntry, fx: Cue[] = []): boolean {
  const ok = reduce(s, entry, fx);
  if (ok) s.version++;
  return ok;
}

function reduce(s: GameState, entry: LogEntry, fx: Cue[]): boolean {
  const a = entry.action;
  const at = entry.at;

  switch (a.type) {
    // -------------------------------------------------------------- players
    case "player/join": {
      if (UNSAFE_IDS.has(a.playerId)) return false;
      const existing = own(s.players, a.playerId);
      if (existing) {
        if (existing.banned) return false;
        existing.removed = false;
        if (a.name) existing.name = a.name;
        if (a.signature) existing.signature = a.signature;
        if (a.avatar) existing.avatar = a.avatar;
        if ((a.signature || a.avatar) && s.settings.familyMode) existing.signatureHidden = true;
        return true;
      }
      // Banned in the game before: the seat comes along only so that the ban does (its phone's
      // token still finds it, and the host can let them back in).
      const stillBanned = !!a.carried?.banned;
      if (stillBanned && !s.bannedNames.includes(normName(a.name))) s.bannedNames.push(normName(a.name));
      if (!a.carried && s.bannedNames.includes(normName(a.name))) return false;
      if (a.audience) {
        // The audience can always get in, even when the room is locked or full.
        if (!a.carried && !s.settings.audience) return false;
        if (!a.carried && audienceMembers(s).length >= (s.settings.maxAudience || HARD_MAX_AUDIENCE)) return false;
        s.players[a.playerId] = {
          id: a.playerId,
          name: a.name,
          signature: null,
          signatureHidden: false,
          teamId: null,
          joinedAt: at,
          index: s.playerOrder.length,
          removed: stillBanned,
          banned: stillBanned,
          audience: true,
        };
        s.playerOrder.push(a.playerId);
        return true;
      }
      if (!a.carried) {
        if (s.lobbyLocked) return false;
        if (!beforeStart(s) && !s.settings.allowLateJoin) return false;
        if (activePlayers(s).length >= (s.settings.maxPlayers || HARD_MAX_PLAYERS)) return false;
      }
      const teamId = a.teamId && s.teams.some((t) => t.id === a.teamId) ? a.teamId : null;
      s.players[a.playerId] = {
        id: a.playerId,
        name: a.name,
        signature: a.signature,
        // Family mode: nothing hand-drawn reaches the big screen until the host has seen it.
        signatureHidden: a.carried ? a.carried.hidden : s.settings.familyMode && !a.bot && (!!a.signature || !!a.avatar),
        avatar: a.avatar ?? null,
        teamId,
        joinedAt: at,
        index: s.playerOrder.length,
        removed: stillBanned,
        banned: stillBanned,
        ...(a.bot ? { bot: true } : {}),
      };
      s.playerOrder.push(a.playerId);
      // Someone who was watching and now plays: their audience seat goes with the move.
      const watched = a.from ? own(s.players, a.from) : undefined;
      if (watched?.audience) {
        watched.removed = true;
        delete s.audiencePicks[watched.id];
      }
      if (own(s.scores, a.playerId) === undefined) s.scores[a.playerId] = 0;
      if (!stillBanned) fx.push({ cue: "join", playerId: a.playerId });
      return true;
    }
    case "player/signature": {
      const p = own(s.players, a.playerId);
      if (!p || p.removed || p.audience) return false;
      p.signature = a.signature;
      if (a.avatar !== undefined) p.avatar = a.avatar;
      p.signatureHidden = s.settings.familyMode && (!!p.signature || !!p.avatar);
      return true;
    }
    case "player/cheer": {
      const p = own(s.players, a.playerId);
      if (!p || p.removed || !p.audience) return false;
      if (a.contestantId === null) {
        if (!own(s.audiencePicks, a.playerId)) return false;
        delete s.audiencePicks[a.playerId];
        return true;
      }
      if (!isContestant(s, a.contestantId) || own(s.audiencePicks, a.playerId) === a.contestantId) return false;
      s.audiencePicks[a.playerId] = a.contestantId;
      return true;
    }
    case "player/buzz": {
      const c = s.clue;
      if (s.phase !== "clue" || !c || c.dailyDouble || c.allPlay || s.paused) return false;
      const contestant = contestantOf(s, a.playerId);
      if (!contestant) return false;
      // Pressed before the buzzers opened, even if the press only got here once they had.
      const lateEarly = !!a.early && (c.stage === "open" || c.stage === "answering") && !c.buzzes.some((b) => b.playerId === a.playerId);
      if (c.stage === "reading" || lateEarly) {
        if (s.settings.earlyBuzzLockoutMs > 0) {
          c.lockouts[a.playerId] = at + s.settings.earlyBuzzLockoutMs;
          fx.push({ cue: "earlyBuzz", playerId: a.playerId });
          return true;
        }
        return false;
      }
      if (c.stage !== "open" && c.stage !== "answering") return false;
      if ((own(c.lockouts, a.playerId) ?? 0) > at) return false;
      if (!s.settings.allowRebuzz && c.attempted.includes(contestant)) return false;
      if (c.buzzes.some((b) => b.playerId === a.playerId)) return false;
      c.buzzes.push({ playerId: a.playerId, at });
      if (c.practice) {
        // Who was first, and nothing more: no timer, no vote, nothing for the results.
        if (c.stage === "open") {
          c.stage = "answering";
          c.answering = a.playerId;
          fx.push({ cue: "buzz", playerId: a.playerId });
        }
        return true;
      }
      if (c.openedAt !== null) {
        const ms = Math.max(0, at - c.openedAt);
        const r = ((s.reactions ??= {})[a.playerId] ??= { buzzes: 0, totalMs: 0, fastestMs: ms });
        r.buzzes++;
        r.totalMs += ms;
        r.fastestMs = Math.min(r.fastestMs, ms);
      }
      if (c.stage === "open") {
        c.stage = "answering";
        c.answering = a.playerId;
        if (c.openedAt !== null) {
          const ms = Math.max(0, at - c.openedAt);
          const st = (s.buzzStats[a.playerId] ??= { wins: 0, totalMs: 0, fastestMs: ms });
          st.wins++;
          st.totalMs += ms;
          st.fastestMs = Math.min(st.fastestMs, ms);
        }
        s.timer =
          s.settings.answerTimerSec > 0
            ? { startedAt: at, endsAt: at + scaled(s, s.settings.answerTimerSec * 1000), label: "answer" }
            : null;
        fx.push({ cue: "buzz", playerId: a.playerId });
        if (s.settings.judging === "vote") {
          openVote(s, fx, { kind: "clue", contestantId: contestant, playerId: a.playerId, endsAt: at + scaled(s, s.settings.answerTimerSec * 1000 + VOTE_MS) });
        }
      }
      return true;
    }
    case "player/finalWager":
    case "final/hostWager": {
      const f = s.final;
      if (s.phase !== "final" || !f) return false;
      if (!["category", "clue", "writing"].includes(f.stage)) return false;
      const contestant = a.type === "player/finalWager" ? contestantOf(s, a.playerId) : a.contestantId;
      if (!contestant || !f.eligible.includes(contestant)) return false;
      if (!Number.isInteger(a.amount) || a.amount < 0 || a.amount > maxFinalWager(s, contestant)) return false;
      f.wagers[contestant] = a.amount;
      if (f.noWager) delete f.noWager[contestant];
      if (s.settings.mode === "team") {
        if (a.type === "player/finalWager") (f.wagerers ??= {})[contestant] = a.playerId;
        else if (f.wagerers) delete f.wagerers[contestant];
      }
      return true;
    }
    // The host checks someone off: they are not going to wager (left the room, a dead phone), so
    // they play for $0 and the Final stops waiting for them. Their own wager still replaces it.
    case "final/noWager": {
      const f = s.final;
      if (s.phase !== "final" || !f) return false;
      if (!["category", "clue", "writing"].includes(f.stage)) return false;
      if (!f.eligible.includes(a.contestantId) || own(f.wagers, a.contestantId) !== undefined) return false;
      f.wagers[a.contestantId] = 0;
      (f.noWager ??= {})[a.contestantId] = true;
      if (f.wagerers) delete f.wagerers[a.contestantId];
      return true;
    }
    case "player/finalAnswer": {
      const f = s.final;
      if (s.phase !== "final" || !f) return false;
      if (f.stage !== "writing" && f.stage !== "clue") return false;
      // small grace window for network latency
      if (f.stage === "writing" && f.endsAt !== null && at > f.endsAt + 1500) return false;
      const contestant = contestantOf(s, a.playerId);
      if (!contestant || !f.eligible.includes(contestant)) return false;
      writeAnswer(s, f, contestant, a);
      return true;
    }

    case "player/allPlayAnswer": {
      const ap = s.clue?.allPlay;
      if (s.phase !== "clue" || !ap || ap.stage !== "writing") return false;
      if (at > ap.endsAt + 1500) return false;
      const contestant = contestantOf(s, a.playerId);
      if (!contestant) return false;
      writeAnswer(s, ap, contestant, a);
      return true;
    }

    // ------------------------------------------------------------ lobby/mgmt
    case "player/pick": {
      if (!s.settings.autoHost || s.phase !== "board" || s.paused) return false;
      const contestant = contestantOf(s, a.playerId);
      if (!contestant || contestant !== s.controlId) return false;
      return reduce(s, { ...entry, action: { type: "clue/open", clueId: a.clueId } }, fx);
    }
    case "player/ddWager": {
      const c = s.clue;
      if (!c?.dailyDouble || c.dailyDouble.wager !== null || s.paused) return false;
      if (contestantOf(s, a.playerId) !== c.dailyDouble.contestantId) return false;
      return reduce(s, { ...entry, action: { type: "dd/wager", amount: a.amount } }, fx);
    }
    case "player/vote": {
      const v = s.vote;
      if (!v || !voters(s, v).includes(a.playerId)) return false;
      v.votes[a.playerId] = a.correct;
      return true;
    }
    case "settings/update": {
      const patch = { ...a.settings };
      if (s.phase !== "lobby") delete patch.mode;
      s.settings = mergeSettings(s.settings, patch);
      // Mid-game the join QR follows its setting at once; in the lobby the way in is always up.
      if (patch.joinQrInGame !== undefined && s.phase !== "lobby") s.showJoinQr = patch.joinQrInGame;
      return true;
    }
    case "lobby/lock":
      s.lobbyLocked = a.locked;
      return true;
    case "player/rename": {
      const p = own(s.players, a.playerId);
      if (!p || !a.name.trim()) return false;
      p.name = a.name.trim();
      return true;
    }
    case "player/resetSignature": {
      const p = own(s.players, a.playerId);
      if (!p) return false;
      p.signature = null;
      return true;
    }
    case "player/hideSignature": {
      const p = own(s.players, a.playerId);
      if (!p) return false;
      p.signatureHidden = a.hidden;
      return true;
    }
    case "player/kick":
    case "player/ban": {
      const p = own(s.players, a.playerId);
      if (!p) return false;
      p.removed = true;
      delete s.audiencePicks[a.playerId];
      if (a.type === "player/ban") {
        p.banned = true;
        const n = normName(p.name);
        if (!s.bannedNames.includes(n)) s.bannedNames.push(n);
      }
      if (s.clue?.answering === a.playerId) {
        s.clue.answering = null;
        s.clue.stage = "open";
        s.timer = null;
      }
      if (s.controlId === a.playerId) s.controlId = null;
      return true;
    }
    case "player/restore": {
      const p = own(s.players, a.playerId);
      if (!p) return false;
      p.removed = false;
      p.banned = false;
      s.bannedNames = s.bannedNames.filter((n) => n !== normName(p.name));
      return true;
    }
    case "team/create": {
      if (UNSAFE_IDS.has(a.teamId) || s.teams.some((t) => t.id === a.teamId)) return false;
      if (!a.carried && s.settings.maxTeams > 0 && s.teams.length >= s.settings.maxTeams) return false;
      s.teams.push({ id: a.teamId, name: a.name, color: a.color });
      if (own(s.scores, a.teamId) === undefined) s.scores[a.teamId] = 0;
      return true;
    }
    case "team/rename": {
      const t = s.teams.find((t) => t.id === a.teamId);
      if (!t || !a.name.trim()) return false;
      t.name = a.name.trim();
      return true;
    }
    case "team/delete": {
      if (!s.teams.some((t) => t.id === a.teamId)) return false;
      s.teams = s.teams.filter((t) => t.id !== a.teamId);
      for (const p of Object.values(s.players)) if (p.teamId === a.teamId) p.teamId = null;
      if (s.controlId === a.teamId) s.controlId = null;
      return true;
    }
    case "team/assign": {
      const p = own(s.players, a.playerId);
      if (!p) return false;
      if (a.teamId !== null && !s.teams.some((t) => t.id === a.teamId)) return false;
      p.teamId = a.teamId;
      return true;
    }
    case "team/autoBalance": {
      for (const [pid, tid] of Object.entries(a.assignments)) {
        const p = own(s.players, pid);
        if (p && s.teams.some((t) => t.id === tid)) p.teamId = tid;
      }
      return true;
    }
    case "game/countdown": {
      if (s.phase !== "lobby" || s.startingAt) return false;
      s.startingAt = a.endsAt;
      return true;
    }
    case "game/countdownCancel": {
      if (!s.startingAt) return false;
      s.startingAt = null;
      return true;
    }
    case "game/start": {
      if (s.phase !== "lobby") return false;
      s.startingAt = null;
      s.dailyDoubles = a.dailyDoubles;
      s.startedAt = at;
      if (s.board.rounds.length === 0) {
        return startFinal(s, fx);
      }
      s.phase = "board";
      s.roundIndex = 0;
      s.controlId = contestantIds(s)[0] ?? null;
      s.showJoinQr = s.settings.joinQrInGame;
      fx.push({ cue: "boardFill" });
      return true;
    }

    // ------------------------------------------------------------ clue flow
    case "practice/start": {
      // Only before the game starts, and not while it is counting down to the start.
      if (!(s.phase === "lobby" || (s.phase === "clue" && s.clue?.practice)) || s.startingAt || s.paused) return false;
      s.clue = {
        id: PRACTICE_CLUE_ID,
        round: s.roundIndex,
        value: 0,
        stage: "reading",
        buzzes: [],
        answering: null,
        attempted: [],
        lockouts: {},
        dailyDouble: null,
        nobody: false,
        openedAt: null,
        autoUnlockAt: null,
        allPlay: null,
        practice: true,
      };
      s.phase = "clue";
      s.timer = null;
      s.vote = null;
      return true;
    }
    case "clue/open": {
      if (s.phase !== "board" || s.onBreak) return false;
      const found = clueInCurrentRound(s, a.clueId);
      if (!found || !isPlayable(found.clue)) return false;
      const isDD = (s.dailyDoubles[s.roundIndex] ?? []).includes(a.clueId);
      const clue: ActiveClue = {
        id: a.clueId,
        round: s.roundIndex,
        value: found.value,
        stage: "reading",
        buzzes: [],
        answering: null,
        attempted: [],
        lockouts: {},
        dailyDouble: isDD ? { contestantId: s.controlId ?? "", wager: null } : null,
        nobody: false,
        openedAt: null,
        autoUnlockAt: null,
        allPlay: null,
      };
      s.clue = clue;
      s.used[a.clueId] = true;
      s.phase = "clue";
      s.timer = null;
      // The room has seen an announcement by the time the next clue comes up. When the game runs
      // itself that can be a moment later, so there a new one stays for one clue more.
      if (s.announcement && !(s.settings.autoHost && at - s.announcement.at < AUTO_ANNOUNCE_MS)) s.announcement = null;
      if ((a.allPlay || s.settings.everyoneAnswers) && !isDD) {
        const endsAt = at + scaled(s, s.settings.allPlayTimerSec * 1000);
        clue.allPlay = { stage: "writing", endsAt, answers: {}, typed: {}, judged: {} };
        s.timer = { startedAt: at, endsAt, label: "allplay" };
        fx.push({ cue: "clueOpen" }, { cue: "think" });
        return true;
      }
      if ((s.settings.autoUnlock || s.settings.autoHost) && !isDD) clue.autoUnlockAt = at + scaled(s, readingTimeMs(found.clue.text) + (s.settings.readAloud ? READ_ALOUD_EXTRA_MS : 0));
      fx.push(isDD ? { cue: "dailyDouble" } : { cue: "clueOpen" });
      return true;
    }
    case "buzzers/unlock": {
      const c = s.clue;
      if (!c || c.dailyDouble || c.allPlay || c.stage !== "reading") return false;
      c.stage = "open";
      c.buzzes = [];
      c.openedAt = at;
      c.autoUnlockAt = null;
      fx.push({ cue: "buzzersOpen" });
      return true;
    }
    case "buzzers/lock": {
      const c = s.clue;
      if (!c || c.stage !== "open") return false;
      c.stage = "reading";
      c.openedAt = null;
      c.autoUnlockAt = null;
      return true;
    }
    case "allPlay/close": {
      const ap = s.clue?.allPlay;
      if (!ap || ap.stage !== "writing") return false;
      ap.stage = "judging";
      s.timer = null;
      fx.push({ cue: "thinkStop" });
      return true;
    }
    case "allPlay/judge": {
      const c = s.clue;
      const ap = c?.allPlay;
      if (s.phase !== "clue" || !c || !ap || ap.stage !== "judging") return false;
      if (!isContestant(s, a.contestantId)) return false;
      const prev = own(ap.judged, a.contestantId);
      if (prev === a.correct) return false;
      // Right answers earn the clue value; wrong answers cost nothing on an all-play.
      if (a.correct) addScore(s, entry, a.contestantId, c.value, "correct", c.id);
      else if (prev === true) addScore(s, entry, a.contestantId, -c.value, "adjust", c.id);
      if (!a.correct) (s.allPlayWrong ??= {})[entry.seq] = a.contestantId;
      ap.judged[a.contestantId] = a.correct;
      fx.push({ cue: a.correct ? "correct" : "incorrect" });
      return true;
    }
    case "dd/wager": {
      const c = s.clue;
      if (!c?.dailyDouble || c.stage === "revealed") return false;
      const contestant = a.contestantId ?? c.dailyDouble.contestantId;
      if (!contestant || !isContestant(s, contestant)) return false;
      if (!Number.isInteger(a.amount) || a.amount < 0 || a.amount > maxDailyDoubleWager(s, contestant)) return false;
      const first = c.dailyDouble.wager === null;
      c.dailyDouble = { contestantId: contestant, wager: a.amount };
      if (first && s.settings.judging === "vote") {
        openVote(s, fx, { kind: "clue", contestantId: contestant, playerId: null, endsAt: at + scaled(s, readingTimeMs(findClue(s.board, c.id)?.clue.text ?? "") + s.settings.answerTimerSec * 1000 + VOTE_MS) });
      }
      return true;
    }
    case "clue/judge": {
      const c = s.clue;
      if (s.phase !== "clue" || !c || c.allPlay || c.stage === "revealed" || c.practice) return false;
      if (c.dailyDouble) {
        const { contestantId, wager } = c.dailyDouble;
        if (wager === null || !contestantId) return false;
        addScore(s, entry, contestantId, a.correct ? wager : -wager, a.correct ? "dd-correct" : "dd-incorrect", c.id);
        s.vote = null;
        c.stage = "revealed";
        c.result = { contestantId, correct: a.correct, points: wager };
        s.controlId = contestantId;
        s.timer = null;
        fx.push({ cue: a.correct ? "correct" : "incorrect" });
        return true;
      }
      const playerId = a.playerId ?? c.answering;
      if (!playerId) return false;
      const contestant = contestantOf(s, playerId);
      if (!contestant) return false;
      const voted = s.vote?.kind === "clue";
      s.vote = null;
      if (a.correct) {
        addScore(s, entry, contestant, c.value, "correct", c.id);
        c.stage = "revealed";
        c.result = { contestantId: contestant, correct: true, points: c.value };
        c.answering = null;
        s.controlId = contestant;
        s.timer = null;
        fx.push({ cue: "correct" });
      } else {
        addScore(s, entry, contestant, -c.value, "incorrect", c.id);
        if (!c.attempted.includes(contestant)) c.attempted.push(contestant);
        c.answering = null;
        fx.push({ cue: "incorrect" });
        // Voters have seen the answer, so with vote judging a wrong answer ends the clue.
        if (voted) {
          c.stage = "revealed";
          c.result = { contestantId: contestant, correct: false, points: c.value };
          s.timer = null;
          fx.push({ cue: "reveal" });
          return true;
        }
        c.stage = "open";
        c.buzzes = [];
        c.openedAt = at;
        s.timer = null;
        if (s.settings.stealSec > 0 && canStillBuzz(s, c).length > 0) {
          c.steal = true;
          s.timer = { startedAt: at, endsAt: at + scaled(s, s.settings.stealSec * 1000), label: "steal" };
          fx.push({ cue: "steal" });
        }
      }
      return true;
    }
    case "clue/reveal": {
      const c = s.clue;
      if (!c || c.stage === "revealed" || c.practice) return false;
      c.stage = "revealed";
      s.vote = null;
      c.answering = null;
      c.autoUnlockAt = null;
      if (c.allPlay) c.allPlay.stage = "judging";
      s.timer = null;
      fx.push({ cue: "reveal" });
      if (c.allPlay) fx.push({ cue: "thinkStop" });
      return true;
    }
    case "clue/nobody": {
      const c = s.clue;
      if (!c || c.practice) return false;
      c.stage = "revealed";
      s.vote = null;
      c.answering = null;
      c.nobody = true;
      c.autoUnlockAt = null;
      if (c.allPlay) c.allPlay.stage = "judging";
      s.timer = null;
      fx.push({ cue: "reveal" });
      return true;
    }
    case "clue/close": {
      if (s.phase !== "clue") return false;
      closeClue(s);
      return true;
    }
    case "clue/skip": {
      if (!findClue(s.board, a.clueId)) return false;
      s.used[a.clueId] = true;
      if (s.clue?.id === a.clueId) closeClue(s);
      return true;
    }
    case "clue/setUsed": {
      if (!findClue(s.board, a.clueId)) return false;
      if (a.used) s.used[a.clueId] = true;
      else delete s.used[a.clueId];
      return true;
    }
    case "clue/edit": {
      const found = findClue(s.board, a.clueId);
      if (!found) return false;
      if (a.text !== undefined) found.clue.text = a.text;
      if (a.answer !== undefined) found.clue.answer = a.answer;
      return true;
    }
    case "final/edit": {
      if (!s.board.final) return false;
      if (a.category !== undefined) s.board.final.category = a.category;
      if (a.text !== undefined) s.board.final.text = a.text;
      if (a.answer !== undefined) s.board.final.answer = a.answer;
      return true;
    }
    case "control/set": {
      if (a.contestantId !== null && !isContestant(s, a.contestantId)) return false;
      s.controlId = a.contestantId;
      if (s.clue?.dailyDouble && s.clue.dailyDouble.wager === null && a.contestantId) {
        s.clue.dailyDouble.contestantId = a.contestantId;
      }
      return true;
    }
    case "score/adjust": {
      if (!Number.isFinite(a.delta) || a.delta === 0) return false;
      if (!isContestant(s, a.contestantId) && own(s.scores, a.contestantId) === undefined) return false;
      addScore(s, entry, a.contestantId, a.delta, "adjust", null);
      return true;
    }
    case "score/set": {
      if (!isContestant(s, a.contestantId) && own(s.scores, a.contestantId) === undefined) return false;
      const delta = a.score - scoreOf(s, a.contestantId);
      if (delta === 0) return false;
      addScore(s, entry, a.contestantId, delta, "adjust", null);
      return true;
    }

    case "ruling/fix":
      return fixRuling(s, a, at);

    // ---------------------------------------------------------- presentation
    case "game/pause":
      s.paused = a.paused;
      return true;
    case "screen/set":
      // "Be right back" shows the break countdown too; taking it down ends that countdown.
      if (s.screen === "brb" && a.screen === "none" && !s.onBreak) clearBreakTimer(s);
      s.screen = a.screen;
      return true;
    case "announce":
      s.announcement = a.text ? { text: a.text, at } : null;
      if (a.text) fx.push({ cue: "announce" });
      return true;
    case "qr/show":
      s.showJoinQr = a.show;
      return true;
    case "timer/start":
      if (a.seconds <= 0) return false;
      s.timer = { startedAt: at, endsAt: at + a.seconds * 1000, label: a.label ?? "timer" };
      return true;
    case "timer/stop":
      if (!s.timer) return false;
      s.timer = null;
      return true;

    // ---------------------------------------------------------------- rounds
    case "round/set": {
      if (beforeStart(s)) return false;
      if (a.index < 0 || a.index >= s.board.rounds.length) return false;
      const advancing = a.index > s.roundIndex || s.phase === "final" || s.phase === "finished";
      s.roundIndex = a.index;
      s.phase = "board";
      s.vote = null;
      s.onBreak = false;
      s.clue = null;
      s.final = null;
      s.timer = null;
      s.finishedAt = null;
      if (advancing && a.index > 0) s.controlId = lowestScorer(s);
      fx.push({ cue: "roundTransition" }, { cue: "boardFill" });
      return true;
    }
    case "final/start":
      if (beforeStart(s)) return false;
      return startFinal(s, fx);
    case "final/showClue": {
      if (s.final?.stage !== "category") return false;
      s.final.stage = "clue";
      return true;
    }
    case "final/startTimer": {
      const f = s.final;
      if (!f || (f.stage !== "clue" && f.stage !== "category")) return false;
      f.stage = "writing";
      f.endsAt = at + scaled(s, s.settings.finalTimerSec * 1000);
      s.timer = { startedAt: at, endsAt: f.endsAt, label: "final" };
      fx.push({ cue: "think" });
      return true;
    }
    case "final/close": {
      const f = s.final;
      if (!f || (f.stage !== "writing" && f.stage !== "clue")) return false;
      f.stage = "closed";
      s.timer = null;
      f.order = [...f.eligible].sort((x, y) => scoreOf(s, x) - scoreOf(s, y));
      for (const id of f.eligible) f.revealed[id] = { answer: false, judged: null, wager: false };
      fx.push({ cue: "thinkStop" });
      return true;
    }
    case "final/reveal": {
      const f = s.final;
      if (!f || (f.stage !== "closed" && f.stage !== "reveal") || !f.eligible.includes(a.contestantId)) return false;
      f.stage = "reveal";
      f.current = a.contestantId;
      // One contestant in the spotlight (also when every answer was already up).
      f.wall = false;
      f.revealed[a.contestantId] = { ...(own(f.revealed, a.contestantId) ?? { judged: null, wager: false }), answer: true };
      fx.push({ cue: "finalReveal" });
      if (s.settings.judging === "vote" && f.revealed[a.contestantId].judged === null) {
        openVote(s, fx, { kind: "final", contestantId: a.contestantId, playerId: null, endsAt: at + scaled(s, VOTE_MS + 2000) });
      }
      return true;
    }
    case "final/revealAll": {
      const f = s.final;
      if (!f || (f.stage !== "closed" && f.stage !== "reveal")) return false;
      if (f.wall && f.eligible.every((id) => own(f.revealed, id)?.answer)) return false;
      f.stage = "reveal";
      f.current = null;
      f.wall = true;
      for (const id of f.eligible) f.revealed[id] = { ...(own(f.revealed, id) ?? { judged: null, wager: false }), answer: true };
      fx.push({ cue: "finalReveal" });
      return true;
    }
    case "final/judge": {
      const f = s.final;
      const r = f && own(f.revealed, a.contestantId);
      if (!f || f.stage !== "reveal" || !r?.answer || r.wager) return false;
      r.judged = a.correct;
      if (s.vote?.contestantId === a.contestantId) s.vote = null;
      fx.push({ cue: a.correct ? "correct" : "incorrect" });
      return true;
    }
    case "final/showWager": {
      const f = s.final;
      const r = f && own(f.revealed, a.contestantId);
      if (!f || f.stage !== "reveal" || !r || r.judged === null || r.wager) return false;
      const wager = own(f.wagers, a.contestantId) ?? 0;
      r.wager = true;
      addScore(s, entry, a.contestantId, r.judged ? wager : -wager, r.judged ? "final-correct" : "final-incorrect", null);
      fx.push({ cue: "finalWager" });
      if (f.eligible.every((id) => f.revealed[id]?.wager)) f.stage = "done";
      return true;
    }
    case "final/showAnswer": {
      const f = s.final;
      // Never while people are still writing: it would give the answer away.
      if (!f || !["closed", "reveal", "done"].includes(f.stage) || f.answerShown === a.show) return false;
      f.answerShown = a.show;
      if (a.show) fx.push({ cue: "reveal" });
      return true;
    }
    case "break/set": {
      if (a.on === s.onBreak) return false;
      // Only between clues: a clue, the Final and the winner screen are never interrupted.
      if (a.on && s.phase !== "board") return false;
      s.onBreak = a.on;
      if (!a.on) clearBreakTimer(s);
      return true;
    }
    case "game/end": {
      if (s.phase === "finished") return false;
      s.phase = "finished";
      s.onBreak = false;
      s.finishedAt = at;
      s.vote = null;
      s.timer = null;
      s.clue = null;
      s.screen = "none";
      fx.push({ cue: "gameOver" });
      return true;
    }
    case "board/resetUsed":
      s.used = {};
      return true;
  }
  return false;
}

/**
 * Change an earlier ruling where it stands: the score event of that step gets its new points and
 * its new right or wrong, so the streaks, the awards and the results all agree with the score.
 */
function fixRuling(s: GameState, a: Extract<GameAction, { type: "ruling/fix" }>, at: number): boolean {
  if (!Number.isInteger(a.amount) || a.amount < 0) return false;
  // A Final ruling is right or wrong: there is always a wager on it.
  if (a.kind === "final" && a.to === "none") return false;
  const free = a.to === "none" || (a.to === "wrong" && a.kind === "allplay");
  const delta = free ? 0 : a.to === "right" ? a.amount : -a.amount;
  const word = a.to === "right" ? "correct" : "incorrect";
  const kind: ScoreEvent["kind"] = free ? "adjust" : a.kind === "dd" ? `dd-${word}` : a.kind === "final" ? `final-${word}` : word;
  let e = s.scoreEvents.find((x) => x.seq === a.seq);
  if (!e) {
    // Only a wrong all-play answer has no event. Anything else missing was undone: nothing to change.
    if (free || a.kind !== "allplay" || !a.clueId || s.allPlayWrong?.[a.seq] !== a.contestantId) return false;
    e = { seq: a.seq, contestantId: a.contestantId, delta: 0, clueId: a.clueId, round: findClue(s.board, a.clueId)?.round ?? null, kind: "adjust", at };
    const later = s.scoreEvents.findIndex((x) => x.seq > a.seq);
    s.scoreEvents.splice(later < 0 ? s.scoreEvents.length : later, 0, e);
  }
  if (e.contestantId !== a.contestantId || (e.delta === delta && e.kind === kind)) return false;
  s.scores[a.contestantId] = scoreOf(s, a.contestantId) + delta - e.delta;
  e.delta = delta;
  e.kind = kind;
  const r = a.kind === "final" && s.final ? own(s.final.revealed, a.contestantId) : undefined;
  if (r) r.judged = a.to === "right";
  return true;
}

function startFinal(s: GameState, fx: Cue[]): boolean {
  if (!s.board.final) return false;
  const all = contestantIds(s);
  const positive = all.filter((id) => scoreOf(s, id) > 0);
  s.phase = "final";
  s.onBreak = false;
  s.clue = null;
  s.vote = null;
  s.timer = null;
  s.final = {
    stage: "category",
    eligible: s.settings.finalEveryone || !positive.length ? all : positive,
    wagers: {},
    answers: {},
    typed: {},
    endsAt: null,
    order: [],
    revealed: {},
    current: null,
    wall: false,
    answerShown: false,
  };
  fx.push({ cue: "finalStart" });
  return true;
}

/** Replay a log from scratch (used on load and for undo of any step). */
export function replay(setup: Setup, log: LogEntry[]): GameState {
  const s = initialState(setup);
  for (const entry of log) if (!entry.undone) applyAction(s, entry);
  return s;
}

/** Is every playable clue in the current round used? */
export function roundComplete(s: GameState): boolean {
  const r = s.board.rounds[s.roundIndex];
  if (!r) return true;
  return r.categories.every((c) => c.clues.every((q) => !isPlayable(q) || s.used[q.id]));
}

/** Pick Daily Double locations for every round, resolved once at game start. */
export function resolveDailyDoubles(board: BoardContent, settings: Settings, rand: () => number = Math.random): Record<number, string[]> {
  const out: Record<number, string[]> = {};
  board.rounds.forEach((round, r) => {
    if (settings.dailyDoublePlacement === "author") {
      out[r] = round.categories.flatMap((c) => c.clues.filter((q) => q.dailyDouble && isPlayable(q)).map((q) => q.id));
      return;
    }
    const count = round.kind === "double" ? settings.dailyDoublesDouble : settings.dailyDoublesSingle;
    out[r] = pickDailyDoubles(round, count, rand);
  });
  return out;
}
