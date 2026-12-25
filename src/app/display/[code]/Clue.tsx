"use client";

// One clue on the big screen: its text sized to fit, the buzz lights and times,
// and the all-play panel. Final and the winner screen borrow the sizing helpers.

import { useLayoutEffect, useRef, useState } from "react";
import { useTick } from "@/client/useGame";
import { readingTimeMs } from "@/engine/reading";
import { buzzTimes } from "@/client/buzzTimes";
import type { GameView } from "@/engine/views";
import { Ink } from "@/components/Ink";
import { MediaView, TimerBar, contestantName, contestants, playerName } from "@/components/game";

export function ClueScreen({ view, now }: { view: GameView; now: () => number }) {
  const c = view.clue!;
  const ddPending = c.dailyDouble && c.dailyDouble.wager === null;
  const answering = view.players.find((p) => p.id === c.answering);
  return (
    <div key={c.id} className="board-cell anim-clue relative flex h-full flex-col items-center justify-center gap-[3vmin] p-[5vmin] text-center">
      {!c.dailyDouble && !c.allPlay && <BuzzLights clue={c} now={now} />}
      <div className="absolute left-[3vmin] top-[2vmin] cat-text text-[2.6vmin] text-white/70">
        {c.practice ? "Practice buzz · no points" : <>{c.category} · <span className="text-gold">${c.dailyDouble?.wager ?? c.value}</span></>}
      </div>
      {ddPending ? (
        <div className="anim-dd">
          <div className="cat-text text-[13vmin] leading-none text-gold">Daily Double!</div>
          <div className="mt-[3vmin] text-[3.5vmin] text-white/80">{contestantName(view, c.dailyDouble!.contestantId)} — make your wager</div>
        </div>
      ) : (
        <>
          {c.dailyDouble && <div className="cat-text text-[3vmin] text-gold">Daily Double · {contestantName(view, c.dailyDouble.contestantId)} wagered ${c.dailyDouble.wager}</div>}
          {c.media && <MediaView media={c.media} autoPlay className="max-h-[42vh] max-w-[85vw] rounded-[1vmin]" />}
          <div className="clue-text max-w-[90vw]" style={{ fontSize: `${clueSize(c.text ?? "", !!c.media) * (c.allPlay?.stage === "judging" ? 0.6 : 1)}vmin` }}>{c.text}</div>
          {c.allPlay && <AllPlayPanel view={view} />}
          {c.stage === "revealed" && (
            <div className="anim-pop mt-[1vmin] rounded-[1.5vmin] bg-black/35 px-[4vmin] py-[2vmin]">
              {c.answerMedia && <MediaView media={c.answerMedia} autoPlay className="mx-auto mb-[1.5vmin] max-h-[30vh] rounded-[1vmin]" />}
              <div className="clue-text text-[5vmin] text-gold">{c.answer}</div>
              {c.nobody && <div className="mt-[1vmin] text-[2.4vmin] text-white/70">Nobody got it</div>}
            </div>
          )}
        </>
      )}
      <div className="absolute inset-x-[10vmin] bottom-[3vmin] flex flex-col items-center gap-[1.2vmin]">
        {c.stage === "open" && !c.allPlay && (c.steal ? (
          <div key="steal" className="anim-open rounded-full bg-orange-500 px-[3vmin] py-[0.8vmin] text-[3.4vmin] font-black text-black">STEAL! Anyone else can buzz</div>
        ) : (
          <div className="anim-open rounded-full bg-green-600/90 px-[2.5vmin] py-[0.6vmin] text-[2.4vmin] font-bold">BUZZERS OPEN</div>
        ))}
        {!c.allPlay && <BuzzTimes view={view} />}
        {answering && c.stage === "answering" && (
          <div key={answering.id} className="anim-name-in cat-text text-[4.2vmin] text-gold drop-shadow-[0_0_2vmin_rgba(255,207,63,0.6)]">
            {answering.name}
          </div>
        )}
        {view.timer && <TimerBar startedAt={view.timer.startedAt} endsAt={view.timer.endsAt} now={now} className="h-[1.2vmin] w-full" />}
      </div>
    </div>
  );
}

