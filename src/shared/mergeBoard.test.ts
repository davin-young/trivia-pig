import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { emptyClue, makeRound, newId, type BoardContent } from "./board";
import { mergeBoard, type BoardDoc } from "./mergeBoard";

function board(): BoardDoc {
  const content: BoardContent = { rounds: [makeRound("single", 3, [100, 200, 300]), makeRound("double", 2, [200, 400])], final: { category: "", text: "", answer: "", media: null, answerMedia: null } };
  content.rounds.forEach((r, ri) => r.categories.forEach((c, ci) => ((c.name = `Cat ${ri}${ci}`), c.clues.forEach((q, qi) => ((q.text = `clue ${ri}${ci}${qi}`), (q.answer = `ans ${ri}${ci}${qi}`))))));
  return { title: "Pub", description: "", tags: [], folder: "", content };
}
const edit = (d: BoardDoc, fn: (d: BoardDoc) => void) => {
  const copy = structuredClone(d);
  fn(copy);
  return copy;
};

describe("mergeBoard", () => {
  it("keeps both sides' edits to different cells, and to different fields of one cell", () => {
    const base = board();
    const mine = edit(base, (d) => (d.content.rounds[0].categories[0].clues[0].text = "mine"));
    const theirs = edit(base, (d) => {
      d.content.rounds[0].categories[0].clues[0].answer = "theirs";
      d.content.rounds[1].categories[1].clues[1].text = "theirs too";
      d.content.final!.category = "Zodiac";
      d.title = "Pub night";
    });
    const { doc, conflicts } = mergeBoard(base, mine, theirs);
    expect(conflicts).toEqual([]);
    expect(doc!.content.rounds[0].categories[0].clues[0]).toMatchObject({ text: "mine", answer: "theirs" });
    expect(doc!.content.rounds[1].categories[1].clues[1].text).toBe("theirs too");
    expect(doc!.content.final!.category).toBe("Zodiac");
    expect(doc!.title).toBe("Pub night");
  });

  it("names what both changed, and still keeps everything else from both", () => {
    const base = board();
    const mine = edit(base, (d) => {
      d.content.rounds[0].categories[1].clues[1].text = "mine";
      d.content.rounds[0].categories[2].name = "Mine";
    });
    const theirs = edit(base, (d) => {
      d.content.rounds[0].categories[1].clues[1].text = "theirs";
      d.content.rounds[1].name = "Theirs";
    });
    const a = mergeBoard(base, mine, theirs);
    expect(a.conflicts).toEqual(["Cat 01 $200 clue"]);
    expect(a.doc!.content.rounds[0].categories[1].clues[1].text).toBe("mine");
    const b = mergeBoard(base, mine, theirs, "theirs");
    expect(b.doc!.content.rounds[0].categories[1].clues[1].text).toBe("theirs");
    for (const d of [a.doc!, b.doc!]) {
      expect(d.content.rounds[0].categories[2].name).toBe("Mine");
      expect(d.content.rounds[1].name).toBe("Theirs");
    }
  });

  it("the same change on both sides is not a conflict (a save whose reply got lost)", () => {
    const base = board();
    const mine = edit(base, (d) => (d.content.rounds[0].categories[0].name = "New"));
    expect(mergeBoard(base, mine, structuredClone(mine))).toEqual({ doc: mine, conflicts: [] });
  });

  it("one side deletes or moves categories while the other types elsewhere", () => {
    const base = board();
    const mine = edit(base, (d) => {
      const cats = d.content.rounds[0].categories;
      cats.splice(1, 1);
      cats.reverse();
    });
    const theirs = edit(base, (d) => (d.content.rounds[0].categories[0].clues[2].text = "typed"));
    const { doc, conflicts } = mergeBoard(base, mine, theirs);
    expect(conflicts).toEqual([]);
    expect(doc!.content.rounds[0].categories.map((c) => c.name)).toEqual(["Cat 02", "Cat 00"]);
    expect(doc!.content.rounds[0].categories[1].clues[2].text).toBe("typed");
  });

  it("refuses when one side deleted what the other was typing in", () => {
    const base = board();
    const mine = edit(base, (d) => d.content.rounds[0].categories.splice(1, 1));
    const theirs = edit(base, (d) => (d.content.rounds[0].categories[1].clues[0].text = "typed"));
    expect(mergeBoard(base, mine, theirs).doc).toBeNull();
    expect(mergeBoard(base, theirs, mine).doc).toBeNull();
  });

  it("refuses when both sides rearranged the same round, or a row would be cut off", () => {
    const base = board();
    const add = (d: BoardDoc) => d.content.rounds[0].categories.push({ id: newId("k"), name: "New", clues: d.content.rounds[0].values.map(() => ({ ...emptyClue(), text: "x" })) });
    const mine = edit(base, add);
    const theirs = edit(base, (d) => d.content.rounds[0].categories.reverse());
    expect(mergeBoard(base, mine, theirs).doc).toBeNull();
    const shorter = edit(base, (d) => {
      const r = d.content.rounds[0];
      r.values = [100, 200];
      r.categories.forEach((c) => (c.clues = c.clues.slice(0, 2)));
    });
    expect(mergeBoard(base, mine, shorter).doc).toBeNull();
  });

  it("follows a swapped clue to its new place", () => {
    const base = board();
    const mine = edit(base, (d) => {
      const [a, b] = d.content.rounds[0].categories;
      [a.clues[0], b.clues[1]] = [b.clues[1], a.clues[0]];
    });
    const theirs = edit(base, (d) => (d.content.rounds[0].categories[0].clues[0].text = "typo fixed"));
    const { doc } = mergeBoard(base, mine, theirs);
    expect(doc!.content.rounds[0].categories[1].clues[1].text).toBe("typo fixed");
  });
});

