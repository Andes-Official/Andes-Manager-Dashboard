const CACHE_VERSION = 'andes-manager-pwa-v3';
const FONTS_CACHE = 'andes-manager-fonts-v1';
const MAX_ASSET_CACHE_ENTRIES = 80;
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
    Promise.all([
      self.registration.navigationPreload
        ? self.registration.navigationPreload.enable().catch(() => {})
        : Promise.resolve(),
      caches.open(CACHE_VERSION).then(() => trimAssetCache(CACHE_VERSION, MAX_ASSET_CACHE_ENTRIES)),
      caches.keys().then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION && key !== FONTS_CACHE && key.startsWith('andes-manager-pwa-'))
          .map((key) => caches.delete(key)),
      )),
    ]).then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isFontHost(hostname) {
  return hostname === 'fonts.googleapis.com' || hostname === 'fonts.gstatic.com';
}

function shouldBypass(url) {
  if (url.origin !== self.location.origin) {
    return !isFontHost(url.hostname);
  }
  if (url.pathname === '/version.json') return true;
  if (url.pathname === '/sw.js') return true;
  if (url.pathname.startsWith('/__/auth/')) return true;
  if (url.pathname.startsWith('/api/')) return true;
  return false;
}

function isHashedAsset(pathname) {
  return pathname.startsWith('/assets/');
}

function isUnhashedStaticIcon(pathname) {
  return /^\/(pwa-.*\.png|apple-touch-icon\.png|favicon.*\.svg|andes-logo\.(?:png|svg))$/.test(pathname);
}

async function trimAssetCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    const assetKeys = keys.filter((req) => {
      try {
        return new URL(req.url).pathname.startsWith('/assets/');
      } catch {
        return false;
      }
    });
    if (assetKeys.length <= maxEntries) return;
    const toDelete = assetKeys.slice(0, assetKeys.length - maxEntries);
    await Promise.all(toDelete.map((req) => cache.delete(req)));
  } catch {
    // ignore cache eviction errors
  }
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

  // Cache Google Fonts stylesheets (stale-while-revalidate) and immutable woff2 binaries (cache-first).
  if (url.hostname === 'fonts.googleapis.com') {
    event.respondWith(
      caches.open(FONTS_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then((res) => {
            if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
            return res;
          })
          .catch(() => cached);
        return cached || networkPromise;
      }),
    );
    return;
  }
  if (url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      caches.open(FONTS_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
        return res;
      }),
    );
    return;
  }

  // Network-first for HTML navigations so fresh deploys and auth always stay current.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const preloaded = await event.preloadResponse;
        if (preloaded) return preloaded;
        return await fetch(req, { cache: 'no-cache' });
      } catch {
        const cached = await caches.match(OFFLINE_URL);
        if (cached) return cached;
        return new Response("You're offline. Please reconnect and reload.", {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    })());
    return;
  }

  // Cache-first for immutable content-hashed assets (trim ONLY /assets/ entries).
  if (isHashedAsset(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_VERSION)
              .then(async (cache) => {
                await cache.put(req, copy);
                trimAssetCache(CACHE_VERSION, MAX_ASSET_CACHE_ENTRIES);
              })
              .catch(() => {});
          }
          return res;
        });
      }),
    );
    return;
  }

  // Stale-while-revalidate for unhashed root icons/logos.
  if (isUnhashedStaticIcon(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_VERSION).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then((res) => {
            if (res && res.ok && res.type === 'basic') {
              cache.put(req, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => cached);
        return cached || networkPromise;
      }),
    );
  }
});
