// Offline cache for the SX4 OBD tablet app.
// App files: served from the cache at once (no waiting on a weak mobile signal in the car), refreshed
// in the background; a new version (new cache name) takes over on the next start. Other sites (the
// daily price file): network first, cache as fallback.
const CACHE = "sx4-obd-ae5711da67";
const SHELL = ["./", "index.html", "app.css", "rules.js", "app.js", "local.js", "obd-tables.json", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon.svg"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const sameOrigin = new URL(e.request.url).origin === self.location.origin;
  const refresh = fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; });
  if (sameOrigin) {
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || refresh));
    e.waitUntil(refresh.catch(() => {}));
  } else {
    e.respondWith(refresh.catch(() => caches.match(e.request)));
  }
});
