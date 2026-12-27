"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { GameView, PlayerView } from "@/engine/views";
import type { Media } from "@/shared/board";
import type { LinkGrade, PresenceStatus } from "@/shared/protocol";
import type { ConnStatus } from "@/client/useGame";
import { useTick } from "@/client/useGame";
import { Ink } from "./Ink";
import { themeVars, type BoardTheme } from "@/shared/theme";

export { APP_NAME } from "@/shared/app";
import { APP_NAME } from "@/shared/app";

/** Apply a board's colours and lettering to the whole page while this screen is mounted. */
export function useBoardTheme(theme: BoardTheme | null | undefined) {
  const key = theme ? `${theme.board}|${theme.accent}|${theme.font}` : "";
  useEffect(() => {
    const vars = themeVars(theme);
    const root = document.documentElement;
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
    return () => {
      for (const k of Object.keys(vars)) root.style.removeProperty(k);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

export function useOrigin() {
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  return origin;
}

const DOT: Record<string, string> = {
  online: "bg-green-500",
  // Shape as well as colour: green and yellow look alike to about one man in twelve.
  connecting: "border-2 border-yellow-400 bg-[linear-gradient(90deg,var(--color-yellow-400)_50%,transparent_50%)] motion-safe:animate-pulse",
  reconnecting: "border-2 border-yellow-400 bg-[linear-gradient(90deg,var(--color-yellow-400)_50%,transparent_50%)] motion-safe:animate-pulse",
  offline: "border-2 border-neutral-400",
  error: "bg-red-500",
};

export function StatusDot({ status, className }: { status: ConnStatus | PresenceStatus; className?: string }) {
  return <span title={status} role="img" aria-label={status} className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${DOT[status] ?? "bg-neutral-500"} ${className ?? ""}`} />;
}

const LINK_WORD = { fair: "slow link", poor: "weak link" } as const;
const LINK_TITLE = {
  good: "online, good connection",
  fair: "online, slow connection: the buzzer makes up for it",
  poor: "online, weak connection: slower than the buzzer can fully make up for. Closer to the Wi-Fi, or off mobile data, helps",
} as const;

/**
 * A player's dot for the host: connected or not, and for a connected phone how good its link
 * is. With `word`, a slow or weak link is also said in words next to the dot.
 */
export function LinkDot({ status, link, word, className }: { status: PresenceStatus; link?: LinkGrade; word?: boolean; className?: string }) {
  if (status !== "online" || !link || link === "good") return <StatusDot status={status} className={className} />;
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 ${className ?? ""}`} title={LINK_TITLE[link]}>
      <span className={`inline-block h-2.5 w-2.5 rounded-full ring-2 ${link === "poor" ? "bg-red-500 ring-red-500/40" : "bg-yellow-400 ring-yellow-400/40"}`} />
      {word && <span className={`text-[11px] font-semibold leading-none ${link === "poor" ? "text-red-300" : "text-yellow-300"}`}>{LINK_WORD[link]}</span>}
    </span>
  );
}

export function ConnBanner({ status, error, onRetry }: { status: ConnStatus; error: string | null; onRetry?: () => void }) {
  if (status === "online") return null;
  const text =
    status === "error" ? (error ?? "Can't connect") : status === "connecting" ? "Connecting…" : "Connection lost — reconnecting…";
  const cls = `fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-2 py-1.5 text-sm font-semibold ${status === "error" ? "bg-red-600" : "bg-yellow-500 text-black"}`;
  // With onRetry the whole bar is a button: one tap starts a fresh connection.
  if (onRetry && status !== "error" && status !== "connecting") {
    return (
      <button type="button" className={cls} onClick={onRetry}>
        <StatusDot status={status} /> {text} <span className="underline">Tap to retry</span>
      </button>
    );
  }
  return (
    <div className={cls}>
      <StatusDot status={status} /> {text}
    </div>
  );
}

// ------------------------------------------------------------ contestants

export interface Contestant {
  id: string;
  name: string;
  color?: string;
  players: PlayerView[];
}

export function contestants(view: GameView): Contestant[] {
  if (view.settings.mode === "team") {
    return view.teams.map((t) => ({ id: t.id, name: t.name, color: t.color, players: view.players.filter((p) => p.teamId === t.id && !p.removed) }));
  }
  return view.players.filter((p) => !p.removed).map((p) => ({ id: p.id, name: p.name, players: [p] }));
}

export function contestantName(view: GameView, id: string | null | undefined): string {
  if (!id) return "—";
  return view.teams.find((t) => t.id === id)?.name ?? view.players.find((p) => p.id === id)?.name ?? "—";
}

export function playerName(view: GameView, id: string | null | undefined): string {
  return view.players.find((p) => p.id === id)?.name ?? "—";
}

export function formatScore(n: number): string {
  return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString();
}

/** "+$400" / "−$400" for a score change. */
export function formatDelta(n: number): string {
  return (n < 0 ? "−" : "+") + formatScore(Math.abs(n));
}

export function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
}

/** A number that counts up or down to its new value instead of jumping. */
export function useAnimatedNumber(value: number, ms = 700): number {
  const [shown, setShown] = useState(value);
  const at = useRef(value);
  useEffect(() => {
    const start = at.current;
    if (start === value) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      at.current = value;
      setShown(value);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      const v = Math.round(start + (value - start) * (1 - Math.pow(1 - k, 3)));
      at.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}

/** The latest change to a number, held for a moment so it can be shown ("+$400"). */
export function useDelta(value: number, holdMs = 2000): { amount: number; key: number } | null {
  const prev = useRef(value);
  const [delta, setDelta] = useState<{ amount: number; key: number } | null>(null);
  useEffect(() => {
    if (value === prev.current) return;
    const amount = value - prev.current;
    prev.current = value;
    setDelta({ amount, key: performance.now() });
    const t = setTimeout(() => setDelta(null), holdMs);
    return () => clearTimeout(t);
  }, [value, holdMs]);
  return delta;
}

// ------------------------------------------------------------------ podium

/** The letters in the longest word of a name: a line of text cannot be narrower than that. */
export function longestWord(text: string): number {
  return Math.max(1, ...text.trim().split(/\s+/).map((w) => w.length));
}

export function Signature({ player, className }: { player: PlayerView; className?: string }) {
  if (player.signature && player.signature.strokes.length) return <Ink drawing={player.signature} className={className} title={player.name} />;
  // A typed name is set as big as the text around it, or smaller when its longest word would not
  // fit across the box (cqw: a hundredth of the box's width) or it runs to three lines.
  const lines = player.name.trim().split(/\s+/).length >= 3 ? 0.75 : 1;
  return (
    <div className={`@container grid place-items-center ${className ?? ""}`}>
      <span className="text-center text-balance font-[family-name:var(--f-display)] leading-none uppercase" style={{ fontSize: `min(${lines}em, ${Math.round((185 * lines) / longestWord(player.name))}cqw)` }}>
        {player.name}
      </span>
    </div>
  );
}

// ------------------------------------------------------------------- media

export function youtubeId(url: string): string | null {
  const m = url.match(/(?:youtu\.be\/|v=|embed\/|shorts\/)([\w-]{11})/);
  return m ? m[1] : null;
}

export function MediaView({ media, className, autoPlay }: { media: Media | null | undefined; className?: string; autoPlay?: boolean }) {
  if (!media?.url) return null;
  const cls = className ?? "max-h-[40vh] max-w-full rounded-lg";
  switch (media.type) {
    case "image":
      return <img src={media.url} alt="" className={`${cls} object-contain`} />;
    case "video":
      return <video src={media.url} className={cls} controls autoPlay={autoPlay} playsInline />;
    case "audio":
      return <audio src={media.url} controls autoPlay={autoPlay} />;
    case "youtube": {
      const id = youtubeId(media.url);
      if (!id) return null;
      return (
        <iframe
          className={`${cls} aspect-video w-[min(80vw,1100px)]`}
          src={`https://www.youtube-nocookie.com/embed/${id}?autoplay=${autoPlay ? 1 : 0}&rel=0`}
          allow="autoplay; encrypted-media; picture-in-picture"
          allowFullScreen
        />
      );
    }
  }
}

// ------------------------------------------------------------------- timer

export function useCountdown(endsAt: number | null | undefined, now: () => number) {
  useTick(100, !!endsAt);
  if (!endsAt) return null;
  return Math.max(0, endsAt - now());
}

/**
 * A bar that runs down from when the timer started to when it ends, red for the last quarter.
 * The browser moves it by itself (a slide and a fade, nothing that needs laying out again), so
 * a running timer costs the page no work: before, it redrew ten times a second.
 */
export function TimerBar({ startedAt, endsAt, now, className }: { startedAt: number; endsAt: number; now: () => number; className?: string }) {
  // Where the timer stands is worked out once for each timer: the animation carries on from there.
  const run = useMemo(() => {
    const total = Math.max(1, endsAt - startedAt);
    const gone = Math.min(total, Math.max(0, now() - startedAt));
    return { animationDuration: `${total}ms`, animationDelay: `${-gone}ms` };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startedAt, endsAt]);
  return (
    <div className={`h-2 overflow-hidden rounded-full bg-white/15 ${className ?? ""}`}>
      <div key={`${startedAt}:${endsAt}`} className="timer-run relative h-full overflow-hidden rounded-full bg-gold" style={run}>
        <div className="timer-late absolute inset-0 bg-red-500" style={run} />
      </div>
    </div>
  );
}
