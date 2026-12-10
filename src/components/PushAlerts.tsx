"use client";

import { useEffect, useRef, useState } from "react";
import { APP_NAME } from "@/shared/app";
import { rememberGame, turnOff, turnOn, usePushAlerts, type PushStatus } from "@/client/pushAlerts";
import type { useGame } from "@/client/useGame";

type Emit = ReturnType<typeof useGame>["emit"];

/**
 * "🔔 Lock-screen alerts" on the player's phone. variant "bar": a row for the lobby.
 * variant "bell": a small button for the header that opens the same panel.
 */
export function PushAlerts({ emit, online, variant }: { emit: Emit; online: boolean; variant: "bar" | "bell" }) {
  const { status, message } = usePushAlerts(emit, online);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);

  if (status === "checking" || status === "off") return null;
  if (variant === "bar") {
    if (status === "on") {
      return (
        <div className="flex items-center justify-center gap-2 bg-white/5 py-1.5 text-sm text-white/70">
          🔔 Lock-screen alerts on
          <button type="button" className="underline" onClick={() => void turnOff(emit)}>Turn off</button>
        </div>
      );
    }
    return (
      <div className="border-b border-white/10 bg-white/5 px-4 py-2 text-sm">
        <Panel status={status} message={message} emit={emit} />
      </div>
    );
  }
  if (status === "unsupported") return null;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label="Lock-screen alerts"
        aria-expanded={open}
        className={`grid h-8 w-8 place-items-center rounded-full text-lg ${status === "on" ? "bg-green-500/20" : "bg-white/10"}`}
        onClick={() => setOpen((o) => !o)}
      >
        {status === "denied" ? "🔕" : "🔔"}
      </button>
      {open && (
        <div className="absolute right-0 top-10 z-50 w-72 rounded-xl border border-white/15 bg-[var(--board-deep)] p-3 text-left text-sm shadow-xl">
          <Panel status={status} message={message} emit={emit} />
        </div>
      )}
    </div>
  );
}

function Panel({ status, message, emit }: { status: PushStatus; message: string | null; emit: Emit }) {
  const [busy, setBusy] = useState(false);
  const on = async () => {
    setBusy(true);
    await turnOn(emit);
    setBusy(false);
  };
  switch (status) {
    case "unsupported":
      return <p className="text-white/60">🔔 Lock-screen alerts aren&apos;t available in this browser.</p>;
    case "install":
      return (
        <p>
          🔔 <b>Lock-screen alerts</b>: tap Share → <b>Add to Home Screen</b>, then open {APP_NAME} from there.
        </p>
      );
    case "denied":
      return <p>🔕 Notifications are blocked for {APP_NAME}. Allow them in your phone&apos;s settings to get lock-screen alerts.</p>;
    case "on":
      return (
        <div className="flex items-center justify-between gap-2">
          <span>🔔 Alerts on</span>
          <button type="button" className="underline text-white/70" onClick={() => void turnOff(emit)}>Turn off</button>
        </div>
      );
    default:
      return (
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <b>🔔 Lock-screen alerts</b>
            <div className="text-xs text-white/60">{status === "error" && message ? message : "A buzz when buzzers open while your phone is locked."}</div>
          </div>
          <button type="button" className="btn-primary shrink-0 px-3 py-1.5 text-sm" disabled={busy} onClick={() => void on()}>
            {status === "error" ? "Try again" : "Turn on"}
          </button>
        </div>
      );
  }
}

/** Remember the game this phone is playing, for the Home Screen app (see ResumeGame). */
export function useRememberGame(code: string, phase: string | null) {
  useEffect(() => {
    if (phase) rememberGame(phase === "finished" ? null : code);
  }, [code, phase]);
}
