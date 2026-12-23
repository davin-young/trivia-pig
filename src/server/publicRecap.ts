import { cache } from "react";
import { prisma } from "./db";
import { gameLog, gameSetup, gameSummary, summaryStandings } from "./gameAccess";
import { buildRecap, type Recap } from "./recap";
import { buildHighlights, type Highlight } from "./highlights";
import { replay } from "@/engine/reducer";
import type { Award } from "@/engine/awards";

/**
 * Everything the public recap and its share image show for a finished game, or null.
 * Shared by the page, its metadata and the image, and cached per request.
 * Nothing here carries clue text or answers.
 */
export const loadPublicRecap = cache(async (id: string) => {
  if (!/^[a-z0-9]{10,40}$/i.test(id)) return null;
  const game = await prisma.game.findUnique({ where: { id } });
  if (!game || game.status !== "FINISHED") return null;
  const standings = summaryStandings(gameSummary(game));
  const awards = (((game.state ?? {}) as { awards?: Award[] }).awards ?? []).filter((a) => a && typeof a.title === "string");
  let recap: Recap | null = null;
  let highlights: Highlight[] = [];
  try {
    const state = replay(gameSetup(game), gameLog(game));
    recap = buildRecap(state);
    highlights = buildHighlights(state);
  } catch {
    // An old or damaged log: the standings still stand on their own.
  }
  return { title: game.boardTitle, finishedAt: game.finishedAt, standings, awards, recap, highlights };
});
