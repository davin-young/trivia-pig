"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { isStandalone, lastGame, rememberGame } from "@/client/pushAlerts";

/** The Home Screen app always opens at "/": take the player back into their game while it is still on. */
export function ResumeGame() {
  const router = useRouter();
  useEffect(() => {
    const code = isStandalone() ? lastGame() : null;
    if (!code) return;
    void fetch(`/api/play/${encodeURIComponent(code)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { live?: boolean } | null) => {
        if (d?.live) router.replace(`/play/${code}`);
        else if (d) rememberGame(null);
      })
      .catch(() => {});
  }, [router]);
  return null;
}
