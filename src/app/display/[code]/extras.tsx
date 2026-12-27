"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { sound } from "@/client/sound";
import { TimerBar, contestantName } from "@/components/game";
import type { Timer } from "@/engine/types";
import type { GameView } from "@/engine/views";
import { BREAK_TIMER } from "@/shared/lists";
import type { PresenceView } from "@/shared/protocol";

/** Presence for components deep in the TV tree (podiums), without threading it through every screen. */
export const PresenceContext = createContext<PresenceView | null>(null);

/** The whole seconds left until `endsAt`. Changes once a second, on the second, and not in between. */
export function useSecondsLeft(endsAt: number, now: () => number): number {
  const read = () => Math.ceil(Math.max(0, endsAt - now()) / 1000);
  const [secs, setSecs] = useState(read);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      const left = Math.max(0, endsAt - now());
      setSecs(Math.ceil(left / 1000));
      if (left > 0) timer = setTimeout(tick, (left % 1000) + 15);
    };
    tick();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [endsAt, now]);
  return secs;
}

/** A timer's bar with the seconds left at its end, so the back of the room can count along. */
export function TimerRow({ timer, now, className }: { timer: Timer; now: () => number; className?: string }) {
  return (
    <div className={`flex items-center gap-[2vmin] ${className ?? ""}`}>
      <TimerBar startedAt={timer.startedAt} endsAt={timer.endsAt} now={now} className="h-[1.2vmin] flex-1" />
      <Secs endsAt={timer.endsAt} now={now} />
    </div>
  );
}

/** A small part of its own: only this is drawn again each second, not the clue around it. */
function Secs({ endsAt, now }: { endsAt: number; now: () => number }) {
  const secs = useSecondsLeft(endsAt, now);
  return <span className={`money min-w-[2ch] text-right text-[5vmin] leading-none tabular-nums ${secs <= 5 ? "!text-red-400" : ""}`}>{secs}</span>;
}

/** The countdown of a break ("Back in 9:42"), when the host started one. */
export function BreakCountdown({ view, now, className }: { view: GameView; now: () => number; className?: string }) {
  if (view.timer?.label !== BREAK_TIMER) return null;
  return <BackIn endsAt={view.timer.endsAt} now={now} className={className} />;
}

