"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { MiniHostControl } from "@/components/minigames/MiniHostControl";
import Link from "next/link";
import type { BoardCellView, GameView } from "@/engine/views";
import { Ink } from "@/components/Ink";
import { Dialog } from "@/components/Dialog";
import { LinkDot, MediaView, Signature, TimerBar, contestantName, contestants, formatScore, playerName, useCountdown, useOrigin, type Contestant } from "@/components/game";
import { answersMatch } from "@/shared/answerMatch";
import { leaderLine, playedWhen } from "./words";
import { useTick } from "@/client/useGame";
import { buzzTimes } from "@/client/buzzTimes";
import { useHost } from "./HostClient";
import { Peek } from "./Peek";

export function MainPane() {
  const { view } = useHost();
  useShortcuts();
  useChangeGuard(view.clue);
  return (
    <>
      {view.settings.autoHost && view.phase !== "lobby" && view.phase !== "finished" && (
        <div className="mx-auto mb-3 max-w-3xl rounded-xl bg-white/5 px-3 py-2 text-center text-sm text-white/70">
          🤖 Auto-host is running the game{view.settings.judging === "vote" ? " and players vote on answers" : "; you judge answers"}. Everything below still works if you want to step in.
        </div>
      )}
      {/* On a clue it goes under the buttons: a vote opens at the moment somebody buzzes, when nothing may move. */}
      {view.vote && view.phase !== "clue" && <VoteTally />}
      <Phase />
    </>
  );
}

/**
 * When the buttons on this screen last changed their meaning by themselves (performance.now()):
 * somebody buzzed, or the answer came up. A tap this soon after was on its way to whatever the
 * host was looking at before.
 */
let changedAt = 0;
const GUARD_MS = 400;
const tooSoon = (since = changedAt) => performance.now() - since < GUARD_MS;

function useChangeGuard(clue: GameView["clue"]) {
  const stage = clue?.answering || clue?.stage === "revealed" ? `${clue.id} ${clue.stage} ${clue.answering}` : null;
  useLayoutEffect(() => {
    if (stage) changedAt = performance.now();
  }, [stage]);
}

/** The key that does the same as a button, shown where there is a mouse (so, most likely, a keyboard). */
function Key({ k }: { k: string }) {
  return <kbd className="ml-1 hidden rounded border border-current px-1.5 font-sans text-[11px] font-semibold leading-4 opacity-60 pointer-fine:inline-block">{k}</kbd>;
}

/** Players are voting: the host sees the tally, and the ✓ / ✗ buttons still decide if pressed. */
function VoteTally() {
  const { view, now } = useHost();
  const v = view.vote!;
  const left = useCountdown(v.endsAt, now);
  const who = v.playerId ? playerName(view, v.playerId) : contestantName(view, v.contestantId);
  return (
    <div className="mx-auto mb-3 flex max-w-3xl items-center gap-3 rounded-xl border border-gold/40 bg-gold/10 px-3 py-2 text-sm">
      <span className="text-xl">🗳️</span>
      <div className="flex-1">
        <b>Players are voting on {who}</b>: {v.votes} of {v.voters} voted, {v.yes} say right.
        <div className="text-white/60">Your ✓ or ✗ overrides the vote.{left !== null ? ` ${Math.ceil(left / 1000)}s left.` : ""}</div>
      </div>
    </div>
  );
}

function Phase() {
  const { view } = useHost();
  if (view.onBreak) return <BreakControl />;
  switch (view.phase) {
    case "lobby":
      return <LobbyControl />;
    case "board":
      return <BoardControl />;
    case "clue":
      return view.clue?.practice ? <PracticeControl /> : <ClueControl />;
    case "final":
      return <FinalControl />;
    case "finished":
      return <FinishedControl />;
  }
}

/** Keyboard shortcuts for hosts on a laptop. Ignored while typing in a field, and while a panel or a clue card is open. */
function useShortcuts() {
  const { view, act, undo, now, role } = useHost();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('dialog[open], [role="dialog"]')) return;
      const c = view.clue;
      const k = e.key.toLowerCase();
      if (k === " " && c && !c.dailyDouble) e.preventDefault(); // the page must not scroll, nor a focused button be pressed
      if (e.repeat) return; // a key held down is one press
      const canRule = c && (c.answering || c.dailyDouble?.wager != null);
      if (k === " " && role === "SCOREKEEPER") return;
      if (k === " " && c && c.stage === "revealed") {
        // The next step after an answer is the board. All-play answers may still need ruling on.
        e.preventDefault();
        if (tooSoon()) return;
        if (!c.allPlay || contestants(view).every((x) => !wrote(c.allPlay!, x.id) || c.allPlay!.judged[x.id] !== undefined)) void act({ type: "clue/close" });
      } else if (k === " " && c && !c.dailyDouble && !c.allPlay && !view.paused) {
        if (c.stage === "reading") void act({ type: "buzzers/unlock" });
        // Pressed twice in a row it still means "open": the buzzers do not shut in the same breath.
        else if (c.stage === "open" && now() - (c.openedAt ?? 0) > 400) void act({ type: "buzzers/lock" });
      } else if (k === "c" && canRule) tooSoon() || void act({ type: "clue/judge", correct: true });
      else if (k === "x" && canRule) tooSoon() || void act({ type: "clue/judge", correct: false });
      else if (role === "SCOREKEEPER") return; // from here on the keys run the game
      else if (k === "r" && c && c.stage !== "revealed") void act({ type: "clue/reveal" });
      else if (k === "n" && c && c.stage !== "revealed") void act({ type: "clue/nobody" });
      else if (k === "b" && c) void act({ type: "clue/close" });
      else if (k === "p" && view.phase !== "lobby") void act({ type: "game/pause", paused: !view.paused });
      else if (k === "s" && view.phase !== "lobby") void act({ type: "screen/set", screen: view.screen === "scores" ? "none" : "scores" });
      else if (k === "u") void undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, act, undo, now, role]);
}

/** A button that runs the game. A scorekeeper only rules and counts, so for them it is not there: the server would turn it down. */
function RunButton(props: ComponentProps<"button">) {
  const { role } = useHost();
  return role === "SCOREKEEPER" ? null : <button {...props} />;
}

// ------------------------------------------------------------------- lobby

