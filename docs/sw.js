const CACHE = 'beanbox-assets-v4';
const assets = ['./', './index.html', './styles.css', './app.mjs', './model.mjs', './storage.mjs', './trial-model.mjs'];
const allowed = new Set(assets.map(path => new URL(path, self.registration.scope).href));
const optional = new Set(['./ocr.mjs', ...[
  'tesseract.esm.min.js', 'worker.min.js', 'tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'eng.traineddata.gz'
].map(path => './vendor/tesseract/' + path)].map(path => new URL(path, self.registration.scope).href));

self.addEventListener('install', event => {
  const freshAssets = [...allowed].map(url => new Request(url, { cache: 'reload' }));
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(freshAssets)).then(() => self.skipWaiting()));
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
  if (!allowed.has(url.href) && !optional.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (event.request.mode === 'navigate') {
      const cached = await cache.match('./index.html');
      if (cached) return cached;
    }
    const cached = await cache.match(url.href);
    if (cached) return cached;
    const response = await fetch(event.request);
    if (response.ok && optional.has(url.href)) await cache.put(url.href, response.clone()).catch(() => {});
    return response;
  })());
});
