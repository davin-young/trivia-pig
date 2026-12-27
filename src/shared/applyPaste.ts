import { emptyClue, newId, normalizeRound, type BoardContent, type Category, type Clue, type FinalClue, type Round } from "./board";
import type { ParsedBoard } from "./parseBoardText";

/** What a paste does to the board: replace one round, replace everything, or only add what is missing. */
export type PasteMode = "round" | "board" | "fill";

export interface PasteResult {
  content: BoardContent;
  /** Text from the paste that this way of applying it leaves out. */
  skipped: string[];
}

const blank = (s: string | null | undefined) => !s?.trim();
const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const isBlankClue = (q: Clue) => blank(q.text) && blank(q.answer) && !q.media && !q.answerMedia;
const isBlankCategory = (c: Category) => blank(c.name) && c.clues.every(isBlankClue);
const isBlankFinal = (f: FinalClue | null | undefined) => !f || (blank(f.category) && blank(f.text) && blank(f.answer) && !f.media && !f.answerMedia);
const words = (...parts: (string | undefined)[]) => parts.filter((p) => !blank(p)).join(" | ");
const finalWords = (f: FinalClue) => words("Final", f.category, f.text, f.answer);

function roundWords(r: Round): string[] {
  return r.categories.flatMap((c) => {
    const clues = c.clues.filter((q) => !isBlankClue(q)).map((q) => words(c.name, q.text, q.answer));
    return clues.length ? clues : blank(c.name) ? [] : [c.name];
  });
}

/** Is there anything on this round that a paste would wipe? */
export const roundHasWork = (r: Round) => !r.categories.every(isBlankCategory);
export const boardHasWork = (c: BoardContent) => c.rounds.some(roundHasWork) || !isBlankFinal(c.final);

/** Put a parsed paste on the board. `tab` is the round being looked at. Nothing is dropped without being named. */
export function applyPaste(content: BoardContent, parsed: Pick<ParsedBoard, "content" | "valuesGiven">, mode: PasteMode, tab: number): PasteResult {
  const skipped: string[] = [];
  const from = parsed.content;
  const target = content.rounds[tab];

  if (mode === "board" || (mode === "round" && !target)) {
    // A paste without a final says nothing about the one on the board, so that stays.
    return { content: { rounds: from.rounds, final: from.final ?? content.final, theme: from.theme ?? content.theme }, skipped };
  }

  const rounds = content.rounds.slice();
  let final = content.final;
  if (from.final) {
    if (isBlankFinal(final)) final = from.final;
    else skipped.push(finalWords(from.final));
  }

  if (mode === "round") {
    const [first, ...others] = from.rounds;
    if (first) {
      // Same round, new clues. Without point values in the paste, the round keeps its own.
      const values = parsed.valuesGiven[0] ? first.values : target.values.slice();
      while (values.length < first.values.length) values.push(Math.min(100_000, (values.at(-1) ?? 0) + target.values[0]));
      rounds[tab] = normalizeRound({ ...first, id: target.id, kind: target.kind, name: target.name, values });
    }
    for (const r of others) skipped.push(...roundWords(r));
    return { content: { ...content, rounds, final }, skipped };
  }

  from.rounds.forEach((r, i) => {
    // One pasted round goes where the person is looking; several go in order.
    const at = from.rounds.length === 1 && target ? tab : i;
    const to = rounds[at];
    if (!to) {
      if (rounds.length < 4) rounds.push(r);
      else skipped.push(...roundWords(r));
      return;
    }
    const res = fillRound(to, r, parsed.valuesGiven[i]);
    rounds[at] = res.round;
    skipped.push(...res.skipped);
  });
  return { content: { ...content, rounds, final }, skipped };
}

/** Add pasted clues to the blank cells of a round. What is there already is never changed. */
function fillRound(to: Round, from: Round, valuesGiven: boolean): { round: Round; skipped: string[] } {
  const skipped: string[] = [];
  const cats: Category[] = to.categories.map((c) => ({ ...c, clues: c.clues.slice() }));
  const used = new Set<Category>();
  from.categories.forEach((c, i) => {
    if (isBlankCategory(c)) return;
    let cat = blank(c.name) ? undefined : cats.find((k) => !used.has(k) && key(k.name) === key(c.name));
    // Clues with no category name go under the name in the same place, if nothing is there yet.
    if (!cat && blank(c.name) && cats[i] && !used.has(cats[i]) && cats[i].clues.every(isBlankClue)) cat = cats[i];
    cat ??= cats.find((k) => !used.has(k) && isBlankCategory(k));
    if (!cat && cats.length < 12) {
      cat = { id: newId("k"), name: "", clues: to.values.map(() => emptyClue()) };
      cats.push(cat);
    }
    if (!cat) {
      skipped.push(...roundWords({ ...from, categories: [c] }));
      return;
    }
    used.add(cat);
    if (blank(cat.name)) cat.name = c.name;
    c.clues.forEach((q, r) => {
      if (isBlankClue(q)) return;
      const row = valuesGiven && to.values.includes(from.values[r]) ? to.values.indexOf(from.values[r]) : r;
      if (!put(cat, row, q) && !put(cat, cat.clues.findIndex(isBlankClue), q)) skipped.push(words(c.name, q.text, q.answer));
    });
  });
  return { round: { ...to, categories: cats }, skipped };
}

/** Fill one cell if the pasted clue belongs there: a blank cell, or the missing half of the same clue. */
function put(cat: Category, row: number, q: Clue): boolean {
  const was = cat.clues[row];
  if (!was) return false;
  const fits = (a: string, b: string) => blank(a) || blank(b) || key(a) === key(b);
  const empty = isBlankClue(was);
  const sameClue = !empty && !blank(was.text) && key(was.text) === key(q.text) && fits(was.answer, q.answer);
  const sameAnswer = blank(was.text) && !was.media && !blank(was.answer) && key(was.answer) === key(q.answer);
  // Only the answers were pasted: they go to the clues that have none.
  const onlyAnswer = blank(q.text) && !q.media && blank(was.answer) && !was.answerMedia;
  if (!empty && !sameClue && !sameAnswer && !onlyAnswer) return false;
  // A pasted picture has nowhere to go in a cell that already has another one.
  if ((q.media && was.media) || (q.answerMedia && was.answerMedia)) return false;
  cat.clues[row] = {
    ...was,
    text: blank(was.text) ? q.text : was.text,
    answer: blank(was.answer) ? q.answer : was.answer,
    media: was.media ?? q.media,
    answerMedia: was.answerMedia ?? q.answerMedia,
    dailyDouble: was.dailyDouble || q.dailyDouble,
  };
  return true;
}