// Random edits on both sides. Each one types text that appears nowhere else, so it is easy to see
// whether it survived.
type Op = { kind: "text" | "answer" | "name" | "delete" | "move" | "swap" | "add" | "row" | "final"; a: number; b: number; c: number };
const op: fc.Arbitrary<Op> = fc.record({
  kind: fc.constantFrom<Op["kind"]>("text", "answer", "name", "text", "answer", "name", "delete", "move", "swap", "add", "row", "final"),
  a: fc.nat(20),
  b: fc.nat(20),
  c: fc.nat(20),
});

function apply(d: BoardDoc, ops: Op[], tag: string) {
  ops.forEach((o, i) => {
    const mark = `${tag}${i}`;
    const r = d.content.rounds[o.a % d.content.rounds.length];
    const c = r.categories[o.b % r.categories.length];
    const q = c.clues[o.c % c.clues.length];
    if (o.kind === "text") q.text = mark;
    else if (o.kind === "answer") q.answer = mark;
    else if (o.kind === "name") c.name = mark;
    else if (o.kind === "final") d.content.final!.text = mark;
    else if (o.kind === "delete" && r.categories.length > 1) r.categories.splice(o.b % r.categories.length, 1);
    else if (o.kind === "move") r.categories.push(...r.categories.splice(o.b % r.categories.length, 1));
    else if (o.kind === "add") r.categories.push({ id: newId("k"), name: mark, clues: r.values.map(() => emptyClue()) });
    else if (o.kind === "row") {
      r.values.push(900);
      r.categories.forEach((k) => k.clues.push(emptyClue()));
    } else if (o.kind === "swap") {
      const other = r.categories[o.c % r.categories.length];
      const [x, y] = [o.a % c.clues.length, o.c % other.clues.length];
      [c.clues[x], other.clues[y]] = [other.clues[y], c.clues[x]];
    }
  });
}

const words = (d: BoardDoc) => new Set((JSON.stringify(d.content).match(/"(?:mine|theirs)\d+"/g) ?? []).map((w) => w.slice(1, -1)));

describe("fuzz: mergeBoard", () => {
  it("never loses a word either side typed without saying so, and never doubles a clue", async () => {
    let merged = 0;
    await fc.assert(
      fc.property(fc.array(op, { maxLength: 6 }), fc.array(op, { maxLength: 6 }), fc.constantFrom("mine" as const, "theirs" as const), (a, b, prefer) => {
        const base = board();
        const mine = edit(base, (d) => apply(d, a, "mine"));
        const theirs = edit(base, (d) => apply(d, b, "theirs"));
        const { doc, conflicts } = mergeBoard(base, mine, theirs, prefer);
        if (!doc) {
          expect(conflicts).toHaveLength(1);
          return;
        }
        merged++;
        const out = words(doc);
        const lost = [...words(mine), ...words(theirs)].filter((w) => !out.has(w));
        // One conflict hides one field of the side that lost, and never the preferred side's.
        expect(lost.length).toBeLessThanOrEqual(conflicts.length);
        expect(lost.every((w) => !w.startsWith(prefer))).toBe(true);
        const all = doc.content.rounds.flatMap((r) => r.categories.flatMap((c) => c.clues.map((q) => q.id)));
        expect(new Set(all).size).toBe(all.length);
        for (const r of doc.content.rounds) for (const c of r.categories) expect(c.clues.length).toBeLessThanOrEqual(r.values.length);
      }),
      { numRuns: 1500 },
    );
    expect(merged).toBeGreaterThan(300);
  });

  it("with nothing changed on one side, the other side comes back as it is", async () => {
    await fc.assert(
      fc.property(fc.array(op, { maxLength: 8 }), (a) => {
        const base = board();
        const other = edit(base, (d) => apply(d, a, "mine"));
        expect(mergeBoard(base, other, base)).toEqual({ doc: other, conflicts: [] });
        expect(mergeBoard(base, base, other)).toEqual({ doc: other, conflicts: [] });
      }),
    );
  });
});
