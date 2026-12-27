import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { boardContentSchema, type BoardContent } from "./board";
import { countBoard, parseBoardText, namedAfter, swapCluesAndAnswers, type ParseOptions } from "./parseBoardText";

// ------------------------------------------------------------ one board, many layouts

const CATS = [
  ["Pig Tales", "Bar Snacks", "90s Movies", "Colorado", "Science-ish", "Before & After"],
  ["World Capitals", "One Hit Wonders", "Famous Marks", "Beer", "Dog Breeds", "Words With Q"],
];
interface Q {
  round: number;
  cat: string;
  value: number;
  clue: string;
  answer: string;
}
const ALL: Q[] = CATS.flatMap((names, r) =>
  names.flatMap((cat) => [1, 2, 3, 4, 5].map((i) => ({ round: r + 1, cat, value: (r + 1) * 100 * i, clue: `This is a realistic clue ${r + 1}-${i} about ${cat}, more or less`, answer: `What is ${cat} ${i}?` }))),
);
const ONE = ALL.filter((q) => q.round === 1);
const FINAL = { cat: "Fairy Tales", clue: "The third little pig builds his house of these", answer: "What are bricks?" };
const tsv = (rows: unknown[][]) => rows.map((r) => r.join("\t")).join("\n");
const csv = (rows: unknown[][]) => rows.map((r) => r.map((f) => (/[",\n]/.test(String(f)) ? `"${String(f).replace(/"/g, '""')}"` : f)).join(",")).join("\n");

const list = (c: BoardContent): Q[] =>
  c.rounds.flatMap((r, ri) => r.categories.flatMap((k) => k.clues.flatMap((q, i) => (q.text || q.answer ? [{ round: ri + 1, cat: k.name, value: r.values[i], clue: q.text, answer: q.answer }] : []))));
const by = (l: Q[]) => l.map((q) => [q.round, q.cat, q.value, q.clue, q.answer].join("|")).sort();

function expectBoard(text: string, want: Q[], final: typeof FINAL | null, opts?: ParseOptions) {
  const p = parseBoardText(text, opts);
  expect(by(list(p.content))).toEqual(by(want));
  if (final) expect(p.content.final).toMatchObject({ category: final.cat, text: final.clue, answer: final.answer });
  else expect(p.content.final).toBeNull();
  expect(p.skipped).toEqual([]);
  return p;
}
const row5 = (q: Q) => [q.round, q.cat, q.value, q.clue, q.answer];
const row4 = (q: Q) => [q.cat, q.value, q.clue, q.answer];
const FINAL5 = ["Final", FINAL.cat, "", FINAL.clue, FINAL.answer];

describe("parseBoardText: lists from a spreadsheet", () => {
  it("our own five columns, with or without a header, tabs or commas", () => {
    const head = ["round", "category", "value", "clue", "answer"];
    for (const f of [tsv, csv]) {
      expectBoard(f([head, ...ALL.map(row5), FINAL5]), ALL, FINAL);
      expectBoard(f([...ALL.map(row5), FINAL5]), ALL, FINAL);
    }
  });

  it("columns in any order, under any usual name, with title rows above", () => {
    const rows = ALL.map((q) => [q.answer, q.clue, `$${q.value}`, q.round, q.cat]);
    const p = parseBoardText(tsv([["Pub night"], ["Answer", "Question", "Points", "Round", "Topic"], ...rows]));
    expect(by(list(p.content))).toEqual(by(ALL));
    expect(p.skipped).toEqual(["Pub night"]);
  });

  it("the show's own wording: the clue, and the question that answers it", () => {
    expectBoard(tsv([["Category", "Value", "Clue", "Question"], ...ONE.map(row4)]), ONE, null);
  });

  it("a category or a round only on its first row (merged cells)", () => {
    const merged = ALL.map((q, i) => [i % 30 ? "" : q.round, i % 5 ? "" : q.cat, q.value, q.clue, q.answer]);
    expect(expectBoard(tsv(merged), ALL, null).guessed.join()).toContain("48 rows");
    expectBoard(tsv(ONE.map((q, i) => [i % 5 ? "" : q.cat, q.value, q.clue, q.answer])), ONE, null);
    expectBoard(tsv([["category", "points", "clue", "answer"], ...ONE.map((q, i) => [i % 5 ? "" : q.cat, q.value, q.clue, q.answer])]), ONE, null);
  });

  it("both rounds in four columns: the point values tell them apart", () => {
    const p = expectBoard(tsv([...ALL.map(row4), ["Final Jeopardy", FINAL.cat, FINAL.clue, FINAL.answer]]), ALL, FINAL);
    expect(p.splitRounds).toBe(true);
    expect(p.guessed).toContain("Split into two rounds by the point values.");
    const one = parseBoardText(tsv(ALL.map(row4)), { oneRound: true });
    expect(one.content.rounds).toHaveLength(1);
    expect(countBoard(one.content).clues).toBe(60);
    expect(one.skipped).toEqual([]);
  });

  it("the same category name in both rounds stays two categories", () => {
    const rows = [100, 200, 300, 400, 500, 200, 400, 600, 800, 1000].map((v, i) => ["Pigs", v, `clue ${i}`, `answer ${i}`]);
    const p = parseBoardText(tsv(rows));
    expect(p.content.rounds.map((r) => r.values)).toEqual([[100, 200, 300, 400, 500], [200, 400, 600, 800, 1000]]);
    expect(p.skipped).toEqual([]);
  });

  it("twelve categories with one scale become two rounds of six, and say so", () => {
    const rows = ALL.map((q) => [q.cat, q.value / q.round, q.clue, q.answer]);
    const p = parseBoardText(tsv(rows));
    expect(p.content.rounds.map((r) => r.categories.length)).toEqual([6, 6]);
    expect(p.splitRounds).toBe(true);
    expect(p.guessed.join()).toContain("12 categories");
  });

  it("a value used twice in a category moves to a free row, and a missing one stays blank", () => {
    const p = parseBoardText(tsv([["Sci", 100, "a", "A"], ["Sci", 200, "b", "B"], ["Sci", 200, "c", "C"], ["Art", 100, "d", "D"], ["Art", 200, "e", "E"], ["Art", 300, "f", "F"]]));
    expect(p.content.rounds).toHaveLength(1);
    expect(p.content.rounds[0].categories[0].clues.map((q) => q.text)).toEqual(["a", "b", "c"]);
    expect(p.guessed.join()).toContain("already taken");
  });

  it("Daily Doubles, from a column, the value or the clue", () => {
    const p = parseBoardText(tsv([["category", "value", "clue", "answer", "Daily Double"], ["Sci", 100, "a", "A", "yes"], ["Sci", "200 DD", "b", "B", ""], ["Sci", 300, "c (Daily Double)", "C", "no"], ["Sci", 400, "d", "D", ""]]));
    expect(p.content.rounds[0].categories[0].clues.map((q) => q.dailyDouble)).toEqual([true, true, true, false]);
    expect(p.content.rounds[0].categories[0].clues[2].text).toBe("c");
    const bare = parseBoardText("Sci\t100\ta\tA\tdd\nSci\t200\tb\tB\t");
    expect(bare.content.rounds[0].categories[0].clues.map((q) => q.dailyDouble)).toEqual([true, false]);
  });

  it("commas inside clues with no quotes: the clue is put back together, and it says so", () => {
    const p = parseBoardText(ONE.map((q) => row4(q).join(", ")).join("\n"));
    expect(by(list(p.content))).toEqual(by(ONE));
    expect(p.guessed.join()).toContain("commas without quotes");
  });

  it("a stray quote mark does not swallow the rows after it", () => {
    const p = parseBoardText('Music\t100\t"Hey Jude" was sung by them\tThe Beatles\nMusic\t200\t"Heroes was sung by him\tBowie\nMusic\t300\tHe sang "Thriller"\tJackson');
    expect(list(p.content).map((q) => q.clue)).toEqual(['"Hey Jude" was sung by them', '"Heroes was sung by him', 'He sang "Thriller"']);
  });

  it("three columns: category, clue and answer; or value, clue and answer under a heading", () => {
    expectBoard(tsv(ONE.map((q) => [q.cat, q.clue, q.answer])), ONE, null);
    expectBoard(tsv(CATS[0].flatMap((c) => [[c], ...ONE.filter((q) => q.cat === c).map((q) => [q.value, q.clue, q.answer])])), ONE, null);
  });

  it("two columns: clue and answer, in groups", () => {
    const blank = ONE.map((q) => ({ ...q, cat: "" }));
    const p = expectBoard(tsv(ONE.map((q) => [q.clue, q.answer])), blank, null);
    expect(p.guessed.join()).toContain("every 5 rows");
    expectBoard(tsv([["Question", "Answer"], ...ONE.map((q) => [q.clue, q.answer])]), blank, null);
    expectBoard(tsv(CATS[0].flatMap((c) => [[c, ""], ...ONE.filter((q) => q.cat === c).map((q) => [q.clue, q.answer])])), ONE, null);
    expect(parseBoardText(tsv(ONE.slice(0, 6).map((q) => [q.clue, q.answer])), { rows: 3 }).content.rounds[0].values).toEqual([100, 200, 300]);
  });

  it("extra columns are named, and their text is listed as skipped", () => {
    const p = parseBoardText(tsv([["Category", "Value", "Clue", "Answer", "Source"], ["Sci", 100, "a", "A", "wikipedia"]]));
    expect(p.guessed.join()).toContain("Source");
    expect(p.skipped).toEqual(["Source", "wikipedia"]);
  });
});

describe("parseBoardText: board-shaped grids", () => {
  const cell = (r: number, c: number, i: number) => ALL[r * 30 + c * 5 + i];
  const idx = [0, 1, 2, 3, 4];
  const cols = [0, 1, 2, 3, 4, 5];

  it("names on top, clues under them; answers missing and said so by the count", () => {
    const p = expectBoard(tsv([CATS[0], ...idx.map((i) => cols.map((c) => cell(0, c, i).clue))]), ONE.map((q) => ({ ...q, answer: "" })), null);
    expect(countBoard(p.content)).toMatchObject({ clues: 30, answers: 0, noAnswer: 30 });
  });

  it("with point values down the side, and answers on the row below", () => {
    const grid = [["", ...CATS[0]], ...idx.flatMap((i) => [[`$${(i + 1) * 100}`, ...cols.map((c) => cell(0, c, i).clue)], ["", ...cols.map((c) => cell(0, c, i).answer)]])];
    expectBoard(tsv(grid), ONE, null);
    expectBoard(tsv(grid.map((r) => r.slice(1))), ONE, null);
  });

  it("answers in the next column, with an empty or an Answer heading, or labels under the names", () => {
    const body = idx.map((i) => cols.flatMap((c) => [cell(0, c, i).clue, cell(0, c, i).answer]));
    expectBoard(tsv([CATS[0].flatMap((c) => [c, ""]), ...body]), ONE, null);
    expectBoard(tsv([CATS[0].flatMap((c) => [c, "Answer"]), ...body]), ONE, null);
    expectBoard(tsv([CATS[0].flatMap((c) => [c, ""]), CATS[0].flatMap(() => ["Clue", "Answer"]), ...body]), ONE, null);
  });

  it("answers in a second block, with a heading, the names again, or only a blank line", () => {
    const clues = idx.map((i) => cols.map((c) => cell(0, c, i).clue));
    const answers = idx.map((i) => cols.map((c) => cell(0, c, i).answer));
    expectBoard(tsv([CATS[0], ...clues, [], CATS[0], ...answers]), ONE, null);
    expectBoard(tsv([CATS[0], ...clues, [], ["Answers"], CATS[0], ...answers]), ONE, null);
    expectBoard(tsv([CATS[0], ...clues, [], ["Answers"], ...answers]), ONE, null);
    expect(expectBoard(tsv([CATS[0], ...clues, [], ...answers]), ONE, null).guessed.join()).toContain("same size");
  });

  it("clue and answer in one cell", () => {
    expectBoard(tsv([CATS[0], ...idx.map((i) => cols.map((c) => `${cell(0, c, i).clue} - ${cell(0, c, i).answer}`))]), ONE, null);
    expectBoard(tsv([CATS[0], ...idx.map((i) => cols.map((c) => `"${cell(0, c, i).clue}\n${cell(0, c, i).answer}"`))]), ONE, null);
  });

  it("two rounds and a final on one sheet", () => {
    const grid = (r: number) => [["", ...CATS[r]], ...idx.flatMap((i) => [[(r + 1) * 100 * (i + 1), ...cols.map((c) => cell(r, c, i).clue)], ["", ...cols.map((c) => cell(r, c, i).answer)]])];
    const p = expectBoard(tsv([["JEOPARDY!"], ...grid(0), [], ["DOUBLE JEOPARDY!"], ...grid(1), [], ["FINAL JEOPARDY"], [FINAL.cat], [FINAL.clue], [FINAL.answer]]), ALL, FINAL);
    expect(p.content.rounds.map((r) => r.name)).toEqual(["JEOPARDY!", "DOUBLE JEOPARDY!"]);
    expectBoard(tsv([...grid(0), [], ...grid(1), [], ["Final", FINAL.cat, FINAL.clue, FINAL.answer]]), ALL, FINAL);
  });

  it("a small 3 by 3 grid is not mistaken for a list", () => {
    const p = parseBoardText(tsv([["Pigs", "Cows", "Hens"], ["p1", "c1", "h1"], ["p2", "c2", "h2"], ["p3", "c3", "h3"]]));
    expect(p.source).toBe("grid");
    expect(p.content.rounds[0].categories.map((c) => c.clues.map((q) => q.text))).toEqual([["p1", "p2", "p3"], ["c1", "c2", "c3"], ["h1", "h2", "h3"]]);
  });

  it("a hole in the grid stays a hole", () => {
    const p = parseBoardText(tsv([["Pigs", "Cows", "Hens"], ["p1", "", "h1"], ["p2", "c2", ""], ["p3", "c3", "h3"]]));
    expect(p.content.rounds[0].categories.map((c) => c.clues.map((q) => q.text))).toEqual([["p1", "p2", "p3"], ["", "c2", "c3"], ["h1", "", "h3"]]);
  });

  it("a Markdown table", () => {
    const md = ["Here is your board:", "", "| Category | Value | Clue | Answer |", "|---|---:|---|---|", ...ONE.map((q) => `| ${row4(q).join(" | ")} |`)].join("\n");
    const p = parseBoardText(md);
    expect(by(list(p.content))).toEqual(by(ONE));
    expect(p.skipped).toEqual(["Here is your board:"]);
  });
});

describe("parseBoardText: documents", () => {
  const doc = (qs: Q[], line: (q: Q, i: number) => string, gap = "") => [...new Set(qs.map((q) => q.cat))].map((c) => [c, ...qs.filter((q) => q.cat === c).map(line)].join("\n")).join(`\n${gap}`);

  it("headings with valued, numbered or bulleted lines", () => {
    for (const gap of ["", "\n"]) {
      expectBoard(doc(ONE, (q) => `${q.value}. ${q.clue} - ${q.answer}`, gap), ONE, null);
      expectBoard(doc(ONE, (q) => `$${q.value}: ${q.clue} (${q.answer})`, gap), ONE, null);
      expectBoard(doc(ONE, (q, i) => `${i + 1}. ${q.clue} | ${q.answer}`, gap), ONE, null);
      expectBoard(doc(ONE, (q) => `• ${q.clue} – ${q.answer}`, gap), ONE, null);
      expectBoard(doc(ONE, (q, i) => `${i + 1}.\t${q.clue} -> ${q.answer}`, gap), ONE, null);
    }
  });

  it("the answer on its own line, with or without a label", () => {
    for (const gap of ["", "\n"]) {
      expectBoard(doc(ONE, (q) => `$${q.value}\n${q.clue}\n${q.answer}`, gap), ONE, null);
      expectBoard(doc(ONE, (q) => `${q.value}. ${q.clue}\n${q.answer}`, gap), ONE, null);
      expectBoard(doc(ONE, (q, i) => `${i + 1}) ${q.clue}\nAnswer: ${q.answer}`, gap), ONE, null);
      expectBoard(doc(ONE, (q) => `Q: ${q.clue}\nA: ${q.answer}`, gap), ONE, null);
      expectBoard(doc(ONE, (q) => `${q.clue}\nAnswer: ${q.answer}`, gap), ONE, null);
    }
  });

  it("a dash inside a clue is left alone when the answers are on their own lines", () => {
    const qs = ONE.map((q) => ({ ...q, clue: `${q.clue} - really - yes` }));
    expectBoard(doc(qs, (q) => `${q.value}. ${q.clue}\n${q.answer}`), qs, null);
  });

  it("two rounds, a title and a final, as an assistant writes them", () => {
    const text = [
      "Round 1",
      doc(ONE, (q) => `- **$${q.value}:** ${q.clue}\n- **Answer:** ${q.answer}`, "\n").replace(/^(?=[A-Z0-9][^\n]*$)/gm, "### "),
      "## Double Jeopardy!",
      doc(ALL.filter((q) => q.round === 2), (q) => `- $${q.value}: ${q.clue} - ${q.answer}`, "\n"),
      "Final Jeopardy",
      `Category: ${FINAL.cat}`,
      `Clue: ${FINAL.clue}`,
      `Answer: ${FINAL.answer}`,
    ].join("\n\n");
    expectBoard(text, ALL, FINAL);
    for (const tail of [`Final: ${FINAL.cat}\n${FINAL.clue}\n${FINAL.answer}`, `Final Jeopardy!\n${FINAL.cat}\n${FINAL.clue} - ${FINAL.answer}`, `Final category: ${FINAL.cat}\nFinal clue: ${FINAL.clue}\nFinal answer: ${FINAL.answer}`])
      expectBoard(`${doc(ONE, (q) => `${q.value}. ${q.clue} - ${q.answer}`)}\n\n${tail}`, ONE, FINAL);
  });

  it("clues with no answers: the next category's name is not taken for one", () => {
    const p = parseBoardText("Pigs\n100. a pig\n200. another pig\nCows\n100. a cow\n200. another cow");
    expect(p.content.rounds[0].categories.map((c) => [c.name, ...c.clues.map((q) => q.text)])).toEqual([["Pigs", "a pig", "another pig"], ["Cows", "a cow", "another cow"]]);
    expect(countBoard(p.content).answers).toBe(0);
  });

  it("a year at the start of a clue is not a number to strip", () => {
    const p = parseBoardText("History\n1. 1969 - the year of this landing | The Moon\n2. 1984. Orwell wrote it | Nineteen Eighty-Four\n1999 - Prince sang about it | 1999");
    expect(list(p.content).map((q) => q.clue)).toEqual(["1969 - the year of this landing", "1984. Orwell wrote it", "1999 - Prince sang about it"]);
  });

  it("lines with nothing to go by are read as a guess, and it says so", () => {
    const p = parseBoardText("Pig Tales\nHe huffed and puffed at three houses\nThe wolf\nShe wrote about a pig and a spider\nE. B. White");
    expect(list(p.content).map((q) => [q.cat, q.clue, q.answer])).toEqual([["Pig Tales", "He huffed and puffed at three houses", "The wolf"], ["Pig Tales", "She wrote about a pig and a spider", "E. B. White"]]);
    expect(p.guessed.join()).toContain("check which lines");
  });
});

describe("parseBoardText: an assistant's reply", () => {
  const simple = { title: "Space", description: "Easy", tags: ["space"], rounds: [{ values: [100], categories: [{ name: "Planets", clues: [{ question: "Red one", answer: "Mars" }, { question: "Big one", answer: "Jupiter" }] }] }], final: null };

  it("JSON, fenced, with words around it; rows past the values are listed", () => {
    const p = parseBoardText("Here you go!\n```json\n" + JSON.stringify(simple, null, 2) + "\n```\nEnjoy!");
    expect(p).toMatchObject({ source: "json", title: "Space", description: "Easy", tags: ["space"] });
    expect(list(p.content)).toHaveLength(1);
    expect(p.skipped).toEqual(["Big one - Jupiter"]);
  });

  it("says what is wrong with half a reply, or with nothing useful", () => {
    expect(() => parseBoardText(JSON.stringify(simple).slice(0, 90))).toThrow(/not complete/);
    expect(() => parseBoardText('{"rounds": [{"categories": []}]}')).toThrow(/look of a board/);
    expect(() => parseBoardText("   ")).toThrow();
    expect(() => parseBoardText("Hello")).toThrow(/No clues/);
  });
});

describe("limits", () => {
  it("lists what is over the size of a board instead of cutting it", () => {
    const rows = Array.from({ length: 14 }, (_, c) => Array.from({ length: 14 }, (_, i) => [1, `Cat ${c}`, i + 1, `clue-${c}-${i};`, `answer-${c}-${i};`])).flat();
    const p = parseBoardText(tsv([["round", "category", "value", "clue", "answer"], ...rows]));
    const text = JSON.stringify(p.content) + p.skipped.join("\n");
    for (const r of rows) {
      expect(text).toContain(r[3]);
      expect(text).toContain(r[4]);
    }
    expect(p.skipped).toHaveLength(14 * 14 - 12 * 12);
  });

  it("keeps the tail of a clue that is too long, and stays fast on a huge paste", () => {
    const long = `${"x".repeat(1999)}😀tail`;
    const p = parseBoardText(`Sci\t100\t${long}\tA`);
    const q = p.content.rounds[0].categories[0].clues[0];
    expect(q.text + p.skipped[0]).toBe(long);
    const started = Date.now();
    const big = parseBoardText(Array.from({ length: 60_000 }, (_, i) => `1,Cat ${i},${i + 1},Clue ${i},Answer ${i}`).join("\n"));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(big.skipped.join()).toContain("58000 more lines");
  });
});

it("swaps clues and answers for a paste that has them the other way round", () => {
  const p = parseBoardText("Sci\t100\tWater\tH2O is this");
  expect(list(swapCluesAndAnswers(p.content))[0]).toMatchObject({ clue: "H2O is this", answer: "Water" });
});

// ------------------------------------------------------------- nothing is ever lost

/** Every word of the paste that is a clue, an answer or a name must be on the board or in `skipped`. */
function missing(words: string[], text: string, opts?: ParseOptions): string[] {
  let p;
  try {
    p = parseBoardText(text, opts);
  } catch (e) {
    expect(e).toBeInstanceOf(Error);
    return []; // refused out loud: nothing was taken, and the paste is still in the box
  }
  expect(boardContentSchema.safeParse(p.content).success).toBe(true);
  const out = JSON.stringify(p.content) + "\n" + p.skipped.join("\n");
  return words.filter((w) => !out.includes(w));
}

describe("fuzz: parseBoardText loses nothing in silence", () => {
  // Cells carry a word that appears once in the paste, so a dropped cell is a missing word.
  const shape = fc.constantFrom("word", "long", "asks", "dash", "value", "blank", "round", "final", "header", "quote", "dd", "answers", "comma", "num");
  const cellText = (kind: string, w: string): { text: string; words: string[] } => {
    switch (kind) {
      case "word": return { text: w, words: [w] };
      case "long": return { text: `This is a longer clue about ${w} and other things`, words: [w] };
      case "asks": return { text: `What is ${w}?`, words: [w] };
      case "dash": return { text: `Clue ${w} - answer ${w}b`, words: [w, `${w}b`] };
      case "quote": return { text: `"${w}" he said`, words: [w] };
      case "comma": return { text: `${w}, and ${w}c`, words: [w, `${w}c`] };
      case "num": return { text: `7. ${w}`, words: [w] };
      case "round": return { text: `Round 2: ${w}`, words: [w] };
      case "final": return { text: `Final: ${w}`, words: [w] };
      case "dd": return { text: `${w} (Daily Double)`, words: [w] };
      case "value": return { text: "200", words: [] };
      case "header": return { text: "Clue", words: [] };
      case "answers": return { text: "Answers", words: [] };
      default: return { text: "", words: [] };
    }
  };

  const table = fc.array(fc.array(shape, { minLength: 1, maxLength: 7 }), { minLength: 1, maxLength: 14 });
  const opts = fc.record({ oneRound: fc.boolean(), rows: fc.constantFrom(3, 5) });

  function build(rows: string[][]) {
    const words: string[] = [];
    const cells = rows.map((r) => r.map((kind) => {
      const c = cellText(kind, `zq${words.length}x`);
      words.push(...c.words);
      return c.text;
    }));
    return { words, cells };
  }

  it("any table, tabs or commas", async () => {
    await fc.assert(
      fc.property(table, opts, fc.boolean(), (rows, o, tabs) => {
        const { words, cells } = build(rows);
        expect(missing(words, tabs ? tsv(cells) : csv(cells), o)).toEqual([]);
      }),
      { numRuns: 3000 },
    );
  });

  it("tables shaped like the real ones, with odd cells thrown in", async () => {
    const layout = fc.constantFrom(["round", "cat", "value", "clue", "answer"], ["cat", "value", "clue", "answer"], ["cat", "clue", "answer"], ["value", "clue", "answer"], ["clue", "answer"]);
    await fc.assert(
      fc.property(layout, fc.integer({ min: 2, max: 8 }), fc.boolean(), fc.array(fc.tuple(fc.nat(60), fc.nat(5), shape), { maxLength: 6 }), opts, (cols, cats, header, odd, o) => {
        const words: string[] = [];
        const w = () => (words.push(`zq${words.length}x`), words.at(-1)!);
        const cells: string[][] = [];
        for (let c = 0; c < cats; c++) {
          const name = w();
          for (let i = 1; i <= 5; i++)
            cells.push(cols.map((k) => (k === "round" ? String(c < cats / 2 ? 1 : 2) : k === "cat" ? (i > 1 && c % 2 ? "" : name) : k === "value" ? String(i * 100) : k === "clue" ? `A clue about ${w()} here` : w())));
          if (!([...cols] as string[]).includes("cat")) words.splice(words.indexOf(name), 1);
        }
        for (const [r, c, kind] of odd) {
          const row = cells[r % cells.length];
          const gone = /zq\d+x/.exec(row[c] ?? "")?.[0];
          const add = cellText(kind, `zz${r}y${c}x`);
          row[c] = add.text;
          for (let k = 0; k < c; k++) row[k] ??= "";
          if (gone && !cells.some((x) => x.some((y) => y.includes(gone)))) words.splice(words.indexOf(gone), 1);
          words.push(...add.words);
        }
        const text = tsv(header ? [cols.map((k) => (k === "cat" ? "category" : k)), ...cells] : cells);
        expect(missing(words.filter((x) => text.includes(x)), text, o)).toEqual([]);
      }),
      { numRuns: 2000 },
    );
  });

  it("any document", async () => {
    const prefix = fc.constantFrom("", "", "100. ", "$200 ", "$300: ", "1. ", "2) ", "- ", "• ", "Q: ", "A: ", "Answer: ", "Category: ", "### ", "Final: ", "1987. ", "**$400:** ", "$500\n", "Final clue: ");
    const line = fc.tuple(prefix, fc.constantFrom("word", "long", "asks", "dash", "comma", "dd", "round", "final", "quote"), fc.constantFrom("\n", "\n", "\n\n"));
    await fc.assert(
      fc.property(fc.array(line, { minLength: 1, maxLength: 30 }), opts, (lines, o) => {
        const words: string[] = [];
        const text = lines
          .map(([p, kind, end]) => {
            const c = cellText(kind, `zq${words.length}x`);
            words.push(...c.words);
            return p + c.text + end;
          })
          .join("");
        expect(missing(words, text, o)).toEqual([]);
      }),
      { numRuns: 4000 },
    );
  });

  it("any text at all gives a valid board or an Error", async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.string({ unit: "binary" }), fc.string(), fc.stringMatching(/^[\t\n",;|$0-9aA:. {}[\]-]{0,80}$/)), opts, (text, o) => {
        expect(missing([], text, o)).toEqual([]);
      }),
      { numRuns: 3000 },
    );
  });
});

describe("namedAfter", () => {
  const board = (...names: string[]) => ({ rounds: [{ name: "Jeopardy!", categories: names.map((name) => ({ name, clues: [] })) }], final: null }) as unknown as Parameters<typeof namedAfter>[0];
  it("names a board after its first categories", () => {
    expect(namedAfter(board("Rivers", "Bands", "Pigs"))).toBe("Rivers, Bands and more");
    expect(namedAfter(board("Rivers", "Bands"))).toBe("Rivers and Bands");
    expect(namedAfter(board("", "Category 2"))).toBe("Untitled board");
  });
});
