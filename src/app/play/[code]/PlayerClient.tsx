"use client";

import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { getPlayerToken, setPlayerToken, clearPlayerToken, useGame } from "@/client/useGame";
import { sound } from "@/client/sound";
import { haptic } from "@/client/haptics";
import { useClueFont } from "@/client/warmFont";
import { buzzTimes } from "@/client/buzzTimes";
import { useWakeLock } from "@/client/useWakeLock";
import { DrawingPad } from "@/components/DrawingPad";
import { Ink } from "@/components/Ink";
import type { Media } from "@/shared/board";
import { ConnBanner, MediaView, StatusDot, TimerBar, contestantName, contestants, formatDelta, formatScore, ordinal, playerName, useAnimatedNumber, useCountdown, useBoardTheme, useDelta } from "@/components/game";
import type { GameView } from "@/engine/views";
import { AVATAR_CANVAS, FINAL_CANVAS, NAME_CANVAS, isEmptyDrawing, type Drawing } from "@/shared/strokes";
import { fetchProfile, linkSeat, saveProfile, setRemembering, wantsRemembering } from "@/client/playerProfile";
import { REACTIONS } from "@/shared/lists";
import type { MiniView } from "@/shared/protocol";
import { PARTY_KINDS } from "@/shared/minigames";
import { DdWagerCard, VoteCard, WagerSlider } from "./extras";
import { PushAlerts, useRememberGame } from "@/components/PushAlerts";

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

  // Wanted when an answer is first shown, which is a while off: let the page get going first.
  useClueFont(2500);

  // Browsers only allow sound after a tap, so switch audio on with the player's touches (joining,
  // drawing their name…). Then the "buzzers are open" alert can play before they ever buzz.
  //
  // Starting the sound system holds the page up for 40 ms or more, so it must not come before
  // the touch has been dealt with: for a phone that reloaded mid-game the first touch is a buzz.
  // Listening on the way back up (not capture) runs it after the buzzer's own handler, still
  // inside the same touch, which is what browsers ask for. Safari counts a tap only when the
  // finger lifts, and iOS stops the audio again when the page goes to the background, so every
  // tap tries until it runs: once it does, a tap costs nothing.
  useEffect(() => {
    const unlock = () => {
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
  useEffect(() => {
    const t = setInterval(() => setSoundReady(sound().unlocked), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 1800);
    return () => clearTimeout(t);
  }, [flash]);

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
        <ConnBanner status={status} error={error} onRetry={reconnect} />
        {status === "error" ? (
          <>
            <div className="text-5xl">🤔</div>
            <h1 className="text-xl font-bold">{error !== "Game not found" ? error : code.length > 6 ? "This link no longer works" : `No game with code ${code}`}</h1>
            <Link href="/join" className="btn-primary">Try another code</Link>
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
        <AudienceStage view={view} emit={emit} />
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
        <PushAlerts emit={emit} online={status === "online"} variant="bell" />
        <Signal status={status} link={link} />
      </header>
      {view.phase === "lobby" && <PushAlerts emit={emit} online={status === "online"} variant="bar" />}
      <ScoreToast score={view.scores[me.contestantId ?? ""] ?? 0} streak={view.streaks[me.contestantId ?? ""] ?? 0} />
      {flash && <div className="bg-red-600 py-2 text-center font-semibold">{flash}</div>}
      {!soundReady && view.settings.sound.playerBuzzSound && view.phase !== "finished" && (
        <div className="bg-[var(--board)] py-2 text-center text-sm font-semibold text-white/90">🔇 Tap anywhere to turn on buzzer sounds</div>
      )}
      <div className="flex flex-1 flex-col p-4">
        <PlayerStage view={view} mini={mini} emit={emit} buzz={buzz} pressed={pressed} opening={opening} note={note} now={now} onFlash={setFlash} />
      </div>
    </main>
  );
}

type Emit = ReturnType<typeof useGame>["emit"];
type Buzz = ReturnType<typeof useGame>["buzz"];
/** Adds a line to the detailed record of the clue on screen. */
type Note = ReturnType<typeof useGame>["note"];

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
  const tone = rtt < 150 ? "text-white/40" : rtt < 350 ? "text-yellow-300" : "text-red-400";
  return (
    <span className={`flex shrink-0 items-center gap-1 text-[10px] tabular-nums ${tone}`} title={`Round trip to the game: ${rtt} ms`}>
      <StatusDot status={status} className={rtt < 150 ? "" : rtt < 350 ? "!bg-yellow-400" : "!bg-red-500"} />
      {rtt} ms
    </span>
  );
}

/** Host setting "sounds on players' own phones"; read by every phone sound below. */
let phoneSoundsOn = true;

/** Play a sound on this phone, if the host allows phone sounds and the browser has let audio start. */
function phoneSound(cue: string, arg?: number) {
  if (phoneSoundsOn && sound().unlocked) sound().play(cue, arg);
}

/** Sounds for the moments a player should notice without looking at the TV. */
function usePhoneSounds(view: GameView | null) {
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

/** Your score in the header: it counts to the new value instead of jumping. */
function MyScore({ score }: { score: number }) {
  const shown = useAnimatedNumber(score);
  return <div className={`money text-2xl tabular-nums ${shown < 0 ? "!text-red-400" : ""}`}>{formatScore(shown)}</div>;
}

/** The moment your score changes: a banner with the points, a streak callout, and a buzz in the hand. */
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
    <div key={delta.key} role="status" aria-live="polite" className={`anim-pop flex items-center justify-center gap-3 py-2.5 text-center font-bold ${up ? "bg-green-600" : "bg-red-600"}`}>
      <span className="text-2xl">{up ? "🎉" : "😬"}</span>
      <span className="text-2xl tabular-nums">{formatDelta(delta.amount)}</span>
      {up && streak >= 2 && <span className="rounded-full bg-black/25 px-2 py-0.5 text-sm">🔥 {streak} in a row</span>}
    </div>
  );
}

/**
 * Between clues there is nothing to press, so show the things players ask out loud:
 * where am I, who is ahead, and whose turn is it to pick.
 */
function BetweenClues({ view, emit }: { view: GameView; emit?: Emit }) {
  const me = view.me!;
  const ranked = [...contestants(view)].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0));
  const scoreOf = (id: string) => view.scores[id] ?? 0;
  const mine = scoreOf(me.contestantId ?? "");
  const place = 1 + ranked.filter((c) => scoreOf(c.id) > mine).length;
  const tied = ranked.filter((c) => scoreOf(c.id) === mine).length > 1;
  const ahead = [...ranked].reverse().find((c) => scoreOf(c.id) > mine);
  const runnerUp = ranked.find((c) => c.id !== me.contestantId);
  let standing = "";
  if (ranked.length > 1 && me.contestantId) {
    if (place === 1) standing = tied ? "Tied for the lead" : `In the lead by ${formatScore(mine - scoreOf(runnerUp?.id ?? ""))}`;
    else standing = `${tied ? "Tied for " : ""}${ordinal(place)} · ${formatScore(scoreOf(ahead!.id) - mine)} behind ${ahead!.name}`;
  }
  const myPick = !!view.controlId && view.controlId === me.contestantId;
  const top = ranked.slice(0, 5);
  const rows = top.some((c) => c.id === me.contestantId) || !me.contestantId ? top : [...top.slice(0, 4), ranked.find((c) => c.id === me.contestantId)!];
  const [tab, setTab] = usePhoneTab();
  const canPick = myPick && view.settings.autoHost && !!emit && !view.paused && !view.roundComplete;
  const pick = canPick ? (clueId: string) => void emit!("player:pick", { clueId }) : undefined;
  return (
    <div className="flex flex-1 flex-col gap-3">
      {view.paused ? (
        <div className="card text-center text-lg font-semibold">⏸ Paused</div>
      ) : view.roundComplete ? (
        <div className="card text-center text-lg font-semibold">Round complete! The next one is coming up.</div>
      ) : myPick ? (
        <div className="anim-pop rounded-2xl bg-gold p-4 text-center text-black">
          <div className="text-3xl">🎯</div>
          <div className="text-2xl font-black">Your pick!</div>
          <div className="text-sm font-medium">{canPick ? "Tap a clue below." : "Call out a category and an amount."}</div>
        </div>
      ) : (
        <div className="card text-center text-white/70">{view.controlId ? `${contestantName(view, view.controlId)} picks the next clue.` : view.clue ? "Next clue coming up…" : "Waiting for the next clue…"}</div>
      )}
      {view.board && (
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-white/5 p-1" role="tablist" aria-label="What to show between clues">
          {(["scores", "board"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={`rounded-lg py-2 text-sm font-semibold ${tab === t ? "bg-gold text-black" : "text-white/70"}`} onClick={() => setTab(t)}>
              {t === "scores" ? "🏆 Scores" : "▦ Board"}
            </button>
          ))}
        </div>
      )}
      {view.board && (tab === "board" || canPick) ? <PhoneBoard view={view} onPick={pick} /> : (
      <>
      {standing && (
        <div className="text-center">
          <div className="text-xs uppercase tracking-wide text-white/50">Your standing</div>
          <div className="text-xl font-bold">{place === 1 ? "🥇 " : ""}{standing}</div>
        </div>
      )}
      <ol className="flex flex-col gap-1.5">
        {rows.map((c) => {
          const isMe = c.id === me.contestantId;
          const streak = view.streaks[c.id] ?? 0;
          return (
            <li key={c.id} className={`flex items-center gap-3 rounded-xl px-3 py-2 ${isMe ? "bg-gold/15 ring-1 ring-gold" : "bg-white/5"}`}>
              <span className="w-6 text-center font-bold text-white/60">{1 + ranked.filter((x) => scoreOf(x.id) > scoreOf(c.id)).length}</span>
              <span className="min-w-0 flex-1 truncate font-semibold" style={c.color ? { color: c.color } : undefined}>
                {c.name}
                {isMe && <span className="ml-1.5 text-xs font-normal text-white/60">you</span>}
              </span>
              {streak >= 3 && <span className="text-sm">🔥{streak}</span>}
              <span className={`money text-lg tabular-nums ${scoreOf(c.id) < 0 ? "!text-red-400" : ""}`}>{formatScore(scoreOf(c.id))}</span>
            </li>
          );
        })}
      </ol>
      {ranked.length > rows.length && <div className="text-center text-xs text-white/40">+{ranked.length - rows.length} more playing</div>}
      </>
      )}
    </div>
  );
}

