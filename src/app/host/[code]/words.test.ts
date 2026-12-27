import { describe, expect, it } from "vitest";
import type { GameView } from "@/engine/views";
import { leaderLine, playedWhen } from "./words";

const room = (scores: Record<string, number>, mode = "solo") => {
  const list = Object.keys(scores).map((id) => ({ id, name: id }));
  return { settings: { mode }, scores, players: mode === "solo" ? list : [], teams: mode === "team" ? list : [] } as unknown as GameView;
};

describe("who is in front, in words", () => {
  it("names one leader, before and after the end", () => {
    expect(leaderLine(room({ Ann: 200, Bob: 1400 }), false)).toBe("In front: Bob, $1,400");
    expect(leaderLine(room({ Reds: 300, Blues: 0 }, "team"), true)).toBe("Winner: Reds, $300");
  });
  it("names a tie, and only counts a big one", () => {
    expect(leaderLine(room({ Ann: -100, Bob: -100, Cy: -200 }), true)).toBe("Tied at -$100: Ann and Bob");
    expect(leaderLine(room({ A: 0, B: 0, C: 0 }), true)).toBe("Tied at $0: A, B and C");
    expect(leaderLine(room({ A: 0, B: 0, C: 0, D: 0 }, "team"), true)).toBe("Tied at $0: 4 teams");
  });
  it("says nothing about an empty room", () => expect(leaderLine(room({}), true)).toBe(""));
});

describe("when a board was last played", () => {
  const now = new Date(2026, 11, 26, 23, 0).getTime();
  const at = (...d: [number, number, number, number]) => new Date(...d).toISOString();
  it("calls the last twelve hours tonight, and dates the rest", () => {
    expect(playedWhen(at(2026, 11, 26, 20), now)).toBe("played tonight");
    expect(playedWhen(at(2026, 11, 12, 20), now)).toMatch(/^played (Dec 12|12 Dec)$/);
    expect(playedWhen(at(2025, 11, 12, 20), now)).toContain("2025");
  });
});
