// Canopy web build service worker.
// The game always loads from the network as normal. Only when the network can't be reached
// does this step in, showing offline.html ("No Wi-Fi") instead of the browser's error page.
const CACHE = 'canopy-offline-v2';
const OFFLINE_FILES = ['offline.html', 'icon-512.png', 'three/build/three.module.js', 'three/build/three.core.js', 'engine/ui/PixelFont.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(OFFLINE_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('canopy-offline-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const offlineUrls = new Set(OFFLINE_FILES.map((f) => new URL(f, self.registration.scope).href));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match(new URL('offline.html', self.registration.scope).href)));
  } else if (offlineUrls.has(req.url.split('?')[0])) {
    event.respondWith(fetch(req).catch(() => caches.match(req.url.split('?')[0])));
  }
});
