"use client";

import { useEffect, useRef, useState } from "react";
import { useGame } from "@/client/useGame";
import { sound } from "@/client/sound";
import { useClueFont } from "@/client/warmFont";
import { useWakeLock } from "@/client/useWakeLock";
import type { GameView } from "@/engine/views";
import type { FxEvent, MiniView, PresenceView } from "@/shared/protocol";
import { AwayBanner, PresenceContext, StreakCallout, VoteBanner, WatchingContext, useReadAloud } from "./extras";
import { ConnBanner, useBoardTheme } from "@/components/game";
import { CodeEntry } from "@/components/CodeEntry";
import { Lobby } from "./Lobby";
import { BoardGrid, RoundDone } from "./Board";
import { ClueScreen } from "./Clue";
import { WithPodiums } from "./Podiums";
import { FinalScreen } from "./Final";
import { WinnerScreen } from "./Winner";
import { ScoresOverlay, Announcement, PausedOverlay, BrbScreen, SoundPrompt, FullscreenButton, usePointerIdle } from "./Overlays";

/**
 * The big screen. The same screen also serves two other uses:
 *  - mode "watch": the /watch link, for someone following along on their own device. It does
 *    not count as the room's display, starts silent, and never shows the join QR.
 *  - obs: a browser source in streaming software, where nobody can click. Sound starts by
 *    itself (or stays off with mute) and the fullscreen button and cursor are hidden.
 */
