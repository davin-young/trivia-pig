import { describe, expect, it } from "vitest";
import { recapImageName, winLine } from "./recapText";

describe("sharing a result", () => {
  it("names the winner, or the tie", () => {
    const s = (name: string, score: number) => ({ name, score });
    expect(winLine([s("Bob", 200), s("Ann", 600)], "Pig Trivia", "Trivia Pig")).toBe("Ann won Pig Trivia on Trivia Pig.");
    expect(winLine([s("Ann", 600), s("Bob", 600)], "Pig Trivia", "Trivia Pig")).toBe("Ann & Bob tied in Pig Trivia on Trivia Pig.");
    expect(winLine([s("A", 0), s("B", 0), s("C", 0), s("D", 0)], "X", "Trivia Pig")).toBe("4 players tied in X on Trivia Pig.");
    expect(winLine([], "Pig Trivia", "Trivia Pig")).toBe("Pig Trivia on Trivia Pig");
  });
  it("gives the picture a safe file name", () => {
    expect(recapImageName("Côte d'Azur: night #2")).toBe("Côte-dAzur-night-2-results.png");
    expect(recapImageName("🐷")).toBe("trivia-results.png");
  });
});
