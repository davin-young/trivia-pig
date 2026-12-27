"use client";

// Writing an answer on a phone: the pad, the box to type in and the button, for the Final and for
// "everybody plays". Fetched apart from the page with them (see lazyParts.tsx).

import { useEffect, useRef, useState } from "react";
import { DrawingPad } from "@/components/DrawingPad";
import { Ink } from "@/components/Ink";
import { playerName } from "@/components/game";
import type { GameView } from "@/engine/views";
import { FINAL_CANVAS, isEmptyDrawing, type Drawing } from "@/shared/strokes";
import { useAnswerSaver } from "./answerSaver";
import type { Emit } from "./shared";

interface Answer {
  ink: Drawing | null;
  words: string;
}
const NOTHING: Answer = { ink: null, words: "" };
const isBlank = (a: Answer) => isEmptyDrawing(a.ink) && !a.words.trim();

/**
 * `server`: the answer the server has (in a team game, the team's). `left`: ms until time is up.
 *
 * A team has one answer and several phones. The phone that wrote last has it; on the others the
 * answer is shown, and nothing they write is sent until their owner taps to take it over. So no
 * phone replaces a teammate's answer without either of them seeing it.
 */
export function AnswerPad({ view, emit, event, server, left }: { view: GameView; emit: Emit; event: "player:finalAnswer" | "player:allPlayAnswer"; server: Answer; left: number | null }) {
  const me = view.me!;
  const by = me.answerBy ?? null;
  const theirs = !!by && by !== me.playerId;
  const [mine, setMine] = useState<Answer>(() => (theirs ? NOTHING : server));
  /** A new pad for each answer loaded into it (a pad keeps its own strokes). */
  const [padKey, setPadKey] = useState(0);
  /** The player tapped to take the answer over: it is sent although it is still a teammate's. */
  const [taking, setTaking] = useState(false);
  const touched = useRef(false);
  /** A finger has been on this pad: from then on it stays where it is, whatever a teammate does. */
  const [begun, setBegun] = useState(false);
  const { saved, msg, queue, saveNow, hold } = useAnswerSaver(emit, event, !theirs && !isBlank(server));

  useEffect(() => {
    if (!theirs) setTaking(false);
  }, [theirs]);
  const held = theirs && !taking && !isBlank(server);
  useEffect(() => {
    if (held) hold();
  }, [held, hold]);

  // Send what is on the phone right before time runs out.
  useEffect(() => {
    if (left !== null && left < 900 && left > 0 && touched.current && !held && (saved === "idle" || saved === "error")) saveNow(mine.ink, mine.words);
  }, [left, saved, mine, held, saveNow]);

  const change = (next: Answer) => {
    touched.current = true;
    setMine(next);
    if (!held) queue(next.ink, next.words);
  };
  /** Take the answer over, starting from `from`. */
  const take = (from: Answer, send: boolean) => {
    touched.current = send;
    setTaking(true);
    if (from !== mine) {
      setMine(from);
      setPadKey((k) => k + 1);
    }
    // Sent at once, so the teammate's phone says who has it now and stops sending.
    if (send) saveNow(from.ink, from.words);
  };

  const blank = isBlank(mine);
  const teammate = by ? playerName(view, by) : "A teammate";
  const card = held && (
    <section className="flex flex-col gap-2 rounded-xl border border-gold/60 bg-gold/10 p-3" aria-label="Your team's answer">
      <div>
        <div className="font-semibold">{blank ? "Your team's answer so far" : `${teammate} has your team's answer now`}</div>
        <div className="text-sm text-white/70">{blank ? `${teammate} wrote it.` : "What you wrote is not being sent."}</div>
      </div>
      {server.ink && <Ink drawing={server.ink} className="aspect-video w-full max-w-xs self-center rounded-lg bg-[var(--board-deep)]" />}
      {server.words && <p className="clue-text break-words text-center text-lg">“{server.words}”</p>}
      <div className="flex gap-2">
        <button type="button" className="btn-ghost min-h-11 flex-1" onClick={() => take(server, true)}>Edit this</button>
        <button type="button" className="btn-ghost min-h-11 flex-1" onClick={() => take(mine, !blank)}>
          {blank ? "Write a new one" : "Use mine"}
        </button>
      </div>
    </section>
  );
  if (card && blank && !begun) return card;

  /** A teammate wiped the team's answer while this phone still shows one. */
  const wiped = theirs && !taking && isBlank(server) && !blank;
  const label = saved === "saving" ? "Saving…" : blank ? "Write or type an answer" : saved === "saved" && !wiped ? "✓ Answer saved" : "Lock in answer";
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur(); // puts the phone's keyboard away
        if (held || blank) return;
        if (theirs) setTaking(true);
        saveNow(mine.ink, mine.words);
      }}
    >
      <div onPointerDownCapture={() => setBegun(true)}>
        <DrawingPad
          key={padKey}
          width={FINAL_CANVAS.w}
          height={FINAL_CANVAS.h}
          multiColor={view.settings.multiColor}
          initial={mine.ink}
          onChange={(ink) => change({ ...mine, ink })}
          placeholder="Write your answer"
        />
      </div>
      <input
        className="input"
        placeholder="Or type it (optional)"
        aria-label="Type your answer (optional)"
        maxLength={200}
        enterKeyHint="done"
        autoComplete="off"
        value={mine.words}
        onChange={(e) => change({ ...mine, words: e.target.value })}
      />
      {/* Below the pad, never above it: the pad must not move under a finger that is drawing. */}
      {card || (
        <button type="submit" className="btn-primary py-3 text-lg" disabled={saved === "saving" || blank}>
          {label}
        </button>
      )}
      {wiped && <div className="text-center text-amber-300">{teammate} erased your team&apos;s answer. Tap to send yours.</div>}
      {saved === "waiting" && <div className="text-center text-amber-300" role="status">Not sent yet. It goes by itself when you are back online.</div>}
      {msg && <div className="text-red-300" role="alert">{msg}</div>}
    </form>
  );
}
