// Offline support: the app shell and the question base are precached; question images are cached on first view
// (or all at once from Settings). Bump SHELL_VERSION when shell files change.
const SHELL_VERSION = 'shell-v4';
const IMAGES = 'pdrtests-images';
const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/app.js',
  'js/ai.js',
  'js/data.js',
  'js/store.js',
  'js/icons.js',
  'data/version.json',
  'fonts/Onest-Medium.ttf',
  'fonts/Onest-SemiBold.ttf',
  'fonts/Onest-Bold.ttf',
  'fonts/Unbounded-SemiBold.ttf',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_VERSION);
    await cache.addAll(SHELL);
    const { version } = await (await fetch('data/version.json', { cache: 'no-cache' })).json();
    await cache.addAll([`data/base.json?v=${version}`, `data/pdr.json?v=${version}`]);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key !== SHELL_VERSION && key !== IMAGES) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;

  // Road sign pictures from Wikimedia Commons: cache first, so the rules work offline once a picture was seen.
  if (url.hostname === 'upload.wikimedia.org') {
    event.respondWith((async () => {
      const cache = await caches.open(IMAGES);
      const hit = await cache.match(event.request, { ignoreVary: true });
      if (hit) return hit;
      const res = await fetch(event.request);
      if (res.ok) cache.put(event.request, res.clone());
      return res;
    })());
    return;
  }
  if (url.origin !== location.origin) return;

  // Images: cache first, stored on first use.
  if (url.pathname.includes('/img/q/')) {
    event.respondWith((async () => {
      const cache = await caches.open(IMAGES);
      const hit = await cache.match(event.request);
      if (hit) return hit;
      const res = await fetch(event.request);
      if (res.ok) cache.put(event.request, res.clone());
      return res;
    })());
    return;
  }

  // Version file and pages: network first so updates arrive; cache when offline.
  if (url.pathname.endsWith('/data/version.json') || event.request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_VERSION);
      try {
        const res = await fetch(event.request, { cache: 'no-cache' });
        if (res.ok) cache.put(event.request, res.clone());
        return res;
      } catch {
        return (await cache.match(event.request, { ignoreSearch: true })) || (await cache.match('./'));
      }
    })());
    return;
  }

  // Everything else (shell, base.json?v=…): cache first, then network (and remember it). Shell files are refreshed
  // in the background, so a new version shows up on the next launch.
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_VERSION);
    const hit = await cache.match(event.request);
    if (hit) {
      if (!/\/data\/(base|pdr)\.json$/.test(url.pathname)) {
        event.waitUntil(fetch(event.request, { cache: 'no-cache' })
          .then(res => (res.ok ? cache.put(event.request, res) : undefined))
          .catch(() => {}));
      }
      return hit;
    }
    try {
      const res = await fetch(event.request);
      if (res.ok) cache.put(event.request, res.clone());
      return res;
    } catch {
      const data = /\/data\/(base|pdr)\.json$/.exec(url.pathname);
      if (data) {
        const keys = await cache.keys();
        const any = keys.find(k => k.url.includes(`/data/${data[1]}.json`));
        if (any) return cache.match(any);
      }
      throw new Error('offline');
    }
  })());
});
