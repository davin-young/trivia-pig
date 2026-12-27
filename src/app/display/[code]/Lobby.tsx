"use client";

// The room screen shown while people join and during a break: the name cards, the way in,
// the lobby games and the sizing that makes them fit.

import { Suspense, lazy, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { sound } from "@/client/sound";
import type { GameView } from "@/engine/views";
import { TEAM_COLORS } from "@/shared/lists";
import type { MiniView, PresenceView } from "@/shared/protocol";
import { LOBBY_GAME_INFO, PARTY_KINDS } from "@/shared/minigames";
import { Ink } from "@/components/Ink";
import { APP_NAME, Signature, formatScore, useCountdown, useOrigin } from "@/components/game";
import { Qr } from "@/components/Qr";
import { BreakCountdown, WatchingContext } from "./extras";

/** Deterministic little tilt per card so the wall of names looks hand-pinned, not gridded. */
const TILTS = [-2.2, 1.6, -1.1, 2.4, -1.8, 0.9, 2, -2.6, 1.2, -0.7];

/**
 * The room screen everyone sees while people join: where to go, the room code,
 * and a wall of name cards that pop in as each person finishes drawing theirs.
 */
export function Lobby({ view, presence, now, mini }: { view: GameView; presence: PresenceView | null; now: () => number; mini: MiniView | null }) {
  useEffect(() => {
    void loadMiniScreen().catch(() => {});
  }, []);
  const round = mini?.round ?? null;
  // The bigger lobby games take the place of the player cards. The way in stays where it is.
  const stage = !!round && !!PARTY_KINDS[round.kind];
  const origin = useOrigin();
  const joinUrl = `${origin}/join?code=${view.code}`;
  const host = origin.replace(/^https?:\/\//, "");
  // A break in the middle of the game: the same room screen, with scores, leaders first.
  const onBreak = view.onBreak;
  const scoreOf = (p: GameView["players"][number]) => view.scores[(view.settings.mode === "team" ? p.teamId : p.id) ?? ""] ?? 0;
  const here = view.players.filter((p) => !p.removed);
  const list = onBreak ? [...here].sort((a, b) => scoreOf(b) - scoreOf(a)) : here;
  const n = list.length;
  // Mid-game the way in is only shown while people can still use it.
  const canJoin = !onBreak || (view.settings.allowLateJoin && !view.lobbyLocked);
  const showWayIn = !view.settings.hideCode && canJoin;
  // Open seats so the room looks like it is waiting for you.
  const open = view.lobbyLocked || !canJoin ? 0 : n === 0 ? 3 : 1;
  // Nobody in yet and nothing being played: the way in has the screen to itself.
  const alone = n === 0 && !round;
  const watching = useContext(WatchingContext);
  const wall = useRef<HTMLDivElement>(null);
  const fit = useCardFit(wall, n + open, (onBreak ? CARD_RATIO_SCORED : CARD_RATIO) * (watching ? WATCH_CARD : 1));
  const teamOf = (id: string | null) => view.teams.find((t) => t.id === id);

  return (
    <div className="lobby-bg flex h-full flex-col gap-[2vmin] p-[3vmin]">
      <header className="flex items-center gap-[3vmin] watch:max-sm:flex-wrap">
        <div className="min-w-0 flex-1 watch:max-sm:basis-full">
          <div className="cat-text text-[2.6vmin] watch:text-[max(12px,2.6vmin)] text-white/60">
            🐷 {APP_NAME}
            {onBreak && <span className="ml-[1.6vmin] rounded-full whitespace-nowrap bg-gold px-[1.4vmin] py-[0.2vmin] text-[2.2vmin] watch:text-[max(12px,2.2vmin)] text-black ![text-shadow:none]">☕ Break · scores so far</span>}
          </div>
          <h1 className="cat-text truncate text-[5.5vmin] leading-tight text-white">{view.title}</h1>
        </div>
        {onBreak && <BreakCountdown view={view} now={now} className="text-[8vmin] leading-none" />}
        {!canJoin ? null : view.settings.hideCode ? (
          <div className="flex shrink-0 items-center gap-[2vmin] rounded-[2vmin] bg-black/35 px-[2.6vmin] py-[1.8vmin] shadow-xl ring-1 ring-white/10">
            <span className="text-[5vmin]">🤫</span>
            <div>
              <div className="cat-text text-[3vmin] text-gold">Room code hidden</div>
              <div className="text-[2.1vmin] watch:text-[max(12px,2.1vmin)] text-white/70">The host will send you the link to join.</div>
            </div>
          </div>
        ) : null}
      </header>

      <div className="flex min-h-0 flex-1 gap-[3vmin] portrait:flex-col">
      {showWayIn && (
        // The way in, as big as the screen allows: alone in the middle until someone joins,
        // then to one side so the names have room. A lobby game never moves or shrinks it.
        <div className={`flex shrink-0 flex-col items-center justify-center gap-[1.6vmin] ${alone ? "flex-1" : ""}`}>
          <div className="cat-text text-[3.4vmin] text-white">📱 Scan to join</div>
          {origin && (
            <Qr
              value={joinUrl}
              className={`${alone ? "w-[50vmin]" : "w-[38vmin]"} shrink-0 rounded-[2vmin] bg-white p-[1.6vmin] shadow-2xl transition-[width] duration-500 [&>svg]:h-auto [&>svg]:w-full`}
            />
          )}
          <div className="text-center text-[2.2vmin] watch:text-[max(12px,2.2vmin)] text-white/70">
            or go to <span className="cat-text text-[2.8vmin] text-gold">{host}/join</span> and enter
          </div>
          <div className="flex gap-[0.8vmin]" aria-label={`Room code ${view.code}`}>
            {view.code.split("").map((ch, i) => (
              <span key={i} className="money grid h-[8vmin] w-[6vmin] place-items-center rounded-[1.2vmin] bg-white text-[6.4vmin] leading-none !text-[var(--board-edge)] shadow-lg ![text-shadow:none]">
                {ch}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className={`flex min-h-0 min-w-0 flex-1 flex-col gap-[2vmin] ${alone && showWayIn ? "hidden" : ""}`}>
      {stage && round && (
        <GameFit fill min={GAME_WIDE_VMIN[round.kind]}>
          <Suspense fallback={null}>
            <MiniScreen view={view} round={round} now={now} />
          </Suspense>
        </GameFit>
      )}
      <div ref={wall} className={`grid min-h-0 min-w-0 flex-1 place-content-center overflow-hidden watch:[align-content:safe_center] watch:overflow-y-auto ${stage ? "hidden" : ""}`} style={{ gridTemplateColumns: `repeat(${fit.cols}, ${fit.w}px)`, gap: fit.gap, fontSize: Math.max(fit.w * 0.075, watching ? MIN_CARD_EM_WATCH : 0) }}>
        {list.map((p) => {
          const color = (view.settings.mode === "team" && teamOf(p.teamId)?.color) || TEAM_COLORS[p.index % TEAM_COLORS.length];
          const away = !p.bot && presence?.players[p.id] !== undefined && presence.players[p.id] !== "online";
          return (
            <div key={p.id} className="anim-pop">
              <div
                className={`anim-bob relative flex flex-col rounded-[0.7em] bg-[var(--board)] p-[0.4em] transition-opacity ${away ? "opacity-45" : ""}`}
                style={{ rotate: `${TILTS[p.index % TILTS.length]}deg`, animationDelay: `${(p.index % 7) * -0.45}s`, boxShadow: `0 0 0 0.2em ${color}, 0 0.5em 1.2em rgba(0,0,0,.45)` }}
              >
                <div className="aspect-[5/2] w-full rounded-[0.45em] bg-[var(--board-deep)] p-[0.2em] text-[1.5em]">
                  <Signature player={p} className="h-full w-full" />
                </div>
                {p.avatar && (
                  <div className="absolute -right-[0.6em] -top-[0.6em] h-[2.9em] w-[2.9em] rounded-full bg-[var(--board-deep)] p-[0.1em]" style={{ boxShadow: `0 0 0 0.15em ${color}` }}>
                    <Ink drawing={p.avatar} className="h-full w-full" />
                  </div>
                )}
                {view.vipId === p.id && (
                  <span className="absolute -left-[0.5em] -top-[0.8em] text-[1.5em] leading-none drop-shadow" title="Can start the game from their phone">
                    👑
                  </span>
                )}
                <div className="mt-[0.3em] flex h-[1.4em] items-center justify-center gap-[0.4em] text-[0.85em] font-semibold leading-none">
                  <span className="h-[0.6em] w-[0.6em] shrink-0 rounded-full" style={{ background: color }} />
                  <span className="truncate">{p.name}</span>
                  {p.bot && <span className="rounded bg-white/15 px-[0.3em] text-[0.8em] font-normal text-white/70">bot</span>}
                  {view.settings.mode === "team" && <span className="truncate font-normal text-white/60">· {teamOf(p.teamId)?.name ?? "no team yet"}</span>}
                  {away && <span className="font-normal text-white/60">· away</span>}
                </div>
                {onBreak && <div className={`money mt-[0.2em] h-[1.1em] text-center text-[1.5em] leading-none ${scoreOf(p) < 0 ? "!text-red-400" : ""}`}>{formatScore(scoreOf(p))}</div>}
              </div>
            </div>
          );
        })}
        {Array.from({ length: open }, (_, i) => (
          <div key={`open${i}`} className="flex flex-col rounded-[0.7em] border-[0.15em] border-dashed border-white/15 p-[0.4em]">
            <div className="grid aspect-[5/2] w-full place-items-center text-[0.9em] text-white/30">{i === 0 ? "Your name here" : ""}</div>
            <div className="mt-[0.3em] h-[1.19em]" />
          </div>
        ))}
      </div>
      {round && !stage && (
        <GameFit>
          <Suspense fallback={null}>
            <MiniScreen view={view} round={round} now={now} />
          </Suspense>
        </GameFit>
      )}
      </div>

      </div>

      <footer className="flex h-[7.4vmin] shrink-0 items-center justify-between gap-[3vmin] text-[2.6vmin] watch:h-[max(34px,7.4vmin)] watch:text-[max(12px,2.6vmin)] leading-tight [&>div:last-child]:line-clamp-2 [&>div:last-child]:min-w-0 [&>div:last-child]:text-right">
        <div className="shrink-0 whitespace-nowrap text-white/80">
          <span className="money text-[3.6vmin] text-gold">{n}</span> {n === 1 ? "player is" : "players are"} in
          {view.crowd.count + (presence?.spectators ?? 0) > 0 && <span className="text-white/60"> · {view.crowd.count + (presence?.spectators ?? 0)} watching</span>}
        </div>
        {onBreak ? (
          <div className="animate-pulse text-white/70">
            {view.roundComplete ? `${view.rounds[view.roundIndex]?.name ?? "The round"} is done.` : "Taking a break."} The game carries on soon.
            {mini && !round ? ` ${LOBBY_GAME_INFO[mini.kind].emoji} Start ${LOBBY_GAME_INFO[mini.kind].name} from your phone.` : ""}
          </div>
        ) : view.lobbyLocked ? (
          <div className="rounded-full bg-red-600 px-[2vmin] py-[0.6vmin] text-[2.2vmin] font-bold">ROOM LOCKED · starting soon</div>
        ) : (
          <div className="animate-pulse text-white/70">
            {n === 0 ? "Waiting for the first player…" : view.vipId ? `Draw your name to join. 👑 ${list.find((p) => p.id === view.vipId)?.name ?? "The host"} starts when everybody is in.` : `Draw your name to join. The host starts when everybody is in.${mini && !round ? ` ${LOBBY_GAME_INFO[mini.kind].emoji} Bored? Start ${LOBBY_GAME_INFO[mini.kind].name} from your phone.` : ""}`}
          </div>
        )}
      </footer>
      {view.startingAt && <StartCountdown at={view.startingAt} now={now} />}
    </div>
  );
}

/** "Starting in 3… 2… 1…" over the room screen, with a tick each second. */
function StartCountdown({ at, now }: { at: number; now: () => number }) {
  const left = useCountdown(at, now) ?? 0;
  const sec = Math.max(1, Math.ceil(left / 1000));
  useEffect(() => {
    sound().play("tick");
  }, [sec]);
  return (
    <div className="pointer-events-none fixed inset-0 z-10 grid place-items-center bg-black/55">
      <div className="text-center">
        <div className="cat-text text-[5vmin] text-white/85">Get ready! Starting in</div>
        <div key={sec} className="anim-pop money text-[34vmin] leading-none">{sec}</div>
        <div className="text-[2.6vmin] text-white/70">Last chance to join</div>
      </div>
    </div>
  );
}

/** On a watcher's phone the text of a card is no smaller than this, and the card is taller for it. */
const MIN_CARD_EM_WATCH = 12;
const WATCH_CARD = 0.8;

/** Width / height of one name card, including its label (kept a little generous so tilted cards never clip). */
const CARD_RATIO = 1.62;
/** The same card with a score line under the name (during a break). */
const CARD_RATIO_SCORED = 1.3;

/**
 * Pick the column count and card width that make `count` cards as large as
 * possible inside the element, so 3 players and 300 players both fill the wall.
 */
function useCardFit(ref: React.RefObject<HTMLDivElement | null>, count: number, ratio = CARD_RATIO) {
  const [fit, setFit] = useState({ cols: 3, w: 200, gap: 16 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const W = el.clientWidth;
      const H = el.clientHeight;
      if (!W || !H) return;
      const total = Math.max(1, count);
      let best = { cols: 1, w: 0, gap: 8 };
      for (let cols = 1; cols <= total; cols++) {
        const rows = Math.ceil(total / cols);
        // The gap scales with the card, so solve for the width that fits both ways (gap = 9% of width).
        const byW = W / (cols + (cols + 1) * 0.09);
        const byH = (H / (rows + (rows + 1) * 0.09 * ratio)) * ratio;
        const w = Math.min(byW, byH, Math.min(W, H) * 0.62);
        if (w > best.w) best = { cols, w, gap: w * 0.09 };
      }
      setFit((f) => (f.cols === best.cols && Math.abs(f.w - best.w) < 0.5 ? f : { cols: best.cols, w: Math.floor(best.w), gap: Math.floor(best.gap) }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, count, ratio]);
  return fit;
}

/** The narrowest a lobby game is drawn, in vmin. In less room than this it is drawn this wide and shrunk. */
const GAME_MIN_VMIN = 100;
/** Games with a drawing next to a list need more: the drawing alone is 85 wide. */
const GAME_WIDE_VMIN: Partial<Record<MiniView["kind"], number>> = { doodle: 132, chain: 132 };

/**
 * A lobby game in the room beside the way in. The game takes the room that is left and shrinks
 * to it, so the QR code keeps its place and its size whatever is being played.
 * `fill`: the game has the whole of that room and sits in the middle of it. Otherwise it sits
 * under the player cards and takes at most `share` of the height they have together.
 */
function GameFit({ fill = false, share = 0.62, min = GAME_MIN_VMIN, children }: { fill?: boolean; share?: number; min?: number; children: React.ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0, scale: 1 });
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    const parent = o?.parentElement;
    if (!o || !i || !parent) return;
    const measure = () => {
      const vmin = Math.min(window.innerWidth, window.innerHeight) / 100;
      const room = o.clientWidth;
      if (!room) return;
      const width = Math.max(room, min * vmin);
      const height = i.offsetHeight;
      const tall = fill ? o.clientHeight : parent.clientHeight * share;
      const scale = Math.min(1, room / width, height > 0 && tall > 0 ? tall / height : 1);
      setBox((b) => (b.width === width && b.height === height && Math.abs(b.scale - scale) < 0.005 ? b : { width, height, scale }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(o);
    ro.observe(i);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [fill, share, min]);
  return (
    <div ref={outer} className={`relative min-w-0 overflow-hidden ${fill ? "min-h-0 flex-1" : "w-full shrink-0"}`} style={fill ? undefined : { height: box.height * box.scale }}>
      <div
        ref={inner}
        className="absolute left-1/2"
        style={{ width: box.width || "100%", top: fill ? "50%" : 0, transform: `translate(-50%, ${fill ? "-50%" : "0"}) scale(${box.scale})`, transformOrigin: fill ? "center" : "top center" }}
      >
        {children}
      </div>
    </div>
  );
}

// The lobby games and the winner's confetti are not part of what the screen needs to start:
// they are fetched once the page is up (the games) or when they are first wanted (the confetti).
const loadMiniScreen = () => import("@/components/minigames/MiniScreen").then((m) => ({ default: m.MiniScreen }));
const MiniScreen = lazy(loadMiniScreen);
