import type { APIRoute } from 'astro';
import { BUILD_ID } from '../data/build';

// The service worker is generated per build. Every deploy gets a new cache
// name, old caches are removed on activate, and navigations are network-first
// so returning visitors never get a stale page after a deploy.
export const GET: APIRoute = () => {
  const version = `matthurley-${BUILD_ID}`;

  const js = `// Generated at build time — do not edit dist/sw.js by hand.
const VERSION = ${JSON.stringify(version)};
const OFFLINE_URL = '/offline/';
const CORE_ASSETS = [
  '/',
  '/offline/',
  '/about/',
  '/projects/',
  '/writing/',
  '/contact/',
  '/now/',
  '/capabilities/',
  '/manifest.webmanifest',
  '/brand/icon-192.png',
  '/brand/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) =>
      Promise.allSettled(CORE_ASSETS.map((url) => cache.add(new Request(url, { cache: 'reload' }))))
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('matthurley-') && key !== VERSION)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

const isCacheable = (response) =>
  Boolean(response) && response.status === 200 && response.type === 'basic';

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;

  // Pages: network first, then the exact cached page, then the offline page.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          if (isCacheable(fresh)) {
            const copy = fresh.clone();
            caches.open(VERSION).then((cache) => cache.put(request, copy));
          }
          return fresh;
        } catch (error) {
          const cached = await caches.match(request);
          if (cached) return cached;
          const offline = await caches.match(OFFLINE_URL);
          if (offline) return offline;
          return new Response(
            '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title></head><body><h1>You are offline</h1><p>Reconnect and try again.</p></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        }
      })()
    );
    return;
  }

  // Assets: serve from cache when present and refresh in the background.
  // Only successful, complete responses are ever stored. A failed asset
  // request returns a 503 — never the home page HTML in place of an image.
  event.respondWith(
    (async () => {
      const cache = await caches.open(VERSION);
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (isCacheable(response)) cache.put(request, response.clone());
          return response;
        })
        .catch(() => null);

      if (cached) return cached;
      const fresh = await network;
      if (fresh) return fresh;
      return new Response('', { status: 503, statusText: 'Offline' });
    })()
  );
});
`;

  return new Response(js, {
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-cache'
    }
  });
};
