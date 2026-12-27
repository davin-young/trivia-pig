/** The security rules of the site's small routes: email sign-in, pairing, the TV link, the account and the season link. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  session: { create: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn(), updateMany: vi.fn() },
  magicLink: { create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  game: { findUnique: vi.fn(), findMany: vi.fn() },
  membership: { findUnique: vi.fn(), findMany: vi.fn() },
  $transaction: vi.fn(async (ops: unknown[]) => ops),
}));
const jar = vi.hoisted(() => new Map<string, string>());
const redeem = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("./db", () => ({ prisma: db }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined) }), headers: async () => new Headers() }));
vi.mock("./pairingStore", () => ({ pairing: { redeem } }));

import { GET as followLink, POST as askLink } from "@/app/api/auth/magic/route";
import { PATCH as patchMe } from "@/app/api/me/route";
import { DELETE as stopSeason, POST as shareSeason } from "@/app/api/me/season/route";
import { POST as pair } from "@/app/api/pair/route";
import { POST as connectTv } from "@/app/api/tv/connect/route";
import { POST as askTv } from "@/app/api/tv/wait/route";
import { loadPublicSeason } from "./season";
import { tvLinks } from "./tvLinks";

const APP = "http://pig.test";
let ip = 0;
const post = (path: string, body: unknown) => new Request(`${APP}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-client-ip": `10.1.0.${++ip}` }, body: JSON.stringify(body) });
const signIn = (user: Record<string, unknown> | null) => {
  jar.clear();
  if (!user) return;
  jar.set("jp_session", "session-token");
  db.session.findUnique.mockResolvedValue({ user, expiresAt: new Date(Date.now() + 1e6), viaEmail: false, createdAt: new Date() });
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APP_URL", APP);
  vi.spyOn(console, "log").mockImplementation(() => {});
  db.$transaction.mockImplementation(async (ops: unknown[]) => ops);
  db.membership.findUnique.mockResolvedValue(null);
  signIn(null);
});

describe("email sign-in link", () => {
  const follow = async (next?: string) => {
    db.magicLink.findUnique.mockResolvedValue({ id: "m", email: "a@example.com", usedAt: null, expiresAt: new Date(Date.now() + 1e6) });
    db.magicLink.updateMany.mockResolvedValue({ count: 1 });
    db.user.findUnique.mockResolvedValue({ id: "u1" });
    const q = new URLSearchParams({ token: "t", ...(next !== undefined ? { next } : {}) });
    return (await followLink(new Request(`${APP}/api/auth/magic?${q}`))).headers.get("location");
  };
  const mailed = async (next?: string) => {
    vi.stubEnv("MAGIC_LINK_DEV", "true");
    const res = await askLink(post("/api/auth/magic", { email: "a@example.com", next }));
    return new URL((await res.json()).devLink).searchParams.get("next");
  };

  it("goes on to where the person was going", async () => {
    expect(await mailed("/invite/abc")).toBe("/invite/abc");
    expect(await follow("/invite/abc")).toBe(`${APP}/invite/abc`);
    expect(await follow()).toBe(`${APP}/dashboard`);
    expect(await mailed()).toBeNull();
  });

  it("never leaves the site, whether the request or the link itself was changed", async () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "@evil.example", "javascript:alert(1)", ".evil.example/x"]) {
      expect(await mailed(bad)).toBeNull();
      expect(await follow(bad)).toBe(`${APP}/dashboard`);
    }
  });

  it("marks the session as started from the email, and keeps the destination when the link is dead", async () => {
    await follow("/player");
    expect(db.session.create.mock.calls[0][0].data).toMatchObject({ userId: "u1", viaEmail: true });
    db.magicLink.findUnique.mockResolvedValue(null);
    const res = await followLink(new Request(`${APP}/api/auth/magic?token=t&next=/player`));
    expect(res.headers.get("location")).toBe(`${APP}/login?error=link&next=%2Fplayer`);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("pairing a device", () => {
  const send = (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return pair(new Request(`${APP}/api/pair`, { method: "POST", body: form, headers: { "x-client-ip": `10.2.0.${++ip}` } }));
  };

  it("swaps the token for a cookie of that game only", async () => {
    redeem.mockResolvedValue({ grantToken: "grant", gameId: "g1", role: "HOST" });
    db.game.findUnique.mockResolvedValue({ code: "ABCDE" });
    const res = await send({ token: "tok" });
    expect(redeem).toHaveBeenCalledWith("tok");
    expect([res.status, res.headers.get("location")]).toEqual([303, "/host/ABCDE"]);
    expect(res.headers.get("set-cookie")).toMatch(/^jp_grant_ABCDE=grant;.*HttpOnly/i);
  });

  it("gives nothing for a used, unknown or missing token", async () => {
    redeem.mockResolvedValue(null);
    for (const fields of [{ token: "used" }, {} as Record<string, string>]) {
      const res = await send(fields);
      expect(res.headers.get("location")).toBe("/pair-expired");
      expect(res.headers.get("set-cookie")).toBeNull();
    }
  });
});

describe("connecting a TV", () => {
  const game = { id: "g1", ownerId: "host", code: "ABCDE", status: "ACTIVE", boardTitle: "Secret title" };

  it("lets a signed-in host show their own game, and tells the TV only the display address", async () => {
    signIn({ id: "host" });
    db.game.findUnique.mockResolvedValue(game);
    const tv = tvLinks().create()!;
    const res = await connectTv(post("/api/tv/connect", { code: tv.code.toLowerCase(), gameId: "g1" }));
    expect(res.status).toBe(200);
    expect(await (await askTv(post("/api/tv/wait", { key: tv.key }))).json()).toEqual({ state: "open", path: "/display/ABCDE" });
  });

  it("refuses everyone else, a finished game and a wrong code", async () => {
    const tv = tvLinks().create()!;
    const status = async (code = tv.code) => (await connectTv(post("/api/tv/connect", { code, gameId: "g1" }))).status;
    expect(await status()).toBe(401); // not signed in
    db.game.findUnique.mockResolvedValue(game);
    signIn({ id: "stranger" });
    expect(await status()).toBe(404); // somebody else's game
    signIn({ id: "host" });
    db.game.findUnique.mockResolvedValue({ ...game, status: "FINISHED" });
    expect(await status()).toBe(409);
    db.game.findUnique.mockResolvedValue(game);
    expect(await status("ZZZZZZ")).toBe(410);
    expect(await status("nope")).toBe(400);
    expect(tvLinks().ask(tv.key)).toEqual({ state: "waiting" });
  });

  it("stops one account from trying codes", async () => {
    signIn({ id: "guesser" });
    db.game.findUnique.mockResolvedValue({ ...game, ownerId: "guesser" });
    for (let i = 0; i < 20; i++) await connectTv(post("/api/tv/connect", { code: "ZZZZZZ", gameId: "g1" }));
    const tv = tvLinks().create()!;
    expect((await connectTv(post("/api/tv/connect", { code: tv.code, gameId: "g1" }))).status).toBe(429);
  });
});

describe("the account route", () => {
  const patch = (body: unknown) => patchMe(new Request(`${APP}/api/me`, { method: "PATCH", body: JSON.stringify(body) }));

  it("needs a sign-in and takes only what it knows", async () => {
    expect((await patch({ name: "Ann" })).status).toBe(401);
    signIn({ id: "u1", email: "a@example.com", passwordHash: null, oidcSub: null });
    for (const bad of [{ isAdmin: true }, { email: "b@example.com" }, { name: "   " }, { name: "x".repeat(90) }, { password: { next: "short" } }, { password: { next: "long enough", force: true } }, null]) expect((await patch(bad)).status).toBe(400);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("tidies the name", async () => {
    signIn({ id: "u1", email: "a@example.com", passwordHash: null, oidcSub: null });
    expect((await patch({ name: "  Ann\n\u202e  Lee " })).status).toBe(200);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: "u1" }, data: { name: "Ann Lee" } });
  });

  it("changes nothing at all when the password is refused", async () => {
    signIn({ id: "u2", email: "a@example.com", passwordHash: "x", oidcSub: null });
    expect((await patch({ name: "Ann", password: { next: "new password" } })).status).toBe(400);
    expect(db.user.update).not.toHaveBeenCalled();
  });
});

describe("the public season link", () => {
  it("is made and removed only by its own host", async () => {
    expect((await shareSeason()).status).toBe(401);
    expect((await stopSeason()).status).toBe(401);
    signIn({ id: "u1" });
    db.user.findUniqueOrThrow.mockResolvedValue({ seasonToken: "tok" });
    expect(await (await shareSeason()).json()).toEqual({ url: `${APP}/season/tok` });
    const made = db.user.updateMany.mock.calls[0][0];
    expect(made.where).toEqual({ id: "u1", seasonToken: null }); // an existing link is kept
    expect(made.data.seasonToken.length).toBeGreaterThanOrEqual(20);
    await stopSeason();
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: "u1" }, data: { seasonToken: null } });
  });

  it("shows this host's own played games, names and scores only", async () => {
    const state = (scores: Record<string, number>) => ({ mode: "solo", scores, players: [{ id: "a", name: "Ann", teamId: null }, { id: "b", name: "Bob", teamId: null }] });
    db.user.findUnique.mockResolvedValue({ id: "host", name: "Sam" });
    db.game.findMany.mockResolvedValue([
      { id: "g1", state: state({ a: 600, b: 200 }) },
      { id: "g2", state: state({ a: 0, b: 0 }) }, // a rematch ended before the first clue
    ]);
    const data = await loadPublicSeason("a-token-of-the-right-size");
    expect(db.game.findMany.mock.calls[0][0].where.ownerId).toEqual({ in: ["host"] });
    expect(data).toMatchObject({ host: "Sam", counted: 1 });
    expect(data!.rows).toEqual([
      { name: "Ann", wins: 1, games: 1, total: 600, best: 600 },
      { name: "Bob", wins: 0, games: 1, total: 200, best: 200 },
    ]);
  });

  it("finds nothing without a real token", async () => {
    db.user.findUnique.mockResolvedValue(null);
    for (const bad of ["", "null", "short", "x".repeat(80), "a b c d e f g h i j k l"]) expect(await loadPublicSeason(bad)).toBeNull();
    expect(db.user.findUnique).not.toHaveBeenCalled();
    expect(await loadPublicSeason("a-token-nobody-has-now")).toBeNull();
  });
});
