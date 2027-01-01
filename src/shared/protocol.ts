import { z } from "zod";
import { LOBBY_GAMES } from "./minigames";
import { drawingSchema } from "./strokeSchema";
import { REACTIONS, SOUNDBOARD } from "./lists";
import { settingsPatchSchema, settingsSchema } from "@/engine/types";

/**
 * Every socket message is validated against these schemas.
 * Host "intents" mirror engine actions, minus anything the server resolves
 * itself (ids, timestamps, random Daily Double placement, team balancing).
 */

/** Ids index plain objects in the engine, so the names that reach Object.prototype are refused. */
const id = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => v !== "__proto__" && v !== "constructor" && v !== "prototype", "Invalid id");
/** One press for many people. A room holds at most 500 players. */
const ids = z.array(id).min(1).max(500);
const shortText = z.string().max(2000);
const int = z.number().int().min(-10_000_000).max(10_000_000);

// The plain lists live in lists.ts, so pages can use them without the schemas (and the
// validation library) coming along. Server code can keep importing them from here.
export { BOT_NAMES, REACTIONS, SOUNDBOARD, TEAM_COLORS, type SoundboardId } from "./lists";

export const hostIntentSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("settings/update"), settings: settingsPatchSchema }),
  z.object({ type: z.literal("lobby/lock"), locked: z.boolean() }),
  z.object({ type: z.literal("player/rename"), playerId: id, name: z.string().min(1).max(40) }),
  z.object({ type: z.literal("player/resetSignature"), playerId: id }),
  z.object({ type: z.literal("player/hideSignature"), playerId: id, hidden: z.boolean() }),
  /** Approve the drawings the host can see waiting (their ids: one that arrives meanwhile is not approved unseen). */
  z.object({ type: z.literal("player/approveAll"), playerIds: ids }),
  z.object({ type: z.literal("player/kick"), playerId: id }),
  z.object({ type: z.literal("player/ban"), playerId: id }),
  z.object({ type: z.literal("player/restore"), playerId: id }),
  z.object({ type: z.literal("team/create"), name: z.string().min(1).max(40), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }),
  z.object({ type: z.literal("team/rename"), teamId: id, name: z.string().min(1).max(40) }),
  z.object({ type: z.literal("team/delete"), teamId: id }),
  z.object({ type: z.literal("team/assign"), playerId: id, teamId: id.nullable() }),
  z.object({ type: z.literal("team/autoBalance") }),
  /** Starts the countdown (or the game at once when `now` is set, the countdown is off, or it is already running). */
  z.object({ type: z.literal("game/start"), now: z.boolean().optional() }),
  z.object({ type: z.literal("game/cancelStart") }),
  z.object({ type: z.literal("practice/start") }),
  z.object({ type: z.literal("clue/open"), clueId: id, allPlay: z.boolean().optional() }),
  z.object({ type: z.literal("allPlay/close") }),
  z.object({ type: z.literal("allPlay/judge"), contestantId: id, correct: z.boolean() }),
  /** The same ruling for several answers at once ("mark the 12 that match right"). */
  z.object({ type: z.literal("allPlay/judgeMany"), contestantIds: ids, correct: z.boolean() }),
  z.object({ type: z.literal("bots/add"), count: z.number().int().min(1).max(8) }),
  z.object({ type: z.literal("bots/remove") }),
  z.object({ type: z.literal("buzzers/unlock") }),
  z.object({ type: z.literal("buzzers/lock") }),
  z.object({ type: z.literal("clue/judge"), correct: z.boolean(), playerId: id.optional() }),
  z.object({ type: z.literal("clue/reveal") }),
  z.object({ type: z.literal("clue/nobody") }),
  z.object({ type: z.literal("clue/close") }),
  z.object({ type: z.literal("dd/wager"), amount: int, contestantId: id.optional() }),
  z.object({ type: z.literal("clue/skip"), clueId: id }),
  z.object({ type: z.literal("clue/setUsed"), clueId: id, used: z.boolean() }),
  z.object({ type: z.literal("clue/edit"), clueId: id, text: shortText.optional(), answer: shortText.optional(), saveToBoard: z.boolean().optional() }),
  z.object({ type: z.literal("final/edit"), category: z.string().max(200).optional(), text: shortText.optional(), answer: shortText.optional(), saveToBoard: z.boolean().optional() }),
  z.object({ type: z.literal("control/set"), contestantId: id.nullable() }),
  z.object({ type: z.literal("score/adjust"), contestantId: id, delta: int }),
  z.object({ type: z.literal("score/set"), contestantId: id, score: int }),
  z.object({ type: z.literal("game/pause"), paused: z.boolean() }),
  z.object({ type: z.literal("screen/set"), screen: z.enum(["none", "blank", "brb", "scores"]) }),
  z.object({ type: z.literal("announce"), text: z.string().max(280).nullable() }),
  z.object({ type: z.literal("qr/show"), show: z.boolean() }),
  /** Up to half an hour: the label "break" counts down a break on the big screen. */
  z.object({ type: z.literal("timer/start"), seconds: z.number().int().min(1).max(1800), label: z.string().max(40).optional() }),
  z.object({ type: z.literal("timer/stop") }),
  z.object({ type: z.literal("round/set"), index: z.number().int().min(0).max(10) }),
  z.object({ type: z.literal("final/start") }),
  z.object({ type: z.literal("final/showClue") }),
  z.object({ type: z.literal("final/startTimer") }),
  z.object({ type: z.literal("final/close") }),
  z.object({ type: z.literal("final/reveal"), contestantId: id }),
  z.object({ type: z.literal("final/judge"), contestantId: id, correct: z.boolean() }),
  z.object({ type: z.literal("final/judgeMany"), contestantIds: ids, correct: z.boolean() }),
  z.object({ type: z.literal("final/showWager"), contestantId: id }),
  z.object({ type: z.literal("final/hostWager"), contestantId: id, amount: int }),
  /** Check a contestant off as "no wager": they play the Final for $0 and it stops waiting for them. */
  z.object({ type: z.literal("final/noWager"), contestantId: id }),
  z.object({ type: z.literal("final/revealAll") }),
  /** Reveal the wager of everyone already ruled on, and update their scores. */
  z.object({ type: z.literal("final/showWagerAll") }),
  z.object({ type: z.literal("final/showAnswer"), show: z.boolean() }),
  z.object({ type: z.literal("break/set"), on: z.boolean() }),
  z.object({ type: z.literal("game/end") }),
  z.object({ type: z.literal("board/resetUsed") }),
]);
export type HostIntent = z.infer<typeof hostIntentSchema>;

