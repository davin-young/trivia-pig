import { describe, expect, it } from "vitest";
import { standingOf } from "./standing";

describe("places on the phone", () => {
  const ids = ["ann", "bob", "cat", "dan"];
  it("gives everyone with the same score the same place", () => {
    const scores = { ann: 500, bob: 500, cat: 200, dan: 200 };
    expect(ids.map((id) => standingOf(id, ids, scores))).toEqual([
      { place: 1, tied: true },
      { place: 1, tied: true },
      { place: 3, tied: true },
      { place: 3, tied: true },
    ]);
  });
  it("counts a missing score as nothing, and knows who is not playing", () => {
    expect(standingOf("bob", ids, { ann: -100 })).toEqual({ place: 1, tied: true });
    expect(standingOf("ann", ids, { ann: -100 })).toEqual({ place: 4, tied: false });
    expect(standingOf(null, ids, {})).toEqual({ place: 0, tied: false });
    expect(standingOf("zed", ids, {})).toEqual({ place: 0, tied: false });
  });
});
