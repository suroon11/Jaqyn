// Офлайн для гостя и рейнджера: оболочка приложения из кэша, API — сначала сеть.
const CACHE = 'jaqyn-v4';
// Кэшируем только публичные ответы API: личные данные табло и МЧС на устройстве не храним.
const PUBLIC_API = /^\/api\/(config|routes|ticket\/pubkey|hosts\/[^/]+)$/;
const SHELL = ['/', '/static/app.js', '/static/config.js', '/static/style.css', '/static/icon.svg', '/static/icon-192.png', '/manifest.webmanifest', '/ranger'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.pathname === '/api/stream') return;
  if (url.origin === location.origin && url.pathname.startsWith('/api/')) {
    if (!PUBLIC_API.test(url.pathname)) return;
    // сеть, при отсутствии — последний ответ из кэша (нужно для ключа проверки билетов)
    e.respondWith(fetch(req).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return r; })
      .catch(() => caches.match(req)));
    return;
  }
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/')));
    return;
  }
  e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => {
    if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return r;
  })));
});
