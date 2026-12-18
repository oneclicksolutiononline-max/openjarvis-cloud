const CACHE = 'jarvis-shell-v5';
const ASSETS = ['/', '/style.css', '/app.js', '/orb.js', '/voice.js', '/pcm-worklet.js', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png', '/classic.html', '/classic.js', '/classic.css'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).catch(() => {}).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('jarvis-shell-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
// Network first so updates arrive immediately; the cached shell is only an offline fallback.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (!ASSETS.includes(url.pathname)) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok && !r.redirected) { const clone = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, clone)).catch(() => {}); } return r; }).catch(() => caches.match(e.request)));
});