/** Intents a scorekeeper may send. Everything else needs host/co-host. */
export const SCOREKEEPER_INTENTS: ReadonlySet<HostIntent["type"]> = new Set([
  "clue/judge",
  "allPlay/judge",
  "allPlay/judgeMany",
  "score/adjust",
  "score/set",
  "dd/wager",
  "final/judge",
  "final/judgeMany",
  "final/showWager",
  "final/showWagerAll",
  "final/hostWager",
  "final/noWager",
  "control/set",
]);

export const handshakeSchema = z.object({
  role: z.enum(["display", "host", "player"]),
  /** The room code, or a watch token (longer) from a watch, overlay or audience link. */
  code: z.string().min(4).max(80).regex(/^[A-Za-z0-9]+$/),
  playerToken: z.string().min(10).max(100).optional(),
  /** A display that is only watching (the /watch link or a stream overlay), not the room's big screen. */
  watch: z.boolean().optional(),
  /** How this screen wants the state sent (WIRE_LEVEL in inkWire.ts). Left out by older screens. */
  wire: z.number().int().min(1).max(99).optional(),
});
export type Handshake = z.infer<typeof handshakeSchema>;

export const clientEvents = {
  "host:action": z.object({ action: hostIntentSchema }),
  "host:undo": z.object({ seq: z.number().int().positive(), undone: z.boolean().default(true) }),
  "host:undoLast": z.object({}),
  "host:backToLobby": z.object({}),
  /** Change a ruling from an earlier clue (its step in the history) without replaying the rest. */
  "host:fixRuling": z.object({ seq: z.number().int().positive(), to: z.enum(["right", "wrong", "none"]) }),
  /** Do not go back to the board by itself: the host is still talking about this answer. */
  "host:stay": z.object({}),
  /** Take back a Final ruling (and the points, if the wager was already shown) for one contestant. */
  "host:undoFinal": z.object({ contestantId: id }),
  /** Lobby games: pick one, switch shuffling, start a fresh round, or stop the round. */
  "host:minigame": z.object({ kind: z.enum(LOBBY_GAMES).optional(), mix: z.boolean().optional(), restart: z.boolean().optional(), stop: z.boolean().optional(), hide: z.string().max(40).optional() }),
  "host:sound": z.object({ id: z.enum(SOUNDBOARD) }),
  "player:join": z.object({
    name: z.string().trim().min(1).max(24),
    signature: drawingSchema.nullable(),
    teamId: id.nullable().optional(),
    avatar: drawingSchema.nullable().optional(),
    /** Join to watch instead of play. */
    audience: z.boolean().optional(),
  }),
  "player:signature": z.object({
    /** Left out: that part stays as it is. */
    signature: drawingSchema.nullable().optional(),
    avatar: drawingSchema.nullable().optional(),
    /** The typed name, when the player corrects it from the lobby. */
    name: z.string().trim().min(1).max(24).optional(),
  }),
  /** Team games: put yourself on a team (in the lobby, or at any time with no team). */
  "player:team": z.object({ teamId: id }),
  /** The VIP (first player in) starts the game from their phone. */
  "player:start": z.object({ cancel: z.boolean().optional() }),
  /** Audience: cheer for a contestant (null clears it). */
  "player:cheer": z.object({ contestantId: id.nullable() }),
  /** Seats whose phone is offline, for "that's me" on the join screen. */
  "player:seats": z.object({}),
  "player:reclaim": z.object({ playerId: id }),
  /**
   * A press. `c` is the clue it was for and `t` the moment it was made on the phone's own clock
   * (the server knows how that clock relates to its own). Left out by tabs from before an update.
   */
  "player:buzz": z.object({ c: id.optional(), t: z.number().finite().optional() }),
  /** Lobby games: taps since the last message, or (Count the pigs) the number picked. */
  "player:tap": z.object({
    n: z.number().int().min(1).max(10).optional(),
    pick: z.number().int().min(0).max(10_000_000).optional(),
    target: z.string().max(40).optional(),
    text: z.string().max(80).optional(),
    act: z.enum(["throw", "duck", "reload"]).optional(),
    x: z.number().min(-1).max(1).optional(),
    y: z.number().min(-1).max(1).optional(),
    dir: z.number().int().min(0).max(3).optional(),
    ink: drawingSchema.optional(),
  }),
  "player:finalWager": z.object({ amount: z.number().int().min(0).max(10_000_000) }),
  /** Auto-host: the player in control picks a clue. */
  "player:pick": z.object({ clueId: id }),
  /** The Daily Double wager, from the player who found it. */
  "player:ddWager": z.object({ amount: z.number().int().min(0).max(10_000_000) }),
  /** Vote judging: was the answer right? */
  "player:vote": z.object({ correct: z.boolean() }),
  /**
   * A written answer. `whole`: this is all of it, so a drawing or words left out were erased.
   * Without it (tabs from before an update) what is left out stays as it was.
   */
  "player:finalAnswer": z.object({ drawing: drawingSchema.nullable(), typed: z.string().max(200).optional(), whole: z.boolean().optional() }),
  "player:allPlayAnswer": z.object({ drawing: drawingSchema.nullable(), typed: z.string().max(200).optional(), whole: z.boolean().optional() }),
  "player:react": z.object({ emoji: z.enum(REACTIONS) }),
  /** Lock-screen alerts: this phone's Web Push subscription (null turns them off). */
  "player:push": z.object({
    subscription: z
      .object({ endpoint: z.string().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) })
      .nullable(),
  }),
  "presence:ping": z.object({}),
  /** This screen lost its place (a drawing it was only sent the number of): send the state whole. */
  "state:resync": z.object({}),
  /** A big screen says whether its sound can be heard (browsers keep a page silent until it is clicked). */
  "display:sound": z.object({ on: z.boolean() }),
  /** The host opened or closed the step history: it is only sent while it is open. */
  "host:history": z.object({ on: z.boolean() }),
  /** The host opened or closed the Speed panel: timing figures are only sent while it is open. */
  "host:diag": z.object({ on: z.boolean() }),
  /** A screen says how the clue that just ended went on its side, in ms (see PerfReport in client/gameLink.ts). */
  "client:perf": z.object({
    openLag: z.number().min(-60_000).max(600_000).optional(),
    armed: z.boolean().optional(),
    ack: z.number().min(0).max(60_000).optional(),
    result: z.number().min(0).max(60_000).optional(),
    paint: z.number().min(0).max(60_000).optional(),
    input: z.number().min(0).max(1000).optional(),
    clockErr: z.number().min(0).max(60_000).optional(),
    rtt: z.number().min(0).max(60_000).optional(),
  }),
  /**
   * A screen's own record of the clue that just ended, step by step (see Trail in
   * client/gameLink.ts). Sent a moment after the clue is over, never while a race is on.
   */
  "client:detail": z.object({
    clue: z.string().max(40),
    /** The first entry's time on the server's clock, by this screen's reckoning (null: it has not read that clock). */
    t0: z.number().min(0).max(1e14).nullable(),
    /** What this screen knows of the server's clock: plus or minus `err`, the best round trip `rtt`, times it started over. */
    clock: z.object({ err: z.number().min(0).max(1e7), rtt: z.number().min(0).max(1e7), resets: z.number().min(0).max(1e6) }).partial().optional(),
    /** Facts about the page and the device: cores, memory, kind of network, frame length. */
    page: z.record(z.string().max(12), z.union([z.number().min(-1e9).max(1e9), z.string().max(40), z.boolean()])).refine((v) => Object.keys(v).length <= 16).optional(),
    /** "Still not pressed" messages sent, and the longest gap between two (ms): the page's own timer running late. */
    beats: z.tuple([z.number().min(0).max(1e6), z.number().min(0).max(1e7)]).optional(),
    /** The entries: [ms since the first, what, ...figures]. */
    ev: z.array(z.array(z.union([z.number().min(-1e12).max(1e12), z.string().max(24), z.boolean(), z.null()])).min(2).max(6)).max(160),
    /** Entries left out because there were too many. */
    dropped: z.number().int().min(0).max(1e6).optional(),
  }),
} as const;
export type ClientEvent = keyof typeof clientEvents;
export type ClientPayload<E extends ClientEvent> = z.input<(typeof clientEvents)[E]>;

