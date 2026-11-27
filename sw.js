// Einfaldur service worker: geymir appið sjálft svo það opnist hratt og hægt sé að setja það á heimaskjá.
// Sækir alltaf nýjustu útgáfu af netinu (framhjá geymslu vafrans) og notar geymda afritið bara án nets.
const CACHE = 'hverfishringur-v34';
const FILES = ['./', 'index.html', 'geo.js', 'services.js', 'app.js', 'manifest.webmanifest', 'icon.svg', 'asni.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // kort og leiðaþjónusta fara alltaf á netið
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