function LobbyControl() {
  const { view, act, presence, now, mini, emit, openPanel, role } = useHost();
  const origin = useOrigin();
  const left = useCountdown(view.startingAt, now);
  const players = view.players.filter((p) => !p.removed);
  const pending = players.filter((p) => p.signatureHidden && (p.signature || p.avatar));
  const teamMode = view.settings.mode === "team";
  const unassigned = teamMode ? players.filter((p) => !p.teamId) : [];
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <div className="card flex flex-wrap items-center gap-4">
        <div>
          <div className="text-sm text-white/60">Join code</div>
          <div className="money text-5xl tracking-[0.2em]">{view.code}</div>
          <RunButton className="mt-1 text-xs text-white/60 underline" onClick={() => act({ type: "settings/update", settings: { hideCode: !view.settings.hideCode } })}>
            {view.settings.hideCode ? "🤫 Hidden on the big screen — show it" : "Hide the code on the big screen (streaming)"}
          </RunButton>
        </div>
        <div className="min-w-0 text-sm text-white/70">
          Players go to <b className="break-all text-white">{origin.replace(/^https?:\/\//, "")}/join</b> on their phones, or scan the QR on the display.
          <div className="mt-2">{origin && <CopyJoinLink url={`${origin}/join?code=${view.code}`} />}</div>
          <div className="mt-2">
            <RunButton className="text-gold underline" onClick={() => openPanel("devices")}>📱 Run the game from your phone</RunButton>
            <span className="text-white/55"> — scan a code, no password</span>
          </div>
          <div className="mt-1">
            <a className="text-gold underline" href={`/display/${view.code}`} target="_blank" rel="noreferrer">Open the display ↗</a>
            <span className="text-white/55"> — {presence?.display === "online" ? "connected" : "not connected yet"}</span>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-semibold">
            {players.length} player{players.length === 1 ? "" : "s"} in the lobby
            {view.crowd.count > 0 && <span className="font-normal text-white/60"> · {view.crowd.count} in the audience</span>}
          </h3>
          <RunButton
            className={`btn-ghost !py-1.5 text-sm ${view.lobbyLocked ? "!bg-red-600" : ""}`}
            onClick={() => act({ type: "lobby/lock", locked: !view.lobbyLocked })}
          >
            {view.lobbyLocked ? "🔒 Locked — unlock" : "🔓 Lock lobby"}
          </RunButton>
        </div>
        {pending.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-yellow-400/50 bg-yellow-400/10 p-2 text-sm">
            <span className="min-w-0 flex-1">
              <b>{pending.length} drawing{pending.length === 1 ? "" : "s"} waiting for your OK</b> before {pending.length === 1 ? "it shows" : "they show"} on the big screen.
            </span>
            <RunButton className="btn-primary !py-1.5" onClick={() => act({ type: "player/approveAll", playerIds: pending.map((p) => p.id) })}>
              Approve all
            </RunButton>
          </div>
        )}
        <div className="grid max-h-[50dvh] grid-cols-2 gap-2 overflow-y-auto p-1 sm:grid-cols-3">
          {players.map((p) => (
            <div key={p.id} className={`rounded-lg bg-panel-2 p-2 ${p.signatureHidden && (p.signature || p.avatar) ? "ring-2 ring-yellow-400/70" : ""}`}>
              <div className="relative aspect-[5/2] rounded bg-[var(--board-deep)] text-lg">
                <Signature player={p} className="h-full w-full" />
                {p.avatar && (
                  <div className="absolute -right-1 -top-1 h-9 w-9 rounded-full bg-[var(--board-deep)] ring-1 ring-white/30">
                    <Ink drawing={p.avatar} className="h-full w-full" />
                  </div>
                )}
              </div>
              {p.signatureHidden && (p.signature || p.avatar) && (
                <div className="mt-1 flex gap-1 text-xs">
                  <RunButton className="flex-1 rounded bg-green-700 px-2 py-1 font-semibold" onClick={() => act({ type: "player/hideSignature", playerId: p.id, hidden: false })}>Approve</RunButton>
                  <RunButton className="flex-1 rounded bg-white/10 px-2 py-1" onClick={() => act({ type: "player/resetSignature", playerId: p.id })}>Erase</RunButton>
                </div>
              )}
              <div className="mt-1 truncate text-xs text-white/60">{!p.bot && <LinkDot status={presence?.players[p.id] ?? "offline"} link={presence?.links?.[p.id]} word className="mr-1.5 align-middle" />}{view.vipId === p.id && "👑 "}{p.bot && "🤖 "}{p.name}{teamMode && ` · ${contestantName(view, p.teamId) === "—" ? "no team" : contestantName(view, p.teamId)}`}</div>
            </div>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-sm">
          <span className="text-white/60">Rehearse without a crowd:</span>
          <RunButton className="btn-ghost !py-1.5" onClick={() => act({ type: "bots/add", count: 3 })}>🤖 Add 3 practice bots</RunButton>
          {players.some((p) => p.bot) && <RunButton className="btn-ghost !py-1.5" onClick={() => act({ type: "bots/remove" })}>Remove bots</RunButton>}
          <span className="text-xs text-white/55">Bots buzz, write answers and wager on their own.</span>
        </div>
        {teamMode && (
          <p className="mt-3 text-sm text-white/60">
            Team mode: {view.teams.length} team{view.teams.length === 1 ? "" : "s"}{unassigned.length ? `, ${unassigned.length} unassigned` : ""}. Manage teams under <b>Players</b>.
          </p>
        )}
      </div>

      {role !== "SCOREKEEPER" && left === null && <ChangeBoard />}
      {left === null && <MiniHostControl mini={mini} emit={emit} />}
      {view.vipId && left === null && (
        <p className="text-center text-xs text-white/50">
          👑 {players.find((p) => p.id === view.vipId)?.name} was first in and can also start the game from their phone (turn this off in Settings).
        </p>
      )}
      <p className="text-center text-xs text-white/55 max-md:hidden">Keys on a laptop: Space does the next step (open or lock the buzzers, then back to the board), C / X judge, R reveals, N = nobody, B = back to the board, S = scoreboard, P = pause, U = undo. Esc closes a panel.</p>

      {/* The last thing on the page and always on screen, however many players there are. */}
      <div className="sticky -bottom-3 z-10 -mx-3 -mb-3 border-t border-line bg-ui-bg p-3 [@media(max-height:31em)]:static">
        {left !== null ? (
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-gold/60 bg-panel p-3">
            <div className="money text-5xl">{Math.max(1, Math.ceil(left / 1000))}</div>
            <div className="min-w-0 flex-1 text-sm text-white/70">Starting… the big screen is counting down. People can still join.</div>
            <RunButton className="btn-ghost" onClick={() => act({ type: "game/cancelStart" })}>Cancel</RunButton>
            <RunButton className="btn-primary" onClick={() => act({ type: "game/start", now: true })}>Start now</RunButton>
          </div>
        ) : (
          <div className="flex gap-2">
            {players.length > 0 && (
              <RunButton className="btn-ghost !px-3 max-md:text-sm" title="Everyone tries the buzzer once, no points" onClick={() => act({ type: "practice/start" })}>
                🔔 Practice buzz
              </RunButton>
            )}
            <RunButton
              className="btn-primary min-w-0 flex-1 py-3.5 text-xl"
              disabled={teamMode && view.teams.length === 0}
              onClick={() => {
                if (unassigned.length && !confirm(`${unassigned.length} player(s) aren't on a team and won't score. Start anyway?`)) return;
                void act({ type: "game/start" });
              }}
            >
              ▶ Start game
            </RunButton>
          </div>
        )}
      </div>
    </div>
  );
}

/** The way in for people who are not in the room: the phone's share sheet, or a copy on a laptop. */
function CopyJoinLink({ url }: { url: string }) {
  const { view, toast } = useHost();
  return (
    <button
      type="button"
      className="btn-ghost min-h-11 !py-1.5"
      onClick={async () => {
        try {
          if (typeof navigator.share === "function" && window.matchMedia("(pointer: coarse)").matches) await navigator.share({ title: `Join ${view.title}`, text: `Room code ${view.code}`, url });
          else {
            await navigator.clipboard.writeText(url);
            toast("Join link copied");
          }
        } catch (e) {
          // Closing the share sheet is not a failure.
          if ((e as Error)?.name !== "AbortError") toast(`Couldn't copy it. The link is ${url}`, "error");
        }
      }}
    >
      🔗 Copy join link
    </button>
  );
}

// --------------------------------------------------------- picking a board

type PickBoard = { id: string; title: string; lastPlayedAt: string | null };

/** The boards this game's host can play next, those nobody has played yet first (null: still loading). */
function useNextBoards(on = true): PickBoard[] | null {
  const { gameId } = useHost();
  const [boards, setBoards] = useState<PickBoard[] | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    fetch(`/api/games/${gameId}/boards`)
      .then((r) => (r.ok ? r.json() : { boards: [] }))
      .then((d: { boards?: PickBoard[] }) => live && setBoards(d.boards ?? []))
      .catch(() => live && setBoards([]));
    return () => {
      live = false;
    };
  }, [gameId, on]);
  return boards;
}

/** Start a new game with everyone in this room. The screens move by themselves, this one too. */
function useMoveRoom() {
  const { gameId, toast } = useHost();
  const [busy, setBusy] = useState(false);
  const move = async (body: { boardId: string } | { sameBoard: true }) => {
    setBusy(true);
    const res = await fetch(`/api/games/${gameId}/rematch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const data = await res?.json().catch(() => ({}));
    if (!res?.ok) {
      setBusy(false);
      return toast(data?.error ?? "Couldn't start the next game. Check your connection and try again.", "error");
    }
    // The server sends every screen on, with the way in for a device that was paired by QR code.
    // This is only for a host screen that missed it.
    setTimeout(() => (window.location.href = `/host/${data.code}`), 4000);
  };
  return { busy, move };
}

function BoardSelect({ boards, value, onChange, label }: { boards: PickBoard[]; value: string; onChange: (id: string) => void; label: string }) {
  const fresh = boards.filter((b) => !b.lastPlayedAt);
  const played = boards.filter((b) => b.lastPlayedAt);
  return (
    <select className="input min-h-11 min-w-0 flex-1 max-md:basis-full" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      <option value="">Pick a board…</option>
      {fresh.length > 0 && <optgroup label="Not played yet">{fresh.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}</optgroup>}
      {played.length > 0 && <optgroup label="Played before">{played.map((b) => <option key={b.id} value={b.id}>{b.title} · {playedWhen(b.lastPlayedAt!)}</option>)}</optgroup>}
    </select>
  );
}

/** The wrong board was started: swap it with everyone still in the room. */
function ChangeBoard() {
  const { view, boardId } = useHost();
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState("");
  const all = useNextBoards(open);
  const { busy, move } = useMoveRoom();
  const boards = all?.filter((b) => b.id !== boardId);
  const people = view.players.filter((p) => !p.removed && !p.bot).length + view.crowd.count;
  // The list opens downwards, where the Start bar covers it: bring it above the bar.
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) card.current?.scrollIntoView({ block: "nearest" });
  }, [open, all]);
  return (
    <div ref={card} className="card flex scroll-mb-28 flex-col gap-2 !p-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1 truncate text-white/70">Board: <b className="text-white">{view.title}</b></span>
        <button className="btn-ghost min-h-11 !py-1.5" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Keep this board" : "Wrong board? Change it"}</button>
      </div>
      {open &&
        (!boards ? (
          <p className="text-white/60">Loading your boards…</p>
        ) : !boards.length ? (
          <p className="text-white/60">There is no other board to change to.</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <BoardSelect boards={boards} value={pick} onChange={setPick} label="Board to change to" />
              <button className="btn-primary min-h-11" disabled={busy || !pick} onClick={() => move({ boardId: pick })}>
                {busy ? "Changing…" : people ? `Change it for ${people === 1 ? "1 person" : `all ${people} people`}` : "Change it"}
              </button>
            </div>
            <p className="text-white/60">Everyone stays in: phones and the big screen move over by themselves. The room gets a new code.</p>
          </>
        ))}
    </div>
  );
}

// ------------------------------------------------------------------- break

/** A break mid-game: every screen is back in the lobby with the scores so far, and lobby games are on. */
function BreakControl() {
  const { view, act, mini, emit, now } = useHost();
  const timer = view.timer?.label === "break" ? view.timer : null;
  const left = useCountdown(timer?.endsAt, now);
  const round = view.rounds[view.roundIndex];
  const next = view.roundComplete ? view.rounds[view.roundIndex + 1] : undefined;
  const toFinal = view.roundComplete && !next && view.hasFinal;
  const canJoin = view.settings.allowLateJoin && !view.lobbyLocked;
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <div className="card flex flex-col gap-3 !border-gold/60">
        <div>
          <h2 className="text-xl font-bold">☕ Break</h2>
          <p className="mt-1 text-sm text-white/70">
            The big screen and every phone are back in the lobby, with the scores so far. {canJoin ? "New players can still join." : "Nobody new can join (late joins are off or the lobby is locked)."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {next && (
            <RunButton className="btn-primary flex-1 py-4 text-lg" onClick={() => act({ type: "round/set", index: view.roundIndex + 1 })}>
              ▶ Start {next.name}
            </RunButton>
          )}
          {toFinal && (
            <RunButton className="btn-primary flex-1 py-4 text-lg" onClick={() => act({ type: "final/start" })}>
              ▶ Start the Final
            </RunButton>
          )}
          <RunButton className={next || toFinal ? "btn-ghost py-4" : "btn-primary flex-1 py-4 text-lg"} onClick={() => act({ type: "break/set", on: false })}>
            {next || toFinal ? "Back to the board" : `▶ Back to ${round?.name ?? "the game"}`}
          </RunButton>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3 text-sm">
          {left === null ? (
            <span className="text-white/70 max-md:w-full">Count down on the big screen:</span>
          ) : (
            <span className="text-white/70 max-md:w-full">
              {left > 0 ? <>The big screen says <b className="tabular-nums text-gold">back in {Math.floor(Math.ceil(left / 1000) / 60)}:{String(Math.ceil(left / 1000) % 60).padStart(2, "0")}</b></> : <b className="text-gold">The break time is up.</b>}
            </span>
          )}
          {[5, 10, 15].map((min) => (
            <RunButton key={min} className="btn-ghost min-h-11 !px-3 !py-1.5" onClick={() => act({ type: "timer/start", seconds: min * 60, label: "break" })}>{min} min</RunButton>
          ))}
          {timer && <RunButton className="btn-ghost min-h-11 !px-3 !py-1.5" onClick={() => act({ type: "timer/stop" })}>Clear</RunButton>}
        </div>
      </div>
      {view.settings.lobbyGame ? (
        <MiniHostControl mini={mini} emit={emit} />
      ) : (
        <div className="card flex flex-wrap items-center gap-3 text-sm">
          <span className="min-w-0 flex-1 text-white/70">Lobby games are switched off for this game.</span>
          <RunButton className="btn-ghost !py-2" onClick={() => act({ type: "settings/update", settings: { lobbyGame: true } })}>Turn lobby games on</RunButton>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------- board

function BoardControl() {
  const { view, act, emit, privacy, role } = useHost();
  const runs = role !== "SCOREKEEPER";
  const [lobbyErr, setLobbyErr] = useState<string | null>(null);
  const [sel, setSel] = useState<{ cell: BoardCellView; cat: string } | null>(null);
  const board = view.board;
  if (!board) return null;
  const cols = board.categories.length;
  // Before the first clue the host can still go back to the lobby (the server checks again).
  const untouched = view.roundIndex === 0 && board.categories.every((cat) => cat.clues.every((cell) => !cell.used));
  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">{view.rounds[view.roundIndex]?.name}</span>
        <span className="text-white/50">Control: <b className="text-gold">{contestantName(view, view.controlId)}</b></span>
        {runs && <span className="ml-auto text-white/55 max-md:hidden">Tap a clue to open it</span>}
        <RunButton
          className={`btn-ghost min-h-11 !px-3 !py-1.5 max-md:ml-auto ${view.screen === "scores" ? "!border-gold !text-gold" : ""}`}
          aria-pressed={view.screen === "scores"}
          title="Show the scores on the big screen. Opening the next clue takes them down again"
          onClick={() => act({ type: "screen/set", screen: view.screen === "scores" ? "none" : "scores" })}
        >
          🏆 Scores{view.screen === "scores" ? " are up" : ""}
          <Key k="S" />
        </RunButton>
        <RunButton
          className="btn-ghost min-h-11 !px-3 !py-1.5"
          title="Send every screen back to the lobby for a while: lobby games, the way in, and the scores so far"
          onClick={() => act({ type: "break/set", on: true })}
        >
          ☕ Break
        </RunButton>
      </div>
      {untouched && runs && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-white/5 p-3 text-sm">
          <span className="text-white/70">Started too soon? Nothing has been played yet.</span>
          <RunButton
            className="btn-ghost ml-auto !py-2"
            onClick={async () => {
              setLobbyErr(null);
              const r = await emit("host:backToLobby", {});
              if (!r.ok) setLobbyErr(r.error);
            }}
          >
            ← Back to lobby
          </RunButton>
          {lobbyErr && <span className="w-full text-red-300">{lobbyErr}</span>}
        </div>
      )}
      {view.roundComplete && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-gold/50 bg-gold/10 p-3">
          <span className="font-semibold">Round complete!</span>
          {view.roundIndex + 1 < view.rounds.length && (
            <RunButton className="btn-primary" onClick={() => act({ type: "round/set", index: view.roundIndex + 1 })}>
              Next: {view.rounds[view.roundIndex + 1].name} →
            </RunButton>
          )}
          {view.roundIndex + 1 >= view.rounds.length && view.hasFinal && (
            <RunButton className="btn-primary" onClick={() => act({ type: "final/start" })}>Final Jeopardy →</RunButton>
          )}
          {view.roundIndex + 1 >= view.rounds.length && !view.hasFinal && (
            <RunButton className="btn-primary" onClick={() => confirm("End the game?") && act({ type: "game/end" })}>End game 🏁</RunButton>
          )}
          <RunButton className="btn-ghost" onClick={() => act({ type: "break/set", on: true })}>☕ Break first: lobby games and scores</RunButton>
        </div>
      )}
      <div className="grid min-h-[300px] flex-1 gap-1" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
        {board.categories.map((cat) => (
          <div key={cat.id} className="flex min-w-0 flex-col gap-1">
            <div className="grid min-h-12 place-items-center rounded bg-[var(--board)] p-1 text-center text-[11px] font-bold uppercase leading-tight sm:text-xs">{cat.name}</div>
            {cat.clues.map((cell) => (
              <button
                key={cell.id}
                disabled={!cell.playable}
                onClick={() => runs && setSel({ cell, cat: cat.name })}
                className={`relative flex min-h-14 flex-1 flex-col items-center justify-center rounded p-1 text-center transition ${
                  cell.used ? "bg-panel-2 text-white/30" : `bg-[var(--board)] ${runs ? "hover:brightness-125" : "cursor-default"}`
                } disabled:opacity-20`}
              >
                <span className={`money text-lg sm:text-2xl ${cell.used ? "!text-white/30" : ""}`}>${cell.value}</span>
                {cell.dailyDouble && !privacy && <span className="absolute right-0.5 top-0.5 rounded bg-gold px-1 text-[9px] font-bold text-black">DD</span>}
                {!privacy && <span className="line-clamp-2 hidden text-[10px] leading-tight text-white/60 lg:block">{cell.answer}</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
      {sel && <CellSheet sel={sel} onClose={() => setSel(null)} />}
    </div>
  );
}

function CellSheet({ sel, onClose }: { sel: { cell: BoardCellView; cat: string }; onClose: () => void }) {
  const { act, privacy, view } = useHost();
  const { cell } = sel;
  const [editing, setEditing] = useState(false);
  const open = async (allPlay?: true) => {
    // The scoreboard (or "be right back", or a blank screen) would hide the clue from the room. It
    // comes down first, as a step of its own, so that Undo still starts with the clue.
    if (view.screen !== "none") void act({ type: "screen/set", screen: "none" });
    if (await act({ type: "clue/open", clueId: cell.id, ...(allPlay ? { allPlay } : {}) })) onClose();
  };
  return (
    <Dialog label={`${sel.cat} for $${cell.value}`} onClose={onClose} className="m-auto max-h-[92dvh] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl border border-line bg-panel">
      <div className="p-4">
        <div className="mb-1 text-sm text-white/60">{sel.cat} · ${cell.value} {cell.dailyDouble && !privacy && <b className="text-gold">· Daily Double</b>} {cell.used && "· used"}</div>
        {editing ? (
          <ClueEditor clueId={cell.id} text={cell.text ?? ""} answer={cell.answer ?? ""} onDone={() => setEditing(false)} />
        ) : (
          <>
            {/* Not on the big screen yet, so the clue is as secret as its answer. */}
            <Peek label="clue and answer" className="mb-4">
              {cell.dailyDouble && privacy && <div className="mb-1 text-sm font-bold text-gold">Daily Double</div>}
              <div className="clue-text mb-2 text-lg">{cell.text}</div>
              {cell.media && <MediaView media={cell.media} className="mb-2 max-h-40 rounded" />}
              <div className="mb-4 rounded-lg bg-black/30 p-2 text-gold">{cell.answer}</div>
            </Peek>
            <div className="grid grid-cols-2 gap-2">
              <button data-autofocus className="btn-primary col-span-2 py-3 text-lg" onClick={() => open()}>
                {cell.used ? "Re-open clue" : "Open on display"} <Key k="Enter" />
              </button>
              {/* A missing button would give a Daily Double away; it opens as one either way. */}
              {(!cell.dailyDouble || privacy) && (
                <button
                  className="btn-ghost col-span-2"
                  title="Everyone writes an answer on their phone. Right answers score, wrong answers cost nothing."
                  onClick={() => open(true)}
                >
                  ✍️ Open as all-play (everyone answers)
                </button>
              )}
              <RunButton className="btn-ghost" onClick={async () => (await act({ type: "clue/setUsed", clueId: cell.id, used: !cell.used })) && onClose()}>
                Mark {cell.used ? "unused" : "used"}
              </RunButton>
              <RunButton className="btn-ghost" onClick={async () => (await act({ type: "clue/skip", clueId: cell.id })) && onClose()} disabled={cell.used}>
                Skip clue
              </RunButton>
              <button className="btn-ghost" onClick={() => setEditing(true)}>✏️ Fix typo</button>
              <button className="btn-ghost" onClick={onClose}>Cancel</button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

function ClueEditor({ clueId, text, answer, onDone }: { clueId: string; text: string; answer: string; onDone: () => void }) {
  const { act } = useHost();
  const [t, setT] = useState(text);
  const [a, setA] = useState(answer);
  const [save, setSave] = useState(true);
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await act({ type: "clue/edit", clueId, text: t, answer: a, saveToBoard: save })) onDone();
      }}
    >
      <label className="text-sm text-white/60">Clue</label>
      <textarea className="input min-h-20" value={t} onChange={(e) => setT(e.target.value)} />
      <label className="text-sm text-white/60">Answer</label>
      <input className="input" value={a} onChange={(e) => setA(e.target.value)} />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> Also fix it in the saved board</label>
      <div className="flex gap-2">
        <button type="button" className="btn-ghost flex-1" onClick={onDone}>Cancel</button>
        <button className="btn-primary flex-1">Save</button>
      </div>
    </form>
  );
}

// -------------------------------------------------------------------- clue

/** Read aloud, often standing up with the laptop on the bar: as large as leaves the buttons on screen. */
function clueSizeClass(text: string | null, media: boolean) {
  const n = text?.length ?? 0;
  if (n > 260) return "text-lg md:text-xl xl:text-2xl";
  if (n > 140 || media) return "text-xl xl:text-3xl";
  return "text-xl md:text-2xl xl:text-4xl";
}

/** The big screen is showing something else than the game: said here, or the host reads a clue nobody can see. */
function ScreenNotice() {
  const { view, act } = useHost();
  if (view.screen === "none") return null;
  const what = { scores: "the scoreboard", brb: "“Be right back”", blank: "a blank screen" }[view.screen];
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-yellow-400/60 bg-yellow-400/10 px-3 py-2 text-sm">
      <span className="min-w-0 flex-1">The big screen is showing <b>{what}</b>, not this clue.</span>
      <RunButton className="btn-primary min-h-11 !py-1.5" onClick={() => act({ type: "screen/set", screen: "none" })}>Show the clue</RunButton>
    </div>
  );
}

/**
 * The host's screen for a clue. The buttons keep their places from the moment the clue opens
 * until the answer is up: somebody can buzz at any instant, and a tap that is already on its way
 * to "Nobody got it" must not land on "Correct". So what comes and goes (the buzz order, who has
 * been wrong, the vote) is below the buttons, and Correct and Wrong are always there.
 */
function ClueControl() {
  const { view, act, role } = useHost();
  const c = view.clue!;
  const [editing, setEditing] = useState(false);
  const [timerSecs, setTimerSecs] = useState(10);
  const revealed = c.stage === "revealed";

  const row = !revealed && role !== "SCOREKEEPER" && (
    <div className={`grid grid-cols-2 gap-2 ${c.allPlay ? "sm:grid-cols-3" : "sm:grid-cols-4"}`}>
      <RunButton className={`${c.allPlay?.stage === "judging" ? "btn-primary" : "btn-ghost"} min-h-11 !px-2`} onClick={() => act({ type: "clue/reveal" })}>👁 Reveal answer<Key k="R" /></RunButton>
      {!c.allPlay && <RunButton className="btn-ghost min-h-11 !px-2" onClick={() => act({ type: "clue/nobody" })}>🤷 Nobody got it<Key k="N" /></RunButton>}
      <RunButton className="btn-ghost min-h-11 !px-2" onClick={() => act({ type: "clue/close" })}>⬅ Back to board<Key k="B" /></RunButton>
      {view.timer ? (
        <RunButton className="btn-ghost min-h-11 !px-2" onClick={() => act({ type: "timer/stop" })}>⏹ Stop timer</RunButton>
      ) : (
        <div className="flex">
          <input className="input !w-14 !rounded-r-none !px-1 text-center" aria-label="Timer length in seconds" inputMode="numeric" value={timerSecs} onChange={(e) => setTimerSecs(Number(e.target.value.replace(/\D/g, "")) || 0)} />
          <RunButton className="btn-ghost min-h-11 !rounded-l-none flex-1 !px-2" onClick={() => timerSecs > 0 && act({ type: "timer/start", seconds: timerSecs })}>⏱ Timer</RunButton>
        </div>
      )}
    </div>
  );

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-3 xl:max-w-5xl">
      <ScreenNotice />
      <div className="card">
        <div className="mb-1 flex items-center gap-2 text-sm text-white/60">
          <span className="min-w-0">{c.category} · ${c.value}</span>
          {c.dailyDouble && <span className="shrink-0 rounded bg-gold px-2 font-bold text-black">D<span className="max-md:hidden">AILY </span>D<span className="max-md:hidden">OUBLE</span></span>}
          <StageBadge />
          <RunButton className="ml-auto shrink-0 text-white/60 underline" onClick={() => setEditing(!editing)}>{editing ? "close editor" : "✏️ fix typo"}</RunButton>
        </div>
        {editing ? (
          <ClueEditor clueId={c.id} text={c.text ?? ""} answer={c.answer ?? ""} onDone={() => setEditing(false)} />
        ) : (
          <>
            {/* A Daily Double's clue is not on the big screen until the wager is in. */}
            <Peek key={`clue:${c.id}`} label="clue" open={c.dailyDouble?.wager !== null}>
              <div className={`clue-text ${clueSizeClass(c.text, !!c.media)}`}>{c.text}</div>
              {c.media && <MediaView media={c.media} className="mt-2 max-h-40 rounded" />}
            </Peek>
            <Peek key={`answer:${c.id}`} open={revealed} className="mt-3">
              <div className="mt-3 rounded-lg border border-gold/40 bg-gold/10 px-3 py-2">
                <div className="text-xs uppercase text-gold/70">Answer</div>
                <div className="text-xl font-semibold text-gold xl:text-2xl">{c.answer}</div>
              </div>
            </Peek>
          </>
        )}
      </div>

      {revealed && <BackToBoard />}
      {c.dailyDouble ? <DailyDoubleControl key={c.dailyDouble.contestantId} /> : c.allPlay ? <AllPlayControl row={row} /> : !revealed && <BuzzStage />}
      {!c.allPlay && row}

      {view.vote && <VoteTally />}
      {!c.dailyDouble && !c.allPlay && (
        <>
          {c.buzzes.length > 0 && (
            <div className="card !p-3 text-sm">
              <div className="mb-1 text-white/60">Buzz order</div>
              <ol className="flex flex-wrap gap-2">
                {/* The same figure the big screen shows (ms after the buzzers opened), then the gap to the first. */}
                {buzzTimes(c).map((b, i) => (
                  <li key={b.playerId} className={`rounded-full px-3 py-1 tabular-nums ${i === 0 ? "bg-gold text-black" : "bg-white/10"}`}>
                    {i + 1}. {playerName(view, b.playerId)} <span className="opacity-80">{b.ms} ms</span>
                    {i > 0 && <span className="opacity-60"> · {b.behind} behind</span>}
                  </li>
                ))}
              </ol>
            </div>
          )}
          {c.attempted.length > 0 && <div className="text-sm text-white/60">Already wrong: {c.attempted.map((id) => contestantName(view, id)).join(", ")}</div>}
          {!revealed && c.stage !== "answering" && <ManualJudge />}
        </>
      )}
    </div>
  );
}

/** The next step of a buzzer clue at the top, and the ruling under it: greyed out until somebody is in. */
function BuzzStage() {
  const { view, act, now } = useHost();
  const c = view.clue!;
  const [opening, setOpening] = useState(false);
  const openBuzzers = async () => {
    setOpening(true); // the server waits a random 0.3 to 1 s, then answers
    await act({ type: "buzzers/unlock" });
    setOpening(false);
  };
  const answering = c.stage === "answering" ? c.answering : null;
  const judge = (correct: boolean) => {
    if (!tooSoon()) void act({ type: "clue/judge", correct });
  };
  return (
    <div className="grid grid-cols-2 gap-2">
      <div className="col-span-2 grid h-24">
        {answering ? (
          <div className="grid min-w-0 content-center rounded-xl bg-gold px-3 text-center text-black" role="status">
            <div className="text-sm leading-tight">Buzzed in first</div>
            <div className="truncate text-2xl font-black leading-tight">{playerName(view, answering)}</div>
            {view.settings.mode === "team" && <div className="truncate text-sm leading-tight">{contestantName(view, view.players.find((p) => p.id === answering)?.teamId)}</div>}
          </div>
        ) : view.paused ? (
          // Every press is refused while the game is paused, so opening the buzzers would only look like it worked.
          <RunButton className="btn-primary text-2xl" onClick={() => act({ type: "game/pause", paused: false })}>▶ Resume the game<Key k="P" /></RunButton>
        ) : c.stage === "reading" ? (
          <RunButton className="btn-ok text-2xl" disabled={opening} onClick={openBuzzers}>
            {opening ? "🔓 Opening…" : <>🔓 Open buzzers{c.autoUnlockAt ? <AutoUnlockCountdown at={c.autoUnlockAt} /> : null}<Key k="Space" /></>}
          </RunButton>
        ) : (
          <RunButton className="btn-ghost text-lg" onClick={() => act({ type: "buzzers/lock" })}>🔒 Lock buzzers <span className="text-sm text-green-400">(open now)</span><Key k="Space" /></RunButton>
        )}
      </div>
      <div className="col-span-2 h-2">{view.timer && <TimerBar startedAt={view.timer.startedAt} endsAt={view.timer.endsAt} now={now} />}</div>
      <button className="btn-ok py-6 text-2xl disabled:opacity-25" disabled={!answering} onClick={() => judge(true)}>✓ Correct<Key k="C" /></button>
      <button className="btn-bad py-6 text-2xl disabled:opacity-25" disabled={!answering} onClick={() => judge(false)}>✗ Wrong<Key k="X" /></button>
    </div>
  );
}

/** The answer is up: the way on, where the buzzer button was, and the countdown when the server goes back by itself. */
function BackToBoard() {
  const { view, act, emit, toast } = useHost();
  const c = view.clue!;
  return (
    <div className="flex flex-col gap-2">
      <RunButton className="btn-primary h-24 text-2xl" onClick={() => tooSoon() || void act({ type: "clue/close" })}>⬅ Back to board<Key k="Space" /></RunButton>
      {c.returnAt !== undefined && (
        <div className="flex flex-wrap items-center justify-center gap-3 text-sm text-white/70">
          <ReturnCountdown at={c.returnAt} />
          <RunButton
            className="btn-ghost min-h-11 !py-1.5"
            onClick={async () => {
              const r = await emit("host:stay", {});
              if (!r.ok) toast(r.error, "error");
            }}
          >
            Stay here
          </RunButton>
        </div>
      )}
    </div>
  );
}

function ReturnCountdown({ at }: { at: number }) {
  const { now } = useHost();
  useTick(200);
  return <span className="tabular-nums">Back to the board by itself in {Math.max(0, Math.ceil((at - now()) / 1000))} s</span>;
}

/** A practice buzz from the lobby: the real buzzer on every phone, nothing scored. */
function PracticeControl() {
  const { view, act, presence } = useHost();
  const c = view.clue!;
  const [opening, setOpening] = useState(false);
  const openBuzzers = async () => {
    setOpening(true);
    await act({ type: "buzzers/unlock" });
    setOpening(false);
  };
  const times = buzzTimes(c);
  const pressed = new Set(c.buzzes.map((b) => b.playerId));
  // Who has not pressed yet: the people to look at before the game starts.
  const quiet = view.players.filter((p) => !p.removed && !p.bot && !pressed.has(p.id));
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-3">
      <div className="card">
        <div className="mb-1 flex items-center gap-2 text-sm text-white/60">
          <span>Practice buzz · no points</span>
          <StageBadge />
        </div>
        <p className="text-white/80">Every phone shows the buzzer. Open the buzzers, let everyone press, and see who has trouble before the game starts.</p>
      </div>
      {c.stage === "reading" && (
        <RunButton className="btn-ok py-5 text-2xl" disabled={opening} onClick={openBuzzers}>{opening ? "🔓 Opening…" : "🔓 Open buzzers"}</RunButton>
      )}
      {c.stage === "open" && <div className="card text-center text-lg text-green-400">Buzzers are open. Waiting for the first press…</div>}
      {c.stage === "answering" && c.answering && (
        <div className="rounded-xl bg-gold p-3 text-center text-black">
          <div className="text-sm">First in</div>
          <div className="text-2xl font-black">{playerName(view, c.answering)}</div>
        </div>
      )}
      {times.length > 0 && (
        <div className="card !p-3 text-sm">
          <div className="mb-1 text-white/60">Buzz order</div>
          <ol className="flex flex-wrap gap-2">
            {times.map((b, i) => (
              <li key={b.playerId} className={`rounded-full px-3 py-1 tabular-nums ${i === 0 ? "bg-gold text-black" : "bg-white/10"}`}>
                {i + 1}. {playerName(view, b.playerId)} <span className="opacity-80">{b.ms} ms</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {c.stage !== "reading" && quiet.length > 0 && (
        <div className="card !p-3 text-sm">
          <div className="mb-1 text-white/60">Not pressed yet</div>
          <div className="flex flex-wrap gap-2">
            {quiet.map((p) => (
              <span key={p.id} className="flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1">
                <LinkDot link={presence?.links?.[p.id]} status={presence?.players[p.id] ?? "offline"} /> {p.name}
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <RunButton className="btn-ghost py-3" disabled={c.stage === "reading"} onClick={() => act({ type: "practice/start" })}>🔁 Go again</RunButton>
        <RunButton className="btn-primary py-3" onClick={() => act({ type: "clue/close" })}>⬅ Back to the lobby</RunButton>
      </div>
    </div>
  );
}

function AutoUnlockCountdown({ at }: { at: number }) {
  const { now } = useHost();
  useTick(200);
  const left = Math.max(0, Math.ceil((at - now()) / 1000));
  return <span className="ml-2 text-base font-normal opacity-80">(opens by itself in {left}s)</span>;
}

type AllPlay = NonNullable<NonNullable<ReturnType<typeof useHost>["view"]["clue"]>["allPlay"]>;
/** Did they hand in anything to rule on? (An empty text box also counts as "answered" for the server.) */
const wrote = (ap: AllPlay, id: string) => !!ap.answers[id] || !!ap.typed[id]?.trim();

/** One person's answer with its two rulings: a single line when it is typed, a box when it is drawn. */
function AnswerRow({ who, drawing, typed, judged, points, onJudge, note }: { who: Contestant; drawing: ReactNode; typed?: string; judged: boolean | null; points?: string; onJudge: ((correct: boolean) => void) | null; note?: ReactNode }) {
  const buttons = onJudge && (
    <div className="flex shrink-0 gap-1.5">
      {([true, false] as const).map((v) => (
        <button
          key={String(v)}
          aria-label={`${who.name} is ${v ? "right" : "wrong"}`}
          aria-pressed={judged === v}
          className={`${v ? "btn-ok" : "btn-bad"} h-11 w-14 !p-0 text-xl ${judged === v ? "ring-2 ring-white" : judged === null ? "" : "opacity-40"}`}
          onClick={() => onJudge(v)}
        >
          {v ? "✓" : "✗"}
        </button>
      ))}
    </div>
  );
  return (
    <div className={`rounded-xl border bg-panel-2 px-3 py-2 ${judged === true ? "border-green-500" : judged === false ? "border-red-500/70" : "border-line"}`}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2 text-sm">
            <b className="truncate" style={{ color: who.color }}>{who.name}</b>
            {judged === true && points && <span className="shrink-0 text-green-400">{points}</span>}
            {note}
          </div>
          {typed && <div className="break-words text-lg leading-snug">{drawing ? <>typed: “{typed}”</> : typed}</div>}
        </div>
        {buttons}
      </div>
      {drawing && <div className="mx-auto mt-2 aspect-[16/9] max-h-56 rounded bg-[var(--board-deep)]">{drawing}</div>}
    </div>
  );
}

/**
 * The answers that match the correct one, all in one tap. The matching is generous (a surname
 * will do), so it only suggests: what it matched is written out, and any of them can be turned
 * over afterwards.
 */
function MatchesCard({ matches, judged, onMark, children }: { matches: { who: Contestant; typed: string }[]; judged: (id: string) => boolean | null; onMark: () => void; children?: ReactNode }) {
  const [show, setShow] = useState(false);
  // It turns up where "Pencils down" was: the second half of a double tap is not a ruling.
  const since = useRef(0);
  const any = matches.length > 0;
  useLayoutEffect(() => {
    if (any) since.current = performance.now();
  }, [any]);
  const left = matches.filter((m) => judged(m.who.id) === null).length;
  if (!matches.length) return null;
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-gold/50 bg-gold/10 p-3">
      {/* It stays, greyed out, once pressed: nothing else may slide under a second tap. */}
      <button className="btn-primary min-h-12 text-lg" disabled={!left} onClick={() => tooSoon(since.current) || onMark()}>
        {left === 0 ? "✓ Ruled on" : left === 1 ? "✓ Mark the one that matches right" : `✓ Mark the ${left} that match right`}
      </button>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="text-white/70">Looks right:</span>
        {matches.map((m) => (
          <span key={m.who.id}><b>{judged(m.who.id) === true ? "✓ " : judged(m.who.id) === false ? "✗ " : ""}{m.who.name}</b> “{m.typed}”</span>
        ))}
        {children && <button className="ml-auto min-h-11 text-gold underline" aria-expanded={show} onClick={() => setShow(!show)}>{show ? "Hide" : "One by one"}</button>}
      </div>
      {show && children}
    </div>
  );
}

/** Everything still unruled is wrong. Away from the button for the right ones, which gets tapped first. */
function RestWrong({ n, all, onPress }: { n: number; all: boolean; onPress: () => void }) {
  return n > 1 ? <button className="btn-ghost min-h-11 !py-1.5 text-sm" onClick={onPress}>✗ Mark {all ? (n === 2 ? "both" : `all ${n}`) : `the other ${n}`} wrong</button> : null;
}

/** All-play clue: watch answers come in, then rule on them, the ones that match in one go. */
function AllPlayControl({ row }: { row: ReactNode }) {
  const { view, act, now, privacy } = useHost();
  const c = view.clue!;
  const ap = c.allPlay!;
  const list = contestants(view);
  const writing = ap.stage === "writing" && c.stage !== "revealed";
  const judged = (id: string) => ap.judged[id] ?? null;
  const written = list.filter((x) => wrote(ap, x.id));
  const blank = list.filter((x) => !wrote(ap, x.id));
  // Fixed for as long as the answers are: a ruling never moves an answer from under the next tap.
  const matchKey = JSON.stringify([c.answer, ap.typed]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const matching = useMemo(() => new Set(writing ? [] : Object.keys(ap.typed).filter((id) => answersMatch(ap.typed[id], c.answer ?? ""))), [writing, matchKey]);
  const matches = written.filter((x) => matching.has(x.id));
  // The typed ones first: they are one line each, and quick to run down.
  const rest = written.filter((x) => !matching.has(x.id));
  const others = [...rest.filter((x) => !ap.answers[x.id]), ...rest.filter((x) => ap.answers[x.id])];
  const unruled = (xs: Contestant[]) => xs.filter((x) => judged(x.id) === null).map((x) => x.id);
  const rowFor = (x: Contestant) => (
    <AnswerRow
      key={x.id}
      who={x}
      typed={ap.typed[x.id]?.trim()}
      drawing={ap.answers[x.id] ? <Ink drawing={ap.answers[x.id]} className="h-full w-full" /> : null}
      judged={judged(x.id)}
      points={`+$${c.value}`}
      onJudge={(correct) => act({ type: "allPlay/judge", contestantId: x.id, correct })}
    />
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-xl bg-[var(--board)] p-3 text-center">
        <div className="text-sm text-white/80">✍️ All-play: everyone writes an answer. Right answers earn ${c.value}; wrong answers cost nothing.</div>
        {writing && view.timer && <TimerBar startedAt={view.timer.startedAt} endsAt={view.timer.endsAt} now={now} className="mt-2" />}
        {writing && <div className="mt-2 text-sm">{written.length} of {list.length} answered</div>}
      </div>
      {writing && <RunButton className="btn-ok py-4 text-lg" onClick={() => act({ type: "allPlay/close" })}>✋ Pencils down: close answers now</RunButton>}
      {!writing && (
        <MatchesCard
          matches={matches.map((who) => ({ who, typed: ap.typed[who.id].trim() }))}
          judged={judged}
          onMark={() => act({ type: "allPlay/judgeMany", contestantIds: unruled(matches), correct: true })}
        >
          <div className="grid gap-2 sm:grid-cols-2">{matches.map(rowFor)}</div>
        </MatchesCard>
      )}
      {row}
      {writing ? (
        <div className="grid items-start gap-2 sm:grid-cols-2">
          {list.map((x) =>
            privacy && wrote(ap, x.id) ? (
              <AnswerRow key={x.id} who={x} drawing={null} judged={null} onJudge={null} note={<span className="text-white/60">🙈 answered, hidden until time is up</span>} />
            ) : (
              <AnswerRow
                key={x.id}
                who={x}
                typed={ap.typed[x.id]?.trim()}
                drawing={ap.answers[x.id] ? <Ink drawing={ap.answers[x.id]} className="h-full w-full" /> : null}
                judged={null}
                onJudge={null}
                note={!wrote(ap, x.id) && <span className="text-white/50">no answer yet</span>}
              />
            ),
          )}
        </div>
      ) : (
        <>
          {others.length > 0 && (
            <div>
              <div className="mb-2 flex min-h-11 items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white/80">{matches.length ? "Check these" : "Rule on each answer"}</h3>
                <RestWrong n={unruled(others).length} all={unruled(others).length === written.length} onPress={() => act({ type: "allPlay/judgeMany", contestantIds: unruled(others), correct: false })} />
              </div>
              <div className="grid items-start gap-2 sm:grid-cols-2">{others.map(rowFor)}</div>
            </div>
          )}
          {blank.length > 0 && <p className="text-sm text-white/60">No answer: {blank.map((x) => x.name).join(", ")}</p>}
          {written.length > 0 && c.stage !== "revealed" && <p className="text-center text-xs text-white/50">Each ruling shows that answer on the display. Then reveal the correct answer.</p>}
        </>
      )}
    </div>
  );
}

/** Where the clue stands, in a word. */
function StageBadge() {
  const { view } = useHost();
  const c = view.clue!;
  const [label, cls] =
    c.stage === "revealed"
      ? ["Revealed", "bg-white/20 text-white"]
      : view.paused
        ? ["Paused", "bg-yellow-400 text-black"]
        : c.dailyDouble
          ? [c.dailyDouble.wager === null ? "Wager" : "Answering", "bg-gold text-black"]
          : c.allPlay
            ? [c.allPlay.stage === "writing" ? "Writing" : "Judging", "bg-white/20 text-white"]
            : c.stage === "open"
              ? ["Buzzers open", "bg-green-700 text-white"]
              : c.stage === "answering"
                ? ["Answering", "bg-gold text-black"]
                : ["Buzzers locked", "bg-white/10 text-white"];
  return <span className={`shrink-0 rounded px-2 text-xs ${cls}`}>{label}</span>;
}

/** Judge any player directly (e.g. someone shouted it out, or a phone died). */
function ManualJudge() {
  const { view, act } = useHost();
  const [open, setOpen] = useState(false);
  const players = view.players.filter((p) => !p.removed);
  if (!players.length) return null;
  return (
    <div className="card !p-3">
      <button className="text-sm text-white/60 underline" onClick={() => setOpen(!open)}>{open ? "Hide" : "Judge a player manually…"}</button>
      {open && (
        <div className="mt-2 flex flex-col gap-1">
          {players.map((p) => (
            <div key={p.id} className="flex items-center gap-2">
              <span className="flex-1 truncate">{p.name}</span>
              <button className="btn-ok !px-3 !py-1" onClick={() => act({ type: "clue/judge", correct: true, playerId: p.id })}>✓</button>
              <button className="btn-bad !px-3 !py-1" onClick={() => act({ type: "clue/judge", correct: false, playerId: p.id })}>✗</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DailyDoubleControl() {
  const { view, act, presence } = useHost();
  const c = view.clue!;
  const dd = c.dailyDouble!;
  const [wager, setWager] = useState("");
  const [who, setWho] = useState(dd.contestantId);
  const list = contestants(view);
  // It is nearly always the player in control, so the others are only listed when asked for.
  const [choosing, setChoosing] = useState(!list.some((x) => x.id === dd.contestantId));
  const max = Math.max(view.scores[who] ?? 0, Math.max(0, ...(view.board?.values ?? [0])));
  if (dd.wager === null) {
    const over = wager !== "" && Number(wager) > max;
    const theirPhone = who === dd.contestantId && list.find((x) => x.id === who)?.players.some((p) => !p.bot && presence?.players[p.id] === "online");
    return (
      <form
        className="card flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (who && wager !== "" && !over) void act({ type: "dd/wager", amount: Number(wager), contestantId: who });
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-white/60">Found by</span>
          {choosing ? (
            list.map((x) => (
              <button
                type="button"
                key={x.id}
                className={`btn-ghost min-h-11 !py-1.5 ${who === x.id ? "!border-gold !text-gold" : ""}`}
                onClick={() => {
                  setWho(x.id);
                  setChoosing(false);
                }}
              >
                {x.name} <span className="text-xs opacity-60">{formatScore(view.scores[x.id] ?? 0)}</span>
              </button>
            ))
          ) : (
            <>
              <b className="min-w-0 truncate text-gold">{contestantName(view, who)}</b>
              <span className="text-sm text-white/60">{formatScore(view.scores[who] ?? 0)}</span>
              <button type="button" className="min-h-11 px-2 text-sm underline" onClick={() => setChoosing(true)}>Change</button>
            </>
          )}
        </div>
        <label className="text-sm text-white/60" htmlFor="dd-wager">Wager ($0 to ${max.toLocaleString()})</label>
        <div className="flex gap-2">
          {/* The keyboard comes up by itself only where it is a real one: on a phone it would cover half the screen. */}
          <input
            id="dd-wager"
            className="input text-2xl"
            inputMode="numeric"
            autoFocus={typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches}
            value={wager}
            onChange={(e) => setWager(e.target.value.replace(/\D/g, ""))}
            placeholder="0"
            aria-invalid={over}
            aria-describedby="dd-note"
          />
          <button type="button" className="btn-ghost shrink-0" onClick={() => setWager(String(max))}>True DD</button>
        </div>
        <div id="dd-note" className={`text-sm ${over ? "text-red-300" : "text-white/60"}`} role={over ? "alert" : undefined}>
          {over ? `At most $${max.toLocaleString()}.` : theirPhone ? `${contestantName(view, who)} can also wager on their phone.` : "Ask them for a wager and type it here."}
        </div>
        <button className="btn-primary py-3 text-lg" disabled={!who || wager === "" || over}>
          Lock wager & show clue<Key k="Enter" />
        </button>
      </form>
    );
  }
  if (c.stage === "revealed") return null;
  return (
    <div className="grid grid-cols-2 gap-2">
      <div className="col-span-2 text-center text-white/70">
        {contestantName(view, dd.contestantId)} wagered <b className="text-gold">${dd.wager.toLocaleString()}</b>
      </div>
      <button className="btn-ok py-6 text-2xl" onClick={() => act({ type: "clue/judge", correct: true })}>✓ Correct<Key k="C" /></button>
      <button className="btn-bad py-6 text-2xl" onClick={() => act({ type: "clue/judge", correct: false })}>✗ Wrong<Key k="X" /></button>
    </div>
  );
}

// ------------------------------------------------------------------- final

function FinalControl() {
  const { view, act, emit, toast, now, privacy } = useHost();
  const f = view.final!;
  const [editing, setEditing] = useState(false);
  const [hostWager, setHostWager] = useState<Record<string, string>>({});
  const order = f.order.length ? f.order : f.eligible;
  // The big screen shows the answer once someone is ruled right, at the end, or when the host puts it up.
  const answerOutByItself = f.stage === "done" || Object.values(f.revealed).some((r) => r.judged === true);
  const answerOut = answerOutByItself || f.answerShown;
  const answersClosed = f.stage === "closed" || f.stage === "reveal" || f.stage === "done";
  const undoRuling = async (contestantId: string) => {
    const res = await emit("host:undoFinal", { contestantId });
    if (!res.ok) toast(res.error, "error");
  };
  // The quick way through a big room: every answer up at once, then all the wagers together.
  const allUp = f.wall && f.eligible.every((id) => f.revealed[id]?.answer);
  const toRule = f.eligible.filter((id) => f.revealed[id]?.answer && f.revealed[id].judged === null).length;
  const toPay = f.eligible.filter((id) => f.revealed[id] && f.revealed[id].judged !== null && !f.revealed[id].wager).length;
  const notUp = f.eligible.filter((id) => !f.revealed[id]?.answer).length;
  const wagersIn = f.eligible.filter((id) => f.hasWager[id]).length;
  const answersIn = f.eligible.filter((id) => f.hasAnswer[id]).length;
  const people = f.eligible.length;
  // The clue and the timer wait for these: everyone wagers, or the host checks them off.
  const waiting = f.waitingOn;
  const stageLine = {
    category: `The category is up. ${wagersIn} of ${people} wagers in.`,
    clue: `The clue is up. ${wagersIn} of ${people} wagers in.`,
    writing: `Everyone is writing. ${wagersIn} of ${people} wagers in, ${answersIn} of ${people} answers in.`,
    closed: `Answers are closed: ${answersIn} of ${people} wrote one.`,
    reveal: "Going through the answers.",
    done: "Every wager is in the scores.",
  }[f.stage];
  const judged = (id: string) => f.revealed[id]?.judged ?? null;
  // With every answer up, those that match the correct one can be ruled right together.
  const matches = allUp && f.stage === "reveal" ? contestants(view).filter((x) => f.eligible.includes(x.id) && answersMatch(f.typed[x.id] ?? "", f.answer ?? "")) : [];
  const otherIds = allUp && f.stage === "reveal" ? f.eligible.filter((id) => judged(id) === null && !matches.some((x) => x.id === id)) : [];
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-3 xl:max-w-5xl">
      <ScreenNotice />
      <div className="card">
        <div className="mb-1 flex items-start gap-2 text-sm text-white/60">
          <span className="min-w-0">Final Jeopardy · <b className="text-white">{f.category}</b> · <span aria-live="polite">{stageLine}</span></span>
          <RunButton className="ml-auto shrink-0 underline" onClick={() => setEditing(!editing)}>{editing ? "close" : "✏️ fix typo"}</RunButton>
        </div>
        {editing ? (
          <FinalEditor onDone={() => setEditing(false)} />
        ) : (
          <>
            <Peek label="clue" open={f.stage !== "category"}>
              <div className={`clue-text ${clueSizeClass(f.text, !!f.media)}`}>{f.text}</div>
            </Peek>
            <Peek open={answerOut} className="mt-2">
              <div className="mt-2 rounded-lg border border-gold/40 bg-gold/10 px-3 py-2 text-xl font-semibold text-gold xl:text-2xl">{f.answer}</div>
            </Peek>
          </>
        )}
      </div>

      {(f.stage === "category" || f.stage === "clue") && (
        <p className="text-center text-sm text-white/60">
          Wagers: {view.settings.finalAnyWager ? "any amount, even more than a player has (a game setting)" : "no more than each player's score"}.
        </p>
      )}
      {waiting.length > 0 && (
        <div className="rounded-xl border border-amber-400/60 bg-amber-400/10 p-3 text-sm" role="status">
          <b className="text-amber-300">
            Waiting for {waiting.length === 1 ? "1 wager" : `${waiting.length} wagers`}: {waiting.map((id) => contestantName(view, id)).join(", ")}
          </b>
          <div className="mt-1 text-white/70">
            The clue stays hidden until everyone has wagered. For someone who is not going to, enter a wager for them below or mark them as <b>No wager</b> (they play for $0).
          </div>
        </div>
      )}
      {f.stage === "category" && (
        <RunButton className="btn-primary py-4 text-lg disabled:opacity-40" disabled={waiting.length > 0} onClick={() => act({ type: "final/showClue" })}>Show the clue →</RunButton>
      )}
      {(f.stage === "category" || f.stage === "clue") && (
        <RunButton className="btn-ok py-4 text-lg disabled:opacity-40" disabled={waiting.length > 0} onClick={() => act({ type: "final/startTimer" })}>
          ⏱ Start {view.settings.finalTimerSec}s timer + think music
        </RunButton>
      )}
      {f.stage === "writing" && (
        <>
          {view.timer && <TimerBar startedAt={view.timer.startedAt} endsAt={view.timer.endsAt} now={now} />}
          <RunButton className="btn-ghost py-3" onClick={() => act({ type: "final/close" })}>Close answers now</RunButton>
        </>
      )}
      {answersClosed &&
        (answerOutByItself ? (
          <p className="text-center text-sm text-white/60">👁 The correct answer is on the big screen.</p>
        ) : (
          <RunButton className={`py-3 ${f.answerShown ? "btn-ghost" : "btn-primary"}`} onClick={() => act({ type: "final/showAnswer", show: !f.answerShown })}>
            {f.answerShown ? "🙈 Take the correct answer off the big screen" : "👁 Show the correct answer on the big screen"}
          </RunButton>
        ))}

      <div className="card flex flex-col gap-2">
        {f.stage === "closed" || f.stage === "reveal" ? (
          <div className="flex flex-col gap-2 rounded-xl border border-gold/50 bg-gold/10 p-3">
            <div className="text-sm text-white/80">
              <b>The quick way:</b> put every answer on the big screen at once, mark each one right or wrong, then reveal all the wagers together.
            </div>
            <div className="flex flex-wrap gap-2">
              {allUp ? (
                <span className="self-center text-sm text-white/60">▦ Every answer is on the big screen.</span>
              ) : (
                <RunButton className="btn-primary" onClick={() => act({ type: "final/revealAll" })}>▦ {f.stage === "closed" ? "Show all answers at once" : "Show all answers on the big screen"}</RunButton>
              )}
              {toPay > 0 && (
                <button className="btn-primary" onClick={() => act({ type: "final/showWagerAll" })}>
                  💰 Reveal {toPay === 1 ? "the wager" : `all ${toPay} wagers`} & update scores
                </button>
              )}
              {f.stage === "reveal" && toRule > 0 && <span className="self-center text-sm text-white/60">{toRule} still to rule on</span>}
            </div>
            <MatchesCard
              matches={matches.map((who) => ({ who, typed: f.typed[who.id].trim() }))}
              judged={judged}
              onMark={() => act({ type: "final/judgeMany", contestantIds: matches.filter((x) => judged(x.id) === null).map((x) => x.id), correct: true })}
            />
            <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-white/50">Or go one at a time below, lowest score first.</span>
              {allUp && f.stage === "reveal" && <RestWrong n={otherIds.length} all={otherIds.length === f.order.length} onPress={() => act({ type: "final/judgeMany", contestantIds: otherIds, correct: false })} />}
            </div>
          </div>
        ) : (
          <div className="text-sm text-white/60">{f.stage === "done" ? "Everyone's Final result" : "Contestants"}</div>
        )}
        {order.map((id) => {
          const r = f.revealed[id];
          const c = contestants(view).find((x) => x.id === id);
          return (
            <div key={id} className={`rounded-xl border p-3 ${f.current === id ? "border-gold" : "border-line"} bg-panel-2`}>
              <div className="flex flex-wrap items-center gap-2">
                <b style={{ color: c?.color }}>{contestantName(view, id)}</b>
                <span className="text-sm text-white/50">{formatScore(view.scores[id] ?? 0)}</span>
                <span className="text-xs">
                  {f.noWager[id]
                    ? "✓ no wager (checked off by the host): plays for $0"
                    : !f.hasWager[id]
                      ? waiting.includes(id) || f.stage !== "category"
                        ? "⏳ no wager"
                        : "— nothing to wager"
                      : privacy && !r?.wager
                        ? "✓ wager in"
                        : `✓ wager $${(f.wagers[id] ?? 0).toLocaleString()}`}
                </span>
                <span className="text-xs">{f.hasAnswer[id] ? "✓ answered" : "⏳ no answer"}</span>
              </div>
              {(f.stage === "category" || f.stage === "clue" || f.stage === "writing") && (!f.hasWager[id] || f.noWager[id]) && (
                <div className="mt-2 flex gap-2">
                  <input className="input !py-1" inputMode="numeric" placeholder="Enter wager for them" value={hostWager[id] ?? ""} onChange={(e) => setHostWager({ ...hostWager, [id]: e.target.value.replace(/\D/g, "") })} />
                  <button className="btn-ghost !py-1" onClick={() => hostWager[id] && act({ type: "final/hostWager", contestantId: id, amount: Number(hostWager[id]) })}>Set</button>
                  {!f.hasWager[id] && (
                    <button className="btn-ghost shrink-0 !py-1" title="They are not going to wager: they play for $0 and the Final stops waiting for them" onClick={() => act({ type: "final/noWager", contestantId: id })}>No wager</button>
                  )}
                </div>
              )}
              {(f.stage === "closed" || f.stage === "reveal" || f.stage === "done") && (
                <div className="mt-2 flex flex-col gap-2">
                  {(f.answers[id] || f.typed[id]) && (
                    <div className="flex items-center gap-2">
                      {f.answers[id] && <Ink drawing={f.answers[id]} className="aspect-video w-40 rounded bg-[var(--board-deep)]" />}
                      {f.typed[id] && <span className="text-sm">typed: “{f.typed[id]}”</span>}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {!r?.answer && <RunButton className="btn-primary" onClick={() => act({ type: "final/reveal", contestantId: id })}>1 · Show answer</RunButton>}
                    {r?.answer && r.judged === null && (
                      <>
                        <button className="btn-ok" onClick={() => act({ type: "final/judge", contestantId: id, correct: true })}>{f.wall ? "" : "2 · "}✓ Correct</button>
                        <button className="btn-bad" onClick={() => act({ type: "final/judge", contestantId: id, correct: false })}>{f.wall ? "" : "2 · "}✗ Wrong</button>
                      </>
                    )}
                    {r?.answer && r.judged !== null && !r.wager && (
                      <>
                        <span className={`self-center text-sm font-semibold ${r.judged ? "text-green-400" : "text-red-400"}`}>{r.judged ? "✓ Ruled correct" : "✗ Ruled wrong"}</span>
                        <button className={f.wall ? "btn-ghost" : "btn-primary"} onClick={() => act({ type: "final/showWager", contestantId: id })}>{f.wall ? "Reveal just this wager" : "3 · Reveal wager & update score"}</button>
                        <button className="btn-ghost" title="Take this ruling back and rule again" onClick={() => undoRuling(id)}>↩ Undo ruling</button>
                      </>
                    )}
                    {/* With every answer up, one can still be made big for a moment. */}
                    {r?.answer && f.stage === "reveal" && (f.wall || f.current !== id) && (
                      <RunButton className="btn-ghost !py-1.5 text-sm" title="Show only this answer, big, on the big screen" onClick={() => act({ type: "final/reveal", contestantId: id })}>🔍 Show big</RunButton>
                    )}
                    {r?.wager && (
                      <>
                        <span className="self-center text-sm text-white/60">
                          {r.judged ? "✓ correct" : "✗ wrong"} · {r.judged ? "+" : "−"}${(f.wagers[id] ?? 0).toLocaleString()} · done
                        </span>
                        <button className="btn-ghost !py-1.5 text-sm" title="Take back this ruling and the points, then rule again" onClick={() => undoRuling(id)}>↩ Undo ruling & points</button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {!order.length && <div className="text-sm text-white/50">No contestants.</div>}
      </div>
      {(f.stage === "done" || f.stage === "reveal" || f.stage === "closed") && <CrownWinner notUp={notUp} toRule={toRule} toPay={toPay} />}
    </div>
  );
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The end of the Final. Points only move when a wager is revealed, so this says what would be left out. */
function CrownWinner({ notUp, toRule, toPay }: { notUp: number; toRule: number; toPay: number }) {
  const { act } = useHost();
  if (!notUp && !toRule && !toPay) return <RunButton className="btn-primary py-4 text-lg" onClick={() => act({ type: "game/end" })}>🏁 End game & crown winner</RunButton>;
  if (!notUp && !toRule) {
    return (
      <RunButton className="btn-primary py-4 text-lg" onClick={async () => (await act({ type: "final/showWagerAll" })) && act({ type: "game/end" })}>
        🏁 Add the {toPay === 1 ? "last wager" : `${toPay} wagers`} and crown the winner
      </RunButton>
    );
  }
  const missing = [notUp && count(notUp, "answer not shown", "answers not shown"), toRule && count(toRule, "answer not ruled on", "answers not ruled on"), toPay && count(toPay, "wager not added", "wagers not added")].filter(Boolean).join(", ");
  return (
    <div className="flex flex-wrap items-center justify-center gap-3 text-sm text-white/70">
      <span>{missing}.</span>
      <RunButton className="btn-ghost min-h-11 !py-1.5 text-sm" onClick={() => confirm(`End the game now? ${missing}: those points will not count.`) && act({ type: "game/end" })}>End the game anyway</RunButton>
    </div>
  );
}

function FinalEditor({ onDone }: { onDone: () => void }) {
  const { view, act } = useHost();
  const f = view.final!;
  const [cat, setCat] = useState(f.category);
  const [t, setT] = useState(f.text ?? "");
  const [a, setA] = useState(f.answer ?? "");
  return (
    <form className="flex flex-col gap-2" onSubmit={async (e) => {
      e.preventDefault();
      if (await act({ type: "final/edit", category: cat, text: t, answer: a, saveToBoard: true })) onDone();
    }}>
      <input className="input" value={cat} onChange={(e) => setCat(e.target.value)} />
      <textarea className="input" value={t} onChange={(e) => setT(e.target.value)} />
      <input className="input" value={a} onChange={(e) => setA(e.target.value)} />
      <button className="btn-primary">Save (also updates the board)</button>
    </form>
  );
}

// ---------------------------------------------------------------- finished

function FinishedControl() {
  const { view, gameId, toast, role } = useHost();
  const boards = useNextBoards(role !== "SCOREKEEPER");
  const [boardId, setBoardId] = useState("");
  const { busy, move } = useMoveRoom();
  const ranked = [...contestants(view)].sort((a, b) => (view.scores[b.id] ?? 0) - (view.scores[a.id] ?? 0));
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-3">
      <h2 className="text-xl font-bold">🏁 Game over{ranked.length > 0 && <span className="font-normal text-white/70"> · {leaderLine(view, true)}</span>}</h2>
      {role !== "SCOREKEEPER" && (
        <div className="card flex flex-col gap-2 !border-gold/50">
          <h3 className="font-semibold">▶ Play again with the same players</h3>
          <p className="text-sm text-white/60">Everyone stays in the room: phones and the big screen move to the new game by themselves, with fresh scores.</p>
          {!boards ? (
            <p className="text-sm text-white/60">Loading your boards…</p>
          ) : boards.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              <BoardSelect boards={boards} value={boardId} onChange={setBoardId} label="Board for the next game" />
              <button className="btn-primary min-h-11" disabled={busy || !boardId} onClick={() => move({ boardId })}>{busy ? "Starting…" : "Start"}</button>
            </div>
          ) : (
            <Link className="btn-ghost py-2" href={`/dashboard?rematch=${gameId}`}>Pick a board on the dashboard…</Link>
          )}
          <button className="btn-ghost min-h-11 py-2" disabled={busy} onClick={() => move({ sameBoard: true })}>🔁 Same board again</button>
        </div>
      )}
      <div className="card">
        <h3 className="mb-2 font-semibold">Final standings</h3>
        {ranked.map((c, i) => (
          <div key={c.id} className="flex justify-between border-b border-line py-1.5 last:border-0">
            <span>{i + 1}. {c.name}</span>
            <b className="money">{formatScore(view.scores[c.id] ?? 0)}</b>
          </div>
        ))}
      </div>
      {!!view.awards?.length && (
        <div className="card">
          <h3 className="mb-2 font-semibold">Awards</h3>
          {view.awards.map((a) => (
            <div key={a.id} className="flex items-baseline gap-2 border-b border-line py-1.5 text-sm last:border-0">
              <span className="text-lg">{a.emoji}</span>
              <b className="text-gold">{a.title}</b>
              <span>{a.name}</span>
              <span className="ml-auto text-right text-white/50">{a.detail}</span>
            </div>
          ))}
        </div>
      )}
      <Link className="btn-ghost py-3" href={`/results/${gameId}`}>📊 Results & CSV export</Link>
      <button
        className="btn-ghost py-3"
        onClick={async () => {
          const url = `${window.location.origin}/r/${gameId}`;
          try {
            await navigator.clipboard.writeText(url);
            toast("Results link copied. Anyone with it can see the final standings.");
          } catch {
            toast(url);
          }
        }}
      >
        🔗 Copy a shareable results link
      </button>
      <p className="text-center text-xs text-white/55">Ended by mistake? Use History → undo “Ended game”.</p>
    </div>
  );
}
