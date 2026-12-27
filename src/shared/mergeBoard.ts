import type { BoardContent, Category, Clue, FinalClue, Round } from "./board";

/** Everything the editor saves for one board. */
export interface BoardDoc {
  title: string;
  description: string;
  tags: string[];
  folder: string;
  content: BoardContent;
}

export interface MergeResult {
  /** The merged board, or null when rounds, categories or rows were rearranged on both sides. */
  doc: BoardDoc | null;
  /** What both sides changed, in words ("Pig Tales $200 clue"). Empty when the merge is clean. */
  conflicts: string[];
}

type Side = "mine" | "theirs";

/** Same value, where a missing picture and `null` are the same thing. */
function same(a: unknown, b: unknown): boolean {
  if (a === b || (a ?? null) === (b ?? null)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => same(x[k], y[k]));
}

const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]));
const ids = (list: { id: string }[]) => list.map((x) => x.id);

const cluesOf = (c: BoardContent): Clue[] => c.rounds.flatMap((r) => r.categories.flatMap((k) => k.clues));

/** Thrown inside a merge when the two sides moved the same things around. */
class Rearranged extends Error {}

/**
 * Three-way merge: `base` is what both sides started from. A field that only one side changed
 * takes that side's value; the same goes for the order of rounds, categories and rows, so one
 * person can delete a category while the other types in a different one. A field that both changed
 * is a conflict: `prefer` says whose text goes in the merged board, and it is named in
 * `conflicts`. When it is not clear where every edited clue belongs, `doc` is null: this
 * function never drops an edit to make a merge work.
 */
export function mergeBoard(base: BoardDoc, mine: BoardDoc, theirs: BoardDoc, prefer: Side = "mine"): MergeResult {
  const conflicts: string[] = [];

  function pick<T>(b: T, m: T, t: T, where: string): T {
    if (same(m, t) || same(t, b)) return m;
    if (same(m, b)) return t;
    conflicts.push(where);
    return prefer === "mine" ? m : t;
  }

  /** The order of a list of ids: only one side may have changed it. */
  function order(b: string[], m: string[], t: string[]): string[] {
    if (same(m, t) || same(t, b)) return m;
    if (same(m, b)) return t;
    throw new Rearranged();
  }

  const baseClues = byId(cluesOf(base.content));
  const mineClues = byId(cluesOf(mine.content));
  const theirClues = byId(cluesOf(theirs.content));

  function clue(id: string, where: string): Clue {
    const b = baseClues.get(id);
    const m = mineClues.get(id);
    const t = theirClues.get(id);
    // On one side only: new there, or removed on the other side (checked at the end).
    if (!m || !t) return (m ?? t)!;
    const f = <K extends keyof Clue>(key: K, label: string) => pick(b?.[key], m[key], t[key], `${where} ${label}`) as Clue[K];
    return {
      id,
      text: f("text", "clue"),
      answer: f("answer", "answer"),
      media: f("media", "picture or sound"),
      answerMedia: f("answerMedia", "answer picture or sound"),
      dailyDouble: f("dailyDouble", "Daily Double"),
    };
  }

  const catsOf = (c: BoardContent) => byId(c.rounds.flatMap((r) => r.categories));
  const baseCats = catsOf(base.content);
  const mineCats = catsOf(mine.content);
  const theirCats = catsOf(theirs.content);

  function category(id: string, values: number[], where: string): Category {
    const b = baseCats.get(id);
    const m = mineCats.get(id);
    const t = theirCats.get(id);
    const one = (m ?? t)!;
    const list = m && t ? order(ids(b?.clues ?? []), ids(m.clues), ids(t.clues)) : ids(one.clues);
    const name = m && t ? pick(b?.name, m.name, t.name, `the category name ${m.name || t.name || where}`)! : one.name;
    return { id, name, clues: list.map((q, r) => clue(q, `${name || where} $${values[r] ?? "?"}`)) };
  }

  const baseRounds = byId(base.content.rounds);
  const mineRounds = byId(mine.content.rounds);
  const theirRounds = byId(theirs.content.rounds);

  function round(id: string, index: number): Round {
    const b = baseRounds.get(id);
    const m = mineRounds.get(id);
    const t = theirRounds.get(id);
    const one = (m ?? t)!;
    const both = !!m && !!t;
    const label = one.name || `Round ${index + 1}`;
    const values = both ? pick(b?.values, m.values, t.values, `${label}: the point values`)! : one.values;
    const cats = both ? order(ids(b?.categories ?? []), ids(m.categories), ids(t.categories)) : ids(one.categories);
    return {
      id,
      kind: both ? pick(b?.kind, m.kind, t.kind, `${label}: the round type`)! : one.kind,
      name: both ? pick(b?.name, m.name, t.name, `the round name ${label}`)! : one.name,
      values,
      categories: cats.map((c, i) => category(c, values, `Category ${i + 1}`)),
    };
  }

  function final(): FinalClue | null | undefined {
    const [b, m, t] = [base.content.final, mine.content.final, theirs.content.final];
    if (!b || !m || !t) return pick(b, m, t, "the final round");
    return {
      category: pick(b.category, m.category, t.category, "the final category"),
      text: pick(b.text, m.text, t.text, "the final clue"),
      answer: pick(b.answer, m.answer, t.answer, "the final answer"),
      media: pick(b.media, m.media, t.media, "the final clue's picture or sound"),
      answerMedia: pick(b.answerMedia, m.answerMedia, t.answerMedia, "the final answer's picture or sound"),
    };
  }

  try {
    const roundIds = order(ids(base.content.rounds), ids(mine.content.rounds), ids(theirs.content.rounds));
    const content: BoardContent = {
      rounds: roundIds.map(round),
      final: final(),
      theme: pick(base.content.theme, mine.content.theme, theirs.content.theme, "the board theme"),
    };
    // The server trims these two, which is not a change.
    const t = (s: string) => s.trim();
    const doc: BoardDoc = {
      title: t(base.title) === t(theirs.title) ? mine.title : pick(base.title, mine.title, theirs.title, "the board title"),
      description: pick(base.description, mine.description, theirs.description, "the description"),
      tags: pick(base.tags, mine.tags, theirs.tags, "the tags"),
      folder: t(base.folder) === t(theirs.folder) ? mine.folder : pick(base.folder, mine.folder, theirs.folder, "the folder"),
      content,
    };
    checkNothingLost(base.content, mine.content, theirs.content, content);
    return { doc, conflicts };
  } catch (e) {
    if (!(e instanceof Rearranged)) throw e;
    return { doc: null, conflicts: ["the rounds, categories or rows were rearranged in both places"] };
  }
}

