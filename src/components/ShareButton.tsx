"use client";

import { useState } from "react";

/**
 * Share a link: the phone's share sheet where there is one, otherwise copy it. Without `url`
 * it is the current page; a path on this site is fine too.
 */
export function ShareButton({ title, text, className = "btn-ghost", url, label = "🔗 Share these results" }: { title: string; text: string; className?: string; url?: string; label?: string }) {
  const [done, setDone] = useState<string | null>(null);
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        const link = url ? new URL(url, window.location.href).href : window.location.href;
        try {
          if (navigator.share) {
            await navigator.share({ title, text, url: link });
            return;
          }
          await navigator.clipboard.writeText(link);
          setDone("Link copied");
        } catch (e) {
          // The person closed the share sheet: nothing to report.
          if ((e as Error)?.name !== "AbortError") setDone(url ? "Couldn't share this link" : "Couldn't share. Copy the address from the bar above.");
        }
        setTimeout(() => setDone(null), 2500);
      }}
    >
      {done ?? label}
    </button>
  );
}
