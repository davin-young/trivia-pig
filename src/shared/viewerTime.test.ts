import { describe, expect, it } from "vitest";
import { askedDay, formatTime, localDay } from "./viewerTime";

// 8:30 pm on Saturday December 26 in Denver, already the 27th in UTC.
const evening = new Date("2026-12-27T03:30:00Z");
const now = new Date("2026-12-27T12:00:00Z");
const denver = { locale: "en-US", timeZone: "America/Denver", now };

describe("formatTime", () => {
  it("uses the viewer's day, not UTC's", () => {
    expect(formatTime(evening, "date", denver)).toBe("December 26, 2026");
    expect(formatTime(evening, "date", { ...denver, timeZone: "UTC" })).toBe("December 27, 2026");
    expect(formatTime(evening, "short", denver)).toBe("Dec 26");
    // Newer ICU data puts a narrow space before PM.
    expect(formatTime(evening, "datetime", denver).replace(/\s/g, " ")).toBe("Sat, Dec 26, 8:30 PM");
  });

  it("names the year when it is another one", () => {
    const later = { ...denver, now: new Date("2027-02-01T00:00:00Z") };
    expect(formatTime(evening, "short", later)).toBe("Dec 26, 2026");
    expect(formatTime(evening, "datetime", later)).toContain("2026");
    // New Year's Eve in Denver is still "this year" there, though UTC has moved on.
    expect(formatTime(evening, "short", { ...denver, now: new Date("2027-01-01T03:00:00Z") })).toBe("Dec 26");
  });
});

describe("the day in a file name", () => {
  it("is the viewer's", () => {
    expect(localDay(evening, "America/Denver")).toBe("2026-12-26");
    expect(localDay(evening, "UTC")).toBe("2026-12-27");
  });
  it("is taken from a request only when it is plainly a day", () => {
    expect(askedDay("2026-12-26")).toBe("2026-12-26");
    for (const bad of [null, undefined, "", "2026-12-26\"; x=", "26/12/2026", "2026-12-261", "../../etc"]) expect(askedDay(bad)).toBeNull();
  });
});
