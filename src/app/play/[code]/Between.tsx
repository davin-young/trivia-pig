"use client";

// What a phone shows when there is nothing to press: the standings and the board between clues,
// and the break card.

import { useCallback, useEffect, useState } from "react";
import { contestantName, contestants, formatScore, ordinal } from "@/components/game";
import type { GameView } from "@/engine/views";
import type { Emit } from "./shared";
import { standingOf } from "./standing";

/**
 * Between clues there is nothing to press, so show the things players ask out loud:
 * where am I, who is ahead, and whose turn is it to pick.
 */
export function BetweenClues({ view, emit }: { view: GameView; emit?: Emit }) {
  const me = view.me!;
  const ranked = [...contestants(view)].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0));
  const scoreOf = (id: string) => view.scores[id] ?? 0;
  const mine = scoreOf(me.contestantId ?? "");
  const { place, tied } = standingOf(me.contestantId, ranked.map((c) => c.id), view.scores);
  const ahead = [...ranked].reverse().find((c) => scoreOf(c.id) > mine);
  const runnerUp = ranked.find((c) => c.id !== me.contestantId);
  let standing = "";
  if (ranked.length > 1 && me.contestantId) {
    if (place === 1) standing = tied ? "Tied for the lead" : `In the lead by ${formatScore(mine - scoreOf(runnerUp?.id ?? ""))}`;
    else standing = `${tied ? "Tied for " : ""}${ordinal(place)} · ${formatScore(scoreOf(ahead!.id) - mine)} behind ${ahead!.name}`;
  }
  const myPick = !!view.controlId && view.controlId === me.contestantId;
  const [kept, keep] = usePhoneTab();
  const canPick = myPick && view.settings.autoHost && !!emit && !view.paused && !view.roundComplete;
  const pick = canPick ? (clueId: string) => void emit!("player:pick", { clueId }) : undefined;
  // On your turn to pick, the board comes up by itself, for that turn only: the tab you chose for
  // yourself is still there after it.
  const [turnTab, setTurnTab] = useState<PhoneTab>("board");
  useEffect(() => {
    if (!canPick) setTurnTab("board");
  }, [canPick]);
  const tab = canPick ? turnTab : kept;
  const setTab = canPick ? setTurnTab : keep;
  return (
    <div className="flex flex-1 flex-col gap-3">
      {view.paused ? (
        <div className="card text-center text-lg font-semibold">⏸ Paused</div>
      ) : view.roundComplete ? (
        <div className="card text-center text-lg font-semibold">Round complete! The next one is coming up.</div>
      ) : myPick ? (
        <div className="anim-pop rounded-2xl bg-gold p-4 text-center text-black">
          <div className="text-3xl">🎯</div>
          <div className="text-2xl font-black">Your pick!</div>
          {canPick && tab !== "board" ? (
            <button type="button" className="mt-2 min-h-11 rounded-xl bg-black/85 px-5 font-semibold text-white" onClick={() => setTab("board")}>Show the board</button>
          ) : (
            <div className="text-sm font-medium">{canPick ? "Tap a clue below." : "Call out a category and an amount."}</div>
          )}
        </div>
      ) : (
        <div className="card text-center text-white/70">{view.controlId ? `${contestantName(view, view.controlId)} picks the next clue.` : view.clue ? "Next clue coming up…" : "Waiting for the next clue…"}</div>
      )}
      {view.board && (
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-white/5 p-1" role="tablist" aria-label="What to show between clues">
          {(["scores", "board"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={`min-h-11 rounded-lg py-2 text-sm font-semibold ${tab === t ? "bg-gold text-black" : "text-white/70"}`} onClick={() => setTab(t)}>
              {t === "scores" ? "🏆 Scores" : "▦ Board"}
            </button>
          ))}
        </div>
      )}
      {view.board && tab === "board" ? <PhoneBoard view={view} onPick={pick} /> : (
      <>
      {standing && (
        <div className="text-center">
          <div className="text-xs uppercase tracking-wide text-white/50">Your standing</div>
          <div className="text-xl font-bold">{place === 1 ? "🥇 " : ""}{standing}</div>
        </div>
      )}
      <Standings view={view} />
      </>
      )}
    </div>
  );
}

/** The top five scores, with your own among them wherever you are. */
export function Standings({ view }: { view: GameView }) {
  const me = view.me!;
  const scoreOf = (id: string) => view.scores[id] ?? 0;
  const ranked = [...contestants(view)].sort((a, b) => scoreOf(b.id) - scoreOf(a.id));
  const top = ranked.slice(0, 5);
  const own = ranked.find((c) => c.id === me.contestantId);
  const rows = !own || top.includes(own) ? top : [...top.slice(0, 4), own];
  return (
    <>
      <ol className="flex flex-col gap-1.5">
        {rows.map((c) => {
          const isMe = c.id === me.contestantId;
          const streak = view.streaks[c.id] ?? 0;
          return (
            <li key={c.id} className={`flex items-center gap-3 rounded-xl px-3 py-2 ${isMe ? "bg-gold/15 ring-1 ring-gold" : "bg-white/5"}`}>
              <span className="w-6 text-center font-bold text-white/60">{1 + ranked.filter((x) => scoreOf(x.id) > scoreOf(c.id)).length}</span>
              <span className="min-w-0 flex-1 truncate font-semibold" style={c.color ? { color: c.color } : undefined}>
                {c.name}
                {isMe && <span className="ml-1.5 text-xs font-normal text-white/60">you</span>}
              </span>
              {streak >= 3 && <span className="text-sm">🔥{streak}</span>}
              <span className={`money text-lg tabular-nums ${scoreOf(c.id) < 0 ? "!text-red-400" : ""}`}>{formatScore(scoreOf(c.id))}</span>
            </li>
          );
        })}
      </ol>
      {ranked.length > rows.length && <div className="text-center text-xs text-white/55">+{ranked.length - rows.length} more playing</div>}
    </>
  );
}

