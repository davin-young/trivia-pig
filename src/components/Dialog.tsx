"use client";

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";

/**
 * One dialog that behaves like a dialog. The browser's own <dialog> keeps the keyboard inside
 * it, closes on Escape and gives the focus back to the button that opened it. On a phone the
 * Back gesture closes it too, instead of leaving the page.
 *
 * Put `data-autofocus` on the button Enter should press.
 */
export function Dialog({ label, onClose, className = "", children }: { label: string; onClose: () => void; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const leave = enter({ el, close: () => close.current() });
    return () => {
      leave();
      el.close(); // before it leaves the page: this is what puts the focus back
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      className={`max-h-none max-w-none text-[var(--ink)] backdrop:bg-black/60 ${className}`}
      onCancel={(e) => {
        // Escape. The page decides what is open, so it is the page that takes the dialog away.
        e.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      {children}
    </dialog>
  );
}

// ------------------------------------------------------------ the open dialogs

interface Open {
  el: HTMLDialogElement;
  close: () => void;
}
let open: readonly Open[] = [];
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

/**
 * While a dialog is open there is one more entry in the page's history, so "Back" closes the
 * dialog. It is marked with a number of this page load: an entry left from before a reload is
 * not ours to go back over (that would load the page again).
 */
const MARK = "tpDialog";
const PAGE = Math.random();
const marked = () => (history.state as Record<string, unknown> | null)?.[MARK] === PAGE;
// Next keeps its own state on the entry: it is copied along, so its router stays in step.
const mark = () => history.pushState({ ...(history.state as object | null), [MARK]: PAGE }, "");
/** We are taking our own entry off: the "Back" that follows is not the person's. */
let leaving = false;
let listening = false;

function onBack() {
  if (leaving) {
    leaving = false;
    if (open.length && !marked()) mark(); // another dialog opened meanwhile
  } else if (!marked()) open.at(-1)?.close();
}

function enter(d: Open): () => void {
  if (!listening) window.addEventListener("popstate", onBack);
  listening = true;
  open = [...open, d];
  if (!marked()) mark();
  changed();
  return () => {
    open = open.filter((x) => x !== d);
    changed();
    // Closed some other way than Back: take our entry off again. A moment later, in case one
    // dialog is making way for another, or the page itself is being left.
    setTimeout(() => {
      if (open.length || leaving || !marked()) return;
      leaving = true;
      history.back();
    }, 0);
  };
}

/** The dialog in front, for things that must show above it (an open <dialog> covers everything outside it). */
export function useTopDialog(): HTMLDialogElement | null {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => open.at(-1)?.el ?? null,
    () => null,
  );
}
