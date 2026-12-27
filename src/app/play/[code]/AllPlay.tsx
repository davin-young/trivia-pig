"use client";

// The all-play clue on a phone. Fetched apart from the page (see lazyParts.tsx).

import { Ink } from "@/components/Ink";
import { MediaView, TimerBar, useCountdown } from "@/components/game";
import type { GameView } from "@/engine/views";
import { AnswerPad } from "./AnswerPad";
import { Center, type Emit } from "./shared";

/** All-play clue: everyone writes (or types) an answer; the host rules on each one. */
export function AllPlayPlayer({ view, emit, now }: { view: GameView; emit: Emit; now: () => number }) {
  const me = view.me!;
  const c = view.clue!;
  const ap = c.allPlay!;
  const writing = ap.stage === "writing" && c.stage !== "revealed";
  const left = useCountdown(writing ? ap.endsAt : null, now);

  const header = (
    <div className="rounded-xl bg-[var(--board)] p-3 text-center">
      <div className="text-xs uppercase text-white/60">{c.category} · ${c.value} · everybody plays</div>
      <div className="mt-1 text-sm">{c.text}</div>
      {c.media && <MediaView media={c.media} className="mx-auto mt-2 max-h-40 rounded" />}
      {c.stage === "revealed" && <div className="clue-text mt-2 text-lg text-gold">{c.answer}</div>}
    </div>
  );

  if (!me.contestantId) return <Center inline>{header}<p className="text-white/60">Watch the big screen.</p></Center>;

  if (writing) {
    return (
      <div className="flex flex-col gap-3">
        {header}
        {view.timer && <TimerBar startedAt={view.timer.startedAt} endsAt={view.timer.endsAt} now={now} />}
        <AnswerPad view={view} emit={emit} event="player:allPlayAnswer" server={{ ink: me.allPlayAnswer, words: me.allPlayTyped ?? "" }} left={left} />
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
