"use client";

// The player's screen during the game and the buzzer itself, with the frame timing that lights it.
// This is the path a buzz takes: nothing in this file may be fetched late.

import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { sound } from "@/client/sound";
import { haptic } from "@/client/haptics";
import { buzzTimes } from "@/client/buzzTimes";
import type { Media } from "@/shared/board";
import { MediaView, TimerBar, contestantName, playerName, useCountdown } from "@/components/game";
import type { GameView } from "@/engine/views";
import type { MiniView } from "@/shared/protocol";
import { ReactionBar, type Buzz, type Emit, type Note } from "./shared";
import { BetweenClues } from "./Between";
import { LobbyWait } from "./Lobby";
import { NoTeamBuzzer, TeamPicker, needsTeam } from "./Team";
import { AllPlayPlayer, DdWagerCard, FinalPlayer, Finished, VoteCard } from "./lazyParts";

export function PlayerStage({ view, mini, emit, buzz, pressed, opening, note, now, onFlash }: { view: GameView; mini: MiniView | null; emit: Emit; buzz: Buzz; pressed: boolean; opening: Opening | null; note: Note; now: () => number; onFlash: (s: string) => void }) {
  // Before the game, and during a break in the middle of it, the phone is in the lobby.
  if (view.phase === "lobby" || view.onBreak) return <LobbyWait view={view} mini={mini} emit={emit} now={now} />;
  // Reactions stay out of the way while a clue is live so nobody mis-taps the buzzer.
  const quiet =
    view.phase === "board" ||
    view.phase === "finished" ||
    (view.phase === "clue" && view.clue?.stage === "revealed") ||
    (view.phase === "final" && ["closed", "reveal", "done"].includes(view.final?.stage ?? ""));
  const c = view.clue;
  const myDdWager = !!c?.dailyDouble && c.dailyDouble.wager === null && !!view.me?.contestantId && c.dailyDouble.contestantId === view.me.contestantId;
  const teamless = needsTeam(view);
  return (
    <>
      {teamless && view.phase !== "finished" && <div className="mb-3"><TeamPicker view={view} emit={emit} /></div>}
      {view.vote && (
        <Suspense fallback={null}>
          <VoteCard key={`${view.vote.kind}:${view.vote.contestantId}:${view.vote.endsAt}`} view={view} emit={emit} now={now} />
        </Suspense>
      )}
      {myDdWager ? (
        <Suspense fallback={null}>
          <DdWagerCard key={c!.id} view={view} emit={emit} />
        </Suspense>
      ) : view.phase === "final" ? (
        // These three are fetched apart from the page (lazyParts.tsx) and ahead of need, so the
        // empty fallback shows only on a phone that loads the page straight into one of them.
        <Suspense fallback={null}>
          <FinalPlayer view={view} emit={emit} now={now} />
        </Suspense>
      ) : view.phase === "finished" ? (
        <Suspense fallback={null}>
          <Finished view={view} />
        </Suspense>
      ) : view.clue?.allPlay ? (
        <Suspense fallback={null}>
          <AllPlayPlayer key={view.clue.id} view={view} emit={emit} now={now} />
        </Suspense>
      ) : view.phase === "board" && !view.clue ? (
        <BetweenClues view={view} emit={emit} />
      ) : view.vote?.canVote ? null : teamless && c?.stage !== "revealed" ? (
        <NoTeamBuzzer view={view} />
      ) : (
        <Buzzer view={view} press={buzz} sent={pressed} opening={opening} note={note} now={now} onFlash={onFlash} />
      )}
      {view.settings.reactions && quiet && <ReactionBar emit={emit} />}
    </>
  );
}

/** The clue's picture, sized so the buzzer stays on screen. Other media stays on the big screen. */
export function CluePhoto({ media }: { media: Media | null | undefined }) {
  if (media?.type !== "image") return null;
  return <MediaView media={media} className="mx-auto mt-2 max-h-40 rounded" />;
}

