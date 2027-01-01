import { gameNow } from "@/shared/clock";
import { findClue, isPlayable, type Media } from "@/shared/board";
import type { Drawing } from "@/shared/strokes";
import type { BoardTheme } from "@/shared/theme";
import { historyItems } from "./history";
import { computeAwards, currentStreaks, type Award } from "./awards";
import { audienceMembers, beforeStart, contestantOf, finalWagersMissing, maxDailyDoubleWager, maxFinalWager, roundComplete, vipOf, voters } from "./reducer";
import { type FinalStage, type GameState, type LogEntry, type RulingFix, type Settings, type Team, type Timer, type Screen, type ClueStage } from "./types";

/**
 * What each audience is allowed to see. Display and player views never
 * contain clue answers (or unopened clue text) until they are revealed.
 */
export type Audience = "host" | "display" | "player";

export interface BoardCellView {
  id: string;
  value: number;
  used: boolean;
  playable: boolean;
  /** host only */
  text?: string;
  answer?: string;
  dailyDouble?: boolean;
  media?: Media | null;
}

export interface PlayerView {
  id: string;
  name: string;
  signature: Drawing | null;
  signatureHidden: boolean;
  teamId: string | null;
  index: number;
  removed: boolean;
  banned: boolean;
  bot: boolean;
  /** Small doodle next to the name (hidden together with the signature). */
  avatar: Drawing | null;
}

export interface AudienceView {
  count: number;
  /** contestant id -> how many audience members are cheering for them */
  cheers: Record<string, number>;
  /** host only */
  members?: { id: string; name: string }[];
}

export interface AllPlayView {
  stage: "writing" | "judging";
  endsAt: number;
  hasAnswer: Record<string, boolean>;
  judged: Record<string, boolean>;
  /** Everything for the host; for others only judged entries (all once the answer is revealed). */
  answers: Record<string, Drawing>;
  typed: Record<string, string>;
}

export interface ClueView {
  id: string;
  value: number;
  category: string;
  stage: ClueStage;
  /** null while a Daily Double wager is pending (display/player). */
  text: string | null;
  media: Media | null;
  answer: string | null;
  answerMedia: Media | null;
  answering: string | null;
  buzzes: { playerId: string; at: number }[];
  /** When the buzzers opened (server clock), so screens can show each buzz's reaction time. */
  openedAt: number | null;
  attempted: string[];
  dailyDouble: null | { contestantId: string; wager: number | null; max: number };
  nobody: boolean;
  /** When buzzers will open on their own (autoUnlock setting), else null. */
  autoUnlockAt: number | null;
  allPlay: AllPlayView | null;
  /** Buzzers reopened after a wrong answer: the others can steal until the timer runs out. */
  steal: boolean;
  /** A practice buzz from the lobby: no clue, no points (absent on a real clue). */
  practice?: boolean;
  /** Hosts only: when the server goes back to the board by itself (absent: it will not). */
  returnAt?: number;
  /** The ruling that ended the clue: who, and the points won or lost (absent when it was only shown). */
  result?: { contestantId: string; correct: boolean; points: number };
}

/** What every screen shows where a clue would be during a practice buzz. */
export const PRACTICE_TEXT = "Practice buzz. Press as soon as your buzzer lights up. No points.";

export interface VoteView {
  kind: "clue" | "final";
  contestantId: string;
  playerId: string | null;
  endsAt: number;
  /** How many have voted, and how many of those said right (values only, never who). */
  votes: number;
  yes: number;
  /** How many people may vote. */
  voters: number;
  /** player audience: may this phone vote, and what it voted. */
  canVote: boolean;
  myVote: boolean | null;
  /** The correct response: for the people judging and the host only. */
  answer: string | null;
}

export interface FinalView {
  stage: FinalStage;
  category: string;
  text: string | null;
  media: Media | null;
  answer: string | null;
  answerMedia: Media | null;
  eligible: string[];
  order: string[];
  current: string | null;
  revealed: Record<string, { answer: boolean; judged: boolean | null; wager: boolean }>;
  /** Every revealed answer is on the big screen at once; off, only `current`. */
  wall: boolean;
  /** The host put the correct response on the big screen. */
  answerShown: boolean;
  /** who has locked in a wager / an answer (no values) */
  hasWager: Record<string, boolean>;
  hasAnswer: Record<string, boolean>;
  /** Before the timer starts: who the Final still waits on for a wager. The host cannot go on until it is empty. */
  waitingOn: string[];
  /** Contestants the host marked as "no wager" (they play for $0). */
  noWager: Record<string, boolean>;
  /** values: everything for host; only revealed entries for others */
  answers: Record<string, Drawing>;
  typed: Record<string, string>;
  wagers: Record<string, number>;
  endsAt: number | null;
}

