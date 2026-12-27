import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostRole } from "@prisma/client";
import { newestRematch, pairForNext, sendToNext, type FollowDeps } from "./nextGame";
import { MemoryPairingStore, PairingService } from "./pairing";
import type { GameSocket, SocketData } from "./liveTypes";

const NOW = 1_700_000_000_000;
const HOUR = 3600_000;
afterEach(() => vi.restoreAllMocks());

describe("finding the game a room went on to", () => {
  const chain: Record<string, { id: string; code: string; finished: boolean }> = {
    a: { id: "b", code: "BBBBB", finished: true },
    b: { id: "c", code: "CCCCC", finished: false },
    x: { id: "y", code: "YYYYY", finished: true },
    loop: { id: "loop", code: "LOOPP", finished: false },
  };
  const find = async (id: string) => chain[id] ?? null;

  it("follows the chain to the newest one", async () => {
    expect(await newestRematch("a", find)).toEqual({ id: "c", code: "CCCCC" });
    expect(await newestRematch("b", find)).toEqual({ id: "c", code: "CCCCC" });
  });
  it("goes nowhere when there is none, or it is over as well", async () => {
    expect(await newestRematch("c", find)).toBeNull();
    expect(await newestRematch("x", find)).toBeNull();
  });
  it("ends, whatever the data says", async () => {
    await expect(newestRematch("loop", find)).resolves.toBeTruthy();
  });
});

function setup(roles: Record<string, HostRole | null> = { owner: "HOST", co: "COHOST", sk: "SCOREKEEPER" }) {
  const store = new MemoryPairingStore();
  const pairing = new PairingService(store, () => NOW);
  const deps: FollowDeps = { hostRoleFor: async (id) => roles[id] ?? null, issue: (...a) => pairing.issue(...a), now: () => NOW };
  return { store, pairing, deps };
}
const paired = (userId: string, hostRole: HostRole, hoursLeft = 10): SocketData => ({ role: "host", gameId: "g1", code: "ABCDE", userId, hostRole, grantUntil: new Date(NOW + hoursLeft * HOUR) });

describe("a paired device follows to the next game", () => {
  it("gets a one-time code for that game only, with its own role, ending when the first pairing would", async () => {
    const { pairing, deps } = setup();
    const path = await pairForNext(paired("co", "COHOST"), "owner", "g2", deps);
    expect(path).toMatch(/^\/pair\/.{20,}$/);
    const token = path!.slice("/pair/".length);
    const got = await pairing.redeem(token);
    expect(got).toMatchObject({ gameId: "g2", role: "COHOST", expiresAt: new Date(NOW + 10 * HOUR) });
    expect(await pairing.redeem(token)).toBeNull();
    expect(await pairing.verifyGrant(got!.grantToken, "g1")).toBeNull();
  });

  it("a scorekeeper stays a scorekeeper", async () => {
    const { store, deps } = setup();
    await pairForNext(paired("sk", "SCOREKEEPER"), "owner", "g2", deps);
    expect([...store.pairings.values()].map((p) => p.role)).toEqual(["SCOREKEEPER"]);
  });

  it("is worth no more than the person's role now, and nothing once they are off the team or the pairing ran out", async () => {
    const { store, deps } = setup({ demoted: "SCOREKEEPER" });
    await pairForNext(paired("demoted", "COHOST"), "owner", "g2", deps);
    expect([...store.pairings.values()].map((p) => p.role)).toEqual(["SCOREKEEPER"]);
    expect(await pairForNext(paired("removed", "COHOST"), "owner", "g2", deps)).toBeNull();
    expect(await pairForNext(paired("demoted", "COHOST", -1), "owner", "g2", deps)).toBeNull();
    expect(store.pairings.size).toBe(1);
  });

  it("nobody else is given one: not a signed-in host, a player or a display", async () => {
    const { store, deps } = setup();
    expect(await pairForNext({ role: "host", userId: "owner", hostRole: "HOST" }, "owner", "g2", deps)).toBeNull();
    expect(await pairForNext({ role: "player", grantUntil: new Date(NOW + HOUR) }, "owner", "g2", deps)).toBeNull();
    expect(await pairForNext({ role: "display" }, "owner", "g2", deps)).toBeNull();
    expect(store.pairings.size).toBe(0);
  });
});

describe("telling a screen where the room went", () => {
  async function told(data: Partial<SocketData>, deps: FollowDeps) {
    const emit = vi.fn();
    await sendToNext({ data: { gameId: "g1", code: "ABCDE", ...data }, emit } as unknown as GameSocket, "owner", { id: "g2", code: "NEXTC" }, deps);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0]).toBe("redirect");
    return emit.mock.calls[0][1] as { code: string; pair?: string };
  }

  it("the code for players, screens and signed-in hosts; the pairing only for a paired device", async () => {
    const { deps } = setup();
    expect(await told({ role: "player", playerId: "p" }, deps)).toEqual({ code: "NEXTC" });
    expect(await told({ role: "host", userId: "owner", hostRole: "HOST" }, deps)).toEqual({ code: "NEXTC" });
    expect(await told(paired("owner", "HOST"), deps)).toEqual({ code: "NEXTC", pair: expect.stringMatching(/^\/pair\//) });
  });

  it("a watch link never learns the room code", async () => {
    const { deps } = setup();
    const r = await told({ role: "display", viaWatch: true }, deps);
    expect(r.code).toMatch(/^g2[0-9a-f]{20}$/);
    expect(r.pair).toBeUndefined();
  });

  it("still sends a paired device on when no pairing could be made", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps } = setup();
    const broken = { ...deps, issue: () => Promise.reject(new Error("database is away")) };
    expect(await told(paired("owner", "HOST"), broken)).toEqual({ code: "NEXTC" });
  });
});
