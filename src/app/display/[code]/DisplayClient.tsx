"use client";

import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useGame, useTick } from "@/client/useGame";
import { readingTimeMs } from "@/engine/reading";
import { sound } from "@/client/sound";
import { useClueFont } from "@/client/warmFont";
import { buzzTimes } from "@/client/buzzTimes";
import { useWakeLock } from "@/client/useWakeLock";
import type { GameView } from "@/engine/views";
import { TEAM_COLORS } from "@/shared/lists";
import type { FxEvent, MiniView, PresenceStatus, PresenceView } from "@/shared/protocol";
import { LOBBY_GAME_INFO, PARTY_KINDS } from "@/shared/minigames";
import { Ink } from "@/components/Ink";
import { AwayBadge, AwayBanner, PresenceContext, StreakCallout, VoteBanner, useReadAloud } from "./extras";
import {
  APP_NAME,
  ConnBanner,
  MediaView,
  Signature,
  TimerBar,
  contestantName,
  contestants,
  formatDelta,
  formatScore,
  playerName,
  useAnimatedNumber,
  useCountdown,
  useDelta,
  useOrigin,
  type Contestant, useBoardTheme } from "@/components/game";
import { Qr } from "@/components/Qr";

/**
 * The big screen. The same screen also serves two other uses:
 *  - mode "watch": the /watch link, for someone following along on their own device. It does
 *    not count as the room's display, starts silent, and never shows the join QR.
 *  - obs: a browser source in streaming software, where nobody can click. Sound starts by
 *    itself (or stays off with mute) and the fullscreen button and cursor are hidden.
 */
export default function DisplayClient({ code, mode = "display", obs = false, mute = false }: { code: string; mode?: "display" | "watch"; obs?: boolean; mute?: boolean }) {
  const watching = mode === "watch";
  const [soundOn, setSoundOn] = useState(false);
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
    onRedirect: (next) => window.location.replace(`/${watching ? "watch" : "display"}/${next}${window.location.search}`),
  });

  // Streaming software cannot click "enable sound"; its browser source may play audio unasked.
  useEffect(() => {
    if (!obs || mute) return;
    void sound().unlock().then((ok) => ok && setSoundOn(true));
  }, [obs, mute]);
  // The browser can stop a page's audio on its own (another app takes the sound, the device
  // dozes). Wake it; if it stays stopped, say so: the click-to-enable screen comes back.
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
  useEffect(() => {
    if (status !== "online" || watching || mute) return;
    void emit("display:sound", { on: soundOn });
  }, [status, soundOn, watching, mute, emit]);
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
    if (!timerEnd) return;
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

  if (!view) {
    return (
      <Shell>
        <ConnBanner status={status} error={error} />
        <div className="grid h-full place-items-center text-[4vmin] text-white/70">
          {status === "error" ? (error ?? "Game not found") : "Connecting to game…"}
        </div>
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

  return (
    <Shell hideCursor={obs}>
      <PresenceContext.Provider value={presence}>
      <ReadAloud view={view} enabled={soundOn && !watching} />
      <ConnBanner status={status} error={error} />
      <Stage view={view} now={now} presence={presence} mini={mini} />
      {view.vote && (view.phase === "clue" || view.phase === "final") && <VoteBanner key={view.vote.endsAt} view={view} now={now} />}
      {view.phase !== "lobby" && view.phase !== "finished" && <AwayBanner view={view} />}
      {view.phase !== "lobby" && <StreakCallout view={view} />}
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
        <div key={caption.key} className="anim-pop pointer-events-none fixed bottom-[3vmin] left-1/2 z-30 -translate-x-1/2 rounded-[1vmin] bg-black/85 px-[2.4vmin] py-[1vmin] text-[2.8vmin] font-semibold text-white" role="status" aria-live="polite">
          {caption.text}
        </div>
      )}
      {view.screen === "scores" && <ScoresOverlay view={view} />}
      {view.announcement && <Announcement key={view.announcement.at} text={view.announcement.text} />}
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
      {view.screen === "brb" && <BrbScreen title={view.title} />}
      {view.screen === "blank" && <div className="fixed inset-0 z-40 bg-black" />}
      {!soundOn && !noSound && !watching && !obs && (
        <EnableSound
          onEnable={async () => {
            if (await sound().unlock()) setSoundOn(true);
            else setNoSound(true);
          }}
        />
      )}
      {noSound && !soundOn && (
        <button type="button" onClick={async () => (await sound().unlock()) && setSoundOn(true)} className="fixed left-[1.5vmin] top-[1.5vmin] z-[60] rounded-[1vmin] bg-black/70 px-[1.4vmin] py-[0.6vmin] text-[1.9vmin] text-white/80 ring-1 ring-white/20">
          🔇 This screen cannot play sound. The host&apos;s device plays it instead. Click to try again.
        </button>
      )}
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
      {!obs && <FullscreenButton />}
      </PresenceContext.Provider>
    </Shell>
  );
}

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

function Shell({ children, hideCursor }: { children: React.ReactNode; hideCursor?: boolean }) {
  return <main className={`relative h-dvh w-screen select-none overflow-hidden bg-[var(--board-edge)] text-white ${hideCursor ? "cursor-none" : ""}`}>{children}</main>;
}

