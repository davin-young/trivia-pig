"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { getPlayerToken, setPlayerToken, clearPlayerToken, useGame } from "@/client/useGame";
import { sound } from "@/client/sound";
import { haptic } from "@/client/haptics";
import { useClueFont } from "@/client/warmFont";
import { useWakeLock } from "@/client/useWakeLock";
import { Ink } from "@/components/Ink";
import { ConnBanner, StatusDot, contestantName, formatDelta, formatScore, useAnimatedNumber, useBoardTheme, useDelta } from "@/components/game";
import { PushAlerts, useRememberGame } from "@/components/PushAlerts";
import { rememberSeat } from "@/client/pushAlerts";
import { Center } from "./shared";
import { phoneSound, usePhoneSounds } from "./phoneSounds";
import { JoinForm } from "./Join";
import { PlayerStage } from "./Buzzer";
import { Announcer } from "./Announcer";
import { AudienceStage, warmLazyParts } from "./lazyParts";

export default function PlayerClient({ code }: { code: string }) {
  const [kicked, setKicked] = useState<string | null>(null);
  useWakeLock();
  const [flash, setFlash] = useState<string | null>(null);
  const { view, mini, status, error, emit, now, reconnect, buzz, pressed, opening, note, link } = useGame({
    role: "player",
    code,
    onFx: (fx) => {
      if (fx.cue === "earlyBuzz") {
        setFlash("Too early! Locked out for a moment");
        phoneSound("lockout");
      }
    },
    onRedirect: (next) => {
      const token = getPlayerToken(code);
      if (token) setPlayerToken(next, token);
      window.location.replace(`/play/${next}`);
    },
    onKicked: (reason) => {
      setKicked(reason);
      if (reason === "banned") clearPlayerToken(code);
    },
  });
  useBoardTheme(view?.theme);
  usePhoneSounds(view);
  useRememberGame(code, view?.me && !view.me.audience ? view.phase : null);
  // Let in with the secret of the last game (a rematch this phone slept through, see
  // getPlayerToken): keep it under this game's code too.
  const seated = !!view?.me;
  useEffect(() => {
    const token = seated && code.length <= 6 ? getPlayerToken(code) : undefined;
    if (!token) return;
    setPlayerToken(code, token);
    rememberSeat(code);
  }, [seated, code]);

  // Wanted when an answer is first shown, which is a while off: let the page get going first.
  useClueFont(2500);

  // The screens kept out of the first download (Final, the end of the game, all-play clues,
  // watching only) are fetched here, after the page has had time to get going, so each is there
  // before the game reaches it. A phone that needs one sooner fetches it when it is drawn.
  // Only over a connection that is up: a script that fails to load makes the page reload itself
  // (app/layout.tsx), and with no network that leaves a blank page in place of a working one.
  const online = status === "online";
  useEffect(() => {
    if (!online) return;
    const t = setTimeout(warmLazyParts, 4000);
    return () => clearTimeout(t);
  }, [online]);

  // Browsers only allow sound after a tap, so switch audio on with the player's touches (joining,
  // drawing their name…). Then the "buzzers are open" alert can play before they ever buzz.
  //
  // Starting the sound system holds the page up for 40 ms or more, so it must not come before
  // the touch has been dealt with: for a phone that reloaded mid-game the first touch is a buzz.
  // Listening on the way back up (not capture) runs it after the buzzer's own handler, still
  // inside the same touch, which is what browsers ask for. Safari counts a tap only when the
  // finger lifts, and iOS stops the audio again when the page goes to the background, so every
  // tap tries until it runs: once it does, a tap costs nothing.
  const triedSound = useRef(false);
  useEffect(() => {
    const unlock = () => {
      triedSound.current = true;
      if (!sound().unlocked) void sound().unlock();
    };
    const events = ["pointerdown", "pointerup", "click", "keydown"] as const;
    for (const e of events) window.addEventListener(e, unlock, { passive: true });
    const onShow = () => document.visibilityState === "visible" && unlock();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      for (const e of events) window.removeEventListener(e, unlock);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);
  const [soundReady, setSoundReady] = useState(false);
  /** The page has been tapped and there is still no sound: asking again during a clue only takes room from the buzzer. */
  const [soundTried, setSoundTried] = useState(false);
  useEffect(() => {
    // Read once a second and not in the tap itself, which may be a buzz.
    const t = setInterval(() => {
      setSoundReady(sound().unlocked);
      setSoundTried(triedSound.current);
    }, 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 1800);
    return () => clearTimeout(t);
  }, [flash]);

  /** Out of the audience and into the game, under the same name. Answers with what went wrong, if anything. */
  const watcherName = view?.me?.name ?? "";
  const playInstead = useCallback(async () => {
    const r = await emit("player:join", { name: watcherName, signature: null });
    if (!r.ok) return r.error;
    const token = (r.data as { playerToken?: string } | undefined)?.playerToken;
    if (token) setPlayerToken(code, token);
    return null;
  }, [emit, watcherName, code]);

  if (kicked) {
    return (
      <Center>
        <div className="text-5xl">🚪</div>
        <h1 className="text-2xl font-bold">{kicked === "banned" ? "You've been removed from this game" : "The host removed you"}</h1>
        {kicked !== "banned" && (
          <button className="btn-primary" onClick={() => window.location.reload()}>
            Rejoin
          </button>
        )}
        <Link href="/join" className="text-white/60 underline">Join a different game</Link>
      </Center>
    );
  }

  if (!view) {
    return (
      <Center>
        {/* A game that cannot be opened is said below, in the page: not twice. */}
        {status !== "error" && <ConnBanner status={status} error={error} onRetry={reconnect} />}
        {status === "error" ? (
          <>
            <div className="text-5xl">🤔</div>
            <h1 className="text-xl font-bold">{error !== "Game not found" ? error : code.length > 6 ? "This link no longer works" : `No game with code ${code}`}</h1>
            <Link href={error === "Game not found" && /^[A-Z0-9]{4,6}$/.test(code) ? `/join?retry=${code}` : "/join"} className="btn-primary">Try another code</Link>
          </>
        ) : (
          <div className="text-white/60">Connecting…</div>
        )}
      </Center>
    );
  }

  const me = view.me;
  const myPlayer = me ? view.players.find((p) => p.id === me.playerId) : undefined;

  if (me?.audience) {
    return (
      <main className="flex min-h-dvh flex-col bg-[var(--board-edge)] pb-[env(safe-area-inset-bottom)]">
        <ConnBanner status={status} error={error} onRetry={reconnect} />
        <Suspense fallback={null}>
          <AudienceStage view={view} emit={emit} onPlay={code.length > 6 ? undefined : playInstead} />
        </Suspense>
      </main>
    );
  }

  if (!me || !myPlayer || myPlayer.removed) {
    return (
      <>
        <ConnBanner status={status} error={error} onRetry={reconnect} />
        <JoinForm view={view} emit={emit} code={code} rejoinName={myPlayer?.name} />
      </>
    );
  }

  return (
    <main className="flex min-h-dvh flex-col overflow-x-clip bg-[var(--board-edge)] pb-[env(safe-area-inset-bottom)]">
      <ConnBanner status={status} error={error} onRetry={reconnect} />
      <header className="flex items-center gap-3 border-b border-white/10 bg-[var(--board-deep)] px-4 py-2">
        {myPlayer.avatar && (
          <div className="h-10 w-10 shrink-0 overflow-hidden rounded-full bg-[var(--board-edge)] ring-1 ring-white/30">
            <Ink drawing={myPlayer.avatar} className="h-full w-full" />
          </div>
        )}
        <div className="flex h-10 w-24 shrink-0 items-center">
          {myPlayer.signature ? <Ink drawing={myPlayer.signature} className="h-full w-full" /> : <span className="truncate font-bold">{myPlayer.name}</span>}
        </div>
        <div className="min-w-0 flex-1 truncate text-sm text-white/60">
          {view.settings.mode === "team" && me.contestantId ? contestantName(view, me.contestantId) : view.title}
        </div>
        {view.phase === "lobby" ? <span className="money text-sm tracking-widest">{view.code}</span> : <MyScore score={view.scores[me.contestantId ?? ""] ?? 0} />}
        <PushAlerts emit={emit} online={online} variant="bell" />
        <Signal status={status} link={link} />
      </header>
      {view.phase === "lobby" && <PushAlerts emit={emit} online={online} variant="bar" />}
      <ScoreToast score={view.scores[me.contestantId ?? ""] ?? 0} streak={view.streaks[me.contestantId ?? ""] ?? 0} />
      <Announcer view={view} />
      {flash && <div role="alert" className="bg-red-600 py-2 text-center font-semibold">{flash}</div>}
      {!soundReady && view.settings.sound.playerBuzzSound && view.phase !== "finished" && !(soundTried && view.phase === "clue") && (
        <div className="bg-[var(--board)] py-2 text-center text-sm font-semibold text-white/90">🔇 Tap anywhere to turn on buzzer sounds</div>
      )}
      <div className="flex flex-1 flex-col p-4">
        <PlayerStage view={view} mini={mini} emit={emit} buzz={buzz} pressed={pressed} opening={opening} note={note} now={now} onFlash={setFlash} />
      </div>
    </main>
  );
}

/**
 * The connection light, with the round trip to the server once it has been measured. A phone
 * on a slow link shows it in amber or red, so its owner knows before the buzzer feels late.
 */
function Signal({ status, link }: { status: ReturnType<typeof useGame>["status"]; link: ReturnType<typeof useGame>["link"] }) {
  const [rtt, setRtt] = useState<number | null>(null);
  useEffect(() => {
    const read = () => setRtt(link()?.rtt ?? null);
    const t = setInterval(read, 2000);
    return () => clearInterval(t);
  }, [link]);
  if (status !== "online" || rtt === null) return <StatusDot status={status} />;
  const tone = rtt < 150 ? "text-white/55" : rtt < 350 ? "text-yellow-300" : "text-red-400";
  return (
    <span className={`flex shrink-0 items-center gap-1 text-[10px] tabular-nums ${tone}`} title={`Round trip to the game: ${rtt} ms`}>
      <StatusDot status={status} className={rtt < 150 ? "" : rtt < 350 ? "!bg-yellow-400" : "!bg-red-500"} />
      {rtt} ms
    </span>
  );
}

/** Your score in the header: it counts to the new value instead of jumping. */
function MyScore({ score }: { score: number }) {
  const shown = useAnimatedNumber(score);
  return <div className={`money text-2xl tabular-nums ${shown < 0 ? "!text-red-400" : ""}`}>{formatScore(shown)}</div>;
}

/** The moment your score changes: a banner with the points, a streak callout, and a buzz in the hand. (Announcer says it to a screen reader.) */
function ScoreToast({ score, streak }: { score: number; streak: number }) {
  const delta = useDelta(score, 2600);
  const key = delta?.key;
  const up = (delta?.amount ?? 0) > 0;
  useEffect(() => {
    if (key === undefined) return;
    haptic(up ? [40, 50, 90] : [160]);
    phoneSound(up ? "correct" : "incorrect");
  }, [key, up]);
  if (!delta) return null;
  return (
    <div key={delta.key} aria-hidden className={`anim-pop flex items-center justify-center gap-3 py-2.5 text-center font-bold ${up ? "bg-green-600" : "bg-red-600"}`}>
      <span className="text-2xl">{up ? "🎉" : "😬"}</span>
      <span className="text-2xl tabular-nums">{formatDelta(delta.amount)}</span>
      {up && streak >= 2 && <span className="rounded-full bg-black/25 px-2 py-0.5 text-sm">🔥 {streak} in a row</span>}
    </div>
  );
}
