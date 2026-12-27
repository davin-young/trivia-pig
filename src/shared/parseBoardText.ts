import { DOUBLE_VALUES, SINGLE_VALUES, boardContentSchema, emptyClue, isPlayable, newId, type BoardContent, type Category, type Clue, type FinalClue, type Round } from "./board";
import { boardFromJson, splitRows } from "./importBoard";
import { describeBoardError } from "./simpleBoard";

/**
 * Reads a whole board out of whatever a host has: a spreadsheet in any common layout, a CSV file,
 * a document with numbered questions, or an AI assistant's reply.
 *
 * It has to guess, so it follows one rule: nothing is dropped in silence. Every piece of text
 * either lands on the board or is listed in `skipped`, and every guess is named in `guessed`.
 * The paste window shows both next to the board before anything is changed.
 */
export interface ParsedBoard {
  content: BoardContent;
  /** How it was read, for the note above the preview. */
  source: "json" | "table" | "grid" | "text";
  /** What was assumed, in plain words. */
  guessed: string[];
  /** Text with no place on the board, word for word. */
  skipped: string[];
  /** Per round: were the point values in the paste (true) or filled in (false)? */
  valuesGiven: boolean[];
  /** True when one list was cut into two rounds by guesswork. `oneRound` turns that off. */
  splitRounds: boolean;
  title?: string;
  description?: string;
  tags?: string[];
}

export interface ParseOptions {
  /** Never cut one list into two rounds. */
  oneRound?: boolean;
  /** Clues per category when nothing in the paste says where a category ends. */
  rows?: number;
}

const MAX_COLS = 12;
const MAX_ROWS = 12;
const MAX_ROUNDS = 4;
/** Far more than fits on a board; the rest of a huge paste is counted, not read. */
const MAX_LINES = 2000;

interface Cell {
  value: number | null;
  clue: string;
  answer: string;
  dd: boolean;
  /** Row the clue sat on, when the layout shows it. */
  row?: number;
}
interface Column {
  name: string;
  cells: Cell[];
}
interface Section {
  /** The round's name as written, or "" when the paste does not say. */
  key: string;
  columns: Column[];
}
interface Draft {
  source: ParsedBoard["source"];
  sections: Section[];
  finals: { category: string; clue: string; answer: string }[];
}

class Notes {
  readonly guessed = new Set<string>();
  readonly skipped: string[] = [];
  guess(s: string) {
    this.guessed.add(s);
  }
  skip(...text: (string | null | undefined)[]) {
    for (const t of text) if (t?.trim()) this.skipped.push(t.trim());
  }
}

// ------------------------------------------------------------ small readers

/** A point value: `100`, `$1,000`, `200 points`. Null for anything else. */
function valueOf(s: string): number | null {
  const m = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d{1,6})(?:\.0+)?\s*\$?\s*(?:points?|pts)?$/i.exec(s.trim());
  const n = m ? Number(m[1].replace(/,/g, "")) : NaN;
  return n <= 100_000 ? n : null;
}

