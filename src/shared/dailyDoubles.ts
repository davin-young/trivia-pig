import { isPlayable, type Round } from "./board";

/** How many Daily Doubles a round normally has: one in the first, two in a double round. */
export const usualDailyDoubles = (round: Round) => (round.kind === "double" ? 2 : 1);

/**
 * Pick clues for Daily Doubles: lower rows more often (like the show), and not two in one
 * category while there is a choice. Used at game start and by "Place them for me" in the editor.
 */
export function pickDailyDoubles(round: Round, count: number, rand: () => number = Math.random): string[] {
  const candidates = round.categories.flatMap((c, ci) =>
    c.clues.map((q, row) => ({ id: q.id, ci, w: isPlayable(q) ? 1 + row : 0 })),
  );
  const picked: string[] = [];
  const usedCats = new Set<number>();
  for (let i = 0; i < count; i++) {
    let pool = candidates.filter((c) => c.w > 0 && !picked.includes(c.id) && !usedCats.has(c.ci));
    if (!pool.length) pool = candidates.filter((c) => c.w > 0 && !picked.includes(c.id));
    if (!pool.length) break;
    const total = pool.reduce((n, c) => n + c.w, 0);
    let x = rand() * total;
    let choice = pool[pool.length - 1];
    for (const c of pool) {
      x -= c.w;
      if (x <= 0) {
        choice = c;
        break;
      }
    }
    picked.push(choice.id);
    usedCats.add(choice.ci);
  }
  return picked;
}
