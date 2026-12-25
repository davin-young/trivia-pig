import type { Prisma } from "@prisma/client";
import { buzzSummary, gameLogText, type BuzzSummary } from "./buzzSummary";
import { prisma } from "./db";
import { logEvent } from "./log";

type GameRow = { id: string; code: string; status: string; createdAt: Date; finishedAt: Date | null; buzzSummary: unknown };

/** The summary from the event log as it stands now, or null when the log has nothing for this game. */
async function fromLog(game: GameRow): Promise<BuzzSummary | null> {
  const until = game.finishedAt ?? new Date();
  const text = await gameLogText(game.code, game.createdAt, until);
  return text ? buzzSummary(text, game.code, game.createdAt.getTime() - 60_000, until.getTime() + 3_600_000) : null;
}

async function keep(id: string, summary: BuzzSummary) {
  try {
    await prisma.game.update({ where: { id }, data: { buzzSummary: summary as unknown as Prisma.InputJsonValue } });
  } catch (err) {
    logEvent("game.summaryNotSaved", { id, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * "How the buzzer did" for the results page. A finished game shows the copy saved with it,
 * which outlives the event-log files (kept two weeks on the homelab). A game with no saved
 * copy (still running, or finished before copies were kept) is worked out from the log, and
 * a finished one is saved then.
 */
export async function buzzSummaryFor(game: GameRow): Promise<BuzzSummary | null> {
  const kept = game.buzzSummary as BuzzSummary | null;
  if (kept && game.status === "FINISHED") return kept;
  const fresh = await fromLog(game);
  if (fresh && game.status === "FINISHED") await keep(game.id, fresh);
  return fresh ?? kept ?? null;
}

/**
 * Works the summary out again and saves it with the game. The live game calls this a little
 * after the end, and again if the end was undone and the game finished a second time. Without
 * log files (LOG_DIR not set) there is nothing to build it from and nothing is touched.
 */
export async function keepBuzzSummary(id: string): Promise<void> {
  if (!process.env.LOG_DIR) return;
  try {
    const game = await prisma.game.findUnique({ where: { id }, select: { id: true, code: true, status: true, createdAt: true, finishedAt: true, buzzSummary: true } });
    if (!game || game.status !== "FINISHED") return;
    const fresh = await fromLog(game);
    if (fresh) await keep(id, fresh);
  } catch (err) {
    logEvent("game.summaryNotSaved", { id, error: err instanceof Error ? err.message : String(err) });
  }
}
