const CACHE_VERSION = 'andes-manager-pwa-v1';
const OFFLINE_URL = '/offline.html';
const PRECACHE_URLS = [
  OFFLINE_URL,
  '/manifest.webmanifest',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION && key.startsWith('andes-manager-pwa-'))
          .map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function shouldBypass(url) {
  if (url.origin !== self.location.origin) return true;
  if (url.pathname === '/version.json') return true;
  if (url.pathname === '/sw.js') return true;
  if (url.pathname.startsWith('/__/auth/')) return true;
  if (url.pathname.startsWith('/api/')) return true;
  return false;
}

function isStaticAsset(pathname) {
  if (pathname.startsWith('/assets/')) return true;
  return /^\/(pwa-.*\.png|apple-touch-icon\.png|favicon.*\.svg|andes-logo\.(?:png|svg))$/.test(pathname);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  if (shouldBypass(url)) return;

  // Network-first for HTML navigations so fresh deploys and auth always stay current.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'no-store' }).catch(async () => {
        const cached = await caches.match(OFFLINE_URL);
        if (cached) return cached;
        return new Response("You're offline. Please reconnect and reload.", {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }),
    );
    return;
  }

  // Cache-first for immutable hashed assets and app icons.
  if (isStaticAsset(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        });
      }),
    );
  }
});