const PHONE_TAB_KEY = "tp:phone-tab";
type PhoneTab = "scores" | "board";

/** Scores or the board between clues. The phone remembers which one its owner picked. */
export function usePhoneTab(): [PhoneTab, (t: PhoneTab) => void] {
  const [tab, setTab] = useState<PhoneTab>("scores");
  useEffect(() => {
    try {
      if (localStorage.getItem(PHONE_TAB_KEY) === "board") setTab("board");
    } catch {}
  }, []);
  const choose = useCallback((t: PhoneTab) => {
    setTab(t);
    try {
      localStorage.setItem(PHONE_TAB_KEY, t);
    } catch {}
  }, []);
  return [tab, choose];
}

/** The narrowest a category's column gets on a phone. Boards with more columns than fit scroll sideways. */
const PHONE_COL_MIN = "2.9rem";

/**
 * The board on a phone, laid out like the big screen: a column for each category with its
 * name on top and the amounts going down, and an empty cell where a clue has been played.
 * For players who cannot see the big screen (playing over a call) or want to plan a pick.
 */
export function PhoneBoard({ view, onPick }: { view: GameView; onPick?: (clueId: string) => void }) {
  const board = view.board;
  if (!board) return null;
  const playable = board.categories.flatMap((cat) => cat.clues).filter((q) => q.playable);
  const left = playable.filter((q) => !q.used).length;
  const cols = Math.max(1, board.categories.length);
  const rows = Math.max(board.values.length, ...board.categories.map((cat) => cat.clues.length));
  return (
    <div className="flex flex-col gap-2" aria-label="The board">
      <div className="flex items-baseline justify-between gap-3 text-xs text-white/50">
        <span className="min-w-0 truncate uppercase tracking-wide">{view.rounds[view.roundIndex]?.name}</span>
        <span className="shrink-0">{left} of {playable.length} clues left</span>
      </div>
      {/* A board with one or two categories keeps cells of a normal size, in the middle. */}
      <div className="mx-auto w-full overflow-x-auto rounded-lg bg-black p-[3px]" style={{ maxWidth: `${cols * 6}rem` }}>
        <div className="grid gap-[3px]" style={{ gridTemplateColumns: `repeat(${cols}, minmax(${PHONE_COL_MIN}, 1fr))` }}>
          {board.categories.map((cat) => (
            <div key={cat.id} className="@container board-cell grid min-h-[3.25rem] place-items-center overflow-hidden px-0.5 py-1 text-center">
              <span className="cat-text max-w-full hyphens-auto break-words text-[length:clamp(0.5rem,19cqw,0.85rem)]">{cat.name}</span>
            </div>
          ))}
          {Array.from({ length: rows }).flatMap((_, ri) =>
            board.categories.map((cat) => {
              const q = cat.clues[ri];
              const show = !!q && q.playable && !q.used;
              // The player whose pick it is taps a clue to choose it.
              if (show && onPick)
                return (
                  <button key={`${cat.id}-${ri}`} type="button" onClick={() => onPick(q.id)} className="@container board-cell grid aspect-[4/3] place-items-center ring-1 ring-inset ring-gold/60 active:scale-95" aria-label={`Pick ${cat.name}, ${formatScore(q.value)}`}>
                    <span className="money text-[length:clamp(0.6rem,31cqw,1.2rem)] tabular-nums">${q.value}</span>
                  </button>
                );
              return (
                <div key={`${cat.id}-${ri}`} className="@container board-cell grid aspect-[4/3] place-items-center" aria-label={q?.playable ? `${cat.name}, ${formatScore(q.value)}${q.used ? ", played" : ""}` : undefined}>
                  {show && <span className="money text-[length:clamp(0.6rem,31cqw,1.2rem)] tabular-nums">${q.value}</span>}
                </div>
              );
            }),
          )}
        </div>
      </div>
    </div>
  );
}

/** A break in the middle of the game: your score and place, while the lobby games run. */
export function BreakCard({ view }: { view: GameView }) {
  const me = view.me!;
  const scoreOf = (id: string) => view.scores[id] ?? 0;
  const all = contestants(view);
  const mine = scoreOf(me.contestantId ?? "");
  const place = 1 + all.filter((c) => scoreOf(c.id) > mine).length;
  const leader = [...all].sort((a, b) => scoreOf(b.id) - scoreOf(a.id))[0];
  return (
    <section className="rounded-2xl border border-gold/60 bg-gold/10 p-3 text-left">
      <div className="flex items-center gap-3">
        <span className="text-3xl" aria-hidden>☕</span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold">Break time</div>
          <div className="text-sm text-white/60">The host carries on with the game soon.</div>
        </div>
        {me.contestantId && (
          <div className="shrink-0 text-right">
            <div className={`money text-2xl tabular-nums ${mine < 0 ? "!text-red-400" : ""}`}>{formatScore(mine)}</div>
            {all.length > 1 && <div className="text-xs text-white/60">{ordinal(place)} of {all.length}</div>}
          </div>
        )}
      </div>
      {leader && all.length > 1 && leader.id !== me.contestantId && (
        <div className="mt-2 truncate text-sm text-white/60">
          In the lead: <b className="text-white/90">{leader.name}</b> with {formatScore(scoreOf(leader.id))}
        </div>
      )}
    </section>
  );
}
