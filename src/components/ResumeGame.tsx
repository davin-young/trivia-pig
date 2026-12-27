"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { isStandalone, lastGame, rememberGame } from "@/client/pushAlerts";

/** The game this phone was playing, if it is still on. `when` is asked once, in the browser. */
function useLiveGame(when: () => boolean): string | null {
  const [live, setLive] = useState<string | null>(null);
  useEffect(() => {
    const code = when() ? lastGame() : null;
    if (!code) return;
    let here = true;
    void fetch(`/api/play/${encodeURIComponent(code)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { live?: boolean } | null) => {
        if (d?.live) {
          if (here) setLive(code);
        } else if (d) rememberGame(null);
      })
      .catch(() => {});
    return () => {
      here = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asked once, when the page opens
  }, []);
  return live;
}

/** The Home Screen app always opens at "/": take the player back into their game while it is still on. */
export function ResumeGame() {
  const router = useRouter();
  const code = useLiveGame(isStandalone);
  useEffect(() => {
    if (code) router.replace(`/play/${code}`);
  }, [code, router]);
  return null;
}

/** In a browser nobody is moved by themselves: one tap back to the game this phone was playing. */
export function BackToGame() {
  const code = useLiveGame(() => true);
  if (!code) return null;
  return (
    <Link href={`/play/${code}`} className="btn-primary mb-4 block w-full py-3 text-center text-lg">
      Back to your game · <span className="tracking-wider">{code}</span>
    </Link>
  );
}
