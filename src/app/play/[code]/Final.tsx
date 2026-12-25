"use client";

// Final Jeopardy on a phone: the wager, the written answer and the result. Fetched apart from the
// page (see lazyParts.tsx).

import { useCallback, useEffect, useRef, useState } from "react";
import { DrawingPad } from "@/components/DrawingPad";
import { Ink } from "@/components/Ink";
import { MediaView, TimerBar, formatScore, useCountdown } from "@/components/game";
import type { GameView } from "@/engine/views";
import { FINAL_CANVAS, isEmptyDrawing, type Drawing } from "@/shared/strokes";
import { Center, type Emit } from "./shared";

export function FinalPlayer({ view, emit, now }: { view: GameView; emit: Emit; now: () => number }) {
  const me = view.me!;
  const f = view.final!;
  const [wager, setWager] = useState<string>(me.finalWager?.toString() ?? "");
  const [msg, setMsg] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Drawing | null>(me.finalAnswer);
  const [typed, setTyped] = useState(me.finalTyped ?? "");
  const [saved, setSaved] = useState<"idle" | "saving" | "saved" | "error">(me.finalAnswer ? "saved" : "idle");
  const pending = useRef<NodeJS.Timeout | null>(null);
  const left = useCountdown(f.stage === "writing" ? f.endsAt : null, now);

  const submit = useCallback(
    async (d: Drawing | null, t: string) => {
      setSaved("saving");
      const r = await emit("player:finalAnswer", { drawing: d && !isEmptyDrawing(d) ? d : null, typed: t || undefined });
      setSaved(r.ok ? "saved" : "error");
      if (!r.ok) setMsg(r.error);
    },
    [emit],
  );

  // Autosave the drawing shortly after each stroke so nothing is lost at time's up.
  const queue = (d: Drawing | null, t: string) => {
    if (pending.current) clearTimeout(pending.current);
    setSaved("idle");
    pending.current = setTimeout(() => void submit(d, t), 2200);
  };
  useEffect(() => () => {
    if (pending.current) clearTimeout(pending.current);
  }, []);

  // Flush right before time runs out.
  useEffect(() => {
    if (left !== null && left < 900 && left > 0 && saved === "idle") {
      if (pending.current) clearTimeout(pending.current);
      void submit(answer, typed);
    }
  }, [left, saved, answer, typed, submit]);

  if (!me.finalEligible) {
    return (
      <Center>
        <div className="text-5xl">🍿</div>
        <h2 className="text-xl font-bold">You&apos;re sitting out Final Jeopardy</h2>
        <p className="text-white/60">{!me.contestantId ? "You're not on a team yet." : view.settings.finalEveryone ? "It started before you joined." : "Only players with a positive score play."} Watch the big screen!</p>
      </Center>
    );
  }

  if (f.stage === "category" || (f.stage === "clue" && me.finalWager === null)) {
    const anyWager = view.settings.finalAnyWager;
    const allIn = anyWager ? Math.max(0, view.scores[me.contestantId ?? ""] ?? 0) : me.finalMaxWager;
    const tooMuch = wager !== "" && Number(wager) > me.finalMaxWager;
    return (
      <div className="flex flex-col gap-4">
        <div className="rounded-xl bg-[var(--board)] p-4 text-center">
          <div className="text-sm uppercase text-white/60">Final Jeopardy category</div>
          <div className="cat-text mt-1 text-3xl">{f.category}</div>
        </div>
        <label className="flex flex-col gap-1">
          <span className="text-white/70">{anyWager ? "Your wager: any amount you like" : `Your wager (0 – ${formatScore(me.finalMaxWager)})`}</span>
          <input
            className="input text-center font-[family-name:var(--f-display)] text-4xl"
            inputMode="numeric"
            value={wager}
            onChange={(e) => setWager(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
            placeholder="0"
          />
        </label>
        <div className="flex gap-2">
          {allIn > 0 && <button className="btn-ghost flex-1" onClick={() => setWager(String(allIn))}>All in ({formatScore(allIn)})</button>}
          <button className="btn-ghost flex-1" onClick={() => setWager("0")}>Nothing</button>
        </div>
        <p className="text-center text-sm text-white/60">Right: you win your wager. Wrong: you lose it.</p>
        {tooMuch && <div className="text-red-300">The most you can wager is {formatScore(me.finalMaxWager)}.</div>}
        {msg && <div className="text-red-300">{msg}</div>}
        <button
          className="btn-primary py-4 text-xl"
          disabled={Number(wager || 0) > me.finalMaxWager}
          onClick={async () => {
            const r = await emit("player:finalWager", { amount: Number(wager || 0) });
            setMsg(r.ok ? null : r.error);
          }}
        >
          {me.finalWager !== null ? `Update wager (locked: $${me.finalWager.toLocaleString()})` : "Lock in wager"}
        </button>
        {me.finalWager !== null && <p className="text-center text-green-400">✓ Wager locked in. Wait for the clue…</p>}
      </div>
    );
  }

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
        <DrawingPad
          width={FINAL_CANVAS.w}
          height={FINAL_CANVAS.h}
          multiColor={view.settings.multiColor}
          initial={me.finalAnswer}
          onChange={(d) => {
            setAnswer(d);
            queue(d, typed);
          }}
          placeholder="Write your answer"
        />
        <input
          className="input"
          placeholder="Or type it (optional)"
          maxLength={200}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            queue(answer, e.target.value);
          }}
        />
        <button className="btn-primary py-3 text-lg" onClick={() => void submit(answer, typed)} disabled={saved === "saving"}>
          {saved === "saved" ? "✓ Answer saved — tap to resave" : saved === "saving" ? "Saving…" : "Lock in answer"}
        </button>
        {msg && <div className="text-red-300">{msg}</div>}
      </div>
    );
  }

  const r = me.contestantId ? f.revealed[me.contestantId] : null;
  return (
    <Center>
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
