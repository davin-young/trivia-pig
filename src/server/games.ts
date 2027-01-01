import type { Game, Prisma, User } from "@prisma/client";
import { boardContentSchema, type BoardContent } from "@/shared/board";
import { DEFAULT_SETTINGS, settingsSchema, type GameAction, type LogEntry, type Settings, type Setup } from "@/engine/types";
import { replay } from "@/engine/reducer";
import { quickBoard } from "@/shared/quickBoard";
import { prisma } from "./db";
import { gameCode } from "./crypto";
import { gameLog, gameSetup, gameSummary } from "./gameAccess";
import { summarize } from "./live";
import { wasPlayed } from "./played";

export function userDefaults(user: Pick<User, "gameDefaults">): Settings {
  const parsed = settingsSchema.safeParse(user.gameDefaults ?? {});
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

/** The choices in the "Start game" dialog. */
export interface GameKind {
  teams: boolean;
  everyone: boolean;
}

/** What the host saved as their defaults for them; null when they never saved any (one other setting may have been). */
export function savedKind(user: Pick<User, "gameDefaults">): GameKind | null {
  const saved = user.gameDefaults;
  if (!saved || typeof saved !== "object" || !("mode" in saved || "everyoneAnswers" in saved)) return null;
  const d = userDefaults(user);
  return { teams: d.mode === "team", everyone: d.everyoneAnswers };
}

/** The newest game of this host that was really played, whole. */
export async function lastPlayedGame(ownerId: string): Promise<Game | null> {
  const recent = await prisma.game.findMany({
    where: { ownerId, status: "FINISHED", finishedAt: { not: null } },
    orderBy: { finishedAt: "desc" },
    take: 20,
    select: { id: true, state: true },
  });
  const last = recent.find((g) => wasPlayed(gameSummary(g)));
  return last ? prisma.game.findUnique({ where: { id: last.id } }) : null;
}

/** How a game was played, in the words of the "Same as last time" button. */
export function gameKind(game: Game): GameKind & { quick: boolean; teamCount: number; special: string[] } {
  const setup = gameSetup(game);
  const { settings: s, teams } = replay(setup, gameLog(game));
  // Settings that make for an odd evening when they come back unannounced.
  const special = [
    s.hideCode && "streamer mode",
    s.familyMode && "family friendly",
    s.autoHost && "runs by itself",
    s.judging === "vote" && "players vote on answers",
    s.sound.muted && "sound off",
  ].filter((x): x is string => !!x);
  return { teams: s.mode === "team", everyone: s.everyoneAnswers, quick: !!setup.quick, teamCount: s.mode === "team" ? teams.length : 0, special };
}

async function freeCode(): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const code = gameCode(5);
    const clash = await prisma.game.findFirst({ where: { code, status: { not: "FINISHED" } }, select: { id: true } });
    if (!clash) return code;
  }
  throw new Error("Couldn't allocate a game code");
}

export async function createGame(opts: {
  ownerId: string;
  boardId: string | null;
  title: string;
  content: BoardContent;
  settings: Settings;
  initialLog?: LogEntry[];
  /** Cut the board to a quick game, and remember that it was. */
  quick?: boolean;
}) {
  const board = boardContentSchema.parse(opts.content);
  const setup: Setup = { board: opts.quick ? quickBoard(board) : board, settings: opts.settings, ...(opts.quick ? { quick: true } : {}) };
  const log = opts.initialLog ?? [];
  const state = replay(setup, log);
  return prisma.game.create({
    data: {
      code: await freeCode(),
      ownerId: opts.ownerId,
      boardId: opts.boardId,
      boardTitle: opts.title,
      setup: setup as unknown as Prisma.InputJsonValue,
      actions: log as unknown as Prisma.InputJsonValue,
      state: summarize(state) as unknown as Prisma.InputJsonValue,
    },
  });
}

/** Who comes along to the next game: everyone, or only the teams (last week's players are not in the room). */
export type Carry = "keep" | "drop";

/**
 * What the next game takes from this one: the settings in force when it ended (not the ones it
 * was created with: the host has changed some since), and the log that puts the teams, and with
 * "keep" the people, in its lobby with fresh scores.
 *
 * One setting does not come along: Final wagers of any amount. It lets someone with no points
 * bet their way past everyone, so it is chosen for a game (or saved as the host's default for new
 * ones), never inherited from the last one without a word.
 */
export function nextGameFrom(prevSetup: Setup, prevLog: LogEntry[], players: Carry = "keep"): { settings: Settings; log: LogEntry[] } {
  const s = replay(prevSetup, prevLog);
  s.settings = { ...s.settings, finalAnyWager: false };
  const log: LogEntry[] = [];
  const now = Date.now();
  const push = (action: GameAction) => log.push({ seq: log.length + 1, at: now, by: "system", action });
  for (const t of s.teams) push({ type: "team/create", teamId: t.id, name: t.name, color: t.color, carried: true });
  if (players === "drop") return { settings: s.settings, log };
  for (const id of s.playerOrder) {
    const p = s.players[id];
    if (!p || (p.removed && !p.banned)) continue;
    // One step for each seat, with everything the host decided about it, so an Undo in the new
    // lobby has no half of it to take back.
    const seat = { type: "player/join" as const, playerId: p.id, name: p.name, carried: p.banned ? { hidden: true, banned: true } : { hidden: p.signatureHidden } };
    if (p.audience) push({ ...seat, signature: null, audience: true });
    else if (p.banned) push({ ...seat, signature: null });
    else push({ ...seat, signature: p.signature, avatar: p.avatar ?? null, teamId: p.teamId, ...(p.bot ? { bot: true } : {}) });
  }
  return { settings: s.settings, log };
}
