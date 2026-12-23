import { newId, type BoardContent, type Round } from "./board";

type Row = [number, string, string];

function round(kind: "single" | "double", name: string, category: string, rows: Row[]): Round {
  return {
    id: newId("r"),
    kind,
    name,
    values: rows.map((r) => r[0]),
    categories: [
      {
        id: newId("k"),
        name: category,
        clues: rows.map(([, text, answer]) => ({ id: newId("q"), text, answer, media: null, answerMedia: null, dailyDouble: false })),
      },
    ],
  };
}

export const DEMO_TITLE = "Pig Trivia";

/** The board every new account starts with: short, easy, and enough to try a whole game. */
export function demoBoard(): BoardContent {
  return {
    rounds: [
      round("single", "Jeopardy!", "Famous Pigs", [
        [100, "The spider who saves Wilbur the pig in a 1952 children's book", "Who is Charlotte?"],
        [200, "The Muppet pig with a karate chop and a crush on Kermit", "Who is Miss Piggy?"],
        [300, "The 1995 film about a pig who learns to herd sheep", "What is Babe?"],
        [400, 'The stuttering cartoon pig who signs off with "That\'s all, folks!"', "Who is Porky Pig?"],
        [500, "The George Orwell novel in which a pig named Napoleon takes over the farm", "What is Animal Farm?"],
      ]),
      round("double", "Double Jeopardy!", "Pig Facts", [
        [200, "A baby pig", "What is a piglet?"],
        [400, "A pig's nose", "What is a snout?"],
        [600, "Pigs can hardly sweat, so they roll in this to cool off", "What is mud?"],
        [800, "The pricey underground fungus that pigs are used to sniff out", "What are truffles?"],
        [1000, "The Pig is the last of this many animals in the Chinese zodiac", "What is twelve?"],
      ]),
    ],
    final: {
      category: "Pig Tales",
      text: "In the nursery tale, the third little pig builds his house out of these",
      answer: "What are bricks?",
      media: null,
      answerMedia: null,
    },
  };
}
