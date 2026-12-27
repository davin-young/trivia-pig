"use client";

// The lobby on a phone, before the game and during a break, with the lobby games.

import { Suspense, lazy, useEffect, useState } from "react";
import { Ink } from "@/components/Ink";
import { useCountdown } from "@/components/game";
import type { GameView } from "@/engine/views";
import type { MiniView } from "@/shared/protocol";
import { PARTY_KINDS } from "@/shared/minigames";
import { ReactionBar, type Emit } from "./shared";
import { TeamPicker, needsTeam } from "./Team";
import { BreakCard } from "./Between";

// The lobby games are only ever played in the lobby: a phone fetches them while it waits there,
// and a phone that loads the page in the middle of a game never does.
const loadMiniPad = () => import("@/components/minigames/MiniPad").then((m) => ({ default: m.MiniPad }));
const MiniPad = lazy(loadMiniPad);
// The same goes for redrawing your name or face, which is only offered in the lobby.
const loadEditCard = () => import("./EditCard").then((m) => ({ default: m.EditCard }));
const EditCard = lazy(loadEditCard);

export function LobbyWait({ view, mini, emit, now }: { view: GameView; mini: MiniView | null; emit: Emit; now: () => number }) {
  useEffect(() => {
    void loadMiniPad().catch(() => {});
    void loadEditCard().catch(() => {});
  }, []);
  const left = useCountdown(view.startingAt, now);
  const isVip = view.vipId === view.me!.playerId;
  const count = view.players.filter((x) => !x.removed).length;
  const me = view.me!;
  const p = view.players.find((x) => x.id === me.playerId)!;
  const [edit, setEdit] = useState<"name" | "face" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (edit) return <Suspense fallback={null}><EditCard view={view} emit={emit} start={edit} onClose={() => setEdit(null)} /></Suspense>;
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
          <button type="button" aria-label="Change your name" className="relative aspect-[5/2] min-w-0 flex-1 rounded-xl bg-[var(--board)] p-1.5 active:scale-[0.98]" onClick={() => setEdit("name")}>
            {p.signature ? <Ink drawing={p.signature} className="h-full w-full" /> : <span className="cat-text grid h-full place-items-center truncate text-2xl">{p.name}</span>}
            <span className={badge} aria-hidden>✏️</span>
          </button>
        </div>
        <div className="mt-3 flex items-baseline justify-between gap-2 text-left text-sm">
          <span className="min-w-0 truncate">✅ You&apos;re in as <b>{p.name}</b></span>
          <span className="shrink-0 text-xs text-white/50">Tap {view.settings.avatars ? "either" : "it"} to change it</span>
        </div>
        {p.signatureHidden && (
          <div className="mt-2 rounded-lg bg-yellow-400/10 p-2 text-left text-sm text-yellow-200">
            {view.settings.familyMode ? "Your drawings show on the big screen once the host approves them." : "The host hid your drawing. Try redrawing it."}
          </div>
        )}
      </section>

      {(view.phase === "lobby" || needsTeam(view)) && <TeamPicker view={view} emit={emit} />}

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
