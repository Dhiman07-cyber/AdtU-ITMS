// public/sw.js - Service Worker for PWA
const CACHE_NAME = 'adtubus-cache-v2';

const urlsToCache = [
  '/manifest.json',
  '/icons/icon-72x72.svg',
  '/icons/icon-192x192.svg',
  '/icons/icon-512x512.png',
];

const NEVER_CACHE_PREFIXES = [
  '/api/',
  '/_next/',
  '/apply',
  '/login',
  '/student',
  '/driver',
  '/admin',
  '/moderator',
  '/contact',
];

function shouldSkipCache(url) {
  if (url.origin !== self.location.origin) return true;
  if (url.pathname.includes('hot-update')) return true;
  return NEVER_CACHE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

function isNavigationOrHtml(request) {
  if (request.mode === 'navigate') return true;
  const accept = request.headers.get('accept') || '';
  return accept.includes('text/html');
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(urlsToCache))
      .catch((err) => {
        console.error('[SW] Cache installation failed:', err);
      })
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') {
    return;
  }

  const url = new URL(event.request.url);
  if (shouldSkipCache(url)) {
    return;
  }

  // Always use network-first for HTML/navigation requests so phones never load
  // stale HTML pointing to removed JS chunks.
  if (isNavigationOrHtml(event.request)) {
    event.respondWith(
      fetch(event.request).catch(() => caches.match(event.request))
    );
    return;
  }

  // Static assets (icons, manifest, etc.): cache-first with network fallback.
  event.respondWith(
    caches.match(event.request)
      .then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((response) => {
          if (!response || response.status !== 200 || response.type !== 'basic') {
            return response;
          }
          const responseToCache = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
          return response;
        });
      })
  );
});

self.addEventListener('activate', (event) => {
  const cacheWhitelist = [CACHE_NAME];
  event.waitUntil(
    caches.keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames.map((cacheName) => {
            if (cacheWhitelist.indexOf(cacheName) === -1) {
              return caches.delete(cacheName);
            }
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