export default function DisplayClient({ code: opened, mode = "display", obs = false, mute = false }: { code: string; mode?: "display" | "watch"; obs?: boolean; mute?: boolean }) {
  const watching = mode === "watch";
  // The game on this screen. It starts as the one in the address and changes when the host plays
  // again: moving on without loading the page anew keeps the sound and the full screen, which a
  // browser only gives in answer to a click.
  const [code, setCode] = useState(opened);
  const [soundOn, setSoundOn] = useState(false);
  // Ask for the click only when the browser has not let the sound start by itself.
  const [askSound, setAskSound] = useState(false);
  // The first press also takes the screen full screen. After that it is up to whoever is there.
  const [hadSound, setHadSound] = useState(false);
  const idle = usePointerIdle();
  // This screen was asked to play sound and cannot (some TV browsers): stop asking for the click.
  const [noSound, setNoSound] = useState(false);
  useWakeLock();
  const viewRef = useRef<GameView | null>(null);

  const [reactions, setReactions] = useState<{ key: number; emoji: string; x: number; name: string }[]>([]);
  const reactionKey = useRef(0);

  const [judgeFlash, setJudgeFlash] = useState<{ key: number; good: boolean } | null>(null);
  const [jumpers, setJumpers] = useState<{ key: number; name: string }[]>([]);
  const flashKey = useRef(0);

  const [caption, setCaption] = useState<{ key: number; text: string } | null>(null);
  const captionKey = useRef(0);
  const say = (text: string) => {
    const key = ++captionKey.current;
    setCaption({ key, text });
    setTimeout(() => setCaption((c) => (c?.key === key ? null : c)), 3200);
  };

  const onFx = (fx: FxEvent) => {
    const v = viewRef.current;
    if (v?.settings.captions && fx.cue !== "react") {
      const who = fx.playerId ? (v.players.find((p) => p.id === fx.playerId)?.name ?? "A player") : "";
      const text = fx.cue === "sfx" ? `[${fx.id ?? "sound"}]` : fx.cue === "buzz" ? `[buzz] ${who} buzzed in` : fx.cue === "join" ? `[chime] ${who} joined` : CAPTIONS[fx.cue];
      if (text) say(text);
    }
    if (fx.cue === "react") {
      if (!fx.id || v?.settings.reactions === false) return;
      const key = ++reactionKey.current;
      const name = v?.players.find((p) => p.id === fx.playerId)?.name ?? "";
      setReactions((list) => [...list.slice(-40), { key, emoji: fx.id!, x: 4 + Math.random() * 88, name }]);
      setTimeout(() => setReactions((list) => list.filter((r) => r.key !== key)), 3600);
      return;
    }
    if (fx.cue === "earlyBuzz" && v?.phase === "clue") {
      const key = ++flashKey.current;
      const name = v.players.find((p) => p.id === fx.playerId)?.name ?? "Someone";
      setJumpers((list) => [...list.filter((j) => j.name !== name).slice(-2), { key, name }]);
      setTimeout(() => setJumpers((list) => list.filter((j) => j.key !== key)), 2200);
    }
    if (fx.cue === "correct" || fx.cue === "incorrect") {
      const key = ++flashKey.current;
      setJudgeFlash({ key, good: fx.cue === "correct" });
      setTimeout(() => setJudgeFlash((f) => (f?.key === key ? null : f)), 1000);
    }
    const idx = fx.playerId ? (v?.players.find((p) => p.id === fx.playerId)?.index ?? 0) : undefined;
    if (fx.cue === "sfx" && fx.id) sound().play(fx.id);
    else sound().play(fx.cue, idx);
  };

  const { view, presence, mini, status, error, emit, now } = useGame({
    role: "display",
    code,
    watch: watching,
    onFx,
    onRedirect: (next) => {
      window.history.replaceState(null, "", `/${watching ? "watch" : "display"}/${next}${window.location.search}`);
      setCode(next);
    },
  });

  // Try the sound without a click. Streaming software may always play it, and so may a browser
  // that has played this site's sound before (after a reload, say). It can also leave the
  // question open for good, so the prompt does not wait for an answer.
  useEffect(() => {
    if (mute || (watching && !obs)) return;
    void sound().unlock().then((ok) => ok && setSoundOn(true));
    const t = setTimeout(() => setAskSound(true), 400);
    return () => clearTimeout(t);
  }, [obs, mute, watching]);
  useEffect(() => {
    if (soundOn) setHadSound(true);
  }, [soundOn]);
  // The browser can stop a page's audio on its own (another app takes the sound, the device
  // dozes). Wake it; if it stays stopped, say so: the prompt for a click comes back.
  useEffect(() => {
    if (!soundOn || watching) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = sound().watch((running) => {
      if (timer) clearTimeout(timer);
      if (running) return;
      void sound().unlock();
      timer = setTimeout(() => !sound().unlocked && setSoundOn(false), 1500);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [soundOn, watching]);
  // Tell the hosts whether this screen can be heard, so their own device plays the sounds when it cannot.
  // Again for each game: the status stays "online" through a move, so it is the new game's first
  // state that says its connection is up.
  const room = view?.code;
  useEffect(() => {
    if (status !== "online" || watching || mute) return;
    void emit("display:sound", { on: soundOn });
  }, [status, soundOn, watching, mute, emit, room]);
  useBoardTheme(view?.theme);
  useClueFont();
  viewRef.current = view;

  useEffect(() => {
    if (view) sound().apply(view.settings.sound);
  }, [view?.settings.sound]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Time's up" when any timer hits zero (once per timer). One timeout set for that moment: a
  // tick here would redraw the whole screen ten times a second for as long as a timer runs.
  const timerEnd = view?.timer?.endsAt ?? null;
  const firedFor = useRef<number | null>(null);
  useEffect(() => {
    // Long over: a break whose countdown ran out, seen by a screen that has just been opened.
    if (!timerEnd || timerEnd - now() < -2000) return;
    const t = setTimeout(() => {
      const v = viewRef.current;
      if (firedFor.current === timerEnd || v?.timer?.endsAt !== timerEnd) return;
      firedFor.current = timerEnd;
      if (v.timer.label !== "final") sound().play("timesUp");
      if (v.settings.captions) say("[beeps] Time is up");
    }, Math.max(0, timerEnd - now()));
    return () => clearTimeout(t);
  }, [timerEnd, now]);

  // Upbeat original loop while the room fills (and during a break); it stops the moment the game is on.
  const inLobby = view?.phase === "lobby" || !!view?.onBreak;
  useEffect(() => {
    if (!soundOn || !inLobby) return;
    sound().startLobbyMusic();
    return () => sound().stopMusic();
  }, [soundOn, inLobby]);

  if (!view && status === "error") return <NoGame code={code} error={error} target={watching ? "/watch" : "/display"} form={!obs} />;
  if (!view) {
    return (
      <Shell>
        <ConnBanner status={status} error={error} />
        <div className="grid h-full place-items-center text-[4vmin] text-white/70">Connecting to game…</div>
      </Shell>
    );
  }

  if (watching && !view.settings.spectators) {
    return (
      <Shell>
        <div className="grid h-full place-items-center p-[4vmin] text-center">
          <div>
            <div className="text-[9vmin]">🙈</div>
            <div className="cat-text text-[5vmin]">Watching is turned off for this game</div>
            <p className="mt-[1vmin] text-[2.6vmin] text-white/70">The host can turn the watch link back on in Settings.</p>
          </div>
        </div>
      </Shell>
    );
  }

  const game = view.gameId ?? view.code;
  const announceAt = view.screen !== "none" || view.phase === "lobby" || view.phase === "finished" ? "top" : view.onBreak ? "footer" : "podiums";
  return (
    <Shell hideCursor={obs || idle} watching={watching}>
      <WatchingContext.Provider value={watching}>
      <PresenceContext.Provider value={presence}>
      <ReadAloud view={view} enabled={soundOn && !watching} />
      <ConnBanner status={status} error={error} />
      {watching && (
        <WatchBar
          code={code}
          canJoin={view.settings.audience}
          soundOn={soundOn}
          onSound={async () => {
            if (soundOn) await sound().suspend();
            else await sound().unlock();
            setSoundOn(!soundOn);
          }}
        />
      )}
      {/* A new game starts with a fresh stage, whatever the last one was in the middle of. */}
      <div className="min-h-0 flex-1">
        <Stage key={game} view={view} now={now} presence={presence} mini={mini} />
      </div>
      {view.vote && (view.phase === "clue" || view.phase === "final") && <VoteBanner key={view.vote.endsAt} view={view} now={now} />}
      {view.phase !== "lobby" && view.phase !== "finished" && <AwayBanner view={view} />}
      {view.phase !== "lobby" && <StreakCallout key={`streaks:${game}`} view={view} />}
      {jumpers.length > 0 && view.phase === "clue" && (
        <div className="pointer-events-none fixed inset-x-0 top-[7vmin] z-30 flex flex-col items-center gap-[1vmin]" role="status" aria-live="polite">
          {jumpers.map((j) => (
            <div key={j.key} className="anim-jump rounded-full bg-red-600/90 px-[2.4vmin] py-[0.8vmin] text-[2.6vmin] font-bold text-white shadow-xl">
              🚫 {j.name} jumped the gun!
            </div>
          ))}
        </div>
      )}
      {judgeFlash && (
        <div key={judgeFlash.key} className={`anim-judge pointer-events-none fixed inset-0 z-20 ${judgeFlash.good ? "judge-good" : "judge-bad"}`} aria-hidden />
      )}
      {caption && (
        <div key={caption.key} className="anim-pop pointer-events-none fixed bottom-[3vmin] left-1/2 z-30 -translate-x-1/2 rounded-[1vmin] bg-black/85 px-[2.4vmin] py-[1vmin] text-[2.8vmin] watch:text-[max(12px,2.8vmin)] font-semibold text-white" role="status" aria-live="polite">
          {caption.text}
        </div>
      )}
      {view.screen === "scores" && <ScoresOverlay view={view} />}
      {view.announcement && <Announcement key={view.announcement.at} text={view.announcement.text} at={announceAt} />}
      {/* Above the scoreboard, "be right back" and blank screens, so the room can still react. */}
      {(
        <div className="pointer-events-none fixed inset-0 z-50 overflow-hidden" aria-hidden>
          {reactions.map((r) => (
            <div key={r.key} className="anim-react absolute bottom-0 flex flex-col items-center" style={{ left: `${r.x}%` }}>
              <span className="text-[7vmin] leading-none drop-shadow-lg">{r.emoji}</span>
              {r.name && <span className="mt-[0.4vmin] rounded-full bg-black/45 px-[1vmin] text-[1.5vmin] text-white/85">{r.name}</span>}
            </div>
          ))}
        </div>
      )}
      {view.paused && view.screen === "none" && <PausedOverlay />}
      {view.screen === "brb" && <BrbScreen view={view} now={now} />}
      {view.screen === "blank" && <div className="fixed inset-0 z-40 bg-black" />}
      {askSound && !soundOn && !noSound && !watching && !obs && (
        <SoundPrompt full={!hadSound} centre={view.settings.hideCode} onUnlock={(ok) => (ok ? setSoundOn(true) : setNoSound(true))} />
      )}
      {noSound && !soundOn && (
        <button type="button" onClick={async () => (await sound().unlock()) && setSoundOn(true)} className="fixed left-[1.5vmin] top-[1.5vmin] z-[60] rounded-[1vmin] bg-black/70 px-[1.4vmin] py-[0.6vmin] text-[1.9vmin] text-white/80 ring-1 ring-white/20">
          🔇 This screen cannot play sound. The host&apos;s device plays it instead. Click to try again.
        </button>
      )}
      {!obs && <FullscreenButton idle={idle} />}
      </PresenceContext.Provider>
      </WatchingContext.Provider>
    </Shell>
  );
}

/** The code box as big as a TV wants it, seen from the sofa. */
const BIG_FORM = "[&_input]:text-[max(2.25rem,9vmin)] [&_button]:text-[max(1.125rem,3.4vmin)]";

/** Text shown for each sound cue when captions are on. */
const CAPTIONS: Record<string, string> = {
  boardFill: "[chimes] The board fills in",
  clueOpen: "[whoosh] Clue opened",
  buzzersOpen: "[tone] Buzzers are open",
  dailyDouble: "[fanfare] Daily Double",
  correct: "[ding] Correct",
  incorrect: "[buzzer] Incorrect",
  reveal: "[chime] Answer revealed",
  roundTransition: "[fanfare] Next round",
  finalStart: "[chords] Final round",
  think: "[music] Thinking music",
  finalReveal: "[swish] Reveal",
  finalWager: "[rising tones] Wager",
  gameOver: "[fanfare] Game over",
  announce: "[chime] Announcement",
  steal: "[siren] Steal! Anyone can buzz",
  vote: "[tone] Vote on your phones",
};

function ReadAloud({ view, enabled }: { view: GameView; enabled: boolean }) {
  useReadAloud(view, enabled);
  return null;
}

function Shell({ children, hideCursor, watching }: { children: React.ReactNode; hideCursor?: boolean; watching?: boolean }) {
  return <main data-watching={watching || undefined} className={`relative flex h-dvh flex-col w-screen select-none overflow-hidden bg-[var(--board-edge)] text-white ${hideCursor ? "cursor-none" : ""}`}>{children}</main>;
}

/** No such game: say so, with a box to put the code right (a TV remote is no way to edit an address). */
function NoGame({ code, error, target, form }: { code: string; error: string | null; target: string; form: boolean }) {
  const typed = /^[A-Z0-9]{4,6}$/.test(code);
  const missing = !error || /not found/i.test(error);
  return (
    <main className="grid min-h-dvh place-items-center bg-[var(--board-edge)] p-6 text-center text-white">
      <div className="w-[min(92vw,max(24rem,80vmin))]">
        <h1 className="mb-[1vmin] text-[max(1.5rem,5vmin)] leading-tight font-bold">{!missing ? error : typed ? `No game with code ${code}` : "This link does not lead to a game any more"}</h1>
        <p className="mb-[3vmin] text-[max(1rem,2.8vmin)] text-white/70">Check the code on the host&apos;s screen.</p>
        {form && (
          <div className={BIG_FORM}>
            <CodeEntry key={code} target={target} cta="Open" initial={typed ? code : ""} />
          </div>
        )}
      </div>
    </main>
  );
}

/** Spectator controls: their own sound switch, and a way into the audience. A row of its own, so it covers nothing. */
function WatchBar({ code, canJoin, soundOn, onSound }: { code: string; canJoin: boolean; soundOn: boolean; onSound: () => void }) {
  return (
    <div className="relative z-50 flex shrink-0 items-center justify-center gap-2 whitespace-nowrap bg-black/60 px-2 py-1 text-sm text-white/80">
      <span>👀 Watching</span>
      <button type="button" onClick={onSound} aria-pressed={soundOn} className="rounded bg-white/15 px-3 py-1 hover:bg-white/25 pointer-coarse:min-h-11 pointer-coarse:inline-flex pointer-coarse:items-center">
        {soundOn ? "🔊 Sound on" : "🔇 Sound off"}
      </button>
      {canJoin && (
        <a href={`/join?code=${code}&audience=1`} className="rounded bg-white/15 px-3 py-1 hover:bg-white/25 pointer-coarse:min-h-11 pointer-coarse:inline-flex pointer-coarse:items-center">
          React and cheer
        </a>
      )}
    </div>
  );
}

function Stage({ view, now, presence, mini }: { view: GameView; now: () => number; presence: PresenceView | null; mini: MiniView | null }) {
  // A break mid-game is the lobby again, with everyone's score on their card.
  if (view.onBreak) return <Lobby view={view} presence={presence} now={now} mini={mini} />;
  switch (view.phase) {
    case "lobby":
      return <Lobby view={view} presence={presence} now={now} mini={mini} />;
    case "board":
      return (
        <WithPodiums view={view} presence={presence}>
          {view.roundComplete ? <RoundDone view={view} /> : <BoardGrid view={view} />}
        </WithPodiums>
      );
    case "clue":
      return (
        <WithPodiums view={view} presence={presence}>
          <ClueScreen view={view} now={now} />
        </WithPodiums>
      );
    case "final":
      return <FinalScreen view={view} now={now} presence={presence} />;
    case "finished":
      return <WinnerScreen view={view} />;
  }
}
