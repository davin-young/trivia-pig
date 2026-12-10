import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@prisma/client";

const m = vi.hoisted(() => ({
  boardForUser: vi.fn(),
  readObject: vi.fn(),
  putObject: vi.fn(),
  mediaCreate: vi.fn(),
  mediaFind: vi.fn(),
}));
vi.mock("./db", () => ({ prisma: { media: { create: m.mediaCreate, findFirst: m.mediaFind }, board: { findMany: vi.fn() } } }));
vi.mock("./boards", async (orig) => ({ ...(await orig<typeof import("./boards")>()), boardForUser: m.boardForUser }));
vi.mock("./storage", async (orig) => ({ ...(await orig<typeof import("./storage")>()), readObject: m.readObject, putObject: m.putObject }));

import { copyCategory } from "./categoryCopy";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const me = { id: "me", isAdmin: true } as User;

function board() {
  const clue = (id: string, extra = {}) => ({ id, text: `text ${id}`, answer: `answer ${id}`, dailyDouble: true, ...extra });
  return {
    id: "b1",
    ownerId: "luke",
    status: "ACTIVE",
    content: {
      rounds: [
        {
          id: "r1",
          kind: "single",
          name: "Jeopardy!",
          values: [100, 200, 300],
          categories: [
            {
              id: "k1",
              name: "Celebrity Face Mashups",
              clues: [
                clue("q1", { media: { type: "image", url: "/media/luke/a.png" } }),
                clue("q2", { media: { type: "image", url: "/media/luke/a.png" } }),
                clue("q3", { media: { type: "youtube", url: "https://youtu.be/x" } }),
              ],
            },
          ],
        },
      ],
      final: null,
    },
  };
}

describe("copyCategory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.boardForUser.mockResolvedValue(board());
    m.readObject.mockResolvedValue(PNG);
    m.mediaFind.mockResolvedValue({ filename: "mashup.png" });
  });

  it("returns nothing when the user cannot view the board", async () => {
    m.boardForUser.mockResolvedValue(null);
    expect(await copyCategory(me, "b1", "k1")).toBeNull();
  });

  it("copies only the picked clues, in the picked order, with fresh ids and no daily doubles", async () => {
    const cat = (await copyCategory(me, "b1", "k1", ["q3", "q1"]))!;
    expect(cat.name).toBe("Celebrity Face Mashups");
    expect(cat.clues.map((c) => c.answer)).toEqual(["answer q3", "answer q1"]);
    expect(cat.clues.every((c) => !["q1", "q3"].includes(c.id) && !c.dailyDouble)).toBe(true);
  });

  it("moves uploads into the user's own storage once per file and leaves links alone", async () => {
    const cat = (await copyCategory(me, "b1", "k1"))!;
    const urls = cat.clues.map((c) => c.media?.url);
    expect(urls[0]).toMatch(/^\/media\/me\/.+\.png$/);
    expect(urls[1]).toBe(urls[0]); // same source file, copied once
    expect(urls[2]).toBe("https://youtu.be/x");
    expect(m.putObject).toHaveBeenCalledTimes(1);
    expect(m.mediaCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ ownerId: "me", filename: "mashup.png" }) });
  });
});
