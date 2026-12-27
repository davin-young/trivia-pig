"use client";

// One clue on the big screen: its text sized to fit, the buzz lights and times,
// and the all-play panel. Final and the winner screen borrow the sizing helpers.

import { useContext, useLayoutEffect, useRef, useState } from "react";
import { useTick } from "@/client/useGame";
import { readingTimeMs } from "@/engine/reading";
import { buzzTimes } from "@/client/buzzTimes";
import type { GameView } from "@/engine/views";
import { Ink } from "@/components/Ink";
import { MediaView, contestantName, contestants, formatDelta, playerName } from "@/components/game";
import { TimerRow, WatchingContext } from "./extras";

export function ClueScreen({ view, now }: { view: GameView; now: () => number }) {
  const c = view.clue!;
  const ddPending = c.dailyDouble && c.dailyDouble.wager === null;
  const revealed = c.stage === "revealed";
  // The answer's picture takes the place of the clue's: together they leave no room for the words.
  const picture = revealed && c.answerMedia ? c.answerMedia : c.media;
  // A clue with buzzers keeps the same room under it from the start, so that nothing moves when
  // somebody buzzes in: the clue is being read just then.
  const race = !c.dailyDouble && !c.allPlay && !revealed;
  return (
    <div key={c.id} className="board-cell anim-clue relative flex h-full flex-col items-center gap-[1.5vmin] px-[5vmin] py-[2vmin] text-center">
      {!c.dailyDouble && !c.allPlay && <BuzzLights clue={c} now={now} />}
      <div className="cat-text w-full shrink-0 truncate text-left text-[3vmin] watch:text-[max(13px,3vmin)] text-white/75">
        {c.practice ? "Practice buzz · no points" : <>{c.category} · <span className="text-gold">${c.dailyDouble?.wager ?? c.value}</span></>}
      </div>
      {ddPending ? (
        <div className="flex min-h-0 flex-1 items-center">
          <div className="anim-dd">
            <div className="cat-text text-[13vmin] leading-none text-gold">Daily Double!</div>
            <div className="mt-[3vmin] text-[3.5vmin] text-white/80">{contestantName(view, c.dailyDouble!.contestantId)} — make your wager</div>
          </div>
        </div>
      ) : (
        <FitBox>
          {c.dailyDouble && !revealed && <div className="cat-text text-[3.4vmin] text-gold">Daily Double · {contestantName(view, c.dailyDouble.contestantId)} wagered ${c.dailyDouble.wager}</div>}
          {picture && <MediaView key={picture.url} media={picture} autoPlay className="max-h-[42vh] max-w-[85vw] rounded-[1vmin] watch:max-lg:landscape:max-h-[26vh]" />}
          <div className="clue-text max-w-[90vw]" style={{ fontSize: clueSize(c.text ?? "", !!picture, c.allPlay?.stage === "judging" ? 0.6 : 1) }}>{c.text}</div>
          {c.allPlay && <AllPlayPanel view={view} />}
          {revealed && (
            <div className="anim-pop rounded-[1.5vmin] bg-black/35 px-[4vmin] py-[2vmin]">
              <div className="clue-text text-[5vmin] text-gold">{c.answer}</div>
              {c.result && (
                <div className={`cat-text mt-[1.4vmin] text-[4.4vmin] ${c.result.correct ? "text-green-400" : "text-red-400"}`}>
                  {c.result.correct ? "✓" : "✗"} {contestantName(view, c.result.contestantId)} {formatDelta(c.result.correct ? c.result.points : -c.result.points)}
                </div>
              )}
              {c.nobody && <div className="mt-[1vmin] text-[2.8vmin] watch:text-[max(12px,2.8vmin)] text-white/75">Nobody got it</div>}
            </div>
          )}
        </FitBox>
      )}
      <div className={`flex w-full shrink-0 flex-col items-center justify-end gap-[1.2vmin] ${race ? "h-[22vmin] watch:max-sm:h-34" : ""}`}>
        {c.stage === "open" && !c.allPlay && (c.steal ? (
          <div key="steal" className="anim-open rounded-full bg-orange-500 px-[3vmin] py-[0.8vmin] text-[3.8vmin] font-black text-black">STEAL! Anyone else can buzz</div>
        ) : (
          <div className="anim-open rounded-full bg-green-600/90 px-[2.8vmin] py-[0.6vmin] text-[3.2vmin] font-bold">BUZZERS OPEN</div>
        ))}
        {c.stage === "answering" && <Answering view={view} />}
        {race && <BuzzTimes view={view} />}
        {view.timer && <TimerRow timer={view.timer} now={now} className="w-full" />}
      </div>
    </div>
  );
}

