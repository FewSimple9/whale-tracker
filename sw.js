// Keeps the app opening with a weak signal or none. Tries the network first.
const CACHE = 'whale-tracker-v1.3.1';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icon.svg', 'icon-180.png',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css'];
const SLOW_MS = 3000; // then use the saved copy

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })))));
  self.skipWaiting(); // so a phone that already has the app can receive alerts straight away
});

// Remove this app's older caches. Other apps share the github.io origin, so leave theirs alone.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((key) => key.startsWith('whale-tracker-') && key !== CACHE).map((key) => caches.delete(key)),
    )),
  );
});

self.addEventListener('fetch', (event) => {
  // Only this app's own files are cached; sightings and map tiles go straight to the network.
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== location.origin) return;
  const saved = caches.open(CACHE).then((cache) => cache.match(event.request));
  // 'no-cache' asks the server each time, so an update is never mixed with older files.
  const network = fetch(event.request, { cache: 'no-cache' }).then(async (response) => {
    if (response.ok) {
      const copy = response.clone();
      await caches.open(CACHE).then((cache) => cache.put(event.request, copy)).catch(() => {});
    }
    return response;
  });
  const slow = new Promise((resolve) => setTimeout(resolve, SLOW_MS)).then(() => saved);
  event.waitUntil(network.catch(() => {})); // a slow answer still updates the cache
  event.respondWith(
    Promise.race([network, slow.then((copy) => copy || network)])
      .catch(() => saved.then((copy) => copy || Response.error())),
  );
});

// Alerts sent by alerts/check.js while the app is closed.
self.addEventListener('push', (event) => {
  const { title, body, tag } = event.data.json();
  event.waitUntil(self.registration.showNotification(title, { body, tag, icon: 'icon-180.png' }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((open) => (open[0] ? open[0].focus() : self.clients.openWindow('./'))),
  );
});