const DD = /\s*[[(]\s*(?:daily double|dd)\s*[\])]\s*/i;
const YES = /^(1|y|yes|true|x|dd|daily double|✓|✔)$/i;
const NO = /^(0|n|no|false|-|–)$/i;
const ASKS = /^(?:what|who|where|when)(?:'s|’s|\s+(?:is|are|was|were))\b/i;

const ROUND = /^(?:the\s+)?(?:(?:single\s+|double\s+|triple\s+)?jeopardy!?(?:\s+round)?|round\s*#?\s*(?:\d|one|two|three|four)|(?:first|second|third|fourth|1st|2nd|3rd|4th)\s+round)!?\s*(?:[:\-–—]\s*(.*))?$/i;
const FINAL = /^(?:the\s+)?final(?:\s+(?:jeopardy|round))?\s*!?\s*(?:[:\-–—]\s*(.*))?$/i;
const FINAL_PART = /^final\s+(category|clue|question|answer)\s*[:\-–—]\s*(.*)$/i;
const FINAL_KEY = /^(?:f|fj|final(?:\s+(?:jeopardy|round))?)\s*!?$/i;

type Role = "round" | "category" | "value" | "clue" | "answer" | "dd";
const ROLES: [Role | "question", RegExp][] = [
  ["round", /^(round|rd)$/],
  ["category", /^(category|categories|category name|cat|topic|subject|theme)$/],
  ["value", /^(value|values|points?|point value|pts|amount|dollars?|\$|price|money|score)$/],
  ["clue", /^(clue|clues|clue text|prompt)$/],
  ["question", /^(question|questions|question text|q)$/],
  ["answer", /^(answers?|a|response|responses|correct (response|answer)|solution)$/],
  ["dd", /^(dd|daily double)$/],
];
function roleOf(cell: string): Role | "question" | null {
  const s = cell.toLowerCase().replace(/[^a-z$]+/g, " ").trim();
  return ROLES.find(([, re]) => re.test(s))?.[0] ?? null;
}

type Columns = Partial<Record<Role, number>>;

/** Which column is what, when this row is a header row. */
function headerOf(row: string[]): Columns | null {
  const at = new Map<string, number>();
  for (let i = 0; i < row.length; i++) {
    const role = roleOf(row[i]);
    if (!role) continue;
    if (at.has(role)) return null; // "Clue, Answer, Clue, Answer" heads a grid, not a list
    at.set(role, i);
  }
  // "Clue" next to "Question" is the show's own wording: the question is the response.
  const question = at.get("question");
  if (question !== undefined) {
    at.delete("question");
    if (!at.has("clue")) at.set("clue", question);
    else if (!at.has("answer")) at.set("answer", question);
    else return null;
  }
  // A clue row can hold a word like "Answer" too; a header row holds little else.
  const cells = row.filter(Boolean);
  if (at.size < cells.length / 2 || cells.some((c) => valueOf(c) !== null || c.length > 40)) return null;
  return at.size >= 2 && (at.has("clue") || at.has("answer")) ? (Object.fromEntries(at) as Columns) : null;
}

/** Cut "clue - answer" in two. `strong` leaves out the separators that also occur inside a clue. */
function splitAnswer(text: string, strong = false): [string, string] | null {
  const cut = (re: RegExp, last = false): [string, string] | null => {
    const all = [...text.matchAll(re)];
    const m = last ? all.at(-1) : all[0];
    if (!m) return null;
    const pair: [string, string] = [text.slice(0, m.index).trim(), text.slice(m.index + m[0].length).trim()];
    return pair[0] && pair[1] ? pair : null;
  };
  const paren = /^(.*\S)\s*[[(]\s*(?:answer|ans)\s*:\s*([^\])]+)[\])]$/is.exec(text);
  if (paren) return [paren[1], paren[2].trim()];
  return (
    cut(/\s*[|\t]\s*/g, true) ??
    cut(/\s+(?:(?:answer|ans)\s*:|A:)\s*/g) ??
    cut(/\s*(?:=>|->|→|⇒)\s*/g, true) ??
    cut(/\s+(?:-{1,3}|–|—)\s+/g, true) ??
    (strong
      ? null
      : (() => {
          const m = /^(.*\S)\s*\(((?:what|who|where|when)\b[^()]*)\)$/is.exec(text);
          if (m) return [m[1], m[2].trim()] as [string, string];
          return cut(/(?<=\?["”']?)\s+(?=\S)/g);
        })())
  );
}

const avg = (list: string[]) => list.reduce((n, s) => n + s.length, 0) / Math.max(1, list.length);

/** Do these read as the answers to those clues? "What is ..." or clearly shorter. */
function readsAsAnswers(answers: string[], clues: string[]): boolean {
  if (!answers.length || !clues.length) return false;
  const asks = (l: string[]) => l.filter((s) => ASKS.test(s)).length / l.length;
  return (asks(answers) >= 0.6 && asks(clues) < 0.6) || avg(answers) < avg(clues) * 0.6;
}

/** The parts of a final clue, from loose cells or lines, with or without labels. */
function readFinal(parts: string[], category: string, notes: Notes): Draft["finals"][number] | null {
  const f = { category, clue: "", answer: "" };
  const loose: string[] = [];
  for (const raw of parts) {
    const p = raw.trim();
    if (!p || valueOf(p) !== null) continue;
    const m = /^(?:final\s+)?(category|clue|question|q|answer|a|response)\s*:\s*(.*)$/is.exec(p);
    const key = !m ? null : /^cat/i.test(m[1]) ? "category" : /^(a|r)/i.test(m[1]) ? "answer" : "clue";
    if (m && key && m[2].trim() && !f[key]) f[key] = m[2].trim();
    else if (!m || m[2].trim()) loose.push(p);
  }
  // "The clue - the answer" on one line.
  const split = (s: string): string[] => (!f.clue && !f.answer ? (splitAnswer(s) ?? [s]) : [s]);
  let queue = loose;
  if (loose.length === 1 || (loose.length === 2 && !f.category)) queue = [...loose.slice(0, -1), ...split(loose.at(-1)!)];
  else if (loose.length === 2) queue = loose;
  const slots: ("category" | "clue" | "answer")[] = (["category", "clue", "answer"] as const).filter((k) => !f[k]);
  // Two pieces and no category: a clue and its answer, unless the second is the longer one.
  if (slots.length === 3 && (queue.length === 1 || (queue.length === 2 && (ASKS.test(queue[1]) || queue[1].length < queue[0].length)))) slots.shift();
  for (const s of queue) {
    const k = slots.shift();
    if (k) f[k] = s;
    else notes.skip(s);
  }
  return f.category || f.clue || f.answer ? f : null;
}

// --------------------------------------------------- lists: one clue per row

/** Rows with one clue each, columns known. Also covers two columns (clue, answer) and three with a value. */
function readList(rows: string[][], at: Columns, opts: ParseOptions, notes: Notes, header?: string[]): Draft {
  const perCategory = opts.rows ?? 5;
  const finals: Draft["finals"] = [];
  const sections: Section[] = [];
  let section: Section | null = null;
  let column: Column | null = null;
  let finalNext = false;
  let filledDown = 0;
  let cut = false;
  const used = new Set(Object.values(at));
  const extra = new Set<string>();
  header?.forEach((h, i) => !used.has(i) && notes.skip(h));

  const sectionFor = (key: string): Section => {
    const have = sections.find((s) => s.key.toLowerCase() === key.toLowerCase());
    if (have) return have;
    const made = { key, columns: [] };
    sections.push(made);
    return made;
  };
  const open = (name: string): Column => {
    const c = { name, cells: [] };
    section ??= sectionFor("");
    section.columns.push(c);
    return c;
  };

  /** A "Final" heading that no clue followed still names the final category. */
  const endFinal = () => {
    if (finalNext && category) finals.push({ category, clue: "", answer: "" });
    finalNext = false;
  };

  let round = "";
  let roundUsed = true;
  let category = "";
  for (const row of rows) {
    const get = (role: Role) => (at[role] === undefined ? "" : (row[at[role]!] ?? ""));
    const cells = row.filter(Boolean);
    if (!cells.length) {
      // A blank line ends a category when nothing names them.
      if (at.category === undefined && column?.cells.length) column = null;
      continue;
    }
    if (header && blankRow(row.slice(header.length)) && header.every((h, i) => (row[i] ?? "").toLowerCase() === h.toLowerCase())) {
      // The header again: a second table under the first, so the next round.
      if (at.round === undefined && sections.some((s) => s.columns.length)) {
        section = sectionFor(`Round ${sections.length + 1}`);
        column = null;
      }
      continue;
    }

    if (cells.length === 1 && at.round === undefined) {
      const only = cells[0];
      const r = ROUND.exec(only);
      if (r) {
        endFinal();
        section = sectionFor(only);
        column = null;
        category = "";
        continue;
      }
      const f = FINAL.exec(only);
      if (f) {
        endFinal();
        finalNext = true;
        category = f[1]?.trim() ?? "";
        continue;
      }
      if (at.category === undefined && !finalNext && valueOf(only) === null) {
        // One cell on its own row: the name of the category under it.
        if (column && !column.cells.length) notes.skip(column.name);
        column = open(only);
        continue;
      }
    }

    row.forEach((cell, i) => {
      if (!cell || used.has(i)) return;
      notes.skip(cell);
      if (header?.[i]) extra.add(header[i]);
    });

    if (get("round")) {
      if (!roundUsed) notes.skip(round);
      round = get("round");
      roundUsed = cells.length > 1;
    } else roundUsed = true;
    const named = get("category");
    let dd = false;
    let valueText = get("value");
    if (/\b(dd|daily double)\b/i.test(valueText)) {
      dd = true;
      valueText = valueText.replace(/[[(]?\s*\b(dd|daily double)\b\s*[\])]?/i, "").trim();
    }
    const value = valueText ? valueOf(valueText) : null;
    let clue = get("clue");
    let answer = get("answer");
    const flag = get("dd");
    if (YES.test(flag)) dd = true;
    else if (flag && !NO.test(flag)) notes.skip(flag);

    // The final, marked by its round, by its category, or by a line above it.
    const finalName = at.round === undefined && value === null ? FINAL.exec(named) : null;
    if ((at.round !== undefined && FINAL_KEY.test(round)) || finalName || finalNext) {
      const parts = [clue, answer];
      if (value === null) parts.unshift(valueText);
      const kept = parts.filter(Boolean);
      const cat = finalNext ? named || category : finalName ? (finalName[1]?.trim() ?? "") : named;
      if (finalNext && named && category) notes.skip(category);
      // With the columns known and filled, take them as they are.
      const f = clue && answer && !(finalName && value === null && valueText) ? { category: cat || (value === null ? valueText : ""), clue, answer } : readFinal(kept, cat, notes);
      if (f) finals.push(f);
      else if (cat) finals.push({ category: cat, clue: "", answer: "" });
      finalNext = false;
      continue;
    }
    if (valueText && value === null) notes.skip(valueText);
    if (!clue && !answer && !named && value === null) continue;

    if (at.round !== undefined) {
      const next = sectionFor(round);
      if (next !== section) column = null;
      section = next;
    }

    if (DD.test(clue)) {
      dd = true;
      clue = clue.replace(DD, " ").trim();
    }
    if (clue && !answer && at.answer === undefined) {
      const pair = splitAnswer(clue);
      if (pair) [clue, answer] = pair;
    }

    if (at.category !== undefined) {
      if (named) category = named;
      else if (category) filledDown++;
      const list: Column[] = (section ??= sectionFor("")).columns;
      const have = list.filter((c) => c.name.toLowerCase() === category.toLowerCase()).at(-1);
      // The same category and value again with no round given: maybe the same name in the next
      // round. `splitByValues` decides, and puts it back together if not.
      const again = at.round === undefined && !section.key && value !== null && have?.cells.some((q) => q.value === value);
      column = have && !again ? have : open(category);
    } else {
      const full = !column || (value !== null ? column.cells.some((q) => q.value === value) : !column.name && column.cells.length >= perCategory);
      if (full) {
        if (column && value === null) cut = true;
        column = open("");
      }
    }
    if (clue || answer || value !== null) column!.cells.push({ value, clue, answer, dd });
  }
  endFinal();

  if (!roundUsed) notes.skip(round);

  // A name with nothing under it is a title or a remark, not a category.
  for (const s of sections)
    s.columns = s.columns.filter((c) => {
      if (c.cells.some((q) => q.clue || q.answer)) return true;
      if (!s.columns.some((o) => o !== c && o.name === c.name)) notes.skip(c.name);
      return false;
    });
  if (filledDown) notes.guess(`Rows with no category were put under the category above them (${filledDown} row${filledDown === 1 ? "" : "s"}).`);
  if (cut) notes.guess(`Nothing said where a category ends, so every ${perCategory} rows became one.`);
  if (extra.size) notes.guess(`These columns have no place on a board: ${[...extra].join(", ")}.`);
  return { source: "table", sections: filledSections(sections, notes), finals };
}

// ------------------------------------------------ grids: categories across the top

/** Rounds with something in them. The heading of an empty one is still text from the paste. */
function filledSections(sections: Section[], notes: Notes): Section[] {
  return sections.filter((s) => {
    if (s.columns.length) return true;
    notes.skip(s.key);
    return false;
  });
}

const blankRow = (r: string[]) => r.every((c) => !c);
const LABEL_ROW = /^(answers?|answer key|responses?|solutions?)\s*:?$/i;

function readGrid(all: string[][], opts: ParseOptions, notes: Notes): Draft {
  // Columns with nothing in them only hold space.
  const width = Math.max(...all.map((r) => r.length));
  const keep = Array.from({ length: width }, (_, i) => i).filter((i) => all.some((r) => r[i]));
  const rows = all.map((r) => keep.map((i) => r[i] ?? ""));

  const finals: Draft["finals"] = [];
  type Block = { rows: string[][]; answers: boolean };
  const parts: { key: string; blocks: Block[] }[] = [{ key: "", blocks: [] }];
  let block: Block | null = null;
  let answersNext = false;
  let finalParts: { category: string; cells: string[] } | null = null;
  const endFinal = () => {
    if (!finalParts) return;
    const f = readFinal(finalParts.cells, finalParts.category, notes);
    if (f) finals.push(f);
    finalParts = null;
  };

  rows.forEach((row, i) => {
    const cells = row.filter(Boolean);
    if (!cells.length) {
      block = null;
      return;
    }
    if (cells.length === 1 && ROUND.test(cells[0])) {
      endFinal();
      parts.push({ key: cells[0], blocks: [] });
      block = null;
      return;
    }
    const f = FINAL.exec(cells[0]);
    const labelled = FINAL_PART.exec(cells[0]);
    if (f || (labelled && cells.length === 1)) {
      if (!finalParts || f) endFinal();
      const into: { category: string; cells: string[] } = (finalParts ??= { category: "", cells: [] });
      if (f) into.category = f[1]?.trim() ?? "";
      into.cells.push(...(labelled ? [cells[0]] : cells.slice(1)));
      block = null;
      return;
    }
    if (finalParts) {
      finalParts.cells.push(...cells);
      return;
    }
    if (cells.length === 1 && LABEL_ROW.test(cells[0])) {
      answersNext = true;
      block = null;
      return;
    }
    // A line of its own above or between the grids is a title.
    const alone = cells.length === 1 && width > 1 && !block && (i + 1 >= rows.length || blankRow(rows[i + 1]) || rows[i + 1].filter(Boolean).length > 1);
    if (alone) {
      notes.skip(cells[0]);
      return;
    }
    if (!block) {
      block = { rows: [], answers: answersNext };
      answersNext = false;
      parts.at(-1)!.blocks.push(block);
    }
    block.rows.push(row);
  });
  endFinal();

  const sections: Section[] = [];
  for (const part of parts) {
    let blocks = part.blocks;
    if (!blocks.length) {
      notes.skip(part.key);
      continue;
    }
    // Blank lines between all the rows are only spacing.
    let pairs = false;
    if (blocks[0].rows.length === 1 && blocks.length > 1 && !blocks.some((b) => b.answers)) {
      const rest = blocks.slice(1);
      const spaced = rest.length >= 2 && rest.every((b) => b.rows.length === rest[0].rows.length && b.rows.length <= 2);
      const joined = spaced ? blocks : blocks.slice(0, 2);
      pairs = spaced && rest[0].rows.length === 2;
      blocks = [{ rows: joined.flatMap((b) => b.rows), answers: false }, ...blocks.slice(joined.length)];
    }
    let main: Grid | null = null;
    for (const b of blocks) {
      if (main && !main.hasAnswers) {
        const sameNames = same(b.rows[0], main.names);
        // The same shape again: the answers, with or without the names repeated on top.
        if (b.answers || sameNames || b.rows.length === main.bodyRows) {
          if (!b.answers && !sameNames) notes.guess("A second block of the same size was read as the answers.");
          fillAnswers(main, sameNames || (b.answers && b.rows.length > main.bodyRows) ? b.rows.slice(1) : b.rows, notes);
          if (b.answers && !sameNames && b.rows.length > main.bodyRows) notes.skip(...b.rows[0]);
          continue;
        }
      }
      main = readOneGrid(b.rows, pairs, notes);
      const key: string = part.key && main && !sections.some((s) => s.key === part.key) ? part.key : "";
      sections.push({ key, columns: main.columns });
    }
  }
  if (sections.length > 1 && sections.some((s) => !s.key)) notes.guess(`${sections.length} separate tables became ${sections.length} rounds.`);
  sections.forEach((s, i) => (s.key ||= sections.length > 1 ? `Round ${i + 1}` : ""));
  return { source: "grid", sections, finals };
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x.toLowerCase() === b[i].toLowerCase()) && a.some(Boolean);

interface Grid {
  columns: Column[];
  names: string[];
  /** Which board column each sheet column went to, and whether it held answers. */
  bodyRows: number;
  sheetCols: number[];
  hasAnswers: boolean;
}

/** One table with category names on top. */
function readOneGrid(rows: string[][], pairs: boolean, notes: Notes): Grid {
  const names = rows[0];
  const width = names.length;
  // A first column of point values, or of "Clue" / "Answer" labels.
  const col = (i: number, from: number) => rows.slice(from).map((r) => r[i]).filter(Boolean);
  const isValues = (i: number) => width > 1 && col(i, 1).length > 0 && col(i, 1).every((c) => valueOf(c) !== null) && col(i, 1).length >= (rows.length - 1) / 2 - 0.5 && (!names[i] || valueOf(names[i]) !== null || roleOf(names[i]) !== null || /^\$/.test(names[i]));
  const valueCol = isValues(0) ? 0 : -1;
  const isLabels = (i: number) => i < width - 1 && col(i, 1).length > 1 && col(i, 1).every((c) => ["clue", "question", "answer"].includes(roleOf(c) ?? ""));
  const labelCol = [0, 1].find((i) => i !== valueCol && isLabels(i)) ?? -1;

  // The first row already has a point value, so there are no names on top.
  const headless = valueCol >= 0 && valueOf(names[valueCol]) !== null;
  if (headless) notes.guess("There are no category names above the clues.");
  const top = headless ? names.map(() => "") : names;
  for (const i of [valueCol, labelCol]) if (i >= 0 && top[i] && !roleOf(top[i])) notes.skip(top[i]);
  let body = headless ? rows : rows.slice(1);
  const sheet = top.map((_, i) => i).filter((i) => i !== valueCol && i !== labelCol);

  // "Clue, Answer, Clue, Answer" under or in the names row.
  const under = body[0] && sheet.every((i) => !body[0][i] || ["clue", "question", "answer"].includes(roleOf(body[0][i]) ?? "")) && sheet.some((i) => roleOf(body[0][i]) === "answer") ? body[0] : null;
  if (under) body = body.slice(1);
  const named = sheet.filter((i) => top[i] && roleOf(top[i]) !== "answer");
  let answerCols: number[] = [];
  sheet.forEach((i, k) => {
    const before = sheet[k - 1];
    if (k === 0 || answerCols.includes(before)) return;
    const labelled = roleOf(top[i]) === "answer" || (!top[i] && !!under && roleOf(under[i]) === "answer");
    if (labelled || (!headless && !top[i] && !!top[before] && body.some((r) => r[i]))) answerCols.push(i);
  });
  // One unnamed column is a forgotten name; one next to every category is their answers.
  if (answerCols.length < named.length / 2) answerCols = [];

  const columns: Column[] = [];
  const sheetCols: number[] = [];
  sheet.forEach((i) => {
    if (answerCols.includes(i)) return;
    columns.push({ name: top[i], cells: [] });
    sheetCols.push(i);
  });

  // Rows that only repeat a point value ($200 $200 $200) name the row under them.
  const rowValue = (r: string[]) => {
    const c = sheetCols.map((i) => r[i]).filter(Boolean);
    return c.length >= 2 && c.every((x) => valueOf(x) !== null && valueOf(x) === valueOf(c[0])) ? valueOf(c[0]) : null;
  };
  const valueRows = body.filter((r) => rowValue(r) !== null).length;
  const values: (number | null)[] = [];
  const kept: string[][] = [];
  let pending: number | null = null;
  const useValueRows = valueRows >= 2 && valueRows <= body.length / 2 && rowValue(body[0]) !== null;
  for (const r of body) {
    const v = useValueRows ? rowValue(r) : null;
    if (v !== null) {
      pending = v;
      continue;
    }
    kept.push(r);
    values.push(valueCol >= 0 ? (r[valueCol] ? valueOf(r[valueCol]) : null) : pending);
    pending = null;
  }

  const cellsOf = (list: string[][]) => list.flatMap((r) => sheetCols.map((i) => r[i]).filter(Boolean));
  const even = kept.filter((_, i) => i % 2 === 0);
  const odd = kept.filter((_, i) => i % 2 === 1);
  const valued = values.some((v) => v !== null);
  let alternate = false;
  let labels: (string | null)[] | null = null;
  if (!answerCols.length && kept.length >= 2) {
    if (labelCol >= 0) labels = kept.map((r) => roleOf(r[labelCol]));
    else if (kept.length % 2 === 0) {
      if (pairs || (valued && even.every((_, i) => values[i * 2] !== null) && odd.every((_, i) => values[i * 2 + 1] === null))) alternate = true;
      else if (!valued && readsAsAnswers(cellsOf(odd), cellsOf(even))) {
        alternate = true;
        notes.guess("Every second row was read as the answers to the row above it.");
      }
    }
  }

  let row = -1;
  let answered = true; // the row before has its answers, so an answer row starts a new one
  kept.forEach((r, i) => {
    const isAnswer = labels ? labels[i] === "answer" : alternate && i % 2 === 1;
    if (!isAnswer || answered) row++;
    answered = isAnswer;
    sheetCols.forEach((sheetCol, k) => {
      const text = r[sheetCol];
      const cells = columns[k].cells;
      let cell = cells.find((q) => q.row === row);
      if (!cell) cells.push((cell = { value: values[i], clue: "", answer: "", dd: false, row }));
      const answerCol = sheet[sheet.indexOf(sheetCol) + 1];
      if (isAnswer) cell.answer = text;
      else {
        cell.clue = text;
        if (answerCols.includes(answerCol)) cell.answer = r[answerCol];
      }
    });
  });

  // "clue - answer" or two lines inside each cell.
  const clues = columns.flatMap((c) => c.cells).filter((q) => q.clue);
  let hasAnswers = answerCols.length > 0 || alternate || !!labels;
  if (!hasAnswers && clues.length) {
    const split = (s: string): [string, string] | null => {
      const strong = splitAnswer(s, true);
      if (strong) return strong;
      const at = s.lastIndexOf("\n");
      return at > 0 && s.slice(at + 1).trim() ? [s.slice(0, at).trim(), s.slice(at + 1).trim()] : null;
    };
    if (clues.filter((q) => split(q.clue)).length >= clues.length * 0.8) {
      for (const q of clues) [q.clue, q.answer] = split(q.clue) ?? [q.clue, ""];
      hasAnswers = true;
      notes.guess("Each cell held a clue and its answer, so they were split.");
    }
  }
  for (const q of clues)
    if (DD.test(q.clue)) {
      q.dd = true;
      q.clue = q.clue.replace(DD, " ").trim();
    }
  return { columns, names, bodyRows: kept.length, sheetCols, hasAnswers };
}

function fillAnswers(grid: Grid, rows: string[][], notes: Notes) {
  // The answers may carry the same row of point values; those say nothing new.
  let row = 0;
  for (const r of rows) {
    const cells = grid.sheetCols.map((i) => r[i]);
    r.forEach((text, i) => {
      if (text && !grid.sheetCols.includes(i) && valueOf(text) === null) notes.skip(text);
    });
    cells.forEach((text, k) => {
      if (!text) return;
      const cell = grid.columns[k].cells.find((q) => q.row === row);
      if (cell) cell.answer = text;
      else if (grid.columns[k].cells.length < MAX_ROWS) grid.columns[k].cells.push({ value: null, clue: "", answer: text, dd: false, row });
      else notes.skip(text);
    });
    row++;
  }
  grid.hasAnswers = true;
}

// ------------------------------------------------------------- documents

type Mark = { kind: "value" | "number" | "bullet" | "clue" | "answer" | "category"; n?: number };
interface Line {
  raw: string;
  body: string;
  mark: Mark | null;
  gap: boolean; // blank line above
  item: boolean; // starts a clue
}

/** The label at the start of a line: `$200`, `3.`, `-`, `Q:`, `Answer:`, `Category:`. */
function readMark(text: string, lettered: boolean): { mark: Mark; body: string } | null {
  let m = /^\(?\s*\$\s?(\d[\d,]*)\s*\)?\s*(?:[.):|]|[-–—](?=\s)|(?=\s)|$)\s*(.*)$/s.exec(text);
  if (!m) m = /^(\d[\d,]*)\s*(?:points?|pts)\b\s*(?:[.):|]|[-–—](?=\s))?\s*(.*)$/is.exec(text);
  if (m && valueOf(m[1]) !== null) return { mark: { kind: "value", n: valueOf(m[1])! }, body: m[2] };
  m = /^\(?(\d{1,6})\s*(?:[.)]|:|(?<=\s)[-–—])(?:\s+(.*)|$)$/s.exec(text);
  if (m) return { mark: { kind: "number", n: Number(m[1]) }, body: m[2] ?? "" };
  m = /^[*•·▪◦●○–—-]\s+(.*)$/s.exec(text);
  if (m) return { mark: { kind: "bullet" }, body: m[1] };
  m = /^(?:category|topic)\s*\d*\s*[:\-–—]\s*(.+)$/is.exec(text);
  if (m) return { mark: { kind: "category" }, body: m[1] };
  m = /^(?:question|clue|q)\s*\d*\s*:\s*(.*)$/is.exec(text) ?? /^(?:question|clue|q)\s*\d+\s*[.)]\s*(.*)$/is.exec(text) ?? (lettered ? /^q\s*[.)]\s+(.*)$/is.exec(text) : null);
  if (m) return { mark: { kind: "clue" }, body: m[1] };
  m = /^(?:correct\s+)?(?:answers?|response|ans|a)\s*\d*\s*:\s*(.*)$/is.exec(text) ?? (lettered ? /^a\s*[.)]\s+(.*)$/is.exec(text) : null);
  if (m) return { mark: { kind: "answer" }, body: m[1] };
  return null;
}

