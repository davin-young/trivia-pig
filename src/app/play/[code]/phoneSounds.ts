"use client";

// The sounds a phone plays for its own player, and the host setting that silences them.

import { useEffect, useRef } from "react";
import { sound } from "@/client/sound";
import { haptic } from "@/client/haptics";
import type { GameView } from "@/engine/views";

/** Host setting "sounds on players' own phones"; read by every phone sound below. */
let phoneSoundsOn = true;

/** Play a sound on this phone, if the host allows phone sounds and the browser has let audio start. */
export function phoneSound(cue: string, arg?: number) {
  if (phoneSoundsOn && sound().unlocked) sound().play(cue, arg);
}

/** Sounds for the moments a player should notice without looking at the TV. */
export function usePhoneSounds(view: GameView | null) {
  const allowed = view?.settings.sound.playerBuzzSound ?? true;
  useEffect(() => {
    phoneSoundsOn = allowed;
  }, [allowed]);
  const me = view?.me ?? null;
  const c = view?.clue ?? null;
  const phase = view?.phase ?? null;

  // You are in the game.
  const joined = !!me?.contestantId;
  useEffect(() => {
    if (joined) phoneSound("join", 3);
  }, [joined]);

  // The game starts, a new round, Final Jeopardy.
  const lastPhase = useRef(phase);
  useEffect(() => {
    const was = lastPhase.current;
    lastPhase.current = phase;
    if (!was || was === phase) return;
    if (phase === "board" && was === "lobby") phoneSound("boardFill");
    else if (phase === "final") phoneSound("finalStart");
  }, [phase]);

  // A clue opens (a Daily Double gets its own fanfare).
  const clueKey = phase === "clue" && c ? `${c.id}:${c.dailyDouble ? "dd" : "q"}` : null;
  useEffect(() => {
    if (clueKey) phoneSound(clueKey.endsWith(":dd") ? "dailyDouble" : "clueOpen");
  }, [clueKey]);

  // Steal chance, your turn to judge, and a hot streak.
  const stealKey = c?.steal && me?.canBuzz ? c.id : null;
  useEffect(() => {
    if (stealKey) {
      phoneSound("steal");
      haptic([60, 40, 60]);
    }
  }, [stealKey]);
  const voteKey = view?.vote?.canVote ? `${view.vote.kind}:${view.vote.contestantId}:${view.vote.endsAt}` : null;
  useEffect(() => {
    if (voteKey) {
      phoneSound("vote");
      haptic([40, 60, 40]);
    }
  }, [voteKey]);
  const myStreak = view?.streaks[me?.contestantId ?? ""] ?? 0;
  useEffect(() => {
    if (myStreak >= 3) phoneSound("streak", myStreak);
  }, [myStreak]);

  // You won the buzz: answer now.
  const myTurn = !!c && !!me && c.answering === me.playerId;
  useEffect(() => {
    if (myTurn) phoneSound("yourTurn");
  }, [myTurn]);

  // Wager / Final answer locked in.
  const myId = me?.contestantId ?? "";
  const wagered = !!view?.final?.hasWager[myId];
  const answered = !!view?.final?.hasAnswer[myId];
  useEffect(() => {
    if (wagered) phoneSound("submit");
  }, [wagered]);
  useEffect(() => {
    if (answered) phoneSound("submit");
  }, [answered]);
}
