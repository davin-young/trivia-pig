"use client";

// The board of categories and clue values, filled in cell by cell at the start of a round.

import { useEffect, useMemo } from "react";
import type { GameView } from "@/engine/views";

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
  if (!board) return null;
  const cols = board.categories.length;
  const rows = board.values.length;
  return (
    <div className="h-full p-[1vmin]">
      <div className="mb-[0.8vmin] text-center text-[2.2vmin] text-white/60 uppercase tracking-widest">{view.rounds[view.roundIndex]?.name}</div>
      <div
        key={view.roundIndex}
        className="grid h-[calc(100%-3.5vmin)] gap-[0.6vmin] bg-black p-[0.6vmin]"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `1.25fr repeat(${rows}, minmax(0, 1fr))` }}
      >
        {board.categories.map((cat, ci) => (
          <div key={cat.id} className={`board-cell grid place-items-center overflow-hidden px-[0.8vmin] text-center ${fill ? "anim-fill" : ""}`} style={fill ? { animationDelay: `${ci * 60}ms` } : undefined}>
            <span className="cat-text" style={{ fontSize: `${Math.min(3.6, 22 / Math.max(cols, 3))}vmin` }}>{cat.name}</span>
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
