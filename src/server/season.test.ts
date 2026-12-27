import { describe, expect, it } from "vitest";
import { leadLine } from "./season";

describe("leadLine", () => {
  const w = (name: string, wins: number) => ({ name, wins });
  it("says who leads", () => {
    expect(leadLine([w("Ann", 5), w("Bob", 2)])).toBe("Ann leads with 5 wins");
    expect(leadLine([w("Ann", 1), w("Bob", 1), w("Cy", 0)])).toBe("Ann & Bob share the lead with 1 win");
    expect(leadLine([w("A", 2), w("B", 2), w("C", 2), w("D", 2)])).toBe("4 share the lead with 2 wins");
    expect(leadLine([])).toBe("Nobody has won a game yet");
  });
});
