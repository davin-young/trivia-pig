"use client";

import { useEffect, useRef, useState } from "react";
import { haptic } from "@/client/haptics";
import { useCountdown, contestantName, formatScore } from "@/components/game";
import type { GameView } from "@/engine/views";
import type { Ack, ClientEvent, ClientPayload } from "@/shared/protocol";

type Emit = <E extends ClientEvent>(event: E, payload: ClientPayload<E>) => Promise<Ack>;

/** Slider steps: fine enough to land on a sensible amount, coarse enough to feel each tick. */
function stepFor(max: number) {
  if (max <= 500) return 10;
  if (max <= 2_000) return 50;
  if (max <= 10_000) return 100;
  return 500;
}

/**
 * A wager you drag, with a tick in the hand at each step (Android vibrates; iPhone 18+ taps
 * while your finger is on the screen) and quick picks for the classic bets.
 */
export function WagerSlider({ max, value, onChange, min = 0 }: { max: number; value: number; onChange: (v: number) => void; min?: number }) {
  const step = stepFor(max);
  const last = useRef(value);
  const set = (v: number) => {
    const clamped = Math.max(min, Math.min(max, v));
    if (clamped !== last.current) {
      haptic(clamped === max || clamped === min ? 30 : 8);
      last.current = clamped;
    }
    onChange(clamped);
  };
  const quick: [string, number][] = [
    ["Nothing", min],
    ["Half", Math.round(max / 2 / step) * step],
    ["All in", max],
  ];
  return (
    <div className="flex flex-col gap-3">
      <div className="money text-center text-5xl tabular-nums">{formatScore(value)}</div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => set(Number(e.target.value))}
        aria-label="Wager"
        className="h-10 w-full accent-[var(--gold,#ffd23f)]"
      />
      <div className="flex gap-2">
        {quick.map(([label, v]) => (
          <button key={label} type="button" className={`btn-ghost flex-1 ${value === v ? "!border-gold !text-gold" : ""}`} onClick={() => set(v)}>
            {label}
          </button>
        ))}
      </div>
      <div className="flex justify-center gap-6 text-sm">
        <button type="button" className="btn-ghost px-5" onClick={() => set(value - step)} aria-label={`Less by ${step}`}>−{step}</button>
        <button type="button" className="btn-ghost px-5" onClick={() => set(value + step)} aria-label={`More by ${step}`}>+{step}</button>
      </div>
    </div>
  );
}

/** The Daily Double belongs to this phone (or its team): the wager can be made here, or said aloud for the host to type. */
export function DdWagerCard({ view, emit }: { view: GameView; emit: Emit }) {
  const c = view.clue!;
  const dd = c.dailyDouble!;
  const [amount, setAmount] = useState(Math.min(c.value, dd.max));
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <div className="anim-pop rounded-2xl bg-gold p-4 text-center text-black">
        <div className="text-3xl font-black">DAILY DOUBLE!</div>
        <div className="text-sm font-medium">{c.category} · wager up to {formatScore(dd.max)}</div>
      </div>
      <WagerSlider max={dd.max} value={amount} onChange={setAmount} />
      {msg && <div className="text-center text-red-300">{msg}</div>}
      <button
        type="button"
        className="btn-primary py-4 text-xl"
        onClick={async () => {
          const r = await emit("player:ddWager", { amount });
          setMsg(r.ok ? null : r.error);
        }}
      >
        Lock in {formatScore(amount)}
      </button>
      <p className="text-center text-sm text-white/50">{view.settings.autoHost ? "Then the clue appears. Say your answer out loud." : "Or tell the host your wager. Then the clue appears: say your answer out loud."}</p>
    </div>
  );
}

/** Vote judging: was their answer right? Voters see the correct response so they can judge. */
export function VoteCard({ view, emit, now }: { view: GameView; emit: Emit; now: () => number }) {
  const v = view.vote!;
  const left = useCountdown(v.endsAt, now);
  const who = v.playerId ? (view.players.find((p) => p.id === v.playerId)?.name ?? contestantName(view, v.contestantId)) : contestantName(view, v.contestantId);
  const [sent, setSent] = useState<boolean | null>(v.myVote);
  useEffect(() => setSent(v.myVote), [v.myVote]);
  if (!v.canVote) {
    return (
      <div className="card text-center">
        <div className="text-sm uppercase tracking-wide text-white/50">Players are judging</div>
        <div className="text-lg font-semibold">{v.votes} of {v.voters} voted</div>
      </div>
    );
  }
  const vote = async (correct: boolean) => {
    haptic(25);
    setSent(correct);
    const r = await emit("player:vote", { correct });
    if (!r.ok) setSent(null);
  };
  return (
    <div className="anim-pop flex flex-col gap-3 rounded-2xl bg-white/10 p-4">
      <div className="text-center">
        <div className="text-sm uppercase tracking-wide text-white/60">{v.kind === "final" ? "Final Jeopardy" : "You're the judge"}</div>
        <div className="text-2xl font-black">Was {who} right?</div>
        {v.answer && (
          <div className="mt-2 rounded-xl bg-[var(--board)] px-3 py-2">
            <div className="text-xs uppercase text-white/50">Correct response</div>
            <div className="clue-text text-lg text-gold">{v.answer}</div>
          </div>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <button type="button" onClick={() => vote(true)} className={`rounded-2xl py-6 text-3xl font-black ${sent === true ? "bg-green-500 text-black ring-4 ring-white" : "bg-green-700"}`}>👍 Right</button>
        <button type="button" onClick={() => vote(false)} className={`rounded-2xl py-6 text-3xl font-black ${sent === false ? "bg-red-500 text-black ring-4 ring-white" : "bg-red-800"}`}>👎 Wrong</button>
      </div>
      <div className="text-center text-sm text-white/60">
        {sent === null ? "Tap to vote" : "Vote in. You can change it until time's up."} · {v.votes} of {v.voters} voted{left !== null ? ` · ${Math.ceil(left / 1000)}s` : ""}
      </div>
    </div>
  );
}
