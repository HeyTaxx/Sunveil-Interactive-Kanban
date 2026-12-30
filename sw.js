/**
 * Sunveil Offline PWA Service Worker
 * Caches static shell assets for instant startup and offline resilience.
 */
const CACHE_NAME = 'sunveil-shell-v13';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/css/style.css',
  '/js/i18n.js',
  '/js/store.js',
  '/js/tabs.js',
  '/js/whiteboard.js',
  '/js/richtext.js',
  '/js/mindmap.js',
  '/js/liveshare.js',
  '/js/github.js',
  '/js/kanban.js',
  '/js/features.js',
  '/js/studio-extras.js',
  '/js/app.js',
  '/manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Never cache API calls or SSE streams
  if (url.pathname.startsWith('/api/') || event.request.method !== 'GET') return;

  // Network-first with cache fallback so updates always show immediately when online
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && url.origin === self.location.origin) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
