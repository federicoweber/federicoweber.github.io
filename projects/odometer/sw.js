// Static app shell only. Do not cache road data or GPS coordinates.
const REVISION = "11348213071b8de6";
const CACHE_PREFIX = "fwd-odometer:" + self.registration.scope + ":";
const CACHE = CACHE_PREFIX + REVISION;
const versioned = path => new URL(path + (REVISION === "dev-v1" ? "" : "?v=" + REVISION), self.registration.scope).href;
const SHELL = new URL("./index.html", self.registration.scope).href;
const FILES = [SHELL, ...["./style.css","./main.js","./tracker.js","./store.js","./road.js","./minimap.js","./maintenance.js","./motion.js","./viewport.js","./assets/fonts/FX300-Angular.ttf"].map(versioned),
  ...["./manifest.webmanifest","./assets/icon-192.png","./assets/icon-512.png","./assets/icon-maskable.png"].map(path => new URL(path,self.registration.scope).href)];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES.map(url => new Request(url,{cache:"reload"})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate",event => {
  event.waitUntil((async () => {
    // Retain one preceding shell so an in-flight older page can load its assets.
    const old = (await caches.keys()).filter(k => k.startsWith(CACHE_PREFIX) && k !== CACHE);
    for (const key of old.slice(0,-1)) await caches.delete(key);
    await self.clients.claim();
  })());
});
async function navigate(request) {
  // Online navigations always check the network. The versioned shell and assets
  // remain available offline, and a slow connection does not block the dashboard.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(request,{cache:"no-store",signal:controller.signal});
    if (response.ok) return response;
  } catch {} finally {clearTimeout(timeout);}
  return (await caches.open(CACHE)).match(SHELL).then(response => response || fetch(request));
}
self.addEventListener("fetch",event => {
  const url = new URL(event.request.url);
  if(event.request.method !== "GET" || url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope))return;
  if(event.request.mode === "navigate"){event.respondWith(navigate(event.request));return;}
  if(FILES.includes(url.href)){
    event.respondWith(caches.open(CACHE).then(cache => cache.match(event.request)).then(response => response || fetch(event.request)));
  } else if(url.searchParams.has("v") && /\.(?:js|css|ttf)$/.test(url.pathname)){
    // Allow assets from a network-delivered newer shell before its worker activates.
    event.respondWith(caches.match(event.request).then(response => response || fetch(event.request,{cache:"no-store"})));
  }
});

self.addEventListener("notificationclick", event => {
  if (!event.notification.tag?.startsWith("fwd-maintenance:")) return;
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({type:"window",includeUncontrolled:true});
    const existing = windows.find(client => client.url.startsWith(self.registration.scope));
    if (existing) return existing.focus();
    return self.clients.openWindow(self.registration.scope);
  })());
});