function BackIn({ endsAt, now, className }: { endsAt: number; now: () => number; className?: string }) {
  const secs = useSecondsLeft(endsAt, now);
  return (
    <div className={`cat-text shrink-0 whitespace-nowrap tabular-nums text-gold ${className ?? ""}`} role="timer">
      {secs > 0 ? `Back in ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : "Starting any moment"}
    </div>
  );
}

/** This is somebody's own phone or laptop (the /watch link), not the room's big screen. */
export const WatchingContext = createContext(false);

/** Does the screen match this CSS media query just now? */
export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const q = window.matchMedia(query);
    const read = () => setMatches(q.matches);
    read();
    q.addEventListener("change", read);
    return () => q.removeEventListener("change", read);
  }, [query]);
  return matches;
}

/** A watcher's phone held upright: tall and narrow, so lists go down the page and not across it. */
export function useWatchPortrait(): boolean {
  const upright = useMedia("(orientation: portrait) and (max-width: 700px)");
  return useContext(WatchingContext) && upright;
}

/** "📶 reconnecting…" on a podium whose phone dropped (solo games; a team has other phones). */
export function AwayBadge({ playerId }: { playerId: string }) {
  const presence = useContext(PresenceContext);
  const status = presence?.players[playerId];
  if (!status || status === "online") return null;
  return (
    <span className="absolute inset-x-0 bottom-0 bg-black/70 truncate text-center text-[1.6vmin] watch:text-[max(10px,1.6vmin)] font-semibold text-orange-300" role="status">
      📶 {status === "reconnecting" ? "reconnecting…" : "phone away"}
    </span>
  );
}

/** When the game is waiting on someone whose phone dropped, say so on the big screen. */
export function AwayBanner({ view }: { view: GameView }) {
  const presence = useContext(PresenceContext);
  if (!presence) return null;
  const c = view.clue;
  const waitingOn = new Set<string>();
  if (c?.answering) waitingOn.add(c.answering);
  if (c?.dailyDouble && view.settings.mode !== "team") waitingOn.add(c.dailyDouble.contestantId);
  if (view.phase === "board" && view.controlId && view.settings.autoHost && view.settings.mode !== "team") waitingOn.add(view.controlId);
  const away = [...waitingOn].filter((id) => presence.players[id] && presence.players[id] !== "online");
  if (!away.length) return null;
  const names = away.map((id) => view.players.find((p) => p.id === id)?.name ?? "A player").join(" and ");
  return (
    <div className="anim-pop pointer-events-none fixed left-1/2 top-[1.5vmin] z-30 -translate-x-1/2 rounded-full bg-orange-500/90 px-[2.4vmin] py-[0.8vmin] text-[2.4vmin] watch:top-12 watch:text-[max(12px,2.4vmin)] font-bold text-black shadow-xl" role="status">
      📶 Waiting for {names}&apos;s phone to reconnect…
    </div>
  );
}

/** Vote judging: the question and the tally on the TV (never the correct response). */
export function VoteBanner({ view, now }: { view: GameView; now: () => number }) {
  const v = view.vote!;
  const [started] = useState(() => now());
  const who = v.playerId ? (view.players.find((p) => p.id === v.playerId)?.name ?? contestantName(view, v.contestantId)) : contestantName(view, v.contestantId);
  return (
    <div className="anim-pop pointer-events-none fixed inset-x-[20vw] top-[8vmin] watch:max-sm:inset-x-4 watch:max-sm:top-12 z-30 flex flex-col items-center gap-[0.8vmin] rounded-[1.5vmin] bg-black/80 px-[3vmin] py-[1.4vmin] text-center shadow-2xl" role="status" aria-live="polite">
      <div className="text-[2.2vmin] watch:text-[max(12px,2.2vmin)] uppercase tracking-wide text-white/60">🗳️ Vote on your phones</div>
      <div className="cat-text text-[3.6vmin] text-gold">Was {who} right?</div>
      <div className="text-[2.2vmin] watch:text-[max(12px,2.2vmin)] text-white/80">{v.votes} of {v.voters} voted</div>
      <TimerBar startedAt={started} endsAt={v.endsAt} now={now} className="h-[0.8vmin] w-full" />
    </div>
  );
}

/**
 * "🔥 Ann is on fire!" with a whoosh when someone reaches three (and more) in a row. Only while
 * clues are played: in the Final it would land on the answers the host is going through.
 */
export function StreakCallout({ view }: { view: GameView }) {
  const last = useRef<Record<string, number>>(view.streaks);
  const [shout, setShout] = useState<{ key: number; text: string } | null>(null);
  const key = useRef(0);
  useEffect(() => {
    const prev = last.current;
    last.current = view.streaks;
    if (view.phase !== "clue" && view.phase !== "board") return;
    for (const [id, n] of Object.entries(view.streaks)) {
      if (n >= 3 && n > (prev[id] ?? 0)) {
        const k = ++key.current;
        const name = contestantName(view, id);
        sound().play("streak", n);
        setShout({ key: k, text: n >= 5 ? `🔥🔥 ${name} is unstoppable! ${n} in a row` : `🔥 ${name} is on fire! ${n} in a row` });
        setTimeout(() => setShout((s) => (s?.key === k ? null : s)), 3200);
        break;
      }
    }
  }, [view]);
  if (!shout || (view.phase !== "clue" && view.phase !== "board")) return null;
  return (
    <div key={shout.key} className="anim-name-in pointer-events-none fixed left-1/2 top-[18vh] z-30 -translate-x-1/2 whitespace-nowrap rounded-full bg-gradient-to-r from-orange-600 to-red-600 px-[3vmin] py-[1vmin] text-[3.4vmin] font-black text-white shadow-2xl" role="status">
      {shout.text}
    </div>
  );
}

/**
 * Read-aloud: the TV reads each clue (and the Final) in the browser's own voice, for games
 * where the host is playing too. Needs the "click to enable sound" tap like any TV audio.
 */
export function useReadAloud(view: GameView | null, enabled: boolean) {
  const c = view?.clue;
  const f = view?.final;
  const on = enabled && !!view?.settings.readAloud && typeof window !== "undefined" && "speechSynthesis" in window;
  let line: string | null = null;
  let key: string | null = null;
  if (on && view?.phase === "clue" && c?.text && c.stage !== "revealed") {
    key = `clue:${c.id}`;
    line = `${c.category}, for ${c.dailyDouble?.wager ?? c.value}. ${c.text}`;
  } else if (on && view?.phase === "clue" && c?.stage === "revealed" && c.answer) {
    key = `answer:${c.id}`;
    line = c.answer;
  } else if (on && view?.phase === "final" && f?.stage === "category") {
    key = "final:category";
    line = `Final Jeopardy. The category is: ${f.category}. Make your wagers.`;
  } else if (on && view?.phase === "final" && (f?.stage === "clue" || f?.stage === "writing") && f.text) {
    key = "final:clue";
    line = f.text;
  }
  const spoken = useRef<string | null>(null);
  useEffect(() => {
    if (!key || !line || spoken.current === key) return;
    spoken.current = key;
    const synth = window.speechSynthesis;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(line);
    u.rate = 1.05;
    const voice = synth.getVoices().find((v) => v.lang.startsWith("en") && /natural|google|samantha|daniel/i.test(v.name)) ?? synth.getVoices().find((v) => v.lang.startsWith("en"));
    if (voice) u.voice = voice;
    synth.speak(u);
  }, [key, line]);
  useEffect(() => () => window.speechSynthesis?.cancel(), []);
}
