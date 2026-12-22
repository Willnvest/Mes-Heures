// Mise à jour automatique : la page est toujours rechargée depuis Internet quand c'est possible,
// la copie en cache ne sert que hors connexion.
const CACHE = 'mes-heures-v27';
const CORE = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png',
  './vendor/supabase.js', './vendor/xlsx.full.min.js', './vendor/jspdf.umd.min.js', './vendor/jspdf.plugin.autotable.min.js',
  './vendor/manrope-latin.woff2'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(CORE.map((u) => c.add(u)))).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // Le centre d'administration et les échanges avec le serveur (comptes, données, configuration) ne passent jamais par le cache.
  if (url.pathname.includes('/admin/') || url.hostname.endsWith('.supabase.co')) return;
  e.respondWith(fetch(e.request, { cache: 'no-store' }).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.open(CACHE).then((c) => c.match(e.request, { ignoreSearch: true })).then((r) => r || caches.match(e.request, { ignoreSearch: true })).then((r) => r || (e.request.mode === 'navigate' ? caches.match('./index.html') : Response.error()))));
});
