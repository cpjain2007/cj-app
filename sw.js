// Uses the network when available, so updates appear at once, and the saved copy when offline.
// Add new files to FILES so they also work offline.
const CACHE = "cj-app";
const FILES = ["./", "style.css", "app.js", "black-scholes.js", "chart.js", "dom.js", "manifest.webmanifest",
  "barrier-lab/lab.js", "barrier-lab/lab.css", "barrier-lab/plot.js", "barrier-lab/worker.js", "barrier-lab/engine.js", "barrier-lab/analysis.js",
  "barrier-lab/ui.js", "barrier-lab/knockin.js", "barrier-lab/ki-page.js",
  "tasks.js", "firebase-config.js", "vendor/firebase-app.js", "vendor/firebase-auth.js", "vendor/firebase-firestore.js",
  "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
});
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const response = await fetch(request);
        if (response.ok && !new URL(request.url).search) event.waitUntil(cache.put(request, response.clone()));
        return response;
      } catch (error) {
        const saved = await cache.match(request, { ignoreSearch: true });
        if (saved) return saved;
        throw error;
      }
    })()
  );
});