const PHONE_TAB_KEY = "tp:phone-tab";
type PhoneTab = "scores" | "board";

/** Scores or the board between clues. The phone remembers which one its owner picked. */
function usePhoneTab(): [PhoneTab, (t: PhoneTab) => void] {
  const [tab, setTab] = useState<PhoneTab>("scores");
  useEffect(() => {
    try {
      if (localStorage.getItem(PHONE_TAB_KEY) === "board") setTab("board");
    } catch {}
  }, []);
  const choose = useCallback((t: PhoneTab) => {
    setTab(t);
    try {
      localStorage.setItem(PHONE_TAB_KEY, t);
    } catch {}
  }, []);
  return [tab, choose];
}

/** The narrowest a category's column gets on a phone. Boards with more columns than fit scroll sideways. */
const PHONE_COL_MIN = "2.9rem";

/**
 * The board on a phone, laid out like the big screen: a column for each category with its
 * name on top and the amounts going down, and an empty cell where a clue has been played.
 * For players who cannot see the big screen (playing over a call) or want to plan a pick.
 */
function PhoneBoard({ view, onPick }: { view: GameView; onPick?: (clueId: string) => void }) {
  const board = view.board;
  if (!board) return null;
  const playable = board.categories.flatMap((cat) => cat.clues).filter((q) => q.playable);
  const left = playable.filter((q) => !q.used).length;
  const cols = Math.max(1, board.categories.length);
  const rows = Math.max(board.values.length, ...board.categories.map((cat) => cat.clues.length));
  return (
    <div className="flex flex-col gap-2" aria-label="The board">
      <div className="flex items-baseline justify-between gap-3 text-xs text-white/50">
        <span className="min-w-0 truncate uppercase tracking-wide">{view.rounds[view.roundIndex]?.name}</span>
        <span className="shrink-0">{left} of {playable.length} clues left</span>
      </div>
      <div className="overflow-x-auto rounded-lg bg-black p-[3px]">
        <div className="grid gap-[3px]" style={{ gridTemplateColumns: `repeat(${cols}, minmax(${PHONE_COL_MIN}, 1fr))` }}>
          {board.categories.map((cat) => (
            <div key={cat.id} className="@container board-cell grid min-h-[3.25rem] place-items-center overflow-hidden px-0.5 py-1 text-center">
              <span className="cat-text max-w-full hyphens-auto break-words text-[length:clamp(0.5rem,19cqw,0.85rem)]">{cat.name}</span>
            </div>
          ))}
          {Array.from({ length: rows }).flatMap((_, ri) =>
            board.categories.map((cat) => {
              const q = cat.clues[ri];
              const show = !!q && q.playable && !q.used;
              // The player whose pick it is taps a clue to choose it.
              if (show && onPick)
                return (
                  <button key={`${cat.id}-${ri}`} type="button" onClick={() => onPick(q.id)} className="@container board-cell grid aspect-[4/3] place-items-center ring-1 ring-inset ring-gold/60 active:scale-95" aria-label={`Pick ${cat.name}, ${formatScore(q.value)}`}>
                    <span className="money text-[length:clamp(0.6rem,31cqw,1.2rem)] tabular-nums">${q.value}</span>
                  </button>
                );
              return (
                <div key={`${cat.id}-${ri}`} className="@container board-cell grid aspect-[4/3] place-items-center" aria-label={q?.playable ? `${cat.name}, ${formatScore(q.value)}${q.used ? ", played" : ""}` : undefined}>
                  {show && <span className="money text-[length:clamp(0.6rem,31cqw,1.2rem)] tabular-nums">${q.value}</span>}
                </div>
              );
            }),
          )}
        </div>
      </div>
    </div>
  );
}

