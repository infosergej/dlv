// Maršruto planavimo sistemos Service Worker
// Strategijos:
//  - HTML -> tinklas pirmiausia, bet ne ilgiau kaip 2,5 s; tada - talpykla
//  - CSS/JS su ?v=N -> talpykla pirmiausia (turinys keičiasi tik kartu su N,
//    todėl HTML ir script.js visada būna tos pačios versijos)
//  - CDN bibliotekos -> stale-while-revalidate
//  - žemėlapio plytelės -> talpykla pirmiausia (ribotas kiekis)
const CACHE_VERSION = 'v31';
const SHELL_CACHE = `marsrutas-shell-${CACHE_VERSION}`;
// Bibliotekos ir žemėlapis nepriklauso nuo programos versijos – po atnaujinimo lieka
const RUNTIME_CACHE = 'marsrutas-runtime';
const TILE_CACHE = 'marsrutas-tiles';
const NETWORK_WAIT_MS = 2500;

const SHELL_ASSETS = [
  './',
  './index.html',
  './style.css',
  './script.js',
  './manifest.json',
  './favicon.svg',
  './favicon.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png'
];

// Be šių failų programa neatsidarys: jei nepavyko atsisiųsti, lieka ankstesnė versija
const REQUIRED_ASSETS = ['./index.html', './style.css', './script.js'];

// Kiti failai cache'inami atskirai: vienas nepavykęs neturi sugriauti viso įdiegimo
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await Promise.all(SHELL_ASSETS.map(async (asset) => {
      try {
        await cache.add(new Request(asset, { cache: 'reload' }));
      } catch (error) {
        if (REQUIRED_ASSETS.includes(asset)) throw error;
        console.warn('[SW] Nepavyko įtraukti į talpyklą:', asset, error);
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key !== SHELL_CACHE && key !== RUNTIME_CACHE && key !== TILE_CACHE)
        .map((key) => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

const CDN_HOSTS = ['unpkg.com', 'cdnjs.cloudflare.com'];
const TILE_HOSTS = ['tile.openstreetmap.org', 'basemaps.cartocdn.com'];
const MAX_RUNTIME_TILES = 500;

function isTileRequest(hostname) {
  return TILE_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

async function trimCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  await Promise.all(keys.slice(0, keys.length - maxEntries).map((key) => cache.delete(key)));
}

// Tinklas pirmiausia, bet silpnas ryšys nelaiko tuščio ekrano: po NETWORK_WAIT_MS
// atiduodama talpyklos kopija, o atsakymas atsisiunčiamas fone kitam kartui
async function networkFirst(event, cacheKey, findCached) {
  const network = fetch(event.request).then(async (response) => {
    // Klaidų puslapių (404/500) nesaugome vietoj veikiančios programos
    if (response.ok) {
      const cache = await caches.open(SHELL_CACHE);
      await cache.put(cacheKey, response.clone());
    }
    return response;
  });
  event.waitUntil(network.catch(() => {}));

  const timeout = new Promise((resolve) => setTimeout(resolve, NETWORK_WAIT_MS, null));
  const quick = await Promise.race([network.catch(() => null), timeout]);
  if (quick) return quick;

  return (await findCached()) || network;
}

async function handleNavigation(event) {
  try {
    return await networkFirst(event, './index.html', () => caches.match('./index.html'));
  } catch (error) {
    return new Response('Programa nepasiekiama be interneto ryšio.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

async function handleAppFile(event, url) {
  if (url.searchParams.has('v')) {
    const exact = await (await caches.open(SHELL_CACHE)).match(event.request);
    if (exact) return exact;
  }
  try {
    // ?v=… versija nesvarbi, kai nėra ryšio – tinka bet kuri išsaugota kopija
    return await networkFirst(event, event.request, () => caches.match(event.request, { ignoreSearch: true }));
  } catch (error) {
    return Response.error();
  }
}

async function cacheFirst(request, cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response && (response.ok || response.type === 'opaque')) {
    cache.put(request, response.clone());
    if (maxEntries) trimCache(cacheName, maxEntries);
  }
  return response;
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const network = fetch(request)
    .then((response) => {
      if (response && (response.ok || response.type === 'opaque')) {
        cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => null);

  return cached || (await network) || Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(event));
    return;
  }

  if (isTileRequest(url.hostname)) {
    event.respondWith(
      cacheFirst(request, TILE_CACHE, MAX_RUNTIME_TILES).catch(() => Response.error())
    );
    return;
  }

  // Programos failai
  if (url.origin === self.location.origin) {
    event.respondWith(handleAppFile(event, url));
    return;
  }

  // CDN bibliotekos (versija fiksuota URL'e)
  if (CDN_HOSTS.includes(url.hostname)) {
    event.respondWith(staleWhileRevalidate(request, RUNTIME_CACHE));
  }

  // Nominatim / HeiGIT (openrouteservice) užklausos visada eina į tinklą (duomenys turi būti švieži)
});