export interface HistoryItemView {
  seq: number;
  at: number;
  label: string;
  by: string;
  undone: boolean;
  player: boolean;
  /** A ruling or a change of score. */
  points?: boolean;
  /** A ruling whose clue is over: how it stands, and what it can be changed to. */
  ruling?: { now: RulingFix; can: RulingFix[] };
}

export interface GameView {
  audience: Audience;
  code: string;
  /** Hosts only: stands in for the room code in the watch, overlay and audience links. */
  watchToken: string | null;
  /** Database id, used for the public results link. */
  gameId: string | null;
  title: string;
  /** The board's colours and lettering, or null for the classic look. */
  theme: BoardTheme | null;
  phase: GameState["phase"];
  /** A break mid-game: every screen shows the lobby (games, the way in, scores) until the host carries on. */
  onBreak: boolean;
  settings: Settings;
  rounds: { name: string; kind: "single" | "double" }[];
  roundIndex: number;
  roundComplete: boolean;
  hasFinal: boolean;
  board: { values: number[]; categories: { id: string; name: string; clues: BoardCellView[] }[] } | null;
  players: PlayerView[];
  teams: Team[];
  scores: Record<string, number>;
  controlId: string | null;
  clue: ClueView | null;
  final: FinalView | null;
  timer: Timer | null;
  paused: boolean;
  screen: Screen;
  announcement: { text: string; at: number } | null;
  showJoinQr: boolean;
  lobbyLocked: boolean;
  /** The player who may start the game from their phone (null when that setting is off). */
  vipId: string | null;
  /** Lobby countdown: when the game starts by itself. */
  startingAt: number | null;
  crowd: AudienceView;
  version: number;
  serverNow: number;
  /** player audience only */
  me?: {
    playerId: string;
    name: string;
    /** Watching only (not in `players`). */
    audience: boolean;
    cheerFor: string | null;
    contestantId: string | null;
    lockedUntil: number;
    canBuzz: boolean;
    finalEligible: boolean;
    finalMaxWager: number;
    finalWager: number | null;
    /** The host marked this contestant as "no wager". */
    finalNoWager: boolean;
    finalAnswer: Drawing | null;
    finalTyped: string | null;
    allPlayAnswer: Drawing | null;
    allPlayTyped: string | null;
    /** Team games: which teammate last wrote the team's answer or set its wager (their id; may be this player). */
    answerBy?: string | null;
    wagerBy?: string | null;
  };
  /** Set once the game is finished. */
  awards: Award[] | null;
  /** contestant id -> right answers in a row right now (2 or more only). */
  streaks: Record<string, number>;
  /** An answer being judged by the players (vote judging). */
  vote: VoteView | null;
  /** host audience only */
  host?: {
    /** The last 300 steps and every ruling before them. Empty unless the host screen has the history open (it is only sent then). */
    history: HistoryItemView[];
    dailyDoubles: Record<number, string[]>;
    bannedNames: string[];
  };
}

