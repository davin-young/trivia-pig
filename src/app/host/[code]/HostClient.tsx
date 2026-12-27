"use client";

import { Suspense, createContext, lazy, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useGame } from "@/client/useGame";
import { useWakeLock } from "@/client/useWakeLock";
import { sound } from "@/client/sound";
import { useClueFont } from "@/client/warmFont";
import type { GameView } from "@/engine/views";
import type { FxEvent, HostIntent, PresenceView } from "@/shared/protocol";
import { ConnBanner, LinkDot, StatusDot, contestants, formatScore, useBoardTheme } from "@/components/game";
import { Dialog, useTopDialog } from "@/components/Dialog";
import { BoardCheckNotice } from "@/components/builder/BoardCheckNotice";
import { MainPane } from "./main";
import { usePrivacyMode } from "./Peek";

// The side panels (players, display, sound, settings, history, speed, devices) are not needed to
// run a clue: they are fetched once the host screen is up, so they are there before a first tap.
const loadPanels = () => import("./panels");
const PanelBody = lazy(loadPanels);

/** More contestants than this and a wide host screen shows the scores in two columns. */
const SCORES_ONE_COLUMN = 9;

export interface HostCtx {
  view: GameView;
  presence: PresenceView | null;
  mini: import("@/shared/minigames").MiniView | null;
  act: (intent: HostIntent) => Promise<boolean>;
  emit: ReturnType<typeof useGame>["emit"];
  now: () => number;
  gameId: string;
  /** The board this game was started from (null when it is gone). */
  boardId: string | null;
  role: string;
  /** Take back the host's last step, and say what it was. */
  undo: () => Promise<void>;
  /** A short message. Plain news unless it says "error": only something that failed is red. */
  toast: (msg: string, kind?: ToastKind) => void;
  /** Open one of the side sheets (Devices, Settings…), or close it. */
  openPanel: (p: Panel) => void;
  /** Answers stay hidden on this device until the host holds to peek. */
  privacy: boolean;
  setPrivacy: (on: boolean) => void;
  /** This screen is connected right now. */
  online: boolean;
  /** The server's timing figures, while the Speed panel is open. */
  diag: import("@/shared/protocol").DiagView | null;
}
type ToastKind = "info" | "error";
/** The same step sent again this soon is a double tap: it is answered with what the first one got. */
const DOUBLE_TAP_MS = 600;

const Ctx = createContext<HostCtx | null>(null);

/** Where this device's "play game sounds here" choice is kept: "auto" | "on" | "off". */
export const HOST_SOUND_KEY = "tp:host-sound";
export type HostSoundMode = "auto" | "on" | "off";
export function hostSoundMode(): HostSoundMode {
  try {
    const v = localStorage.getItem(HOST_SOUND_KEY);
    return v === "on" || v === "off" ? v : "auto";
  } catch {
    return "auto";
  }
}
export function useHost(): HostCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useHost outside HostClient");
  return c;
}

export type Panel = "players" | "display" | "sound" | "settings" | "history" | "speed" | "devices" | null;

