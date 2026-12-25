"use client";

// The all-play clue on a phone. Fetched apart from the page (see lazyParts.tsx).

import { useCallback, useEffect, useRef, useState } from "react";
import { DrawingPad } from "@/components/DrawingPad";
import { Ink } from "@/components/Ink";
import { MediaView, TimerBar, useCountdown } from "@/components/game";
import type { GameView } from "@/engine/views";
import { FINAL_CANVAS, isEmptyDrawing, type Drawing } from "@/shared/strokes";
import { Center, type Emit } from "./shared";

/** All-play clue: everyone writes (or types) an answer; the host rules on each one. */
export function AllPlayPlayer({ view, emit, now }: { view: GameView; emit: Emit; now: () => number }) {
  const me = view.me!;
  const c = view.clue!;
  const ap = c.allPlay!;
  const [answer, setAnswer] = useState<Drawing | null>(me.allPlayAnswer);
  const [typed, setTyped] = useState(me.allPlayTyped ?? "");
  const [saved, setSaved] = useState<"idle" | "saving" | "saved" | "error">(me.allPlayAnswer || me.allPlayTyped ? "saved" : "idle");
  const [msg, setMsg] = useState<string | null>(null);
  const pending = useRef<NodeJS.Timeout | null>(null);
  const writing = ap.stage === "writing" && c.stage !== "revealed";
  const left = useCountdown(writing ? ap.endsAt : null, now);

  const submit = useCallback(
    async (d: Drawing | null, t: string) => {
      setSaved("saving");
      const r = await emit("player:allPlayAnswer", { drawing: d && !isEmptyDrawing(d) ? d : null, typed: t || undefined });
      setSaved(r.ok ? "saved" : "error");
      setMsg(r.ok ? null : r.error);
    },
    [emit],
  );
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

  const header = (
    <div className="rounded-xl bg-[var(--board)] p-3 text-center">
      <div className="text-xs uppercase text-white/60">{c.category} · ${c.value} · everybody plays</div>
      <div className="mt-1 text-sm">{c.text}</div>
      {c.media && <MediaView media={c.media} className="mx-auto mt-2 max-h-40 rounded" />}
      {c.stage === "revealed" && <div className="clue-text mt-2 text-lg text-gold">{c.answer}</div>}
    </div>
  );

  if (!me.contestantId) return <Center>{header}<p className="text-white/60">Watch the big screen.</p></Center>;

  if (writing) {
    return (
      <div className="flex flex-col gap-3">
        {header}
        {view.timer && <TimerBar startedAt={view.timer.startedAt} endsAt={view.timer.endsAt} now={now} />}
        <DrawingPad
          width={FINAL_CANVAS.w}
          height={FINAL_CANVAS.h}
          multiColor={view.settings.multiColor}
          initial={me.allPlayAnswer}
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
          {saved === "saved" ? "✓ Answer saved (tap to resave)" : saved === "saving" ? "Saving…" : "Lock in answer"}
        </button>
        {msg && <div className="text-red-300">{msg}</div>}
      </div>
    );
  }

  const judged = ap.judged[me.contestantId];
  return (
    <div className="flex flex-1 flex-col items-center gap-3 text-center">
      {header}
      <div className="text-5xl">{judged === true ? "✅" : judged === false ? "❌" : "🤞"}</div>
      <h2 className="text-xl font-bold">{judged === true ? `Correct! +$${c.value}` : judged === false ? "Not this time" : "Pencils down! Watch the big screen"}</h2>
      {me.allPlayAnswer ? (
        <>
          <Ink drawing={me.allPlayAnswer} className="aspect-video w-full max-w-sm rounded-xl bg-[var(--board-deep)]" />
          {me.allPlayTyped && <p className="clue-text text-lg">“{me.allPlayTyped}”</p>}
        </>
      ) : me.allPlayTyped ? (
        <p className="clue-text text-lg">{me.allPlayTyped}</p>
      ) : (
        <p className="text-white/60">You did not answer this one.</p>
      )}
    </div>
  );
}
