// ALTUS Monitor · Service Worker (PWA + iOS/iPadOS Web Push)
const CACHE = 'altus-monitor-v2';
const SHELL = ['/', '/styles.css?v=2', '/app.js?v=2', '/manifest.json', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

// Network-first para archivos estáticos; nunca cachear /api/
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});

// Recepción de notificaciones Push (iOS 16.4+, iPadOS, Android, escritorio)
self.addEventListener('push', (event) => {
  let payload = {
    title: 'ALTUS Monitor',
    body: 'Nueva alerta en tu infraestructura',
    level: 'info',
    resourceId: '',
    url: '/',
    badgeCount: 0,
  };
  try {
    if (event.data) payload = { ...payload, ...event.data.json() };
  } catch {
    if (event.data) payload.body = event.data.text();
  }

  const targetUrl = payload.resourceId ? `/?open=${encodeURIComponent(payload.resourceId)}` : (payload.url || '/');
  const work = self.registration.showNotification(payload.title || 'ALTUS Monitor', {
    body: payload.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: payload.resourceId || `altus-${Date.now()}`,
    renotify: true,
    data: { url: targetUrl, resourceId: payload.resourceId || '' },
  });

  if (typeof self.navigator?.setAppBadge === 'function' && Number.isFinite(payload.badgeCount)) {
    try {
      if (payload.badgeCount > 0) self.navigator.setAppBadge(payload.badgeCount);
      else self.navigator.clearAppBadge();
    } catch { /* noop */ }
  }

  event.waitUntil(work);
});

// Abrir la app y el recurso/incidente al tocar la notificación
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          client.postMessage({ type: 'open-resource', resourceId: event.notification.data?.resourceId || '' });
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});
