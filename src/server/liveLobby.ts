import { gameNow } from "@/shared/clock";
import type { Socket } from "socket.io";
import type { GameState } from "@/engine/types";
import type { LobbyGameKind, TapInput, TapResult } from "@/shared/minigames";
import type { LobbyGames } from "./lobbyGames";
import type { LiveGame } from "./live";

// ------------------------------------------------------------ lobby games

/** The lobby is on every screen: before the game starts, or during a break in the middle of it. */
export function inLobby(state: GameState) {
  return state.phase === "lobby" || state.onBreak;
}
export function miniOn(state: GameState) {
  return inLobby(state) && state.settings.lobbyGame;
}

/** The lobby games of one live game, as they reach its screens (split out of live.ts; the games themselves are in lobbyGames.ts). */
export class LobbyPlay {
  private sentAt = 0;

  constructor(
    private game: LiveGame,
    private mini: LobbyGames,
  ) {}

  /** Everyone in the lobby with their phone connected plays the lobby games. */
  private roster() {
    const online = new Set([...this.game.sockets.values()].filter((s) => s.data.role === "player").map((s) => s.data.playerId));
    const here = Object.values(this.game.state.players).filter((p) => !p.removed && !p.audience);
    this.mini.headcount = here.length;
    this.mini.roster = here.filter((p) => online.has(p.id)).map((p) => p.id);
  }

  /** A player tapped in a lobby game. It never touches the game log. */
  tap(playerId: string, input: TapInput): TapResult | null {
    if (!miniOn(this.game.state)) return null;
    this.roster();
    const before = this.mini.view(gameNow()).round?.phase;
    const { changed, data } = this.mini.tap(playerId, input, gameNow());
    if (!changed) return data;
    const after = this.mini.view(gameNow()).round?.phase;
    // A new phase goes out at once; progress is sent at most ~8 times a second.
    const wait = before !== after ? 0 : Math.max(0, 120 - (gameNow() - this.sentAt));
    if (wait === 0) this.game.broadcastMini();
    else if (!this.game.timers.has("mini")) this.game.later("mini", wait, () => this.game.broadcastMini());
    return data;
  }

  /** The host picks a game, switches shuffling, restarts the round or stops it. */
  control(opts: { kind?: LobbyGameKind; mix?: boolean; restart?: boolean; stop?: boolean; hide?: string }): boolean {
    if (!miniOn(this.game.state)) return false;
    this.roster();
    this.mini.configure(opts);
    if (opts.hide) this.mini.hide(opts.hide, gameNow());
    if (opts.stop) this.mini.stop();
    if (opts.restart) this.mini.restart(gameNow());
    this.game.broadcastMini();
    return true;
  }

  broadcast() {
    this.game.cancel("mini");
    const now = gameNow();
    this.sentAt = now;
    const on = miniOn(this.game.state);
    const forScreens = on ? this.mini.view(now, true) : null;
    // Each phone gets its own picture: some games tell a player things nobody else may see.
    for (const socket of this.game.sockets.values()) {
      const mine = socket.data.role === "player";
      (socket as Socket).emit("mini", !on ? null : mine ? this.mini.view(now, false, socket.data.playerId ?? null) : forScreens);
    }
    // Come back at the next step: the countdown ending, GO, time running out, the result clearing.
    const next = on ? this.mini.tick(now) : null;
    if (next !== null) this.game.later("miniStep", Math.max(50, next - now + 20), () => this.game.broadcastMini());
    else this.game.cancel("miniStep");
  }
}
