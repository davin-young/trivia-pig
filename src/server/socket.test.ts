import { afterEach, describe, expect, it } from "vitest";
import { GameHistory } from "@/engine/history";
import { DEFAULT_SETTINGS, type Settings } from "@/engine/types";
import { makeRound } from "@/shared/board";
import { hostIntentSchema, type Ack } from "@/shared/protocol";
import { LiveGame, MAX_PROFILE_CHANGES, type GameManager, type GameSocket } from "./live";
import { playerHandlers, socketIp } from "./socket";

const ink = { v: 1 as const, w: 600, h: 240, strokes: [{ c: "#fff", s: 8, p: [[1, 1, 0.5], [9, 9, 0.5]] as [number, number, number][] }] };
const GRACE_MS = 20_000;

let games: LiveGame[] = [];
afterEach(() => {
  for (const g of games) g.dispose(); // stops the save timer before it reaches for a database
  games = [];
});

function live(settings: Partial<Settings> = {}) {
  const history = new GameHistory({ board: { rounds: [makeRound("single", 2, [100, 200])], final: null }, settings: { ...DEFAULT_SETTINGS, ...settings } });
  const game = new LiveGame("g1", "ABCDE", "owner", null, "Test", history, { scheduleEvict() {} } as unknown as GameManager);
  games.push(game);
  return game;
}

let n = 0;
function fakeSocket(game: LiveGame, data: Partial<GameSocket["data"]> = {}) {
  const sent: string[] = [];
  const socket = {
    id: `s${++n}`,
    data: { role: "player", gameId: game.id, code: game.code, playerId: null, ...data },
    emit: (event: string) => sent.push(event),
    disconnect: () => sent.push("disconnect"),
  } as unknown as GameSocket;
  game.attach(socket);
  return { socket, sent };
}

function seat(game: LiveGame, id: string, name: string) {
  expect(game.dispatch({ type: "player/join", playerId: id, name, signature: null }, `player:${id}`).ok).toBe(true);
}

const call = (event: keyof typeof playerHandlers, game: LiveGame, socket: GameSocket, payload: unknown) => playerHandlers[event]!(game, socket, payload as never) as Promise<Ack> | Ack;

