"use client";

/** When this page's code first ran: a reload starts it again. */
let firstDrawn = 0;

/** Throws while drawing: always, or only for the first half second after the page loads. */
export function Boom({ always }: { always: boolean }) {
  if (typeof window !== "undefined") {
    firstDrawn ||= performance.now();
    if (always || performance.now() - firstDrawn < 500) throw new Error("crash check: this page breaks on purpose");
  }
  return <main className="p-6">crash check: recovered</main>;
}
