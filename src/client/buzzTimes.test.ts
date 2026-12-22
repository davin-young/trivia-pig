import { describe, expect, it } from "vitest";
import { buzzTimes } from "./buzzTimes";

describe("the buzz times every screen shows", () => {
  it("are counted from the moment the buzzers opened, fastest first, with the gap to the first", () => {
    const c = { openedAt: 1000, buzzes: [{ playerId: "b", at: 1318 }, { playerId: "a", at: 1259 }, { playerId: "c", at: 1500 }] };
    expect(buzzTimes(c)).toEqual([
      { playerId: "a", ms: 259, behind: 0 },
      { playerId: "b", ms: 318, behind: 59 },
      { playerId: "c", ms: 500, behind: 241 },
    ]);
  });

  it("never go below zero for a press a hair ahead of the opening", () => {
    expect(buzzTimes({ openedAt: 1000, buzzes: [{ playerId: "a", at: 998 }] })).toEqual([{ playerId: "a", ms: 0, behind: 0 }]);
  });

  it("are empty when nobody pressed, and count from the first press when no opening time was kept", () => {
    expect(buzzTimes(null)).toEqual([]);
    expect(buzzTimes({ openedAt: 1000, buzzes: [] })).toEqual([]);
    expect(buzzTimes({ openedAt: null, buzzes: [{ playerId: "a", at: 50 }, { playerId: "b", at: 80 }] })).toEqual([
      { playerId: "a", ms: 0, behind: 0 },
      { playerId: "b", ms: 30, behind: 30 },
    ]);
  });
});
