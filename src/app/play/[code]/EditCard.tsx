"use client";

// Correcting your typed name, and redrawing your name or face, in the lobby. Fetched apart from the page (see Lobby.tsx).

import { useState } from "react";
import { DrawingPad } from "@/components/DrawingPad";
import type { GameView } from "@/engine/views";
import { AVATAR_CANVAS, NAME_CANVAS, isEmptyDrawing, type Drawing } from "@/shared/strokes";
import { saveProfile, wantsRemembering } from "@/client/playerProfile";
import type { Emit } from "./shared";

/** Change your name or redraw your face while waiting in the lobby. */
export function EditCard({ view, emit, start, onClose }: { view: GameView; emit: Emit; start: "name" | "face"; onClose: () => void }) {
  const p = view.players.find((x) => x.id === view.me!.playerId)!;
  const faces = view.settings.avatars;
  const [tab, setTab] = useState<"name" | "face">(faces ? start : "name");
  const [sig, setSig] = useState<Drawing | null>(p.signature);
  const [face, setFace] = useState<Drawing | null>(p.avatar ?? null);
  // Only what was changed is sent: a drawing the host has yet to approve does not even show here,
  // and correcting a typo must not wipe it or send it back for approval.
  const [redrawn, setRedrawn] = useState({ sig: false, face: false });
  const [name, setName] = useState(p.name);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const clean = (d: Drawing | null) => (d && !isEmptyDrawing(d) ? d : null);
  async function save() {
    const typed = name.trim();
    if (!typed) return setMsg("Enter a name of 1 to 24 characters.");
    const drawings = { ...(redrawn.sig ? { signature: clean(sig) } : {}), ...(redrawn.face ? { avatar: clean(face) } : {}) };
    if (typed === p.name && !redrawn.sig && !redrawn.face) return onClose();
    setBusy(true);
    const r = await emit("player:signature", { ...drawings, ...(typed !== p.name ? { name: typed } : {}) });
    setBusy(false);
    if (!r.ok) return setMsg(r.error);
    // Keep the saved player card in step, when this device remembers one.
    if (wantsRemembering()) void saveProfile({ name: typed, ...drawings });
    onClose();
  }
  return (
    <form
      className="mx-auto flex w-full max-w-md flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void save();
      }}
    >
      <h2 className="text-lg font-semibold">Change how you look</h2>
      <label className="flex flex-col gap-1">
        <span className="text-sm text-white/70">Your name</span>
        <input className="input text-lg" value={name} maxLength={24} enterKeyHint="done" autoComplete="nickname" onChange={(e) => setName(e.target.value)} />
      </label>
      {faces && (
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-white/5 p-1" role="tablist">
          {(["name", "face"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={`rounded-lg py-2.5 font-semibold ${tab === t ? "bg-gold text-black" : "text-white/70"}`} onClick={() => setTab(t)}>
              {t === "name" ? "✍️ Signature" : "🎨 Face"}
            </button>
          ))}
        </div>
      )}
      {tab === "name" ? (
        <DrawingPad key="name" width={NAME_CANVAS.w} height={NAME_CANVAS.h} multiColor={view.settings.multiColor} initial={sig} onChange={(d) => (setSig(d), setRedrawn((x) => ({ ...x, sig: true })))} placeholder="Draw your name here" />
      ) : (
        <div className="mx-auto w-full max-w-[18rem] [@media(orientation:landscape)_and_(max-height:500px)]:max-w-none">
          <DrawingPad key="face" width={AVATAR_CANVAS.w} height={AVATAR_CANVAS.h} multiColor={view.settings.multiColor} initial={face} onChange={(d) => (setFace(d), setRedrawn((x) => ({ ...x, face: true })))} placeholder="A face, a pig, anything" />
        </div>
      )}
      {view.settings.familyMode && <p className="text-xs text-white/50">Family mode is on: the host approves drawings before they appear on the big screen.</p>}
      {msg && <div className="rounded-lg bg-red-600/20 p-3 text-red-300" role="alert">{msg}</div>}
      <div className="flex gap-2">
        <button type="button" className="btn-ghost flex-1 py-3" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="submit" className="btn-primary flex-1 py-3" disabled={busy || !name.trim()}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}
