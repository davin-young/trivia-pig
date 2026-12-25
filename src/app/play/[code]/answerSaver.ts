"use client";

// Saving a written answer (the Final and "everybody plays") from the phone to the server.

import { useCallback, useEffect, useRef, useState } from "react";
import { isEmptyDrawing, type Drawing } from "@/shared/strokes";
import type { Emit } from "./shared";

/** How long after the last stroke or keystroke an answer saves by itself. */
const AUTOSAVE_MS = 900;
/** The server takes one answer save per socket in this long (ANSWER_GAP_MS in socket.ts), with a margin. */
const MIN_GAP_MS = 650;
/** A refused save is tried again this many times before the player is told. */
const MAX_RETRIES = 6;

export type SaveState = "idle" | "saving" | "saved" | "error";

/**
 * Keeps the server's copy of an answer up to date with what is on the phone.
 *
 * Only the newest answer matters, so saves never queue up: one goes out at a time, at most one
 * per MIN_GAP_MS, and whatever is newest when the gap ends goes next. A save the server refuses
 * for coming too soon ("Slow down") is sent again, never dropped. Before this, a player who
 * drew, typed and tapped "Lock in" within two seconds of an autosave had that last save refused
 * and saw the drawing saved without the typed words.
 */
export function useAnswerSaver(emit: Emit, event: "player:finalAnswer" | "player:allPlayAnswer", startSaved: boolean) {
  const [saved, setSaved] = useState<SaveState>(startSaved ? "saved" : "idle");
  const [msg, setMsg] = useState<string | null>(null);
  /** The newest answer that has not reached the server. */
  const want = useRef<{ d: Drawing | null; t: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busy = useRef(false);
  const lastSent = useRef(-Infinity);
  const retries = useRef(0);
  const alive = useRef(true);
  const pump = useRef<() => void>(() => {});

  const arm = useCallback((ms: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      pump.current();
    }, Math.max(0, ms));
  }, []);

  useEffect(() => {
    pump.current = () => {
      if (busy.current || !want.current) return;
      const wait = lastSent.current + MIN_GAP_MS - performance.now();
      if (wait > 0) return arm(wait);
      const next = want.current;
      want.current = null;
      busy.current = true;
      lastSent.current = performance.now();
      setSaved("saving");
      void emit(event, { drawing: next.d && !isEmptyDrawing(next.d) ? next.d : null, typed: next.t || undefined }).then((r) => {
        busy.current = false;
        if (!alive.current) return;
        if (r.ok) {
          retries.current = 0;
          setMsg(null);
          if (!want.current) setSaved("saved");
        } else if (r.error === "Slow down" && retries.current < MAX_RETRIES) {
          // Too soon for the server: this answer (or a newer one) goes again after the gap.
          retries.current++;
          want.current ??= next;
        } else {
          retries.current = 0;
          setSaved("error");
          setMsg(r.error);
        }
        if (want.current) arm(MIN_GAP_MS);
      });
    };
  }, [emit, event, arm]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  /** The answer changed: save it once the player pauses. */
  const queue = useCallback(
    (d: Drawing | null, t: string) => {
      want.current = { d, t };
      setSaved("idle");
      arm(AUTOSAVE_MS);
    },
    [arm],
  );
  /** Save this answer as soon as the server will take it ("Lock in", and just before time runs out). */
  const saveNow = useCallback(
    (d: Drawing | null, t: string) => {
      want.current = { d, t };
      retries.current = 0;
      arm(0);
    },
    [arm],
  );

  return { saved, msg, queue, saveNow };
}
