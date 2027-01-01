import { z } from "zod";
import type { BoardContent } from "@/shared/board";
import type { Drawing } from "@/shared/strokes";

/** Ceilings that apply while the host leaves maxPlayers / maxAudience at 0. */
export const HARD_MAX_PLAYERS = 500;
export const HARD_MAX_AUDIENCE = 5000;

export const settingsSchema = z.object({
  mode: z.enum(["solo", "team"]).default("solo"),
  /** 0 means no limit of the host's own (the default); HARD_MAX_PLAYERS still applies. */
  maxPlayers: z.number().int().min(0).max(100000).default(0),
  /** 0 means no limit (the default). */
  maxTeams: z.number().int().min(0).max(100000).default(0),
  allowLateJoin: z.boolean().default(true),
  /** Seconds a buzzed-in player has to answer (0 = no timer). */
  answerTimerSec: z.number().int().min(0).max(120).default(8),
  /** Penalty for buzzing before buzzers unlock (0 = off). */
  earlyBuzzLockoutMs: z.number().int().min(0).max(5000).default(250),
  /** Can a player/team that answered wrong buzz again on the same clue? */
  allowRebuzz: z.boolean().default(false),
  /** After a wrong answer, everyone else gets this many seconds to steal before the answer is shown (0 = no limit). */
  stealSec: z.number().int().min(0).max(30).default(6),
  /** Compensate for each phone's network latency so the first *press* wins, not the first packet. */
  fairBuzz: z.boolean().default(true),
  /**
   * With fairBuzz: the longest the server holds the first press, in ms, in case an earlier one is
   * still on its way from a slower phone. Usually it is decided much sooner (as soon as every
   * other phone has been heard from). Longer is fairer to a phone on a bad link and slower for everyone.
   */
  buzzMaxWaitMs: z.number().int().min(0).max(300).default(150),
  /** Open the buzzers automatically once the clue has had time to be read aloud. */
  autoUnlock: z.boolean().default(false),
  /** Go back to the board by itself this many seconds after an answer is shown (0 = the host does it). */
  autoReturnSec: z.number().int().min(0).max(60).default(0),
  /** Everyone answers: every clue opens for all players to write an answer, with no buzzer race. */
  everyoneAnswers: z.boolean().default(false),
  /** Seconds everyone gets to write on an all-play clue. */
  allPlayTimerSec: z.number().int().min(5).max(180).default(30),
  /** Let players send emoji reactions to the big screen. */
  reactions: z.boolean().default(true),
  dailyDoublePlacement: z.enum(["author", "random"]).default("author"),
  /** Random placement: how many Daily Doubles per round, by round kind. */
  dailyDoublesSingle: z.number().int().min(0).max(5).default(1),
  dailyDoublesDouble: z.number().int().min(0).max(5).default(2),
  finalTimerSec: z.number().int().min(10).max(300).default(30),
  /** Final: everyone plays, whatever their score. Off: only contestants with a positive score. */
  finalEveryone: z.boolean().default(true),
  /**
   * Final: a wager can be any amount, so a contestant with nothing can still bet their way to the
   * win. Off (the rule of the show): no more than the contestant's score.
   */
  finalAnyWager: z.boolean().default(false),
  multiColor: z.boolean().default(true),
  /** The first player to join can start the game from their phone. Off unless the host turns it on. */
  vipStart: z.boolean().default(false),
  /** Lobby games: quick phone games on the big screen while the room waits. */
  lobbyGame: z.boolean().default(true),
  /** Seconds of "starting in..." on the big screen before the board appears (0 = start at once). */
  startCountdownSec: z.number().int().min(0).max(30).default(5),
  /** Let people watch as audience: they react and cheer but do not buzz or score. */
  audience: z.boolean().default(true),
  /** Most people allowed in the audience (0 = no limit of the host's own; HARD_MAX_AUDIENCE still applies). */
  maxAudience: z.number().int().min(0).max(100000).default(0),
  /** Watch link: people can follow the game on their own screen without joining. */
  spectators: z.boolean().default(true),
  /** Offer a small doodle avatar next to the drawn name. */
  avatars: z.boolean().default(true),
  /** Family friendly: drawings stay hidden on the big screen until the host approves them. */
  familyMode: z.boolean().default(false),
  /** A player whose phone died can take their seat back by picking their name. */
  reclaimSeats: z.boolean().default(true),
  /** Multiplies every timer (1 = normal, 2 = twice as long). */
  timerScale: z.number().min(1).max(3).default(1),
  /** Show a text caption on the big screen for each sound cue. */
  captions: z.boolean().default(false),
  /** The big screen reads each clue aloud in the browser's voice. */
  readAloud: z.boolean().default(false),
  /** The server runs the game by itself: clues get picked, buzzers open, the game moves on. */
  autoHost: z.boolean().default(false),
  /** Who decides right or wrong: the host, or the other players voting on their phones. */
  judging: z.enum(["host", "vote"]).default("host"),
  /** Streamer mode: keep the room code and QR off the big screen. */
  hideCode: z.boolean().default(false),
  /** Keep the join QR code on the big screen while the game is played (bottom left). Off: it goes away when the game starts. */
  joinQrInGame: z.boolean().default(false),
  sound: z
    .object({
      master: z.number().min(0).max(1).default(0.8),
      muted: z.boolean().default(false),
      music: z.boolean().default(true),
      sfx: z.boolean().default(true),
      playerBuzzSound: z.boolean().default(true),
    })
    .default({ master: 0.8, muted: false, music: true, sfx: true, playerBuzzSound: true }),
});
export type Settings = z.infer<typeof settingsSchema>;
export const DEFAULT_SETTINGS: Settings = settingsSchema.parse({});