/** Who has to answer now: the biggest thing on the screen while they do. In a team game, with their team. */
function Answering({ view }: { view: GameView }) {
  const p = view.players.find((x) => x.id === view.clue?.answering);
  if (!p) return null;
  const team = view.settings.mode === "team" ? view.teams.find((t) => t.id === p.teamId)?.name : undefined;
  const letters = p.name.length + (team ? team.length + 3 : 0);
  return (
    // As big as fits on one line: capitals of this lettering are about half as wide as they are tall.
    <div key={p.id} className="anim-name-in cat-text max-w-full truncate rounded-[1.2vmin] bg-gold px-[3vmin] py-[0.4vmin] text-black ![text-shadow:none]" style={{ fontSize: `min(8vmin, ${Math.round(160 / Math.max(letters, 8))}vw)` }}>
      {p.name}
      {team && <span className="opacity-70"> · {team}</span>}
    </div>
  );
}

/** Buzz times shown on the big screen. The host's screen has the whole list. */
const TIMES_SHOWN = 4;

/**
 * The first few who buzzed on this clue, fastest first, with how many milliseconds after the
 * buzzers opened they pressed (latency-corrected, the same times the server judged by).
 */
function BuzzTimes({ view }: { view: GameView }) {
  const c = view.clue!;
  if (c.openedAt === null || !c.buzzes.length) return null;
  const ranked = buzzTimes(c);
  return (
    // One row: on a squarer screen it is the long names that are cut short.
    <div className="flex max-w-full justify-center gap-[1vmin] text-[2.6vmin] watch:max-sm:flex-wrap watch:text-[max(12px,2.6vmin)] whitespace-nowrap" aria-label="Buzz times">
      {ranked.slice(0, TIMES_SHOWN).map((b, i) => (
        <span
          key={b.playerId}
          className={`anim-chip flex ${playerName(view, b.playerId).length > 8 ? "min-w-0" : "shrink-0"} items-baseline gap-[0.8vmin] rounded-full px-[1.6vmin] py-[0.3vmin] ${i === 0 ? "bg-gold font-bold text-black" : "bg-black/50 text-white"}`}
          style={{ animationDelay: `${i * 40}ms` }}
        >
          <span>{i === 0 ? "⚡" : `${i + 1}.`}</span>
          <span className="max-w-[24vmin] truncate">{playerName(view, b.playerId)}</span>
          <span className="tabular-nums">{b.ms} ms</span>
        </span>
      ))}
      {ranked.length > TIMES_SHOWN && <span className="shrink-0 self-center px-[0.6vmin] text-white/80">+{ranked.length - TIMES_SHOWN} more</span>}
    </div>
  );
}

/**
 * Shrinks its content when it is taller than the space it has, so a long Final clue, a big
 * picture or a long answer never runs off a TV. Should it be too tall even at a quarter of its
 * size, it is the end that is cut off: the top says whose answer or which clue this is.
 */
/** The smallest FitBox draws its content. */
const MIN_FIT = 0.25;

/**
 * The same on somebody's own device (the watch link): never so small that the lesser text, 2.8 vmin,
 * comes under 12 px. On a phone that is hardly smaller at all, and what does not fit can be scrolled to.
 */
function minFitWatching(): number {
  const vmin = Math.min(window.innerWidth, window.innerHeight) / 100;
  return Math.min(0.85, Math.max(MIN_FIT, 12 / (2.8 * vmin)));
}

