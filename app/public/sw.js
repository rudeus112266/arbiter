// Service worker: push notifications, plus an offline page for navigations
// so the installed phone app shows a clear message instead of a browser
// error when there's no signal. Deliberately NOT caching the app or any API
// response: the console needs a live connection to do anything, and stale
// cached balances or questions would be worse than an honest offline page.

const OFFLINE_CACHE = 'arbiter-offline-v2';
const OFFLINE_URL = '/offline.html';
const OFFLINE_CSS = '/offline.css';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(OFFLINE_CACHE).then((c) => c.addAll([OFFLINE_URL, OFFLINE_CSS].map((u) => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== OFFLINE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Page loads only: network first, offline page if the network fails.
// Everything else (API calls, SSE, assets) goes straight to the network.
self.addEventListener('fetch', (event) => {
  if (new URL(event.request.url).pathname === OFFLINE_CSS) {
    event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE_CSS)));
    return;
  }
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE_URL)));
});

self.addEventListener('push', (event) => {
  let payload = { title: 'Arbiter', body: 'New question available' };
  try {
    if (event.data) payload = { ...payload, ...event.data.json() };
  } catch {
    // non-JSON push payload — fall back to the default text above
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.questionId ? `question-${payload.questionId}` : undefined,
      data: { questionId: payload.questionId },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      // Every page registers this worker, so pick the worker console tab
      // specifically: that's where the question can be answered. Not '/':
      // HOME_PAGE can put another page there.
      const isConsole = (c) => new URL(c.url).pathname === '/index.html';
      const existing = clients.find((c) => isConsole(c) && 'focus' in c);
      if (existing) return existing.focus();
      return self.clients.openWindow('/index.html');
    }),
  );
});
