/**
 * 離線優先 App Shell Service Worker
 * 確保在無網路／健身房訊號死角也能秒開 iPhone 主畫面 App，並將雲端同步請求直通網路。
 */

const CACHE_NAME = 'calisthenics-pwa-v2.3.0';
const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/landing-gate.js',
  './js/plugin-host.js',
  './js/template-data.js',
  './js/overload-engine.js',
  './js/timer-audio.js',
  './js/sync.js',
  './js/charts.js',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((k) => {
            if (k !== CACHE_NAME) return caches.delete(k);
            return null;
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Google Apps Script API 或非 GET 請求絕不走快取
  if (req.method !== 'GET' || url.hostname.includes('google')) {
    return;
  }

  // 同網域靜態資源採 Stale-While-Revalidate：秒開離線快取同時在背景更新新版本
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const networkFetch = fetch(req)
          .then((res) => {
            if (res && res.status === 200) {
              const clone = res.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
            }
            return res;
          })
          .catch(() => cached);
        return cached || networkFetch;
      })
    );
  }
});
