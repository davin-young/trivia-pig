import type { Socket } from "socket.io";
import type { BuzzDecision, DiagView, ScreenPerf } from "@/shared/protocol";
import { BUZZ_WINDOW_MS } from "./buzzQueue";
import { metrics } from "./metrics";
import { logEvent } from "./log";
import type { GameSocket } from "./liveTypes";
import type { LiveGame } from "./live";

// ------------------------------------------------------------ timing figures

/** What the screens say of their own timing, and the Speed panel's figures, for one live game (split out of live.ts). */
export class TimingFigures {
  constructor(private game: LiveGame) {}

  /** A screen says how the last clue went on its side. */
  perfFrom(socket: GameSocket, perf: ScreenPerf) {
    socket.data.perf = perf;
    const role = socket.data.role;
    if (perf.openLag !== undefined) metrics.observe(`client.${role}.openLag`, perf.openLag);
    if (perf.clockErr !== undefined) metrics.observe(`client.${role}.clockErr`, perf.clockErr);
    for (const key of ["ack", "result", "paint", "input"] as const) if (perf[key] !== undefined) metrics.observe(`client.${role}.${key}`, perf[key]!);
    this.perfSeen.push({ role, ...perf });
    // One line for the clue in the event log, once every screen has had its say.
    if (!this.game.timers.has("perfLog"))
      this.game.later("perfLog", 1500, () => {
        const seen = this.perfSeen;
        this.perfSeen = [];
        const of = (key: "openLag" | "ack" | "result" | "paint", role?: string) => seen.filter((p) => (!role || p.role === role) && p[key] !== undefined).map((p) => p[key]!).sort((a, b) => a - b);
        const mid = (a: number[]) => (a.length ? a[Math.floor(a.length / 2)] : undefined);
        const lags = of("openLag", "player");
        logEvent("clue.timing", {
          game: this.game.code,
          screens: seen.length,
          armed: seen.filter((p) => p.armed).length,
          phoneOpenLagMid: mid(lags),
          phoneOpenLagMax: lags.at(-1),
          hostOpenLag: mid(of("openLag", "host")),
          displayOpenLag: mid(of("openLag", "display")),
          ackMid: mid(of("ack")),
          resultMid: mid(of("result")),
          paintMid: mid(of("paint")),
        });
      });
  }
  private perfSeen: (ScreenPerf & { role: string })[] = [];

  /** A host opened or closed the Speed panel: the figures go out now and every two seconds while it is open. */
  setDiag(socket: GameSocket, on: boolean) {
    socket.data.diag = on;
    if (on) this.sendDiag();
  }

  private sendDiag() {
    const watching = [...this.game.sockets.values()].filter((s) => s.data.role === "host" && s.data.diag);
    if (!watching.length) return this.game.cancel("diag");
    const view = this.game.diagView();
    for (const s of watching) (s as Socket).emit("diag", view);
    this.game.later("diag", 2000, () => this.sendDiag());
  }
}

/** The Speed panel's figures: every screen's link, and the last few decisions. */
export function diagView(sockets: Iterable<GameSocket>, decisions: BuzzDecision[]): DiagView {
  const brief = (name: string) => {
    const s = metrics.get(name);
    return s ? { p50: s.p50, p90: s.p90, max: s.max } : null;
  };
  const wire: DiagView["wire"] = {};
  for (const [name, s] of Object.entries(metrics.snapshot("wire.out."))) wire[name.slice("wire.out.".length)] = { n: s.n, mean: s.mean, max: s.max, sum: s.sum };
  return {
    screens: [...sockets].map((s) => {
      const net = s.data.net;
      return {
        role: s.data.role,
        playerId: s.data.playerId ?? undefined,
        wire: s.data.wire ?? 1,
        rtt: Math.round(net?.rtt.value ?? 0),
        rttHigh: Math.round(net?.rttHigh ?? 0),
        clockErr: net?.synced ? Math.round(net.clock.error * 10) / 10 : null,
        credit: net?.credit ?? BUZZ_WINDOW_MS,
        away: s.data.away || undefined,
        perf: s.data.perf ?? null,
      };
    }),
    decisions,
    wire,
    broadcastMs: brief("broadcast"),
    waitMs: brief("buzz.wait"),
    // The worst of the last five minutes: one stall long ago is not this game's news.
    loopMs: metrics.get("loop.lag") ? { ...brief("loop.lag")!, max: metrics.recentMax("loop.lag", 150) } : null,
  };
}
