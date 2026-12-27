"use client";

import { useSyncExternalStore } from "react";
import { formatTime, localDay, type TimeKind } from "@/shared/viewerTime";

const never = () => () => {};

/** The browser's half of LocalTime: the server's text until the page is running, then the viewer's. */
export function ViewerTime({ iso, kind, serverText }: { iso: string; kind: TimeKind; serverText: string }) {
  const text = useSyncExternalStore(
    never,
    () => formatTime(new Date(iso), kind),
    () => serverText,
  );
  return <time dateTime={iso}>{text}</time>;
}

/** Download a game's CSV, named with the day it was played where the viewer is. */
export function CsvLink({ gameId, iso, className, children }: { gameId: string; iso: string; className?: string; children: React.ReactNode }) {
  const day = useSyncExternalStore(
    never,
    () => localDay(new Date(iso)),
    () => "",
  );
  return (
    <a href={`/api/games/${gameId}/export${day ? `?date=${day}` : ""}`} className={className}>
      {children}
    </a>
  );
}
