"use client";

// The row of podiums under the board and the clue: each contestant's score, streak
// and whether their phone is connected.

import { useContext, useEffect, useRef, useState } from "react";
import type { GameView } from "@/engine/views";
import type { PresenceStatus, PresenceView } from "@/shared/protocol";
import { Ink } from "@/components/Ink";
import { AwayBadge, WatchingContext } from "./extras";
import { Signature, contestants, formatDelta, formatScore, useAnimatedNumber, useDelta, type Contestant } from "@/components/game";
import { joinQrShown, JoinQrSlot } from "./Overlays";

export function WithPodiums({ view, presence, children }: { view: GameView; presence: PresenceView | null; children: React.ReactNode }) {
  const list = contestants(view);
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1">{children}</div>
      {(list.length > 0 || joinQrShown(view)) && <PodiumRow view={view} list={list} presence={presence} />}
    </div>
  );
}

/** A podium's score: counts to its new value, flashes the points won or lost, and shows a hot streak. */
function PodiumScore({ score, streak }: { score: number; streak: number }) {
  const shown = useAnimatedNumber(score);
  const delta = useDelta(score);
  return (
    <div className={`money relative grid h-[36%] place-items-center overflow-hidden [contain:content] bg-[var(--board)] text-[min(3.6vmin,23cqw)] watch:text-[max(13px,min(3.6vmin,23cqw))] ${shown < 0 ? "!text-red-400" : ""}`}>
      {formatScore(shown)}
      {streak >= 3 && (
        <span key={streak} className="anim-pop absolute right-[0.5vmin] top-[0.2vmin] rounded-full bg-black/45 px-[0.6vmin] font-sans text-[1.7vmin] watch:text-[max(10px,1.7vmin)] font-bold text-white" title={`${streak} right in a row`}>
          🔥{streak}
        </span>
      )}
      {delta && (
        <span key={delta.key} className={`anim-delta absolute inset-0 grid place-items-center font-sans text-[min(3.4vmin,22cqw)] font-black text-white ${delta.amount > 0 ? "bg-green-700" : "bg-red-600"}`}>
          {formatDelta(delta.amount)}
        </span>
      )}
    </div>
  );
}

/** A podium narrower than this (in vmin) cannot show a score that can be read from the sofa. */
const MIN_PODIUM_VMIN = 8.5;
const PODIUM_GAP_VMIN = 1.2;
/** On a watcher's phone: wide enough for a name that can be read in the hand. */
const MIN_PODIUM_WATCH_PX = 62;

/** How many podiums fit side by side: everyone gets one while there is room (about 15 on a laptop, 18 on a TV). */
function usePodiumRoom(ref: React.RefObject<HTMLDivElement | null>) {
  const watching = useContext(WatchingContext);
  const [room, setRoom] = useState(12);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const vmin = Math.min(window.innerWidth, window.innerHeight) / 100;
      const gap = PODIUM_GAP_VMIN * vmin;
      const podium = Math.max(MIN_PODIUM_VMIN * vmin, watching ? MIN_PODIUM_WATCH_PX : 0);
      setRoom(Math.max(4, Math.floor((el.clientWidth + gap) / (podium + gap))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, watching]);
  return room;
}

/** Is this contestant's phone connected? A team counts as there while any of its phones is. */
function contestantLight(c: Contestant, presence: PresenceView | null): PresenceStatus | null {
  if (!presence || !c.players.length) return null;
  const each = c.players.map((p) => (p.bot ? "online" : (presence.players[p.id] ?? "offline")));
  return each.includes("online") ? "online" : each.includes("reconnecting") ? "reconnecting" : "offline";
}

const LIGHTS: Record<PresenceStatus, { cls: string; label: string }> = {
  online: { cls: "bg-green-400 shadow-[0_0_0.9vmin_0.25vmin_rgba(74,222,128,0.75)]", label: "connected" },
  reconnecting: { cls: "animate-pulse bg-yellow-400", label: "reconnecting" },
  offline: { cls: "bg-neutral-600 ring-1 ring-white/40", label: "not connected" },
};

