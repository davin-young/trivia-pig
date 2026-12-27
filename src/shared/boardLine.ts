import type { BoardContent } from "./board";

/** Clues that have been written, over all rounds. */
export function countClues(content: BoardContent): number {
  return content.rounds.reduce((n, r) => n + r.categories.reduce((m, c) => m + c.clues.filter((q) => q.text.trim()).length, 0), 0);
}

/** One line about a shared board, for a link preview: who, how big, and the first categories. Never a clue. */
export function sharedBoardLine(content: BoardContent, owner: string): string {
  const rounds = content.rounds.length;
  const clues = countClues(content);
  const size = [`${rounds} round${rounds === 1 ? "" : "s"}`, `${clues} clue${clues === 1 ? "" : "s"}`, ...(content.final ? ["Final"] : [])].join(", ");
  const names = content.rounds.flatMap((r) => r.categories.map((c) => c.name.trim())).filter(Boolean);
  const some = names.slice(0, 4).join(", ");
  return `Shared by ${owner || "a host"}: ${size}.${some ? ` ${some}${names.length > 4 ? " and more" : ""}.` : ""}`;
}
