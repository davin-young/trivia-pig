"use client";

import { useState } from "react";
import { RematchDialog } from "./actions";

/** Rematch on the same board: asks who comes along, then goes to the new game's host controls. */
export function RematchSameButton({ gameId, className = "btn-primary" }: { gameId: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        🔁 Rematch
      </button>
      {open && <RematchDialog gameId={gameId} board={{ sameBoard: true }} onClose={() => setOpen(false)} />}
    </>
  );
}
