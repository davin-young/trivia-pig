"use client";

// The Final round: wagers, the clue, the wall of answers and the standings as they are revealed.

import { useEffect, useRef, useState } from "react";
import { sound } from "@/client/sound";
import type { GameView } from "@/engine/views";
import type { PresenceView } from "@/shared/protocol";
import { Ink } from "@/components/Ink";
import { MediaView, contestantName, contestants, formatDelta, formatScore, useAnimatedNumber, useDelta } from "@/components/game";
import { FitBox, clueSize, SubmittedRow } from "./Clue";
import { PodiumRow } from "./Podiums";
import { TimerRow, useWatchPortrait } from "./extras";

export function FinalScreen({ view, now, presence }: { view: GameView; now: () => number; presence: PresenceView | null }) {
  const f = view.final!;
  const current = f.current;
  const cur = current ? contestants(view).find((c) => c.id === current) : null;
  const r = current ? f.revealed[current] : null;
  const isLast = !!cur && f.order.length > 1 && f.order[f.order.length - 1] === cur.id;
  const suspense = useSuspense(f.stage === "reveal" && isLast ? cur!.id : null);
  return (
    <div className="flex h-full flex-col">
      <div className="board-cell relative flex min-h-0 flex-1 flex-col items-center gap-[1.5vmin] p-[3vmin] text-center">
        <div className="cat-text shrink-0 text-[3vmin] tracking-widest text-gold">Final Jeopardy!</div>
        <FitBox>
        {f.stage === "category" && (
          <div className="anim-clue">
            <div className="cat-text text-[9vmin]">{f.category}</div>
            <div className="mt-[3vmin] text-[3vmin] watch:text-[max(12px,3vmin)] text-white/75">Enter your wager on your phone</div>
            {/* Someone with nothing to bet is not being waited for. */}
            <SubmittedRow view={view} flags={Object.fromEntries(f.eligible.map((id) => [id, f.hasWager[id] || !f.waitingOn.includes(id)]))} label="wagered" />
          </div>
        )}
        {(f.stage === "clue" || f.stage === "writing") && (
          <>
            <div className="cat-text text-[3.5vmin] text-white/70">{f.category}</div>
            {f.media && <MediaView media={f.media} autoPlay className="max-h-[30vh] rounded-[1vmin] watch:max-lg:landscape:max-h-[22vh]" />}
            <div className="clue-text anim-clue max-w-[90vw]" style={{ fontSize: clueSize(f.text ?? "", !!f.media) }}>{f.text}</div>
            {f.stage === "writing" && view.timer && <TimerRow timer={view.timer} now={now} className="w-[70%]" />}
            <SubmittedRow view={view} flags={f.hasAnswer} label="answered" />
          </>
        )}
        {f.stage === "closed" && (
          <div className="anim-pop">
            <div className="cat-text text-[8vmin]">Pencils down!</div>
            <div className="mt-[2vmin] text-[3vmin] text-white/70">Let&apos;s see the answers…</div>
          </div>
        )}
        {(f.stage === "reveal" || f.stage === "done") && f.wall && <FinalWall view={view} />}
        {(f.stage === "reveal" || f.stage === "done") && !f.wall && cur && r && (
          <div key={cur.id} className="anim-pop flex w-full flex-col items-center gap-[2vmin]">
            {isLast && <div className="cat-text text-[2.6vmin] tracking-widest text-white/70">And finally…</div>}
            <div className="cat-text text-[5vmin]" style={{ color: cur.color }}>{cur.name}</div>
            <div className="relative aspect-[16/9] w-[min(70vw,56vh)] rounded-[1.5vmin] bg-[var(--board-deep)] p-[1vmin] shadow-2xl">
              {suspense ? (
                <div className="anim-suspense grid h-full place-items-center text-[14vmin]" aria-label="Drumroll">🥁</div>
              ) : f.answers[cur.id] ? (
                <Ink drawing={f.answers[cur.id]} className="anim-card-flip h-full w-full" />
              ) : (
                <div className="anim-card-flip clue-text grid h-full place-items-center text-[6vmin]">{f.typed[cur.id] || "(no answer)"}</div>
              )}
              {!suspense && r.judged !== null && (
                <div className={`absolute right-[-2vmin] top-[-2vmin] grid h-[10vmin] w-[10vmin] place-items-center rounded-full text-[6vmin] font-black shadow-xl anim-pop ${r.judged ? "bg-green-500" : "bg-red-500"}`}>
                  {r.judged ? "✓" : "✗"}
                </div>
              )}
            </div>
            {/* Drawn and typed: show what they typed as well. */}
            {f.answers[cur.id] && f.typed[cur.id] && <div className="clue-text max-w-[80vw] text-[4.4vmin] leading-tight">“{f.typed[cur.id]}”</div>}
            <div className="flex items-center gap-[4vmin] text-[4vmin]">
              <span className="text-white/60">Wager:</span>
              <span key={r.wager ? "shown" : "hidden"} className={`money ${r.wager ? "anim-pop" : ""}`}>{r.wager ? `$${(f.wagers[cur.id] ?? 0).toLocaleString()}` : "???"}</span>
              <span className="text-white/60">Score:</span>
              <CountingScore score={view.scores[cur.id] ?? 0} />
            </div>
            <FinalStandings view={view} highlight={cur.id} />
          </div>
        )}
        {(f.answer || f.answerMedia) && (f.stage === "done" || f.stage === "reveal" || f.stage === "closed") && (
          <div className="anim-pop flex max-w-[92vw] items-center gap-[2.5vmin] rounded-[1vmin] bg-black/35 px-[3vmin] py-[1vmin] text-[3.4vmin] watch:text-[max(13px,3.4vmin)]">
            {/* Smaller while the answers are gone through: those are what the room is looking at. */}
            {f.answerMedia && <MediaView media={f.answerMedia} autoPlay className={`shrink-0 rounded-[1vmin] ${f.stage === "closed" ? "max-h-[40vh] max-w-[50vw]" : "max-h-[17vh] max-w-[30vw]"}`} />}
            <div>
              Correct response{f.answer ? ": " : ""}
              {f.answer && <span className="clue-text text-gold">{f.answer}</span>}
            </div>
          </div>
        )}
        </FitBox>
      </div>
      <PodiumRow view={view} list={contestants(view)} presence={presence} />
    </div>
  );
}