/** The same fields, all optional and with no defaults: zod 4's .partial() still fills in defaults. */
function withoutDefaults<T extends z.ZodRawShape>(shape: T) {
  const out: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(shape)) out[k] = ((v instanceof z.ZodDefault ? v.unwrap() : v) as z.ZodType).optional();
  return out as { [K in keyof T]: z.ZodOptional<T[K] extends z.ZodDefault<infer I> ? I : T[K]> };
}

/**
 * A change to some settings. Only the fields sent are present after parsing, so changing one
 * setting (or starting a game with a few) never resets the others to their defaults.
 */
export const settingsPatchSchema = z.object({
  ...withoutDefaults(settingsSchema.shape),
  sound: z.object(withoutDefaults(settingsSchema.shape.sound.unwrap().shape)).optional(),
});

/**
 * The settings of a saved game. A game saved before a rule became a setting keeps the rule it
 * was played under, so its log replays to the same result: the Final was for positive scores
 * only, with wagers up to the score.
 */
export function storedSettings(raw: unknown): Settings {
  const saved = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return settingsSchema.parse({ finalEveryone: false, finalAnyWager: false, ...saved });
}

export interface Setup {
  board: BoardContent;
  settings: Settings;
  /** Started as a quick game, so the next game in the same room is cut the same way. The engine does not look at it. */
  quick?: boolean;
}

export interface Player {
  id: string;
  name: string;
  signature: Drawing | null;
  signatureHidden: boolean;
  teamId: string | null;
  joinedAt: number;
  /** 0-based join index, used for per-player buzz tones and colors. */
  index: number;
  removed: boolean;
  banned: boolean;
  /** Practice bot driven by the server (rehearsal mode). */
  bot?: boolean;
  /** Small doodle shown next to the name. */
  avatar?: Drawing | null;
  /** Watching only: can react and cheer, never buzzes or scores. */
  audience?: boolean;
}

export interface Team {
  id: string;
  name: string;
  color: string;
}

export interface ScoreEvent {
  seq: number;
  contestantId: string;
  delta: number;
  clueId: string | null;
  round: number | null;
  kind: "correct" | "incorrect" | "dd-correct" | "dd-incorrect" | "final-correct" | "final-incorrect" | "adjust";
  at: number;
}

