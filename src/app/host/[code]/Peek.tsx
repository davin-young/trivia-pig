"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useHost } from "./HostClient";

/** Where this device's "hide answers" choice is kept. Per device: a co-host's laptop may not need it. */
const PRIVACY_KEY = "tp:host-privacy";

export function usePrivacyMode(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(PRIVACY_KEY) === "1";
    } catch {
      return false;
    }
  });
  const set = (v: boolean) => {
    setOn(v);
    try {
      localStorage.setItem(PRIVACY_KEY, v ? "1" : "0");
    } catch {}
  };
  return [on, set];
}

/**
 * Something players must not see over the host's shoulder. In privacy mode it stays off the
 * screen until the host presses and holds, and goes away on release. `open` shows it anyway
 * (it is already on the big screen).
 */
export function Peek({ children, open = false, label = "answer", className = "" }: { children: ReactNode; open?: boolean; label?: string; className?: string }) {
  const { privacy } = useHost();
  const [held, setHeld] = useState(false);

  // Let go for any reason the box itself would not hear about: another app, a locked screen, a lost window.
  useEffect(() => {
    if (!held) return;
    const release = () => setHeld(false);
    const events = ["pointerup", "pointercancel", "blur"] as const;
    for (const e of events) window.addEventListener(e, release);
    document.addEventListener("visibilitychange", release);
    return () => {
      for (const e of events) window.removeEventListener(e, release);
      document.removeEventListener("visibilitychange", release);
    };
  }, [held]);

  if (!privacy || open) return <>{children}</>;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Hold to peek at the ${label}`}
      className={`cursor-pointer touch-none select-none rounded-lg [-webkit-touch-callout:none] ${className}`}
      onPointerDown={(e) => e.button === 0 && setHeld(true)}
      onKeyDown={(e) => e.key === "Enter" && setHeld(true)}
      onKeyUp={(e) => e.key === "Enter" && setHeld(false)}
      onBlur={() => setHeld(false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {held ? (
        <div className="pointer-events-none">{children}</div>
      ) : (
        // The same size every time, so it says nothing about how long the answer is.
        // Neither version takes the touch itself: removing a touched element can lose its release.
        <div className="pointer-events-none grid min-h-[70px] place-items-center rounded-lg border border-dashed border-white/25 bg-black/30 px-3 text-center text-sm text-white/60">🙈 Hold to peek at the {label}</div>
      )}
    </div>
  );
}
