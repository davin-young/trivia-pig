/** Dates and times as the person reading the page writes them. Pure, so the zone can be tested. */

export type TimeKind = "date" | "datetime" | "short";

/**
 * "datetime": Sat, Dec 26, 9:34 PM (the year only when it is not this one)
 * "date":     December 26, 2026
 * "short":    Dec 26 (the year only when it is not this one)
 */
export function formatTime(at: Date, kind: TimeKind, opts: { locale?: string; timeZone?: string; now?: Date } = {}): string {
  const { locale, timeZone, now = new Date() } = opts;
  if (kind === "date") return at.toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric", timeZone });
  const year = (d: Date) => d.toLocaleDateString("en-US", { year: "numeric", timeZone });
  const withYear = year(at) === year(now) ? {} : ({ year: "numeric" } as const);
  if (kind === "short") return at.toLocaleDateString(locale, { month: "short", day: "numeric", ...withYear, timeZone });
  return at.toLocaleString(locale, { weekday: "short", month: "short", day: "numeric", ...withYear, hour: "numeric", minute: "2-digit", timeZone });
}

/** The calendar day where the viewer is, as YYYY-MM-DD (for file names). */
export function localDay(at: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** A day sent by a browser for a file name, or null when it is not one. */
export function askedDay(value: string | null | undefined): string | null {
  return value && /^\d{4}-\d\d-\d\d$/.test(value) ? value : null;
}