export function PodiumRow({ view, list: everyone, presence }: { view: GameView; list: Contestant[]; presence: PresenceView | null }) {
  const answeringPlayer = view.clue?.answering ?? null;
  const ddId = view.clue?.dailyDouble?.contestantId ?? null;
  const row = useRef<HTMLDivElement>(null);
  const room = usePodiumRoom(row);
  let list = everyone;
  if (everyone.length > room) {
    // More players than fit: the leaders, plus whoever is in the spotlight right now.
    const ranked = [...everyone].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0));
    const spot = everyone.filter((c) => c.id === ddId || c.id === view.controlId || (!!answeringPlayer && c.players.some((p) => p.id === answeringPlayer)));
    const picked = new Set(spot.map((c) => c.id));
    for (const c of ranked) {
      if (picked.size >= room - 1) break;
      picked.add(c.id);
    }
    list = ranked.filter((c) => picked.has(c.id));
  }
  const hidden = everyone.length - list.length;
  return (
    <div className="flex h-[19vh] shrink-0 items-stretch gap-[1.2vmin] bg-gradient-to-b from-[#3a2a0a] to-[#1a1204] px-[1vmin] py-[1vmin]">
      {joinQrShown(view) && <JoinQrSlot code={view.code} />}
      <div ref={row} className="flex min-w-0 flex-1 items-stretch justify-center gap-[1.2vmin]">
      {hidden > 0 && (
        <div className="order-last flex shrink-0 flex-col items-center justify-center px-[1.5vmin] text-center text-white/70">
          <div className="money text-[3.4vmin] text-gold">+{hidden}</div>
          <div className="text-[1.7vmin] watch:text-[max(12px,1.7vmin)]">more playing</div>
        </div>
      )}
      {list.map((c) => {
        const buzzed = !!answeringPlayer && c.players.some((p) => p.id === answeringPlayer);
        const score = view.scores[c.id] ?? 0;
        const isTeam = view.settings.mode === "team";
        const attempted = view.clue?.attempted.includes(c.id);
        const light = contestantLight(c, presence);
        const lit = buzzed || ddId === c.id;
        const picks = view.controlId === c.id && view.phase === "board" && !view.roundComplete;
        return (
          <div key={c.id} className={`@container relative flex min-w-0 max-w-[30vmin] flex-1 flex-col rounded-[1vmin] transition ${attempted ? "opacity-50" : ""}`}>
            {/* The glow is a layer of its own that only fades: the browser never repaints the podium for it. */}
            {lit && <span className="podium-glow" aria-hidden />}
            <div className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-[1vmin] border-[0.3vmin] bg-[var(--board-deep)] ${lit || picks ? "border-gold" : "border-[#6b5a2a]"}`}>
            <PodiumScore score={score} streak={view.streaks[c.id] ?? 0} />
            <div className="relative min-h-0 flex-1 p-[0.5vmin] text-[min(2.4vmin,17cqw)] watch:text-[max(12px,min(2.4vmin,17cqw))]">
              {!isTeam && <AwayBadge playerId={c.id} />}
              {isTeam ? (
                <div className="flex h-full flex-col items-center justify-center">
                  <div className="cat-text max-w-full truncate text-[min(2.6vmin,18cqw)] watch:text-[max(12px,min(2.6vmin,18cqw))]" style={{ color: c.color }}>{c.name}</div>
                  <div className="flex h-[55%] w-full justify-center gap-[0.4vmin] watch:max-lg:hidden">
                    {c.players.slice(0, 4).map((p) => (
                      <Signature key={p.id} player={p} className={`h-full min-w-0 flex-1 text-[1.4vmin] ${answeringPlayer === p.id ? "rounded bg-gold/30" : ""}`} />
                    ))}
                  </div>
                </div>
              ) : (
                <Signature player={c.players[0]} className="h-full w-full" />
              )}
              {!isTeam && c.players[0]?.avatar && (
                <div className="absolute left-[0.3vmin] top-[0.3vmin] h-[min(3.6vmin,30cqw)] w-[min(3.6vmin,30cqw)] rounded-full bg-black/45">
                  <Ink drawing={c.players[0].avatar} className="h-full w-full" />
                </div>
              )}
              {/* The light: green while their phone is connected. */}
              {light && <span role="img" aria-label={LIGHTS[light].label} title={LIGHTS[light].label} className={`absolute bottom-[0.6vmin] left-[0.6vmin] h-[1.3vmin] w-[1.3vmin] rounded-full ${LIGHTS[light].cls}`} />}
            </div>
            </div>
          </div>
        );
      })}
      </div>
    </div>
  );
}