export function FitBox({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const watching = useContext(WatchingContext);
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ scale: 1, height: 0, over: false });
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const measure = () => {
      const height = i.offsetHeight;
      const room = o.clientHeight;
      const scale = height > room && height > 0 ? Math.max(watching ? minFitWatching() : MIN_FIT, room / height) : 1;
      const over = height * scale > room + 1;
      setFit((f) => (Math.abs(f.scale - scale) < 0.005 && f.height === height && f.over === over ? f : { scale, height, over }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(o);
    ro.observe(i);
    return () => ro.disconnect();
  }, [watching]);
  return (
    <div ref={outer} className={`flex min-h-0 w-full flex-1 flex-col items-center overflow-hidden watch:overflow-y-auto ${fit.over ? "justify-start" : "justify-center"} ${className}`}>
      <div
        ref={inner}
        // The small padding keeps the outline of what is at the very top or bottom from being cut off.
        className="flex w-full shrink-0 flex-col items-center gap-[2.5vmin] py-[0.8vmin]"
        // The negative margin hands back the space the shrink freed, so centering still works.
        style={fit.scale < 1 ? { transform: `scale(${fit.scale})`, transformOrigin: "top center", marginBottom: -fit.height * (1 - fit.scale) } : undefined}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Light bars down both edges of the clue, like the lights around a studio board:
 * they fill while the clue is being read (when buzzers open automatically),
 * turn solid green the instant buzzers open, and gold while someone answers.
 */
function BuzzLights({ clue, now }: { clue: NonNullable<GameView["clue"]>; now: () => number }) {
  const counting = clue.stage === "reading" && !!clue.autoUnlockAt;
  useTick(80, counting);
  const SEGMENTS = 9;
  let lit = 0;
  let tone = "bg-white/10";
  if (clue.stage === "open") {
    lit = SEGMENTS;
    tone = "bg-green-400 shadow-[0_0_2.5vmin_0.6vmin_rgba(74,222,128,0.85)]";
  } else if (clue.stage === "answering") {
    lit = SEGMENTS;
    tone = "bg-[var(--gold)] shadow-[0_0_2vmin_0.4vmin_rgba(255,207,63,0.7)]";
  } else if (counting) {
    const total = readingTimeMs(clue.text ?? "");
    const frac = 1 - Math.min(1, Math.max(0, (clue.autoUnlockAt! - now()) / total));
    lit = Math.floor(frac * SEGMENTS);
    tone = "bg-white/80 shadow-[0_0_1.2vmin_0.2vmin_rgba(255,255,255,0.5)]";
  }
  if (clue.stage === "revealed") return null;
  const bar = (side: string) => (
    <div className={`absolute inset-y-[2vmin] ${side} flex w-[1.6vmin] flex-col-reverse gap-[0.8vmin]`} aria-hidden>
      {Array.from({ length: SEGMENTS }, (_, i) => (
        <div key={i} className={`flex-1 rounded-full transition-colors duration-100 ${i < lit ? tone : "bg-white/10"}`} />
      ))}
    </div>
  );
  return (
    <>
      {bar("left-[1.2vmin]")}
      {bar("right-[1.2vmin]")}
    </>
  );
}

/** All-play clue: who has answered while writing, then each answer as the host rules on it. */
function AllPlayPanel({ view }: { view: GameView }) {
  const c = view.clue!;
  const ap = c.allPlay!;
  const list = contestants(view);
  if (ap.stage === "writing" && c.stage !== "revealed") {
    return (
      <div>
        <div className="cat-text text-[3.4vmin] text-gold">Everybody plays! Write your answer on your phone</div>
        <SubmittedRow view={view} flags={Object.fromEntries(list.map((x) => [x.id, !!ap.hasAnswer[x.id]]))} label="answered" />
      </div>
    );
  }
  const answered = list.filter((x) => ap.hasAnswer[x.id]);
  if (!answered.length) return <div className="text-[3vmin] text-white/70">Nobody wrote an answer</div>;
  const w = answered.length <= 3 ? 26 : answered.length <= 6 ? 20 : 15;
  return (
    <div className="flex max-w-[94vw] flex-wrap justify-center gap-[1.6vmin]">
      {answered.map((x) => {
        const judged = ap.judged[x.id];
        const shown = !!ap.answers[x.id] || ap.typed[x.id] !== undefined;
        return (
          <div key={x.id} className="relative flex flex-col items-center watch:min-w-[84px]" style={{ width: `${w}vmin` }}>
            <div
              className={`relative aspect-[16/9] w-full rounded-[1vmin] bg-[var(--board-deep)] p-[0.6vmin] shadow-xl ring-[0.4vmin] ${
                judged === true ? "ring-green-400" : judged === false ? "ring-red-500/80" : "ring-white/15"
              }`}
            >
              {!shown ? (
                <div className="grid h-full place-items-center text-[4vmin] text-white/40">?</div>
              ) : ap.answers[x.id] ? (
                // Drawn and typed: the drawing gives up a strip along the bottom for the typed words.
                <>
                  <Ink drawing={ap.answers[x.id]} className={`w-full ${ap.typed[x.id] ? "h-[78%]" : "h-full"}`} />
                  {ap.typed[x.id] && (
                    <div className="clue-text absolute inset-x-0 bottom-0 grid h-[22%] place-items-center rounded-b-[1vmin] bg-black/55 px-[0.6vmin] text-center text-[1.9vmin] leading-none">
                      <span className="max-w-full truncate">{ap.typed[x.id]}</span>
                    </div>
                  )}
                </>
              ) : (
                <div className="clue-text grid h-full place-items-center px-[0.5vmin] text-[2.2vmin] watch:text-[max(11px,2.2vmin)] leading-tight">{ap.typed[x.id] || "(blank)"}</div>
              )}
            </div>
            {judged !== undefined && (
              <div className={`anim-pop absolute right-[-1vmin] top-[-1vmin] grid h-[4.5vmin] w-[4.5vmin] place-items-center rounded-full text-[2.8vmin] font-black ${judged ? "bg-green-500" : "bg-red-500"}`}>
                {judged ? "✓" : "✗"}
              </div>
            )}
            <div className="mt-[0.5vmin] max-w-full truncate text-[2vmin] watch:text-[max(12px,2vmin)]" style={{ color: x.color }}>{x.name}{judged === true && <span className="money ml-[0.8vmin]">+{c.value}</span>}</div>
          </div>
        );
      })}
    </div>
  );
}

/** The size of a clue's text. Never too small to read on a phone (on a TV the 15px never counts). */
export function clueSize(text: string, hasMedia: boolean, share = 1): string {
  const len = text.length;
  const base = len < 60 ? 7.5 : len < 120 ? 6 : len < 200 ? 5 : 4;
  return `max(15px, ${(base * (hasMedia ? 0.7 : 1) * share).toFixed(2)}vmin)`;
}

/** Up to this many contestants each get their own marker; in a bigger room only the missing are named. */
const NAMED_MAX = 6;

/** Who is done (wagered, answered) and who the room is still waiting for. */
export function SubmittedRow({ view, flags, label }: { view: GameView; flags: Record<string, boolean>; label: string }) {
  const here = new Set(contestants(view).map((c) => c.id));
  const ids = Object.keys(flags).filter((id) => here.has(id));
  if (!ids.length) return null;
  const waiting = ids.filter((id) => !flags[id]);
  if (ids.length > NAMED_MAX) {
    return (
      <div className="mt-[1.6vmin] text-center leading-tight">
        {waiting.length === 0 ? (
          <div className="cat-text text-[4.4vmin] text-green-400">Everybody is in!</div>
        ) : (
          <div className="text-[4vmin] font-bold"><span className="money">{ids.length - waiting.length}</span> of {ids.length} {label}</div>
        )}
        {waiting.length > 0 && waiting.length <= NAMED_MAX && (
          <div className="mt-[0.8vmin] max-w-[88vw] text-[3vmin] watch:text-[max(12px,3vmin)] text-white/85">Still waiting for: {waiting.map((id) => contestantName(view, id)).join(", ")}</div>
        )}
      </div>
    );
  }
  return (
    <div className="mt-[1.6vmin] flex flex-wrap justify-center gap-[1.5vmin] text-[2.8vmin] watch:text-[max(12px,2.8vmin)]">
      {ids.map((id) => (
        <span key={id} className={`rounded-full px-[1.8vmin] py-[0.5vmin] ${flags[id] ? "bg-green-600" : "bg-white/15 text-white/80"}`}>
          {contestantName(view, id)} {flags[id] ? `✓ ${label}` : "…"}
        </span>
      ))}
    </div>
  );
}
