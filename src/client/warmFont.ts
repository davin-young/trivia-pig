"use client";

import { useEffect } from "react";

/**
 * The clue lettering (Lora) is not fetched with every page: a phone needs it only once an
 * answer is shown, and it is 21 KB that would otherwise come ahead of the page's own code.
 * A screen that will show clues asks for it here, so it is there before the first one. A page
 * that never asks still gets it, the moment it first draws text in that face.
 *
 * `afterMs` puts the fetch off: on a phone the page should be working first.
 */
export function useClueFont(afterMs = 0) {
  useEffect(() => {
    const warm = () => {
      try {
        const family = getComputedStyle(document.documentElement).getPropertyValue("--font-lora").trim();
        if (family && typeof document.fonts?.load === "function") void document.fonts.load(`700 1em ${family}`, "A").catch(() => {});
      } catch {
        // No lettering yet is not worth breaking a page over: the browser fetches it when it is used.
      }
    };
    if (afterMs <= 0) return warm();
    const t = setTimeout(warm, afterMs);
    return () => clearTimeout(t);
  }, [afterMs]);
}
