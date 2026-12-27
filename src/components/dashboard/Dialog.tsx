"use client";

import { useEffect, useRef } from "react";

/**
 * The dashboard's window over the page. The browser's own <dialog>, so Escape closes it and the
 * keyboard stays inside. The element marked `data-main` gets the focus, so Enter does the usual thing.
 */
export function Dialog({
  label,
  onClose,
  locked = false,
  keepOnOutsideClick = false,
  className = "max-w-md",
  children,
}: {
  label: string;
  onClose: () => void;
  /** Something is being made: it cannot be closed now. */
  locked?: boolean;
  /** A slip beside it must not put away what has been typed. */
  keepOnOutsideClick?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  /** Where the press began: selecting text and letting go outside is not a click outside. */
  const pressedOutside = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!el.open) el.showModal();
    el.querySelector<HTMLElement>("[data-main]")?.focus({ preventScroll: true });
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      className={`card m-auto max-h-[92dvh] w-[calc(100%-2rem)] overflow-y-auto text-white backdrop:bg-black/60 ${className}`}
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) onClose();
      }}
      onPointerDown={(e) => (pressedOutside.current = outside(e))}
      onClick={(e) => {
        if (pressedOutside.current && outside(e) && !locked && !keepOnOutsideClick) onClose();
      }}
    >
      {children}
    </dialog>
  );
}

/** On the backdrop: it belongs to the dialog element itself, so its own edges tell them apart. */
function outside(e: React.MouseEvent<HTMLDialogElement>): boolean {
  if (e.target !== e.currentTarget) return false;
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}
