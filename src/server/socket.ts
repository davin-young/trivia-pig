import { gameNow } from "@/shared/clock";
import type { Server, Socket } from "socket.io";
import { nanoid } from "nanoid";
import { clientEvents, handshakeSchema, hostIntentSchema, SCOREKEEPER_INTENTS, type Ack, type ClientEvent, type HostIntent } from "@/shared/protocol";
import { containsProfanity, cleanName } from "./profanity";
import { TokenBucket, hit } from "./rateLimit";
import { NetStats } from "./buzzQueue";
import { metrics } from "./metrics";
import { authorizeSocket, SocketAuthError, type SocketAuthDeps } from "./socketAuth";
import { getManager, type GameSocket, type LiveGame, type ScreenPerf } from "./live";
import { prisma } from "./db";
import { randomToken, sha256 } from "./crypto";
import { gameIdFromWatchToken } from "./watchToken";
import { userFromSessionToken } from "./auth";
import { hostRoleFor } from "./access";
import { pairing } from "./pairingStore";
import { catchUp } from "./nextGame";
import { compactDrawing } from "@/shared/strokes";
import type { GameState, RulingFix } from "@/engine/types";
import { beforeStart, contestantOf, FINAL_WAGER_CEILING, finalWagersMissing, own, vipOf } from "@/engine/reducer";
import { deviceOf, logEvent } from "./log";
import { env } from "./env";
import { isPushEndpoint, type PushSubscriptionJson } from "./push";

export const prismaSocketAuthDeps: SocketAuthDeps = {
  async findGame(code) {
    const g = await getManager().findByCode(code);
    return g ? { id: g.id, code: g.code, ownerId: g.ownerId } : null;
  },
  async findGameByWatchToken(token) {
    const id = gameIdFromWatchToken(token);
    const g = id ? await prisma.game.findUnique({ where: { id }, select: { id: true, code: true, ownerId: true } }) : null;
    return g;
  },
  async userIdFromSession(token) {
    return (await userFromSessionToken(token))?.id ?? null;
  },
  hostRoleFor,
  async verifyGrant(token, gameId) {
    const g = await pairing.verifyGrant(token, gameId);
    return g ? { userId: g.userId, role: g.role, expiresAt: g.expiresAt } : null;
  },
  async playerIdForToken(gameId, tokenHash) {
    const p = await prisma.gamePlayer.findFirst({ where: { gameId, tokenHash } });
    return p?.playerId ?? null;
  },
  async spectatorsAllowed(gameId) {
    const manager = getManager();
    const game = await manager.load(gameId);
    if (!game) return true; // the connection handler reports the missing game
    // Loaded only to answer this: let it go again if nobody ends up connecting.
    if (game.sockets.size === 0) manager.scheduleEvict(game);
    return game.state.settings.spectators;
  },
};

/** Most sockets one address may hold at once. Generous, because a whole venue often shares one public address. */
export const MAX_SOCKETS_PER_IP = 250;
/** Handshakes one address may start per minute: room for a full venue reconnecting more than once after a restart. */
export const HANDSHAKES_PER_MIN = 600;
const socketsByIp = new Map<string, number>();

/**
 * Client address for per-address limits. Forwarding headers count only behind a trusted proxy
 * (TRUST_PROXY=true): Cloudflare's header first, else the right-most X-Forwarded-For hop (the one
 * our proxy added). Otherwise it is the address the connection came from.
 */
export function socketIp(headers: Record<string, string | string[] | undefined>, address: string | undefined): string {
  if (process.env.TRUST_PROXY === "true") {
    const header = (name: string) => [headers[name]].flat().join(",");
    const forwarded = header("cf-connecting-ip").trim() || header("x-forwarded-for").split(",").pop()?.trim();
    if (forwarded) return forwarded;
  }
  return address || "unknown";
}

type Handler = (game: LiveGame, socket: GameSocket, payload: never) => Promise<Ack> | Ack;

/** Per-event extra cost on the socket's token bucket (drawings are expensive). */
const COST: Partial<Record<ClientEvent, number>> = {
  "player:join": 5,
  "player:signature": 8,
  "player:finalAnswer": 8,
  "player:allPlayAnswer": 8,
  "player:react": 2,
  "player:seats": 2,
  "player:reclaim": 6,
  "player:push": 5,
};

