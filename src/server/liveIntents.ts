import type { Prisma } from "@prisma/client";
import { nanoid } from "nanoid";
import { activePlayers, resolveDailyDoubles } from "@/engine/reducer";
import type { GameAction, GameState, Settings } from "@/engine/types";
import { boardContentSchema, findClue } from "@/shared/board";
import { TEAM_COLORS, type HostIntent } from "@/shared/protocol";
import { prisma } from "./db";

/** Turn a validated host intent into a fully-resolved engine action. */
export function resolveIntent(s: GameState, boardId: string | null, intent: HostIntent): GameAction | null {
  // A practice buzz has nothing to judge or reveal (a laptop host's C / X / R / N keys land here).
  if (s.clue?.practice && (intent.type === "clue/judge" || intent.type === "clue/reveal" || intent.type === "clue/nobody")) return null;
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
    case "clue/judge":
      // Write down who it was for. Left out, a replay gives the ruling to whoever is answering
      // by then: undoing an earlier "wrong" handed the next player's points to the wrong person.
      return !intent.playerId && s.clue?.answering && !s.clue.dailyDouble ? { ...intent, playerId: s.clue.answering } : intent;
    case "clue/edit": {
      const { saveToBoard, ...rest } = intent;
      if (saveToBoard) void saveClueEditToBoard(boardId, rest.clueId, rest.text, rest.answer);
      return rest;
    }
    case "final/edit": {
      const { saveToBoard, ...rest } = intent;
      if (saveToBoard) void saveFinalEditToBoard(boardId, rest);
      return rest;
    }
    case "settings/update":
      return { type: "settings/update", settings: intent.settings as Partial<Settings> };
    default:
      return intent as GameAction;
  }
}

async function saveClueEditToBoard(boardId: string | null, clueId: string, text?: string, answer?: string) {
  if (!boardId) return;
  const board = await prisma.board.findUnique({ where: { id: boardId } });
  const parsed = board && boardContentSchema.safeParse(board.content);
  if (!parsed || !parsed.success) return;
  const found = findClue(parsed.data, clueId);
  if (!found) return;
  if (text !== undefined) found.clue.text = text;
  if (answer !== undefined) found.clue.answer = answer;
  await prisma.board.update({ where: { id: boardId }, data: { content: parsed.data as Prisma.InputJsonValue, rev: { increment: 1 } } });
}

async function saveFinalEditToBoard(boardId: string | null, edit: { category?: string; text?: string; answer?: string }) {
  if (!boardId) return;
  const board = await prisma.board.findUnique({ where: { id: boardId } });
  const parsed = board && boardContentSchema.safeParse(board.content);
  if (!parsed || !parsed.success || !parsed.data.final) return;
  Object.assign(parsed.data.final, Object.fromEntries(Object.entries(edit).filter(([, v]) => v !== undefined)));
  await prisma.board.update({ where: { id: boardId }, data: { content: parsed.data as Prisma.InputJsonValue, rev: { increment: 1 } } });
}
