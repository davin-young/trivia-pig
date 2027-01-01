"use client";

// Final Jeopardy on a phone: the wager, the written answer and the result. Fetched apart from the
// page (see lazyParts.tsx).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Ink } from "@/components/Ink";
import { MediaView, TimerBar, formatScore, playerName, useCountdown } from "@/components/game";
import type { GameView } from "@/engine/views";
import { AnswerPad } from "./AnswerPad";
import { Standings } from "./Between";
import { Outbox, type SaveState } from "./outbox";
import { Center, type Emit } from "./shared";

export function FinalPlayer({ view, emit, now }: { view: GameView; emit: Emit; now: () => number }) {
  const me = view.me!;
  const f = view.final!;
  const team = view.settings.mode === "team";
  const wager = useWager(view, emit);
  const left = useCountdown(f.stage === "writing" ? f.endsAt : null, now);

  if (!me.finalEligible) {
    return (
      <Center inline>
        <div className="text-5xl">🍿</div>
        <h2 className="text-xl font-bold">You&apos;re sitting out Final Jeopardy</h2>
        <p className="text-white/60">{!me.contestantId ? "You're not on a team yet." : view.settings.finalEveryone ? "It started before you joined." : "Only players with a positive score play."} Watch the big screen!</p>
      </Center>
    );
  }

  // With the clue up, only someone who could still bet is asked for a wager (the host waits for them).
  if (f.stage === "category" || (f.stage === "clue" && me.finalWager === null && me.finalMaxWager > 0)) return <WagerStep view={view} wager={wager} />;

  if (f.stage === "clue" || f.stage === "writing") {
    return (
      <div className="flex flex-col gap-3">
        <div className="rounded-xl bg-[var(--board)] p-3 text-center">
          <div className="text-xs uppercase text-white/60">{f.category}</div>
          <div className="mt-1 text-sm">{f.text}</div>
          {f.media && <MediaView media={f.media} className="mx-auto mt-2 max-h-40 rounded" />}
        </div>
        {f.stage === "writing" && view.timer ? (
          <TimerBar startedAt={view.timer.startedAt} endsAt={view.timer.endsAt} now={now} />
        ) : (
          <div className="text-center text-sm text-white/60">Get ready — start writing when the timer starts (you can begin now).</div>
        )}
        <p className="text-center text-sm text-white/60">
          {me.finalNoWager
            ? "The host marked you as no wager, so this one is for $0."
            : me.finalWager === null
              ? me.finalMaxWager > 0
                ? "No wager was locked in, so this one is for $0."
                : "You have nothing to wager, so this one is for $0."
              : `${team ? "Your team's wager" : "Your wager"}: ${formatScore(me.finalWager)}`}
        </p>
        <AnswerPad view={view} emit={emit} event="player:finalAnswer" server={{ ink: me.finalAnswer, words: me.finalTyped ?? "" }} left={left} />
      </div>
    );
  }

  const r = me.contestantId ? f.revealed[me.contestantId] : null;
  return (
    <Center inline>
      <div className="w-full max-w-sm rounded-xl bg-[var(--board)] p-3">
        <div className="text-xs uppercase text-white/60">{f.category}</div>
        {f.text && <div className="mt-1 text-sm text-white/80">{f.text}</div>}
        {f.answer && <div className="clue-text mt-2 text-lg text-gold">{f.answer}</div>}
      </div>
      <div className="text-5xl">{r?.judged === true ? "✅" : r?.judged === false ? "❌" : "🤞"}</div>
      <h2 className="text-xl font-bold">{f.stage === "closed" ? "Pencils down!" : "Watch the big screen"}</h2>
      {me.finalAnswer && <Ink drawing={me.finalAnswer} className="aspect-video w-full max-w-sm rounded-xl bg-[var(--board-deep)]" />}
      {me.finalTyped && <p className="clue-text text-lg">“{me.finalTyped}”</p>}
      {me.finalWager !== null && <p className="text-white/60">Your wager: ${me.finalWager.toLocaleString()}</p>}
    </Center>
  );
}

/** How long after the last keystroke a wager saves by itself. */
const WAGER_AUTOSAVE_MS = 700;

/**
 * The wager box. A number typed while the category is up counts without a tap: it saves by
 * itself, and at the latest when the clue comes up. A number typed after the clue is up needs
 * the button, so nobody bets on a clue they have read by accident.
 *
 * It belongs to the whole Final, not to the wager step: the step can go away (the host shows
 * the clue) with the last number still on its way.
 */
