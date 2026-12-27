import { describe, expect, it } from "vitest";
import { makeRound, type BoardContent } from "./board";
import { boardHints, boardProblems, checkBoard, linkedImages, uploadedMedia } from "./boardCheck";
import { pickDailyDoubles, usualDailyDoubles } from "./dailyDoubles";

function full(): BoardContent {
  const r = makeRound("single", 2, [100, 200, 300]);
  r.categories.forEach((c, ci) => ((c.name = `Cat ${ci}`), c.clues.forEach((q, qi) => ((q.text = `clue ${ci}${qi}`), (q.answer = `ans ${ci}${qi}`)))));
  return { rounds: [r], final: { category: "F", text: "final", answer: "the end" } };
}

describe("checkBoard: board check before game night", () => {
  it("reports a short category once, listing its blank values", () => {
    const b = full();
    for (const r of [1, 2]) b.rounds[0].categories[1].clues[r].text = b.rounds[0].categories[1].clues[r].answer = "";
    const issues = checkBoard(b);
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toBe("Jeopardy!: Cat 1 has 1 of 3 clues (blank: $200, $300).");
    expect(issues[0].at).toEqual({ tab: 0, c: 1, r: 1, field: "clue" });
  });

  it("flags empty clue text and empty answers", () => {
    const b = full();
    b.rounds[0].categories[0].clues[0].text = "";
    b.rounds[0].categories[0].clues[2].answer = " ";
    expect(checkBoard(b).map((i) => i.message)).toEqual([
      "Jeopardy!: Cat 0 for $100 has an answer but no clue.",
      "Jeopardy!: Cat 0 for $300 has no answer for the host.",
    ]);
  });

  it("finds duplicate answers anywhere, ignoring case, punctuation and 'what is'", () => {
    const b = full();
    b.rounds[0].categories[0].clues[0].answer = "Paris";
    b.rounds[0].categories[1].clues[2].answer = "What is PARIS?";
    b.final!.answer = "who are the Beatles";
    b.rounds.push(makeRound("double", 1, [200]));
    b.rounds[1].categories[0].name = "Music";
    b.rounds[1].categories[0].clues[0].text = "Fab four";
    b.rounds[1].categories[0].clues[0].answer = "The Beatles!";
    const dupes = checkBoard(b).filter((i) => i.message.includes("same answer"));
    expect(dupes.map((i) => i.message)).toEqual([
      'Jeopardy!: Cat 1 for $300 has the same answer as Jeopardy!: Cat 0 for $100 ("What is PARIS?").',
      'The final round has the same answer as Double Jeopardy!: Music for $200 ("who are the Beatles").',
    ]);
    expect(dupes[0].at).toEqual({ tab: 0, c: 1, r: 2, field: "answer" });
  });

  it("does not count blank cells' answers or different answers as duplicates", () => {
    const b = full();
    b.rounds[0].categories[0].clues[0].answer = "Paris";
    b.rounds[0].categories[1].clues[0].answer = "Paris, Texas";
    expect(checkBoard(b)).toEqual([]);
  });

  it("flags uploaded media that is gone, only when told", () => {
    const b = full();
    const q = b.rounds[0].categories[0].clues[1];
    q.media = { type: "audio", url: "/media/u/a.m4a" };
    q.answerMedia = { type: "image", url: "/media/u/b.png" };
    b.final!.media = { type: "image", url: "https://example.com/x.png" };
    expect(uploadedMedia(b).sort()).toEqual(["/media/u/a.m4a", "/media/u/b.png"]);
    expect(checkBoard(b)).toEqual([]);
    const issues = checkBoard(b, { missingMedia: new Set(["/media/u/a.m4a", "/media/u/b.png"]) });
    expect(issues.map((i) => i.message)).toEqual([
      "Jeopardy!: Cat 0 for $200: the sound clip is missing. Upload it again.",
      "Jeopardy!: Cat 0 for $200: the answer picture is missing. Upload it again.",
    ]);
    expect(issues.map((i) => i.at.field)).toEqual(["clue", "answer"]);
  });

  it("flags a final round without a clue, and missing final media", () => {
    const b = full();
    b.final!.text = "";
    expect(checkBoard(b).map((i) => i.message)).toEqual(["The final round has no clue."]);
    b.final!.media = { type: "video", url: "/media/u/f.mp4" };
    expect(checkBoard(b, { missingMedia: new Set(["/media/u/f.mp4"]) }).map((i) => i.message)).toEqual(["The final round's video is missing. Upload it again."]);
  });
});

describe("Daily Double hints", () => {
  it("says which played round has none, and never as a problem", () => {
    const b = full();
    b.rounds.push(makeRound("double", 1, [200]));
    expect(boardHints(b).map((i) => [i.level, i.message])).toEqual([["info", "Jeopardy! has no Daily Double."]]);
    expect(boardProblems(b).join()).not.toContain("no Daily Double");
    b.rounds[0].categories[0].clues[0].dailyDouble = true;
    expect(boardHints(b)).toEqual([]);
  });

  it("places the usual number on playable clues, in different categories", () => {
    const r = full().rounds[0];
    r.kind = "double";
    r.categories[0].clues[2].text = "";
    for (let i = 0; i < 50; i++) {
      const ids = pickDailyDoubles(r, usualDailyDoubles(r));
      expect(ids).toHaveLength(2);
      expect(ids).not.toContain(r.categories[0].clues[2].id);
      expect(r.categories.filter((c) => c.clues.some((q) => ids.includes(q.id)))).toHaveLength(2);
    }
  });
});

it("reports pictures on other sites that do not load", () => {
  const b = full();
  b.rounds[0].categories[0].clues[0].media = { type: "image", url: "https://example.com/page" };
  b.rounds[0].categories[0].clues[1].media = { type: "youtube", url: "https://youtu.be/x" };
  expect(linkedImages(b)).toEqual(["https://example.com/page"]);
  expect(checkBoard(b)).toEqual([]);
  expect(checkBoard(b, { deadLinks: new Set(["https://example.com/page"]) }).map((i) => i.message)).toEqual(["Jeopardy!: Cat 0 for $100: the picture does not load. Its link may be a web page, or gone."]);
});
