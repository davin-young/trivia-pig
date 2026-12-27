import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardContent } from "@/shared/board";

const db = vi.hoisted(() => ({ board: { create: vi.fn() } }));
vi.mock("./db", () => ({ prisma: db }));
vi.mock("./session", () => ({
  apiUser: async () => ({ id: "u1" }),
  json: (data: unknown, status = 200) => Response.json(data, { status }),
  err: (error: string, status = 400) => Response.json({ error }, { status }),
}));

import { POST } from "@/app/api/boards/import/route";

const CSV = "round,category,value,clue,answer\n1,Pigs,100,A baby pig,Piglet\n1,Pigs,200,A pig's nose,Snout\nfinal,Zodiac,,Animals in the Chinese zodiac,Twelve";
const send = (body: unknown) => POST(new Request("http://x/api/boards/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
const saved = () => db.board.create.mock.calls[0][0].data as { title: string; content: BoardContent };

describe("importing a board file", () => {
  beforeEach(() => {
    db.board.create.mockReset().mockResolvedValue({ id: "b1" });
  });

  it("reads a CSV sent by the New board window (text and file name, no format)", async () => {
    const res = await send({ text: CSV, filename: "Pub night.csv" });
    expect(res.status).toBe(200);
    expect(saved().title).toBe("Pub night");
    expect(saved().content.rounds[0].categories[0].clues.map((q) => q.answer)).toEqual(["Piglet", "Snout"]);
    expect(saved().content.final?.answer).toBe("Twelve");
  });

  it("goes by what is inside, whatever the file is called", async () => {
    await send({ text: CSV, filename: "board.json" });
    expect(saved().content.rounds).toHaveLength(1);
    db.board.create.mockClear();
    const simple = { title: "T", rounds: [{ categories: [{ name: "C", clues: [{ question: "q", answer: "a" }] }] }] };
    await send({ text: "```json\n" + JSON.stringify(simple) + "\n```", filename: "reply.txt" });
    expect(saved()).toMatchObject({ title: "T" });
  });

  it("reads other layouts too, and hands back what it guessed and what found no place", async () => {
    const res = await send({ text: "Pigs\tCows\tHens\np1\tc1\th1\np2\tc2\th2", filename: "grid.tsv" });
    expect(await res.json()).toMatchObject({ id: "b1", skipped: [], skippedCount: 0 });
    expect(saved().content.rounds[0].categories.map((c) => c.name)).toEqual(["Pigs", "Cows", "Hens"]);
    const extra = await send({ text: "Category,Value,Clue,Answer,Source\nSci,100,a,A,wikipedia", filename: "x.csv" });
    expect(await extra.json()).toMatchObject({ skipped: ["Source", "wikipedia"], skippedCount: 2 });
  });

  it("still takes the older { format, text } shape, and refuses nonsense", async () => {
    expect((await send({ text: CSV, format: "csv" })).status).toBe(200);
    expect((await send({ text: 5 })).status).toBe(400);
    expect((await send({ text: " " })).status).toBe(400);
    expect((await send({ text: "{ not json" })).status).toBe(400);
  });
});
