/* Built hash changes only this application's static cache. No API, key, chart or AI reply cache. */
'use strict';
const BUILD_ID = '__ZIWEI_BUILD_HASH__';
const STATIC_FILES = Object.freeze([
  'index.html', 'app.js', 'app.css', 'manifest.webmanifest',
  'icon-1024.png', 'apple-touch-icon.png', 'notices.txt', 'build-info.json'
]);
const OPTIONAL_ICONS = /*__ZIWEI_OPTIONAL_ICONS__*/[];
const SCOPE = new URL(self.registration.scope);
const APP_CACHE_PREFIX = 'ziwei-pwa-' + encodeURIComponent(SCOPE.pathname) + '-';
const CACHE_NAME = APP_CACHE_PREFIX + BUILD_ID;
const INDEX_URL = new URL('index.html', SCOPE).href;
const STATIC_URLS = new Set([...STATIC_FILES, ...OPTIONAL_ICONS].map(file => new URL(file, SCOPE).href));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      await cache.addAll([...STATIC_URLS].map(url => new Request(url, { cache: 'reload', credentials: 'omit', redirect: 'error' })));
    } catch (error) {
      await caches.delete(CACHE_NAME); // An incomplete NEW build cannot replace a working offline shell.
      throw error;
    }
    // Deliberately no skipWaiting: never replace a live page containing an unsaved draft or AI request.
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(APP_CACHE_PREFIX) && name !== CACHE_NAME).map(name => caches.delete(name)));
    // No reload/claim, localStorage migration, or cross-app cache clearing.
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)
    || request.headers.has('authorization') || request.headers.has('proxy-authorization')
    || /(?:^|\/)api(?:\/|$)/i.test(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        const finalURL = response.url ? new URL(response.url) : url;
        if (response.ok && finalURL.origin === SCOPE.origin && finalURL.pathname.startsWith(SCOPE.pathname)) return response;
        // Never cache navigation responses (including query/user data) or serve redirected external HTML.
      } catch (_) { /* Continue to the packaged offline entry. */ }
      const cache = await caches.open(CACHE_NAME);
      const fallback = await cache.match(INDEX_URL);
      if (!fallback) return new Response('离线页面尚未准备好，请联网后重新打开。', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      // Relative ./ assets must resolve at the repo root, not an arbitrary nested offline path.
      if (url.pathname !== SCOPE.pathname && url.pathname !== new URL(INDEX_URL).pathname) return Response.redirect(SCOPE.href, 302);
      return fallback;
    })());
    return;
  }

  if (url.search || url.hash || !STATIC_URLS.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(url.href);
    if (cached) return cached;
    // Omit cookies/credentials and forbid redirects even for allowlisted public asset URLs.
    const response = await fetch(new Request(url.href, { credentials: 'omit', redirect: 'error' }));
    if (response.ok && response.type !== 'opaque' && response.type !== 'opaqueredirect') await cache.put(url.href, response.clone());
    return response;
  })());
});
