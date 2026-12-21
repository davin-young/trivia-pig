"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import type { GameView } from "@/engine/views";
import type { Ack, ClientEvent, ClientPayload, FxEvent, PresenceView, MiniView } from "@/shared/protocol";
import { decodeInk, WIRE_LEVEL } from "@/shared/inkWire";
import type { Drawing } from "@/shared/strokes";
import { report } from "./report";

export type ConnStatus = "connecting" | "online" | "reconnecting" | "offline" | "error";

export function playerTokenKey(code: string) {
  return `jp:player:${code.toUpperCase()}`;
}
export function getPlayerToken(code: string): string | undefined {
  try {
    return localStorage.getItem(playerTokenKey(code)) ?? undefined;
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

interface Options {
  role: "display" | "host" | "player";
  code: string;
  /** Display role only: connect as a spectator (watch link, stream overlay). */
  watch?: boolean;
  onFx?: (fx: FxEvent) => void;
  onRedirect?: (code: string) => void;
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
  const [status, setStatus] = useState<ConnStatus>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [clockOffset, setClockOffset] = useState(0);
  const socketRef = useRef<Socket | null>(null);
  const cbs = useRef({ onFx, onRedirect, onKicked });
  useEffect(() => {
    cbs.current = { onFx, onRedirect, onKicked };
  });
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    const socket = io({
      path: "/socket.io",
      transports: ["websocket", "polling"],
      withCredentials: true,
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 4000,
      auth: (cb) => cb({ role, code: code.toUpperCase(), playerToken: role === "player" ? getPlayerToken(code) : undefined, watch: role === "display" && watch ? true : undefined, wire: WIRE_LEVEL }),
    });
    socketRef.current = socket;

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
    });
    socket.on("connect_error", (e) => {
      setError(e.message);
      if (!down.at) Object.assign(down, { at: Date.now(), reason: "could not connect" });
      down.error = e.message;
      const fatal = /not found|not authorized|bad handshake/i.test(e.message);
      if (fatal) report("socket.fatal", { role, error: e.message });
      setStatus(fatal ? "error" : "reconnecting");
      if (fatal) socket.disconnect();
    });
    // Handwriting comes whole once and as a number after that (inkWire.ts): the drawings of the
    // last state are kept here and put back, as the same objects, into the next one.
    let ink: ReadonlyMap<number, Drawing> = new Map();
    let askedAt = 0;
    socket.on("state", (sent: GameView) => {
      const got = decodeInk(sent, ink);
      ink = got.keep;
      // A number this screen has no drawing for: it lost its place. Ask for the state whole.
      if (got.missing && Date.now() - askedAt > 2000) {
        askedAt = Date.now();
        report("state.resync", { role });
        socket.emit("state:resync", {});
      }
      setClockOffset(sent.serverNow - Date.now());
      setView(got.view);
    });
    socket.on("presence", (p: PresenceView) => setPresence(p));
    socket.on("mini", (m: MiniView | null) => setMini(m));
    // Latency probe: answer immediately so the server can measure round-trip time.
    socket.on("rtt", (ack?: () => void) => ack?.());
    socket.on("fx", (fx: FxEvent) => cbs.current.onFx?.(fx));
    socket.on("redirect", ({ code: next }: { code: string }) => cbs.current.onRedirect?.(next));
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
      socket.disconnect();
      setStatus("reconnecting");
      socket.connect();
    };
    const onWake = () => {
      if (document.visibilityState !== "visible") return;
      if (!socket.connected) {
        // Leave an attempt that only just started alone (several wake events arrive together).
        if (Date.now() - attemptAt > 3000) fresh("was down on return");
        return;
      }
      if (probing) return;
      probing = true;
      socket.timeout(1500).emit("presence:ping", {}, (err: Error | null) => {
        probing = false;
        if (err && document.visibilityState === "visible") fresh("no answer on return");
      });
    };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("pageshow", onWake);
    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);
    return () => {
      clearInterval(ping);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("pageshow", onWake);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [role, code, watch, epoch]);

  const emit = useCallback(<E extends ClientEvent>(event: E, payload: ClientPayload<E>): Promise<Ack> => {
    const socket = socketRef.current;
    if (!socket?.connected) return Promise.resolve({ ok: false, error: "Not connected — reconnecting…" });
    return new Promise((resolve) => {
      socket.timeout(8000).emit(event, payload, (e: Error | null, ack: Ack) => resolve(e ? { ok: false, error: "No response from server" } : ack));
    });
  }, []);

  /** Reconnect with fresh auth (e.g. after a player gets a token). */
  const reconnect = useCallback(() => setEpoch((n) => n + 1), []);

  const now = useCallback(() => Date.now() + clockOffset, [clockOffset]);

  return { view, presence, mini: (view?.phase === "lobby" || view?.onBreak) && view.settings.lobbyGame ? mini : null, status, error, emit, reconnect, now };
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