export function attachSocketServer(io: Server, deps: SocketAuthDeps = prismaSocketAuthDeps) {
  const manager = getManager();
  manager.io = io;

  io.use(async (socket, next) => {
    const ip = socketIp(socket.handshake.headers, socket.handshake.address);
    if (!hit(`ws:${ip}`, HANDSHAKES_PER_MIN, 60_000) || (socketsByIp.get(ip) ?? 0) >= MAX_SOCKETS_PER_IP) {
      return next(new Error("Too many connections from this network. Try again in a minute."));
    }
    try {
      const id = await authorizeSocket(socket.handshake.auth, socket.handshake.headers.cookie, deps);
      socket.data = {
        role: id.role,
        gameId: id.game.id,
        code: id.game.code,
        userId: id.role === "host" ? id.userId : undefined,
        hostRole: id.role === "host" ? id.hostRole : undefined,
        grantUntil: id.role === "host" ? id.grantUntil : undefined,
        playerId: id.role === "player" ? id.playerId : undefined,
        spectator: id.role === "display" ? id.spectator : undefined,
        viaWatch: id.role !== "host" && id.viaWatch ? true : undefined,
        wire: handshakeSchema.safeParse(socket.handshake.auth).data?.wire,
      };
      next();
    } catch (err) {
      next(new Error(err instanceof SocketAuthError ? err.message : "Connection failed"));
      if (!(err instanceof SocketAuthError)) console.error("[socket auth]", err);
      const auth = (socket.handshake.auth ?? {}) as Record<string, unknown>;
      logEvent("socket.reject", {
        reason: err instanceof SocketAuthError ? err.message : "Connection failed",
        role: typeof auth.role === "string" ? auth.role : undefined,
        game: typeof auth.code === "string" ? auth.code.slice(0, 12) : undefined,
        ip,
        device: deviceOf(socket.handshake.headers["user-agent"]),
      });
    }
  });

  io.on("connection", (raw: Socket) => {
    const socket = raw as unknown as GameSocket;
    const ip = socketIp(raw.handshake.headers, raw.handshake.address);
    socketsByIp.set(ip, (socketsByIp.get(ip) ?? 0) + 1);
    const connectedAt = gameNow();
    const device = deviceOf(raw.handshake.headers["user-agent"]);
    /** Who a log line is about. The player id is read each time: a phone gets one when it joins. */
    const who = () => ({
      game: socket.data.code,
      sid: raw.id.slice(0, 6),
      role: socket.data.role === "display" && socket.data.spectator ? "spectator" : socket.data.role,
      player: socket.data.playerId ?? undefined,
      ip,
      device,
      transport: raw.conn?.transport?.name,
    });
    const playerNameOf = (game: LiveGame) => (socket.data.playerId ? own(game.state.players, socket.data.playerId)?.name : undefined);
    // Register listeners synchronously so messages sent immediately after
    // connecting aren't dropped while the game loads from the database.
    const gameP = manager
      .load(socket.data.gameId)
      .catch((err) => {
        console.error("[socket] could not load game %s", socket.data.code, err);
        return null;
      })
      .then((game) => {
      if (!game) {
        raw.emit("error", { message: "Game not found" });
        raw.disconnect(true);
        return null;
      }
      manager.cancelEvict(game.id);
      if (raw.connected) game.attach(socket);
      // It may have been asleep when the room moved to the next game.
      if (raw.connected && game.state.phase === "finished") void catchUp(game, socket);
      logEvent("socket.connect", { ...who(), name: playerNameOf(game), recovered: raw.recovered || undefined, phase: game.state.phase, sockets: game.sockets.size });
      return game;
    });

    const bucket = new TokenBucket(20, 10);
    // A screen's detailed records (client:detail) have an allowance of their own: the few it
    // sends together after a busy stretch must not use up what a press or a host's action needs.
    const details = new TokenBucket(8, 0.5);
    const handlers = handlersFor(socket.data.role);
    const role = socket.data.role;
    let live: LiveGame | null = null;
    void gameP.then((game) => (live = game));

    // Every message, counted as it goes on and comes off the wire (see metrics.ts).
    raw.conn?.on("packetCreate", (p: { type: string; data?: unknown }) => p.type === "message" && metrics.wire("out", role, p.data));
    raw.conn?.on("packet", (p: { type: string; data?: unknown }) => p.type === "message" && metrics.wire("in", role, p.data, KNOWN_IN));

    // Measure the round trip to every screen from this side (a screen cannot fake it). A current
    // screen answers with its own clock, so the server also learns how that clock relates to its
    // own: that is what lets a press be dated to when it was made (see buzzQueue.ts).
    const net = new NetStats();
    socket.data.net = net;
    socket.data.device = device;
    const probe = () => {
      const sent = gameNow();
      raw.timeout(3000).emit("rtt", (err: Error | null, clock?: unknown) => {
        if (err) return;
        const now = gameNow();
        net.probe(sent, now, clock);
        metrics.observe(`rtt.${role}`, now - sent);
      });
    };
    probe();
    setTimeout(probe, 400);
    setTimeout(probe, 1000);
    // Every 4 seconds; twice a second while a clue is being read or its buzzers are open.
    let ticks = 0;
    const rttTimer: NodeJS.Timeout = setInterval(() => {
      if (++ticks % 8 === 0 || live?.hot) probe();
    }, 500);

    // Two messages that are sent often and must cost nothing: outside the event table, with their own allowance.
    const light = new TokenBucket(300, 100);
    // "What time is it there?" A screen reads the server's clock from the answer (shared/clockSync.ts).
    raw.on("clock", (ack?: unknown) => {
      if (typeof ack === "function" && light.take()) (ack as (now: number) => void)(gameNow());
    });
    // "Still not pressed", with the phone's clock: while the buzzers are open, this is how the
    // server knows it need not wait any longer for that phone before saying who got in.
    raw.on("h", (stamp?: unknown) => {
      if (role !== "player" || !light.take()) return;
      socket.data.away = false;
      net.heard(gameNow(), stamp);
      live?.heardFrom();
    });
    // "My page is hidden" (the phone is locked, or its owner is in another app) and "it is back".
    // A hidden page cannot be pressed, and it stops saying "still not pressed": without this
    // every buzz in the room would wait out that phone's whole allowance.
    raw.on("a", (hidden?: unknown) => {
      if (role !== "player" || !light.take()) return;
      socket.data.away = hidden === 1 || hidden === true;
      live?.heardFrom();
    });

    for (const event of Object.keys(clientEvents) as ClientEvent[]) {
      raw.on(event, async (payload: unknown, ack?: (a: Ack) => void) => {
        const reply = typeof ack === "function" ? ack : () => {};
        if (!(event === "client:detail" ? details : bucket).take(COST[event] ?? 1)) return reply({ ok: false, error: "Slow down" });
        const handler = handlers[event];
        if (!handler) return reply({ ok: false, error: "Not allowed" });
        const parsed = clientEvents[event].safeParse(payload ?? {});
        if (!parsed.success) {
          const field = String(parsed.error.issues[0]?.path[0] ?? "");
          console.warn("[socket %s] rejected: %s", event, parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
          const drawn = field === "signature" || field === "avatar" || field === "drawing";
          return reply({ ok: false, error: drawn ? "That drawing couldn't be sent. Clear it and draw it again." : field === "name" ? "Enter a name of 1 to 24 characters." : "Invalid message" });
        }
        const game = await gameP;
        if (!game) return reply({ ok: false, error: "Game not found" });
        try {
          const done = metrics.timer(`handle.${event}`);
          const res = await handler(game, socket, parsed.data as never);
          done();
          // A refusal is what the person saw as "nothing happened" or an error message.
          if (!res.ok && !QUIET_REFUSALS.has(event)) {
            const type = event === "host:action" ? (parsed.data as { action?: { type?: string } }).action?.type : undefined;
            logEvent("socket.refused", { ...who(), event, type, error: res.error, phase: game.state.phase, stage: game.state.clue?.stage });
          }
          reply(res);
        } catch (err) {
          console.error("[socket %s]", event, err);
          reply({ ok: false, error: "The server had a problem with that. Try once more." });
        }
      });
    }

    // The reason says who ended it: "transport close" (the device or network went away),
    // "ping timeout" (it stopped answering), "client namespace disconnect" (the page closed it).
    raw.on("disconnect", (reason) => {
      const sec = Math.round((gameNow() - connectedAt) / 1000);
      const rttMs = Math.round(net.rtt.value) || undefined;
      void gameP.then((game) => logEvent("socket.disconnect", { ...who(), name: game ? playerNameOf(game) : undefined, reason, sec, rttMs, sockets: game?.sockets.size }));
    });
    raw.on("disconnect", () => {
      const left = (socketsByIp.get(ip) ?? 1) - 1;
      if (left > 0) socketsByIp.set(ip, left);
      else socketsByIp.delete(ip);
      clearInterval(rttTimer);
      void gameP.then((game) => game?.detach(socket));
    });
  });
}

/** Every message a screen can send: the names the byte counts are kept under. */
const KNOWN_IN: ReadonlySet<string> = new Set([...Object.keys(clientEvents), "clock", "h", "a", "g"]);

/** Events whose refusals are routine (tapping fast, a lobby game that just ended): not worth a log line each. */
const QUIET_REFUSALS: ReadonlySet<ClientEvent> = new Set(["player:tap", "player:react", "player:cheer", "client:detail"]);

function handlersFor(role: "display" | "host" | "player"): Partial<Record<ClientEvent, Handler>> {
  const common: Partial<Record<ClientEvent, Handler>> = {
    "presence:ping": () => ({ ok: true }),
    "state:resync": (game, socket) => {
      game.sendState(socket);
      return { ok: true };
    },
    // Its step-by-step record of the clue. "off": the server keeps no such records, and the screen stops sending them.
    "client:detail": (game, socket, payload: Record<string, unknown>) => (game.detailFrom(socket, payload) ? { ok: true } : { ok: false, error: "off" }),
    "client:perf": (game, socket, payload: ScreenPerf) => {
      game.perfFrom(socket, payload);
      return { ok: true };
    },
  };
  if (role === "host") return { ...common, ...hostHandlers };
  if (role === "player") return { ...common, ...playerHandlers };
  return {
    ...common,
    "display:sound": (game, socket, payload: { on: boolean }) => {
      game.setDisplaySound(socket, payload.on);
      return { ok: true };
    },
  };
}

const KEEPER_ONLY = "Scorekeepers can only rule and change scores. Ask the host.";

/** Why the engine turned a host's step down, in words that say what to do about it. */
export function refusal(type: HostIntent["type"]): string {
  if (type === "clue/open") return "A clue is already open, or the game is on a break. Go back to the board first.";
  if (type === "clue/judge") return "Nobody is answering right now.";
  if (type.startsWith("buzzers/")) return "The buzzers cannot do that now: the clue is closed or answered.";
  if (type === "clue/close" || type === "clue/reveal" || type === "clue/nobody") return "That clue is already closed or answered.";
  return "That has already been done, or the game has moved on.";
}

/**
 * The Final's clue and timer wait for the wagers: why the host cannot go on yet, or null.
 * A rule of the live game and not of the engine, so a game played before it replays as it was.
 */
export function waitingForWagers(s: GameState): string | null {
  const ids = finalWagersMissing(s);
  if (!ids.length) return null;
  const name = (id: string) => (s.settings.mode === "team" ? s.teams.find((t) => t.id === id)?.name : own(s.players, id)?.name) ?? "someone";
  const who = ids.length <= 4 ? ids.map(name).join(", ") : `${ids.length} players`;
  return `Still waiting for a wager from ${who}. Enter one for them, or mark them as no wager.`;
}

export const hostHandlers: Partial<Record<ClientEvent, Handler>> = {
  "host:action": (game, socket, payload: { action: unknown }) => {
    const intent = hostIntentSchema.parse(payload.action);
    if (socket.data.hostRole === "SCOREKEEPER" && !SCOREKEEPER_INTENTS.has(intent.type)) {
      return { ok: false, error: "Scorekeepers can only adjust scores" };
    }
    if (intent.type === "final/showClue" || intent.type === "final/startTimer") {
      const waiting = waitingForWagers(game.state);
      if (waiting) return { ok: false, error: waiting };
    }
    if (intent.type === "bots/add") {
      const added = game.addBots(intent.count, `host:${socket.data.userId}`);
      return added > 0 ? { ok: true, data: { added } } : { ok: false, error: "No room for more players" };
    }
    if (intent.type === "game/start") {
      return game.requestStart(`host:${socket.data.userId}`, !!intent.now) ? { ok: true } : { ok: false, error: "The game has already started" };
    }
    if (intent.type === "game/cancelStart") {
      return game.dispatch({ type: "game/countdownCancel" }, `host:${socket.data.userId}`).ok ? { ok: true } : { ok: false, error: "No countdown is running" };
    }
    if (intent.type === "bots/remove") {
      return game.removeBots(`host:${socket.data.userId}`) > 0 ? { ok: true } : { ok: false, error: "No bots in this game" };
    }
    if (intent.type === "final/showWagerAll") {
      return game.showAllFinalWagers(`host:${socket.data.userId}`) > 0 ? { ok: true } : { ok: false, error: "Rule on an answer first: there is no wager to reveal yet" };
    }
    if (intent.type === "allPlay/judgeMany") {
      return game.judgeAllPlay(intent.contestantIds, intent.correct, `host:${socket.data.userId}`) > 0 ? { ok: true } : { ok: false, error: "Those answers have been ruled on already" };
    }
    if (intent.type === "final/judgeMany") {
      return game.judgeFinal(intent.contestantIds, intent.correct, `host:${socket.data.userId}`) > 0 ? { ok: true } : { ok: false, error: "Those answers have been ruled on already" };
    }
    if (intent.type === "player/approveAll") {
      return game.approveDrawings(intent.playerIds, `host:${socket.data.userId}`) > 0 ? { ok: true } : { ok: false, error: "No drawings are waiting" };
    }
    if (intent.type === "buzzers/unlock") {
      return game.openBuzzers(`host:${socket.data.userId}`).then((ok) => (ok ? { ok: true } : { ok: false, error: refusal(intent.type) }));
    }
    const action = game.resolveIntent(intent);
    if (!action) return { ok: false, error: "Nothing to do" };
    if (action.type === "clue/judge" && !action.correct) {
      return game.ruleWrong(action, `host:${socket.data.userId}`).then((ok) => (ok ? { ok: true } : { ok: false, error: refusal(intent.type) }));
    }
    const res = game.dispatch(action, `host:${socket.data.userId}`);
    return res.ok ? { ok: true } : { ok: false, error: refusal(intent.type) };
  },
  "host:undo": (game, socket, payload: { seq: number; undone: boolean }) => {
    if (socket.data.hostRole === "SCOREKEEPER") return { ok: false, error: KEEPER_ONLY };
    return game.setUndone(payload.seq, payload.undone) ? { ok: true } : { ok: false, error: "Can't change that step" };
  },
  "host:undoLast": (game, socket) => {
    if (socket.data.hostRole === "SCOREKEEPER") return { ok: false, error: KEEPER_ONLY };
    const undid = game.undoLast();
    return undid !== null ? { ok: true, data: { undid } } : { ok: false, error: "Nothing to undo" };
  },
  "host:fixRuling": (game, socket, payload: { seq: number; to: RulingFix }) => {
    if (socket.data.hostRole === "SCOREKEEPER") return { ok: false, error: KEEPER_ONLY };
    return game.fixRuling(payload.seq, payload.to, `host:${socket.data.userId}`) ? { ok: true } : { ok: false, error: "That ruling can't be changed any more" };
  },
  "host:stay": (game, socket) => {
    if (socket.data.hostRole === "SCOREKEEPER") return { ok: false, error: KEEPER_ONLY };
    return game.stayOnClue() ? { ok: true } : { ok: false, error: "The board is already back" };
  },
  "host:backToLobby": (game, socket) => {
    if (socket.data.hostRole === "SCOREKEEPER") return { ok: false, error: KEEPER_ONLY };
    return game.backToLobby() ? { ok: true } : { ok: false, error: "The game is already under way. Use History to undo steps." };
  },
  // A scorekeeper may do this too: it only takes back a ruling they are allowed to make.
  "host:history": (game, socket, payload: { on: boolean }) => {
    game.setHistory(socket, payload.on);
    return { ok: true };
  },
  "host:diag": (game, socket, payload: { on: boolean }) => {
    game.setDiag(socket, payload.on);
    return { ok: true };
  },
  "host:undoFinal": (game, _socket, payload: { contestantId: string }) => {
    return game.undoFinalRuling(payload.contestantId) ? { ok: true } : { ok: false, error: "There is no ruling to undo for them" };
  },
  "host:minigame": (game, _socket, payload: { kind?: import("@/shared/minigames").LobbyGameKind; mix?: boolean; restart?: boolean; stop?: boolean; hide?: string }) => {
    return game.miniControl(payload) ? { ok: true } : { ok: false, error: "Lobby games are off, or the game is being played" };
  },
  "host:sound": (game, socket, payload: { id: string }) => {
    if (socket.data.hostRole === "SCOREKEEPER") return { ok: false, error: KEEPER_ONLY };
    game.emitSound(payload.id);
    return { ok: true };
  },
};

const lastDrawingAt = new WeakMap<object, number>();
function drawingThrottle(socket: GameSocket): boolean {
  const now = gameNow();
  const last = lastDrawingAt.get(socket) ?? 0;
  if (now - last < 2000) return false;
  lastDrawingAt.set(socket, now);
  return true;
}

/**
 * A written answer (the Final, "everybody plays") saves as the player writes, and again on "Lock
 * in": one save per socket in this long. It is shorter than the two seconds a name or face gets,
 * because a refused answer save is the newest answer not arriving, and the host may close the
 * answers a moment later. The phone waits this long between saves and retries a refused one
 * (app/play/[code]/answerSaver.ts); canSubmitAnswer caps how many a player sends in a game.
 */
export const ANSWER_GAP_MS = 500;
const lastAnswerAt = new WeakMap<object, number>();
function answerThrottle(socket: GameSocket): boolean {
  const now = gameNow();
  if (now - (lastAnswerAt.get(socket) ?? 0) < ANSWER_GAP_MS) return false;
  lastAnswerAt.set(socket, now);
  return true;
}

const TOO_MANY_CHANGES = "You've changed your name or drawing too many times in this game";

/** Exported for tests. */
export const playerHandlers: Partial<Record<ClientEvent, Handler>> = {
  "player:join": async (
    game,
    socket,
    payload: { name: string; signature: import("@/shared/strokes").Drawing | null; teamId?: string | null; avatar?: import("@/shared/strokes").Drawing | null; audience?: boolean },
  ) => {
    const name = cleanName(payload.name);
    if (!name) return { ok: false, error: "Enter a name" };
    if (containsProfanity(name)) return { ok: false, error: "Please choose a different name" };
    const signature = payload.signature ? compactDrawing(payload.signature) : null;
    const avatar = payload.avatar && game.state.settings.avatars ? compactDrawing(payload.avatar) : null;

    // Rejoin with an existing token keeps the same seat and score.
    const existing = socket.data.playerId;
    const seat = existing ? own(game.state.players, existing) : undefined;
    if (seat?.banned) return { ok: false, error: "You can't rejoin this game" };
    // A removed player's old token does not undo the removal: they come back as a new player
    // (below), if the lobby still lets people in. The host can restore the old seat.
    // Someone in the audience who asks to play gets a player's seat instead (below). Never through
    // a watch link: its holder may only watch.
    const promote = !!seat?.audience && !seat.removed && !payload.audience && !socket.data.viaWatch;
    if (existing && seat && !seat.removed && !promote) {
      // Only a real change goes in the log, and it is rationed like any other redraw.
      if (name !== seat.name || signature || avatar) {
        if (!game.canChangeProfile(existing)) return { ok: false, error: TOO_MANY_CHANGES };
        if (!drawingThrottle(socket)) return { ok: false, error: "Slow down" };
        const res = game.dispatch({ type: "player/join", playerId: existing, name, signature, avatar }, `player:${existing}`);
        if (!res.ok) return { ok: false, error: "You can't rejoin this game" };
      }
      game.bindPlayer(socket, existing);
      return { ok: true, data: { playerId: existing } };
    }

    // A watch token only ever lets someone into the audience.
    const audience = !!payload.audience || !!socket.data.viaWatch;
    const playerId = `${audience ? "a" : "p"}_${nanoid(10)}`;
    const res = game.dispatch(
      audience ? { type: "player/join", playerId, name, signature: null, audience: true } : { type: "player/join", playerId, name, signature, avatar, teamId: payload.teamId ?? null, ...(promote ? { from: existing! } : {}) },
      `player:${playerId}`,
    );
    if (!res.ok) {
      const s = game.state;
      const reason = audience
        ? s.settings.audience ? "The audience is full" : "This game isn't taking an audience"
        : s.lobbyLocked
        ? "The lobby is locked"
        : !beforeStart(s) && !s.settings.allowLateJoin
          ? "This game has already started"
          : "Couldn't join (game full or name not allowed)";
      return { ok: false, error: reason };
    }
    const token = randomToken();
    await prisma.gamePlayer.create({ data: { gameId: game.id, playerId, tokenHash: sha256(token) } });
    game.bindPlayer(socket, playerId);
    logEvent("player.seat", { game: game.code, player: playerId, name, how: audience ? "audience" : promote ? "from audience" : "new", phase: game.state.phase });
    return { ok: true, data: { playerId, playerToken: token } };
  },
  "player:signature": (
    game,
    socket,
    payload: { signature?: import("@/shared/strokes").Drawing | null; avatar?: import("@/shared/strokes").Drawing | null; name?: string },
  ) => {
    const pid = socket.data.playerId;
    const p = pid ? own(game.state.players, pid) : undefined;
    if (!pid || !p) return { ok: false, error: "Join first" };
    const name = payload.name === undefined ? undefined : cleanName(payload.name);
    if (name !== undefined && !name) return { ok: false, error: "Enter a name" };
    if (name && containsProfanity(name)) return { ok: false, error: "Please choose a different name" };
    if (!game.canChangeProfile(pid)) return { ok: false, error: TOO_MANY_CHANGES };
    if (!drawingThrottle(socket)) return { ok: false, error: "Slow down" };
    const avatar = payload.avatar === undefined || !game.state.settings.avatars ? undefined : payload.avatar ? compactDrawing(payload.avatar) : null;
    // Only a name: the drawings, and the host's approval of them, stay as they are.
    if (payload.signature !== undefined || avatar !== undefined) {
      const signature = payload.signature === undefined ? p.signature : payload.signature ? compactDrawing(payload.signature) : null;
      const res = game.dispatch({ type: "player/signature", playerId: pid, signature, ...(avatar !== undefined ? { avatar } : {}) }, `player:${pid}`);
      if (!res.ok) return { ok: false, error: "Couldn't update" };
    }
    if (name && name !== p.name && !p.removed && !p.audience) game.dispatch({ type: "player/rename", playerId: pid, name }, `player:${pid}`);
    return { ok: true };
  },
  "player:team": (game, socket, payload: { teamId: string }) => {
    const pid = socket.data.playerId;
    const s = game.state;
    const p = pid ? own(s.players, pid) : undefined;
    if (!pid || !p || p.removed || p.audience) return { ok: false, error: "Join first" };
    if (s.settings.mode !== "team") return { ok: false, error: "This game has no teams" };
    if (!s.teams.some((t) => t.id === payload.teamId)) return { ok: false, error: "That team is gone. Pick another." };
    if (p.teamId === payload.teamId) return { ok: true };
    // Once the game is on, a team is for good: nobody hops to whoever is ahead. The host still can move anyone.
    if (!beforeStart(s) && contestantOf(s, pid)) return { ok: false, error: "The game has started. Ask the host to move you." };
    const now = gameNow();
    if (now - (lastTeamAt.get(socket) ?? 0) < 800) return { ok: false, error: "Slow down" };
    lastTeamAt.set(socket, now);
    return game.dispatch({ type: "team/assign", playerId: pid, teamId: payload.teamId }, `player:${pid}`).ok ? { ok: true } : { ok: false, error: "Couldn't change your team" };
  },
  "player:start": (game, socket, payload: { cancel?: boolean }) => {
    const pid = socket.data.playerId;
    if (!pid || vipOf(game.state) !== pid) return { ok: false, error: "Only the first player in can start the game" };
    if (payload.cancel) return game.dispatch({ type: "game/countdownCancel" }, `player:${pid}`).ok ? { ok: true } : { ok: false, error: "No countdown is running" };
    return game.requestStart(`player:${pid}`, false) ? { ok: true } : { ok: false, error: "The game has already started" };
  },
  "player:cheer": (game, socket, payload: { contestantId: string | null }) => {
    const pid = socket.data.playerId;
    if (!pid) return { ok: false, error: "Join first" };
    const now = gameNow();
    if (now - (lastCheerAt.get(socket) ?? 0) < 800) return { ok: false, error: "Slow down" };
    lastCheerAt.set(socket, now);
    return game.dispatch({ type: "player/cheer", playerId: pid, contestantId: payload.contestantId }, `player:${pid}`).ok ? { ok: true } : { ok: false, error: "Couldn't change your pick" };
  },
  "player:seats": (game, socket) => ({ ok: true, data: { seats: game.state.settings.reclaimSeats && !socket.data.viaWatch ? game.emptySeats() : [] } }),
  "player:reclaim": async (game, socket, payload: { playerId: string }) => {
    if (!game.state.settings.reclaimSeats) return { ok: false, error: "The host turned this off. Ask them to let you back in." };
    if (socket.data.viaWatch) return { ok: false, error: "This link is for watching. Ask the host for the room code to play." };
    // A phone that already has a seat, or was removed or banned from one, cannot take another.
    const bound = socket.data.playerId;
    if (bound && own(game.state.players, bound)) return { ok: false, error: "You already have a seat in this game." };
    // Only a seat whose phone has been gone a while can be taken, so a live player (or one
    // whose connection only just blipped) can never be bumped.
    if (!game.emptySeats().some((seat) => seat.id === payload.playerId)) return { ok: false, error: "That seat is in use. Pick another or join as a new player." };
    const token = randomToken();
    const where = { gameId_playerId: { gameId: game.id, playerId: payload.playerId } };
    await prisma.gamePlayer.upsert({ where, update: { tokenHash: sha256(token) }, create: { gameId: game.id, playerId: payload.playerId, tokenHash: sha256(token) } });
    game.bindPlayer(socket, payload.playerId);
    logEvent("player.seat", { game: game.code, player: payload.playerId, name: own(game.state.players, payload.playerId)?.name, how: "reclaimed", phase: game.state.phase });
    return { ok: true, data: { playerId: payload.playerId, playerToken: token } };
  },
  "player:buzz": async (game, socket, payload: { c?: string; t?: number }) => {
    const pid = socket.data.playerId;
    if (!pid) return { ok: false, error: "Join first" };
    const arrivedAt = gameNow();
    const net = socket.data.net;
    socket.data.away = false;
    // When the thumb came down: from the phone's own stamp if its clock is known, else from its round trip.
    const press = net ? net.pressed(arrivedAt, payload.t) : { at: arrivedAt, stamped: false };
    const accepted = await game.buzz(pid, { arrivedAt, at: press.at, stamped: press.stamped, clueId: payload.c });
    const c = game.state.clue;
    const first = c?.answering === pid;
    const locked = (c?.lockouts[pid] ?? 0) > arrivedAt;
    // A press that did nothing is the one a player complains about: record why.
    if (!accepted) {
      logEvent("buzz.ignored", {
        game: game.code,
        player: pid,
        phase: game.state.phase,
        stage: c?.stage,
        answering: c?.answering ?? undefined,
        paused: game.state.paused || undefined,
        rttMs: Math.round(net?.rtt.value ?? 0),
        creditMs: arrivedAt - press.at,
        stamped: press.stamped || undefined,
        stale: (payload.c && payload.c !== c?.id) || undefined,
      });
    }
    return { ok: true, data: { accepted, first, locked } };
  },
  "player:finalWager": (game, socket, payload: { amount: number }) => {
    const pid = socket.data.playerId;
    if (!pid) return { ok: false, error: "Join first" };
    const res = game.dispatch({ type: "player/finalWager", playerId: pid, amount: payload.amount }, `player:${pid}`);
    if (res.ok) return { ok: true };
    const f = game.state.final;
    if (!f || !["category", "clue", "writing"].includes(f.stage)) return { ok: false, error: "Wagers are closed" };
    return { ok: false, error: game.state.settings.finalAnyWager ? `Wager must be between 0 and ${FINAL_WAGER_CEILING.toLocaleString("en-US")}` : "Wager must be between 0 and your score" };
  },
  "player:pick": (game, socket, payload: { clueId: string }) => {
    const pid = socket.data.playerId;
    if (!pid) return { ok: false, error: "Join first" };
    const res = game.dispatch({ type: "player/pick", playerId: pid, clueId: payload.clueId }, `player:${pid}`);
    return res.ok ? { ok: true } : { ok: false, error: "That clue can't be picked right now" };
  },
  "player:ddWager": (game, socket, payload: { amount: number }) => {
    const pid = socket.data.playerId;
    if (!pid) return { ok: false, error: "Join first" };
    const res = game.dispatch({ type: "player/ddWager", playerId: pid, amount: payload.amount }, `player:${pid}`);
    return res.ok ? { ok: true } : { ok: false, error: "That wager isn't allowed" };
  },
  "player:vote": (game, socket, payload: { correct: boolean }) => {
    const pid = socket.data.playerId;
    if (!pid) return { ok: false, error: "Join first" };
    const res = game.dispatch({ type: "player/vote", playerId: pid, correct: payload.correct }, `player:${pid}`);
    return res.ok ? { ok: true } : { ok: false, error: "Voting has closed" };
  },
  "player:finalAnswer": (game, socket, payload: { drawing: import("@/shared/strokes").Drawing | null; typed?: string; whole?: boolean }) => {
    const pid = socket.data.playerId;
    if (!pid) return { ok: false, error: "Join first" };
    if (!answerThrottle(socket)) return { ok: false, error: "Slow down" };
    if (!game.canSubmitAnswer(pid)) return { ok: false, error: "Too many answers" };
    const res = game.dispatch(
      { type: "player/finalAnswer", playerId: pid, drawing: payload.drawing ? compactDrawing(payload.drawing) : null, typed: payload.typed, ...(payload.whole ? { whole: true } : {}) },
      `player:${pid}`,
    );
    return res.ok ? { ok: true } : { ok: false, error: "Answers are closed" };
  },
  "player:allPlayAnswer": (game, socket, payload: { drawing: import("@/shared/strokes").Drawing | null; typed?: string; whole?: boolean }) => {
    const pid = socket.data.playerId;
    if (!pid) return { ok: false, error: "Join first" };
    if (!answerThrottle(socket)) return { ok: false, error: "Slow down" };
    if (!game.canSubmitAnswer(pid)) return { ok: false, error: "Too many answers" };
    const res = game.dispatch(
      { type: "player/allPlayAnswer", playerId: pid, drawing: payload.drawing ? compactDrawing(payload.drawing) : null, typed: payload.typed, ...(payload.whole ? { whole: true } : {}) },
      `player:${pid}`,
    );
    return res.ok ? { ok: true } : { ok: false, error: "Answers are closed" };
  },
  "player:tap": (game, socket, payload: import("@/shared/minigames").TapInput) => {
    const pid = socket.data.playerId;
    const p = pid ? game.state.players[pid] : undefined;
    if (!pid || !p || p.removed || p.audience) return { ok: false, error: "Join first" };
    const data = game.miniTap(pid, payload);
    if (!data) return { ok: false, error: "No lobby game right now" };
    return data.error ? { ok: false, error: data.error } : { ok: true, data };
  },
  "player:react": (game, socket, payload: { emoji: string }) => {
    const pid = socket.data.playerId;
    if (!pid || !game.state.players[pid] || game.state.players[pid].removed) return { ok: false, error: "Join first" };
    if (!game.state.settings.reactions) return { ok: false, error: "Reactions are off" };
    const now = gameNow();
    if (now - (lastReactAt.get(socket) ?? 0) < 600) return { ok: false, error: "Slow down" };
    lastReactAt.set(socket, now);
    game.emitReaction(pid, payload.emoji);
    return { ok: true };
  },
  "player:push": (game, socket, payload: { subscription: PushSubscriptionJson | null }) => {
    const pid = socket.data.playerId;
    if (!pid || !game.state.players[pid] || game.state.players[pid].removed) return { ok: false, error: "Join first" };
    if (!env.pushEnabled) return { ok: false, error: "Alerts are not set up on this server" };
    if (payload.subscription && !isPushEndpoint(payload.subscription.endpoint)) return { ok: false, error: "This browser's push service isn't supported" };
    game.push.subscribe(pid, payload.subscription);
    return { ok: true };
  },
};

const lastReactAt = new WeakMap<object, number>();
const lastCheerAt = new WeakMap<object, number>();
const lastTeamAt = new WeakMap<object, number>();