/**
 * Everyone who buzzed on this clue, fastest first, with how many milliseconds after the
 * buzzers opened they pressed (latency-corrected, the same times the server judged by).
 */
function BuzzTimes({ view }: { view: GameView }) {
  const c = view.clue!;
  if (c.openedAt === null || !c.buzzes.length) return null;
  const ranked = buzzTimes(c);
  return (
    <div className="flex max-w-full flex-wrap justify-center gap-[1vmin] text-[2.2vmin]" aria-label="Buzz times">
      {ranked.map((b, i) => (
        <span
          key={b.playerId}
          className={`anim-chip flex items-baseline gap-[0.8vmin] rounded-full px-[1.6vmin] py-[0.4vmin] ${i === 0 ? "bg-gold font-bold text-black" : "bg-black/50 text-white"}`}
          style={{ animationDelay: `${i * 40}ms` }}
        >
          <span>{i === 0 ? "⚡" : `${i + 1}.`}</span>
          <span className="max-w-[22vmin] truncate">{playerName(view, b.playerId)}</span>
          <span className="tabular-nums">{b.ms} ms</span>
        </span>
      ))}
    </div>
  );
}

/**
 * Shrinks its content (never below half size) when it is taller than the space it has,
 * so a long Final clue, a big picture or a long answer never runs off a TV.
 */
export function FitBox({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ scale: 1, height: 0 });
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const measure = () => {
      const height = i.offsetHeight;
      const room = o.clientHeight;
      const scale = height > room && height > 0 ? Math.max(0.5, room / height) : 1;
      setFit((f) => (Math.abs(f.scale - scale) < 0.005 && f.height === height ? f : { scale, height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(o);
    ro.observe(i);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={outer} className={`flex min-h-0 w-full flex-1 flex-col items-center justify-center overflow-hidden ${className}`}>
      <div
        ref={inner}
        className="flex w-full shrink-0 flex-col items-center gap-[2.5vmin]"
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
          <div key={x.id} className="relative flex flex-col items-center" style={{ width: `${w}vmin` }}>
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
                <div className="clue-text grid h-full place-items-center px-[0.5vmin] text-[2.2vmin] leading-tight">{ap.typed[x.id] || "(blank)"}</div>
              )}
            </div>
            {judged !== undefined && (
              <div className={`anim-pop absolute right-[-1vmin] top-[-1vmin] grid h-[4.5vmin] w-[4.5vmin] place-items-center rounded-full text-[2.8vmin] font-black ${judged ? "bg-green-500" : "bg-red-500"}`}>
                {judged ? "✓" : "✗"}
              </div>
            )}
            <div className="mt-[0.5vmin] max-w-full truncate text-[2vmin]" style={{ color: x.color }}>{x.name}{judged === true && <span className="money ml-[0.8vmin]">+{c.value}</span>}</div>
          </div>
        );
      })}
    </div>
  );
}

export function clueSize(text: string, hasMedia: boolean) {
  const len = text.length;
  const base = len < 60 ? 7.5 : len < 120 ? 6 : len < 200 ? 5 : 4;
  return hasMedia ? base * 0.7 : base;
}

export function SubmittedRow({ view, flags, label }: { view: GameView; flags: Record<string, boolean>; label: string }) {
  const ids = Object.keys(flags);
  if (!ids.length) return null;
  return (
    <div className="mt-[2vmin] flex flex-wrap justify-center gap-[1.5vmin] text-[2.2vmin]">
      {ids.map((id) => (
        <span key={id} className={`rounded-full px-[1.8vmin] py-[0.5vmin] ${flags[id] ? "bg-green-600" : "bg-white/10 text-white/60"}`}>
          {contestantName(view, id)} {flags[id] ? `✓ ${label}` : "…"}
        </span>
      ))}
    </div>
  );
}
