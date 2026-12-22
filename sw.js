const APP_VERSION = '1';

const CACHE_PREFIX = 'duplikatcheck-';
const CACHE_NAME = `${CACHE_PREFIX}v${APP_VERSION}`;
const APP_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './src/app.css',
  './src/app.js',
  './src/file-guards.js',
  './src/image-client.js',
  './src/image-features.js',
  './src/image-groups.js',
  './src/image-match.js',
  './src/image-worker.js',
  './src/pwa.js',
  './src/zip-client.js',
  './src/zip-worker.js',
  './src/vendor/jszip/3.10.2/jszip.min.js',
];

async function precacheApp() {
  const cache = await caches.open(CACHE_NAME);
  await cache.addAll(APP_FILES.map((file) => new Request(file, { cache: 'no-cache' })));
}

async function removeOutdatedCaches() {
  const names = await caches.keys();
  await Promise.all(names
    .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
    .map((name) => caches.delete(name)));
}

async function respondFromCache(request) {
  const cache = await caches.open(CACHE_NAME);
  return await cache.match(request, { ignoreSearch: true }) || fetch(request);
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheApp());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(removeOutdatedCaches().then(() => self.clients.claim()));
});

self.addEventListener('message', (event) => {
  if (event.data === 'app-version') event.ports[0]?.postMessage(APP_VERSION);
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(respondFromCache(request));
});
