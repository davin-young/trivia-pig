"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { sound } from "@/client/sound";
import { TimerBar, contestantName } from "@/components/game";
import type { GameView } from "@/engine/views";
import type { PresenceView } from "@/shared/protocol";

/** Presence for components deep in the TV tree (podiums), without threading it through every screen. */
export const PresenceContext = createContext<PresenceView | null>(null);

/** "📶 reconnecting…" on a podium whose phone dropped (solo games; a team has other phones). */
export function AwayBadge({ playerId }: { playerId: string }) {
  const presence = useContext(PresenceContext);
  const status = presence?.players[playerId];
  if (!status || status === "online") return null;
  return (
    <span className="absolute inset-x-0 bottom-0 bg-black/70 text-center text-[1.6vmin] font-semibold text-orange-300" role="status">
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
    <div className="anim-pop pointer-events-none fixed left-1/2 top-[1.5vmin] z-30 -translate-x-1/2 rounded-full bg-orange-500/90 px-[2.4vmin] py-[0.8vmin] text-[2.4vmin] font-bold text-black shadow-xl" role="status">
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
    <div className="anim-pop pointer-events-none fixed inset-x-[20vw] top-[8vmin] z-30 flex flex-col items-center gap-[0.8vmin] rounded-[1.5vmin] bg-black/80 px-[3vmin] py-[1.4vmin] text-center shadow-2xl" role="status" aria-live="polite">
      <div className="text-[2.2vmin] uppercase tracking-wide text-white/60">🗳️ Vote on your phones</div>
      <div className="cat-text text-[3.6vmin] text-gold">Was {who} right?</div>
      <div className="text-[2.2vmin] text-white/80">{v.votes} of {v.voters} voted</div>
      <TimerBar startedAt={started} endsAt={v.endsAt} now={now} className="h-[0.8vmin] w-full" />
    </div>
  );
}

/** "🔥 Ann is on fire!" with a whoosh when someone reaches three (and more) in a row. */
export function StreakCallout({ view }: { view: GameView }) {
  const last = useRef<Record<string, number>>({});
  const [shout, setShout] = useState<{ key: number; text: string } | null>(null);
  const key = useRef(0);
  useEffect(() => {
    const prev = last.current;
    last.current = view.streaks;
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
  if (!shout) return null;
  return (
    <div key={shout.key} className="anim-name-in pointer-events-none fixed left-1/2 top-[40vh] z-30 -translate-x-1/2 whitespace-nowrap rounded-full bg-gradient-to-r from-orange-600 to-red-600 px-[3vmin] py-[1vmin] text-[3.4vmin] font-black text-white shadow-2xl" role="status">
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