export type Ack = { ok: true; data?: unknown } | { ok: false; error: string };

export type PresenceStatus = "online" | "reconnecting" | "offline";
/**
 * How good a connected phone's link is, from the server's own round-trip probes. "fair": the
 * buzzer still makes up for all of it. "poor": slower than the buzzer can make up for, so this
 * player's presses can count as later than they were made.
 */
export type LinkGrade = "good" | "fair" | "poor";
/** The slowest recent round trip (ms) at which a link stops being "good", and at which it is "poor". */
export const LINK_FAIR_MS = 130;
export const LINK_POOR_MS = 300;
export function linkGrade(rttHighMs: number): LinkGrade {
  return rttHighMs >= LINK_POOR_MS ? "poor" : rttHighMs >= LINK_FAIR_MS ? "fair" : "good";
}
export interface PresenceView {
  display: PresenceStatus;
  displays: number;
  /** Browsers following along through the watch link or a stream overlay. */
  spectators: number;
  hosts: { role: string; count: number }[];
  players: Record<string, PresenceStatus>;
  /** Connected phones whose link has been measured (the worst of a player's phones when there are several). */
  links?: Record<string, LinkGrade>;
  /** A big screen is connected but none of them can be heard (sound not clicked on, or stopped). */
  displaySilent?: boolean;
  /** True while the server cannot write this game to the database (hosts only see this). */
  saveFailing?: boolean;
}