function readLines(text: string): Line[] {
  const lettered = /^\s*q\s*\d*\s*[.)]\s/im.test(text);
  const lines: Line[] = [];
  let gap = false;
  for (const l of text.split("\n")) {
    const raw = l.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
    if (!raw || /^[-=_*]{3,}$/.test(raw)) {
      gap = true;
      continue;
    }
    let body = raw;
    let mark: Mark | null = null;
    const hash = /^#{1,6}\s+(.*)$/.exec(raw);
    if (hash) {
      body = hash[1];
      mark = readMark(body, lettered)?.mark.kind === "category" ? null : { kind: "category" };
    }
    // Labels can be stacked: "- $200: Q: ..." The most telling one wins.
    for (let i = 0; i < 3; i++) {
      const next = !mark || mark.kind !== "answer" ? readMark(body, lettered) : null;
      if (!next || (mark && mark.kind !== "bullet" && next.mark.kind !== "clue" && next.mark.kind !== "answer")) break;
      body = next.body.trim();
      mark = next.mark.kind === "clue" && mark && mark.kind !== "bullet" ? mark : next.mark;
    }
    lines.push({ raw, body, mark, gap, item: false });
    gap = false;
  }

  // Bare numbers are point values (100, 200, ...) or just numbering (1, 2, 3, ...); the whole
  // document decides. A number that fits neither is part of the text ("1969 - the year of ...").
  const numbers = lines.filter((l) => l.mark?.kind === "number").map((l) => l.mark!.n!);
  const valuey = (n: number) => n >= 10 && n % 10 === 0 && !(n > 1500 && n % 100 !== 0) && n <= 100_000;
  const asValues = numbers.length > 0 && numbers.filter(valuey).length >= numbers.length * 0.6 && !numbers.includes(1);
  let prev = 0;
  for (const l of lines) {
    if (l.mark?.kind !== "number") continue;
    const n = l.mark.n!;
    if (asValues && valuey(n)) l.mark = { kind: "value", n };
    else if (!asValues && (n === 1 || n === prev + 1 || (n <= 60 && prev > 0 && n > prev))) prev = n;
    else {
      l.mark = null;
      l.body = l.raw;
    }
  }

  const starts = (l: Line | undefined) => !!l?.mark && ["value", "number", "bullet", "clue"].includes(l.mark.kind);
  const plain = lines.filter((l) => !l.mark && !ROUND.test(l.body) && !FINAL.test(l.body));
  const oneLiners = plain.filter((l) => splitAnswer(l.body, true)).length >= Math.max(2, plain.length * 0.5);
  lines.forEach((l, i) => {
    const above = !l.mark && lines[i + 1]?.mark?.kind === "answer";
    l.item = starts(l) || above || (!l.mark && oneLiners && !starts(lines[i + 1]) && !!splitAnswer(l.body, true));
  });
  return lines;
}

