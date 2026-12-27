import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeRound } from "./board";
import { pasteCells, pastedCells, type PasteAt } from "./pasteCells";

const round = () => makeRound("single", 3, [100, 200, 300]);
const paste = (text: string, at: PasteAt) => pasteCells(round(), at, pastedCells(text, at.field)!);

describe("pastedCells", () => {
  it("leaves plain text alone, and several lines in a clue (it can be one clue)", () => {
    expect(pastedCells("just a clue", "clue")).toBeNull();
    expect(pastedCells("line one\nline two", "clue")).toBeNull();
    expect(pastedCells("one answer\n", "answer")).toBeNull();
    expect(pastedCells("a\nb", "answer")).toEqual([["a"], ["b"]]);
    expect(pastedCells("a\tb", "clue")).toEqual([["a", "b"]]);
  });
});

describe("pasteCells", () => {
  it("two columns from a clue are clue and answer, going down", () => {
    const { round: r, filled, left } = paste("c1\ta1\nc2\ta2\n", { c: 1, r: 1, field: "clue" });
    expect(r.categories[1].clues.map((q) => [q.text, q.answer])).toEqual([["", ""], ["c1", "a1"], ["c2", "a2"]]);
    expect([filled, left]).toEqual([4, []]);
  });

  it("drops a column of point values before the clue and the answer", () => {
    const { round: r } = paste("$100\tc1\ta1\n$200\tc2\ta2", { c: 0, r: 0, field: "clue" });
    expect(r.categories[0].clues[1]).toMatchObject({ text: "c2", answer: "a2" });
  });

  it("three or more columns are clues across, and what does not fit is handed back", () => {
    const { round: r, left } = paste("a\tb\tc\td\ne\tf\tg\th", { c: 1, r: 2, field: "clue" });
    expect(r.categories.map((c) => c.clues[2].text)).toEqual(["", "a", "b"]);
    expect(left).toEqual(["c", "d", "e", "f", "g", "h"]);
  });

  it("names go across, tabbed or on lines, with clues under them", () => {
    expect(paste("A\tB\tC", { c: 0, r: 0, field: "name" }).round.categories.map((c) => c.name)).toEqual(["A", "B", "C"]);
    expect(paste("A\nB", { c: 1, r: 0, field: "name" }).round.categories.map((c) => c.name)).toEqual(["", "A", "B"]);
    expect(paste("A\tB\n1st\t2nd", { c: 0, r: 0, field: "name" }).round.categories[1].clues[0].text).toBe("2nd");
  });

  it("an empty pasted cell does not wipe what is there, and holds its place", () => {
    const start = round();
    start.categories[0].clues[1].answer = "keep";
    const { round: r } = pasteCells(start, { c: 0, r: 0, field: "answer" }, pastedCells("a\n\nc", "answer")!);
    expect(r.categories[0].clues.map((q) => q.answer)).toEqual(["a", "keep", "c"]);
    expect(start.categories[0].clues[0].answer).toBe(""); // the round given is not changed
  });
});

describe("fuzz: pasteCells", () => {
  it("every pasted cell ends up on the board or in `left`", async () => {
    const at = fc.record({ c: fc.nat(2), r: fc.nat(2), field: fc.constantFrom<PasteAt["field"]>("clue", "answer", "name") });
    const cells = fc.array(fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 6 });
    await fc.assert(
      fc.property(at, cells, (where, shape) => {
        const all: string[] = [];
        const rows = shape.map((row) => row.map((on) => (on ? (all.push(`w${all.length}x`), all.at(-1)!) : "")));
        const { round: r, left, filled } = pasteCells(round(), where, rows);
        const text = JSON.stringify(r) + left.join(" ");
        for (const w of all) expect(text).toContain(w);
        expect(filled + left.length).toBe(all.length);
      }),
    );
  });
});
