const CACHE_NAME = 'fitclips-v6';
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  './css/styles.css',
  './js/core.js',
  './js/db.js',
  './js/timer.js',
  './js/backup.js',
  './js/vendor/fflate.js',
  './js/app.js',
  './assets/bipzatajmer.mp3.mp4'
];

let pendingTimerTimeout = null;

function clearScheduledTimerNotification() {
  if (pendingTimerTimeout) {
    clearTimeout(pendingTimerTimeout);
    pendingTimerTimeout = null;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' })))
    )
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

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'CANCEL_TIMER_NOTIFICATION') {
    clearScheduledTimerNotification();
    return;
  }

  if (data.type === 'SCHEDULE_TIMER_NOTIFICATION') {
    clearScheduledTimerNotification();
    const endTimestamp = Number(data.endTimestamp) || 0;
    const delayMs = endTimestamp - Date.now();
    if (delayMs <= 0) return;

    const title = String(data.title || 'FitClips Rest Timer');
    const body = String(data.body || 'Rest finished — next set!');

    pendingTimerTimeout = setTimeout(() => {
      pendingTimerTimeout = null;
      self.registration.showNotification(title, {
        body,
        icon: './icon.svg',
        badge: './icon.svg',
        tag: 'fitclips-rest-timer',
        renotify: true,
        vibrate: [180, 90, 180, 90, 260]
      }).catch(() => {});
    }, delayMs);
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('./index.html');
      }
      return undefined;
    })
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);
        if (cached) return cached;
        if (event.request.mode === 'navigate') {
          return caches.match('./index.html');
        }
        return undefined;
      })
  );
});
