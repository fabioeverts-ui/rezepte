// Service Worker: macht die App installierbar und offline startbar.
// Bei Änderungen an der App die Versionsnummer erhöhen.
const CACHE = 'rezepte-v13';
const SHELL = [
  './', './index.html', './styles.css?v=13', './styles.css', './config.js', './manifest.webmanifest',
  './js/app.js?v=13', './js/app.js', './js/api.js', './js/parser.js', './js/translate.js',
  './icons/icon-192.png', './icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'no-store' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Datenbank & Bilder nie zwischenspeichern
  if (url.hostname.endsWith('supabase.co') || url.hostname.endsWith('supabase.in')) return;

  // Bibliothek (esm.sh): einmal laden, dann aus dem Cache
  if (url.hostname === 'esm.sh') {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return res;
    })));
    return;
  }

  // Eigene Dateien: immer frisch vom Server (ohne HTTP-Zwischenspeicher), offline aus dem Cache
  if (url.origin === location.origin) {
    e.respondWith(
      fetch(req, { cache: 'no-store' }).then(res => {
        const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return res;
      }).catch(() => caches.match(req, { ignoreSearch: true }).then(hit => hit || caches.match('./index.html')))
    );
  }
});