export default function HostClient({
  code,
  gameId,
  role,
  boardCheck,
}: {
  code: string;
  gameId: string;
  role: string;
  /** Board check problems, worked out when the page loaded in the lobby. */
  boardCheck?: { problems: string[]; boardId: string | null };
}) {
  // Game sounds normally come from the big screen. When no display is connected (testing, or
  // a small game around one laptop) this device plays them instead, unless turned off here.
  const live = useRef<{ view: GameView | null; presence: PresenceView | null }>({ view: null, presence: null });
  const onFx = (fx: FxEvent) => {
    const mode = hostSoundMode();
    if (mode === "off" || fx.cue === "react") return;
    // A big screen that is connected but cannot be heard does not count: this device plays then.
    if (mode === "auto" && live.current.presence?.display === "online" && !live.current.presence.displaySilent) return;
    const v = live.current.view;
    const idx = fx.playerId ? (v?.players.find((p) => p.id === fx.playerId)?.index ?? 0) : undefined;
    if (fx.cue === "sfx" && fx.id) sound().play(fx.id);
    else sound().play(fx.cue, idx);
  };
  const { view, presence, mini, status, error, emit, now, diag } = useGame({
    role: "host",
    code,
    onFx,
    // A device let in by a scanned code gets a code of its own for the next game (server/nextGame.ts).
    onRedirect: (next, pair) => window.location.replace(pair?.startsWith("/pair/") ? pair : `/host/${next}`),
  });
  useBoardTheme(view?.theme);
  useClueFont();
  live.current = { view, presence };
  // Browsers only allow audio after a tap or key press; the host taps constantly, so the first one unlocks it.
  useEffect(() => {
    const unlock = () => void sound().unlock();
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);
  const soundSettings = view?.settings.sound;
  useEffect(() => {
    if (soundSettings) sound().apply(soundSettings);
  }, [soundSettings]);
  const [panel, setPanel] = useState<Panel>(null);
  useEffect(() => {
    void loadPanels().catch(() => {});
  }, []);
  const [privacy, setPrivacy] = usePrivacyMode();
  useWakeLock();
  const [mobileTab, setMobileTab] = useState<"game" | "scores">("game");
  const [note, setNote] = useState<{ msg: string; kind: ToastKind } | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (noteTimer.current && clearTimeout(noteTimer.current)), []);

  const toast = useCallback((msg: string, kind: ToastKind = "info") => {
    setNote({ msg, kind });
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(null), msg.length > 60 ? 5000 : 2500);
  }, []);
  const failed = useCallback((error: string) => toast(error === "Slow down" ? "Too fast: wait a second and try again." : error, "error"), [toast]);

  const lastAct = useRef<{ key: string; at: number; done: Promise<boolean> } | null>(null);
  const act = useCallback(
    (intent: HostIntent) => {
      const key = JSON.stringify(intent);
      const last = lastAct.current;
      const at = performance.now();
      // Tapping "+100" twice means two hundred; tapping "Reveal" twice means once.
      if (last && last.key === key && at - last.at < DOUBLE_TAP_MS && intent.type !== "score/adjust") return last.done;
      // Opening the buzzers waits a random moment on purpose; anything else answers at once.
      const slow = setTimeout(() => toast("Still sending…"), intent.type === "buzzers/unlock" ? 2_500 : 1_000);
      const done = emit("host:action", { action: intent }).then((r) => {
        clearTimeout(slow);
        if (!r.ok) failed(r.error);
        return r.ok;
      });
      lastAct.current = { key, at, done };
      return done;
    },
    [emit, failed, toast],
  );
  const undo = useCallback(async () => {
    const r = await emit("host:undoLast", {});
    if (!r.ok) return failed(r.error);
    const undid = (r.data as { undid?: string } | undefined)?.undid;
    toast(undid ? `Undid: ${undid}` : "Undone");
  }, [emit, failed, toast]);

  // A new part of the game starts at the top, not where the last one had been scrolled to.
  const paneRef = useRef<HTMLElement>(null);
  const phase = view?.phase;
  useEffect(() => {
    if (paneRef.current) paneRef.current.scrollTop = 0;
  }, [phase]);

  if (!view) {
    return (
      <main className="grid min-h-dvh place-items-center p-6 text-center">
        <ConnBanner status={status} error={error} />
        {status === "error" ? (
          <div className="card max-w-md">
            <h1 className="mb-2 text-xl font-bold">Can&apos;t open host controls</h1>
            <p className="mb-4 text-white/70">{error}</p>
            <div className="flex justify-center gap-2">
              <Link className="btn-primary" href={`/login?next=/host/${code}`}>Sign in</Link>
              <Link className="btn-ghost" href="/dashboard">Dashboard</Link>
            </div>
          </div>
        ) : (
          <div className="text-white/60">Connecting…</div>
        )}
      </main>
    );
  }

  const ctx: HostCtx = { view, presence, mini, act, emit, now, gameId, boardId: boardCheck?.boardId ?? null, role, undo, toast, openPanel: setPanel, privacy, setPrivacy, online: status === "online", diag };
  const scorekeeper = role === "SCOREKEEPER";
  const manyScores = contestants(view).length > SCORES_ONE_COLUMN;

  return (
    <Ctx.Provider value={ctx}>
      <ConnBanner status={status} error={error} />
      {presence?.saveFailing && (
        <div className="sticky top-0 z-40 bg-red-700 px-4 py-2 text-center text-sm font-semibold" role="alert">
          ⚠ This game is not being saved right now (database problem). Keep playing: it retries automatically, but a server restart before it recovers would lose recent steps.
        </div>
      )}
      {/* On a very low screen (a phone on its side, or very large text) the page scrolls as a whole: the bars would leave no room. */}
      <main className="flex h-dvh flex-col overflow-hidden bg-ui-bg pb-[env(safe-area-inset-bottom)] [@media(max-height:31em)]:h-auto [@media(max-height:31em)]:min-h-dvh [@media(max-height:31em)]:overflow-visible">
        <TopBar onPanel={setPanel} status={status} />
        {/* Phones: toggle between game controls and scores. Tablets/laptops: side by side. */}
        <div className="flex shrink-0 border-b border-line bg-panel md:hidden">
          {(["game", "scores"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setMobileTab(t)}
              className={`flex-1 py-2 text-sm font-semibold capitalize ${mobileTab === t ? "border-b-2 border-gold text-gold" : "text-white/60"}`}
            >
              {t}
              {t === "scores" && teamless(view).length > 0 && <span className="ml-1 rounded-full bg-yellow-400 px-1.5 text-xs text-black">{teamless(view).length} no team</span>}
            </button>
          ))}
        </div>
        {mobileTab === "game" && <ScoreStrip onOpen={() => setMobileTab("scores")} />}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <section ref={paneRef} className={`min-h-0 flex-1 overflow-y-auto p-3 ${mobileTab === "game" ? "" : "max-md:hidden"}`}>
            {view.phase === "lobby" && boardCheck && (
              <BoardCheckNotice
                className="mb-3"
                problems={boardCheck.problems}
                boardId={boardCheck.boardId}
                note="This game already has its copy of the board: fixes apply to the next game you start from it."
              />
            )}
            <MainPane />
          </section>
          {/* A big room on a wide screen gets two columns of scores, so nobody is below the fold. */}
          <aside
            className={`shrink-0 overflow-y-auto bg-panel p-3 md:w-[280px] md:border-l md:border-line lg:w-[320px] ${manyScores ? "xl:w-[600px]" : ""} ${mobileTab === "scores" ? "max-md:flex-1" : "max-md:hidden"}`}
          >
            {!scorekeeper && <TeamlessCard />}
            <Scoreboard wide={manyScores} />
          </aside>
        </div>
        <nav className="flex shrink-0 gap-1 overflow-x-auto border-t border-line bg-panel px-1 py-2 md:px-2 [@media(max-height:31em)]:sticky [@media(max-height:31em)]:bottom-0 [@media(max-height:31em)]:z-10">
          {!scorekeeper && (
            <>
              <TabBtn onClick={() => setPanel("players")} label="Players" icon="👥" badge={view.players.filter((p) => !p.removed).length} />
              <TabBtn onClick={() => setPanel("display")} label="Display" icon="📺" />
              <TabBtn onClick={() => setPanel("sound")} label="Sound" icon="🔊" />
              <TabBtn onClick={() => setPanel("settings")} label="Settings" icon="⚙️" />
              <TabBtn onClick={() => setPanel("history")} label="History" icon="🕘" />
              {/* On a phone it is under Devices, so that the tabs fit. */}
              <TabBtn onClick={() => setPanel("speed")} label="Speed" icon="⚡" className="max-md:hidden" />
            </>
          )}
          <TabBtn onClick={() => setPanel("devices")} label="Devices" icon="📱" />
        </nav>
      </main>
      {panel && (
        <Sheet onClose={() => setPanel(null)} title={PANEL_TITLES[panel]}>
          <Suspense fallback={<p className="p-4 text-center text-sm text-white/50">Loading…</p>}>
            <PanelBody panel={panel} />
          </Suspense>
        </Sheet>
      )}
      {note && <Toast msg={note.msg} kind={note.kind} />}
    </Ctx.Provider>
  );
}

