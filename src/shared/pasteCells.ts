import type { Round } from "./board";
import { splitRows } from "./importBoard";

/** Where the cursor was when a block of cells was pasted. `r` is ignored for a category name. */
export interface PasteAt {
  c: number;
  r: number;
  field: "clue" | "answer" | "name";
}

export interface PasteCells {
  round: Round;
  /** How many fields were filled. */
  filled: number;
  /** Text that fell outside the round. */
  left: string[];
}

const MAX = { clue: 2000, answer: 1000, name: 200 };
const isValue = (s: string) => /^\$?\s*\d[\d,]*$/.test(s);

/** The pasted text as cells, or null when it is one plain piece of text that belongs in one field. */
export function pastedCells(text: string, field: PasteAt["field"]): string[][] | null {
  const body = text.replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "");
  if (!body.includes("\t")) {
    // Lines with no tab: several answers or names, but in a clue it may be one clue on many lines.
    if (field === "clue" || !body.includes("\n")) return null;
  }
  const rows = splitRows(body, "\t");
  const cells = rows.reduce((n, r) => n + r.filter(Boolean).length, 0);
  return cells > 1 || rows.length > 1 || (rows[0]?.length ?? 0) > 1 ? rows : null;
}

/**
 * Fill cells from a pasted block the way a spreadsheet does, from the cursor right and down:
 * - from a clue: two columns are clue and answer; one column, or three or more, are clues;
 * - from an answer: answers;
 * - from a category name: the first row is names, the rows under it are clues.
 * An empty pasted cell leaves what is there. Text that does not fit is handed back in `left`.
 */
export function pasteCells(round: Round, at: PasteAt, rows: string[][]): PasteCells {
  const out = structuredClone(round);
  const left: string[] = [];
  let filled = 0;
  const put = (c: number, r: number, field: PasteAt["field"], raw: string | undefined) => {
    if (!raw) return;
    const cat = out.categories[c];
    const text = raw.slice(0, MAX[field]);
    if (raw.length > text.length) left.push(raw.slice(text.length));
    if (field === "name" && cat) cat.name = text;
    else if (field === "clue" && cat?.clues[r]) cat.clues[r].text = text;
    else if (field === "answer" && cat?.clues[r]) cat.clues[r].answer = text;
    else return void left.push(text);
    filled++;
  };

  let block = rows;
  const width = (b: string[][]) => b.reduce((n, r) => Math.max(n, r.length), 0);

  if (at.field === "name") {
    // Names one under another are still names, one per category.
    if (width(block) === 1) block = [block.map((r) => r[0])];
    block[0].forEach((name, i) => put(at.c + i, 0, "name", name));
    block.slice(1).forEach((row, r) => row.forEach((cell, i) => put(at.c + i, r, "clue", cell)));
    return { round: out, filled, left };
  }
  if (at.field === "answer") {
    block.forEach((row, r) => row.forEach((cell, i) => put(at.c + i, at.r + r, "answer", cell)));
    return { round: out, filled, left };
  }
  // A leading column of point values ($100, $200) is not text for the board.
  if (width(block) === 3 && block.every((r) => !r[0] || isValue(r[0])) && block.some((r) => r[0])) block = block.map((r) => r.slice(1));
  if (width(block) === 2) {
    block.forEach((row, r) => {
      put(at.c, at.r + r, "clue", row[0]);
      put(at.c, at.r + r, "answer", row[1]);
    });
  } else block.forEach((row, r) => row.forEach((cell, i) => put(at.c + i, at.r + r, "clue", cell)));
  return { round: out, filled, left };
}