function useWager(view: GameView, emit: Emit) {
  const locked = view.me!.finalWager;
  const max = view.me!.finalMaxWager;
  const stage = view.final!.stage;
  const [text, setText] = useState(locked?.toString() ?? "");
  const [state, setState] = useState<{ saved: SaveState; msg: string | null }>({ saved: "idle", msg: null });
  const box = useMemo(() => new Outbox<number>((amount) => emit("player:finalWager", { amount }), (saved, msg) => setState({ saved, msg }), 300), [emit]);
  useEffect(() => {
    box.start();
    return () => box.stop();
  }, [box]);
  useEffect(() => box.flush(), [box, stage]);

  // Someone else changed it (a teammate, the host): show that, unless this phone is in the middle
  // of a number of its own. A box that shows the wager as it was is not in the middle of one.
  const typing = useRef(false);
  const before = useRef(locked);
  useEffect(() => {
    const was = before.current;
    before.current = locked;
    if (locked === null || box.pending) return;
    setText((cur) => (!typing.current || (was !== null && cur === String(was)) ? String(locked) : cur));
  }, [locked, box]);

  const change = useCallback(
    (next: string) => {
      setText(next);
      const ok = next !== "" && Number(next) <= max;
      if (stage === "category" && ok && Number(next) !== locked) box.put(Number(next), WAGER_AUTOSAVE_MS);
      else box.drop();
    },
    [box, stage, max, locked],
  );
  const lockIn = useCallback(() => {
    if (text !== "" && Number(text) <= max) box.put(Number(text));
  }, [box, text, max]);
  return { text, change, lockIn, typing, ...state };
}

function WagerStep({ view, wager }: { view: GameView; wager: ReturnType<typeof useWager> }) {
  const me = view.me!;
  const f = view.final!;
  const locked = me.finalWager;
  const team = view.settings.mode === "team";
  const anyWager = view.settings.finalAnyWager;
  const allIn = anyWager ? Math.max(0, view.scores[me.contestantId ?? ""] ?? 0) : me.finalMaxWager;
  const { text, saved, msg } = wager;
  const amount = text === "" ? null : Number(text);
  const tooMuch = amount !== null && amount > me.finalMaxWager;
  const same = amount !== null && amount === locked;
  const clueUp = f.stage === "clue";
  const quick: [string, number][] = [["Nothing", 0]];
  if (allIn > 1) quick.push([`Half (${formatScore(Math.floor(allIn / 2))})`, Math.floor(allIn / 2)]);
  if (allIn > 0) quick.push([`All in (${formatScore(allIn)})`, allIn]);
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl bg-[var(--board)] p-4 text-center">
        <div className="text-sm uppercase text-white/60">Final Jeopardy category</div>
        <div className="cat-text mt-1 text-3xl">{f.category}</div>
      </div>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          (document.activeElement as HTMLElement | null)?.blur(); // puts the phone's keyboard away
          wager.lockIn();
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="text-white/70">
            {team ? "Your team's wager" : "Your wager"}
            {anyWager ? ": any amount you like" : ` (0 – ${formatScore(me.finalMaxWager)})`}
          </span>
          <input
            className="input text-center font-[family-name:var(--f-display)] text-4xl"
            inputMode="numeric"
            enterKeyHint="done"
            autoComplete="off"
            value={text}
            onFocus={() => (wager.typing.current = true)}
            onBlur={() => (wager.typing.current = false)}
            onChange={(e) => wager.change(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
            placeholder="How much?"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          {quick.map(([label, v]) => (
            <button key={label} type="button" className={`btn-ghost flex-1 !px-2 ${amount === v ? "!border-gold !text-gold" : ""}`} onClick={() => wager.change(String(v))}>
              {label}
            </button>
          ))}
        </div>
        <p className="text-center text-sm text-white/60">Right: you win your wager. Wrong: you lose it.</p>
        <button type="submit" className="btn-primary py-4 text-xl" disabled={amount === null || tooMuch || same}>
          {same ? `✓ Locked in: ${formatScore(amount)}` : amount !== null && locked !== null ? `Change wager to ${formatScore(amount)}` : "Lock in wager"}
        </button>
        <div className="text-center" role="status">
          {tooMuch ? (
            <p className="text-red-300">The most you can wager is {formatScore(me.finalMaxWager)}.</p>
          ) : msg ? (
            <p className="text-red-300">{msg}</p>
          ) : saved === "waiting" ? (
            <p className="text-amber-300">Not sent yet. It goes by itself when you are back online.</p>
          ) : same && me.finalNoWager ? (
            <p className="text-amber-300">The host marked you as no wager, so you play for $0. {me.finalMaxWager > 0 && !clueUp ? "Enter a wager now if you want one." : ""}</p>
          ) : same ? (
            <p className="text-green-400">✓ {team ? `Your team's wager is in${me.wagerBy && me.wagerBy !== me.playerId ? ` (set by ${playerName(view, me.wagerBy)})` : ""}.` : "Wager locked in."} Wait for the clue…</p>
          ) : clueUp ? (
            <p className="text-amber-300">The clue is up and the host is waiting for your wager. Lock one in now.</p>
          ) : amount !== null ? (
            <p className="text-white/60">Saving…</p>
          ) : locked !== null ? (
            <p className="text-white/60">{team ? "Your team's" : "Your"} wager is still {formatScore(locked)}.</p>
          ) : me.finalMaxWager > 0 ? (
            <p className="text-white/60">Everyone has to lock in a wager before the clue is shown.</p>
          ) : (
            <p className="text-white/60">You have no points to wager, so you play this one for $0.</p>
          )}
        </div>
      </form>
      {Object.keys(view.scores).length > 1 && (
        <section className="flex flex-col gap-1.5" aria-label="The scores">
          <h3 className="text-xs uppercase tracking-wide text-white/50">The scores</h3>
          <Standings view={view} />
        </section>
      )}
    </div>
  );
}
