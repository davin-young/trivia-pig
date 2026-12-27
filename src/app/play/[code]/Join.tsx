"use client";

// The join screen: name, drawn name and face, and coming back to a seat.

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { getPlayerToken, setPlayerToken } from "@/client/useGame";
import { DrawingPad } from "@/components/DrawingPad";
import type { GameView } from "@/engine/views";
import { AVATAR_CANVAS, NAME_CANVAS, isEmptyDrawing, type Drawing } from "@/shared/strokes";
import { fetchProfile, linkSeat, saveProfile, setRemembering, wantsRemembering } from "@/client/playerProfile";
import type { Emit } from "./shared";
import { formatScore } from "@/components/game";
import { TeamButtons } from "./Team";

const SEATS_EVERY_MS = 5_000;
/** Names compared the way people read them: "Dan" and " dan " are the same person. */
const plain = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

/** The score that goes with a seat: the player's own, or in a team game the team's. */
function seatScore(view: GameView, playerId: string): number {
  const team = view.settings.mode === "team" ? view.players.find((p) => p.id === playerId)?.teamId : null;
  return view.scores[team ?? playerId] ?? 0;
}

export function JoinForm({ view, emit, code, rejoinName }: { view: GameView; emit: Emit; code: string; rejoinName?: string }) {
  const [name, setName] = useState(rejoinName ?? "");
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [avatar, setAvatar] = useState<Drawing | null>(null);
  const [lookTab, setLookTab] = useState<"name" | "face">("name");
  const [teamId, setTeamId] = useState<string | null>(null);
  /** The free seat with the name that was typed: asked about before a second player of that name is made. */
  const [sameName, setSameName] = useState<{ id: string; name: string } | null>(null);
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

  // Seats whose phone dropped off: let the person take theirs back by name. A seat is free only
  // some time after its phone went, so keep asking while this page is being looked at.
  const playerCount = view.players.length;
  useEffect(() => {
    if (rejoinName || viaWatch || !view.settings.reclaimSeats) return;
    let live = true;
    const ask = () => {
      if (document.visibilityState !== "visible") return;
      void emit("player:seats", {}).then((r) => {
        if (live && r.ok) setSeats((r.data as { seats: { id: string; name: string }[] }).seats ?? []);
      });
    };
    ask();
    const t = setInterval(ask, SEATS_EVERY_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [emit, rejoinName, viaWatch, playerCount, view.settings.reclaimSeats]);

  const typed = plain(name);
  const freeSeat = rejoinName ? undefined : seats.find((s) => plain(s.name) === typed);
  const taken = rejoinName || freeSeat || !typed ? undefined : view.players.find((p) => !p.removed && plain(p.name) === typed)?.name;
  const pickTeam = view.settings.mode === "team" && view.teams.length > 0;
  const nameBox = useRef<HTMLInputElement>(null);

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
  /** The Join button, and the keyboard's own Go key. `sure`: they said they are not the one whose seat is free. */
  function tryJoin(sure = false) {
    if (busy || !name.trim()) return;
    nameBox.current?.blur(); // puts the phone's keyboard away
    if (pickTeam && !view.teams.some((t) => t.id === teamId)) return setErr("Pick a team first.");
    if (freeSeat && !sure) return setSameName(freeSeat);
    void submit(false);
  }
  async function submit(asAudience = false) {
    setSameName(null);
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
    setSameName(null);
    setBusy(true);
    setErr(null);
    await done(await emit("player:reclaim", { playerId }), "link");
  }

  const nameField = (
    <label className="flex flex-col gap-1">
      <span className="text-sm text-white/70">Your name</span>
      <input
        ref={nameBox}
        className="input text-lg"
        value={name}
        maxLength={24}
        onChange={(e) => {
          setName(e.target.value);
          setSameName(null);
        }}
        placeholder="Type your name"
        autoComplete="nickname"
        enterKeyHint="go"
      />
      {taken && !asWatcher && !closed && (
        <span className="text-sm text-amber-300" role="status">
          There is already {/^[aeiou]/i.test(taken) ? "an" : "a"} {taken}.{" "}
          {view.settings.reclaimSeats && "If that is you, your seat shows up here in a few seconds. If not, add"}
          {!view.settings.reclaimSeats && "Add"} an initial so people can tell you apart.
        </span>
      )}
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
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                nameBox.current?.blur();
                if (!busy && name.trim()) void submit(true);
              }}
            >
              <p className="text-center text-sm text-white/70">{asWatcher ? "Send reactions to the big screen and cheer for a player." : "You can still watch: send reactions to the big screen and cheer for a player."}</p>
              {nameField}
              {err && <div role="alert" className="rounded-lg bg-red-600/20 p-3 text-red-300">{err}</div>}
              <button type="submit" className="btn-primary py-4 text-xl" disabled={busy || !name.trim()}>
                {busy ? "Joining…" : "👀 Join the audience"}
              </button>
            </form>
          )}
          {!canWatch && err && <div role="alert" className="rounded-lg bg-red-600/20 p-3 text-red-300">{err}</div>}
        </>
      ) : (
        <form
          className="flex flex-1 flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            tryJoin();
          }}
        >
          {seatPicker}
          {nameField}
          {pickTeam && (
            <div>
              <div className="mb-1 text-sm text-white/70">Your team</div>
              <TeamButtons
                view={view}
                chosen={teamId}
                onPick={(id) => {
                  setTeamId(id);
                  setErr(null);
                }}
              />
            </div>
          )}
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
              <div className="mx-auto max-w-[17rem] [@media(orientation:landscape)_and_(max-height:500px)]:max-w-none">
                <DrawingPad key={`face-${saved ? "s" : "n"}`} width={AVATAR_CANVAS.w} height={AVATAR_CANVAS.h} multiColor={view.settings.multiColor} initial={avatar} onChange={setAvatar} placeholder="A face, a pig, anything" />
              </div>
            )}
            <div className="mt-1 text-center text-xs text-white/40">Optional. Shown on the big screen.</div>
          </div>
          {view.settings.familyMode && <p className="text-xs text-white/50">Family mode is on: the host approves drawings before they appear on the big screen.</p>}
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
          {/* Always in reach: the button stays at the bottom of the screen while the page scrolls. (Not on a phone held sideways, where it would cover the pad.) */}
          <div className="sticky bottom-0 z-10 [@media(orientation:landscape)_and_(max-height:500px)]:static -mx-4 bg-gradient-to-t from-[var(--ui-bg)] from-70% to-transparent px-4 pb-3 pt-5">
            {/* Beside the button that was pressed, so it is seen wherever the page is scrolled to. */}
            {err && <div role="alert" className="mb-2 rounded-lg bg-[#5a1a24] p-3 text-red-200">{err}</div>}
            {sameName ? (
              <div className="rounded-2xl border border-gold/60 bg-[var(--board-deep)] p-3" role="alertdialog" aria-label="Is this you?">
                <div className="font-semibold">Is this you?</div>
                <div className="mb-3 text-sm text-white/80">
                  {sameName.name} is already in this game{view.phase !== "lobby" && ` with ${formatScore(seatScore(view, sameName.id))}`}, and that phone has lost its connection.
                </div>
                <div className="flex flex-col gap-2">
                  <button type="button" className="btn-primary min-h-11" disabled={busy} onClick={() => reclaim(sameName.id)}>Yes, take my seat back</button>
                  <button type="button" className="btn-ghost min-h-11" disabled={busy} onClick={() => tryJoin(true)}>No, I&apos;m someone else</button>
                </div>
              </div>
            ) : (
              <button type="submit" className="btn-primary w-full py-4 text-xl" disabled={busy || !name.trim()}>
                {busy ? "Joining…" : rejoinName ? "Rejoin game" : "Join game"}
              </button>
            )}
          </div>
          {canWatch && !rejoinName && (
            <button type="button" className="text-sm text-white/60 underline disabled:opacity-40" disabled={busy || !name.trim()} onClick={() => submit(true)}>
              Just watching? Join the audience instead
            </button>
          )}
        </form>
      )}
    </main>
  );
}
