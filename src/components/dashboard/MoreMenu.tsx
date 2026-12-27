"use client";

import { useEffect, useRef } from "react";

/** "More": the buttons a card needs less often. Opens over the page; closes on a click elsewhere or Escape. */
export function MoreMenu({ label, children }: { label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const menu = ref.current;
      if (!menu?.open) return;
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        menu.querySelector("summary")?.focus();
      } else if (menu.contains(e.target as Node)) return;
      menu.open = false;
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    // On the last card the menu can hang below the edge of the screen: bring it into view.
    <details ref={ref} onToggle={(e) => e.currentTarget.open && e.currentTarget.lastElementChild?.scrollIntoView({ block: "nearest" })}>
      <summary className="btn-ghost cursor-pointer list-none !px-3 !py-1.5 text-sm max-sm:min-h-11 [&::-webkit-details-marker]:hidden" aria-label={label}>
        More
      </summary>
      {/* Hangs from the row of buttons, not from this one, so it stays on the screen wherever the button wraps to. */}
      <div className="absolute right-0 top-full z-20 mt-1 mb-2 flex scroll-mb-3 w-44 max-w-full flex-col gap-1 rounded-xl border border-line bg-panel-2 p-1.5 shadow-xl shadow-black/40 [&>*]:min-h-11 [&>*]:w-full [&>*]:!justify-start [&>*]:!border-0">
        {children}
      </div>
    </details>
  );
}