const SHORT = 80;

function readText(text: string, opts: ParseOptions, notes: Notes): Draft {
  const perCategory = opts.rows ?? 5;
  const lines = readLines(text);
  const finals: Draft["finals"] = [];
  const sections: Section[] = [];
  let section: Section | null = null;
  let column: Column | null = null;
  let cell: Cell | null = null;
  let last = 0;
  let cut = false;
  let answerNext = false;
  let final: { category: string; cells: string[] } | null = null;

  const open = (name: string) => {
    if (!section) sections.push((section = { key: "", columns: [] }));
    section.columns.push((column = { name, cells: [] }));
    cell = null;
    last = 0;
  };
  const endFinal = () => {
    const f = final && readFinal(final.cells, final.category, notes);
    if (f) finals.push(f);
    final = null;
  };

  const marked = lines.filter((l) => l.item).length >= 2;
  const items = lines.filter((l) => l.item);
  // "100. The clue" with the answer on the line below: then a dash inside a clue is just a dash.
  const below = items.filter((l) => {
    const next = lines[lines.indexOf(l) + 1];
    return next && !next.item && !next.gap && next.mark?.kind !== "category" && !ROUND.test(next.body) && !FINAL.test(next.body);
  }).length;
  const answersBelow = below > items.length * 0.6;

  const add = (body: string, value: number | null) => {
    let clue = body;
    let dd = false;
    if (DD.test(clue)) {
      dd = true;
      clue = clue.replace(DD, " ").trim();
    }
    const pair = answersBelow ? null : splitAnswer(clue);
    if (!column) open("");
    if (value !== null && column!.cells.some((q) => q.value === value)) open("");
    else if (value === null && !column!.name && column!.cells.length >= perCategory) {
      cut = true;
      open("");
    }
    cell = { value, clue: pair?.[0] ?? clue, answer: pair?.[1] ?? "", dd };
    column!.cells.push(cell);
  };

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const next = lines[i + 1] as Line | undefined;
    if (!l.mark || l.mark.kind === "category") {
      const r = ROUND.exec(l.body);
      if (r) {
        endFinal();
        sections.push((section = { key: l.body, columns: [] }));
        column = cell = null;
        last = 0;
        continue;
      }
      const part = FINAL_PART.exec(l.body);
      const f = part ? null : FINAL.exec(l.body);
      if (f || part) {
        if (f) endFinal();
        final ??= { category: "", cells: [] };
        if (part) final.cells.push(`${part[1]}: ${part[2]}`);
        else if (f?.[1]) {
          // "Final: Fairy tales" names the category; "Final: tales - clue - answer" is all of it.
          const bits = f[1].split(/\s+(?:[-–—|])\s+/);
          if (bits.length > 1) final.cells.push(...bits);
          else final.category = f[1].trim();
        }
        continue;
      }
    }
    if (final) {
      const kind = l.mark?.kind;
      final.cells.push(kind === "category" ? `category: ${l.body}` : kind === "clue" ? `clue: ${l.body}` : kind === "answer" ? `answer: ${l.body}` : l.body);
      continue;
    }
    if (l.mark?.kind === "category") {
      open(l.body);
      continue;
    }
    if (l.mark?.kind === "answer" || answerNext) {
      if (!l.body) answerNext = true;
      else {
        answerNext = false;
        const c = cell as Cell | null;
        if (!c) notes.skip(l.raw);
        else c.answer = c.answer ? `${c.answer} / ${l.body}` : l.body;
      }
      continue;
    }
    const open_ = cell as Cell | null;
    if (l.mark) {
      const value = l.mark.kind === "value" ? l.mark.n! : null;
      const waiting = open_ && !open_.clue && l.mark.kind === "clue";
      if (waiting) open_.clue = l.body;
      else {
        // Numbering that starts over with no name above it: the next category.
        if (l.mark.kind === "number") {
          if (l.mark.n === 1 && (column as Column | null)?.cells.length) open("");
          last = l.mark.n!;
        } else if (value !== null) last = value;
        add(l.body, value);
      }
      continue;
    }

    // From here on: a line with no label of its own.
    if (open_ && !open_.clue) {
      const pair = answersBelow || next?.mark?.kind === "answer" ? null : splitAnswer(l.body);
      open_.clue = pair?.[0] ?? l.body;
      open_.answer = pair?.[1] ?? open_.answer;
      continue;
    }
    if (!marked) {
      // Nothing to go by at all: read it paragraph by paragraph.
      let end = i + 1;
      while (end < lines.length && !lines[end].gap && !lines[end].mark && !ROUND.test(lines[end].body) && !FINAL.test(lines[end].body)) end++;
      const wasOpen = column as Column | null;
      paragraph(lines.slice(i, end).map((x) => x.body), end >= lines.length, wasOpen);
      i = end - 1;
      continue;
    }
    if (l.item) {
      if (next?.mark?.kind === "answer" && open_ && !open_.answer && !l.gap) open_.clue += ` ${l.body}`;
      else add(l.body, null);
      continue;
    }
    const short = l.body.length <= SHORT;
    const nextIsItem = !!next?.item;
    if (open_ && !open_.answer) {
      // The line under a clue is its answer, unless it is the name of the next category.
      const n = next?.mark?.n;
      const restarts = n === undefined ? l.gap : n <= last;
      if (nextIsItem && short && restarts && !ASKS.test(l.body) && !(answersBelow && !l.gap)) open(l.body);
      else if (nextIsItem && short && answersBelow && l.gap && restarts) open(l.body);
      else open_.answer = l.body;
    } else if (!answersBelow && (!nextIsItem || /^\d/.test(l.body)) && splitAnswer(l.body, true)) add(l.body, null);
    else if (nextIsItem && short) open(l.body);
    else if (open_ && !l.gap) open_.answer += ` ${l.body}`;
    else notes.skip(l.raw);
  }
  endFinal();

  /** Lines with no labels: a heading, clues with answers, or a plain list of clues. */
  function paragraph(p: string[], isLast: boolean, current: Column | null) {
    notes.guess("There were no numbers or labels to go by, so check which lines became clues and which became answers.");
    if (p.length === 1) {
      if (isLast || p[0].length > SHORT) notes.skip(p[0]);
      else {
        if (current && !current.cells.length) notes.skip(current.name);
        open(p[0]);
      }
      return;
    }
    const pairsOf = (l: string[]) => l.length % 2 === 0 && (l.length === 2 || readsAsAnswers(l.filter((_, i) => i % 2 === 1), l.filter((_, i) => i % 2 === 0)));
    const headed = p.length > 2 && p[0].length <= SHORT;
    let rest = p;
    let pairs = pairsOf(p);
    if (!pairs && headed && (pairsOf(p.slice(1)) || p[0].length < avg(p.slice(1)) * 0.6)) {
      if (current && !current.cells.length) notes.skip(current.name);
      open(p[0]);
      rest = p.slice(1);
      pairs = pairsOf(rest);
    } else if (!current) open("");
    if (pairs) for (let k = 0; k < rest.length; k += 2) push(rest[k], rest[k + 1]);
    else rest.forEach((s) => push(s, ""));
  }
  function push(clue: string, answer: string) {
    if (!column || (!column.name && column.cells.length >= perCategory)) {
      if (column) cut = true;
      open("");
    }
    column!.cells.push({ value: null, clue, answer, dd: false });
  }

  for (const s of sections)
    s.columns = s.columns.filter((c) => {
      if (c.cells.some((q) => q.clue || q.answer)) return true;
      notes.skip(c.name);
      return false;
    });
  if (cut) notes.guess(`Nothing said where a category ends, so every ${perCategory} clues became one.`);
  return { source: "text", sections: filledSections(sections, notes), finals };
}