/** What a ruling can be changed to later in the game. "none": no points either way. */
export type RulingFix = "right" | "wrong" | "none";
/** What kind of ruling it was: a wrong all-play answer costs nothing, the others cost what they are worth. */
export type RulingKind = "clue" | "dd" | "allplay" | "final";

export interface Timer {
  startedAt: number;
  endsAt: number;
  label: string;
}

export type ClueStage = "reading" | "open" | "answering" | "revealed";

export interface ActiveClue {
  id: string;
  round: number;
  value: number;
  stage: ClueStage;
  /** Every buzz while the clue is live, in server-arrival order. */
  buzzes: { playerId: string; at: number }[];
  /** The player currently answering. */
  answering: string | null;
  /** Contestants (players or teams) who already answered wrong. */
  attempted: string[];
  /** playerId -> timestamp until which buzzes are ignored (early-buzz penalty). */
  lockouts: Record<string, number>;
  dailyDouble: null | { contestantId: string; wager: number | null };
  /** Set by "nobody got it": the display shows the answer and the server returns to the board. */
  nobody: boolean;
  /** When the buzzers last opened (for reaction-time stats). */
  openedAt: number | null;
  /** With the autoUnlock setting: when the server will open the buzzers. */
  autoUnlockAt: number | null;
  /** All-play clue: every contestant writes an answer instead of buzzing. */
  allPlay: AllPlayState | null;
  /** Someone answered wrong and the others may steal (optional: older saved states lack it). */
  steal?: boolean;
  /**
   * A practice buzz in the lobby: the real buzzer on every phone, with no clue from the board,
   * no points and nothing kept for the results. Closing it goes back to the lobby.
   */
  practice?: boolean;
  /**
   * The ruling that ended the clue: who it was about and the points it won or lost them.
   * Not there when the answer was shown without one.
   */
  result?: { contestantId: string; correct: boolean; points: number };
}

/** The id a practice buzz goes by where a clue id is expected (the buzzer's messages, the event log). */
export const PRACTICE_CLUE_ID = "practice";

/** Players judging an answer on their phones (the "vote" judging setting). */
export interface Vote {
  kind: "clue" | "final";
  /** The contestant being judged. */
  contestantId: string;
  /** The player who buzzed in (clue votes; null for Daily Doubles and Final). */
  playerId: string | null;
  endsAt: number;
  /** playerId -> voted "right" */
  votes: Record<string, boolean>;
}

export interface AllPlayState {
  stage: "writing" | "judging";
  endsAt: number;
  answers: Record<string, Drawing>;
  typed: Record<string, string>;
  /** Team games: teamId -> the player who last wrote the team's answer (optional: older saved states lack it). */
  writers?: Record<string, string>;
  /** contestantId -> marked correct? (absent = not judged yet) */
  judged: Record<string, boolean>;
}

/** Per-player buzzer stats, kept for the post-game awards. */
export interface BuzzStat {
  wins: number;
  totalMs: number;
  fastestMs: number;
}

/** Every accepted buzz a player made after the buzzers opened, won or not (for the results page). */
export interface ReactionStat {
  buzzes: number;
  totalMs: number;
  fastestMs: number;
}

export type FinalStage = "category" | "clue" | "writing" | "closed" | "reveal" | "done";

export interface FinalState {
  stage: FinalStage;
  /** Contestants playing the Final: everyone, or with the finalEveryone setting off only those with a positive score. */
  eligible: string[];
  wagers: Record<string, number>;
  answers: Record<string, Drawing>;
  /** Typed fallback answers (players without a drawing surface). */
  typed: Record<string, string>;
  /** Team games: teamId -> the player who last wrote the team's answer, or set its wager (optional: older saved states lack them). */
  writers?: Record<string, string>;
  wagerers?: Record<string, string>;
  /** Contestants the host marked as "no wager": they play for $0 (optional: older saved states lack it). */
  noWager?: Record<string, true>;
  endsAt: number | null;
  /** Reveal order (lowest score first, like the show). */
  order: string[];
  /** Per-contestant reveal progress. */
  revealed: Record<string, { answer: boolean; judged: boolean | null; wager: boolean }>;
  current: string | null;
  /** Every answer is on the big screen at once. Off: one contestant at a time (`current`). */
  wall: boolean;
  /** The host put the correct response on the big screen (possible once answers are closed). */
  answerShown: boolean;
}

