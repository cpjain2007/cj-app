// Uses the network when available, so updates appear at once, and the saved copy when offline.
// Add new files to FILES so they also work offline.
const CACHE = "cj-app";
const FILES = ["./", "style.css", "app.js", "black-scholes.js", "chart.js", "dom.js", "manifest.webmanifest",
  "lab/lab.js", "lab/lab.css", "lab/plot.js", "lab/worker.js", "lab/engine.js", "lab/analysis.js",
  "lab/ui.js", "lab/knockin.js", "lab/ki-page.js",
  "tasks.js", "firebase-config.js", "vendor/firebase-app.js", "vendor/firebase-auth.js", "vendor/firebase-firestore.js",
  "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  // "reload" skips the browser's own cache, which may still hold files from before an update.
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" })))));
});
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        // "no-cache" asks the server whether the file changed, so old and new files are never mixed.
        const response = await fetch(request.url, { cache: "no-cache" });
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
