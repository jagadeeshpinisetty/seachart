/* SeaChart service worker: app works offline, chart tiles are kept once seen. */
const SHELL = 'seachart-shell-v1.4.2';
const TILES = 'seachart-tiles-v1';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'vendor/leaflet.js', 'vendor/leaflet.css',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
const TILE_HOSTS = ['tile.openstreetmap.org', 'tiles.openseamap.org', 'wms.gebco.net'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('seachart-shell') && k !== SHELL).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function tile(req) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(req.url, { ignoreVary: true });
  if (hit) return hit;
  let res;
  try { res = await fetch(req.url, { mode: 'cors', credentials: 'omit' }); if (!res.ok) throw 0; }
  catch { res = await fetch(req.url, { mode: 'no-cors', credentials: 'omit' }); }
  if (res.ok || res.type === 'opaque') cache.put(req.url, res.clone()).catch(() => {});
  return res;
}
// App files: network first (so a new version shows up on the next open), cache when offline or slow.
async function shell(req) {
  const cache = await caches.open(SHELL);
  const net = fetch(req, { cache: 'no-cache' }).then((r) => { if (r.ok) cache.put(req, r.clone()); return r; });
  const timeout = new Promise((res) => setTimeout(res, 4000));
  try {
    const r = await Promise.race([net, timeout]);
    if (r) return r;
  } catch {}
  const hit = await cache.match(req, { ignoreSearch: true }) || await cache.match('index.html');
  return hit || net.catch(() => Response.error());
}
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (TILE_HOSTS.includes(u.hostname)) e.respondWith(tile(e.request));
  else if (u.origin === location.origin) e.respondWith(shell(e.request));
});