export type Screen = "none" | "blank" | "brb" | "scores";

export interface GameState {
  phase: "lobby" | "board" | "clue" | "final" | "finished";
  /**
   * A break in the middle of the game: every screen goes back to the lobby (lobby games, the
   * way in, everyone's score) until the host carries on. Only between clues.
   */
  onBreak: boolean;
  settings: Settings;
  board: BoardContent;
  roundIndex: number;
  /** clue ids that are Daily Doubles, per round index */
  dailyDoubles: Record<number, string[]>;
  used: Record<string, boolean>;
  players: Record<string, Player>;
  playerOrder: string[];
  teams: Team[];
  scores: Record<string, number>;
  controlId: string | null;
  clue: ActiveClue | null;
  final: FinalState | null;
  timer: Timer | null;
  paused: boolean;
  screen: Screen;
  announcement: { text: string; at: number } | null;
  showJoinQr: boolean;
  lobbyLocked: boolean;
  bannedNames: string[];
  scoreEvents: ScoreEvent[];
  /** Step number -> contestant, for the all-play answers ruled wrong: those move no points, so no score event says they happened. */
  allPlayWrong?: Record<number, string>;
  buzzStats: Record<string, BuzzStat>;
  /** Optional: games saved before it existed have none until their log is replayed. */
  reactions?: Record<string, ReactionStat>;
  /** An answer being judged by vote (optional: older saved states lack it). */
  vote?: Vote | null;
  /** Lobby countdown: when the game will start by itself (null = not counting down). */
  startingAt: number | null;
  /** audience member id -> the contestant they are cheering for */
  audiencePicks: Record<string, string>;
  startedAt: number | null;
  finishedAt: number | null;
  /** Monotonic counter of applied actions, used by clients to detect changes. */
  version: number;
}

// ---------------------------------------------------------------------------
// Actions. Everything here is fully resolved (timestamps, random picks, ids)
// so replaying the log is deterministic.
// ---------------------------------------------------------------------------

