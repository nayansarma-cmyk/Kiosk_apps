// Network-only service worker. It exists so the site can be installed as an app.
// It never caches anything, so the kiosk always shows the current pages.

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', function (event) {
  event.respondWith(fetch(event.request));
});