// ------------------------------------------------------------ what is it?

/** The paste as table rows (blank ones kept), or null when it reads as a document. */
function tableRows(text: string): { rows: string[][]; commas: boolean } | null {
  // "1.<tab>The clue" is a numbered list copied from a document, not a table.
  const lines = text.replace(/^([ \t]*(?:[•·▪◦●○*-]|\(?\d{1,4}[.)]))[ ]*\t+/gm, "$1 ").split("\n");
  if (lines.some((l) => l.trim().includes("\t"))) return { rows: splitRows(lines.join("\n"), "\t"), commas: false };

  const filled = lines.filter((l) => l.trim());
  const piped = filled.filter((l) => /^\s*\|.*\|\s*$/.test(l));
  if (piped.length >= 2 && piped.length >= filled.length * 0.6) {
    const rows = lines
      .filter((l) => !/^\s*\|[\s:|-]+\|\s*$/.test(l))
      .map((l) =>
        l
          .trim()
          .replace(/^\||\|$/g, "")
          .split(/(?<!\\)\|/)
          .map((c) => c.replace(/\\\|/g, "|").replace(/\*\*/g, "").replace(/<br\s*\/?>/gi, "\n").trim()),
      );
    return { rows, commas: false };
  }

  const labelled = filled.filter((l) => {
    const m = readMark(l.trim(), true);
    return m && m.mark.kind !== "category";
  }).length;
  for (const d of [",", ";"]) {
    if (!text.includes(d)) continue;
    const rows = splitRows(text, d);
    const real = rows.filter((r) => !blankRow(r));
    const widths = real.map((r) => r.length);
    if (real.slice(0, 5).some(headerOf)) return { rows, commas: true };
    if (labelled >= Math.max(1, real.length * 0.3)) continue;
    // category, 100, clue, answer (a comma in a clue may make some rows longer)
    const valued = real.filter((r) => r.length >= 4 && (valueOf(r[1]) !== null || valueOf(r[2]) !== null)).length;
    if (valued >= real.length * 0.7) return { rows, commas: true };
    const same = widths.every((w) => w === widths[0]);
    if (same && real.length >= 2 && widths[0] >= 2) return { rows, commas: true };
  }
  return null;
}

