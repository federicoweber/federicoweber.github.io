// Only this app's shell is cached, never GPS fixes or third-party road calls.
// The deployment build replaces the cache revision with a content hash.
const REVISION = "2a968dc5199ed88b";
const CACHE_PREFIX = "fwd-odometer:" + self.registration.scope + ":";
const CACHE = CACHE_PREFIX + REVISION;
const FILES = ["./", "./index.html", "./style.css", "./main.js", "./tracker.js", "./store.js", "./road.js", "./minimap.js", "./assets/fonts/FX300-Angular.ttf", "./maintenance.js", "./motion.js", "./manifest.webmanifest", "./assets/icon-192.png", "./assets/icon-512.png", "./assets/icon-maskable.png"].map(path => new URL(path, self.registration.scope).href);
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES.map(url => new Request(url, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith(CACHE_PREFIX) && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return;
  if (event.request.mode === "navigate") {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(new URL("./index.html", self.registration.scope).href)).then(response => response || fetch(event.request)));
    return;
  }
  if (!FILES.includes(url.href)) return;
  event.respondWith(caches.open(CACHE).then(cache => cache.match(event.request)).then(response => response || fetch(event.request)));
});