export type FxEvent = { cue: string; playerId?: string; id?: string };

// ------------------------------------------------------------------ timing figures

/** What a screen says about a clue once it is over (see PerfReport in client/gameLink.ts). All ms. */
export interface ScreenPerf {
  openLag?: number;
  armed?: boolean;
  ack?: number;
  result?: number;
  paint?: number;
  input?: number;
  clockErr?: number;
  rtt?: number;
}

/** Who got in on one opening of the buzzers, and how the decision went. */
export interface BuzzDecision {
  clue: string;
  winner: string | null;
  /** Presses that were in the decision. */
  held: number;
  /** First press arriving -> decided. */
  waitMs: number;
  /** How far the winner's press was ahead of the next one (null when alone). */
  marginMs: number | null;
  /** Presses dated by the phone's own stamp. */
  stamped: number;
}

/** The timing figures a host sees on the Speed panel. */
export interface DiagView {
  screens: {
    role: "display" | "host" | "player";
    playerId?: string;
    /** 3: a current screen. Lower: a tab from before an update. */
    wire: number;
    rtt: number;
    rttHigh: number;
    /** How well the server knows this screen's clock (ms), null when it does not. */
    clockErr: number | null;
    /** The most a press from this screen is dated before it arrived. */
    credit: number;
    /** Its page is hidden: decisions do not wait for it. */
    away?: boolean;
    perf: ScreenPerf | null;
  }[];
  decisions: BuzzDecision[];
  /** Bytes per message, by who it went to. */
  wire: Record<string, { n: number; mean: number; max: number; sum: number }>;
  broadcastMs: { p50: number; p90: number; max: number } | null;
  waitMs: { p50: number; p90: number; max: number } | null;
  /** How late the server's own timers ran (the worst in each two seconds): what a busy server adds to everything. */
  loopMs?: { p50: number; p90: number; max: number } | null;
}


export type { MiniView } from "./minigames";
