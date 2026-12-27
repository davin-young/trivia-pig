"use client";

// The board of categories and clue values, filled in cell by cell at the start of a round.

import { Fragment, useContext, useEffect, useMemo } from "react";
import type { GameView } from "@/engine/views";
import { contestants, formatScore, longestWord } from "@/components/game";
import { WatchingContext } from "./extras";

/**
 * How big a category title is set: smaller for a long one, and never so big that its longest
 * word is wider than the box (cqw: a hundredth of the box's width).
 */
function titleSize(name: string, cols: number): string {
  const long = name.length > 36 ? 0.72 : name.length > 24 ? 0.85 : 1;
  return `min(${(Math.min(3.6, 22 / Math.max(cols, 3)) * long).toFixed(2)}vmin, ${Math.round(170 / longestWord(name))}cqw)`;
}

/** Rounds whose board this page has already filled in, cell by cell. */
const boardsFilled = new Set<string>();

export function BoardGrid({ view }: { view: GameView }) {
  const board = view.board;
  // The cells flip in one after another when a round's board first comes up, over more than a
  // second. Coming back from a clue the board is simply there: the host is waiting to pick.
  const round = `${view.code}:${view.roundIndex}`;
  const untouched = !board?.categories.some((cat) => cat.clues.some((cell) => cell?.used));
  const fill = useMemo(() => untouched && !boardsFilled.has(round), [round]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    boardsFilled.add(round);
  }, [round]);
  const watching = useContext(WatchingContext);
  if (!board) return null;
  const picker = contestants(view).find((c) => c.id === view.controlId);
  const cols = board.categories.length;
  const rows = board.values.length;
  return (
    <div className="flex h-full flex-col p-[1vmin]">
      {/* Whose pick it is, in words that can be read from the back of the room. */}
      <div className="grid h-[5.4vmin] watch:h-[max(24px,5.4vmin)] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-[2vmin] px-[1vmin] pb-[0.8vmin]">
        <div className={`truncate text-[2.4vmin] watch:text-[max(11px,2.4vmin)] text-white/70 uppercase tracking-widest ${picker ? "" : "col-span-3 text-center"}`}>{view.rounds[view.roundIndex]?.name}</div>
        {picker && (
          <div key={picker.id} className="anim-pop cat-text max-w-[64vw] truncate text-[4vmin] leading-tight text-gold">
            👉 {picker.name} picks
          </div>
        )}
      </div>
      <div
        key={view.roundIndex}
        className="grid min-h-0 flex-1 gap-[0.6vmin] bg-black p-[0.6vmin]"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `1.25fr repeat(${rows}, minmax(0, 1fr))` }}
      >
        {board.categories.map((cat, ci) => (
          <div key={cat.id} className={`board-cell @container grid place-items-center overflow-hidden px-[0.8vmin] text-center ${fill ? "anim-fill" : ""}`} style={fill ? { animationDelay: `${ci * 60}ms` } : undefined}>
            <span className="cat-text max-w-full watch:hyphens-auto watch:[overflow-wrap:anywhere]" style={{ fontSize: watching ? `max(10px, ${titleSize(cat.name, cols)})` : titleSize(cat.name, cols) }}>{cat.name}</span>
          </div>
        ))}
        {Array.from({ length: rows }).flatMap((_, ri) =>
          board.categories.map((cat, ci) => {
            const cell = cat.clues[ri];
            const show = cell && cell.playable && !cell.used;
            return (
              <div key={`${cat.id}-${ri}`} className={`board-cell grid place-items-center ${fill ? "anim-fill" : ""}`} style={fill ? { animationDelay: `${200 + ((ri * cols + ci) * 37) % 900}ms` } : undefined}>
                {show && <span className="money" style={{ fontSize: `${Math.min(7, 40 / Math.max(cols, 4))}vmin` }}>${cell.value}</span>}
              </div>
            );
          }),
        )}
      </div>
    </div>
  );
}

/** Every clue of the round is played: who leads, and what comes next, in place of an empty board. */
export function RoundDone({ view }: { view: GameView }) {
  const top = [...contestants(view)].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0)).slice(0, 3);
  const next = view.rounds[view.roundIndex + 1]?.name ?? (view.hasFinal ? "the Final" : null);
  return (
    <div className="board-cell flex h-full flex-col items-center justify-center gap-[4vmin] p-[4vmin] text-center">
      <div className="anim-clue cat-text max-w-full text-[9vmin] leading-tight text-gold">{view.rounds[view.roundIndex]?.name ?? "Round"} complete</div>
      <div className="grid max-w-full grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-[3vmin] gap-y-[1.6vmin] text-left text-[5.4vmin] leading-tight">
        {top.map((c, i) => (
          <Fragment key={c.id}>
            <span className="cat-text text-white/60">{i + 1}</span>
            <span className="cat-text truncate" style={{ color: c.color }}>{c.name}</span>
            <span className={`money text-right ${(view.scores[c.id] ?? 0) < 0 ? "!text-red-400" : ""}`}>{formatScore(view.scores[c.id] ?? 0)}</span>
          </Fragment>
        ))}
      </div>
      {next && <div className="cat-text text-[4.4vmin] text-white/85">Next: {next}</div>}
    </div>
  );
}
