// The service worker is checked two ways: by running its real source in a sandbox with a fake cache and network,
// and by scanning the app for every file it loads, so a new module cannot be forgotten in the offline list.
// A real browser run is not part of these tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const SW_SOURCE = readFileSync(path.join(root, 'sw.js'), 'utf8');
const ORIGIN = 'http://localhost:3000';

const posix = (p) => p.split(path.sep).join('/');
// Files that ship with the app but are never loaded by it (font licences), plus the worker itself and the body model.
const notCached = (f) => f === 'sw.js' || f.startsWith('models/') || /^fonts\/OFL-.*\.txt$/.test(f);
function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(posix(path.relative(root, full)));
  }
  return out;
}

// A response that looks like one from the same origin (constructed ones report type "default").
function basic(body, { status = 200, headers = {} } = {}) {
  const res = new Response(body, { status, headers });
  Object.defineProperty(res, 'type', { value: 'basic' });
  return res;
}

function fakeCaches() {
  const stores = new Map();
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    const keyOf = (r) => (typeof r === 'string' ? r : r.url);
    const cache = {
      async put(r, res) { store.set(keyOf(r), res); },
      async match(r) { const res = store.get(keyOf(r)); return res ? res.clone() : undefined; },
      async addAll(requests) {
        const got = await Promise.all(requests.map(async (req) => {
          const res = await sandboxFetch(req);
          if (!res.ok) throw new TypeError(`Request failed: ${req.url} (${res.status})`);
          return [req, res];
        }));
        for (const [req, res] of got) store.set(keyOf(req), res);
      },
    };
    return cache;
  };
  let sandboxFetch = async () => { throw new TypeError('offline'); };
  return {
    stores,
    setFetch: (fn) => { sandboxFetch = fn; },
    open,
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };
}