function readTable({ rows, commas }: { rows: string[][]; commas: boolean }, opts: ParseOptions, notes: Notes): Draft {
  const real = rows.filter((r) => !blankRow(r));
  const headAt = rows.findIndex((r, i) => i < 10 && !blankRow(r) && !!headerOf(r));
  if (headAt >= 0) {
    for (const r of rows.slice(0, headAt)) notes.skip(...r);
    return readList(rows.slice(headAt + 1), headerOf(rows[headAt])!, opts, notes, rows[headAt]);
  }

  // No header: the shape of the columns has to tell.
  const width = Math.max(...real.map((r) => r.findLastIndex(Boolean) + 1));
  const full = real.filter((r) => r.filter(Boolean).length > 1);
  const share = (i: number, test: (s: string) => boolean) => {
    const cells = full.map((r) => r[i] ?? "").filter(Boolean);
    return cells.length >= full.length * 0.5 ? cells.filter(test).length / cells.length : 0;
  };
  const values = (i: number) => share(i, (s) => valueOf(s.replace(/\s*\bdd\b\s*/i, "")) !== null) >= 0.75;
  const text = (i: number) => share(i, (s) => valueOf(s) === null) >= 0.75 || full.filter((r) => r[i]).length < full.length * 0.5;
  const names = (i: number) => {
    // Category names repeat down the column, or stand only on their first row.
    const cells = full.map((r) => r[i] ?? "");
    const set = cells.filter(Boolean);
    return set.length > 0 && !!cells[0] && (set.length <= cells.length * 0.6 || new Set(set).size <= set.length * 0.6);
  };

  // A grid with point values down the side starts with a row of names.
  const gridTop = values(0) && valueOf(real[0][0]) === null && real[0].filter(Boolean).length >= 2;
  let at: Columns | null = null;
  if (!gridTop) {
    if (width >= 5 && values(2) && text(1)) at = { round: 0, category: 1, value: 2, clue: 3, answer: 4 };
    else if (width >= 3 && values(1) && text(0)) at = { category: 0, value: 1, clue: 2, answer: 3 };
    else if (width === 4 && values(2) && text(1) && names(1)) at = { round: 0, category: 1, value: 2, clue: 3 };
    else if (width >= 3 && values(0) && text(1)) at = width === 3 || full.every((r) => r.findLastIndex(Boolean) <= 3 && (!r[3] || YES.test(r[3]))) ? { value: 0, clue: 1, answer: 2 } : null;
    else if (width >= 3 && names(0) && real.length > 2) at = { category: 0, clue: 1, answer: 2 };
    else if (width === 2) at = values(0) ? { value: 0, clue: 1 } : { clue: 0, answer: 1 };
  }
  if (!at) return readGrid(rows, opts, notes);

  // One more column of yes/no marks is the Daily Double.
  const lastUsed = Math.max(...Object.values(at));
  const flags = full.map((r) => r[lastUsed + 1] ?? "").filter(Boolean);
  if (flags.length && flags.every((f) => YES.test(f) || NO.test(f))) at.dd = lastUsed + 1;
  // Commas that were not in quotes cut a clue into pieces: put them back together.
  else if (commas && flags.length && at.answer !== undefined) {
    const from = at.clue!;
    notes.guess("Some clues had commas without quotes around them. The part after the last comma was read as the answer.");
    rows = rows.map((r) => {
      const end = r.findLastIndex(Boolean);
      return end <= from + 1 ? r : [...r.slice(0, from), r.slice(from, end).join(", "), r[end]];
    });
  }
  if (width === 2) notes.guess(values(0) ? "The first column was read as point values, the second as clues." : "The first column was read as clues, the second as answers.");
  return readList(rows, at, opts, notes);
}