/** `sent`: this phone has a press in the race that is on, and nobody is known to have got in yet. */
/** The buzzers of this clue open at `at` (performance.now() time), a moment from now. */
export type Opening = { clue: string; at: number };
/** Chrome and browsers built on it (see the buzzer's lighting, below). */
const LEADS_BY_A_FRAME = typeof navigator !== "undefined" && ("userAgentData" in navigator || /\bChrome\//.test(navigator.userAgent));
/** One frame at 60 a second. A screen that refreshes faster has shorter frames, and gets a shorter lead. */
const MAX_LIGHT_LEAD_MS = 16;

/**
 * How long this screen's frames are, in ms (0: not measured yet). Measured when a clue comes up
 * and when someone gets in, so it is known the moment an opening is announced: after a wrong
 * answer the notice is short, and a phone on a slow link has no time left to measure. Without
 * this, that phone would light a frame behind one on a quick link.
 */
let frameMs = 0;
let framing = false;
function measureFrames() {
  if (framing || typeof requestAnimationFrame !== "function") return;
  framing = true;
  const gaps: number[] = [];
  let last = 0;
  const step = (t: number) => {
    if (last) gaps.push(t - last);
    last = t;
    if (gaps.length < 6) return void requestAnimationFrame(step);
    framing = false;
    // The first gap can be short (frames start up at any point of one). Of the rest, the second
    // shortest: a busy page stretches gaps and never shrinks them, and too long a lead would
    // show the light early.
    frameMs = gaps.slice(1).sort((a, b) => a - b)[1];
  };
  requestAnimationFrame(step);
}
const leadFor = (frame: number) => Math.max(0, Math.min(MAX_LIGHT_LEAD_MS, frame - 1));

function Buzzer({ view, press, sent, opening, note, now, onFlash }: { view: GameView; press: Buzz; sent: boolean; opening: Opening | null; note: Note; now: () => number; onFlash: (s: string) => void }) {
  const me = view.me!;
  const c = view.clue;
  const [pressed, setPressed] = useState(false);
  const lockLeft = useCountdown(me.lockedUntil > now() ? me.lockedUntil : null, now);
  const lastBuzz = useRef(0);

  const buzz = useCallback(async (eventTime?: number) => {
    const t = Date.now();
    if (t - lastBuzz.current < 150) return;
    lastBuzz.current = t;
    // The press leaves before anything else is done: the buzz in the hand and the sound can follow it.
    // The button answers the thumb at once (`sent`); the server's word follows.
    const going = press(eventTime);
    haptic(35);
    if (view.settings.sound.playerBuzzSound) {
      void sound().unlock().then(() => sound().play("buzz", view.players.find((p) => p.id === me.playerId)?.index ?? 0));
    }
    const res = await going;
    if (res.ok && res.data?.locked && !res.data.first) onFlash("Too early! Wait for the host to open buzzers");
  }, [press, me.playerId, onFlash, view.players, view.settings.sound.playerBuzzSound]);

  const answeringMe = c?.answering === me.playerId;
  const answeringOther = c?.answering && !answeringMe;
  const attempted = !!c && !!me.contestantId && c.attempted.includes(me.contestantId) && !view.settings.allowRebuzz;
  const locked = (lockLeft ?? 0) > 0;

  // A tap in the hand when it is time to act: buzzers just opened, or it is your turn to answer.
  const canPress = !!c && !c.dailyDouble && c.stage === "open" && !c.answering && !attempted && !view.paused;
  const alertSound = view.settings.sound.playerBuzzSound;
  /** The alert sound already set to play at the opening of this clue (see below). */
  const cued = useRef<{ clue: string; stop: () => void } | null>(null);
  useEffect(() => {
    if (!canPress) return;
    // Strong enough to feel in a pocket (Android), a system tap on iPhone (iOS 18+), and the ping.
    haptic([90, 50, 90]);
    if (alertSound && sound().unlocked && cued.current?.clue !== c?.id) sound().play("phoneOpen");
    cued.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening, not per clue change
  }, [canPress, alertSound]);
  useEffect(() => {
    if (answeringMe) haptic([70, 40, 70]);
  }, [answeringMe]);

  // How the race went, in the times the server judged by: yours, and the gap to the other one.
  const times = buzzTimes(c);
  const mine = times.find((b) => b.playerId === me.playerId);
  const winner = c?.answering ? times.find((b) => b.playerId === c.answering) : undefined;
  const runnerUp = answeringMe ? times.find((b) => b.playerId !== me.playerId) : undefined;

  let label = "Waiting for a clue…";
  let detail = "";
  let tone = "bg-neutral-700 text-white/50";
  let enabled = false;
  let sub: string | null = null;
  const myBuzz = !!c && c.buzzes.some((b) => b.playerId === me.playerId);
  if (view.paused) label = "Paused";
  else if (c?.dailyDouble) label = `Daily Double for ${contestantName(view, c.dailyDouble.contestantId)}`;
  else if (c) {
    if (c.stage === "revealed") label = "Answer revealed";
    else if (answeringMe) {
      label = "You're in! Answer now";
      if (mine && c.openedAt !== null) detail = `${mine.ms} ms${runnerUp ? ` · ${Math.max(0, runnerUp.ms - mine.ms)} ms ahead of ${playerName(view, runnerUp.playerId)}` : ""}`;
      tone = "bg-gold text-black podium-buzzed";
    } else if (answeringOther) {
      label = `Locked — ${playerName(view, c.answering)} buzzed in`;
      if (mine && winner) detail = `${Math.max(0, mine.ms - winner.ms)} ms ahead of you`;
      tone = "bg-neutral-800 text-white/60";
      // Still let them press, only to log their time for the TV and the results: the server
      // never hands the clue to a late press (a wrong answer starts a fresh race).
      if (!myBuzz && !attempted && c.openedAt !== null) {
        label = `${playerName(view, c.answering)} was first`;
        sub = "Tap anyway to log your time";
        tone = "bg-neutral-700 text-white/80";
        enabled = true;
      }
    } else if (attempted) label = "You already answered this one";
    else if (locked) {
      label = "Too early — locked";
      tone = "bg-red-900 text-white/70";
    } else if (c.stage === "open" && sent) {
      // Pressed, and the press is with the server: no dead moment while it decides.
      label = "Buzzed!";
      tone = "bg-gold/80 text-black";
    } else if (c.stage === "open") {
      label = c.steal ? "STEAL!" : "BUZZ!";
      if (c.steal) sub = "They got it wrong. Buzz to steal it";
      tone = c.steal ? "bg-orange-500 text-black anim-buzz-ready" : "bg-red-600 text-white anim-buzz-ready";
      enabled = true;
    } else {
      label = "Get ready…";
      tone = "bg-[var(--board)] text-white";
      enabled = true; // pressing early triggers the lockout penalty, like the real thing
    }
  }

  // The buzzers open in a moment, and this phone may press. The page is told a little ahead, so
  // the button can light at the instant itself by an animation the browser runs on its own. A
  // slow phone, or a page that is busy just then (drawing, tidying memory), lights when a fast
  // idle one does; before, it lit as much later as its page took. The alert sound is set on the
  // sound hardware's clock the same way. The state follows and the real lit button takes over.
  // (Also after a wrong answer, when the buzzers open again: the button is still "Locked" until that instant.)
  const lightAt = opening && c && opening.clue === c.id && (c.stage === "reading" ? enabled : c.stage === "answering" && !answeringMe) && !locked && !view.paused ? opening.at : null;
  const litRef = useRef<HTMLSpanElement>(null);
  const stealNext = c?.stage === "answering" && view.settings.stealSec > 0;
  useLayoutEffect(() => {
    const el = litRef.current;
    if (lightAt === null || !el || typeof el.animate !== "function") return;
    // The animation's clock must be the page's clock, or its moment is not ours.
    const clock = document.timeline?.currentTime;
    if (typeof clock !== "number" || Math.abs(clock - performance.now()) > 50) return void note("no-anim", typeof clock === "number" ? Math.round(clock - performance.now()) : null);
    const anim = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1, fill: "both" });
    // Chrome and its kin draw an animation as it stands at the start of a frame, and that frame
    // reaches the glass one frame later. Started one frame ahead, the light reaches the glass at
    // the first refresh at or after the moment, never before it. The frame's length is measured
    // ahead of need (measureFrames) and again here while the animation waits, if there is time.
    // Other browsers get no head start: how they time a frame is not known, and a light that
    // shows early would be worse than one a frame late.
    let raf = 0;
    let last = 0;
    let lead = LEADS_BY_A_FRAME && frameMs ? leadFor(frameMs) : 0;
    anim.startTime = lightAt - lead;
    // For the record: the light is set, this far ahead, with this head start, on frames this long.
    note("anim", Math.round(lightAt - performance.now()), Math.round(lead * 10) / 10, Math.round(frameMs * 10) / 10);
    const gaps: number[] = [];
    const measure = (t: number) => {
      raf = 0;
      // The first gap is skipped: frames start up at any point of one, so it can be short.
      if (last && gaps.push(t - last) > 2) {
        // The middle one, and of two the shorter: a frame that was dropped reads as a long gap, and a lead too long shows the light early.
        const usual = gaps.slice(1).sort((a, b) => a - b)[(gaps.length - 2) >> 1];
        const next = leadFor(usual);
        // Not in the last moments: a change that lands late would do more harm than the lead does good.
        if (Math.abs(next - lead) > 0.5 && performance.now() < lightAt - 30) anim.startTime = lightAt - (lead = next);
      }
      last = t;
      if (gaps.length < 6 && performance.now() < lightAt - 40) raf = requestAnimationFrame(measure);
    };
    if (LEADS_BY_A_FRAME) raf = requestAnimationFrame(measure);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      anim.cancel();
      // For the record: when the page's own next frame began, counted from the instant. Asked
      // for only now, with the instant past and the real button on its way to the screen. A
      // frame asked for before the instant makes the browser wait for the page with every frame,
      // and a page that is busy just then would light a frame later (measured: bench:light).
      if (performance.now() >= lightAt) requestAnimationFrame((t) => note("frame", Math.round((t - lightAt) * 10) / 10, Math.round(lead * 10) / 10));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- note never changes
  }, [lightAt]);
  const stage = c?.stage;
  const clueId = c?.id;
  useEffect(() => {
    if (LEADS_BY_A_FRAME && (stage === "reading" || stage === "answering")) measureFrames();
  }, [clueId, stage]);
  const openingClue = lightAt === null ? null : c!.id;
  useEffect(() => {
    if (lightAt === null || openingClue === null) {
      // Called off before the buzzers opened: no sound for it.
      if (cued.current && !canPress) {
        cued.current.stop();
        cued.current = null;
      }
      return;
    }
    if (alertSound && sound().unlocked) cued.current = { clue: openingClue, stop: sound().playIn("phoneOpen", lightAt - performance.now()) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- set once per opening
  }, [lightAt, openingClue]);
  // The clue went away with the sound still waiting for its moment: no sound for an opening that never came.
  // (Once the buzzers have opened there is nothing left here to stop.)
  useEffect(
    () => () => {
      cued.current?.stop();
      cued.current = null;
    },
    [],
  );
  // Lit by the overlay while the state has yet to say so (a page that is busy at that moment): a
  // press made from the instant on counts, as the button shows. `t` is the input event's time.
  const litBy = (t: number) => lightAt !== null && (t > 0 && t <= performance.now() ? t : performance.now()) >= lightAt;

  // A player at a keyboard (a laptop at the table, a remote player) buzzes with Space or Enter.
  useEffect(() => {
    if (!enabled && lightAt === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || (e.code !== "Space" && e.code !== "Enter") || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      if (!enabled && !litBy(e.timeStamp)) return;
      e.preventDefault();
      void buzz(e.timeStamp);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- litBy changes only with lightAt
  }, [enabled, lightAt, buzz]);

  return (
    <div className="flex flex-1 flex-col gap-4">
      {c && !c.dailyDouble && (
        <div className="rounded-xl bg-[var(--board)] p-3 text-center">
          <div className="text-xs uppercase text-white/60">{c.practice ? "Practice · no points" : <>{c.category} · ${c.value}</>}</div>
          {/* With large text set on the phone, a long clue scrolls in its box: the button stays on the screen. */}
          <div className={`mt-1 max-h-[30dvh] overflow-y-auto ${c.stage === "revealed" ? "text-sm text-white/70" : "text-base text-white/90"}`}>{c.text}</div>
          {c.stage === "revealed" && <div className="clue-text mt-2 text-lg text-gold">{c.answer}</div>}
          {/* Photos only: sound and video play on the big screen, not on every phone at once. */}
          <CluePhoto media={c.stage === "revealed" ? (c.answerMedia ?? c.media) : c.media} />
        </div>
      )}
      {view.timer && (c?.answering || c?.steal) && <TimerBar startedAt={view.timer.startedAt} endsAt={view.timer.endsAt} now={now} />}
      {/* Nothing to press once the answer is out: show the standings instead of a dead button. */}
      {c?.stage === "revealed" && !c.dailyDouble ? <BetweenClues view={view} /> : (
      <button
        type="button"
        data-buzzer
        disabled={!enabled && lightAt === null}
        onPointerDown={(e) => {
          e.preventDefault();
          if (!enabled && !litBy(e.timeStamp)) return;
          void buzz(e.timeStamp);
          setPressed(true);
        }}
        onPointerUp={() => setPressed(false)}
        onPointerLeave={() => setPressed(false)}
        onContextMenu={(e) => e.preventDefault()}
        className={`relative flex min-h-[50vh] flex-1 items-center justify-center rounded-[2rem] border-4 border-black/25 text-center text-4xl font-black uppercase transition-transform duration-75 select-none [touch-action:manipulation] [-webkit-touch-callout:none] ${tone} ${pressed ? "translate-y-1 scale-[0.97] shadow-none" : "shadow-[inset_0_-0.7rem_0_rgba(0,0,0,0.28),inset_0_0.35rem_0_rgba(255,255,255,0.16)]"}`}
      >
        <span className="px-6">
          {label}
          {sub && <span className="mt-2 block text-base font-semibold normal-case opacity-75">{sub}</span>}
          {detail && <span className="mt-3 block text-base font-semibold normal-case tracking-normal opacity-75">{detail}</span>}
        </span>
        {lightAt !== null && (
          // After a wrong answer with a steal on, the button that follows says "STEAL!": the light matches it.
          <span ref={litRef} aria-hidden data-lit-at={Math.round(lightAt)} className={`pointer-events-none absolute -inset-1 flex items-center justify-center rounded-[2rem] border-4 border-black/25 opacity-0 [will-change:opacity] ${stealNext ? "bg-orange-500 text-black" : "bg-red-600 text-white"}`}>
            <span className="px-6">{stealNext ? "STEAL!" : "BUZZ!"}</span>
          </span>
        )}
      </button>
      )}
    </div>
  );
}