// Runs sw.js in a fresh sandbox. `network(request)` answers every fetch; throw to simulate being offline.
function loadWorker({ network, slowMs = 20 } = {}) {
  const listeners = {};
  const caches = fakeCaches();
  const calls = [];
  const netFetch = async (req) => {
    const request = typeof req === 'string' ? { url: req } : req;
    calls.push(request.url);
    return network(request);
  };
  caches.setFetch(netFetch);
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    registration: { scope: `${ORIGIN}/` },
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    skipWaiting: async () => { self.skipped = true; },
    clients: { claim: async () => { self.claimed = true; } },
  };
  const context = vm.createContext({
    self, caches, fetch: netFetch, Request, Response, Headers, URL, Promise, console,
    // Only the long network wait is shortened, so a "slow connection" test does not take 3.5 seconds.
    setTimeout: (fn, ms) => setTimeout(fn, ms >= 3000 ? slowMs : ms),
  });
  vm.runInContext(SW_SOURCE, context, { filename: 'sw.js' });

  const dispatchLifecycle = async (type) => {
    const waits = [];
    for (const fn of listeners[type] || []) fn({ waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  };
  const fetchEvent = (url, { method = 'GET', headers = {} } = {}) => {
    const event = { request: { method, url, headers: new Headers(headers) }, waits: [], responded: null };
    event.respondWith = (p) => { event.responded = p; };
    event.waitUntil = (p) => event.waits.push(p);
    for (const fn of listeners.fetch || []) fn(event);
    return event;
  };
  return { listeners, caches, calls, self, install: () => dispatchLifecycle('install'), activate: () => dispatchLifecycle('activate'), fetchEvent };
}

const diskNetwork = (extra = {}) => async (req) => {
  const url = new URL(req.url);
  const rel = url.pathname.replace(/^\//, '') || 'index.html';
  if (extra[rel]) return extra[rel]();
  const file = path.join(root, rel);
  if (!existsSync(file) || !statSync(file).isFile()) return basic('not found', { status: 404 });
  return basic(readFileSync(file));
};

const stored = (store, key) => store.get(key).clone().text();
const shellCache = (w) => [...w.caches.stores.entries()].find(([name]) => name.startsWith('bumptrue-shell-'));

test('install saves exactly the files the app ships, minus the body model', async () => {
  const w = loadWorker({ network: diskNetwork() });
  await w.install();
  assert.equal(w.self.skipped, true);
  const [, store] = shellCache(w);
  const saved = [...store.keys()].map((u) => u.slice(`${ORIGIN}/`.length)).sort();
  const onDisk = walk(root).filter((f) => !notCached(f)).sort();
  assert.deepEqual(saved, onDisk, 'public/ and the SHELL list in sw.js have drifted apart');
  assert.ok(saved.includes('index.html') && saved.includes('js/app.js'));
});

test('every file the app loads is in the offline list', () => {
  const shell = new Set(walk(root).filter((f) => !notCached(f)));
  const missing = [];
  const need = (from, rel, how) => {
    if (/^[a-z]+:|^\/\//i.test(rel)) return; // another origin
    let clean = rel.split(/[?#]/)[0];
    if (!clean) return;
    if (clean.endsWith('/')) clean += 'index.html'; // a link to the folder is a link to its index page
    const target = posix(path.normalize(path.join(path.dirname(from), clean)));
    if (target.startsWith('models/')) return;
    if (!shell.has(target)) missing.push(`${from} ${how} ${rel}`);
  };

  for (const file of walk(root).filter((f) => f.startsWith('js/') && f.endsWith('.js'))) {
    const src = readFileSync(path.join(root, file), 'utf8');
    for (const m of src.matchAll(/\b(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/g)) need(file, m[1], 'imports');
    for (const m of src.matchAll(/\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) need(file, m[1], 'dynamically imports');
    for (const m of src.matchAll(/new URL\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url/g)) need(file, m[1], 'loads');
  }
  for (const page of ['index.html', 'calibrate.html']) {
    const html = readFileSync(path.join(root, page), 'utf8');
    for (const m of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) need(page, m[1], 'references');
  }
  const css = readFileSync(path.join(root, 'styles.css'), 'utf8');
  for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) if (!m[1].startsWith('data:')) need('styles.css', m[1], 'references');
  const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
  for (const icon of manifest.icons) need('manifest.webmanifest', icon.src, 'lists icon');

  assert.deepEqual(missing, []);
});

test('install does not complete when one file cannot be fetched', async () => {
  const w = loadWorker({ network: diskNetwork({ 'js/app.js': () => basic('gone', { status: 404 }) }) });
  await assert.rejects(w.install(), /js\/app\.js/);
  assert.notEqual(w.self.skipped, true);
});

test('activate removes older BumpTrue caches and leaves other caches alone', async () => {
  const w = loadWorker({ network: diskNetwork() });
  await w.caches.open('bumptrue-shell-v0.1');
  await w.caches.open('someone-elses-cache');
  await w.install();
  await w.activate();
  const names = await w.caches.keys();
  assert.ok(names.includes('someone-elses-cache'));
  assert.ok(!names.includes('bumptrue-shell-v0.1'));
  assert.equal(names.filter((n) => n.startsWith('bumptrue-shell-')).length, 1);
  assert.equal(w.self.claimed, true);
});

test('never handles API calls, uploads, other origins, range requests or unknown paths', async () => {
  const w = loadWorker({ network: diskNetwork() });
  await w.install();
  const ignored = [
    [`${ORIGIN}/api/status`, {}],
    [`${ORIGIN}/api/tryon`, {}],
    [`${ORIGIN}/api/import/url`, {}],
    [`${ORIGIN}/index.html`, { method: 'POST' }],
    [`${ORIGIN}/js/app.js`, { method: 'PUT' }],
    [`${ORIGIN}/js/app.js`, { headers: { range: 'bytes=0-10' } }],
    ['https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.0/vision_bundle.mjs', {}],
    ['https://api.example/api/status', {}],
    [`${ORIGIN}/models/pose_landmarker_full.task`, {}],
    [`${ORIGIN}/photo-of-me.jpg`, {}],
    [`${ORIGIN}/sw.js`, {}],
  ];
  for (const [url, options] of ignored) {
    assert.equal(w.fetchEvent(url, options).responded, null, `${options.method || 'GET'} ${url} should go straight to the network`);
  }
});

test('an app file comes from the network when it answers, and the saved copy is refreshed', async () => {
  let version = 'one';
  const w = loadWorker({ network: diskNetwork({ 'js/app.js': () => basic(`// ${version}`, { headers: { 'cache-control': 'no-cache' } }) }) });
  await w.install();
  version = 'two';
  const event = w.fetchEvent(`${ORIGIN}/js/app.js?v=3`);
  const res = await event.responded;
  assert.equal(await res.text(), '// two');
  await Promise.all(event.waits);
  const [, store] = shellCache(w);
  assert.equal(await stored(store, `${ORIGIN}/js/app.js`), '// two', 'saved without the query string');
});

test('the root page is served and refreshed as index.html', async () => {
  const w = loadWorker({ network: diskNetwork({ 'index.html': () => basic('<p>fresh</p>') }) });
  await w.install();
  const event = w.fetchEvent(`${ORIGIN}/?code=secret`);
  assert.equal(await (await event.responded).text(), '<p>fresh</p>');
  await Promise.all(event.waits);
  const [, store] = shellCache(w);
  assert.equal(await stored(store, `${ORIGIN}/index.html`), '<p>fresh</p>');
  assert.ok(![...store.keys()].some((k) => k.includes('secret')), 'a query string is never kept');
});

test('offline, the saved copy is used', async () => {
  let online = true;
  const w = loadWorker({ network: async (req) => { if (!online) throw new TypeError('offline'); return diskNetwork()(req); } });
  await w.install();
  online = false;
  for (const url of [`${ORIGIN}/`, `${ORIGIN}/index.html`, `${ORIGIN}/js/core/wardrobe.js`, `${ORIGIN}/styles.css`, `${ORIGIN}/data/size-chart.json`]) {
    const res = await w.fetchEvent(url).responded;
    assert.equal(res.status, 200, url);
    assert.ok((await res.text()).length > 20, url);
  }
});

test('offline with nothing saved is an ordinary network error', async () => {
  const w = loadWorker({ network: async () => { throw new TypeError('offline'); } });
  await assert.rejects(w.fetchEvent(`${ORIGIN}/js/app.js`).responded, /offline/);
});

test('a slow connection shows the saved copy and still refreshes it afterwards', async () => {
  let slow = false;
  const w = loadWorker({
    network: async (req) => {
      if (slow) await new Promise((r) => setTimeout(r, 120));
      return diskNetwork({ 'js/app.js': () => basic(slow ? '// newer' : '// saved') })(req);
    },
  });
  await w.install();
  slow = true;
  const res = await w.fetchEvent(`${ORIGIN}/js/app.js`).responded;
  assert.equal(await res.text(), '// saved');
  await new Promise((r) => setTimeout(r, 250));
  const [, store] = shellCache(w);
  assert.equal(await stored(store, `${ORIGIN}/js/app.js`), '// newer');
});

test('responses marked no-store and error pages are not saved', async () => {
  let mode = 'private';
  const w = loadWorker({
    network: diskNetwork({
      'js/app.js': () => (mode === 'private' ? basic('// secret', { headers: { 'cache-control': 'no-store' } }) : basic('oops', { status: 500 })),
    }),
  });
  await w.install();
  const [, store] = shellCache(w);
  const before = await stored(store, `${ORIGIN}/js/app.js`);
  for (mode of ['private', 'broken']) {
    const event = w.fetchEvent(`${ORIGIN}/js/app.js`);
    await event.responded;
    await Promise.all(event.waits);
    assert.equal(await stored(store, `${ORIGIN}/js/app.js`), before, mode);
  }
});

test('the worker source stores nothing about the person', () => {
  // Cheap guard against a later edit widening what gets cached.
  assert.ok(!/\bcaches\.open\([^)]*(?:photo|session|measure|wardrobe|profile)/i.test(SW_SOURCE));
  assert.match(SW_SOURCE, /\/api\//);
  assert.match(SW_SOURCE, /no-store/);
});

test('the manifest is valid and its icons are real images of the stated size', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
  for (const key of ['name', 'short_name', 'start_url', 'scope', 'display', 'icons', 'theme_color', 'background_color']) assert.ok(manifest[key], key);
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'));
  for (const icon of manifest.icons.filter((i) => i.type === 'image/png')) {
    const file = path.join(root, icon.src);
    assert.ok(existsSync(file), icon.src);
    const png = readFileSync(file);
    assert.equal(png.subarray(1, 4).toString(), 'PNG', `${icon.src} is a PNG`);
    const [w, h] = icon.sizes.split('x').map(Number);
    assert.equal(png.readUInt32BE(16), w, `${icon.src} width`);
    assert.equal(png.readUInt32BE(20), h, `${icon.src} height`);
  }
  const html = readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /rel="manifest" href="manifest\.webmanifest"/);
  assert.match(html, /name="theme-color" content="#[0-9a-f]{6}"/i);
  assert.equal(html.match(/name="theme-color" content="(#[0-9a-f]{6})"/i)[1].toLowerCase(), manifest.theme_color.toLowerCase());
  assert.match(readFileSync(path.join(root, 'js', 'app.js'), 'utf8'), /serviceWorker\.register\('sw\.js'\)/);
});