/**
 * The safety net under the merge. Every clue, category and round that either side added or edited
 * must be in the result exactly once, and no category may be longer than its round's values (the
 * extra rows would be cut off). Otherwise the merge is refused.
 */
function checkNothingLost(base: BoardContent, mine: BoardContent, theirs: BoardContent, out: BoardContent) {
  const parts = (c: BoardContent) => ({
    clues: cluesOf(c),
    // Without what is inside, which is checked on its own.
    cats: c.rounds.flatMap((r) => r.categories.map((k) => ({ id: k.id, name: k.name }))),
    rounds: c.rounds.map((r) => ({ id: r.id, name: r.name, kind: r.kind, values: r.values })),
  });
  const [b, m, t, o] = [base, mine, theirs, out].map(parts);
  for (const key of ["clues", "cats", "rounds"] as const) {
    const was = byId<{ id: string }>(b[key]);
    const now = ids(o[key]);
    const have = new Set(now);
    if (have.size !== now.length) throw new Rearranged();
    for (const x of [...m[key], ...t[key]] as { id: string }[]) if (!have.has(x.id) && !same(x, was.get(x.id))) throw new Rearranged();
  }
  if (out.rounds.some((r) => r.categories.some((c) => c.clues.length > r.values.length))) throw new Rearranged();
  // A category that lost clues to a move on one side while the other side deleted it.
  const kept = new Set(ids(o.clues));
  const [mineHas, theirsHas] = [new Set(ids(m.clues)), new Set(ids(t.clues))];
  for (const q of b.clues) if (mineHas.has(q.id) && theirsHas.has(q.id) && !kept.has(q.id)) throw new Rearranged();
}