export function buildView(
  s: GameState,
  ctx: { audience: Audience; code: string; title: string; playerId?: string; log?: LogEntry[]; now?: number; gameId?: string; watchToken?: string; returnAt?: number },
): GameView {
  const isHost = ctx.audience === "host";
  const round = s.board.rounds[s.roundIndex];
  const dd = new Set(s.dailyDoubles[s.roundIndex] ?? []);

  const board =
    beforeStart(s) && !isHost
      ? null
      : round
        ? {
            values: round.values,
            categories: round.categories.map((cat) => ({
              id: cat.id,
              name: cat.name,
              clues: cat.clues.map((q, row) => {
                const cell: BoardCellView = {
                  id: q.id,
                  value: round.values[row] ?? 0,
                  used: !!s.used[q.id],
                  playable: isPlayable(q),
                };
                if (isHost) {
                  cell.text = q.text;
                  cell.answer = q.answer;
                  cell.dailyDouble = dd.has(q.id);
                  cell.media = q.media ?? null;
                }
                return cell;
              }),
            })),
          }
        : null;

  let clue: ClueView | null = null;
  if (s.clue) {
    const c = s.clue;
    const found = findClue(s.board, c.id);
    const revealed = c.stage === "revealed";
    const ddPending = !!c.dailyDouble && c.dailyDouble.wager === null;
    const showText = isHost || !ddPending;
    clue = {
      id: c.id,
      value: c.value,
      category: c.practice ? "Practice" : (found?.category.name ?? ""),
      stage: c.stage,
      text: showText ? (c.practice ? PRACTICE_TEXT : (found?.clue.text ?? "")) : null,
      media: showText ? (found?.clue.media ?? null) : null,
      answer: isHost || revealed ? (found?.clue.answer ?? "") : null,
      answerMedia: isHost || revealed ? (found?.clue.answerMedia ?? null) : null,
      answering: c.answering,
      // A phone shows who got in, by how much, and where its own press came. The rest of the
      // order is for the host and the big screen: a dozen late thumbs are not sent to every phone.
      buzzes: ctx.audience === "player" ? c.buzzes.filter((b, i) => i < 2 || b.playerId === ctx.playerId) : c.buzzes,
      openedAt: c.openedAt,
      attempted: c.attempted,
      dailyDouble: c.dailyDouble
        ? { ...c.dailyDouble, max: c.dailyDouble.contestantId ? maxDailyDoubleWager(s, c.dailyDouble.contestantId) : 0 }
        : null,
      nobody: c.nobody,
      autoUnlockAt: c.stage === "reading" ? (c.autoUnlockAt ?? null) : null,
      allPlay: null,
      steal: !!c.steal && c.stage === "open" && s.timer?.label === "steal",
      ...(c.practice ? { practice: true } : {}),
      ...(isHost && ctx.returnAt ? { returnAt: ctx.returnAt } : {}),
      ...(c.result ? { result: c.result } : {}),
    };
    if (c.allPlay) {
      const ap = c.allPlay;
      const ids = new Set([...Object.keys(ap.answers), ...Object.keys(ap.typed)]);
      const answers: Record<string, Drawing> = {};
      const typed: Record<string, string> = {};
      for (const id of ids) {
        if (!isHost && !revealed && ap.judged[id] === undefined) continue;
        if (ap.answers[id]) answers[id] = ap.answers[id];
        if (ap.typed[id] !== undefined) typed[id] = ap.typed[id];
      }
      clue.allPlay = {
        stage: ap.stage,
        endsAt: ap.endsAt,
        hasAnswer: Object.fromEntries([...ids].map((id) => [id, true])),
        judged: ap.judged,
        answers,
        typed,
      };
    }
  }

  let final: FinalView | null = null;
  if (s.final && s.board.final) {
    const f = s.final;
    const fc = s.board.final;
    const textVisible = isHost || f.stage !== "category";
    const anyCorrectShown = Object.values(f.revealed).some((r) => r.judged === true);
    const answerVisible = isHost || f.stage === "done" || anyCorrectShown || f.answerShown;
    const answers: Record<string, Drawing> = {};
    const typed: Record<string, string> = {};
    const wagers: Record<string, number> = {};
    for (const id of f.eligible) {
      const r = f.revealed[id];
      if (isHost || r?.answer) {
        if (f.answers[id]) answers[id] = f.answers[id];
        if (f.typed[id] !== undefined) typed[id] = f.typed[id];
      }
      if ((isHost || r?.wager) && f.wagers[id] !== undefined) wagers[id] = f.wagers[id];
    }
    final = {
      stage: f.stage,
      category: fc.category,
      text: textVisible ? fc.text : null,
      media: textVisible ? (fc.media ?? null) : null,
      answer: answerVisible ? fc.answer : null,
      answerMedia: answerVisible ? (fc.answerMedia ?? null) : null,
      eligible: f.eligible,
      order: f.order,
      current: f.current,
      revealed: f.revealed,
      wall: !!f.wall,
      answerShown: f.answerShown,
      hasWager: Object.fromEntries(f.eligible.map((id) => [id, f.wagers[id] !== undefined])),
      hasAnswer: Object.fromEntries(f.eligible.map((id) => [id, !!f.answers[id] || !!f.typed[id]])),
      waitingOn: finalWagersMissing(s),
      noWager: Object.fromEntries(f.eligible.filter((id) => f.noWager?.[id]).map((id) => [id, true])),
      answers,
      typed,
      wagers,
      endsAt: f.endsAt,
    };
  }

  const players: PlayerView[] = s.playerOrder
    .map((id) => s.players[id])
    .filter((p) => p && !p.audience && (isHost || !p.removed))
    .map((p) => ({
      id: p.id,
      name: p.name,
      // Phones only get their own drawing (keeps broadcasts small on mobile data).
      signature:
        (p.signatureHidden && !isHost) || (ctx.audience === "player" && p.id !== ctx.playerId) ? null : p.signature,
      signatureHidden: p.signatureHidden,
      teamId: p.teamId,
      index: p.index,
      removed: p.removed,
      banned: p.banned,
      bot: !!p.bot,
      avatar: (p.signatureHidden && !isHost) || (ctx.audience === "player" && p.id !== ctx.playerId) ? null : (p.avatar ?? null),
    }));

  const watchers = audienceMembers(s);
  const cheers: Record<string, number> = {};
  for (const w of watchers) {
    const pick = s.audiencePicks[w.id];
    if (pick) cheers[pick] = (cheers[pick] ?? 0) + 1;
  }

  const view: GameView = {
    audience: ctx.audience,
    code: ctx.code,
    watchToken: ctx.watchToken ?? null,
    gameId: ctx.gameId ?? null,
    title: ctx.title,
    theme: s.board.theme ?? null,
    phase: s.phase,
    onBreak: s.onBreak,
    settings: s.settings,
    rounds: s.board.rounds.map((r) => ({ name: r.name, kind: r.kind })),
    roundIndex: s.roundIndex,
    roundComplete: roundComplete(s),
    hasFinal: !!s.board.final,
    board,
    players,
    teams: s.teams,
    scores: s.scores,
    controlId: s.controlId,
    clue,
    final,
    timer: s.timer,
    paused: s.paused,
    screen: s.screen,
    announcement: s.announcement,
    showJoinQr: s.showJoinQr,
    lobbyLocked: s.lobbyLocked,
    vipId: s.phase === "lobby" ? vipOf(s) : null,
    startingAt: s.phase === "lobby" ? s.startingAt : null,
    crowd: { count: watchers.length, cheers, ...(isHost ? { members: watchers.map((w) => ({ id: w.id, name: w.name })) } : {}) },
    version: s.version,
    serverNow: ctx.now ?? gameNow(),
    awards: s.phase === "finished" ? computeAwards(s) : null,
    streaks: currentStreaks(s),
    vote: null,
  };

  if (s.vote) {
    const v = s.vote;
    const who = voters(s, v);
    const canVote = ctx.audience === "player" && !!ctx.playerId && who.includes(ctx.playerId);
    const all = Object.values(v.votes);
    const answer = v.kind === "final" ? (s.board.final?.answer ?? "") : s.clue ? (findClue(s.board, s.clue.id)?.clue.answer ?? "") : "";
    view.vote = {
      kind: v.kind,
      contestantId: v.contestantId,
      playerId: v.playerId,
      endsAt: v.endsAt,
      votes: all.length,
      yes: all.filter(Boolean).length,
      voters: who.length,
      canVote,
      myVote: canVote ? (v.votes[ctx.playerId!] ?? null) : null,
      answer: isHost || canVote ? answer : null,
    };
  }

  if (ctx.audience === "player" && ctx.playerId) {
    const pid = ctx.playerId;
    const contestantId = contestantOf(s, pid);
    const c = s.clue;
    const lockedUntil = c?.lockouts[pid] ?? 0;
    const canBuzz =
      !!c &&
      !!contestantId &&
      !c.dailyDouble &&
      !c.allPlay &&
      c.stage === "open" &&
      !s.paused &&
      (s.settings.allowRebuzz || !c.attempted.includes(contestantId)) &&
      !c.buzzes.some((b) => b.playerId === pid);
    const f = s.final;
    view.me = {
      playerId: pid,
      name: s.players[pid]?.name ?? "",
      audience: !!s.players[pid]?.audience && !s.players[pid]?.removed,
      cheerFor: s.audiencePicks[pid] ?? null,
      contestantId,
      lockedUntil,
      canBuzz,
      finalEligible: !!f && !!contestantId && f.eligible.includes(contestantId),
      // Only during the Final: it follows the score, and a phone is not sent it with every point.
      finalMaxWager: f && contestantId ? maxFinalWager(s, contestantId) : 0,
      finalWager: f && contestantId ? (f.wagers[contestantId] ?? null) : null,
      finalNoWager: !!(f && contestantId && f.noWager?.[contestantId]),
      finalAnswer: f && contestantId ? (f.answers[contestantId] ?? null) : null,
      finalTyped: f && contestantId ? (f.typed[contestantId] ?? null) : null,
      allPlayAnswer: c?.allPlay && contestantId ? (c.allPlay.answers[contestantId] ?? null) : null,
      allPlayTyped: c?.allPlay && contestantId ? (c.allPlay.typed[contestantId] ?? null) : null,
      ...(s.settings.mode === "team" && contestantId && (f || c?.allPlay)
        ? { answerBy: (f ?? c?.allPlay)?.writers?.[contestantId] ?? null, wagerBy: f?.wagerers?.[contestantId] ?? null }
        : {}),
    };
  }

  if (isHost) {
    view.host = {
      history: ctx.log ? historyItems(ctx.log, s) : [],
      dailyDoubles: s.dailyDoubles,
      bannedNames: s.bannedNames,
    };
  }

  return view;
}
