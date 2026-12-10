import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@prisma/client";

const db = vi.hoisted(() => ({
  board: { findUnique: vi.fn() },
  membership: { findUnique: vi.fn() },
}));
vi.mock("./db", () => ({ prisma: db }));

import { boardForUser } from "./boards";

const board = { id: "b1", ownerId: "owner" };
const user = (over: Partial<User>) => ({ id: "someone", isAdmin: false, ...over }) as User;

describe("boardForUser", () => {
  beforeEach(() => {
    db.board.findUnique.mockResolvedValue(board);
    db.membership.findUnique.mockResolvedValue(null);
  });

  it("hides other people's boards from a normal user", async () => {
    expect(await boardForUser("b1", user({}), "view")).toBeNull();
    expect(await boardForUser("b1", user({}), "edit")).toBeNull();
  });

  it("lets a super-admin view any board but not edit it", async () => {
    expect(await boardForUser("b1", user({ isAdmin: true }), "view")).toBe(board);
    expect(await boardForUser("b1", user({ isAdmin: true }), "edit")).toBeNull();
  });

  it("still lets the owner edit", async () => {
    expect(await boardForUser("b1", user({ id: "owner" }), "edit")).toBe(board);
  });
});
