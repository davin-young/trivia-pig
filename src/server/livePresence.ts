import { gameNow } from "@/shared/clock";
import type { GameState } from "@/engine/types";
import { linkGrade, type LinkGrade, type PresenceStatus, type PresenceView } from "@/shared/protocol";
import { RECONNECT_GRACE_MS } from "./liveConstants";
import type { GameSocket } from "./liveTypes";

// ---------------------------------------------------------------- presence

/** Who is here, for the hosts and the big screen. `saveFailing`: the game has not reached the database for a while. */
export function presenceView(state: GameState, sockets: Map<string, GameSocket>, playerLastSeen: Map<string, number>, saveFailing: boolean): PresenceView {
  const now = gameNow();
  const all = [...sockets.values()];
  const screens = all.filter((s) => s.data.role === "display" && !s.data.spectator);
  const displays = screens.length;
  const spectators = all.filter((s) => s.data.role === "display" && s.data.spectator).length;
  const hostCounts = new Map<string, number>();
  for (const s of all) if (s.data.role === "host") hostCounts.set(s.data.hostRole ?? "HOST", (hostCounts.get(s.data.hostRole ?? "HOST") ?? 0) + 1);
  const online = new Set(all.filter((s) => s.data.role === "player" && s.data.playerId).map((s) => s.data.playerId!));
  const players: Record<string, PresenceStatus> = {};
  for (const id of state.playerOrder) {
    if (online.has(id) || state.players[id]?.bot) players[id] = "online";
    else {
      const last = playerLastSeen.get(id);
      players[id] = last && now - last < RECONNECT_GRACE_MS ? "reconnecting" : "offline";
    }
  }
  return {
    links: linkGrades(sockets),
    display: displays > 0 ? "online" : "offline",
    displays,
    // Silent only when every big screen has said so: one that never said is taken to be heard.
    displaySilent: displays > 0 && screens.every((s) => s.data.soundOn === false),
    spectators,
    hosts: [...hostCounts].map(([role, count]) => ({ role, count })),
    players,
    saveFailing,
  };
}

/** Each connected phone's link, graded from the round trips the server has measured to it. */
export function linkGrades(sockets: Map<string, GameSocket>): Record<string, LinkGrade> {
  const worst: Record<string, number> = {};
  for (const s of sockets.values()) {
    const high = s.data.net?.rttHigh ?? 0;
    if (s.data.role !== "player" || !s.data.playerId || high <= 0) continue;
    worst[s.data.playerId] = Math.max(worst[s.data.playerId] ?? 0, high);
  }
  return Object.fromEntries(Object.entries(worst).map(([id, ms]) => [id, linkGrade(ms)]));
}