/** Spectator controls: their own sound switch, and a way into the audience. */
function WatchBar({ code, canJoin, soundOn, onSound }: { code: string; canJoin: boolean; soundOn: boolean; onSound: () => void }) {
  return (
    <div className="fixed left-1/2 top-[1vmin] z-50 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-lg bg-black/50 px-2 py-1.5 text-sm text-white/80 opacity-60 transition hover:opacity-100 focus-within:opacity-100">
      <span>👀 Watching</span>
      <button type="button" onClick={onSound} aria-pressed={soundOn} className="rounded bg-white/15 px-2 py-0.5 hover:bg-white/25">
        {soundOn ? "🔊 Sound on" : "🔇 Sound off"}
      </button>
      {canJoin && (
        <a href={`/join?code=${code}&audience=1`} className="rounded bg-white/15 px-2 py-0.5 hover:bg-white/25">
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
          <BoardGrid view={view} />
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

// ------------------------------------------------------------------- lobby

/** Deterministic little tilt per card so the wall of names looks hand-pinned, not gridded. */
const TILTS = [-2.2, 1.6, -1.1, 2.4, -1.8, 0.9, 2, -2.6, 1.2, -0.7];

/**
 * The room screen everyone sees while people join: where to go, the room code,
 * and a wall of name cards that pop in as each person finishes drawing theirs.
 */
function Lobby({ view, presence, now, mini }: { view: GameView; presence: PresenceView | null; now: () => number; mini: MiniView | null }) {
  useEffect(() => {
    void loadMiniScreen().catch(() => {});
  }, []);
  const round = mini?.round ?? null;
  // The bigger lobby games take the place of the player cards. The way in stays where it is.
  const stage = !!round && !!PARTY_KINDS[round.kind];
  const origin = useOrigin();
  const joinUrl = `${origin}/join?code=${view.code}`;
  const host = origin.replace(/^https?:\/\//, "");
  // A break in the middle of the game: the same room screen, with scores, leaders first.
  const onBreak = view.onBreak;
  const scoreOf = (p: GameView["players"][number]) => view.scores[(view.settings.mode === "team" ? p.teamId : p.id) ?? ""] ?? 0;
  const here = view.players.filter((p) => !p.removed);
  const list = onBreak ? [...here].sort((a, b) => scoreOf(b) - scoreOf(a)) : here;
  const n = list.length;
  // Mid-game the way in is only shown while people can still use it.
  const canJoin = !onBreak || (view.settings.allowLateJoin && !view.lobbyLocked);
  const showWayIn = !view.settings.hideCode && canJoin;
  // Open seats so the room looks like it is waiting for you.
  const open = view.lobbyLocked || !canJoin ? 0 : n === 0 ? 3 : 1;
  // Nobody in yet and nothing being played: the way in has the screen to itself.
  const alone = n === 0 && !round;
  const wall = useRef<HTMLDivElement>(null);
  const fit = useCardFit(wall, n + open, onBreak ? CARD_RATIO_SCORED : CARD_RATIO);
  const teamOf = (id: string | null) => view.teams.find((t) => t.id === id);

  return (
    <div className="lobby-bg flex h-full flex-col gap-[2vmin] p-[3vmin]">
      <header className="flex items-center gap-[3vmin]">
        <div className="min-w-0 flex-1">
          <div className="cat-text text-[2.6vmin] text-white/60">
            🐷 {APP_NAME}
            {onBreak && <span className="ml-[1.6vmin] rounded-full bg-gold px-[1.4vmin] py-[0.2vmin] text-[2.2vmin] text-black">☕ Break · scores so far</span>}
          </div>
          <h1 className="cat-text truncate text-[5.5vmin] leading-tight text-white">{view.title}</h1>
        </div>
        {!canJoin ? null : view.settings.hideCode ? (
          <div className="flex shrink-0 items-center gap-[2vmin] rounded-[2vmin] bg-black/35 px-[2.6vmin] py-[1.8vmin] shadow-xl ring-1 ring-white/10">
            <span className="text-[5vmin]">🤫</span>
            <div>
              <div className="cat-text text-[3vmin] text-gold">Room code hidden</div>
              <div className="text-[2.1vmin] text-white/70">The host will send you the link to join.</div>
            </div>
          </div>
        ) : null}
      </header>

      <div className="flex min-h-0 flex-1 gap-[3vmin] portrait:flex-col">
      {showWayIn && (
        // The way in, as big as the screen allows: alone in the middle until someone joins,
        // then to one side so the names have room. A lobby game never moves or shrinks it.
        <div className={`flex shrink-0 flex-col items-center justify-center gap-[1.6vmin] ${alone ? "flex-1" : ""}`}>
          <div className="cat-text text-[3.4vmin] text-white">📱 Scan to join</div>
          {origin && (
            <Qr
              value={joinUrl}
              className={`${alone ? "w-[50vmin]" : "w-[38vmin]"} shrink-0 rounded-[2vmin] bg-white p-[1.6vmin] shadow-2xl transition-[width] duration-500 [&>svg]:h-auto [&>svg]:w-full`}
            />
          )}
          <div className="text-center text-[2.2vmin] text-white/70">
            or go to <span className="cat-text text-[2.8vmin] text-gold">{host}/join</span> and enter
          </div>
          <div className="flex gap-[0.8vmin]" aria-label={`Room code ${view.code}`}>
            {view.code.split("").map((ch, i) => (
              <span key={i} className="money grid h-[8vmin] w-[6vmin] place-items-center rounded-[1.2vmin] bg-white text-[6.4vmin] leading-none text-[var(--board-edge)] shadow-lg">
                {ch}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className={`flex min-h-0 min-w-0 flex-1 flex-col gap-[2vmin] ${alone && showWayIn ? "hidden" : ""}`}>
      {stage && round && (
        <GameFit fill min={GAME_WIDE_VMIN[round.kind]}>
          <Suspense fallback={null}>
            <MiniScreen view={view} round={round} now={now} />
          </Suspense>
        </GameFit>
      )}
      <div ref={wall} className={`grid min-h-0 min-w-0 flex-1 place-content-center overflow-hidden ${stage ? "hidden" : ""}`} style={{ gridTemplateColumns: `repeat(${fit.cols}, ${fit.w}px)`, gap: fit.gap, fontSize: fit.w * 0.075 }}>
        {list.map((p) => {
          const color = (view.settings.mode === "team" && teamOf(p.teamId)?.color) || TEAM_COLORS[p.index % TEAM_COLORS.length];
          const away = !p.bot && presence?.players[p.id] !== undefined && presence.players[p.id] !== "online";
          return (
            <div key={p.id} className="anim-pop">
              <div
                className={`anim-bob relative flex flex-col rounded-[0.7em] bg-[var(--board)] p-[0.4em] transition-opacity ${away ? "opacity-45" : ""}`}
                style={{ rotate: `${TILTS[p.index % TILTS.length]}deg`, animationDelay: `${(p.index % 7) * -0.45}s`, boxShadow: `0 0 0 0.2em ${color}, 0 0.5em 1.2em rgba(0,0,0,.45)` }}
              >
                <div className="aspect-[5/2] w-full rounded-[0.45em] bg-[var(--board-deep)] p-[0.2em] text-[1.5em]">
                  <Signature player={p} className="h-full w-full" />
                </div>
                {p.avatar && (
                  <div className="absolute -right-[0.6em] -top-[0.6em] h-[2.9em] w-[2.9em] rounded-full bg-[var(--board-deep)] p-[0.1em]" style={{ boxShadow: `0 0 0 0.15em ${color}` }}>
                    <Ink drawing={p.avatar} className="h-full w-full" />
                  </div>
                )}
                {view.vipId === p.id && (
                  <span className="absolute -left-[0.5em] -top-[0.8em] text-[1.5em] leading-none drop-shadow" title="Can start the game from their phone">
                    👑
                  </span>
                )}
                <div className="mt-[0.3em] flex h-[1.4em] items-center justify-center gap-[0.4em] text-[0.85em] font-semibold leading-none">
                  <span className="h-[0.6em] w-[0.6em] shrink-0 rounded-full" style={{ background: color }} />
                  <span className="truncate">{p.name}</span>
                  {p.bot && <span className="rounded bg-white/15 px-[0.3em] text-[0.8em] font-normal text-white/70">bot</span>}
                  {view.settings.mode === "team" && <span className="truncate font-normal text-white/60">· {teamOf(p.teamId)?.name ?? "no team yet"}</span>}
                  {away && <span className="font-normal text-white/60">· away</span>}
                </div>
                {onBreak && <div className={`money mt-[0.2em] h-[1.1em] text-center text-[1.5em] leading-none ${scoreOf(p) < 0 ? "!text-red-400" : ""}`}>{formatScore(scoreOf(p))}</div>}
              </div>
            </div>
          );
        })}
        {Array.from({ length: open }, (_, i) => (
          <div key={`open${i}`} className="flex flex-col rounded-[0.7em] border-[0.15em] border-dashed border-white/15 p-[0.4em]">
            <div className="grid aspect-[5/2] w-full place-items-center text-[0.9em] text-white/30">{i === 0 ? "Your name here" : ""}</div>
            <div className="mt-[0.3em] h-[1.19em]" />
          </div>
        ))}
      </div>
      {round && !stage && (
        <GameFit>
          <Suspense fallback={null}>
            <MiniScreen view={view} round={round} now={now} />
          </Suspense>
        </GameFit>
      )}
      </div>

      </div>

      <footer className="flex h-[7.4vmin] shrink-0 items-center justify-between gap-[3vmin] text-[2.6vmin] leading-tight [&>div:last-child]:line-clamp-2 [&>div:last-child]:min-w-0 [&>div:last-child]:text-right">
        <div className="shrink-0 whitespace-nowrap text-white/80">
          <span className="money text-[3.6vmin] text-gold">{n}</span> {n === 1 ? "player is" : "players are"} in
          {view.crowd.count + (presence?.spectators ?? 0) > 0 && <span className="text-white/60"> · {view.crowd.count + (presence?.spectators ?? 0)} watching</span>}
        </div>
        {onBreak ? (
          <div className="animate-pulse text-white/70">
            {view.roundComplete ? `${view.rounds[view.roundIndex]?.name ?? "The round"} is done.` : "Taking a break."} The game carries on soon.
            {mini && !round ? ` ${LOBBY_GAME_INFO[mini.kind].emoji} Start ${LOBBY_GAME_INFO[mini.kind].name} from your phone.` : ""}
          </div>
        ) : view.lobbyLocked ? (
          <div className="rounded-full bg-red-600 px-[2vmin] py-[0.6vmin] text-[2.2vmin] font-bold">ROOM LOCKED · starting soon</div>
        ) : (
          <div className="animate-pulse text-white/70">
            {n === 0 ? "Waiting for the first player…" : view.vipId ? `Draw your name to join. 👑 ${list.find((p) => p.id === view.vipId)?.name ?? "The host"} starts when everybody is in.` : `Draw your name to join. The host starts when everybody is in.${mini && !round ? ` ${LOBBY_GAME_INFO[mini.kind].emoji} Bored? Start ${LOBBY_GAME_INFO[mini.kind].name} from your phone.` : ""}`}
          </div>
        )}
      </footer>
      {view.startingAt && <StartCountdown at={view.startingAt} now={now} />}
    </div>
  );
}

/** "Starting in 3… 2… 1…" over the room screen, with a tick each second. */
function StartCountdown({ at, now }: { at: number; now: () => number }) {
  const left = useCountdown(at, now) ?? 0;
  const sec = Math.max(1, Math.ceil(left / 1000));
  useEffect(() => {
    sound().play("tick");
  }, [sec]);
  return (
    <div className="pointer-events-none fixed inset-0 z-10 grid place-items-center bg-black/55">
      <div className="text-center">
        <div className="cat-text text-[5vmin] text-white/85">Get ready! Starting in</div>
        <div key={sec} className="anim-pop money text-[34vmin] leading-none">{sec}</div>
        <div className="text-[2.6vmin] text-white/70">Last chance to join</div>
      </div>
    </div>
  );
}

/** Width / height of one name card, including its label (kept a little generous so tilted cards never clip). */
const CARD_RATIO = 1.62;
/** The same card with a score line under the name (during a break). */
const CARD_RATIO_SCORED = 1.3;

/**
 * Pick the column count and card width that make `count` cards as large as
 * possible inside the element, so 3 players and 300 players both fill the wall.
 */
function useCardFit(ref: React.RefObject<HTMLDivElement | null>, count: number, ratio = CARD_RATIO) {
  const [fit, setFit] = useState({ cols: 3, w: 200, gap: 16 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const W = el.clientWidth;
      const H = el.clientHeight;
      if (!W || !H) return;
      const total = Math.max(1, count);
      let best = { cols: 1, w: 0, gap: 8 };
      for (let cols = 1; cols <= total; cols++) {
        const rows = Math.ceil(total / cols);
        // The gap scales with the card, so solve for the width that fits both ways (gap = 9% of width).
        const byW = W / (cols + (cols + 1) * 0.09);
        const byH = (H / (rows + (rows + 1) * 0.09 * ratio)) * ratio;
        const w = Math.min(byW, byH, Math.min(W, H) * 0.62);
        if (w > best.w) best = { cols, w, gap: w * 0.09 };
      }
      setFit((f) => (f.cols === best.cols && Math.abs(f.w - best.w) < 0.5 ? f : { cols: best.cols, w: Math.floor(best.w), gap: Math.floor(best.gap) }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, count, ratio]);
  return fit;
}

/** The narrowest a lobby game is drawn, in vmin. In less room than this it is drawn this wide and shrunk. */
const GAME_MIN_VMIN = 100;
/** Games with a drawing next to a list need more: the drawing alone is 85 wide. */
const GAME_WIDE_VMIN: Partial<Record<MiniView["kind"], number>> = { doodle: 132, chain: 132 };

/**
 * A lobby game in the room beside the way in. The game takes the room that is left and shrinks
 * to it, so the QR code keeps its place and its size whatever is being played.
 * `fill`: the game has the whole of that room and sits in the middle of it. Otherwise it sits
 * under the player cards and takes at most `share` of the height they have together.
 */
function GameFit({ fill = false, share = 0.62, min = GAME_MIN_VMIN, children }: { fill?: boolean; share?: number; min?: number; children: React.ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0, scale: 1 });
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    const parent = o?.parentElement;
    if (!o || !i || !parent) return;
    const measure = () => {
      const vmin = Math.min(window.innerWidth, window.innerHeight) / 100;
      const room = o.clientWidth;
      if (!room) return;
      const width = Math.max(room, min * vmin);
      const height = i.offsetHeight;
      const tall = fill ? o.clientHeight : parent.clientHeight * share;
      const scale = Math.min(1, room / width, height > 0 && tall > 0 ? tall / height : 1);
      setBox((b) => (b.width === width && b.height === height && Math.abs(b.scale - scale) < 0.005 ? b : { width, height, scale }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(o);
    ro.observe(i);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [fill, share, min]);
  return (
    <div ref={outer} className={`relative min-w-0 overflow-hidden ${fill ? "min-h-0 flex-1" : "w-full shrink-0"}`} style={fill ? undefined : { height: box.height * box.scale }}>
      <div
        ref={inner}
        className="absolute left-1/2"
        style={{ width: box.width || "100%", top: fill ? "50%" : 0, transform: `translate(-50%, ${fill ? "-50%" : "0"}) scale(${box.scale})`, transformOrigin: fill ? "center" : "top center" }}
      >
        {children}
      </div>
    </div>
  );
}

// -------------------------------------------------------------------- board

// The lobby games and the winner's confetti are not part of what the screen needs to start:
// they are fetched once the page is up (the games) or when they are first wanted (the confetti).
const loadMiniScreen = () => import("@/components/minigames/MiniScreen").then((m) => ({ default: m.MiniScreen }));
const MiniScreen = lazy(loadMiniScreen);

/** Rounds whose board this page has already filled in, cell by cell. */
const boardsFilled = new Set<string>();

function BoardGrid({ view }: { view: GameView }) {
  const board = view.board;
  // The cells flip in one after another when a round's board first comes up, over more than a
  // second. Coming back from a clue the board is simply there: the host is waiting to pick.
  const round = `${view.code}:${view.roundIndex}`;
  const untouched = !board?.categories.some((cat) => cat.clues.some((cell) => cell?.used));
  const fill = useMemo(() => untouched && !boardsFilled.has(round), [round]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    boardsFilled.add(round);
  }, [round]);
  if (!board) return null;
  const cols = board.categories.length;
  const rows = board.values.length;
  return (
    <div className="h-full p-[1vmin]">
      <div className="mb-[0.8vmin] text-center text-[2.2vmin] text-white/60 uppercase tracking-widest">{view.rounds[view.roundIndex]?.name}</div>
      <div
        key={view.roundIndex}
        className="grid h-[calc(100%-3.5vmin)] gap-[0.6vmin] bg-black p-[0.6vmin]"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `1.25fr repeat(${rows}, minmax(0, 1fr))` }}
      >
        {board.categories.map((cat, ci) => (
          <div key={cat.id} className={`board-cell grid place-items-center overflow-hidden px-[0.8vmin] text-center ${fill ? "anim-fill" : ""}`} style={fill ? { animationDelay: `${ci * 60}ms` } : undefined}>
            <span className="cat-text" style={{ fontSize: `${Math.min(3.6, 22 / Math.max(cols, 3))}vmin` }}>{cat.name}</span>
          </div>
        ))}
        {Array.from({ length: rows }).flatMap((_, ri) =>
          board.categories.map((cat, ci) => {
            const cell = cat.clues[ri];
            const show = cell && cell.playable && !cell.used;
            return (
              <div key={`${cat.id}-${ri}`} className={`board-cell grid place-items-center ${fill ? "anim-fill" : ""}`} style={fill ? { animationDelay: `${200 + ((ri * cols + ci) * 37) % 900}ms` } : undefined}>
                {show && <span className="money" style={{ fontSize: `${Math.min(7, 40 / Math.max(cols, 4))}vmin` }}>${cell.value}</span>}
              </div>
            );
          }),
        )}
      </div>
    </div>
  );
}

// --------------------------------------------------------------------- clue

function ClueScreen({ view, now }: { view: GameView; now: () => number }) {
  const c = view.clue!;
  const ddPending = c.dailyDouble && c.dailyDouble.wager === null;
  const answering = view.players.find((p) => p.id === c.answering);
  return (
    <div key={c.id} className="board-cell anim-clue relative flex h-full flex-col items-center justify-center gap-[3vmin] p-[5vmin] text-center">
      {!c.dailyDouble && !c.allPlay && <BuzzLights clue={c} now={now} />}
      <div className="absolute left-[3vmin] top-[2vmin] cat-text text-[2.6vmin] text-white/70">
        {c.category} · <span className="text-gold">${c.dailyDouble?.wager ?? c.value}</span>
      </div>
      {ddPending ? (
        <div className="anim-dd">
          <div className="cat-text text-[13vmin] leading-none text-gold">Daily Double!</div>
          <div className="mt-[3vmin] text-[3.5vmin] text-white/80">{contestantName(view, c.dailyDouble!.contestantId)} — make your wager</div>
        </div>
      ) : (
        <>
          {c.dailyDouble && <div className="cat-text text-[3vmin] text-gold">Daily Double · {contestantName(view, c.dailyDouble.contestantId)} wagered ${c.dailyDouble.wager}</div>}
          {c.media && <MediaView media={c.media} autoPlay className="max-h-[42vh] max-w-[85vw] rounded-[1vmin]" />}
          <div className="clue-text max-w-[90vw]" style={{ fontSize: `${clueSize(c.text ?? "", !!c.media) * (c.allPlay?.stage === "judging" ? 0.6 : 1)}vmin` }}>{c.text}</div>
          {c.allPlay && <AllPlayPanel view={view} />}
          {c.stage === "revealed" && (
            <div className="anim-pop mt-[1vmin] rounded-[1.5vmin] bg-black/35 px-[4vmin] py-[2vmin]">
              {c.answerMedia && <MediaView media={c.answerMedia} autoPlay className="mx-auto mb-[1.5vmin] max-h-[30vh] rounded-[1vmin]" />}
              <div className="clue-text text-[5vmin] text-gold">{c.answer}</div>
              {c.nobody && <div className="mt-[1vmin] text-[2.4vmin] text-white/70">Nobody got it</div>}
            </div>
          )}
        </>
      )}
      <div className="absolute inset-x-[10vmin] bottom-[3vmin] flex flex-col items-center gap-[1.2vmin]">
        {c.stage === "open" && !c.allPlay && (c.steal ? (
          <div key="steal" className="anim-open rounded-full bg-orange-500 px-[3vmin] py-[0.8vmin] text-[3.4vmin] font-black text-black">STEAL! Anyone else can buzz</div>
        ) : (
          <div className="anim-open rounded-full bg-green-600/90 px-[2.5vmin] py-[0.6vmin] text-[2.4vmin] font-bold">BUZZERS OPEN</div>
        ))}
        {!c.allPlay && <BuzzTimes view={view} />}
        {answering && c.stage === "answering" && (
          <div key={answering.id} className="anim-name-in cat-text text-[4.2vmin] text-gold drop-shadow-[0_0_2vmin_rgba(255,207,63,0.6)]">
            {answering.name}
          </div>
        )}
        {view.timer && <TimerBar startedAt={view.timer.startedAt} endsAt={view.timer.endsAt} now={now} className="h-[1.2vmin] w-full" />}
      </div>
    </div>
  );
}

/**
 * Everyone who buzzed on this clue, fastest first, with how many milliseconds after the
 * buzzers opened they pressed (latency-corrected, the same times the server judged by).
 */
function BuzzTimes({ view }: { view: GameView }) {
  const c = view.clue!;
  if (c.openedAt === null || !c.buzzes.length) return null;
  const ranked = buzzTimes(c);
  return (
    <div className="flex max-w-full flex-wrap justify-center gap-[1vmin] text-[2.2vmin]" aria-label="Buzz times">
      {ranked.map((b, i) => (
        <span
          key={b.playerId}
          className={`anim-chip flex items-baseline gap-[0.8vmin] rounded-full px-[1.6vmin] py-[0.4vmin] ${i === 0 ? "bg-gold font-bold text-black" : "bg-black/50 text-white"}`}
          style={{ animationDelay: `${i * 40}ms` }}
        >
          <span>{i === 0 ? "⚡" : `${i + 1}.`}</span>
          <span className="max-w-[22vmin] truncate">{playerName(view, b.playerId)}</span>
          <span className="tabular-nums">{b.ms} ms</span>
        </span>
      ))}
    </div>
  );
}

/**
 * Shrinks its content (never below half size) when it is taller than the space it has,
 * so a long Final clue, a big picture or a long answer never runs off a TV.
 */
function FitBox({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ scale: 1, height: 0 });
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const measure = () => {
      const height = i.offsetHeight;
      const room = o.clientHeight;
      const scale = height > room && height > 0 ? Math.max(0.5, room / height) : 1;
      setFit((f) => (Math.abs(f.scale - scale) < 0.005 && f.height === height ? f : { scale, height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(o);
    ro.observe(i);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={outer} className={`flex min-h-0 w-full flex-1 flex-col items-center justify-center overflow-hidden ${className}`}>
      <div
        ref={inner}
        className="flex w-full shrink-0 flex-col items-center gap-[2.5vmin]"
        // The negative margin hands back the space the shrink freed, so centering still works.
        style={fit.scale < 1 ? { transform: `scale(${fit.scale})`, transformOrigin: "top center", marginBottom: -fit.height * (1 - fit.scale) } : undefined}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Light bars down both edges of the clue, like the lights around a studio board:
 * they fill while the clue is being read (when buzzers open automatically),
 * turn solid green the instant buzzers open, and gold while someone answers.
 */
function BuzzLights({ clue, now }: { clue: NonNullable<GameView["clue"]>; now: () => number }) {
  const counting = clue.stage === "reading" && !!clue.autoUnlockAt;
  useTick(80, counting);
  const SEGMENTS = 9;
  let lit = 0;
  let tone = "bg-white/10";
  if (clue.stage === "open") {
    lit = SEGMENTS;
    tone = "bg-green-400 shadow-[0_0_2.5vmin_0.6vmin_rgba(74,222,128,0.85)]";
  } else if (clue.stage === "answering") {
    lit = SEGMENTS;
    tone = "bg-[var(--gold)] shadow-[0_0_2vmin_0.4vmin_rgba(255,207,63,0.7)]";
  } else if (counting) {
    const total = readingTimeMs(clue.text ?? "");
    const frac = 1 - Math.min(1, Math.max(0, (clue.autoUnlockAt! - now()) / total));
    lit = Math.floor(frac * SEGMENTS);
    tone = "bg-white/80 shadow-[0_0_1.2vmin_0.2vmin_rgba(255,255,255,0.5)]";
  }
  if (clue.stage === "revealed") return null;
  const bar = (side: string) => (
    <div className={`absolute inset-y-[2vmin] ${side} flex w-[1.6vmin] flex-col-reverse gap-[0.8vmin]`} aria-hidden>
      {Array.from({ length: SEGMENTS }, (_, i) => (
        <div key={i} className={`flex-1 rounded-full transition-colors duration-100 ${i < lit ? tone : "bg-white/10"}`} />
      ))}
    </div>
  );
  return (
    <>
      {bar("left-[1.2vmin]")}
      {bar("right-[1.2vmin]")}
    </>
  );
}

/** All-play clue: who has answered while writing, then each answer as the host rules on it. */
function AllPlayPanel({ view }: { view: GameView }) {
  const c = view.clue!;
  const ap = c.allPlay!;
  const list = contestants(view);
  if (ap.stage === "writing" && c.stage !== "revealed") {
    return (
      <div>
        <div className="cat-text text-[3.4vmin] text-gold">Everybody plays! Write your answer on your phone</div>
        <SubmittedRow view={view} flags={Object.fromEntries(list.map((x) => [x.id, !!ap.hasAnswer[x.id]]))} label="answered" />
      </div>
    );
  }
  const answered = list.filter((x) => ap.hasAnswer[x.id]);
  if (!answered.length) return <div className="text-[3vmin] text-white/70">Nobody wrote an answer</div>;
  const w = answered.length <= 3 ? 26 : answered.length <= 6 ? 20 : 15;
  return (
    <div className="flex max-w-[94vw] flex-wrap justify-center gap-[1.6vmin]">
      {answered.map((x) => {
        const judged = ap.judged[x.id];
        const shown = !!ap.answers[x.id] || ap.typed[x.id] !== undefined;
        return (
          <div key={x.id} className="relative flex flex-col items-center" style={{ width: `${w}vmin` }}>
            <div
              className={`aspect-[16/9] w-full rounded-[1vmin] bg-[var(--board-deep)] p-[0.6vmin] shadow-xl ring-[0.4vmin] ${
                judged === true ? "ring-green-400" : judged === false ? "ring-red-500/80" : "ring-white/15"
              }`}
            >
              {!shown ? (
                <div className="grid h-full place-items-center text-[4vmin] text-white/40">?</div>
              ) : ap.answers[x.id] ? (
                <Ink drawing={ap.answers[x.id]} className="h-full w-full" />
              ) : (
                <div className="clue-text grid h-full place-items-center px-[0.5vmin] text-[2.2vmin] leading-tight">{ap.typed[x.id] || "(blank)"}</div>
              )}
            </div>
            {judged !== undefined && (
              <div className={`anim-pop absolute right-[-1vmin] top-[-1vmin] grid h-[4.5vmin] w-[4.5vmin] place-items-center rounded-full text-[2.8vmin] font-black ${judged ? "bg-green-500" : "bg-red-500"}`}>
                {judged ? "✓" : "✗"}
              </div>
            )}
            <div className="mt-[0.5vmin] max-w-full truncate text-[2vmin]" style={{ color: x.color }}>{x.name}{judged === true && <span className="money ml-[0.8vmin]">+{c.value}</span>}</div>
          </div>
        );
      })}
    </div>
  );
}

function clueSize(text: string, hasMedia: boolean) {
  const len = text.length;
  const base = len < 60 ? 7.5 : len < 120 ? 6 : len < 200 ? 5 : 4;
  return hasMedia ? base * 0.7 : base;
}

// ------------------------------------------------------------------ podiums

function WithPodiums({ view, presence, children }: { view: GameView; presence: PresenceView | null; children: React.ReactNode }) {
  const list = contestants(view);
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1">{children}</div>
      {(list.length > 0 || joinQrShown(view)) && <PodiumRow view={view} list={list} presence={presence} />}
    </div>
  );
}

/** A podium's score: counts to its new value, flashes the points won or lost, and shows a hot streak. */
function PodiumScore({ score, streak }: { score: number; streak: number }) {
  const shown = useAnimatedNumber(score);
  const delta = useDelta(score);
  return (
    <div className={`money relative grid h-[36%] place-items-center overflow-hidden [contain:content] bg-[var(--board)] text-[min(3.6vmin,23cqw)] ${shown < 0 ? "!text-red-400" : ""}`}>
      {formatScore(shown)}
      {streak >= 3 && (
        <span key={streak} className="anim-pop absolute right-[0.5vmin] top-[0.2vmin] rounded-full bg-black/45 px-[0.6vmin] font-sans text-[1.7vmin] font-bold text-white" title={`${streak} right in a row`}>
          🔥{streak}
        </span>
      )}
      {delta && (
        <span key={delta.key} className={`anim-delta absolute inset-0 grid place-items-center font-sans text-[min(3.4vmin,22cqw)] font-black text-white ${delta.amount > 0 ? "bg-green-600" : "bg-red-600"}`}>
          {formatDelta(delta.amount)}
        </span>
      )}
    </div>
  );
}

/** A podium narrower than this (in vmin) cannot show a score that can be read from the sofa. */
const MIN_PODIUM_VMIN = 8.5;
const PODIUM_GAP_VMIN = 1.2;

/** How many podiums fit side by side: everyone gets one while there is room (about 15 on a laptop, 18 on a TV). */
function usePodiumRoom(ref: React.RefObject<HTMLDivElement | null>) {
  const [room, setRoom] = useState(12);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const vmin = Math.min(window.innerWidth, window.innerHeight) / 100;
      setRoom(Math.max(4, Math.floor((el.clientWidth + PODIUM_GAP_VMIN * vmin) / ((MIN_PODIUM_VMIN + PODIUM_GAP_VMIN) * vmin))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return room;
}

/** Is this contestant's phone connected? A team counts as there while any of its phones is. */
function contestantLight(c: Contestant, presence: PresenceView | null): PresenceStatus | null {
  if (!presence || !c.players.length) return null;
  const each = c.players.map((p) => (p.bot ? "online" : (presence.players[p.id] ?? "offline")));
  return each.includes("online") ? "online" : each.includes("reconnecting") ? "reconnecting" : "offline";
}

const LIGHTS: Record<PresenceStatus, { cls: string; label: string }> = {
  online: { cls: "bg-green-400 shadow-[0_0_0.9vmin_0.25vmin_rgba(74,222,128,0.75)]", label: "connected" },
  reconnecting: { cls: "animate-pulse bg-yellow-400", label: "reconnecting" },
  offline: { cls: "bg-neutral-600 ring-1 ring-white/40", label: "not connected" },
};

function PodiumRow({ view, list: everyone, presence }: { view: GameView; list: Contestant[]; presence: PresenceView | null }) {
  const answeringPlayer = view.clue?.answering ?? null;
  const ddId = view.clue?.dailyDouble?.contestantId ?? null;
  const row = useRef<HTMLDivElement>(null);
  const room = usePodiumRoom(row);
  let list = everyone;
  if (everyone.length > room) {
    // More players than fit: the leaders, plus whoever is in the spotlight right now.
    const ranked = [...everyone].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0));
    const spot = everyone.filter((c) => c.id === ddId || c.id === view.controlId || (!!answeringPlayer && c.players.some((p) => p.id === answeringPlayer)));
    const picked = new Set(spot.map((c) => c.id));
    for (const c of ranked) {
      if (picked.size >= room - 1) break;
      picked.add(c.id);
    }
    list = ranked.filter((c) => picked.has(c.id));
  }
  const hidden = everyone.length - list.length;
  return (
    <div className="flex h-[19vh] shrink-0 items-stretch gap-[1.2vmin] bg-gradient-to-b from-[#3a2a0a] to-[#1a1204] px-[1vmin] py-[1vmin]">
      {joinQrShown(view) && <JoinQrSlot code={view.code} />}
      <div ref={row} className="flex min-w-0 flex-1 items-stretch justify-center gap-[1.2vmin]">
      {hidden > 0 && (
        <div className="order-last flex shrink-0 flex-col items-center justify-center px-[1.5vmin] text-center text-white/70">
          <div className="money text-[3.4vmin] text-gold">+{hidden}</div>
          <div className="text-[1.7vmin]">more playing</div>
        </div>
      )}
      {list.map((c) => {
        const buzzed = !!answeringPlayer && c.players.some((p) => p.id === answeringPlayer);
        const score = view.scores[c.id] ?? 0;
        const isTeam = view.settings.mode === "team";
        const attempted = view.clue?.attempted.includes(c.id);
        const light = contestantLight(c, presence);
        const lit = buzzed || ddId === c.id;
        return (
          <div key={c.id} className={`@container relative flex min-w-0 max-w-[30vmin] flex-1 flex-col rounded-[1vmin] transition ${attempted ? "opacity-50" : ""}`}>
            {/* The glow is a layer of its own that only fades: the browser never repaints the podium for it. */}
            {lit && <span className="podium-glow" aria-hidden />}
            <div className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-[1vmin] border-[0.3vmin] bg-[var(--board-deep)] ${lit ? "border-gold" : "border-[#6b5a2a]"}`}>
            <PodiumScore score={score} streak={view.streaks[c.id] ?? 0} />
            <div className="relative min-h-0 flex-1 p-[0.5vmin] text-[min(2.4vmin,17cqw)]">
              {!isTeam && <AwayBadge playerId={c.id} />}
              {isTeam ? (
                <div className="flex h-full flex-col items-center justify-center">
                  <div className="cat-text max-w-full truncate text-[min(2.6vmin,18cqw)]" style={{ color: c.color }}>{c.name}</div>
                  <div className="flex h-[55%] w-full justify-center gap-[0.4vmin]">
                    {c.players.slice(0, 4).map((p) => (
                      <Signature key={p.id} player={p} className={`h-full min-w-0 flex-1 text-[1.4vmin] ${answeringPlayer === p.id ? "rounded bg-gold/30" : ""}`} />
                    ))}
                  </div>
                </div>
              ) : (
                <Signature player={c.players[0]} className="h-full w-full" />
              )}
              {!isTeam && c.players[0]?.avatar && (
                <div className="absolute left-[0.3vmin] top-[0.3vmin] h-[min(3.6vmin,30cqw)] w-[min(3.6vmin,30cqw)] rounded-full bg-black/45">
                  <Ink drawing={c.players[0].avatar} className="h-full w-full" />
                </div>
              )}
              {view.controlId === c.id && view.phase === "board" && <div className="absolute right-[0.5vmin] top-[0.3vmin] text-[1.8vmin] text-gold">●</div>}
              {/* The light: green while their phone is connected. */}
              {light && <span role="img" aria-label={LIGHTS[light].label} title={LIGHTS[light].label} className={`absolute bottom-[0.6vmin] left-[0.6vmin] h-[1.3vmin] w-[1.3vmin] rounded-full ${LIGHTS[light].cls}`} />}
            </div>
            </div>
          </div>
        );
      })}
      </div>
    </div>
  );
}

// -------------------------------------------------------------------- final

function FinalScreen({ view, now, presence }: { view: GameView; now: () => number; presence: PresenceView | null }) {
  const f = view.final!;
  const current = f.current;
  const cur = current ? contestants(view).find((c) => c.id === current) : null;
  const r = current ? f.revealed[current] : null;
  const isLast = !!cur && f.order.length > 1 && f.order[f.order.length - 1] === cur.id;
  const suspense = useSuspense(f.stage === "reveal" && isLast ? cur!.id : null);
  return (
    <div className="flex h-full flex-col">
      <div className="board-cell relative flex min-h-0 flex-1 flex-col items-center gap-[1.5vmin] p-[3vmin] text-center">
        <div className="cat-text shrink-0 text-[3vmin] tracking-widest text-gold">Final Jeopardy!</div>
        <FitBox>
        {f.stage === "category" && (
          <div className="anim-clue">
            <div className="cat-text text-[9vmin]">{f.category}</div>
            <div className="mt-[3vmin] text-[3vmin] text-white/75">Enter your wager on your phone</div>
            <SubmittedRow view={view} flags={f.hasWager} label="wagered" />
          </div>
        )}
        {(f.stage === "clue" || f.stage === "writing") && (
          <>
            <div className="cat-text text-[3.5vmin] text-white/70">{f.category}</div>
            {f.media && <MediaView media={f.media} autoPlay className="max-h-[30vh] rounded-[1vmin]" />}
            <div className="clue-text anim-clue max-w-[90vw]" style={{ fontSize: `${clueSize(f.text ?? "", !!f.media)}vmin` }}>{f.text}</div>
            {f.stage === "writing" && view.timer && <TimerBar startedAt={view.timer.startedAt} endsAt={view.timer.endsAt} now={now} className="h-[1.2vmin] w-[70%]" />}
            <SubmittedRow view={view} flags={f.hasAnswer} label="answered" />
          </>
        )}
        {f.stage === "closed" && (
          <div className="anim-pop">
            <div className="cat-text text-[8vmin]">Pencils down!</div>
            <div className="mt-[2vmin] text-[3vmin] text-white/70">Let&apos;s see the answers…</div>
          </div>
        )}
        {(f.stage === "reveal" || f.stage === "done") && f.wall && <FinalWall view={view} />}
        {(f.stage === "reveal" || f.stage === "done") && !f.wall && cur && r && (
          <div key={cur.id} className="anim-pop flex w-full flex-col items-center gap-[2vmin]">
            {isLast && <div className="cat-text text-[2.6vmin] tracking-widest text-white/70">And finally…</div>}
            <div className="cat-text text-[5vmin]" style={{ color: cur.color }}>{cur.name}</div>
            <div className="relative aspect-[16/9] w-[min(70vw,56vh)] rounded-[1.5vmin] bg-[var(--board-deep)] p-[1vmin] shadow-2xl">
              {suspense ? (
                <div className="anim-suspense grid h-full place-items-center text-[14vmin]" aria-label="Drumroll">🥁</div>
              ) : f.answers[cur.id] ? (
                <Ink drawing={f.answers[cur.id]} className="anim-card-flip h-full w-full" />
              ) : (
                <div className="anim-card-flip clue-text grid h-full place-items-center text-[6vmin]">{f.typed[cur.id] || "(no answer)"}</div>
              )}
              {!suspense && r.judged !== null && (
                <div className={`absolute right-[-2vmin] top-[-2vmin] grid h-[10vmin] w-[10vmin] place-items-center rounded-full text-[6vmin] font-black shadow-xl anim-pop ${r.judged ? "bg-green-500" : "bg-red-500"}`}>
                  {r.judged ? "✓" : "✗"}
                </div>
              )}
            </div>
            {/* Drawn and typed: show what they typed as well. */}
            {f.answers[cur.id] && f.typed[cur.id] && <div className="clue-text max-w-[80vw] text-[4.4vmin] leading-tight">“{f.typed[cur.id]}”</div>}
            <div className="flex items-center gap-[4vmin] text-[4vmin]">
              <span className="text-white/60">Wager:</span>
              <span key={r.wager ? "shown" : "hidden"} className={`money ${r.wager ? "anim-pop" : ""}`}>{r.wager ? `$${(f.wagers[cur.id] ?? 0).toLocaleString()}` : "???"}</span>
              <span className="text-white/60">Score:</span>
              <CountingScore score={view.scores[cur.id] ?? 0} />
            </div>
            <FinalStandings view={view} highlight={cur.id} />
          </div>
        )}
        {f.answer && (f.stage === "done" || f.stage === "reveal" || f.stage === "closed") && (
          <div className="anim-pop rounded-[1vmin] bg-black/35 px-[3vmin] py-[1vmin] text-[3vmin]">
            Correct response: <span className="clue-text text-gold">{f.answer}</span>
          </div>
        )}
        </FitBox>
      </div>
      <PodiumRow view={view} list={contestants(view)} presence={presence} />
    </div>
  );
}

/** Every Final answer at once: a card each, marked as the host rules, with the wager once it is revealed. */
function FinalWall({ view }: { view: GameView }) {
  const f = view.final!;
  const all = contestants(view);
  const shown = f.order.filter((id) => f.revealed[id]?.answer);
  const n = shown.length;
  // More to a row and smaller cards as the room grows; whatever is left over is taken up by the fit box.
  const cols = n <= 3 ? Math.max(1, n) : n <= 8 ? 4 : n <= 10 ? 5 : n <= 18 ? 6 : n <= 28 ? 7 : 8;
  const widest = n <= 2 ? 50 : n <= 3 ? 44 : 34;
  const gap = 1.5;
  const width = `min(${widest}vmin, calc((92vw - ${(cols - 1) * gap}vmin) / ${cols}))`;
  return (
    <div className="flex w-full flex-wrap justify-center" style={{ gap: `${gap}vmin` }}>
      {shown.map((id, i) => {
        const c = all.find((x) => x.id === id);
        const r = f.revealed[id];
        const wager = f.wagers[id] ?? 0;
        return (
          <div
            key={id}
            className={`@container anim-pop relative flex flex-col rounded-[1.2vmin] bg-[var(--board-deep)] p-[0.6vmin] text-left shadow-xl ring-[0.35vmin] transition ${r.judged === true ? "ring-green-500" : r.judged === false ? "ring-red-500" : "ring-white/15"}`}
            style={{ width, animationDelay: `${Math.min(i * 50, 900)}ms` }}
          >
            <div className="relative aspect-[16/9] w-full rounded-[0.8vmin] bg-black/25">
              {/* Drawn and typed: the drawing gives up a strip along the bottom for the typed words. */}
              {f.answers[id] ? <Ink drawing={f.answers[id]} className={`w-full ${f.typed[id] ? "h-[81%]" : "h-full"}`} /> : <div className="clue-text grid h-full place-items-center px-[3cqw] text-center text-[9cqw] leading-tight">{f.typed[id] || "(no answer)"}</div>}
              {f.answers[id] && f.typed[id] && <div className="clue-text absolute inset-x-0 bottom-0 grid h-[19%] place-items-center rounded-b-[0.8vmin] bg-black/55 px-[2cqw] text-center text-[7cqw] leading-none"><span className="max-w-full truncate">{f.typed[id]}</span></div>}
              {r.judged !== null && (
                <div className={`anim-pop absolute -right-[1vmin] -top-[1vmin] grid h-[18cqw] max-h-[5vmin] w-[18cqw] max-w-[5vmin] place-items-center rounded-full text-[min(3vmin,11cqw)] font-black shadow-xl ${r.judged ? "bg-green-500" : "bg-red-500"}`}>{r.judged ? "✓" : "✗"}</div>
              )}
            </div>
            <div className="mt-[0.4vmin] flex items-baseline gap-[0.8vmin] px-[0.4vmin] text-[min(2.1vmin,9cqw)]">
              <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: c?.color }}>{c?.name ?? contestantName(view, id)}</span>
              {r.wager ? (
                <span key="shown" className={`money anim-pop shrink-0 ${r.judged ? "!text-green-400" : "!text-red-400"}`}>{formatDelta(r.judged ? wager : -wager)}</span>
              ) : (
                <span className="shrink-0 text-white/40">wager ?</span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Hold the last Final answer face-down for a drumroll before it flips over. */
function useSuspense(id: string | null): boolean {
  const [held, setHeld] = useState<string | null>(null);
  const done = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!id || done.current.has(id)) return;
    done.current.add(id);
    setHeld(id);
    sound().play("drumroll");
    const t = setTimeout(() => setHeld(null), 2600);
    return () => clearTimeout(t);
  }, [id]);
  return !!id && held === id;
}

/** The score counts up or down to its new value, with the change flashed beside it. */
function CountingScore({ score }: { score: number }) {
  const shown = useAnimatedNumber(score, 1400);
  const delta = useDelta(score);
  return (
    <span className="relative inline-flex items-baseline gap-[1.5vmin]">
      <span className={`money ${shown < 0 ? "!text-red-400" : ""}`}>{formatScore(shown)}</span>
      {delta && (
        <span key={delta.key} className={`anim-pop font-sans text-[3vmin] font-black ${delta.amount > 0 ? "text-green-400" : "text-red-400"}`}>
          {formatDelta(delta.amount)}
        </span>
      )}
    </span>
  );
}

/** Everyone in Final as a bar race: bars slide to their new length as each wager lands. */
function FinalStandings({ view, highlight }: { view: GameView; highlight: string }) {
  const f = view.final!;
  const ids = f.order.length ? f.order : f.eligible;
  if (ids.length < 2) return null;
  const scores = ids.map((id) => view.scores[id] ?? 0);
  const max = Math.max(1, ...scores.map((s) => Math.abs(s)));
  const ranked = [...ids].sort((a, b) => (view.scores[b] ?? 0) - (view.scores[a] ?? 0));
  return (
    <div className="flex w-[min(80vw,110vh)] flex-col gap-[0.7vmin]" aria-label="Final standings">
      {ranked.map((id) => {
        const score = view.scores[id] ?? 0;
        const color = contestants(view).find((c) => c.id === id)?.color ?? "var(--gold)";
        return (
          <div key={id} className={`flex items-center gap-[1.2vmin] text-[2.2vmin] ${id === highlight ? "font-bold" : "opacity-80"}`}>
            <span className="w-[22vmin] truncate text-right">{contestantName(view, id)}</span>
            <div className="h-[2.4vmin] flex-1 overflow-hidden rounded-full bg-black/35">
              <div
                className="h-full rounded-full transition-[width] duration-[1400ms] ease-out"
                style={{ width: `${(Math.max(0, score) / max) * 100}%`, background: score < 0 ? "#f87171" : color }}
              />
            </div>
            <span className={`money w-[14vmin] text-left tabular-nums ${score < 0 ? "!text-red-400" : ""}`}>{formatScore(score)}</span>
          </div>
        );
      })}
    </div>
  );
}

function SubmittedRow({ view, flags, label }: { view: GameView; flags: Record<string, boolean>; label: string }) {
  const ids = Object.keys(flags);
  if (!ids.length) return null;
  return (
    <div className="mt-[2vmin] flex flex-wrap justify-center gap-[1.5vmin] text-[2.2vmin]">
      {ids.map((id) => (
        <span key={id} className={`rounded-full px-[1.8vmin] py-[0.5vmin] ${flags[id] ? "bg-green-600" : "bg-white/10 text-white/60"}`}>
          {contestantName(view, id)} {flags[id] ? `✓ ${label}` : "…"}
        </span>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------- winner

function WinnerScreen({ view }: { view: GameView }) {
  const ranked = useMemo(() => [...contestants(view)].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0)), [view]);
  const top = ranked[0];
  const winners = ranked.filter((c) => (view.scores[c.id] ?? 0) === (view.scores[top?.id ?? ""] ?? 0));
  const rest = ranked.slice(winners.length);
  const origin = useOrigin();
  useEffect(() => {
    const end = Date.now() + 4500;
    const colors = ["#ffcf3f", "#ffffff", "#4ff0b1", "#ff5d73", "#7bdff2"];
    let raf = 0;
    let gone = false;
    void import("canvas-confetti")
      .then(({ default: confetti }) => {
        const frame = () => {
          if (gone) return;
          confetti({ particleCount: 5, angle: 60, spread: 70, origin: { x: 0, y: 0.7 }, colors });
          confetti({ particleCount: 5, angle: 120, spread: 70, origin: { x: 1, y: 0.7 }, colors });
          if (Date.now() < end) raf = requestAnimationFrame(frame);
        };
        frame();
      })
      .catch(() => {});
    return () => {
      gone = true;
      cancelAnimationFrame(raf);
    };
  }, []);
  return (
    <div className="flex h-full flex-col items-center overflow-hidden bg-gradient-to-b from-[var(--board)] to-[var(--board-edge)] p-[3vmin]">
      {/* Shrinks to fit: a big room on a laptop screen (less wide than a TV) needs an extra row of cards. */}
      <FitBox>
      <div className="cat-text text-[4vmin] text-white/70">{winners.length > 1 ? "It's a tie!" : "Our champion"}</div>
      <div className="flex gap-[3vmin]">
        {winners.map((w) => (
          <div key={w.id} className="anim-pop flex flex-col items-center">
            <div className="aspect-[5/2] w-[42vmin] rounded-[1.5vmin] bg-[var(--board-deep)] p-[1vmin] text-[6vmin] shadow-2xl ring-[0.5vmin] ring-gold">
              {view.settings.mode === "team" ? <div className="cat-text grid h-full place-items-center" style={{ color: w.color }}>{w.name}</div> : <Signature player={w.players[0]} className="h-full w-full" />}
            </div>
            <div className="money mt-[1vmin] text-[6.5vmin]">{formatScore(view.scores[w.id] ?? 0)}</div>
          </div>
        ))}
      </div>
      {!!view.awards?.length && (
        <div className="flex max-w-[96vw] flex-wrap justify-center gap-[1.6vmin]">
          {view.awards.map((a, i) => (
            <div key={a.id} className="anim-pop flex w-[30vmin] flex-col items-center rounded-[1.4vmin] bg-black/30 px-[1.5vmin] py-[1.4vmin] text-center ring-1 ring-white/15" style={{ animationDelay: `${1.2 + i * 0.5}s` }}>
              <div className="text-[5vmin] leading-none">{a.emoji}</div>
              <div className="cat-text mt-[0.6vmin] text-[2.2vmin] text-gold">{a.title}</div>
              <div className="text-[2.6vmin] font-bold">{a.name}</div>
              <div className="text-[1.6vmin] text-white/65">{a.detail}</div>
            </div>
          ))}
        </div>
      )}
      <div className="flex max-w-[96vw] flex-wrap items-stretch justify-center gap-[1.4vmin]">
        {rest.slice(0, GALLERY_MAX).map((c, i) => (
          <div key={c.id} className="anim-pop flex w-[20vmin] flex-col rounded-[1.2vmin] bg-[var(--board-deep)] p-[0.7vmin] ring-1 ring-white/15" style={{ animationDelay: `${0.4 + i * 0.12}s` }}>
            <div className="relative aspect-[5/2] w-full rounded-[0.8vmin] bg-black/25 text-[2.2vmin]">
              {view.settings.mode === "team" || !c.players[0] ? (
                <div className="cat-text grid h-full place-items-center" style={{ color: c.color }}>{c.name}</div>
              ) : (
                <Signature player={c.players[0]} className="h-full w-full" />
              )}
              {c.players[0]?.avatar && view.settings.mode !== "team" && (
                <div className="absolute -right-[0.8vmin] -top-[0.8vmin] h-[4.4vmin] w-[4.4vmin] rounded-full bg-[var(--board-deep)] ring-1 ring-white/30">
                  <Ink drawing={c.players[0].avatar} className="h-full w-full" />
                </div>
              )}
            </div>
            <div className="mt-[0.5vmin] flex items-baseline gap-[0.8vmin] text-[1.8vmin]">
              <span className="text-white/50">#{i + winners.length + 1}</span>
              <span className="min-w-0 flex-1 truncate font-semibold">{c.name}</span>
              <span>{(view.awards ?? []).filter((a) => a.winnerId === c.id || c.players.some((p) => p.id === a.winnerId)).map((a) => a.emoji).join("")}</span>
              <span className={`money ${(view.scores[c.id] ?? 0) < 0 ? "!text-red-400" : ""}`}>{formatScore(view.scores[c.id] ?? 0)}</span>
            </div>
          </div>
        ))}
        {rest.length > GALLERY_MAX && <div className="grid place-items-center px-[2vmin] text-[2.2vmin] text-white/60">+{rest.length - GALLERY_MAX} more</div>}
        {/* In the row with the cards, so it can never sit on top of one. */}
        {origin && view.gameId && !view.settings.hideCode && (
          <div className="flex items-center gap-[1.2vmin] rounded-[1.2vmin] bg-black/55 p-[1vmin] pr-[1.6vmin]">
            <Qr value={`${origin}/r/${view.gameId}`} className="w-[11vmin] rounded-[0.6vmin] bg-white p-[0.4vmin] [&>svg]:h-auto [&>svg]:w-full" />
            <div className="text-[1.8vmin] leading-snug text-white/80">
              Scan to keep
              <br />
              the results
            </div>
          </div>
        )}
      </div>
      </FitBox>
    </div>
  );
}

/** Runner-up cards shown under the champion before it turns into a count. */
const GALLERY_MAX = 21;

// ----------------------------------------------------------------- overlays

function ScoresOverlay({ view }: { view: GameView }) {
  const ranked = [...contestants(view)].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0));
  const n = ranked.length;
  // Everyone has to be on the screen: more columns and lower rows as the room grows.
  const cols = n <= 6 ? 1 : n <= 14 ? 2 : n <= 27 ? 3 : 4;
  const rows = Math.max(1, Math.ceil(n / cols));
  // One row's height: the screen less the title and margins, shared out. Everything in a row is sized from it.
  const rowH = `min(11.4vmin, calc((100vh - 24vmin) / ${rows} - 1.4vmin))`;
  return (
    <div className="fixed inset-0 z-30 flex flex-col items-center justify-center overflow-hidden bg-[var(--board-edge)]/95 p-[4vmin]">
      <div className="cat-text mb-[3vmin] shrink-0 text-[6vmin] leading-none text-gold">Scoreboard</div>
      <div
        className={`grid grid-flow-col gap-x-[2.5vmin] gap-y-[1.4vmin] ${cols === 1 ? "w-[min(90vw,140vh)]" : "w-[min(95vw,178vh)]"}`}
        style={{ gridTemplateRows: `repeat(${rows}, ${rowH})`, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, fontSize: rowH }}
      >
        {ranked.map((c, i) => (
          <div key={c.id} className="anim-pop flex min-w-0 items-center gap-[0.22em] rounded-[0.13em] bg-[var(--board)] px-[0.26em]" style={{ animationDelay: `${Math.min(i * 60, 1200)}ms` }}>
            <div className="w-[0.6em] shrink-0">
              <div className="cat-text text-[0.36em] text-white/60">{i + 1}</div>
            </div>
            <div className="h-[80%] min-w-0 flex-1">
              <div className="h-full text-[0.36em]">
                {view.settings.mode === "team" ? <div className="cat-text flex h-full items-center truncate" style={{ color: c.color }}>{c.name}</div> : <Signature player={c.players[0]} className="h-full w-full" />}
              </div>
            </div>
            <div className={`money shrink-0 text-[0.52em] ${(view.scores[c.id] ?? 0) < 0 ? "!text-red-400" : ""}`}>{formatScore(view.scores[c.id] ?? 0)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Announcement({ text }: { text: string }) {
  return (
    <div className="anim-pop fixed inset-x-[5vw] top-[5vh] z-40 rounded-[2vmin] border-[0.4vmin] border-gold bg-black/85 px-[4vmin] py-[3vmin] text-center text-[5vmin] font-bold shadow-2xl">
      {text}
    </div>
  );
}

/** Is the way in shown while the game is played? (People who only watch are never sent the code.) */
function joinQrShown(view: GameView) {
  return view.showJoinQr && !view.settings.hideCode && !!view.code;
}

/**
 * The way in while the game is played: always in the same place, at the left end of the row
 * of podiums, so it never covers the board and people know where to look.
 */
function JoinQrSlot({ code }: { code: string }) {
  const origin = useOrigin();
  // As tall as the row allows, with the room code under it.
  const size = "min(20vmin, calc(19vh - 6.1vmin))";
  return (
    <div className="flex shrink-0 flex-col items-center justify-between rounded-[1vmin] bg-black/55 px-[0.6vmin] py-[0.5vmin] ring-1 ring-white/20" aria-label={`Scan to join. Room code ${code}`}>
      <div className="overflow-hidden rounded-[0.5vmin] bg-white" style={{ width: size, height: size }}>
        {origin && <Qr value={`${origin}/join?code=${code}`} className="h-full w-full [&>svg]:h-full [&>svg]:w-full" />}
      </div>
      <div className="money text-[2.5vmin] leading-none tracking-widest">{code}</div>
    </div>
  );
}

function PausedOverlay() {
  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-black/70">
      <div className="cat-text text-[10vmin] text-gold">Paused</div>
    </div>
  );
}

function BrbScreen({ title }: { title: string }) {
  return (
    <div className="fixed inset-0 z-40 flex flex-col items-center justify-center gap-[2vmin] bg-gradient-to-b from-[var(--board)] to-[var(--board-edge)]">
      <div className="cat-text text-[11vmin] text-gold">Be right back</div>
      <div className="text-[3vmin] text-white/70">{title}</div>
    </div>
  );
}

function EnableSound({ onEnable }: { onEnable: () => void }) {
  return (
    <button onClick={onEnable} className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-[2vmin] bg-black/80 text-white">
      <span className="text-[10vmin]">🔊</span>
      <span className="cat-text text-[5vmin]">Click to enable sound</span>
      <span className="text-[2.4vmin] text-white/60">Browsers need one click before a page can play audio.</span>
    </button>
  );
}

function FullscreenButton() {
  const [fs, setFs] = useState(false);
  useEffect(() => {
    const on = () => setFs(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  return (
    <button
      onClick={() => (fs ? document.exitFullscreen() : document.documentElement.requestFullscreen?.())}
      className="fixed bottom-[1vmin] right-[1vmin] z-50 rounded-lg bg-black/40 px-3 py-1.5 text-sm text-white/40 opacity-30 transition hover:opacity-100"
      title="Toggle fullscreen (F)"
    >
      {fs ? "Exit fullscreen" : "⛶ Fullscreen"}
    </button>
  );
}