const PANEL_TITLES: Record<Exclude<Panel, null>, string> = {
  players: "Players & teams",
  speed: "Speed",
  display: "Display controls",
  sound: "Sound",
  settings: "Game settings",
  history: "Action history",
  devices: "Devices & pairing",
};

/** Shown above an open panel too: an open dialog covers everything that is not inside it. */
function Toast({ msg, kind }: { msg: string; kind: ToastKind }) {
  const top = useTopDialog();
  return createPortal(
    <div
      role={kind === "error" ? "alert" : "status"}
      className={`pointer-events-none fixed bottom-24 left-1/2 z-[70] w-max max-w-[min(92vw,32rem)] -translate-x-1/2 rounded-xl px-4 py-2 text-center font-semibold text-white shadow-xl ${kind === "error" ? "bg-red-700" : "border border-white/25 bg-panel-2"}`}
    >
      {msg}
    </div>,
    top ?? document.body,
  );
}

function TopBar({ onPanel, status }: { onPanel: (p: Panel) => void; status: ReturnType<typeof useGame>["status"] }) {
  const { view, presence, act, undo, role, privacy, setPrivacy } = useHost();
  const scorekeeper = role === "SCOREKEEPER";
  const players = view.players.filter((p) => !p.removed);
  const online = players.filter((p) => presence?.players[p.id] === "online").length;
  const display = presence?.display ?? "offline";
  const inRounds = view.phase !== "final" && view.phase !== "finished";
  const goRound = (i: number) => {
    if (view.roundIndex === i && inRounds) return;
    if (confirm(`Switch to ${view.rounds[i].name}?`)) void act({ type: "round/set", index: i });
  };
  const goFinal = () => void (view.phase !== "final" && confirm("Go to Final Jeopardy?") && act({ type: "final/start" }));
  // On a phone the words go and the icon stays, so everything fits in one row.
  const btn = "btn-ghost !px-3 !py-1.5 text-sm max-md:min-h-11 max-md:min-w-11 max-md:!px-2";
  return (
    <header className="flex shrink-0 items-center gap-x-2 gap-y-1 border-b border-line bg-panel px-3 py-2 max-md:flex-wrap max-md:py-1.5">
      <Link href="/dashboard" className="relative text-white/60 after:absolute after:-inset-3 after:content-[''] hover:text-white" title="Dashboard" aria-label="Back to the dashboard">←</Link>
      <div className="min-w-0 max-md:contents md:max-w-[45%] md:shrink-0">
        <div className="truncate text-sm font-semibold max-md:min-w-0 max-md:flex-1">{view.title}</div>
        <div className="flex items-center gap-2 text-xs text-white/60 max-md:order-last max-md:w-full">
          <span className="money tracking-widest">{view.code}</span>
          <span className="flex items-center gap-1"><StatusDot status={status} />you</span>
          <button className="flex items-center gap-1 max-md:py-1" onClick={() => onPanel("devices")}>
            <StatusDot status={display} />{display === "online" ? "display" : display === "reconnecting" ? "display reconnecting" : "display off"}
          </button>
          <button className="flex items-center gap-1 max-md:py-1" onClick={() => onPanel("players")}>
            <StatusDot status={online === players.length && players.length ? "online" : online ? "reconnecting" : "offline"} />
            {online}/{players.length} players
          </button>
          {role !== "HOST" && <span className="rounded bg-white/10 px-1.5">{role.toLowerCase()}</span>}
        </div>
      </div>
      <div className="ml-auto flex items-center gap-1.5 max-md:shrink-0 md:flex-wrap md:justify-end">
        {!scorekeeper && (
          <button
            className={`${btn} ${privacy ? "!border-gold !text-gold" : ""}`}
            aria-pressed={privacy}
            aria-label="Hide answers on this device"
            title="Hide answers and Daily Doubles on this device until you press and hold to peek"
            onClick={() => setPrivacy(!privacy)}
          >
            {privacy ? "🙈" : "👁"} <span className="max-md:hidden">{privacy ? "Answers hidden" : "Hide answers"}</span>
          </button>
        )}
        {!scorekeeper && view.phase !== "lobby" && !view.clue?.practice && (
          <>
            {/* Used about twice a night: one small menu on a phone, a button each where there is room. */}
            <select
              className="min-h-11 rounded-xl border border-line bg-panel-2 px-2 text-sm font-semibold md:hidden"
              aria-label="Round"
              value={view.phase === "final" ? "final" : view.phase === "finished" ? "" : String(view.roundIndex)}
              onChange={(e) => (e.target.value === "final" ? goFinal() : goRound(Number(e.target.value)))}
            >
              {view.phase === "finished" && <option value="" disabled>Ended</option>}
              {view.rounds.map((r, i) => <option key={i} value={i}>R{i + 1}</option>)}
              {view.hasFinal && <option value="final">Final</option>}
            </select>
            {view.rounds.map((r, i) => (
              <button key={i} title={r.name} className={`${btn} max-md:hidden ${inRounds && view.roundIndex === i ? "!border-gold !text-gold" : ""}`} onClick={() => goRound(i)}>
                R{i + 1}
              </button>
            ))}
            {view.hasFinal && (
              <button className={`${btn} max-md:hidden ${view.phase === "final" ? "!border-gold !text-gold" : ""}`} onClick={goFinal}>
                Final
              </button>
            )}
            <button className={`${btn} ${view.paused ? "!bg-yellow-500 !text-black" : ""}`} aria-label={view.paused ? "Resume the game" : "Pause the game"} onClick={() => act({ type: "game/pause", paused: !view.paused })}>
              {view.paused ? "▶" : "⏸"} <span className="max-md:hidden">{view.paused ? "Resume" : "Pause"}</span>
            </button>
          </>
        )}
        {!scorekeeper && (
          <button className={btn} title="Undo last host action" aria-label="Undo the last step" onClick={() => void undo()}>
            ↩ <span className="max-md:hidden">Undo</span>
          </button>
        )}
      </div>
    </header>
  );
}

