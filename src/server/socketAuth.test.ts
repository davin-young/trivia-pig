import { describe, expect, it } from "vitest";
import { sha256 } from "./crypto";
import { MemoryPairingStore, PairingService, GRANT_TTL_MS } from "./pairing";
import { authorizeSocket, hostIdentity, mayStartNext, type SocketAuthDeps } from "./socketAuth";

const game = { id: "g1", code: "ABCDE", ownerId: "owner" };
const grants: Record<string, { userId: string; role: "HOST" | "COHOST" | "SCOREKEEPER" }> = {
  "good-grant": { userId: "owner", role: "HOST" },
  "removed-grant": { userId: "stranger", role: "COHOST" }, // paired as a co-host, removed from the team since
  "demoted-grant": { userId: "sk", role: "COHOST" }, // paired as a co-host, now a scorekeeper
};
const deps: SocketAuthDeps = {
  findGame: async (code) => (code === "ABCDE" ? game : null),
  findGameByWatchToken: async (token) => (token.toLowerCase() === "g1watchtoken" ? game : null),
  userIdFromSession: async (t) => ({ "owner-session": "owner", "stranger-session": "stranger", "sk-session": "sk" })[t] ?? null,
  hostRoleFor: async (userId, ownerId) => (userId === ownerId ? "HOST" : userId === "sk" ? "SCOREKEEPER" : null),
  verifyGrant: async (t, gameId) => (gameId === "g1" ? (grants[t] ?? null) : null),
  playerIdForToken: async (gameId, hash) => (gameId === "g1" && hash === sha256("player-token-123") ? "p1" : null),
  spectatorsAllowed: async () => true,
};

describe("socket auth", () => {
  it("display needs no login", async () => {
    await expect(authorizeSocket({ role: "display", code: "abcde" }, undefined, deps)).resolves.toMatchObject({ role: "display", spectator: false });
  });

  it("a watching display is a spectator, and the flag gives a player or host nothing", async () => {
    await expect(authorizeSocket({ role: "display", code: "abcde", watch: true }, undefined, deps)).resolves.toMatchObject({ role: "display", spectator: true });
    const player = await authorizeSocket({ role: "player", code: "abcde", watch: true }, undefined, deps);
    expect(player).not.toHaveProperty("spectator");
    await expect(authorizeSocket({ role: "host", code: "abcde", watch: true }, undefined, deps)).rejects.toThrow();
  });

  it("a watch token lets someone watch or join the audience, never host or take the big screen", async () => {
    await expect(authorizeSocket({ role: "display", code: "G1WATCHTOKEN" }, undefined, deps)).resolves.toMatchObject({ role: "display", spectator: true, viaWatch: true });
    await expect(authorizeSocket({ role: "player", code: "g1watchtoken" }, undefined, deps)).resolves.toMatchObject({ role: "player", viaWatch: true });
    await expect(authorizeSocket({ role: "host", code: "g1watchtoken" }, "jp_session=owner-session", deps)).rejects.toThrow("Not authorized");
    await expect(authorizeSocket({ role: "display", code: "notarealtoken" }, undefined, deps)).rejects.toThrow("Game not found");
    await expect(authorizeSocket({ role: "display", code: "g1watchtoken" }, undefined, { ...deps, spectatorsAllowed: async () => false })).rejects.toThrow("turned off");
    await expect(authorizeSocket({ role: "player", code: "abcde" }, undefined, deps)).resolves.toMatchObject({ viaWatch: false });
  });

  it("rejects unknown games and malformed handshakes", async () => {
    await expect(authorizeSocket({ role: "display", code: "ZZZZZ" }, undefined, deps)).rejects.toThrow("Game not found");
    await expect(authorizeSocket({ role: "admin", code: "ABCDE" }, undefined, deps)).rejects.toThrow("Bad handshake");
    await expect(authorizeSocket(null, undefined, deps)).rejects.toThrow();
  });

  it("host requires the owner's session, a membership, or a pairing grant", async () => {
    await expect(authorizeSocket({ role: "host", code: "ABCDE" }, undefined, deps)).rejects.toThrow("Not authorized");
    await expect(authorizeSocket({ role: "host", code: "ABCDE" }, "jp_session=stranger-session", deps)).rejects.toThrow("Not authorized");
    await expect(authorizeSocket({ role: "host", code: "ABCDE" }, "jp_session=owner-session", deps)).resolves.toMatchObject({ role: "host", hostRole: "HOST" });
    await expect(authorizeSocket({ role: "host", code: "ABCDE" }, "jp_session=sk-session", deps)).resolves.toMatchObject({ hostRole: "SCOREKEEPER" });
    await expect(authorizeSocket({ role: "host", code: "ABCDE" }, "jp_grant_ABCDE=good-grant", deps)).resolves.toMatchObject({ role: "host", userId: "owner" });
    await expect(authorizeSocket({ role: "host", code: "ABCDE" }, "jp_grant_ABCDE=bad", deps)).rejects.toThrow("Not authorized");
  });

  it("host identity can't be forged through the handshake payload", async () => {
    await expect(
      authorizeSocket({ role: "host", code: "ABCDE", userId: "owner", hostRole: "HOST" }, undefined, deps),
    ).rejects.toThrow("Not authorized");
  });

  it("players reconnect by token, or arrive anonymous", async () => {
    await expect(authorizeSocket({ role: "player", code: "ABCDE", playerToken: "player-token-123" }, undefined, deps)).resolves.toMatchObject({ playerId: "p1" });
    await expect(authorizeSocket({ role: "player", code: "ABCDE", playerToken: "someone-elses-token" }, undefined, deps)).resolves.toMatchObject({ playerId: null });
  });

  it("refuses the watch link when the host turned spectators off, but not the room's big screen", async () => {
    const off: SocketAuthDeps = { ...deps, spectatorsAllowed: async () => false };
    await expect(authorizeSocket({ role: "display", code: "ABCDE", watch: true }, undefined, off)).rejects.toThrow("watching is turned off");
    await expect(authorizeSocket({ role: "display", code: "ABCDE" }, undefined, off)).resolves.toMatchObject({ spectator: false });
    await expect(authorizeSocket({ role: "player", code: "ABCDE" }, undefined, off)).resolves.toMatchObject({ role: "player" });
  });

  it("a pairing grant stops working when its user loses the role, and is capped to the role they hold now", async () => {
    await expect(authorizeSocket({ role: "host", code: "ABCDE" }, "jp_grant_ABCDE=removed-grant", deps)).rejects.toThrow("Not authorized");
    await expect(authorizeSocket({ role: "host", code: "ABCDE" }, "jp_grant_ABCDE=demoted-grant", deps)).resolves.toMatchObject({ userId: "sk", hostRole: "SCOREKEEPER" });
  });
});

