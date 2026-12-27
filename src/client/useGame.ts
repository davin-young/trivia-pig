"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import type { GameView } from "@/engine/views";
import type { Ack, ClientEvent, ClientPayload, DiagView, FxEvent, PresenceView, MiniView } from "@/shared/protocol";
import { GameLink, type BuzzAck, type LinkSocket } from "./gameLink";
import { InputTimer } from "./inputTime";
import { report } from "./report";

export type ConnStatus = "connecting" | "online" | "reconnecting" | "offline" | "error";

export function playerTokenKey(code: string) {
  return `jp:player:${code.toUpperCase()}`;
}
export function getPlayerToken(code: string): string | undefined {
  try {
    const own = localStorage.getItem(playerTokenKey(code));
    // A watch link (its code is longer) only watches: it never brings a seat along.
    if (own || code.length > 6) return own ?? undefined;
    // No secret for this code. This phone may have slept through the move to a rematch, where its
    // seat has the same secret as in the game before (kept by rememberSeat, pushAlerts.ts). The
    // server checks it against this game, so the secret of some other game does nothing.
    const last = localStorage.getItem("tp:lastSeat") ?? localStorage.getItem("tp:lastGame");
    return (last && localStorage.getItem(playerTokenKey(last))) || undefined;
  } catch {
    return undefined;
  }
}
export function setPlayerToken(code: string, token: string) {
  try {
    localStorage.setItem(playerTokenKey(code), token);
  } catch {}
}
export function clearPlayerToken(code: string) {
  try {
    localStorage.removeItem(playerTokenKey(code));
  } catch {}
}

/** How long one attempt to connect may take before the next is tried (every third gets longer, for a very slow link). */
const ATTEMPT_MS = 5000;
const LONG_ATTEMPT_MS = 10_000;

interface Options {
  role: "display" | "host" | "player";
  code: string;
  /** Display role only: connect as a spectator (watch link, stream overlay). */
  watch?: boolean;
  onFx?: (fx: FxEvent) => void;
  /** The room moved to another game. `pair`: the way in there for a host screen without a sign-in. */
  onRedirect?: (code: string, pair?: string) => void;
  onKicked?: (reason: string) => void;
}

/**
 * One Socket.IO connection to a game. Auto-reconnects forever; the server
 * re-sends the full state on every (re)connect so the UI always resumes.
 */
