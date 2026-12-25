"use client";

// Redrawing your name or face in the lobby. Fetched apart from the page (see Lobby.tsx).

import { useState } from "react";
import { DrawingPad } from "@/components/DrawingPad";
import type { GameView } from "@/engine/views";
import { AVATAR_CANVAS, NAME_CANVAS, isEmptyDrawing, type Drawing } from "@/shared/strokes";
import { saveProfile, wantsRemembering } from "@/client/playerProfile";
import type { Emit } from "./shared";

/** Redraw your name or your face while waiting in the lobby. */
export function EditCard({ view, emit, start, onClose }: { view: GameView; emit: Emit; start: "name" | "face"; onClose: () => void }) {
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