describe("starting the next game, and listing boards for it, from a paired device", () => {
  function setup() {
    let now = 1_700_000_000_000;
    const pairing = new PairingService(new MemoryPairingStore(), () => now);
    const roles: Record<string, "HOST" | "COHOST" | "SCOREKEEPER" | null> = { owner: "HOST", co: "COHOST", sk: "SCOREKEEPER" };
    const allowed = async (userId: string | null, grant?: string) => {
      const who = await hostIdentity(game, { userId, grant }, { hostRoleFor: async (id) => roles[id] ?? null, verifyGrant: (t, id) => pairing.verifyGrant(t, id) });
      return mayStartNext(who) ? who : null;
    };
    const scan = async (gameId: string, userId: string, role: "HOST" | "COHOST" | "SCOREKEEPER") => (await pairing.redeem((await pairing.issue(gameId, userId, role)).token))!.grantToken;
    return { allowed, scan, roles, later: (ms: number) => (now += ms) };
  }

  it("a host's or co-host's pairing for this game may, acting as the person who made it", async () => {
    const { allowed, scan } = setup();
    expect(await allowed(null, await scan("g1", "owner", "HOST"))).toMatchObject({ userId: "owner", hostRole: "HOST", grantUntil: expect.any(Date) });
    expect(await allowed(null, await scan("g1", "co", "COHOST"))).toMatchObject({ userId: "co", hostRole: "COHOST" });
  });

  it("a scorekeeper's pairing may not, even one the owner handed out", async () => {
    const { allowed, scan } = setup();
    expect(await allowed(null, await scan("g1", "owner", "SCOREKEEPER"))).toBeNull();
    expect(await allowed(null, await scan("g1", "sk", "SCOREKEEPER"))).toBeNull();
    // Paired as a co-host by someone who has only been a scorekeeper since.
    expect(await allowed(null, await scan("g1", "sk", "COHOST"))).toBeNull();
  });

  it("an expired pairing may not", async () => {
    const { allowed, scan, later } = setup();
    const grant = await scan("g1", "owner", "HOST");
    later(GRANT_TTL_MS - 1000);
    expect(await allowed(null, grant)).not.toBeNull();
    later(2000);
    expect(await allowed(null, grant)).toBeNull();
  });

  it("a pairing for another game may not", async () => {
    const { allowed, scan } = setup();
    expect(await allowed(null, await scan("g2", "owner", "HOST"))).toBeNull();
  });

  it("nor may one whose person has left the team, a made-up one, or nothing at all", async () => {
    const { allowed, scan, roles } = setup();
    const grant = await scan("g1", "co", "COHOST");
    roles.co = null;
    expect(await allowed(null, grant)).toBeNull();
    expect(await allowed(null, "made-up")).toBeNull();
    expect(await allowed(null, undefined)).toBeNull();
    expect(await allowed("stranger")).toBeNull();
  });

  it("a signed-in host does not count as paired, and a stranger's sign-in does not spoil a pairing", async () => {
    const { allowed, scan } = setup();
    expect(await allowed("owner")).toEqual({ userId: "owner", hostRole: "HOST" });
    expect(await allowed("sk")).toBeNull();
    expect(await allowed("stranger", await scan("g1", "owner", "HOST"))).toMatchObject({ userId: "owner", grantUntil: expect.any(Date) });
  });
});
