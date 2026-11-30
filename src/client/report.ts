type Data = Record<string, string | number | boolean | null | undefined>;

let sent = 0;

/**
 * Tell the server's event log about trouble on this device (see /api/client-log). Best effort:
 * it never throws, never waits, and stops after a few dozen reports per page.
 */
export function report(kind: string, data: Data = {}) {
  if (typeof window === "undefined" || sent >= 40) return;
  sent++;
  try {
    const body = JSON.stringify({ kind, path: location.pathname, data: { ...data, visible: document.visibilityState === "visible", online: navigator.onLine } });
    const queued = typeof navigator.sendBeacon === "function" && navigator.sendBeacon("/api/client-log", new Blob([body], { type: "application/json" }));
    if (!queued) void fetch("/api/client-log", { method: "POST", body, headers: { "content-type": "application/json" }, keepalive: true }).catch(() => {});
  } catch {}
}
