"use client";

// Small things every part of the phone page uses: the types of the game link's calls, the centred
// screen and the reaction bar. They live here so the other files need not import each other in a ring.

import { useState } from "react";
import type { useGame } from "@/client/useGame";
import { REACTIONS } from "@/shared/lists";

export type Emit = ReturnType<typeof useGame>["emit"];
export type Buzz = ReturnType<typeof useGame>["buzz"];
/** Adds a line to the detailed record of the clue on screen. */
export type Note = ReturnType<typeof useGame>["note"];

/** Centred content. `inline`: in the space left on a page that has its own header (not a screen of its own). */
export function Center({ children, inline }: { children: React.ReactNode; inline?: boolean }) {
  if (inline) return <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">{children}</div>;
  return <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">{children}</main>;
}

export function ReactionBar({ emit }: { emit: Emit }) {
  const [sent, setSent] = useState<string | null>(null);
  return (
    <div className="mt-3 flex justify-between gap-1 rounded-2xl bg-white/5 p-2" role="group" aria-label="Send a reaction to the big screen">
      {REACTIONS.map((e) => (
        <button
          key={e}
          type="button"
          aria-label={`React ${e}`}
          className={`grid h-11 flex-1 place-items-center rounded-xl text-2xl transition-transform active:scale-125 ${sent === e ? "bg-white/15" : ""}`}
          onClick={() => {
            setSent(e);
            setTimeout(() => setSent((cur) => (cur === e ? null : cur)), 500);
            void emit("player:react", { emoji: e });
          }}
        >
          {e}
        </button>
      ))}
    </div>
  );
}
