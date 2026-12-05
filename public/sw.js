// SQuaD RooM service worker: makes the site installable (PWA), keeps static files for fast / offline start, and shows push notifications.
// It never touches /api, /socket.io, /avatar or any page content of a logged-in user (only a generic offline page is cached).
const VERSION = 'v1';
const CACHE = 'squad-static-' + VERSION;
const PRECACHE = ['/offline.html', '/js/offline.js', '/icons/icon-192.png', '/favicon.svg'];
const MAX_ENTRIES = 150;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('squad-static-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_ENTRIES; i++) await cache.delete(keys[i]);
}
async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) { cache.put(req, res.clone()); trim(cache); }
  return res;
}
async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) { cache.put(req, res.clone()); trim(cache); }
    return res;
  } catch (e) {
    const hit = await cache.match(req);
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const p = url.pathname;
  if (p.startsWith('/api/') || p.startsWith('/socket.io/') || p.startsWith('/avatar/') || p === '/sw.js') return;

  if (req.mode === 'navigate') { // pages: always from the network; when offline show the small offline page
    e.respondWith(fetch(req).catch(async () => (await caches.match('/offline.html')) || Response.error()));
    return;
  }
  // files with ?v=<build> never change under the same URL, fonts / icons almost never
  if (url.searchParams.has('v') || p.startsWith('/fonts/') || p.startsWith('/icons/')) { e.respondWith(cacheFirst(req)); return; }
  if (/\.(?:js|css|png|svg|ico|webmanifest|wav)$/.test(p)) e.respondWith(networkFirst(req));
});

// ---- push
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.some((c) => c.visibilityState === 'visible' && c.focused)) return; // the site is open in front of the user: it shows its own pop-up
    await self.registration.showNotification(d.title || 'SQuaD RooM', {
      body: d.body || '', icon: d.icon || '/icons/icon-192.png', badge: d.badge || '/icons/badge.png',
      tag: d.tag || undefined, renotify: !!d.tag, dir: 'rtl', lang: 'fa', data: { url: d.url || '/app' },
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/app';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find((c) => new URL(c.url).origin === location.origin);
    if (w) { await w.focus(); w.postMessage({ type: 'navigate', url }); return; } // the single-page app moves there without reloading (voice stays connected)
    await self.clients.openWindow(url);
  })());
});
