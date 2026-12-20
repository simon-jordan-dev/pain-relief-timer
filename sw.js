// Service worker: keeps the app working offline once installed, and handles notification buttons.
const CACHE = 'pain-timer-v13';
const ASSETS = ['./pain-relief-timer.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png'];
const APP_URL = new URL('./pain-relief-timer.html', self.registration.scope).href;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network first (so edits show up when the local server is running), cached copy when it isn't.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true })
      .then(hit => hit || (req.mode === 'navigate' ? caches.match('./pain-relief-timer.html') : undefined)))
  );
});

// Notification buttons ("Took it", "Snooze 15 min", "Done"): pass them to the open app, or open it.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const msg = { type: 'notification', action: e.action || 'open', ...(e.notification.data || {}) };
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find(w => w.url.startsWith(APP_URL)) || wins[0];
    if (win) { await win.focus(); win.postMessage(msg); return; }
    const q = new URLSearchParams({ action: msg.action, drug: msg.drug || '', dose: msg.doseId || '' });
    await self.clients.openWindow(`${APP_URL}?${q}`);
  })());
});