function Center({ children }: { children: React.ReactNode }) {
  return <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">{children}</main>;
}

// --------------------------------------------------------------------- join

function JoinForm({ view, emit, code, rejoinName }: { view: GameView; emit: Emit; code: string; rejoinName?: string }) {
  const [name, setName] = useState(rejoinName ?? "");
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [avatar, setAvatar] = useState<Drawing | null>(null);
  const [lookTab, setLookTab] = useState<"name" | "face">("name");
  const [teamId, setTeamId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [seats, setSeats] = useState<{ id: string; name: string }[]>([]);
  // The saved player for this device or account, if any: fills in the name and drawings.
  const [saved, setSaved] = useState<{ signature: Drawing | null; avatar: Drawing | null } | null>(null);
  const [remember, setRemember] = useState(true);
  useEffect(() => {
    setRemember(wantsRemembering());
    let live = true;
    void fetchProfile().then((p) => {
      if (!live || !p) return;
      setName((n) => n || p.name);
      setDrawing(p.signature);
      setAvatar(p.avatar);
      setSaved({ signature: p.signature, avatar: p.avatar });
    });
    return () => {
      live = false;
    };
  }, []);
  const closed = view.lobbyLocked || (view.phase !== "lobby" && !view.settings.allowLateJoin);
  const canWatch = view.settings.audience;
  // An audience link (?audience=1) opens straight on "join the audience".
  const [watchOnly, setWatchOnly] = useState(false);
  useEffect(() => setWatchOnly(new URLSearchParams(window.location.search).get("audience") === "1"), []);
  // A watch token in place of the room code (an audience link): this page can only join the audience.
  const viaWatch = code.length > 6;
  const asWatcher = viaWatch ? canWatch : watchOnly && canWatch && !closed;

  // Seats whose phone dropped off: let the person take theirs back by name.
  const playerCount = view.players.length;
  useEffect(() => {
    if (rejoinName || !view.settings.reclaimSeats) return;
    let live = true;
    void emit("player:seats", {}).then((r) => {
      if (live && r.ok) setSeats((r.data as { seats: { id: string; name: string }[] }).seats ?? []);
    });
    return () => {
      live = false;
    };
  }, [emit, rejoinName, playerCount, view.settings.reclaimSeats]);

  async function done(res: Awaited<ReturnType<Emit>>, keep: "save" | "link" | "no") {
    if (!res.ok) {
      setBusy(false);
      return setErr(res.error);
    }
    const data = res.data as { playerToken?: string };
    if (data.playerToken) setPlayerToken(code, data.playerToken);
    // Remember the player (if they want that) and count this seat toward their stats. The
    // game itself never waits on this.
    if (keep !== "no" && (keep === "link" ? saved : remember)) {
      const token = data.playerToken ?? getPlayerToken(code);
      void (async () => {
        if (keep === "save") {
          const r = await saveProfile({
            name: name.trim(),
            signature: drawing && !isEmptyDrawing(drawing) ? drawing : null,
            ...(view.settings.avatars ? { avatar: avatar && !isEmptyDrawing(avatar) ? avatar : null } : {}),
          });
          if (!r.profile) return;
        }
        await linkSeat(token);
      })();
    }
    setBusy(false);
  }
  async function submit(asAudience = false) {
    setBusy(true);
    setErr(null);
    await done(
      await emit("player:join", {
        name: name.trim(),
        signature: !asAudience && drawing && !isEmptyDrawing(drawing) ? drawing : null,
        avatar: !asAudience && avatar && !isEmptyDrawing(avatar) ? avatar : null,
        teamId,
        audience: asAudience || undefined,
      }),
      asAudience ? "no" : "save",
    );
  }
  async function reclaim(playerId: string) {
    setBusy(true);
    setErr(null);
    await done(await emit("player:reclaim", { playerId }), "link");
  }

  const nameField = (
    <label className="flex flex-col gap-1">
      <span className="text-sm text-white/70">Your name</span>
      <input className="input text-lg" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} placeholder="Type your name" autoComplete="nickname" />
    </label>
  );
  const seatPicker = seats.length > 0 && !rejoinName && (
    <div className="rounded-xl border border-line bg-white/5 p-3">
      <div className="mb-2 text-sm text-white/70">Already playing and lost your connection? Tap your name to take your seat back.</div>
      <div className="flex flex-wrap gap-2">
        {seats.map((seat) => (
          <button key={seat.id} type="button" className="btn-ghost !py-2" disabled={busy} onClick={() => reclaim(seat.id)}>
            {seat.name}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col gap-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs uppercase tracking-wide text-white/50">Joining</div>
          <h1 className="cat-text truncate text-2xl">{view.title}</h1>
        </div>
        {!viaWatch && <div className="money shrink-0 rounded-lg bg-white/5 px-2 py-1 text-lg tracking-widest">{code}</div>}
      </div>
      {(closed || asWatcher || viaWatch) && !rejoinName ? (
        <>
          {asWatcher ? (
            <div className="card text-center">
              You&apos;re joining the audience.
              {!viaWatch && <button type="button" className="mt-1 block w-full text-sm text-white/60 underline" onClick={() => setWatchOnly(false)}>I want to play instead</button>}
            </div>
          ) : viaWatch ? (
            <div className="card text-center">This game isn&apos;t taking an audience right now.</div>
          ) : (
            <>
              <div className="card text-center">{view.lobbyLocked ? "The host has locked the room." : "This game has already started and isn't accepting new players."}</div>
              {seatPicker}
            </>
          )}
          {canWatch && (
            <>
              <p className="text-center text-sm text-white/70">{asWatcher ? "Send reactions to the big screen and cheer for a player." : "You can still watch: send reactions to the big screen and cheer for a player."}</p>
              {nameField}
              {err && <div className="rounded-lg bg-red-600/20 p-3 text-red-300">{err}</div>}
              <button className="btn-primary py-4 text-xl" disabled={busy || !name.trim()} onClick={() => submit(true)}>
                {busy ? "Joining…" : "👀 Join the audience"}
              </button>
            </>
          )}
          {!canWatch && err && <div className="rounded-lg bg-red-600/20 p-3 text-red-300">{err}</div>}
        </>
      ) : (
        <>
          {seatPicker}
          {nameField}
          <div>
            {view.settings.avatars && (
              <div className="mb-2 grid grid-cols-2 gap-1 rounded-xl bg-white/5 p-1" role="tablist">
                {(["name", "face"] as const).map((t) => {
                  const d = t === "name" ? drawing : avatar;
                  return (
                    <button key={t} type="button" role="tab" aria-selected={lookTab === t} className={`rounded-lg py-2 text-sm font-semibold ${lookTab === t ? "bg-gold text-black" : "text-white/70"}`} onClick={() => setLookTab(t)}>
                      {t === "name" ? "✍️ Sign your name" : "🎨 Draw your face"}
                      {d && !isEmptyDrawing(d) ? " ✓" : ""}
                    </button>
                  );
                })}
              </div>
            )}
            {lookTab === "name" || !view.settings.avatars ? (
              <DrawingPad key={`name-${saved ? "s" : "n"}`} width={NAME_CANVAS.w} height={NAME_CANVAS.h} multiColor={view.settings.multiColor} initial={drawing} onChange={setDrawing} placeholder="Draw your name here" />
            ) : (
              <div className="mx-auto max-w-[17rem]">
                <DrawingPad key={`face-${saved ? "s" : "n"}`} width={AVATAR_CANVAS.w} height={AVATAR_CANVAS.h} multiColor={view.settings.multiColor} initial={avatar} onChange={setAvatar} placeholder="A face, a pig, anything" />
              </div>
            )}
            <div className="mt-1 text-center text-xs text-white/40">Optional. Shown on the big screen.</div>
          </div>
          {view.settings.familyMode && <p className="text-xs text-white/50">Family mode is on: the host approves drawings before they appear on the big screen.</p>}
          {view.settings.mode === "team" && view.teams.length > 0 && (
            <div>
              <div className="mb-1 text-sm text-white/70">Team (host can change this)</div>
              <div className="flex flex-wrap gap-2">
                {view.teams.map((t) => (
                  <button key={t.id} type="button" onClick={() => setTeamId(t.id)} className={`btn-ghost ${teamId === t.id ? "!border-white" : ""}`} style={{ color: t.color }}>
                    {t.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          {err && <div className="rounded-lg bg-red-600/20 p-3 text-red-300">{err}</div>}
          <div className="flex items-center justify-between gap-3 text-sm text-white/70">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={remember}
                onChange={(e) => {
                  setRemember(e.target.checked);
                  setRemembering(e.target.checked);
                }}
              />
              Remember me on this device
            </label>
            <Link href="/player" className="shrink-0 underline underline-offset-2">{saved ? "My player card" : "What's this?"}</Link>
          </div>
          {/* Always in reach: the button stays at the bottom of the screen while the page scrolls. */}
          <div className="sticky bottom-0 z-10 -mx-4 bg-gradient-to-t from-[var(--ui-bg)] from-70% to-transparent px-4 pb-3 pt-5">
            <button className="btn-primary w-full py-4 text-xl" disabled={busy || !name.trim()} onClick={() => submit(false)}>
              {busy ? "Joining…" : rejoinName ? "Rejoin game" : "Join game"}
            </button>
          </div>
          {canWatch && !rejoinName && (
            <button type="button" className="text-sm text-white/60 underline disabled:opacity-40" disabled={busy || !name.trim()} onClick={() => submit(true)}>
              Just watching? Join the audience instead
            </button>
          )}
        </>
      )}
    </main>
  );
}

// ----------------------------------------------------------------- audience

/** Watching only: follow along, send reactions, and cheer for a contestant. */
function AudienceStage({ view, emit }: { view: GameView; emit: Emit }) {
  const me = view.me!;
  const [msg, setMsg] = useState<string | null>(null);
  const ranked = [...contestants(view)].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0));
  const c = view.clue;
  const f = view.final;
  const [tab, setTab] = usePhoneTab();
  const boardUp = !!view.board && !view.onBreak && (view.phase === "board" || view.phase === "clue");
  async function cheer(id: string) {
    const r = await emit("player:cheer", { contestantId: me.cheerFor === id ? null : id });
    setMsg(r.ok ? null : r.error);
  }
  return (
    <>
      <header className="flex items-center gap-3 border-b border-white/10 bg-[var(--board-deep)] px-4 py-2">
        <span className="rounded-full bg-white/15 px-2 py-0.5 text-xs font-semibold">👀 AUDIENCE</span>
        <span className="min-w-0 flex-1 truncate font-semibold">{me.name}</span>
        <span className="truncate text-sm text-white/60">{view.title}</span>
      </header>
      <div className="flex flex-1 flex-col gap-4 p-4">
        <div className="card text-center">
          {view.phase === "lobby" && <p>You&apos;re in the audience. Watch the big screen: the game starts soon.</p>}
          {view.phase === "board" && <p className="text-white/70">{view.onBreak ? "☕ Break. The game carries on soon." : "Waiting for the next clue…"}</p>}
          {view.phase === "clue" && c && (
            <>
              <div className="text-sm text-white/60">{c.category} · {formatScore(c.value)}</div>
              <p className="mt-1 text-lg font-semibold">{c.text ?? "Daily Double! Waiting for the wager…"}</p>
              <CluePhoto media={c.media} />
              {c.answer && <p className="mt-2 text-gold">{c.answer}</p>}
            </>
          )}
          {view.phase === "final" && f && (
            <>
              <div className="text-sm text-white/60">Final · {f.category}</div>
              {f.text && <p className="mt-1 text-lg font-semibold">{f.text}</p>}
              <CluePhoto media={f.media} />
              {f.answer && <p className="mt-2 text-gold">{f.answer}</p>}
            </>
          )}
          {view.phase === "finished" && <p className="text-lg font-semibold">🏁 Game over! {ranked[0] ? `${ranked[0].name} wins.` : ""}</p>}
        </div>

        {boardUp && (
          <>
            <button type="button" className="btn-ghost !py-2 text-sm" aria-expanded={tab === "board"} onClick={() => setTab(tab === "board" ? "scores" : "board")}>
              {tab === "board" ? "Hide the board" : "▦ Show the board"}
            </button>
            {tab === "board" && <PhoneBoard view={view} />}
          </>
        )}

        {ranked.length > 0 && (
          <div>
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="font-semibold">📣 Who are you cheering for?</h2>
              <span className="text-xs text-white/50">The most-cheered player wins Crowd Favorite</span>
            </div>
            <div className="flex flex-col gap-2">
              {ranked.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={me.cheerFor === r.id}
                  disabled={view.phase === "finished"}
                  onClick={() => cheer(r.id)}
                  className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left ${me.cheerFor === r.id ? "border-gold bg-gold/15" : "border-line bg-white/5"}`}
                >
                  <span className="text-xl">{me.cheerFor === r.id ? "📣" : "🤍"}</span>
                  <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: r.color }}>{r.name}</span>
                  {(view.crowd.cheers[r.id] ?? 0) > 0 && <span className="text-xs text-white/60">{view.crowd.cheers[r.id]} cheering</span>}
                  <span className={`money ${(view.scores[r.id] ?? 0) < 0 ? "!text-red-400" : ""}`}>{formatScore(view.scores[r.id] ?? 0)}</span>
                </button>
              ))}
            </div>
            {msg && <div className="mt-2 text-sm text-red-300">{msg}</div>}
          </div>
        )}
        <div className="mt-auto">{view.settings.reactions && <ReactionBar emit={emit} />}</div>
      </div>
    </>
  );
}

// -------------------------------------------------------------------- stage

function PlayerStage({ view, mini, emit, buzz, pressed, opening, note, now, onFlash }: { view: GameView; mini: MiniView | null; emit: Emit; buzz: Buzz; pressed: boolean; opening: Opening | null; note: Note; now: () => number; onFlash: (s: string) => void }) {
  // Before the game, and during a break in the middle of it, the phone is in the lobby.
  if (view.phase === "lobby" || view.onBreak) return <LobbyWait view={view} mini={mini} emit={emit} now={now} />;
  // Reactions stay out of the way while a clue is live so nobody mis-taps the buzzer.
  const quiet =
    view.phase === "board" ||
    view.phase === "finished" ||
    (view.phase === "clue" && view.clue?.stage === "revealed") ||
    (view.phase === "final" && ["closed", "reveal", "done"].includes(view.final?.stage ?? ""));
  const c = view.clue;
  const myDdWager = !!c?.dailyDouble && c.dailyDouble.wager === null && view.settings.autoHost && !!view.me?.contestantId && c.dailyDouble.contestantId === view.me.contestantId;
  return (
    <>
      {view.vote && <VoteCard key={`${view.vote.kind}:${view.vote.contestantId}:${view.vote.endsAt}`} view={view} emit={emit} now={now} />}
      {myDdWager ? (
        <DdWagerCard key={c!.id} view={view} emit={emit} />
      ) : view.phase === "final" ? (
        <FinalPlayer view={view} emit={emit} now={now} />
      ) : view.phase === "finished" ? (
        <Finished view={view} />
      ) : view.clue?.allPlay ? (
        <AllPlayPlayer key={view.clue.id} view={view} emit={emit} now={now} />
      ) : view.phase === "board" && !view.clue ? (
        <BetweenClues view={view} emit={emit} />
      ) : view.vote?.canVote ? null : (
        <Buzzer view={view} press={buzz} sent={pressed} opening={opening} note={note} now={now} onFlash={onFlash} />
      )}
      {view.settings.reactions && quiet && <ReactionBar emit={emit} />}
    </>
  );
}

function ReactionBar({ emit }: { emit: Emit }) {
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

/** All-play clue: everyone writes (or types) an answer; the host rules on each one. */
function AllPlayPlayer({ view, emit, now }: { view: GameView; emit: Emit; now: () => number }) {
  const me = view.me!;
  const c = view.clue!;
  const ap = c.allPlay!;
  const [answer, setAnswer] = useState<Drawing | null>(me.allPlayAnswer);
  const [typed, setTyped] = useState(me.allPlayTyped ?? "");
  const [saved, setSaved] = useState<"idle" | "saving" | "saved" | "error">(me.allPlayAnswer || me.allPlayTyped ? "saved" : "idle");
  const [msg, setMsg] = useState<string | null>(null);
  const pending = useRef<NodeJS.Timeout | null>(null);
  const writing = ap.stage === "writing" && c.stage !== "revealed";
  const left = useCountdown(writing ? ap.endsAt : null, now);

  const submit = useCallback(
    async (d: Drawing | null, t: string) => {
      setSaved("saving");
      const r = await emit("player:allPlayAnswer", { drawing: d && !isEmptyDrawing(d) ? d : null, typed: t || undefined });
      setSaved(r.ok ? "saved" : "error");
      setMsg(r.ok ? null : r.error);
    },
    [emit],
  );
  const queue = (d: Drawing | null, t: string) => {
    if (pending.current) clearTimeout(pending.current);
    setSaved("idle");
    pending.current = setTimeout(() => void submit(d, t), 2200);
  };
  useEffect(() => () => {
    if (pending.current) clearTimeout(pending.current);
  }, []);
  // Flush right before time runs out.
  useEffect(() => {
    if (left !== null && left < 900 && left > 0 && saved === "idle") {
      if (pending.current) clearTimeout(pending.current);
      void submit(answer, typed);
    }
  }, [left, saved, answer, typed, submit]);

  const header = (
    <div className="rounded-xl bg-[var(--board)] p-3 text-center">
      <div className="text-xs uppercase text-white/60">{c.category} · ${c.value} · everybody plays</div>
      <div className="mt-1 text-sm">{c.text}</div>
      {c.media && <MediaView media={c.media} className="mx-auto mt-2 max-h-40 rounded" />}
      {c.stage === "revealed" && <div className="clue-text mt-2 text-lg text-gold">{c.answer}</div>}
    </div>
  );

  if (!me.contestantId) return <Center>{header}<p className="text-white/60">Watch the big screen.</p></Center>;

  if (writing) {
    return (
      <div className="flex flex-col gap-3">
        {header}
        {view.timer && <TimerBar startedAt={view.timer.startedAt} endsAt={view.timer.endsAt} now={now} />}
        <DrawingPad
          width={FINAL_CANVAS.w}
          height={FINAL_CANVAS.h}
          multiColor={view.settings.multiColor}
          initial={me.allPlayAnswer}
          onChange={(d) => {
            setAnswer(d);
            queue(d, typed);
          }}
          placeholder="Write your answer"
        />
        <input
          className="input"
          placeholder="Or type it (optional)"
          maxLength={200}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            queue(answer, e.target.value);
          }}
        />
        <button className="btn-primary py-3 text-lg" onClick={() => void submit(answer, typed)} disabled={saved === "saving"}>
          {saved === "saved" ? "✓ Answer saved (tap to resave)" : saved === "saving" ? "Saving…" : "Lock in answer"}
        </button>
        {msg && <div className="text-red-300">{msg}</div>}
      </div>
    );
  }

  const judged = ap.judged[me.contestantId];
  return (
    <div className="flex flex-1 flex-col items-center gap-3 text-center">
      {header}
      <div className="text-5xl">{judged === true ? "✅" : judged === false ? "❌" : "🤞"}</div>
      <h2 className="text-xl font-bold">{judged === true ? `Correct! +$${c.value}` : judged === false ? "Not this time" : "Pencils down! Watch the big screen"}</h2>
      {me.allPlayAnswer ? (
        <Ink drawing={me.allPlayAnswer} className="aspect-video w-full max-w-sm rounded-xl bg-[var(--board-deep)]" />
      ) : me.allPlayTyped ? (
        <p className="clue-text text-lg">{me.allPlayTyped}</p>
      ) : (
        <p className="text-white/60">You did not answer this one.</p>
      )}
    </div>
  );
}

/** Redraw your name or your face while waiting in the lobby. */
function EditCard({ view, emit, start, onClose }: { view: GameView; emit: Emit; start: "name" | "face"; onClose: () => void }) {
  const p = view.players.find((x) => x.id === view.me!.playerId)!;
  const faces = view.settings.avatars;
  const [tab, setTab] = useState<"name" | "face">(faces ? start : "name");
  const [sig, setSig] = useState<Drawing | null>(p.signature);
  const [face, setFace] = useState<Drawing | null>(p.avatar ?? null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const clean = (d: Drawing | null) => (d && !isEmptyDrawing(d) ? d : null);
  async function save() {
    setBusy(true);
    const r = await emit("player:signature", { signature: clean(sig), ...(faces ? { avatar: clean(face) } : {}) });
    setBusy(false);
    if (!r.ok) return setMsg(r.error);
    // Keep the saved player card in step, when this device remembers one.
    if (wantsRemembering()) void saveProfile({ name: p.name, signature: clean(sig), ...(faces ? { avatar: clean(face) } : {}) });
    onClose();
  }
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-3">
      <h2 className="text-lg font-semibold">Change how you look</h2>
      {faces && (
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-white/5 p-1" role="tablist">
          {(["name", "face"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={`rounded-lg py-2.5 font-semibold ${tab === t ? "bg-gold text-black" : "text-white/70"}`} onClick={() => setTab(t)}>
              {t === "name" ? "✍️ Name" : "🎨 Face"}
            </button>
          ))}
        </div>
      )}
      {tab === "name" ? (
        <DrawingPad key="name" width={NAME_CANVAS.w} height={NAME_CANVAS.h} multiColor={view.settings.multiColor} initial={sig} onChange={setSig} placeholder="Draw your name here" />
      ) : (
        <div className="mx-auto w-full max-w-[18rem]">
          <DrawingPad key="face" width={AVATAR_CANVAS.w} height={AVATAR_CANVAS.h} multiColor={view.settings.multiColor} initial={face} onChange={setFace} placeholder="A face, a pig, anything" />
        </div>
      )}
      {view.settings.familyMode && <p className="text-xs text-white/50">Family mode is on: the host approves drawings before they appear on the big screen.</p>}
      {msg && <div className="rounded-lg bg-red-600/20 p-3 text-red-300" role="alert">{msg}</div>}
      <div className="flex gap-2">
        <button className="btn-ghost flex-1 py-3" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="btn-primary flex-1 py-3" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </div>
  );
}

// The lobby games are only ever played in the lobby: a phone fetches them while it waits there,
// and a phone that loads the page in the middle of a game never does.
const loadMiniPad = () => import("@/components/minigames/MiniPad").then((m) => ({ default: m.MiniPad }));
const MiniPad = lazy(loadMiniPad);

function LobbyWait({ view, mini, emit, now }: { view: GameView; mini: MiniView | null; emit: Emit; now: () => number }) {
  useEffect(() => {
    void loadMiniPad().catch(() => {});
  }, []);
  const left = useCountdown(view.startingAt, now);
  const isVip = view.vipId === view.me!.playerId;
  const count = view.players.filter((x) => !x.removed).length;
  const me = view.me!;
  const p = view.players.find((x) => x.id === me.playerId)!;
  const [edit, setEdit] = useState<"name" | "face" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (edit) return <EditCard view={view} emit={emit} start={edit} onClose={() => setEdit(null)} />;
  // A bigger lobby game needs the whole screen: the game goes first, everything else waits.
  if (left === null && mini?.round && PARTY_KINDS[mini.round.kind]) {
    return (
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col gap-3 text-center">
        <Suspense fallback={null}>
          <MiniPad view={view} mini={mini} emit={emit} now={now} />
        </Suspense>
        {view.settings.reactions && <div className="mt-auto"><ReactionBar emit={emit} /></div>}
      </div>
    );
  }
  const badge = "absolute -bottom-1 -right-1 grid h-7 w-7 place-items-center rounded-full bg-gold text-sm text-black shadow";
  const starter = view.vipId ? (view.players.find((x) => x.id === view.vipId)?.name ?? "The host") : "The host";
  const soFar = `${count} ${count === 1 ? "player" : "players"} so far.`;
  return (
    <div className="mx-auto flex w-full max-w-md flex-1 flex-col gap-3 text-center">
      <section className="rounded-2xl border border-line bg-white/5 p-3">
        <div className="flex items-center gap-3">
          {view.settings.avatars && (
            <button type="button" aria-label="Change your face" className="relative grid h-20 w-20 shrink-0 place-items-center rounded-full bg-[var(--board-deep)] ring-2 ring-white/30 active:scale-95" onClick={() => setEdit("face")}>
              {p.avatar ? <Ink drawing={p.avatar} className="h-full w-full" /> : <span className="text-3xl opacity-60">🙂</span>}
              <span className={badge} aria-hidden>{p.avatar ? "✏️" : "＋"}</span>
            </button>
          )}
          <button type="button" aria-label="Redraw your name" className="relative aspect-[5/2] min-w-0 flex-1 rounded-xl bg-[var(--board)] p-1.5 active:scale-[0.98]" onClick={() => setEdit("name")}>
            {p.signature ? <Ink drawing={p.signature} className="h-full w-full" /> : <span className="cat-text grid h-full place-items-center truncate text-2xl">{p.name}</span>}
            <span className={badge} aria-hidden>✏️</span>
          </button>
        </div>
        <div className="mt-3 flex items-baseline justify-between gap-2 text-left text-sm">
          <span className="min-w-0 truncate">✅ You&apos;re in as <b>{p.name}</b></span>
          <span className="shrink-0 text-xs text-white/50">Tap {view.settings.avatars ? "either" : "it"} to redraw</span>
        </div>
        {p.signatureHidden && (
          <div className="mt-2 rounded-lg bg-yellow-400/10 p-2 text-left text-sm text-yellow-200">
            {view.settings.familyMode ? "Your drawings show on the big screen once the host approves them." : "The host hid your drawing. Try redrawing it."}
          </div>
        )}
      </section>

      {left !== null ? (
        <section className="rounded-2xl border border-gold/60 bg-gold/10 p-4">
          <div className="text-sm text-white/70">Starting in</div>
          <div className="money text-6xl">{Math.max(1, Math.ceil(left / 1000))}</div>
          {isVip && (
            <button className="btn-ghost mt-2 w-full" onClick={async () => { const r = await emit("player:start", { cancel: true }); setMsg(r.ok ? null : r.error); }}>
              Wait, not yet
            </button>
          )}
        </section>
      ) : view.onBreak ? (
        <BreakCard view={view} />
      ) : isVip ? (
        <section className="rounded-2xl border border-gold/60 bg-gold/10 p-3">
          <div className="mb-2 text-sm text-white/80">👑 You were first in, so you start the game. {soFar}</div>
          <button
            className="btn-primary w-full py-4 text-xl"
            onClick={async () => {
              if (count < 2 && !confirm("You are the only player so far. Start anyway?")) return;
              const r = await emit("player:start", {});
              setMsg(r.ok ? null : r.error);
            }}
          >
            Everybody&apos;s in!
          </button>
          {msg && <div className="mt-2 text-sm text-red-300" role="alert">{msg}</div>}
        </section>
      ) : (
        <section className="flex items-center gap-3 rounded-2xl border border-line bg-white/5 p-3 text-left">
          <span className="relative flex h-3 w-3 shrink-0" aria-hidden>
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-gold opacity-60" />
            <span className="relative inline-flex h-3 w-3 rounded-full bg-gold" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-semibold">Waiting for the game to start</div>
            <div className="text-sm text-white/60">{starter} starts it when everybody is in. {soFar}</div>
          </div>
        </section>
      )}

      {left === null && (
        <Suspense fallback={null}>
          <MiniPad view={view} mini={mini} emit={emit} now={now} />
        </Suspense>
      )}
      {view.settings.reactions && (
        <div className="mt-auto pt-2">
          <div className="text-xs text-white/50">Say hi on the big screen</div>
          <ReactionBar emit={emit} />
        </div>
      )}
    </div>
  );
}

/** A break in the middle of the game: your score and place, while the lobby games run. */
function BreakCard({ view }: { view: GameView }) {
  const me = view.me!;
  const scoreOf = (id: string) => view.scores[id] ?? 0;
  const all = contestants(view);
  const mine = scoreOf(me.contestantId ?? "");
  const place = 1 + all.filter((c) => scoreOf(c.id) > mine).length;
  const leader = [...all].sort((a, b) => scoreOf(b.id) - scoreOf(a.id))[0];
  return (
    <section className="rounded-2xl border border-gold/60 bg-gold/10 p-3 text-left">
      <div className="flex items-center gap-3">
        <span className="text-3xl" aria-hidden>☕</span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold">Break time</div>
          <div className="text-sm text-white/60">The host carries on with the game soon.</div>
        </div>
        {me.contestantId && (
          <div className="shrink-0 text-right">
            <div className={`money text-2xl tabular-nums ${mine < 0 ? "!text-red-400" : ""}`}>{formatScore(mine)}</div>
            {all.length > 1 && <div className="text-xs text-white/60">{ordinal(place)} of {all.length}</div>}
          </div>
        )}
      </div>
      {leader && all.length > 1 && leader.id !== me.contestantId && (
        <div className="mt-2 truncate text-sm text-white/60">
          In the lead: <b className="text-white/90">{leader.name}</b> with {formatScore(scoreOf(leader.id))}
        </div>
      )}
    </section>
  );
}

/** The clue's picture, sized so the buzzer stays on screen. Other media stays on the big screen. */
function CluePhoto({ media }: { media: Media | null | undefined }) {
  if (media?.type !== "image") return null;
  return <MediaView media={media} className="mx-auto mt-2 max-h-40 rounded" />;
}

/** `sent`: this phone has a press in the race that is on, and nobody is known to have got in yet. */
/** The buzzers of this clue open at `at` (performance.now() time), a moment from now. */
type Opening = { clue: string; at: number };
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
          <div className="text-xs uppercase text-white/60">{c.category} · ${c.value}</div>
          <div className={`mt-1 ${c.stage === "revealed" ? "text-sm text-white/70" : "text-base text-white/90"}`}>{c.text}</div>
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

// -------------------------------------------------------------------- final

function FinalPlayer({ view, emit, now }: { view: GameView; emit: Emit; now: () => number }) {
  const me = view.me!;
  const f = view.final!;
  const [wager, setWager] = useState<string>(me.finalWager?.toString() ?? "");
  const [msg, setMsg] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Drawing | null>(me.finalAnswer);
  const [typed, setTyped] = useState(me.finalTyped ?? "");
  const [saved, setSaved] = useState<"idle" | "saving" | "saved" | "error">(me.finalAnswer ? "saved" : "idle");
  const pending = useRef<NodeJS.Timeout | null>(null);
  const left = useCountdown(f.stage === "writing" ? f.endsAt : null, now);

  const submit = useCallback(
    async (d: Drawing | null, t: string) => {
      setSaved("saving");
      const r = await emit("player:finalAnswer", { drawing: d && !isEmptyDrawing(d) ? d : null, typed: t || undefined });
      setSaved(r.ok ? "saved" : "error");
      if (!r.ok) setMsg(r.error);
    },
    [emit],
  );

  // Autosave the drawing shortly after each stroke so nothing is lost at time's up.
  const queue = (d: Drawing | null, t: string) => {
    if (pending.current) clearTimeout(pending.current);
    setSaved("idle");
    pending.current = setTimeout(() => void submit(d, t), 2200);
  };
  useEffect(() => () => {
    if (pending.current) clearTimeout(pending.current);
  }, []);

  // Flush right before time runs out.
  useEffect(() => {
    if (left !== null && left < 900 && left > 0 && saved === "idle") {
      if (pending.current) clearTimeout(pending.current);
      void submit(answer, typed);
    }
  }, [left, saved, answer, typed, submit]);

  if (!me.finalEligible) {
    return (
      <Center>
        <div className="text-5xl">🍿</div>
        <h2 className="text-xl font-bold">You&apos;re sitting out Final Jeopardy</h2>
        <p className="text-white/60">{!me.contestantId ? "You're not on a team yet." : view.settings.finalEveryone ? "It started before you joined." : "Only players with a positive score play."} Watch the big screen!</p>
      </Center>
    );
  }

  if (f.stage === "category" || (f.stage === "clue" && me.finalWager === null)) {
    const anyWager = view.settings.finalAnyWager;
    const allIn = anyWager ? Math.max(0, view.scores[me.contestantId ?? ""] ?? 0) : me.finalMaxWager;
    const tooMuch = wager !== "" && Number(wager) > me.finalMaxWager;
    return (
      <div className="flex flex-col gap-4">
        <div className="rounded-xl bg-[var(--board)] p-4 text-center">
          <div className="text-sm uppercase text-white/60">Final Jeopardy category</div>
          <div className="cat-text mt-1 text-3xl">{f.category}</div>
        </div>
        <label className="flex flex-col gap-1">
          <span className="text-white/70">{anyWager ? "Your wager: any amount you like" : `Your wager (0 – ${formatScore(me.finalMaxWager)})`}</span>
          <input
            className="input text-center font-[family-name:var(--f-display)] text-4xl"
            inputMode="numeric"
            value={wager}
            onChange={(e) => setWager(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
            placeholder="0"
          />
        </label>
        <div className="flex gap-2">
          {allIn > 0 && <button className="btn-ghost flex-1" onClick={() => setWager(String(allIn))}>All in ({formatScore(allIn)})</button>}
          <button className="btn-ghost flex-1" onClick={() => setWager("0")}>Nothing</button>
        </div>
        <p className="text-center text-sm text-white/60">Right: you win your wager. Wrong: you lose it.</p>
        {tooMuch && <div className="text-red-300">The most you can wager is {formatScore(me.finalMaxWager)}.</div>}
        {msg && <div className="text-red-300">{msg}</div>}
        <button
          className="btn-primary py-4 text-xl"
          disabled={Number(wager || 0) > me.finalMaxWager}
          onClick={async () => {
            const r = await emit("player:finalWager", { amount: Number(wager || 0) });
            setMsg(r.ok ? null : r.error);
          }}
        >
          {me.finalWager !== null ? `Update wager (locked: $${me.finalWager.toLocaleString()})` : "Lock in wager"}
        </button>
        {me.finalWager !== null && <p className="text-center text-green-400">✓ Wager locked in. Wait for the clue…</p>}
      </div>
    );
  }

  if (f.stage === "clue" || f.stage === "writing") {
    return (
      <div className="flex flex-col gap-3">
        <div className="rounded-xl bg-[var(--board)] p-3 text-center">
          <div className="text-xs uppercase text-white/60">{f.category}</div>
          <div className="mt-1 text-sm">{f.text}</div>
          {f.media && <MediaView media={f.media} className="mx-auto mt-2 max-h-40 rounded" />}
        </div>
        {f.stage === "writing" && view.timer ? (
          <TimerBar startedAt={view.timer.startedAt} endsAt={view.timer.endsAt} now={now} />
        ) : (
          <div className="text-center text-sm text-white/60">Get ready — start writing when the timer starts (you can begin now).</div>
        )}
        <DrawingPad
          width={FINAL_CANVAS.w}
          height={FINAL_CANVAS.h}
          multiColor={view.settings.multiColor}
          initial={me.finalAnswer}
          onChange={(d) => {
            setAnswer(d);
            queue(d, typed);
          }}
          placeholder="Write your answer"
        />
        <input
          className="input"
          placeholder="Or type it (optional)"
          maxLength={200}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            queue(answer, e.target.value);
          }}
        />
        <button className="btn-primary py-3 text-lg" onClick={() => void submit(answer, typed)} disabled={saved === "saving"}>
          {saved === "saved" ? "✓ Answer saved — tap to resave" : saved === "saving" ? "Saving…" : "Lock in answer"}
        </button>
        {msg && <div className="text-red-300">{msg}</div>}
      </div>
    );
  }

  const r = me.contestantId ? f.revealed[me.contestantId] : null;
  return (
    <Center>
      <div className="w-full max-w-sm rounded-xl bg-[var(--board)] p-3">
        <div className="text-xs uppercase text-white/60">{f.category}</div>
        {f.text && <div className="mt-1 text-sm text-white/80">{f.text}</div>}
        {f.answer && <div className="clue-text mt-2 text-lg text-gold">{f.answer}</div>}
      </div>
      <div className="text-5xl">{r?.judged === true ? "✅" : r?.judged === false ? "❌" : "🤞"}</div>
      <h2 className="text-xl font-bold">{f.stage === "closed" ? "Pencils down!" : "Watch the big screen"}</h2>
      {me.finalAnswer && <Ink drawing={me.finalAnswer} className="aspect-video w-full max-w-sm rounded-xl bg-[var(--board-deep)]" />}
      {me.finalTyped && <p className="clue-text text-lg">“{me.finalTyped}”</p>}
      {me.finalWager !== null && <p className="text-white/60">Your wager: ${me.finalWager.toLocaleString()}</p>}
    </Center>
  );
}

function Finished({ view }: { view: GameView }) {
  const me = view.me!;
  const ids = view.settings.mode === "team" ? view.teams.map((t) => t.id) : view.players.filter((p) => !p.removed).map((p) => p.id);
  const ranked = [...ids].sort((a, b) => (view.scores[b] ?? 0) - (view.scores[a] ?? 0));
  const place = me.contestantId ? ranked.indexOf(me.contestantId) + 1 : 0;
  const won = place === 1;
  useEffect(() => {
    phoneSound(won ? "fanfare" : "applause");
  }, [won]);
  useEffect(() => {
    if (!won || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    haptic([60, 60, 60, 60, 200]);
    // Fetched only now: one player in a game ever sees it, so it is not part of every phone's page.
    let over = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    void import("canvas-confetti")
      .then(({ default: confetti }) => {
        if (over) return;
        void confetti({ particleCount: 140, spread: 80, origin: { y: 0.35 } });
        t = setTimeout(() => void confetti({ particleCount: 90, spread: 110, origin: { y: 0.5 } }), 700);
      })
      .catch(() => {});
    return () => {
      over = true;
      clearTimeout(t);
    };
  }, [won]);
  const medals = ["🥇", "🥈", "🥉"];
  return (
    <Center>
      <div className="text-6xl">{won ? "🏆" : place === 2 ? "🥈" : place === 3 ? "🥉" : "👏"}</div>
      <h2 className="text-2xl font-bold">{won ? "You won!" : place ? `You finished ${ordinal(place)} of ${ranked.length}` : "Game over"}</h2>
      <div className="money text-5xl">{formatScore(view.scores[me.contestantId ?? ""] ?? 0)}</div>
      {ranked.length > 1 && (
        <ol className="flex w-full max-w-xs flex-col gap-1.5 text-left">
          {ranked.slice(0, 3).map((id, i) => (
            <li key={id} className={`flex items-center gap-3 rounded-xl px-3 py-2 ${id === me.contestantId ? "bg-gold/15 ring-1 ring-gold" : "bg-white/5"}`}>
              <span className="text-xl">{medals[i]}</span>
              <span className="min-w-0 flex-1 truncate font-semibold">{contestantName(view, id)}</span>
              <span className="money text-lg tabular-nums">{formatScore(view.scores[id] ?? 0)}</span>
            </li>
          ))}
        </ol>
      )}
      {(view.awards ?? [])
        .filter((a) => a.winnerId === me.playerId || a.winnerId === me.contestantId)
        .map((a) => (
          <div key={a.id} className="w-full max-w-xs rounded-xl bg-white/10 p-3">
            <div className="text-3xl">{a.emoji}</div>
            <div className="font-bold text-gold">{a.title}</div>
            <div className="text-sm text-white/70">{a.detail}</div>
          </div>
        ))}
      {view.gameId && (
        <a href={`/r/${view.gameId}`} className="btn-ghost w-full max-w-xs">See the full results</a>
      )}
      <p className="text-white/60">Thanks for playing! Stay here — if the host starts a rematch you&apos;ll be moved automatically.</p>
    </Center>
  );
}