/** Every Final answer at once: a card each, marked as the host rules, with the wager once it is revealed. */
function FinalWall({ view }: { view: GameView }) {
  const f = view.final!;
  const all = contestants(view);
  const shown = f.order.filter((id) => f.revealed[id]?.answer);
  const n = shown.length;
  const tall = useWatchPortrait();
  // More to a row and smaller cards as the room grows; whatever is left over is taken up by the fit box.
  const cols = tall ? Math.min(2, n) : n <= 3 ? Math.max(1, n) : n <= 8 ? 4 : n <= 10 ? 5 : n <= 18 ? 6 : n <= 28 ? 7 : 8;
  const widest = n <= 2 ? 50 : n <= 3 || tall ? 44 : 34;
  const gap = 1.5;
  const width = `min(${widest}vmin, calc((92vw - ${(cols - 1) * gap}vmin) / ${cols}))`;
  return (
    <div className="flex w-full flex-wrap justify-center" style={{ gap: `${gap}vmin` }}>
      {shown.map((id, i) => {
        const c = all.find((x) => x.id === id);
        const r = f.revealed[id];
        const wager = f.wagers[id] ?? 0;
        return (
          <div
            key={id}
            className={`@container anim-pop relative flex flex-col rounded-[1.2vmin] bg-[var(--board-deep)] p-[0.6vmin] text-left shadow-xl ring-[0.35vmin] transition ${r.judged === true ? "ring-green-500" : r.judged === false ? "ring-red-500" : "ring-white/15"}`}
            style={{ width, animationDelay: `${Math.min(i * 50, 900)}ms` }}
          >
            <div className="relative aspect-[16/9] w-full rounded-[0.8vmin] bg-black/25">
              {/* Drawn and typed: the drawing gives up a strip along the bottom for the typed words. */}
              {f.answers[id] ? <Ink drawing={f.answers[id]} className={`w-full ${f.typed[id] ? "h-[81%]" : "h-full"}`} /> : <div className="clue-text grid h-full place-items-center px-[3cqw] text-center text-[9cqw] leading-tight">{f.typed[id] || "(no answer)"}</div>}
              {f.answers[id] && f.typed[id] && <div className="clue-text absolute inset-x-0 bottom-0 grid h-[19%] place-items-center rounded-b-[0.8vmin] bg-black/55 px-[2cqw] text-center text-[7cqw] leading-none"><span className="max-w-full truncate">{f.typed[id]}</span></div>}
              {r.judged !== null && (
                <div className={`anim-pop absolute -right-[1vmin] -top-[1vmin] grid h-[18cqw] max-h-[5vmin] w-[18cqw] max-w-[5vmin] place-items-center rounded-full text-[min(3vmin,11cqw)] font-black shadow-xl ${r.judged ? "bg-green-500" : "bg-red-500"}`}>{r.judged ? "✓" : "✗"}</div>
              )}
            </div>
            <div className="mt-[0.4vmin] flex items-baseline gap-[0.8vmin] px-[0.4vmin] text-[min(2.1vmin,9cqw)] watch:text-[max(12px,min(2.1vmin,9cqw))]">
              <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: c?.color }}>{c?.name ?? contestantName(view, id)}</span>
              {r.wager ? (
                <span key="shown" className={`money anim-pop shrink-0 ${r.judged ? "!text-green-400" : "!text-red-400"}`}>{formatDelta(r.judged ? wager : -wager)}</span>
              ) : (
                <span className="shrink-0 text-white/55">wager ?</span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Hold the last Final answer face-down for a drumroll before it flips over. */
function useSuspense(id: string | null): boolean {
  const [held, setHeld] = useState<string | null>(null);
  const done = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!id || done.current.has(id)) return;
    done.current.add(id);
    setHeld(id);
    sound().play("drumroll");
    const t = setTimeout(() => setHeld(null), 2600);
    return () => clearTimeout(t);
  }, [id]);
  return !!id && held === id;
}

/** The score counts up or down to its new value, with the change flashed beside it. */
function CountingScore({ score }: { score: number }) {
  const shown = useAnimatedNumber(score, 1400);
  const delta = useDelta(score);
  return (
    <span className="relative inline-flex items-baseline gap-[1.5vmin]">
      <span className={`money ${shown < 0 ? "!text-red-400" : ""}`}>{formatScore(shown)}</span>
      {delta && (
        <span key={delta.key} className={`anim-pop font-sans text-[3vmin] font-black ${delta.amount > 0 ? "text-green-400" : "text-red-400"}`}>
          {formatDelta(delta.amount)}
        </span>
      )}
    </span>
  );
}

/** The leaders this shows under an answer, besides whoever it belongs to. */
const LEADERS = 4;

/**
 * The standings as a bar race: bars slide to their new length as each wager lands. Only the
 * leaders and the contestant whose answer is up, with their place: a line for everybody would
 * push the answer itself off the screen in a big room.
 */
function FinalStandings({ view, highlight }: { view: GameView; highlight: string }) {
  const f = view.final!;
  const ids = f.order.length ? f.order : f.eligible;
  if (ids.length < 2) return null;
  const max = Math.max(1, ...ids.map((id) => Math.abs(view.scores[id] ?? 0)));
  const rows = [...ids]
    .sort((a, b) => (view.scores[b] ?? 0) - (view.scores[a] ?? 0))
    .map((id, i) => ({ id, place: i + 1 }))
    .filter((r) => r.place <= LEADERS || r.id === highlight);
  return (
    <div className="flex w-[min(86vw,120vh)] flex-col gap-[0.7vmin]" aria-label="Final standings">
      {rows.map(({ id, place }) => {
        const score = view.scores[id] ?? 0;
        const color = contestants(view).find((c) => c.id === id)?.color ?? "var(--gold)";
        return (
          <div key={id} className={`flex items-center gap-[1.2vmin] text-[2.8vmin] watch:text-[max(12px,2.8vmin)] leading-tight ${id === highlight ? "font-bold" : "opacity-80"}`}>
            <span className="w-[4.5vmin] shrink-0 text-right text-white/60 tabular-nums">{place}</span>
            <span className="w-[32vmin] shrink-0 truncate text-left">{contestantName(view, id)}</span>
            <div className="h-[2.4vmin] flex-1 overflow-hidden rounded-full bg-black/35">
              <div
                className="h-full rounded-full transition-[width] duration-[1400ms] ease-out"
                style={{ width: `${(Math.max(0, score) / max) * 100}%`, background: score < 0 ? "#f87171" : color }}
              />
            </div>
            <span className={`money w-[15vmin] shrink-0 text-left tabular-nums ${score < 0 ? "!text-red-400" : ""}`}>{formatScore(score)}</span>
          </div>
        );
      })}
    </div>
  );
}