function readJson(text: string, notes: Notes): ParsedBoard | null {
  const start = text.search(/[[{]/);
  if (start < 0 || !(/^\s*[[{]/.test(text) || /"rounds"\s*:/.test(text))) return null;
  const from = text.indexOf("{", start) >= 0 ? text.indexOf("{", start) : start;
  const looksLikeJson = /"\s*:/.test(text);
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(from, text.lastIndexOf("}") + 1));
  } catch {
    if (!looksLikeJson) return null;
    throw new Error("The board text is not complete. Copy the whole reply, from the first { to the last }, and paste it again.");
  }
  let parsed: ReturnType<typeof boardFromJson>;
  try {
    parsed = boardFromJson(raw);
  } catch (e) {
    throw new Error(`This has the look of a board, but parts are missing or named differently. If an AI wrote it, ask for it again in the exact shape from the prompt. First problem: ${describeBoardError(e).split("; ")[0]}`);
  }
  // Rows past the last point value are cut off by the format; say which.
  const inner = (raw as { content?: unknown }).content ?? raw;
  type Loose = { rounds: { categories: { name?: string; clues: Record<string, unknown>[] }[] }[] };
  (inner as Loose).rounds.forEach((r, ri) =>
    r.categories.forEach((c) =>
      c.clues.slice(parsed.content.rounds[ri].values.length).forEach((q) => notes.skip([q.question ?? q.text, q.answer].filter(Boolean).join(" - "))),
    ),
  );
  return { ...parsed, source: "json", guessed: [], skipped: notes.skipped, valuesGiven: parsed.content.rounds.map(() => true), splitRounds: false };
}

// ---------------------------------------------------- from draft to board

/** Cut one list of categories in two when the point values (or the number of categories) say so. */
function splitByValues(columns: Column[], source: ParsedBoard["source"], notes: Notes): Column[][] | null {
  const valuesOf = (c: Column) => c.cells.map((q) => q.value).filter((v): v is number => v !== null);
  if (columns.length > 1 && columns.every((c) => valuesOf(c).length)) {
    const least = Math.min(...columns.flatMap(valuesOf));
    const max = (l: Column[]) => Math.max(...l.flatMap(valuesOf));
    // Round two counts in steps twice as big, to values twice as high.
    const big = columns.filter((c) => least > 0 && valuesOf(c).length > 1 && valuesOf(c).every((v) => v % (2 * least) === 0));
    const small = columns.filter((c) => !big.includes(c));
    const second = small.length ? big.filter((c) => max([c]) >= 1.5 * max(small)) : [];
    if (second.length) {
      notes.guess("Split into two rounds by the point values.");
      return [columns.filter((c) => !second.includes(c)), second];
    }
  }
  const n = joinSameNames(columns).length;
  const parts = n > MAX_COLS ? Math.min(MAX_ROUNDS, Math.ceil(n / (n % 6 === 0 && n / 6 <= MAX_ROUNDS ? 6 : MAX_COLS))) : source !== "grid" && n > 6 && n % 2 === 0 ? 2 : 1;
  if (parts === 1) return null;
  const joined = joinSameNames(columns);
  const each = Math.ceil(n / parts);
  notes.guess(`${n} categories are a lot for one round, so they were split into ${parts} rounds.`);
  return Array.from({ length: parts }, (_, i) => joined.slice(i * each, i === parts - 1 ? undefined : (i + 1) * each));
}

/** Two columns with one name in one round came from a value that was used twice. */
function joinSameNames(columns: Column[]): Column[] {
  const out: Column[] = [];
  for (const c of columns) {
    const have = c.name && out.find((o) => o.name.toLowerCase() === c.name.toLowerCase());
    if (have) have.cells = [...have.cells, ...c.cells];
    else out.push({ ...c });
  }
  return out;
}

/** Cut text to what a field holds. The rest is reported, never lost. */
function fit(text: string, max: number, notes: Notes): string {
  if (text.length <= max) return text;
  // Do not cut an emoji in half.
  let end = /[\uD800-\uDBFF]/.test(text[max - 1]) ? max - 1 : max;
  // Nor a word, when there is a space nearby.
  const space = text.slice(0, end).search(/[\s,;][^\s,;]*$/);
  if (space > max * 0.7) end = space;
  notes.skip(text.slice(end));
  return text.slice(0, end).trimEnd();
}

function buildRound(section: Section, index: number, notes: Notes): { round: Round; given: boolean } {
  const kind: Round["kind"] = index === 0 ? "single" : "double";
  const standard = kind === "double" ? DOUBLE_VALUES : SINGLE_VALUES;
  const step = standard[0];
  const used = section.columns.slice(0, MAX_COLS);
  const describe = (c: Column, q: Cell) => [c.name, q.value !== null ? `$${q.value}` : "", q.clue, q.answer].filter(Boolean).join(" | ");
  for (const c of section.columns.slice(MAX_COLS)) {
    if (!c.cells.length) notes.skip(c.name);
    for (const q of c.cells) if (q.clue || q.answer) notes.skip(describe(c, q));
  }
  const given = [...new Set(used.flatMap((c) => c.cells.map((q) => q.value)).filter((v): v is number => v !== null))].sort((a, b) => a - b).slice(0, MAX_ROWS);
  const tallest = Math.max(1, ...used.map((c) => Math.max(c.cells.length, ...c.cells.map((q) => (q.value === null ? (q.row ?? 0) + 1 : 0)))));
  const rows = Math.min(MAX_ROWS, Math.max(tallest, given.length));
  const values = given.slice();
  while (values.length < rows) values.push(given.length ? Math.min(100_000, values.at(-1)! + step) : (standard[values.length] ?? step * (values.length + 1)));

  let moved = 0;
  const categories: Category[] = used.map((c) => {
    const clues = values.map(() => emptyClue());
    const taken = values.map(() => false);
    const homeless: Cell[] = [];
    const place = (row: number, q: Cell) => {
      clues[row] = { ...clues[row], text: fit(q.clue, 2000, notes), answer: fit(q.answer, 1000, notes), dailyDouble: q.dd };
      taken[row] = true;
    };
    for (const q of c.cells) {
      if (!q.clue && !q.answer) continue;
      const row = q.value !== null ? values.indexOf(q.value) : (q.row ?? -1);
      if (row >= 0 && row < rows && !taken[row]) place(row, q);
      else homeless.push(q);
    }
    for (const q of homeless) {
      const row = taken.indexOf(false);
      if (row < 0) notes.skip(describe(c, q));
      else {
        if (q.value !== null) moved++;
        place(row, q);
      }
    }
    return { id: newId("k"), name: fit(c.name.replace(/\s+/g, " "), 200, notes), clues };
  });
  if (moved) notes.guess(`${moved} clue${moved === 1 ? "" : "s"} had a point value that was already taken, so ${moved === 1 ? "it was" : "they were"} put on a free row.`);
  const plain = !section.key || /^(\d+|round\s*#?\s*\d+)$/i.test(section.key);
  const usual = index === 0 ? "Jeopardy!" : index === 1 ? "Double Jeopardy!" : `Round ${index + 1}`;
  return { round: { id: newId("r"), kind, name: plain ? usual : fit(section.key, 80, notes), values, categories }, given: given.length > 0 };
}

const listText = (c: Column) => [c.name, ...c.cells.flatMap((q) => [q.clue, q.answer])].filter(Boolean).join(" | ");

export function parseBoardText(input: string, opts: ParseOptions = {}): ParsedBoard {
  const notes = new Notes();
  // The database cannot store a NUL character.
  let text = input.replace(/\r\n?/g, "\n").replace(/[\u0000\uFEFF]/g, "").replace(/\u00a0/g, " ");
  if (!text.trim()) throw new Error("There is nothing to read yet.");
  const json = readJson(text, notes);
  if (json) return json;
  // A code fence around a table or a list.
  text = text.replace(/^\s*```[a-z]*[ ]*$/gim, "");

  const all = text.split("\n");
  if (all.length > MAX_LINES) {
    notes.skip(`Everything after line ${MAX_LINES} (${all.length - MAX_LINES} more lines)`);
    text = all.slice(0, MAX_LINES).join("\n");
  }
  const table = tableRows(text);
  const draft = table ? readTable(table, opts, notes) : readText(text, opts, notes);

  let sections = draft.sections;
  let splitRounds = false;
  if (sections.length === 1 && !sections[0].key && !opts.oneRound) {
    const parts = splitByValues(sections[0].columns, draft.source, notes);
    if (parts) {
      sections = parts.map((columns) => ({ key: "", columns }));
      splitRounds = true;
    }
  }
  // Only a list can hold one category in two pieces; in a grid two columns with one name are two.
  if (draft.source === "table") sections = sections.map((s) => ({ ...s, columns: joinSameNames(s.columns) }));
  for (const s of sections.slice(MAX_ROUNDS)) notes.skip(s.key, ...s.columns.map(listText));
  sections = sections.slice(0, MAX_ROUNDS);

  const built = sections.map((s, i) => buildRound(s, i, notes));
  const [first, ...others] = draft.finals;
  for (const f of others) notes.skip([f.category, f.clue, f.answer].filter(Boolean).join(" | "));
  const final: FinalClue | null = first ? { category: fit(first.category, 200, notes), text: fit(first.clue, 2000, notes), answer: fit(first.answer, 1000, notes), media: null, answerMedia: null } : null;

  const content = boardContentSchema.parse({ rounds: built.map((b) => b.round), final });
  const count = countBoard(content);
  if (!count.clues && !count.answers && !count.names && !final) throw new Error("No clues found in that. Copy the cells or lines with the categories, clues and answers, and paste them again.");
  return { content, source: draft.source, guessed: [...notes.guessed], skipped: notes.skipped, valuesGiven: built.map((b) => b.given), splitRounds };
}

export interface BoardCount {
  clues: number;
  answers: number;
  /** Named categories. */
  names: number;
  /** Clues the host would have no answer for. */
  noAnswer: number;
}

export function countBoard(content: BoardContent): BoardCount {
  const cats = content.rounds.flatMap((r) => r.categories);
  const cells = cats.flatMap((c) => c.clues);
  return {
    clues: cells.filter(isPlayable).length,
    answers: cells.filter((q) => q.answer.trim() || q.answerMedia).length,
    names: cats.filter((c) => c.name.trim()).length,
    noAnswer: cells.filter((q) => isPlayable(q) && !q.answer.trim() && !q.answerMedia).length,
  };
}

/** A title for a board that came without one: its first categories ("Rivers, Bands and more"). */
export function namedAfter(content: BoardContent): string {
  const names = [...new Set(content.rounds.flatMap((r) => r.categories.map((c) => c.name.trim())))].filter((n) => n && !/^category \d+$/i.test(n));
  if (!names.length) return "Untitled board";
  return names.length < 3 ? names.join(" and ") : `${names[0]}, ${names[1]} and more`;
}

/** For a paste that has the two the other way round. */
export function swapCluesAndAnswers(content: BoardContent): BoardContent {
  // An answer holds 1000 characters; a clue longer than that stays where it is.
  const swap = <T extends Pick<Clue, "text" | "answer" | "media" | "answerMedia">>(q: T): T =>
    q.text.length > 1000 ? q : { ...q, text: q.answer, answer: q.text, media: q.answerMedia, answerMedia: q.media };
  return {
    ...content,
    rounds: content.rounds.map((r) => ({ ...r, categories: r.categories.map((c) => ({ ...c, clues: c.clues.map(swap) })) })),
    final: content.final ? swap(content.final) : content.final,
  };
}