export function useGame({ role, code, watch, onFx, onRedirect, onKicked }: Options) {
  const [view, setView] = useState<GameView | null>(null);
  const [presence, setPresence] = useState<PresenceView | null>(null);
  const [mini, setMini] = useState<MiniView | null>(null);
  /** Hosts only, while the Speed panel is open: the server's timing figures. */
  const [diag, setDiag] = useState<DiagView | null>(null);
  const [status, setStatus] = useState<ConnStatus>("connecting");
  const [error, setError] = useState<string | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const linkRef = useRef<GameLink | null>(null);
  const probeRef = useRef<((why: string) => void) | null>(null);
  const cbs = useRef({ onFx, onRedirect, onKicked });
  useEffect(() => {
    cbs.current = { onFx, onRedirect, onKicked };
  });
  const [epoch, setEpoch] = useState(0);
  /** A press of this phone's is in the race that is on (see GameLink). */
  const [pressed, setPressed] = useState(false);
  /** The buzzers of this clue open at `at` (performance.now() time), a moment from now (see GameLink.onOpening). */
  const [opening, setOpening] = useState<{ clue: string; at: number } | null>(null);

  useEffect(() => {
    const socket = io({
      path: "/socket.io",
      transports: ["websocket", "polling"],
      withCredentials: true,
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 4000,
      timeout: ATTEMPT_MS,
      auth: (cb) => cb({ role, code: code.toUpperCase(), playerToken: role === "player" ? getPlayerToken(code) : undefined, watch: role === "display" && watch ? true : undefined, wire: GameLink.wire() }),
    });
    socketRef.current = socket;
    // The browser's own socket behind the attempt that is on. When an attempt is given up,
    // socket.io leaves this one trying, and Chrome holds every later connection to the same
    // host behind it: a phone stayed cut off for over a minute after its network was back.
    let raw: WebSocket | undefined;
    const holdRaw = () => {
      raw = (socket.io.engine?.transport as { ws?: WebSocket } | undefined)?.ws;
    };
    const abortStuck = () => {
      if (raw && raw.readyState === WebSocket.CONNECTING) raw.close();
      raw = undefined;
    };
    holdRaw();
    // The state (from patches), the server's clock, the buzzer lit on the agreed moment: see gameLink.ts.
    const link = new GameLink(socket as unknown as LinkSocket, {
      role,
      onView: (v) => {
        const landed = performance.now();
        setView(v);
        // How long until it is on the glass: after the next frame has been drawn. A page in the
        // background draws no frames; a figure from one would say nothing about the phone.
        if (typeof requestAnimationFrame === "function" && document.visibilityState === "visible") {
          requestAnimationFrame(() =>
            setTimeout(() => {
              const ms = performance.now() - landed;
              if (ms < 2000 && document.visibilityState === "visible") link.painted(ms);
            }, 0),
          );
        }
      },
      onFx: (fx) => cbs.current.onFx?.(fx),
      onPressed: setPressed,
      onOpening: (o) => setOpening(o ? { clue: o.clue, at: performance.now() + o.inMs } : null),
      facts: pageFacts,
      onResync: (why) => report("state.resync", { role, why }),
    });
    linkRef.current = link;
    link.setHidden(document.visibilityState === "hidden");
    // A page held up for 50 ms or more while a clue is on goes into that clue's record (where the browser can say so).
    let longTasks: PerformanceObserver | null = null;
    try {
      if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
        longTasks = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) link.note("busy", Math.round(e.duration), Math.round(performance.now() - e.startTime));
        });
        longTasks.observe({ type: "longtask" });
      }
    } catch {
      longTasks = null;
    }

    // What a drop looked like from this device, told to the server's event log once the
    // connection is back (while it is down there is no way to say anything).
    const down = { at: 0, reason: "", tries: 0, error: "", woke: "" };
    socket.on("connect", () => {
      setStatus("online");
      setError(null);
      if (down.at) report("socket.back", { role, reason: down.reason, downMs: Date.now() - down.at, tries: down.tries, error: down.error || undefined, woke: down.woke || undefined, recovered: socket.recovered });
      Object.assign(down, { at: 0, reason: "", tries: 0, error: "", woke: "" });
    });
    socket.on("disconnect", (reason) => {
      if (!down.at) Object.assign(down, { at: Date.now(), reason });
    });
    socket.on("disconnect", () => setMini(null));
    socket.on("disconnect", (reason) => setStatus(reason === "io client disconnect" ? "offline" : "reconnecting"));
    socket.io.on("reconnect_attempt", () => {
      down.tries++;
      setStatus("reconnecting");
      socket.io.timeout(down.tries % 3 === 0 ? LONG_ATTEMPT_MS : ATTEMPT_MS);
      queueMicrotask(holdRaw); // the attempt starts right after this event
    });
    socket.on("connect_error", (e) => {
      if (e.message === "timeout") abortStuck();
      setError(e.message);
      if (!down.at) Object.assign(down, { at: Date.now(), reason: "could not connect" });
      down.error = e.message;
      const fatal = /not found|not authorized|bad handshake/i.test(e.message);
      if (fatal) report("socket.fatal", { role, error: e.message });
      setStatus(fatal ? "error" : "reconnecting");
      if (fatal) socket.disconnect();
    });
    socket.on("presence", (p: PresenceView) => setPresence(p));
    socket.on("mini", (m: MiniView | null) => setMini(m));
    socket.on("diag", (d: DiagView) => setDiag(d));
    socket.on("redirect", ({ code: next, pair }: { code: string; pair?: string }) => cbs.current.onRedirect?.(next, pair));
    socket.on("kicked", ({ reason }: { reason: string }) => cbs.current.onKicked?.(reason));

    const ping = setInterval(() => socket.connected && socket.emit("presence:ping", {}), 15_000);
    // Coming back from another app (a phone switching between a chat app and the browser):
    // the phone has usually dropped the connection while the page was frozen, but the socket
    // can still say "connected" for many seconds, and a retry may be waiting out its delay.
    // So check for real as soon as the page is back, and start a fresh connection at once.
    let attemptAt = Date.now();
    let probing = false;
    const fresh = (why: string) => {
      down.woke ||= why;
      attemptAt = Date.now();
      abortStuck();
      socket.disconnect();
      setStatus("reconnecting");
      socket.connect();
      holdRaw();
    };
    /** Ask the server for a sign of life; without one in 1.5 s, start a fresh connection. */
    const probe = (why: string) => {
      if (probing || !socket.connected) return;
      probing = true;
      socket.timeout(1500).emit("presence:ping", {}, (err: Error | null) => {
        probing = false;
        if (err && socketRef.current === socket && document.visibilityState === "visible") fresh(why);
      });
    };
    probeRef.current = probe;
    const onWake = () => {
      link.setHidden(document.visibilityState === "hidden");
      if (document.visibilityState !== "visible") return;
      link.wake();
      if (!socket.connected) {
        // Leave an attempt that only just started alone (several wake events arrive together).
        if (Date.now() - attemptAt > 3000) fresh("was down on return");
        return;
      }
      probe("no answer on return");
    };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("pageshow", onWake);
    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);
    return () => {
      longTasks?.disconnect();
      clearInterval(ping);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("pageshow", onWake);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
      link.dispose();
      setPressed(false);
      setOpening(null);
      if (linkRef.current === link) linkRef.current = null;
      if (probeRef.current === probe) probeRef.current = null;
      socket.removeAllListeners();
      abortStuck();
      socket.disconnect();
    };
  }, [role, code, watch, epoch]);

  const emit = useCallback(<E extends ClientEvent>(event: E, payload: ClientPayload<E>): Promise<Ack> => {
    const socket = socketRef.current;
    if (!socket?.connected) return Promise.resolve({ ok: false, error: "Not connected — reconnecting…" });
    return new Promise((resolve) => {
      // A dead link can go unnoticed for 10 to 16 s. A host waiting on a tap finds out sooner:
      // no answer in 2 s has the connection checked. The tap is not sent again by itself, as a
      // score change that did arrive would count twice; the fresh state shows whether it did.
      const check = role === "host" ? setTimeout(() => probeRef.current?.("no answer to the host"), 2000) : undefined;
      socket.timeout(8000).emit(event, payload, (e: Error | null, ack: Ack) => {
        clearTimeout(check);
        resolve(e ? { ok: false, error: role === "host" ? "No answer from the server. Reconnecting: check the screen before you tap again." : "No response from server" } : ack);
      });
    });
  }, [role]);

  /** Reconnect with fresh auth (e.g. after a player gets a token). */
  const reconnect = useCallback(() => setEpoch((n) => n + 1), []);

  /** The server's clock, now (read over the connection, not taken from this device's own idea of the time). */
  const now = useCallback(() => linkRef.current?.now() ?? Date.now(), []);
  /** Add a line to the record of the clue on screen (see GameLink.note). */
  const note = useCallback((what: string, ...figures: (number | string | boolean | null)[]) => linkRef.current?.note(what, ...figures), []);

  /**
   * Press the buzzer: stamped with the moment of the press, and kept for a moment if the
   * connection has just dropped. `eventTime` is the input event's own timeStamp: when the page
   * was busy as the thumb came down, the press is dated from the thumb (see inputTime.ts).
   */
  const input = useRef(new InputTimer());
  const buzz = useCallback((eventTime?: number): Promise<BuzzAck> => {
    const waited = typeof eventTime === "number" && typeof performance !== "undefined" ? input.current.waited(eventTime, performance.now()) : 0;
    return linkRef.current?.buzz(waited) ?? Promise.resolve({ ok: false, error: "Not connected — reconnecting…" });
  }, []);
  // Any tap or key says how the event clock and the page's clock compare just now.
  useEffect(() => {
    if (role !== "player") return;
    const note = (e: Event) => input.current.note(e.timeStamp, performance.now());
    const asleep = () => document.visibilityState !== "visible" && input.current.reset();
    const on = { capture: true, passive: true } as const;
    for (const type of ["pointerdown", "pointerup", "keydown"]) window.addEventListener(type, note, on);
    document.addEventListener("visibilitychange", asleep);
    return () => {
      for (const type of ["pointerdown", "pointerup", "keydown"]) window.removeEventListener(type, note, on);
      document.removeEventListener("visibilitychange", asleep);
    };
  }, [role]);

  /** How this screen's connection is doing, for a signal light. */
  const link = useCallback(() => {
    const l = linkRef.current;
    return l && l.sync.ready ? { rtt: Math.round(l.sync.rtt), clockErr: Math.round(l.sync.error) } : null;
  }, []);

  return { view, presence, mini: (view?.phase === "lobby" || view?.onBreak) && view.settings.lobbyGame ? mini : null, status, error, emit, reconnect, now, buzz, pressed, opening, note, link, diag };
}

/** A few facts about this page and device, for the detailed record of a clue. */
function pageFacts(): Record<string, number | string | boolean> {
  const out: Record<string, number | string | boolean> = {};
  try {
    const nav = navigator as Navigator & { deviceMemory?: number; connection?: { effectiveType?: string; rtt?: number; downlink?: number; saveData?: boolean } };
    if (nav.hardwareConcurrency) out.cores = nav.hardwareConcurrency;
    if (nav.deviceMemory) out.memGb = nav.deviceMemory;
    const c = nav.connection;
    if (c?.effectiveType) out.net = c.effectiveType;
    if (typeof c?.rtt === "number") out.netRtt = c.rtt;
    if (typeof c?.downlink === "number") out.netMbps = c.downlink;
    if (c?.saveData) out.saveData = true;
    out.visible = document.visibilityState === "visible";
    out.dpr = Math.round((window.devicePixelRatio || 1) * 100) / 100;
    out.w = window.innerWidth;
    out.h = window.innerHeight;
  } catch {
    // Whatever could be read.
  }
  return out;
}

/** Re-render every `ms` (for countdowns). */
export function useTick(ms = 200, active = true) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms, active]);
}
