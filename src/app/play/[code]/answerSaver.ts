"use client";

// Saving a written answer (the Final and "everybody plays") from the phone to the server.

import { useCallback, useEffect, useMemo, useState } from "react";
import { isEmptyDrawing, type Drawing } from "@/shared/strokes";
import { Outbox, type SaveState } from "./outbox";
import type { Emit } from "./shared";

/** How long after the last stroke or keystroke an answer saves by itself. */
const AUTOSAVE_MS = 900;
/** The server takes one answer save per socket in this long (ANSWER_GAP_MS in socket.ts), with a margin. */
const MIN_GAP_MS = 650;

/**
 * Keeps the server's copy of an answer up to date with what is on the phone. Every save carries
 * the whole answer, so what the player erased goes on the server too. How it gets there (one at a
 * time, again when the connection was down) is the Outbox's work.
 */
export function useAnswerSaver(emit: Emit, event: "player:finalAnswer" | "player:allPlayAnswer", startSaved: boolean) {
  const [state, setState] = useState<{ saved: SaveState; msg: string | null }>({ saved: startSaved ? "saved" : "idle", msg: null });
  const box = useMemo(
    () =>
      new Outbox<{ d: Drawing | null; t: string }>(
        ({ d, t }) => emit(event, { drawing: d && !isEmptyDrawing(d) ? d : null, typed: t || undefined, whole: true }),
        (saved, msg) => setState({ saved, msg }),
        MIN_GAP_MS,
      ),
    [emit, event],
  );
  useEffect(() => {
    box.start();
    return () => box.stop();
  }, [box]);

  /** The answer changed: save it once the player pauses. */
  const queue = useCallback((d: Drawing | null, t: string) => box.put({ d, t }, AUTOSAVE_MS), [box]);
  /** Save this answer as soon as the server will take it ("Lock in", and just before time runs out). */
  const saveNow = useCallback((d: Drawing | null, t: string) => box.put({ d, t }), [box]);
  /** Do not send what has not gone yet (a teammate has the answer now). */
  const hold = useCallback(() => box.drop(), [box]);

  return { ...state, queue, saveNow, hold };
}
