// Offline support for the website. Bump VERSION whenever app files change so
// visitors get the new files (the desktop and mobile apps don't use this).
const VERSION = 'storyverse-v10';
const CORE = [
  './', 'index.html', 'privacy.html', 'terms.html', 'delete-account.html', 'child-safety.html', 'manifest.webmanifest', 'css/styles.css',
  'js/vendor/capacitor.js', 'js/config.js', 'js/account.js', 'js/video.js', 'js/ui.js', 'js/social.js', 'js/characters.js', 'js/auth.js', 'js/prefs.js', 'js/onboarding.js', 'js/app.js', 'js/i18n.js', 'js/platform.js', 'js/providers.js', 'js/scene.js', 'js/stories.js', 'js/community.js', 'js/dramas.js', 'js/dramaview.js', 'js/profile.js', 'js/samples-gen.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'locales/en.json',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network first, so updates show up straight away; fall back to the cache when offline.
// Other languages are cached the first time they are used.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match('index.html')))
  );
});