function TabBtn({ onClick, label, icon, badge, className = "" }: { onClick: () => void; label: string; icon: string; badge?: number; className?: string }) {
  return (
    <button onClick={onClick} className={`flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-lg px-1 py-1 text-xs text-white/80 hover:bg-white/5 active:bg-white/10 md:px-2 ${className}`}>
      <span className="relative text-xl">
        {icon}
        {/* Beside the icon, so the word keeps the whole width of the tab on a phone. */}
        {badge !== undefined && <span className="absolute left-full top-0 ml-0.5 rounded-full bg-white/20 px-1.5 text-xs">{badge}</span>}
      </span>
      <span className="max-w-full truncate">{label}</span>
    </button>
  );
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Dialog label={title} onClose={onClose} className="ml-auto h-dvh w-full max-w-xl flex-col bg-panel shadow-2xl open:flex">
      <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3">
        <h2 className="text-lg font-bold">{title}</h2>
        <button onClick={onClose} className="btn-ghost !px-3 !py-1 max-md:min-h-11">Done</button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">{children}</div>
    </Dialog>
  );
}

/** Players who cannot buzz or score because they are on no team (somebody who came in late, usually). */
function teamless(view: GameView) {
  return view.settings.mode === "team" && view.phase !== "lobby" && view.phase !== "finished" ? view.players.filter((p) => !p.removed && !p.teamId) : [];
}

