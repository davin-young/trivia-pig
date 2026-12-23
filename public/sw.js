// Lock-screen alerts for players (Web Push). Registered from the player page only when the
// player turns alerts on. It does nothing else: no caching, no offline pages.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let msg = {};
  try {
    msg = event.data ? event.data.json() : {};
  } catch {
    msg = { body: event.data ? event.data.text() : "" };
  }
  // iOS ends the subscription if a push ever arrives without a notification, so always show one.
  event.waitUntil(
    self.registration.showNotification(msg.title || "Trivia Pig", {
      body: msg.body || "",
      tag: msg.tag || "tp",
      renotify: !!msg.renotify,
      icon: "/apple-icon",
      badge: "/apple-icon",
      vibrate: [200, 100, 200],
      data: { url: typeof msg.url === "string" && msg.url.startsWith("/") ? msg.url : "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const path = (w) => new URL(w.url).pathname;
      const same = windows.find((w) => path(w) === new URL(url).pathname);
      if (same) return same.focus();
      // Reuse a player tab or the Home Screen app's start page, never a host or TV tab.
      const spare = windows.find((w) => path(w).startsWith("/play/") || path(w) === "/");
      if (spare) {
        await spare.focus();
        return spare.navigate(url);
      }
      return self.clients.openWindow(url);
    })(),
  );
});