export type GameAction =
  // players
  /**
   * `carried`: a seat brought over from the game before. It was let in there, so no limit turns it
   * away here, and what the host decided about it still stands (drawing hidden or approved, banned).
   * `from`: the audience seat this player leaves to play (it goes in the same step).
   */
  | { type: "player/join"; playerId: string; name: string; signature: Drawing | null; teamId?: string | null; bot?: boolean; avatar?: Drawing | null; audience?: boolean; carried?: { hidden: boolean; banned?: boolean }; from?: string }
  | { type: "player/signature"; playerId: string; signature: Drawing | null; avatar?: Drawing | null }
  | { type: "player/cheer"; playerId: string; contestantId: string | null }
  /** `early`: the press was made before the buzzers opened and only arrived after (the phone stamps its presses). */
  | { type: "player/buzz"; playerId: string; early?: boolean }
  | { type: "player/finalWager"; playerId: string; amount: number }
  /** `whole`: this is all of the answer, so a drawing or words left out were erased. */
  | { type: "player/finalAnswer"; playerId: string; drawing: Drawing | null; typed?: string; whole?: boolean }
  | { type: "player/allPlayAnswer"; playerId: string; drawing: Drawing | null; typed?: string; whole?: boolean }
  /** Auto-host: the player in control picks the next clue on their phone. */
  | { type: "player/pick"; playerId: string; clueId: string }
  /** Auto-host: the Daily Double player wagers on their phone. */
  | { type: "player/ddWager"; playerId: string; amount: number }
  /** Vote judging: right or wrong. */
  | { type: "player/vote"; playerId: string; correct: boolean }
  // lobby & management
  | { type: "settings/update"; settings: Partial<Settings> }
  | { type: "lobby/lock"; locked: boolean }
  | { type: "player/rename"; playerId: string; name: string }
  | { type: "player/resetSignature"; playerId: string }
  | { type: "player/hideSignature"; playerId: string; hidden: boolean }
  | { type: "player/kick"; playerId: string }
  | { type: "player/ban"; playerId: string }
  | { type: "player/restore"; playerId: string }
  | { type: "team/create"; teamId: string; name: string; color: string; carried?: boolean }
  | { type: "team/rename"; teamId: string; name: string }
  | { type: "team/delete"; teamId: string }
  | { type: "team/assign"; playerId: string; teamId: string | null }
  | { type: "team/autoBalance"; assignments: Record<string, string> }
  | { type: "game/countdown"; endsAt: number }
  | { type: "game/countdownCancel" }
  | { type: "game/start"; dailyDoubles: Record<number, string[]> }
  // clue flow
  /** A practice buzz in the lobby (again while one is up: a fresh go). */
  | { type: "practice/start" }
  | { type: "clue/open"; clueId: string; allPlay?: boolean }
  | { type: "allPlay/close" }
  | { type: "allPlay/judge"; contestantId: string; correct: boolean }
  | { type: "buzzers/unlock" }
  | { type: "buzzers/lock" }
  | { type: "clue/judge"; correct: boolean; playerId?: string }
  | { type: "clue/reveal" }
  | { type: "clue/nobody" }
  | { type: "clue/close" }
  | { type: "dd/wager"; amount: number; contestantId?: string }
  | { type: "clue/skip"; clueId: string }
  | { type: "clue/setUsed"; clueId: string; used: boolean }
  | { type: "clue/edit"; clueId: string; text?: string; answer?: string }
  | { type: "final/edit"; category?: string; text?: string; answer?: string }
  | { type: "control/set"; contestantId: string | null }
  | { type: "score/adjust"; contestantId: string; delta: number }
  | { type: "score/set"; contestantId: string; score: number }
  /** An earlier ruling (step `seq`) was not right after all: its points are changed, and no other step is replayed differently. */
  | { type: "ruling/fix"; seq: number; to: RulingFix; contestantId: string; clueId: string | null; kind: RulingKind; amount: number }
  // presentation
  | { type: "game/pause"; paused: boolean }
  | { type: "screen/set"; screen: Screen }
  | { type: "announce"; text: string | null }
  | { type: "qr/show"; show: boolean }
  | { type: "timer/start"; seconds: number; label?: string }
  | { type: "timer/stop" }
  // rounds
  | { type: "round/set"; index: number }
  | { type: "final/start" }
  | { type: "final/showClue" }
  | { type: "final/startTimer" }
  | { type: "final/close" }
  | { type: "final/reveal"; contestantId: string }
  /** Put every answer on the big screen at once (the quick way through a big room). */
  | { type: "final/revealAll" }
  | { type: "final/judge"; contestantId: string; correct: boolean }
  | { type: "final/showWager"; contestantId: string }
  | { type: "final/hostWager"; contestantId: string; amount: number }
  | { type: "final/noWager"; contestantId: string }
  | { type: "final/showAnswer"; show: boolean }
  | { type: "break/set"; on: boolean }
  | { type: "game/end" }
  | { type: "board/resetUsed" };

export type ActionType = GameAction["type"];

export interface LogEntry {
  seq: number;
  at: number;
  /** Who issued it: "player:<id>", "host:<userId>", or "system". */
  by: string;
  action: GameAction;
  undone?: boolean;
}

/** Actions that come from players. Hidden from the host's undo list by default. */
export const PLAYER_ACTIONS: ReadonlySet<ActionType> = new Set([
  "player/join",
  "player/signature",
  "player/buzz",
  "player/finalWager",
  "player/finalAnswer",
  "player/allPlayAnswer",
  "player/cheer",
  "player/pick",
  "player/ddWager",
  "player/vote",
]);
