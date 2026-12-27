"use client";

// Things drawn over (or instead of) the game: scores, announcements, the join QR,
// the paused and be-right-back screens, and the sound and fullscreen buttons.

import { useContext, useEffect, useRef, useState } from "react";
import { sound } from "@/client/sound";
import type { GameView } from "@/engine/views";
import { Signature, contestants, formatScore, useOrigin } from "@/components/game";
import { Qr } from "@/components/Qr";
import { BreakCountdown, WatchingContext, useMedia, useWatchPortrait } from "./extras";

export function ScoresOverlay({ view }: { view: GameView }) {
  const ranked = [...contestants(view)].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0));
  const n = ranked.length;
  const watching = useContext(WatchingContext);
  // Everyone has to be on the screen: more columns and lower rows as the room grows.
  const tall = useWatchPortrait();
  // An old projector or a tablet: a fourth column would leave no room for the names.
  const squarer = useMedia("(max-aspect-ratio: 3/2)");
  const cols = tall ? (n <= 14 ? 1 : 2) : n <= 6 ? 1 : n <= 14 ? 2 : n <= (squarer ? 42 : 27) ? 3 : 4;
  const rows = Math.max(1, Math.ceil(n / cols));
  // One row's height: the screen less the title and margins, shared out. Everything in a row is sized from it.
  const rowH = `min(11.4vmin, calc((${watching ? "100dvh - 2.5rem" : "100vh"} - 24vmin) / ${rows} - 1.4vmin))`;
  return (
    <div className="fixed inset-0 z-30 flex flex-col items-center justify-center overflow-hidden bg-[var(--board-edge)]/95 p-[4vmin] watch:pt-12">
      <div className="cat-text mb-[3vmin] shrink-0 text-[6vmin] leading-none text-gold">Scoreboard</div>
      <div
        className={`grid grid-flow-col gap-x-[2.5vmin] gap-y-[1.4vmin] ${cols === 1 ? "w-[min(90vw,140vh)]" : "w-[min(95vw,178vh)]"}`}
        style={{ gridTemplateRows: `repeat(${rows}, ${rowH})`, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, fontSize: rowH }}
      >
        {ranked.map((c, i) => (
          <div key={c.id} className="anim-pop flex min-w-0 items-center gap-[0.22em] rounded-[0.13em] bg-[var(--board)] px-[0.26em]" style={{ animationDelay: `${Math.min(i * 60, 1200)}ms` }}>
            <div className="w-[0.6em] shrink-0">
              <div className="cat-text text-[0.36em] text-white/60">{i + 1}</div>
            </div>
            <div className="h-[80%] min-w-0 flex-1">
              <div className="h-full text-[0.36em]">
                {view.settings.mode === "team" ? <div className="cat-text flex h-full items-center truncate" style={{ color: c.color }}>{c.name}</div> : <Signature player={c.players[0]} className="h-full w-full" />}
              </div>
            </div>
            <div className={`money shrink-0 text-[0.52em] ${(view.scores[c.id] ?? 0) < 0 ? "!text-red-400" : ""}`}>{formatScore(view.scores[c.id] ?? 0)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Where an announcement goes: over the row of podiums (it then covers neither the category titles
 * nor a clue), over the bottom line of the break screen (its countdown is at the top), or the top.
 */
const ANNOUNCE_AT = { podiums: "bottom-[1vh] min-h-[17vh] py-[1.5vmin]", footer: "bottom-[1vh] py-[1.5vmin]", top: "top-[5vh] py-[3vmin] watch:top-12" };

export function Announcement({ text, at }: { text: string; at: keyof typeof ANNOUNCE_AT }) {
  return (
    <div className={`anim-pop fixed inset-x-[5vw] z-40 grid place-items-center rounded-[2vmin] border-[0.4vmin] border-gold bg-black/85 px-[4vmin] text-center leading-tight font-bold shadow-2xl ${text.length > 90 ? "text-[3.8vmin]" : "text-[5vmin]"} ${ANNOUNCE_AT[at]}`}>
      {text}
    </div>
  );
}

/** Is the way in shown while the game is played? (People who only watch are never sent the code.) */
export function joinQrShown(view: GameView) {
  return view.showJoinQr && !view.settings.hideCode && !!view.code;
}

/**
 * The way in while the game is played: always in the same place, at the left end of the row
 * of podiums, so it never covers the board and people know where to look.
 */
export function JoinQrSlot({ code }: { code: string }) {
  const origin = useOrigin();
  // As tall as the row allows, with the room code under it.
  const size = "min(20vmin, calc(19vh - 6.1vmin))";
  return (
    <div className="flex shrink-0 flex-col items-center justify-between rounded-[1vmin] bg-black/55 px-[0.6vmin] py-[0.5vmin] ring-1 ring-white/20" aria-label={`Scan to join. Room code ${code}`}>
      <div className="overflow-hidden rounded-[0.5vmin] bg-white" style={{ width: size, height: size }}>
        {origin && <Qr value={`${origin}/join?code=${code}`} className="h-full w-full [&>svg]:h-full [&>svg]:w-full" />}
      </div>
      <div className="money text-[2.5vmin] leading-none tracking-widest">{code}</div>
    </div>
  );
}

export function PausedOverlay() {
  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-black/70">
      <div className="cat-text text-[10vmin] text-gold">Paused</div>
    </div>
  );
}

export function BrbScreen({ view, now }: { view: GameView; now: () => number }) {
  return (
    <div className="fixed inset-0 z-40 flex flex-col items-center justify-center gap-[2vmin] bg-gradient-to-b from-[var(--board)] to-[var(--board-edge)]">
      <div className="cat-text text-[11vmin] text-gold">Be right back</div>
      <BreakCountdown view={view} now={now} className="text-[9vmin]" />
      <div className="text-[3vmin] watch:text-[max(14px,3vmin)] text-white/70">{view.title}</div>
    </div>
  );
}

/** Keys that are not somebody asking for sound: leaving fullscreen, and modifiers on their own. */
const NOT_A_PRESS = new Set(["Escape", "Shift", "Control", "Alt", "Meta", "CapsLock", "Tab"]);

/**
 * Asks for the one click browsers want before a page may play audio. It covers nothing, so
 * people can scan the code meanwhile, and a click or key press anywhere does it. The same press
 * takes the screen full screen (`full`): both are only allowed in answer to a press, so asking
 * once for the two saves a second walk to the TV.
 */
export function SoundPrompt({ full, centre, onUnlock }: { full: boolean; centre: boolean; onUnlock: (ok: boolean) => void }) {
  const cb = useRef(onUnlock);
  useEffect(() => {
    cb.current = onUnlock;
  });
  useEffect(() => {
    const press = (e: Event) => {
      const key = e instanceof KeyboardEvent ? e : null;
      if (key && (NOT_A_PRESS.has(key.key) || key.ctrlKey || key.metaKey || key.altKey)) return;
      // The fullscreen button and the F key do that part themselves; asking here too would undo it.
      const own = isFullscreenKey(e) || (e.target instanceof Element && !!e.target.closest("[data-fullscreen]"));
      if (full && !own && !document.fullscreenElement) enterFullscreen();
      // On a touch screen some browsers only count the click that follows as a press, so a "no"
      // before that says nothing yet.
      void sound().unlock().then((ok) => (ok || e.type !== "pointerup") && cb.current(ok));
    };
    const types = ["pointerup", "click", "keydown"];
    for (const t of types) window.addEventListener(t, press);
    return () => {
      for (const t of types) window.removeEventListener(t, press);
    };
  }, [full]);
  return (
    <div className={`anim-pop pointer-events-none fixed top-[1vmin] z-[60] ${centre ? "inset-x-0 mx-auto w-fit" : "right-[1.6vmin]"} rounded-full bg-black px-[2.4vmin] py-[0.7vmin] text-[2.8vmin] leading-tight font-bold whitespace-nowrap text-gold shadow-xl ring-[0.25vmin] ring-gold`} role="status">
      🔊 Click anywhere for sound{full ? " and full screen" : ""}
    </div>
  );
}

function enterFullscreen() {
  // Some TV browsers have no fullscreen, or an old one that returns nothing.
  void Promise.resolve(document.documentElement.requestFullscreen?.()).catch(() => {});
}

function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  else enterFullscreen();
}

/** The F key by itself, and not typed into a box. */
function isFullscreenKey(e: Event): boolean {
  if (!(e instanceof KeyboardEvent) || e.key.toLowerCase() !== "f" || e.ctrlKey || e.metaKey || e.altKey) return false;
  return !(e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)));
}

/** `idle`: nobody has touched the pointer for a while, so the button gets out of the way. */
export function FullscreenButton({ idle }: { idle: boolean }) {
  const [fs, setFs] = useState(false);
  useEffect(() => {
    const on = () => setFs(!!document.fullscreenElement);
    const key = (e: KeyboardEvent) => isFullscreenKey(e) && !e.repeat && toggleFullscreen();
    on();
    document.addEventListener("fullscreenchange", on);
    window.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("fullscreenchange", on);
      window.removeEventListener("keydown", key);
    };
  }, []);
  return (
    <button
      type="button"
      data-fullscreen
      onClick={toggleFullscreen}
      className={`fixed bottom-[1vmin] right-[1vmin] z-50 rounded-lg bg-black/70 px-3 py-1.5 text-sm text-white/80 transition hover:opacity-100 focus-visible:opacity-100 ${idle ? "pointer-events-none opacity-0" : "opacity-70"}`}
      title="Toggle fullscreen (F)"
    >
      {fs ? "Exit fullscreen" : "⛶ Fullscreen"}
    </button>
  );
}

/** True once nobody has moved or touched the pointer for `ms`. */
export function usePointerIdle(ms = 3000): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    let timer = setTimeout(() => setIdle(true), ms);
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => setIdle(true), ms);
    };
    window.addEventListener("pointermove", wake);
    window.addEventListener("pointerdown", wake);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", wake);
    };
  }, [ms]);
  return idle;
}
