// Lets the installed app open without a network connection.
// The page itself is network-first (so updates show up at once), with the last copy as a fallback.
// Libraries and fonts from CDNs are versioned, so they're served from the cache once fetched.
// Nothing sent to Supabase (POST requests: employee data, photos) is ever cached.
const CACHE = "ramadan-season-v3";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon.png"];
const CDN = ["cdn.jsdelivr.net", "fonts.googleapis.com", "fonts.gstatic.com"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // version.json always comes straight from the site (never from the saved copy): the app compares it with its own version.
  if (url.origin === location.origin && url.pathname.endsWith("/version.json")) return;
  if (url.origin === location.origin) {
    // Network first: fresh page when online, saved page when offline.
    // "no-cache": always ask the site whether the page changed, so a new version shows at once (not after the 10-minute cache).
    e.respondWith(fetch(req.url, { cache: "no-cache", credentials: "same-origin" }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match("./index.html"))));
  } else if (CDN.includes(url.hostname)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok || res.type === "opaque") { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
  }
});
