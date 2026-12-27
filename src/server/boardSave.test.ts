import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeRound } from "@/shared/board";

const db = vi.hoisted(() => ({
  board: { findUnique: vi.fn(), updateMany: vi.fn() },
  boardVersion: { findFirst: vi.fn(), create: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
  membership: { findUnique: vi.fn() },
}));
vi.mock("./db", () => ({ prisma: db }));
vi.mock("./session", () => ({
  apiUser: async () => ({ id: "owner", isAdmin: false }),
  json: (data: unknown, status = 200) => Response.json(data, { status }),
  err: (error: string, status = 400) => Response.json({ error }, { status }),
}));

import { PUT } from "@/app/api/boards/[id]/route";

const content = { rounds: [makeRound("single", 1, [100])], final: null };
const put = (body: unknown) => PUT(new Request("http://x", { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id: "b1" }) });

describe("saving a board", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.board.findUnique.mockResolvedValue({ id: "b1", ownerId: "owner", title: "Before", content, rev: 7 });
    db.board.updateMany.mockResolvedValue({ count: 1 });
    db.boardVersion.findMany.mockResolvedValue([]);
    // A version was saved a minute ago, so the ordinary autosave makes no new one.
    db.boardVersion.findFirst.mockResolvedValue({ createdAt: new Date(Date.now() - 60_000) });
  });

  it("keeps the stored board as a labelled version when asked, even right after another one", async () => {
    expect((await put({ content, baseRev: 7 })).status).toBe(200);
    expect(db.boardVersion.create).not.toHaveBeenCalled();
    expect((await put({ content, baseRev: 7, snapshot: "Before a paste" })).status).toBe(200);
    expect(db.boardVersion.create).toHaveBeenCalledTimes(1);
    expect(db.boardVersion.create.mock.calls[0][0].data).toMatchObject({ title: "Before", label: "Before a paste" });
  });

  it("refuses a save from an old revision, and makes no version for it", async () => {
    db.board.updateMany.mockResolvedValue({ count: 0 });
    const res = await put({ content, baseRev: 6, snapshot: "Before a paste" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ conflict: true });
    expect(db.boardVersion.create).not.toHaveBeenCalled();
  });

  it("refuses a label that is not a short text", async () => {
    expect((await put({ content, snapshot: "x".repeat(81) })).status).toBe(400);
    expect((await put({ content, snapshot: 5 })).status).toBe(400);
  });
});