describe("client address for socket limits", () => {
  const prev = process.env.TRUST_PROXY;
  afterEach(() => {
    if (prev === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prev;
  });

  it("ignores forwarding headers unless a proxy is trusted", () => {
    delete process.env.TRUST_PROXY;
    expect(socketIp({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "203.0.113.9" }, "10.0.0.5")).toBe("10.0.0.5");
    expect(socketIp({}, undefined)).toBe("unknown");
  });

  it("behind a trusted proxy takes Cloudflare's header, else the hop the proxy added", () => {
    process.env.TRUST_PROXY = "true";
    expect(socketIp({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "1.1.1.1" }, "10.0.0.5")).toBe("203.0.113.9");
    expect(socketIp({ "x-forwarded-for": "6.6.6.6, 198.51.100.7" }, "10.0.0.5")).toBe("198.51.100.7");
    expect(socketIp({}, "10.0.0.5")).toBe("10.0.0.5");
  });
});

describe("ids in host actions", () => {
  it("refuses the names that reach Object.prototype", () => {
    for (const bad of ["__proto__", "constructor", "prototype"]) {
      expect(hostIntentSchema.safeParse({ type: "player/rename", playerId: bad, name: "x" }).success).toBe(false);
      expect(hostIntentSchema.safeParse({ type: "score/set", contestantId: bad, score: 5 }).success).toBe(false);
    }
    expect(hostIntentSchema.safeParse({ type: "player/rename", playerId: "p_abc", name: "x" }).success).toBe(true);
  });
});

describe("rejoining with an existing token", () => {
  it("writes nothing to the log when nothing changed", async () => {
    const game = live();
    seat(game, "a", "Ann");
    const { socket } = fakeSocket(game, { playerId: "a" });
    const before = game.history.log.length;
    expect(await call("player:join", game, socket, { name: "Ann", signature: null })).toMatchObject({ ok: true, data: { playerId: "a" } });
    expect(game.history.log.length).toBe(before);
  });

  it("throttles drawings sent through a rejoin, and stops counting them at the per-game limit", async () => {
    const game = live();
    seat(game, "a", "Ann");
    const first = fakeSocket(game, { playerId: "a" }).socket;
    expect(await call("player:join", game, first, { name: "Ann", signature: ink })).toMatchObject({ ok: true });
    expect(await call("player:join", game, first, { name: "Ann", signature: ink })).toEqual({ ok: false, error: "Slow down" });
    // More sockets get round the per-socket throttle, but not the per-player limit.
    for (let i = 0; i < MAX_PROFILE_CHANGES + 5; i++) await call("player:join", game, fakeSocket(game, { playerId: "a" }).socket, { name: "Ann", signature: ink });
    expect(game.history.log.length).toBe(MAX_PROFILE_CHANGES);
    const fresh = fakeSocket(game, { playerId: "a" }).socket;
    expect(await call("player:signature", game, fresh, { signature: ink })).toMatchObject({ ok: false });
    expect(game.history.log.length).toBe(MAX_PROFILE_CHANGES);
  });

  it("does not undo a kick or a ban", async () => {
    const game = live();
    seat(game, "a", "Ann");
    seat(game, "b", "Bob");
    game.dispatch({ type: "player/kick", playerId: "a" }, "host:u");
    game.dispatch({ type: "player/ban", playerId: "b" }, "host:u");
    game.dispatch({ type: "lobby/lock", locked: true }, "host:u");
    // Kicked: treated as a newcomer, so a locked lobby keeps them out and the old seat stays removed.
    expect(await call("player:join", game, fakeSocket(game, { playerId: "a" }).socket, { name: "Ann", signature: null })).toEqual({ ok: false, error: "The lobby is locked" });
    expect(game.state.players.a.removed).toBe(true);
    expect(await call("player:join", game, fakeSocket(game, { playerId: "b" }).socket, { name: "Bob", signature: null })).toEqual({ ok: false, error: "You can't rejoin this game" });
    expect(game.state.players.b.removed).toBe(true);
  });
});

describe("taking a seat back", () => {
  it("offers a seat only once its phone has been gone longer than the reconnect grace", () => {
    const game = live();
    seat(game, "a", "Ann");
    seat(game, "b", "Bob");
    const ann = fakeSocket(game, { playerId: "a" }).socket;
    const bob = fakeSocket(game, { playerId: "b" }).socket;
    const t0 = Date.now() + 60_000; // well after the game was loaded
    expect(game.emptySeats(t0)).toEqual([]);
    game.detach(ann);
    const dropped = game.playerLastSeen.get("a")!;
    expect(game.emptySeats(dropped + GRACE_MS - 1)).toEqual([]);
    expect(game.emptySeats(dropped + GRACE_MS)).toEqual([{ id: "a", name: "Ann" }]);
    void bob;
  });

  it("treats everyone as only just gone right after the server loads a game", () => {
    const game = live();
    seat(game, "a", "Ann");
    expect(game.emptySeats()).toEqual([]);
  });

  it("refuses a seat that only just dropped, and callers who already have a seat or were removed", async () => {
    const game = live();
    seat(game, "a", "Ann");
    seat(game, "b", "Bob");
    seat(game, "c", "Cy");
    game.dispatch({ type: "player/kick", playerId: "c" }, "host:u");
    const ann = fakeSocket(game, { playerId: "a" }).socket;
    game.detach(ann);
    const stranger = fakeSocket(game).socket;
    expect(await call("player:reclaim", game, stranger, { playerId: "a" })).toMatchObject({ ok: false, error: expect.stringContaining("in use") });
    expect(stranger.data.playerId).toBeNull();
    for (const bound of ["b", "c"]) {
      const s = fakeSocket(game, { playerId: bound }).socket;
      expect(await call("player:reclaim", game, s, { playerId: "a" })).toEqual({ ok: false, error: "You already have a seat in this game." });
      expect(s.data.playerId).toBe(bound);
    }
  });
});

describe("choosing a team on the phone", () => {
  function teams(settings: Partial<Settings> = {}) {
    const game = live({ mode: "team", ...settings });
    for (const t of ["red", "blue"]) game.dispatch({ type: "team/create", teamId: t, name: t, color: "#fff" }, "host:u");
    seat(game, "a", "Ann");
    return { game, ann: fakeSocket(game, { playerId: "a" }).socket };
  }

  it("lets a player change teams in the lobby, and join one at any time with none", async () => {
    const { game, ann } = teams();
    expect(await call("player:team", game, ann, { teamId: "red" })).toEqual({ ok: true });
    expect(game.state.players.a.teamId).toBe("red");
    expect(await call("player:team", game, fakeSocket(game, { playerId: "a" }).socket, { teamId: "blue" })).toEqual({ ok: true });
    expect(game.state.players.a.teamId).toBe("blue");

    const late = teams();
    late.game.dispatch({ type: "game/start", dailyDoubles: {} }, "host:u");
    expect(await call("player:team", late.game, late.ann, { teamId: "red" })).toEqual({ ok: true });
    // On a team now, with the game on: no hopping to the leaders.
    expect(await call("player:team", late.game, fakeSocket(late.game, { playerId: "a" }).socket, { teamId: "blue" })).toMatchObject({ ok: false });
    expect(late.game.state.players.a.teamId).toBe("red");
  });

  it("refuses teams that are not there, solo games, and anyone without a seat", async () => {
    const { game, ann } = teams();
    expect(await call("player:team", game, ann, { teamId: "green" })).toMatchObject({ ok: false });
    expect(await call("player:team", game, fakeSocket(game).socket, { teamId: "red" })).toEqual({ ok: false, error: "Join first" });
    game.dispatch({ type: "player/join", playerId: "w", name: "Wes", signature: null, audience: true }, "player:w");
    expect(await call("player:team", game, fakeSocket(game, { playerId: "w" }).socket, { teamId: "red" })).toEqual({ ok: false, error: "Join first" });
    const solo = live();
    seat(solo, "a", "Ann");
    expect(await call("player:team", solo, fakeSocket(solo, { playerId: "a" }).socket, { teamId: "red" })).toMatchObject({ ok: false });
  });

  it("is not a step the host's Undo takes back", async () => {
    const { game, ann } = teams();
    await call("player:team", game, ann, { teamId: "red" });
    game.undoLast(); // the last thing the host did: making the blue team
    expect(game.state.players.a.teamId).toBe("red");
    expect(game.state.teams.map((t) => t.id)).toEqual(["red"]);
  });
});

describe("correcting your own name", () => {
  it("changes the name and leaves the drawing, and the host's say over it, alone", async () => {
    const game = live({ familyMode: true });
    game.dispatch({ type: "player/join", playerId: "a", name: "Anm", signature: ink }, "player:a");
    game.dispatch({ type: "player/hideSignature", playerId: "a", hidden: false }, "host:u");
    expect(await call("player:signature", game, fakeSocket(game, { playerId: "a" }).socket, { name: "Ann" })).toEqual({ ok: true });
    expect(game.state.players.a).toMatchObject({ name: "Ann", signatureHidden: false });
    expect(game.state.players.a.signature?.strokes).toHaveLength(1);
  });

  it("holds a new name to the same rules as the first one", async () => {
    const game = live();
    seat(game, "a", "Ann");
    const { socket } = fakeSocket(game, { playerId: "a" });
    expect(await call("player:signature", game, socket, { name: "shit" })).toMatchObject({ ok: false });
    expect(await call("player:signature", game, socket, { name: "\u0007" })).toEqual({ ok: false, error: "Enter a name" });
    for (let i = 0; i < MAX_PROFILE_CHANGES + 5; i++) await call("player:signature", game, fakeSocket(game, { playerId: "a" }).socket, { name: `Ann ${i}` });
    expect(game.history.log.filter((e) => e.action.type === "player/rename").length).toBeLessThan(MAX_PROFILE_CHANGES);
    expect(await call("player:signature", game, fakeSocket(game).socket, { name: "Zed" })).toEqual({ ok: false, error: "Join first" });
  });
});

describe("turning spectators off", () => {
  it("disconnects the watch link and overlays, and leaves the big screen and players alone", () => {
    const game = live();
    const watcher = fakeSocket(game, { role: "display", spectator: true });
    const screen = fakeSocket(game, { role: "display", spectator: false });
    const player = fakeSocket(game);
    game.dispatch({ type: "settings/update", settings: { spectators: false } }, "host:u");
    expect(watcher.sent.at(-1)).toBe("disconnect");
    expect(watcher.sent).toContain("state"); // the last state tells the page why
    expect(screen.sent).not.toContain("disconnect");
    expect(player.sent).not.toContain("disconnect");
  });
});

describe("watch-link connections", () => {
  function capture(game: LiveGame, data: Partial<GameSocket["data"]>) {
    const states: { code: string; watchToken: string | null; showJoinQr: boolean; settings: Settings }[] = [];
    const redirects: string[] = [];
    const socket = {
      id: `s${++n}`,
      data: { role: "display", gameId: game.id, code: game.code, playerId: null, ...data },
      emit: (event: string, payload: never) => {
        if (event === "state") states.push(payload);
        if (event === "redirect") redirects.push((payload as { code: string }).code);
      },
      disconnect: () => {},
    } as unknown as GameSocket;
    game.attach(socket);
    return { socket, states, redirects };
  }

  it("never sends the room code to someone who came in through a watch link", () => {
    const game = live();
    const viewer = capture(game, { spectator: true, viaWatch: true });
    const screen = capture(game, {});
    const host = capture(game, { role: "host", userId: "owner", hostRole: "HOST" });
    seat(game, "a", "Ann"); // a broadcast
    game.sendState(viewer.socket);
    expect(viewer.states.length).toBeGreaterThan(1);
    for (const s of viewer.states) {
      expect(JSON.stringify(s)).not.toContain("ABCDE");
      expect(s.settings.hideCode).toBe(true);
      expect(s.showJoinQr).toBe(false);
      expect(s.watchToken).toBeNull();
    }
    expect(screen.states.at(-1)).toMatchObject({ code: "ABCDE", watchToken: null });
    expect(screen.states.at(-1)!.settings.hideCode).toBe(false);
    // Only the host is given the token, to build the links from.
    expect(host.states.at(-1)!.watchToken).toMatch(/^g1[0-9a-f]{20}$/);
  });

  it("sends watch-link viewers to the next game by its watch token, everyone else by its code", () => {
    const game = live();
    const viewer = capture(game, { spectator: true, viaWatch: true });
    const screen = capture(game, {});
    game.redirectAll("NEXTC", "g2");
    expect(screen.redirects).toEqual(["NEXTC"]);
    expect(viewer.redirects).toHaveLength(1);
    expect(viewer.redirects[0]).toMatch(/^g2[0-9a-f]{20}$/);
  });

  it("cannot be used to take a player's seat", async () => {
    const game = live();
    seat(game, "a", "Ann");
    const ann = fakeSocket(game, { playerId: "a" }).socket;
    game.detach(ann);
    const viewer = fakeSocket(game, { viaWatch: true }).socket;
    expect(await call("player:seats", game, viewer, {})).toEqual({ ok: true, data: { seats: [] } });
    expect(await call("player:reclaim", game, viewer, { playerId: "a" })).toMatchObject({ ok: false, error: expect.stringContaining("watching") });
  });
});

describe("leaving the audience to play", () => {
  it("never happens through a watch link", async () => {
    const game = live();
    game.dispatch({ type: "player/join", playerId: "w", name: "Wes", signature: null, audience: true }, "player:w");
    const viewer = fakeSocket(game, { playerId: "w", viaWatch: true }).socket;
    expect(await call("player:join", game, viewer, { name: "Wes", signature: null })).toMatchObject({ ok: true, data: { playerId: "w" } });
    expect(game.state.players.w).toMatchObject({ audience: true, removed: false });
    expect(Object.keys(game.state.players)).toEqual(["w"]);
  });

  it("keeps the audience seat when the game takes no new players", async () => {
    const game = live();
    game.dispatch({ type: "player/join", playerId: "w", name: "Wes", signature: null, audience: true }, "player:w");
    game.dispatch({ type: "lobby/lock", locked: true }, "host:u");
    const { socket } = fakeSocket(game, { playerId: "w" });
    expect(await call("player:join", game, socket, { name: "Wes", signature: null })).toEqual({ ok: false, error: "The lobby is locked" });
    expect(game.state.players.w).toMatchObject({ audience: true, removed: false });
    expect(socket.data.playerId).toBe("w");
  });
});

describe("state messages stay small for the host and the big screen", () => {
  /** A connected screen that keeps every state it is sent, as it went over the connection. */
  function screen(game: LiveGame, data: Partial<GameSocket["data"]>) {
    const states: string[] = [];
    const minis: unknown[] = [];
    const socket = {
      id: `s${++n}`,
      data: { role: "display", gameId: game.id, code: game.code, playerId: null, ...data },
      emit: (event: string, payload: unknown) => {
        if (event === "state") states.push(JSON.stringify(payload));
        if (event === "mini") minis.push(payload);
      },
      disconnect: () => {},
    } as unknown as GameSocket;
    game.attach(socket);
    const drawings = (i = -1) => (states.at(i)!.match(/"strokes"/g) ?? []).length;
    const history = (i = -1) => (JSON.parse(states.at(i)!) as { host?: { history: unknown[] } }).host?.history.length;
    return { socket, states, minis, drawings, history };
  }
  const withInk = (game: LiveGame, id: string, name: string) => expect(game.dispatch({ type: "player/join", playerId: id, name, signature: { ...ink }, avatar: { ...ink } }, `player:${id}`).ok).toBe(true);

  it("sends handwriting whole when a screen connects, and only new handwriting after that", () => {
    const game = live();
    withInk(game, "a", "Ann");
    withInk(game, "b", "Bob");
    const tv = screen(game, { wire: 2 });
    const host = screen(game, { role: "host", userId: "owner", hostRole: "HOST", wire: 2 });
    const phone = screen(game, { role: "player", playerId: "a", wire: 2 });
    expect([tv.drawings(), host.drawings(), phone.drawings()]).toEqual([4, 4, 2]);

    game.dispatch({ type: "game/start", dailyDoubles: {} }, "host:owner");
    expect([tv.drawings(), host.drawings(), phone.drawings()]).toEqual([0, 0, 0]);

    withInk(game, "c", "Cy");
    expect([tv.drawings(), host.drawings(), phone.drawings()]).toEqual([2, 2, 0]);
  });

  it("sends everything whole again to a screen that reconnects or asks", () => {
    const game = live();
    withInk(game, "a", "Ann");
    const tv = screen(game, { wire: 2 });
    seat(game, "b", "Bob");
    expect(tv.drawings()).toBe(0);
    game.sendState(tv.socket);
    expect(tv.drawings()).toBe(2);
    seat(game, "c", "Cy");
    expect(tv.drawings()).toBe(0);
  });

  it("keeps sending whole handwriting and the history to a tab from before the update", () => {
    const game = live();
    withInk(game, "a", "Ann");
    const tv = screen(game, {});
    const host = screen(game, { role: "host", userId: "owner", hostRole: "HOST" });
    seat(game, "b", "Bob");
    seat(game, "c", "Cy");
    expect([tv.drawings(), host.drawings()]).toEqual([2, 2]);
    expect(host.history()).toBe(3);
  });

  it("sends the step history to a host only while the host has it open", () => {
    const game = live();
    seat(game, "a", "Ann");
    const host = screen(game, { role: "host", userId: "owner", hostRole: "HOST", wire: 2 });
    const other = screen(game, { role: "host", userId: "owner", hostRole: "HOST", wire: 2 });
    expect(host.history()).toBe(0);

    const sentBefore = host.states.length;
    game.setHistory(host.socket, true);
    // It arrives at once, without waiting for the next change.
    expect(host.states.length).toBe(sentBefore + 1);
    expect(host.history()).toBe(1);
    seat(game, "b", "Bob");
    expect(host.history()).toBe(2);
    expect(other.history()).toBe(0);

    game.setHistory(host.socket, false);
    seat(game, "c", "Cy");
    expect(host.history()).toBe(0);
  });

  it("never puts the whole board, with its answers, in a host message", () => {
    const game = live();
    const host = screen(game, { role: "host", userId: "owner", hostRole: "HOST", wire: 2 });
    game.dispatch({ type: "game/start", dailyDoubles: {} }, "host:owner");
    expect(JSON.parse(host.states.at(-1)!).host).not.toHaveProperty("fullBoard");
  });
});

describe("a break in the middle of the game", () => {
  it("opens the lobby games again, and closes them when the game carries on", () => {
    const game = live();
    seat(game, "a", "Ann");
    const minis: unknown[] = [];
    const socket = { id: `s${++n}`, data: { role: "display", gameId: game.id, code: game.code, playerId: null }, emit: (event: string, payload: unknown) => event === "mini" && minis.push(payload), disconnect: () => {} } as unknown as GameSocket;
    game.attach(socket);
    game.dispatch({ type: "game/start", dailyDoubles: {} }, "host:owner");
    expect(minis.at(-1)).toBeNull();
    expect(game.miniControl({ restart: true })).toBe(false);

    expect(game.dispatch({ type: "break/set", on: true }, "host:owner").ok).toBe(true);
    expect(minis.at(-1)).not.toBeNull();
    expect(game.miniControl({ restart: true })).toBe(true);

    expect(game.dispatch({ type: "break/set", on: false }, "host:owner").ok).toBe(true);
    expect(minis.at(-1)).toBeNull();
    expect(game.miniControl({ restart: true })).toBe(false);
  });

  it("the host can take a Final ruling back", () => {
    const final = new GameHistory({ board: { rounds: [makeRound("single", 2, [100, 200])], final: { category: "F", text: "clue", answer: "answer" } }, settings: { ...DEFAULT_SETTINGS } });
    const withFinal = new LiveGame("g2", "FGHIJ", "owner", null, "Test", final, { scheduleEvict() {} } as unknown as GameManager);
    games.push(withFinal);
    const act = (action: Parameters<LiveGame["dispatch"]>[0], by = "host:owner") => expect(withFinal.dispatch(action, by).ok).toBe(true);
    act({ type: "player/join", playerId: "a", name: "Ann", signature: null }, "player:a");
    act({ type: "game/start", dailyDoubles: {} });
    act({ type: "score/set", contestantId: "a", score: 500 });
    act({ type: "final/start" });
    act({ type: "player/finalWager", playerId: "a", amount: 400 }, "player:a");
    act({ type: "final/showClue" });
    act({ type: "final/startTimer" });
    act({ type: "final/close" });
    act({ type: "final/reveal", contestantId: "a" });
    expect(withFinal.undoFinalRuling("a")).toBe(false);
    act({ type: "final/judge", contestantId: "a", correct: true });
    act({ type: "final/showWager", contestantId: "a" });
    expect(withFinal.state.scores.a).toBe(900);
    expect(withFinal.undoFinalRuling("a")).toBe(true);
    expect(withFinal.state.scores.a).toBe(500);
    expect(withFinal.state.final?.revealed.a).toEqual({ answer: true, judged: null, wager: false });
  });

  it("a big screen that cannot be heard is reported, so a host's device can play the sounds", () => {
    const game = live();
    expect(game.presence()).toMatchObject({ display: "offline", displaySilent: false });
    // A screen that never said (a tab from before an update) is taken to be heard.
    const old = fakeSocket(game, { role: "display" });
    expect(game.presence()).toMatchObject({ display: "online", displaySilent: false });
    game.detach(old.socket);

    const tv = fakeSocket(game, { role: "display" });
    game.setDisplaySound(tv.socket, false);
    expect(game.presence()).toMatchObject({ display: "online", displaySilent: true });
    // Someone watching on their own device is not the room's big screen.
    const watcher = fakeSocket(game, { role: "display", spectator: true });
    game.setDisplaySound(watcher.socket, true);
    expect(game.presence().displaySilent).toBe(true);
    // The hosts are told when it changes.
    const host = fakeSocket(game, { role: "host", hostRole: "HOST" });
    host.sent.length = 0;
    game.setDisplaySound(tv.socket, true);
    expect(game.presence().displaySilent).toBe(false);
    expect(host.sent).toContain("presence");
    // A second screen that is silent does not make the room silent.
    const second = fakeSocket(game, { role: "display" });
    game.setDisplaySound(second.socket, false);
    expect(game.presence().displaySilent).toBe(false);
  });

  it("all the Final wagers can be revealed together, and one ruling still taken back on its own", () => {
    const final = new GameHistory({ board: { rounds: [makeRound("single", 2, [100, 200])], final: { category: "F", text: "clue", answer: "answer" } }, settings: { ...DEFAULT_SETTINGS, finalAnyWager: true } });
    const live = new LiveGame("g3", "KLMNO", "owner", null, "Test", final, { scheduleEvict() {} } as unknown as GameManager);
    games.push(live);
    const act = (action: Parameters<LiveGame["dispatch"]>[0], by = "host:owner") => expect(live.dispatch(action, by).ok).toBe(true);
    for (const [id, name] of [["a", "Ann"], ["b", "Bob"], ["c", "Cy"]]) act({ type: "player/join", playerId: id, name, signature: null }, `player:${id}`);
    act({ type: "game/start", dailyDoubles: {} });
    act({ type: "score/set", contestantId: "a", score: 500 });
    act({ type: "score/set", contestantId: "b", score: 300 });
    act({ type: "final/start" });
    act({ type: "player/finalWager", playerId: "a", amount: 400 }, "player:a");
    act({ type: "player/finalWager", playerId: "b", amount: 1000 }, "player:b");
    act({ type: "player/finalWager", playerId: "c", amount: 50 }, "player:c");
    act({ type: "final/showClue" });
    act({ type: "final/startTimer" });
    act({ type: "final/close" });
    // Nothing to reveal before any ruling.
    expect(live.showAllFinalWagers("host:owner")).toBe(0);
    act({ type: "final/revealAll" });
    expect(live.showAllFinalWagers("host:owner")).toBe(0);
    act({ type: "final/judge", contestantId: "a", correct: true });
    act({ type: "final/judge", contestantId: "b", correct: false });

    // Only the two ruled on so far; the third stays open.
    expect(live.showAllFinalWagers("host:owner")).toBe(2);
    expect(live.state.scores).toMatchObject({ a: 900, b: -700, c: 0 });
    expect(live.state.final).toMatchObject({ stage: "reveal", revealed: { c: { answer: true, judged: null, wager: false } } });
    expect(live.showAllFinalWagers("host:owner")).toBe(0);

    // One of them was ruled wrong by mistake: only theirs comes back.
    expect(live.undoFinalRuling("b")).toBe(true);
    expect(live.state.scores).toMatchObject({ a: 900, b: 300 });
    act({ type: "final/judge", contestantId: "b", correct: true });
    act({ type: "final/judge", contestantId: "c", correct: true });
    expect(live.showAllFinalWagers("host:owner")).toBe(2);
    expect(live.state.scores).toMatchObject({ a: 900, b: 1300, c: 50 });
    expect(live.state.final?.stage).toBe("done");
  });
});

describe("people waiting in a room", () => {
  it("counts each person once, and nobody once the room has moved to the next game", () => {
    const game = live();
    seat(game, "a", "Ann");
    seat(game, "b", "Bob");
    fakeSocket(game, { playerId: "a" });
    fakeSocket(game, { playerId: "a" }); // a second tab
    fakeSocket(game, { playerId: "b" });
    fakeSocket(game); // still on the join form
    fakeSocket(game, { role: "display" });
    expect(game.peopleHere()).toBe(2);
    game.dispatch({ type: "game/end" }, "host:u");
    expect(game.peopleHere()).toBe(2); // the end screen: they are waiting for the next game
    game.redirectAll("NEXTC", "g2");
    expect(game.peopleHere()).toBe(0);
  });
});
