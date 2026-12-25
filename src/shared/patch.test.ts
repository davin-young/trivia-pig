import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyPatch, diff, type Patch } from "./patch";

const viaWire = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe("patches", () => {
  it("says nothing when nothing changed", () => {
    const a = { x: 1, list: [1, 2, { y: null }], nested: { ok: true } };
    expect(diff(a, viaWire(a))).toBeNull();
  });

  it("names only what changed, however deep", () => {
    const before = { clue: { id: "c1", stage: "open", answering: null as string | null, buzzes: [] as unknown[] }, scores: { a: 100, b: 0 }, players: [{ id: "a" }, { id: "b" }] };
    const after = { ...before, clue: { ...before.clue, stage: "answering", answering: "a", buzzes: [{ playerId: "a", at: 5 }] } };
    const patch = diff(before, after)!;
    expect(patch).toEqual({ clue: { stage: ["answering"], answering: ["a"], buzzes: { 0: [{ playerId: "a", at: 5 }] } } });
    expect(JSON.stringify(patch).length).toBeLessThan(100);
    expect(applyPatch(before, patch)).toEqual(after);
  });

  it("can set a value to null, remove a key, and add one", () => {
    const before = { a: 1, b: { c: 2 }, gone: "x" } as Record<string, unknown>;
    const after = { a: null, b: { c: 2, d: 3 } };
    const patch = diff(before, after)!;
    expect(patch).toEqual({ a: [null], b: { d: [3] }, gone: [] });
    expect(applyPatch(before, patch)).toEqual(after);
  });

  it("treats undefined the way JSON does: not there", () => {
    expect(diff({ a: 1, b: undefined }, { a: 1 })).toBeNull();
    expect(diff({ a: 1 }, { a: 1, b: undefined })).toBeNull();
    expect(diff({ a: 1, b: 2 }, { a: 1, b: undefined })).toEqual({ b: [] });
  });

  it("patches lists by position, with the new length when they got shorter", () => {
    const before = { l: [1, 2, 3, 4, 5, 6] };
    expect(diff(before, { l: [1, 2, 9, 4, 5, 6] })).toEqual({ l: { 2: [9] } });
    const shorter = diff(before, { l: [1, 2, 3, 4] })!;
    expect(shorter).toEqual({ l: { "#": [4] } });
    expect(applyPatch(before, shorter)).toEqual({ l: [1, 2, 3, 4] });
    const longer = diff(before, { l: [1, 2, 3, 4, 5, 6, 7] })!;
    expect(longer).toEqual({ l: { 6: [7] } });
    expect(applyPatch(before, longer)).toEqual({ l: [1, 2, 3, 4, 5, 6, 7] });
  });

  it("sends a list whole when most of it changed", () => {
    const before = { l: [1, 2, 3, 4, 5, 6] };
    const after = { l: [2, 3, 4, 5, 6, 7] };
    expect(diff(before, after)).toEqual({ l: [[2, 3, 4, 5, 6, 7]] });
    expect(applyPatch(before, diff(before, after)!)).toEqual(after);
  });

  it("replaces a value whose kind changed", () => {
    expect(diff({ a: null }, { a: { b: 1 } })).toEqual({ a: [{ b: 1 }] });
    expect(diff({ a: [1] }, { a: { 0: 1 } })).toEqual({ a: [{ 0: 1 }] });
    expect(applyPatch({ a: { b: 1 } }, { a: [[]] } as Patch)).toEqual({ a: [] });
  });

  it("leaves what it was given alone, and shares every part it did not touch", () => {
    const before = { board: { cats: [{ name: "A" }, { name: "B" }] }, players: [{ id: "a", ink: { strokes: [1, 2, 3] } }], scores: { a: 0 } };
    const frozen = JSON.stringify(before);
    const after = applyPatch(before, { scores: { a: [200] } });
    expect(JSON.stringify(before)).toBe(frozen);
    expect(after.scores.a).toBe(200);
    expect(after.board).toBe(before.board);
    expect(after.players).toBe(before.players);
    const deeper = applyPatch(before, { players: { 0: { id: ["z"] } } });
    expect(deeper.players[0].ink).toBe(before.players[0].ink);
    expect(deeper.board).toBe(before.board);
  });

  it("treats a key called __proto__ as the ordinary key it is in JSON", () => {
    // (The random test below found this one: assigning to that name swaps the prototype instead.)
    const cases: [string, string][] = [
      ['{"v":{}}', '{"v":{"__proto__":false}}'],
      ['{"v":{"__proto__":false}}', '{"v":{}}'],
      ['{"v":{"__proto__":{"a":1}}}', '{"v":{"__proto__":{"a":2,"b":[1]}}}'],
      ['{"v":{"__proto__":[1,2]}}', '{"v":{"__proto__":{"x":null}}}'],
    ];
    for (const [a, b] of cases) {
      const from = JSON.parse(a) as unknown;
      const to = JSON.parse(b) as unknown;
      const patch = diff(from, to);
      expect(patch).not.toBeNull();
      const got = applyPatch(from, viaWire(patch!));
      expect(JSON.stringify(got)).toBe(b);
      expect(Object.getPrototypeOf((got as { v: object }).v)).toBe(Object.prototype);
      expect(Object.getPrototypeOf(patch)).toBe(Object.prototype);
    }
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it("turns any JSON value into any other, after a trip over the wire", () => {
    fc.assert(
      fc.property(fc.jsonValue(), fc.jsonValue(), (a, b) => {
        const from = viaWire({ v: a });
        const to = viaWire({ v: b });
        const patch = diff(from, to);
        const got = patch ? applyPatch(from, viaWire(patch)) : from;
        expect(got).toEqual(to);
      }),
      { numRuns: 500 },
    );
  });

  it("turns a state into a slightly different one, the way a game changes", () => {
    const state = fc.record({
      phase: fc.constantFrom("board", "clue", "final"),
      scores: fc.dictionary(fc.constantFrom("a", "b", "c", "d"), fc.integer({ min: -2000, max: 2000 })),
      clue: fc.option(fc.record({ id: fc.constantFrom("c1", "c2"), answering: fc.option(fc.constantFrom("a", "b")), buzzes: fc.array(fc.record({ playerId: fc.constantFrom("a", "b", "c"), at: fc.nat(5000) }), { maxLength: 5 }) })),
      players: fc.array(fc.record({ id: fc.constantFrom("a", "b", "c", "d"), name: fc.string({ maxLength: 6 }), removed: fc.boolean() }), { maxLength: 6 }),
    });
    fc.assert(
      fc.property(state, state, (a, b) => {
        const from = viaWire(a);
        const to = viaWire(b);
        const patch = diff(from, to);
        expect(patch ? applyPatch(from, viaWire(patch)) : from).toEqual(to);
      }),
      { numRuns: 500 },
    );
  });
});
