import { gameNow } from "@/shared/clock";
import type { Server } from "socket.io";
import { GameHistory } from "@/engine/history";
import { activePlayers } from "@/engine/reducer";
import { storedSettings, type LogEntry, type Setup } from "@/engine/types";
import { prisma } from "./db";
import { logEvent } from "./log";
import { LiveGame } from "./live";

export class GameManager {
  private games = new Map<string, LiveGame>(); // by game id
  private loading = new Map<string, Promise<LiveGame | null>>();
  private evictTimers = new Map<string, NodeJS.Timeout>();
  io: Server | null = null;

  /** The newest non-finished game with this code, else the newest finished one. */
  async findByCode(code: string) {
    const c = code.toUpperCase();
    return (
      (await prisma.game.findFirst({ where: { code: c, status: { not: "FINISHED" } }, orderBy: { createdAt: "desc" } })) ??
      (await prisma.game.findFirst({ where: { code: c }, orderBy: { createdAt: "desc" } }))
    );
  }

  cached(gameId: string): LiveGame | undefined {
    return this.games.get(gameId);
  }

  async load(gameId: string): Promise<LiveGame | null> {
    const hit = this.games.get(gameId);
    if (hit) return hit;
    const pending = this.loading.get(gameId);
    if (pending) return pending;
    const p = (async () => {
      const row = await prisma.game.findUnique({ where: { id: gameId } });
      if (!row) return null;
      const setup = row.setup as unknown as Setup;
      setup.settings = storedSettings(setup.settings);
      const log = (row.actions as unknown as LogEntry[]) ?? [];
      const live = new LiveGame(row.id, row.code, row.ownerId, row.boardId, row.boardTitle, new GameHistory(setup, log), this);
      this.games.set(row.id, live);
      live.restoreAutomation();
      logEvent("game.load", { game: live.code, title: live.title, phase: live.state.phase, actions: log.length, players: activePlayers(live.state).length });
      return live;
    })().finally(() => this.loading.delete(gameId));
    this.loading.set(gameId, p);
    return p;
  }

  scheduleEvict(game: LiveGame) {
    const prev = this.evictTimers.get(game.id);
    if (prev) clearTimeout(prev);
    this.evictTimers.set(
      game.id,
      setTimeout(
        async () => {
          this.evictTimers.delete(game.id);
          if (game.sockets.size > 0) return;
          await game.flush();
          // Never drop the only copy of a game the database hasn't accepted yet.
          if (game.unsaved) return this.scheduleEvict(game);
          game.dispose();
          this.games.delete(game.id);
          logEvent("game.unload", { game: game.code, phase: game.state.phase, actions: game.history.log.length });
        },
        10 * 60_000,
      ),
    );
  }

  cancelEvict(gameId: string) {
    const t = this.evictTimers.get(gameId);
    if (t) clearTimeout(t);
    this.evictTimers.delete(gameId);
  }

  async flushAll() {
    await Promise.all([...this.games.values()].map((g) => g.flush()));
  }

  /** A buzzer race is on in some game: what can wait, waits (the event log, for one). */
  racing(): boolean {
    for (const g of this.games.values()) if (g.racing) return true;
    return false;
  }

  /**
   * Games of these hosts with players' phones connected right now, fullest first: a room that could
   * be moved to another board. Not one that ended hours ago: that is a phone somebody left on.
   */
  rooms(ownerIds: readonly string[]): { id: string; code: string; title: string; ownerId: string; people: number; phase: string }[] {
    return [...this.games.values()]
      .filter((g) => ownerIds.includes(g.ownerId) && !(g.state.phase === "finished" && gameNow() - (g.state.finishedAt ?? 0) > 3 * 3600_000))
      .map((g) => ({ id: g.id, code: g.code, title: g.title, ownerId: g.ownerId, people: g.peopleHere(), phase: g.state.phase }))
      .filter((r) => r.people > 0)
      .sort((a, b) => b.people - a.people);
  }

  stats() {
    const games = [...this.games.values()];
    const live = games.filter((g) => g.state.phase !== "finished" && g.sockets.size > 0);
    return {
      games: games.length,
      sockets: games.reduce((n, g) => n + g.sockets.size, 0),
      unsaved: games.filter((g) => g.unsaved).length,
      // For deploys: devices in games that are still being played, and how long since any of
      // those games last changed (null when there is none). A finished game, or a display tab
      // left open overnight, should not hold up an update.
      playing: live.reduce((n, g) => n + g.sockets.size, 0),
      idleSec: live.length ? Math.round((gameNow() - Math.max(...live.map((g) => g.lastActivity))) / 1000) : null,
    };
  }
}

const g = globalThis as unknown as { __gameManager?: GameManager };
/** Shared between server.ts and Next route handlers (separate module graphs, same process). */
export function getManager(): GameManager {
  return (g.__gameManager ??= new GameManager());
}
