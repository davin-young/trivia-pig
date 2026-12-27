"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { call } from "./actions";

/** End several games at once: the forgotten ones on the dashboard. */
export function EndAllButton({ gameIds }: { gameIds: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(0);
  return (
    <>
      <button
        type="button"
        className="btn-ghost !px-3 !py-1.5 text-sm max-sm:min-h-11"
        disabled={busy}
        onClick={async () => {
          if (!confirm(`End ${gameIds.length === 1 ? "this older game" : `these ${gameIds.length} older games`}?`)) return;
          setBusy(true);
          let missed = 0;
          for (const id of gameIds) {
            const r = await call(`/api/games/${id}/end`, "POST").catch(() => null);
            if (!r?.ok) missed++;
          }
          setBusy(false);
          setFailed(missed);
          router.refresh();
        }}
      >
        {busy ? "Ending…" : "End all"}
      </button>
      {failed > 0 && <span className="text-sm text-red-300">{failed} could not be ended. Try again.</span>}
    </>
  );
}
