const CACHE = 'beanbox-assets-v1';
const assets = ['./', './index.html', './styles.css', './app.mjs', './model.mjs', './storage.mjs'];
const allowed = new Set(assets.map(path => new URL(path, self.registration.scope).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(assets)));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith('beanbox-assets-') && key !== CACHE).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  url.search = '';
  if (!allowed.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (event.request.mode === 'navigate') {
      const cached = await cache.match('./index.html');
      if (cached) return cached;
    }
    const cached = await cache.match(url.href);
    return cached || fetch(event.request);
  })());
});
