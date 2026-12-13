/* BumpTrue service worker.
 *
 * What it does: keeps an offline copy of the app itself (pages, scripts, styles, fonts, icons, the example size
 * chart and the draft translations) so size planning, the wardrobe, outfits, capsule and size charts open
 * without a connection.
 *
 * What it never does: it does not store anything about the person using it. It ignores every /api/ request,
 * every non-GET request and every other origin, so photos, measurements, pregnancy details, session ids and
 * try-on results are never written to a cache here. It also skips any response marked Cache-Control: no-store.
 *
 * Not offline: try-on needs the Clothsy API, and body analysis loads MediaPipe from jsDelivr, so both need a
 * connection. This worker does not change that.
 *
 * Strategy: network first with a short timeout, then the saved copy. Online you always get the newest files.
 * A slow or missing connection falls back to the copy saved at install time.
 *
 * Change CACHE_VERSION whenever the list of files below changes (tests/pwa.test.js checks the list).
 */
const CACHE_PREFIX = 'bumptrue-shell-';
const CACHE_VERSION = 'v4.1.0';
const CACHE = CACHE_PREFIX + CACHE_VERSION;
const NETWORK_TIMEOUT_MS = 3500;

// Paths are relative to the worker's scope. models/ is deliberately absent: the browser keeps its own copy.
const SHELL = [
  'index.html',
  'calibrate.html',
  'config.js',
  'styles.css',
  'manifest.webmanifest',
  'favicon.svg',
  'data/size-chart.json',
  'locales/hi.json',
  'locales/bn.json',
  'fonts/atkinson-hyperlegible-next.woff2',
  'fonts/gabarito.woff2',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'js/app.js',
  'js/i18n.js',
  'js/lang.js',
  'js/ocr.js',
  'js/platform.js',
  'js/sim.js',
  'js/storage.js',
  'js/vision.js',
  'js/core/camera.js',
  'js/core/capsule.js',
  'js/core/catalog.js',
  'js/core/charts.js',
  'js/core/classify.js',
  'js/core/colour.js',
  'js/core/cost.js',
  'js/core/csv.js',
  'js/core/fabric.js',
  'js/core/garment.js',
  'js/core/heatmap.js',
  'js/core/measure.js',
  'js/core/nursing.js',
  'js/core/outfits.js',
  'js/core/personalization.js',
  'js/core/photo.js',
  'js/core/profile.js',
  'js/core/rack.js',
  'js/core/shape.js',
  'js/core/sheet.js',
  'js/core/shopping.js',
  'js/core/sizes.js',
  'js/core/taxonomy.js',
  'js/core/timeline.js',
  'js/core/units.js',
  'js/core/verification.js',
  'js/core/wardrobe.js',
  'js/ui/charts-ui.js',
  'js/ui/common.js',
  'js/ui/corners.js',
  'js/ui/dom.js',
  'js/ui/measure-ui.js',
  'js/ui/report.js',
  'js/ui/shop-ui.js',
  'js/ui/slices.js',
  'js/ui/tape.js',
  'js/ui/viewer.js',
  'js/ui/wardrobe-ui.js',
  'js/workers/garment-worker.js',
];

const scopeUrl = () => new URL(self.registration.scope);
const shellUrl = (path) => new URL(path, scopeUrl()).href;

// One cache key per page: no query string or fragment, and the scope root is the same page as index.html.
function keyFor(href) {
  const u = new URL(href);
  u.search = '';
  u.hash = '';
  const root = scopeUrl().pathname;
  if (u.pathname === root) u.pathname = `${root}index.html`;
  return u.href;
}

let shellKeys = null;
const isShell = (href) => {
  if (!shellKeys) shellKeys = new Set(SHELL.map((p) => keyFor(shellUrl(p))));
  return shellKeys.has(keyFor(href));
};

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // All or nothing: if any file is missing, this worker does not install and the app keeps working online.
    await cache.addAll(SHELL.map((p) => new Request(shellUrl(p), { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(CACHE_PREFIX) && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

// Saves a fresh copy of a shell file. Anything else, or anything marked no-store, is left alone.
// The copy is taken before the first await, so the page can still read the original body.
async function remember(request, response) {
  if (!response || response.status !== 200 || response.type !== 'basic') return;
  if (/no-store/i.test(response.headers.get('cache-control') || '')) return;
  const copy = response.clone();
  const cache = await caches.open(CACHE);
  await cache.put(keyFor(request.url), copy);
}

const saved = async (request) => (await caches.open(CACHE)).match(keyFor(request.url));

async function networkFirst(event, request) {
  const network = fetch(request);
  const timer = new Promise((resolve) => setTimeout(() => resolve(null), NETWORK_TIMEOUT_MS));
  try {
    const first = await Promise.race([network, timer]);
    if (first) {
      event.waitUntil(remember(request, first).catch(() => {}));
      return first;
    }
    // Slow connection: show the saved copy now, and refresh it if the network answers later.
    const copy = await saved(request);
    if (!copy) return await network;
    network.then((late) => remember(request, late)).catch(() => {});
    return copy;
  } catch (err) {
    const copy = await saved(request);
    if (copy) return copy;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/api/')) return;
  if (!isShell(request.url)) return;
  event.respondWith(networkFirst(event, request));
});
