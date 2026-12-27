import type { Socket } from "socket.io";
import type { HostRole } from "@prisma/client";
import type { GameState } from "@/engine/types";
import type { GameView } from "@/engine/views";
import type { ScreenPerf } from "@/shared/protocol";
import { computeAwards } from "@/engine/awards";
import type { NetStats } from "./buzzQueue";

export interface SocketData {
  role: "display" | "host" | "player";
  gameId: string;
  code: string;
  userId?: string;
  hostRole?: HostRole;
  /** A host screen let in by a pairing grant (a scanned code, no sign-in): when that grant runs out. */
  grantUntil?: Date;
  playerId?: string | null;
  /** A display socket that is only watching: it is not the room's big screen. */
  spectator?: boolean;
  /** Connected with a watch token instead of the room code: never sent the room code. */
  viaWatch?: boolean;
  /** How the screen wants the state sent (WIRE_LEVEL); unset for a tab from before an update. */
  wire?: number;
  /** A host screen with the step history open: the only time the history is sent. */
  history?: boolean;
  /** A big screen that said whether its sound can be heard. Unset: it never said (a tab from before an update, or one muted on purpose). */
  soundOn?: boolean;
  /** What the server has measured about this screen's link. */
  net?: NetStats;
  /** A host screen with the Speed panel open: it is sent the timing figures while it is. */
  diag?: boolean;
  /** A phone whose page is hidden, by its own word: it cannot press, so no decision waits for it. */
  away?: boolean;
  /** The last timings this screen reported about itself. */
  perf?: ScreenPerf;
  /** "iPhone Safari", "Android Chrome": for the detailed timing records. */
  device?: string;
  /** Detailed records taken from this screen lately: how many, and since when (a limit, see detailFrom). */
  /** Detailed records this screen has sent, and how many clues had come up in the game when it connected. */
  details?: { n: number; base: number };
}

/** The view for someone who came in through a watch link: the same game, without the way in to play. */
export function withoutRoomCode(view: GameView): GameView {
  return { ...view, code: "", showJoinQr: false, settings: { ...view.settings, hideCode: true } };
}
export type GameSocket = Socket<Record<string, never>, Record<string, never>, Record<string, never>, SocketData>;

/** Summary stored on the Game row for dashboards/history (full state is rebuilt from the log). */
export function summarize(s: GameState) {
  const players = s.playerOrder.map((id) => s.players[id]).filter((p) => !p.removed && !p.audience);
  return {
    phase: s.phase,
    roundIndex: s.roundIndex,
    mode: s.settings.mode,
    scores: s.scores,
    players: players.map((p) => ({ id: p.id, name: p.name, teamId: p.teamId })),
    teams: s.teams,
    // Kept here so the season leaderboard can show buzz speed without replaying every game.
    reactions: Object.fromEntries(players.filter((p) => s.reactions?.[p.id]?.buzzes).map((p) => [p.id, s.reactions![p.id]])),
    awards: s.phase === "finished" ? computeAwards(s) : [],
  };
}