function TeamlessCard() {
  const { view, act } = useHost();
  const list = teamless(view);
  if (!list.length || !view.teams.length) return null;
  return (
    <div className="mb-3 flex flex-col gap-3 rounded-xl border border-yellow-400/60 bg-yellow-400/10 p-3 text-sm">
      {list.map((p) => (
        <div key={p.id}>
          <div className="mb-1.5"><b>{p.name}</b> has no team and cannot buzz yet. Put them on:</div>
          {view.teams.length <= 4 ? (
            <div className="flex flex-wrap gap-1.5">
              {view.teams.map((t) => (
                <button key={t.id} className="btn-ghost min-h-11 !px-3 !py-1.5 text-sm" style={{ borderColor: t.color }} onClick={() => act({ type: "team/assign", playerId: p.id, teamId: t.id })}>
                  {t.name}
                </button>
              ))}
            </div>
          ) : (
            <select className="input min-h-11" aria-label={`Team for ${p.name}`} value="" onChange={(e) => e.target.value && act({ type: "team/assign", playerId: p.id, teamId: e.target.value })}>
              <option value="">Choose a team…</option>
              {view.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          )}
        </div>
      ))}
    </div>
  );
}

/** How the host's score list is ordered: highest score first, or the order people joined in. */
type ScoreSort = "score" | "joined";
const SCORE_SORT_KEY = "jp:host:scoreSort";
const SCORE_SORT_EVENT = "jp:host:scoreSort";

/** The host's choice of order, kept on this device. */
function useScoreSort(): [ScoreSort, (next: ScoreSort) => void] {
  const [sort, setSort] = useState<ScoreSort>("score");
  useEffect(() => {
    const read = () => {
      try {
        setSort(localStorage.getItem(SCORE_SORT_KEY) === "joined" ? "joined" : "score");
      } catch {}
    };
    read();
    window.addEventListener(SCORE_SORT_EVENT, read);
    return () => window.removeEventListener(SCORE_SORT_EVENT, read);
  }, []);
  const choose = useCallback((next: ScoreSort) => {
    try {
      localStorage.setItem(SCORE_SORT_KEY, next);
    } catch {}
    setSort(next);
    window.dispatchEvent(new Event(SCORE_SORT_EVENT));
  }, []);
  return [sort, choose];
}

/** Contestants in the host's order. Equal scores keep the order they joined in. */
function sortedContestants(view: GameView, sort: ScoreSort) {
  const list = contestants(view);
  if (sort === "joined") return list;
  return list
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (view.scores[b.c.id] ?? 0) - (view.scores[a.c.id] ?? 0) || a.i - b.i)
    .map((x) => x.c);
}

