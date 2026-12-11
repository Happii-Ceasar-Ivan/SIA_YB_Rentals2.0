// YB Rental service worker (FR-WEB-006).
// - Page navigations: network first; when the network fails, show the cached /offline page.
// - Everything else: straight to the network. Nothing else is cached.
// - Never touches /api/ (prices, availability and personal data are always live).
// - 3D models and backgrounds (/models/) are not precached: only /offline is. The browser's own HTTP cache serves them.
const CACHE = "yb-offline-v1";
const OFFLINE_URL = "/offline";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(new Request(OFFLINE_URL, { cache: "reload" })))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(() =>
        caches.match(OFFLINE_URL).then((r) => r || Response.error()),
      ),
    );
  }
  // Other requests: not intercepted, the browser fetches them as usual.
});
