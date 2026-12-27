import { formatTime, type TimeKind } from "@/shared/viewerTime";
import { ViewerTime } from "./ViewerTime";

/**
 * A date or time in the viewer's own zone and language. The server only knows its own clock
 * (UTC in Docker, where an evening game already has tomorrow's date), so it sends its version
 * first and the browser replaces it. Use it from server components.
 */
export function LocalTime({ at, kind = "datetime" }: { at: Date; kind?: TimeKind }) {
  return <ViewerTime iso={at.toISOString()} kind={kind} serverText={formatTime(at, kind, { locale: "en-US" })} />;
}