/** Compact one-line scores for phones, above the game controls. */
function ScoreStrip({ onOpen }: { onOpen: () => void }) {
  const { view } = useHost();
  const [sort] = useScoreSort();
  const list = sortedContestants(view, sort);
  if (!list.length) return null;
  return (
    <button onClick={onOpen} className="flex shrink-0 gap-3 overflow-x-auto border-b border-line bg-panel-2 px-3 py-1.5 text-sm md:hidden">
      {list.map((c) => (
        <span key={c.id} className={`shrink-0 ${view.controlId === c.id ? "text-gold" : ""}`}>
          {c.name} <b className={(view.scores[c.id] ?? 0) < 0 ? "text-red-400" : ""}>{formatScore(view.scores[c.id] ?? 0)}</b>
        </span>
      ))}
    </button>
  );
}

/** After the host changes a score by hand, the list holds its order this long, so a second tap lands on the same row. */
const SCORE_HOLD_MS = 2500;

function Scoreboard({ wide }: { wide: boolean }) {
  const { view, act: send, presence } = useHost();
  const [sort, setSort] = useScoreSort();
  const wanted = sortedContestants(view, sort);
  // Sorted by score, rows move when a score changes. While the host is tapping here they stay put.
  const [held, setHeld] = useState<string[] | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (holdTimer.current && clearTimeout(holdTimer.current)), []);
  const list = held ? [...held.flatMap((id) => wanted.find((c) => c.id === id) ?? []), ...wanted.filter((c) => !held.includes(c.id))] : wanted;
  const act: typeof send = (intent) => {
    if (sort === "score" && (intent.type === "score/adjust" || intent.type === "score/set")) {
      setHeld((h) => h ?? list.map((c) => c.id));
      if (holdTimer.current) clearTimeout(holdTimer.current);
      holdTimer.current = setTimeout(() => setHeld(null), SCORE_HOLD_MS);
    }
    return send(intent);
  };
  const [editing, setEditing] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  // The value of the last clue, kept after it closes: that is when a wrong score is noticed.
  const lastValue = useRef(0);
  useEffect(() => {
    if (view.clue?.value) lastValue.current = view.clue.value;
  }, [view.clue?.value]);
  const step = view.clue?.value || lastValue.current || view.board?.values[0] || 100;
  const small = step === 100 ? 50 : 100;
  const sortBtn = (value: ScoreSort, label: string) => (
    <button
      type="button"
      aria-pressed={sort === value}
      className={`px-2 py-1 ${sort === value ? "bg-gold font-semibold text-black" : "text-white/70 hover:bg-white/10"}`}
      onClick={() => {
        setHeld(null);
        setSort(value);
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Scores</h3>
        <div className="flex overflow-hidden rounded-lg border border-line text-xs" role="group" aria-label="Order of the scores">
          {sortBtn("score", "Highest first")}
          {sortBtn("joined", "Join order")}
        </div>
      </div>
      <div className="-mt-1 text-xs text-white/50">tap ● to give control</div>
      {!list.length && <div className="text-sm text-white/50">{view.settings.mode === "team" ? "Create teams in Players." : "No players yet."}</div>}
      <div className={`grid gap-2 ${wide ? "xl:grid-cols-2" : ""}`}>
      {list.map((c) => {
        const score = view.scores[c.id] ?? 0;
        const control = view.controlId === c.id;
        return (
          <div key={c.id} className={`min-w-0 rounded-xl border p-2 ${control ? "border-gold" : "border-line"} bg-panel-2`}>
            <div className="flex items-center gap-2">
              <button
                className={`relative h-6 w-6 shrink-0 rounded-full border-2 after:absolute after:-inset-2.5 after:content-[''] ${control ? "border-gold bg-gold" : "border-white/30"}`}
                title="Give control of the board"
                aria-label={`Give ${c.name} control of the board`}
                aria-pressed={control}
                onClick={() => act({ type: "control/set", contestantId: control ? null : c.id })}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 truncate font-semibold" style={{ color: c.color }}>
                  {c.players.length === 1 && view.settings.mode !== "team" && <LinkDot status={presence?.players[c.id] ?? "offline"} link={presence?.links?.[c.id]} word />}
                  {c.name}
                </div>
                {view.settings.mode === "team" && <div className="truncate text-xs text-white/50">{c.players.map((p) => p.name).join(", ") || "no players"}</div>}
              </div>
              <button
                className={`money relative text-xl after:absolute after:-inset-x-2 after:-inset-y-1.5 after:content-[''] ${score < 0 ? "!text-red-400" : ""}`}
                aria-label={`Edit ${c.name}'s score, now ${formatScore(score)}`}
                aria-expanded={editing === c.id}
                onClick={() => {
                  setEditing(editing === c.id ? null : c.id);
                  setAmount("");
                }}
              >
                {formatScore(score)}
              </button>
            </div>
            <div className="mt-2 grid grid-cols-4 gap-1">
              <button className="btn-bad !px-1 !py-1.5 text-sm" onClick={() => act({ type: "score/adjust", contestantId: c.id, delta: -step })}>−{step}</button>
              <button className="btn-ghost !px-1 !py-1.5 text-sm" onClick={() => act({ type: "score/adjust", contestantId: c.id, delta: -small })}>−{small}</button>
              <button className="btn-ghost !px-1 !py-1.5 text-sm" onClick={() => act({ type: "score/adjust", contestantId: c.id, delta: small })}>+{small}</button>
              <button className="btn-ok !px-1 !py-1.5 text-sm" onClick={() => act({ type: "score/adjust", contestantId: c.id, delta: step })}>+{step}</button>
            </div>
            {editing === c.id && (
              <ScoreEdit
                score={score}
                amount={amount}
                setAmount={setAmount}
                send={async (change) => {
                  if (await act("delta" in change ? { type: "score/adjust", contestantId: c.id, ...change } : { type: "score/set", contestantId: c.id, ...change })) setEditing(null);
                }}
              />
            )}
          </div>
        );
      })}
      </div>
    </div>
  );
}

/** Any amount, added, taken away or set. The +/− button is there because an iPhone's number keys have no minus. */
function ScoreEdit({ score, amount, setAmount, send }: { score: number; amount: string; setAmount: (v: string) => void; send: (change: { delta: number } | { score: number }) => void }) {
  const n = parseInt(amount, 10);
  const none = Number.isNaN(n);
  return (
    <form
      className="mt-2 flex flex-col gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (!none) send({ score: n });
      }}
    >
      <div className="flex gap-1">
        <button type="button" className="btn-ghost min-h-11 shrink-0 !px-3 !py-1.5" aria-label="Make it negative or positive" onClick={() => setAmount(amount.startsWith("-") ? amount.slice(1) : `-${amount}`)}>+/−</button>
        <input className="input !py-1.5" inputMode="numeric" aria-label="Amount" placeholder={`Amount (now ${score})`} value={amount} onChange={(e) => setAmount(e.target.value.replace(/(?!^)-|[^0-9-]/g, ""))} autoFocus />
      </div>
      <div className="grid grid-cols-3 gap-1">
        <button type="button" className="btn-ghost min-h-11 !px-1 !py-1.5 text-sm" disabled={none || n === 0} onClick={() => send({ delta: n })}>Add</button>
        <button type="button" className="btn-ghost min-h-11 !px-1 !py-1.5 text-sm" disabled={none || n === 0} onClick={() => send({ delta: -n })}>Take away</button>
        <button className="btn-primary min-h-11 !px-1 !py-1.5 text-sm" disabled={none}>Set to</button>
      </div>
    </form>
  );
}
