import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { boardContentSchema, makeRound, type BoardContent } from "./board";
import { applyPaste } from "./applyPaste";
import { parseBoardText } from "./parseBoardText";

const empty = (): BoardContent => ({ rounds: [makeRound("single", 3, [100, 200, 300]), makeRound("double", 3, [200, 400, 600])], final: { category: "", text: "", answer: "", media: null, answerMedia: null }, theme: null });
const texts = (c: BoardContent, r = 0) => c.rounds[r].categories.map((k) => [k.name, ...k.clues.map((q) => `${q.text}/${q.answer}`)]);

describe("applyPaste", () => {
  it("replacing a round keeps its name, its type and the other rounds, and names what is left out", () => {
    const board = empty();
    board.rounds[0].name = "Warm-up";
    board.rounds[1].categories[0].name = "Stay";
    board.final!.text = "my final";
    const p = parseBoardText("1\tSci\t100\ta\tA\n2\tArt\t200\tb\tB\nFinal\tF\t\tfc\tfa");
    const { content, skipped } = applyPaste(board, p, "round", 0);
    expect(content.rounds[0]).toMatchObject({ id: board.rounds[0].id, name: "Warm-up", kind: "single", values: [100] });
    expect(content.rounds[1]).toBe(board.rounds[1]);
    expect(content.final!.text).toBe("my final");
    expect(skipped).toEqual(["Final | F | fc | fa", "Art | b | B"]);
  });

  it("keeps the round's own point values when the paste gives none", () => {
    const board = empty();
    board.rounds[1].values = [10, 20, 30];
    const p = parseBoardText("Pigs\tCows\tHens\np1\tc1\th1\np2\tc2\th2");
    expect(applyPaste(board, p, "round", 1).content.rounds[1].values).toEqual([10, 20, 30]);
    const taller = parseBoardText("Pigs\tCows\tHens\na\tb\tc\nd\te\tf\ng\th\ti\nj\tk\tl");
    expect(applyPaste(board, taller, "round", 1).content.rounds[1].values).toEqual([10, 20, 30, 40]);
  });

  it("replacing the board keeps the theme, and the final when the paste has none", () => {
    const board = { ...empty(), theme: { board: "#112233", accent: "#ffffff", font: "classic" } as unknown as BoardContent["theme"] };
    board.final!.text = "my final";
    const { content } = applyPaste(board, parseBoardText("Sci\t100\ta\tA"), "board", 0);
    expect(content.rounds).toHaveLength(1);
    expect(content.final!.text).toBe("my final");
    expect(content.theme).toBe(board.theme);
  });

  it("filling in: matches categories by name, adds missing halves, moves around what is taken", () => {
    const board = empty();
    const [a, b] = board.rounds[0].categories;
    a.name = "Art";
    b.name = "sci ";
    b.clues[0].text = "mine";
    b.clues[1].text = "Same clue";
    const p = parseBoardText("Sci\t100\tother\tO\nSci\t200\tsame clue\tS\nArt\t300\tpainting\tP\nNew\t100\tn\tN");
    const { content, skipped } = applyPaste(board, p, "fill", 0);
    expect(texts(content)).toEqual([
      ["Art", "/", "/", "painting/P"],
      ["sci ", "mine/", "Same clue/S", "other/O"],
      ["New", "n/N", "/", "/"],
    ]);
    expect(skipped).toEqual([]);
    expect(board.rounds[0].categories[1].clues[1].answer).toBe("");
  });
});

describe("fuzz: applyPaste", () => {
  it("every pasted clue lands or is named, and filling in never changes what was there", async () => {
    const cell = fc.tuple(fc.nat(6), fc.nat(4), fc.boolean(), fc.boolean());
    await fc.assert(
      fc.property(fc.array(cell, { maxLength: 10 }), fc.array(cell, { minLength: 1, maxLength: 24 }), fc.constantFrom("round" as const, "board" as const, "fill" as const), fc.nat(1), fc.boolean(), (have, pasted, mode, tab, twoRounds) => {
        const board = empty();
        have.forEach(([c, r, t, n], i) => {
          const k = board.rounds[i % 2].categories[c % 3];
          if (n) k.name = `Cat${c}`;
          if (t) k.clues[r % 3].text = `old${i}x`;
          else k.clues[r % 3].answer = `old${i}x`;
        });
        const was = JSON.parse(JSON.stringify(board)) as BoardContent;
        const words: string[] = [];
        const rows = pasted.map(([c, r, , n], i) => {
          words.push(`new${i}q`, `new${i}a`);
          return [twoRounds ? 1 + (i % 2) : 1, n ? `Cat${c}` : `Other${c}`, (r + 1) * 100, `new${i}q`, `new${i}a`].join("\t");
        });
        const p = parseBoardText(["round\tcategory\tvalue\tclue\tanswer", ...rows, "Final\tFin\t\tnewFq\tnewFa"].join("\n"));
        const { content, skipped } = applyPaste(board, p, mode, tab);
        expect(boardContentSchema.safeParse(content).success).toBe(true);
        expect(board).toEqual(was);
        const out = [JSON.stringify(content), ...skipped, ...p.skipped].join("\n");
        for (const w of [...words, "newFq", "newFa"]) expect(out).toContain(w);
        if (mode === "fill")
          was.rounds.forEach((r, ri) =>
            r.categories.forEach((k, ki) => {
              const now = content.rounds[ri].categories[ki];
              if (k.name) expect(now.name).toBe(k.name);
              k.clues.forEach((q, qi) => {
                if (q.text) expect(now.clues[qi].text).toBe(q.text);
                if (q.answer) expect(now.clues[qi].answer).toBe(q.answer);
              });
            }),
          );
      }),
      { numRuns: 1500 },
    );
  });
});
