import { describe, expect, it } from "vitest";
import { TEMPLATES } from "./board";
import { countClues, sharedBoardLine } from "./boardLine";
import { demoBoard } from "./demoBoard";
import { loginIntro } from "./loginIntro";

describe("a shared board's preview line", () => {
  it("gives the size and the first categories, never a clue or an answer", () => {
    const board = demoBoard();
    const line = sharedBoardLine(board, "Sam");
    expect(line).toContain(`Shared by Sam: ${board.rounds.length} rounds, ${countClues(board)} clues`);
    expect(line).toContain(board.rounds[0].categories[0].name);
    for (const r of board.rounds) for (const c of r.categories) for (const q of c.clues) {
      expect(line).not.toContain(q.text);
      if (q.answer.length > 3) expect(line).not.toContain(q.answer);
    }
  });
  it("copes with an empty board", () => {
    expect(sharedBoardLine(TEMPLATES.find((t) => t.id === "quick")!.build(), "")).toBe("Shared by a host: 1 round, 0 clues.");
  });
});

describe("loginIntro", () => {
  it("says why the person is asked to sign in", () => {
    expect(loginIntro("/invite/abc")).toContain("invitation");
    expect(loginIntro("/share/abc")).toContain("copy this board");
    expect(loginIntro("/player")).toContain("player card");
    expect(loginIntro("/tv/K7PMQ4")).toContain("TV");
    expect(loginIntro("/dashboard")).toBe("Host sign in");
    expect(loginIntro("/players-guide")).toBe("Host sign in");
  });
});
