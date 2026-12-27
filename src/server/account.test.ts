import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@prisma/client";

const db = vi.hoisted(() => ({
  user: { update: vi.fn() },
  session: { findUnique: vi.fn(), deleteMany: vi.fn(), updateMany: vi.fn() },
  $transaction: vi.fn(async (ops: unknown[]) => ops),
}));
vi.mock("./db", () => ({ prisma: db }));

import { changePassword, FRESH_LINK_MS, passwordRule } from "./account";
import { hashPassword, verifyPassword } from "./auth";
import { sha256 } from "./crypto";

const now = 1_700_000_000_000;
const session = (viaEmail: boolean, ageMs: number) => ({ viaEmail, createdAt: new Date(now - ageMs) });
const user = (over: Partial<User>) => ({ id: "u1", email: "a@example.com", passwordHash: null, oidcSub: null, ...over }) as User;

describe("passwordRule", () => {
  it("asks for the current password when there is one", () => {
    expect(passwordRule(user({ passwordHash: "x" }), session(false, 0), now)).toBe("askCurrent");
    expect(passwordRule(user({ passwordHash: "x" }), null, now)).toBe("askCurrent");
  });
  it("lets a fresh email-link sign-in replace a forgotten one, for a short while", () => {
    expect(passwordRule(user({ passwordHash: "x" }), session(true, 60_000), now)).toBe("free");
    expect(passwordRule(user({ passwordHash: "x" }), session(true, FRESH_LINK_MS), now)).toBe("askCurrent");
  });
  it("lets an account without one set its first", () => {
    expect(passwordRule(user({}), session(false, 0), now)).toBe("free");
  });
  it("is not for single sign-on accounts, nor for servers without passwords", () => {
    expect(passwordRule(user({ oidcSub: "kc-1" }), session(true, 0), now)).toBe("none");
    expect(passwordRule(user({ oidcSub: "kc-1", passwordHash: "x" }), session(true, 0), now)).toBe("none");
    vi.stubEnv("LOCAL_AUTH", "false");
    expect(passwordRule(user({ passwordHash: "x" }), session(true, 0), now)).toBe("none");
    vi.unstubAllEnvs();
  });
});

describe("changePassword", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.session.findUnique.mockResolvedValue({ viaEmail: false, createdAt: new Date() });
  });

  it("saves the new one and signs the other devices out, not this one", async () => {
    const u = user({ id: "u-ok", passwordHash: await hashPassword("old password") });
    expect(await changePassword(u, "this-session", "old password", "new password")).toEqual({ ok: true });
    const { data } = db.user.update.mock.calls[0][0];
    expect(await verifyPassword("new password", data.passwordHash)).toBe(true);
    expect(db.session.deleteMany).toHaveBeenCalledWith({ where: { userId: "u-ok", tokenHash: { not: sha256("this-session") } } });
  });

  it("changes nothing on a wrong or missing current password", async () => {
    const u = user({ id: "u-wrong", passwordHash: await hashPassword("old password") });
    expect(await changePassword(u, "s", "guess", "new password")).toMatchObject({ ok: false, status: 403 });
    expect(await changePassword(u, "s", undefined, "new password")).toMatchObject({ ok: false, status: 400 });
    expect(db.user.update).not.toHaveBeenCalled();
    expect(db.session.deleteMany).not.toHaveBeenCalled();
  });

  it("stops guessing after ten tries, even with the right password", async () => {
    const u = user({ id: "u-guess", passwordHash: await hashPassword("old password") });
    for (let i = 0; i < 10; i++) await changePassword(u, "s", `guess ${i}`, "new password");
    expect(await changePassword(u, "s", "old password", "new password")).toMatchObject({ ok: false, status: 429 });
    expect(db.user.update).not.toHaveBeenCalled();
  }, 20_000);

  it("takes no password from a single sign-on account", async () => {
    expect(await changePassword(user({ oidcSub: "kc-1" }), "s", undefined, "new password")).toMatchObject({ ok: false, status: 403 });
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("uses the email proof up", async () => {
    db.session.findUnique.mockResolvedValue({ viaEmail: true, createdAt: new Date() });
    expect(await changePassword(user({ id: "u-link", passwordHash: "x" }), "s", undefined, "new password")).toEqual({ ok: true });
    expect(db.session.updateMany).toHaveBeenCalledWith({ where: { tokenHash: sha256("s") }, data: { viaEmail: false } });
  });
});
