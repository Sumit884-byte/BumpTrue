// Real-browser smoke test. It drives an installed Chromium browser (Edge or Chrome) in headless mode over the
// DevTools protocol, with no npm packages, and checks what the unit tests cannot reach: the page starting up,
// the tabs, the wardrobe and its opt-in storage in IndexedDB, the language packs, and the service worker.
//
//   1. Start the server in mock mode:   node server.js          (no .env, so no credits can be spent)
//   2. node scripts/smoke-browser.mjs online  http://localhost:3000
//   3. node scripts/smoke-browser.mjs rack    http://localhost:3000
//   4. Stop the server.
//   5. node scripts/smoke-browser.mjs offline http://localhost:3000
//
// `online` and `rack` start from an empty browser profile. `offline` reuses the profile `online` left, so it shows
// what a returning visitor gets with no server: the app from the service worker's saved copy, the saved language
// and the saved wardrobe.
// `rack` puts four pieces on the rack, presses Try it on three times and counts the try-on requests the page makes
// (it must be three, one per press). It stands in for the body model, so it needs no photo of a person, and it
// refuses to run unless the server is in mock mode, because it does press Try it on.
// Settings: BROWSER (path to msedge/chrome), SMOKE_PROFILE (profile folder), CDP_PORT (default 9333).
// `online` and `offline` never press Try it on and never call the try-on API. Exit code 1 if any check fails.
import { spawn } from 'node:child_process';
import { existsSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';

const [, , phase, base = 'http://localhost:3000'] = process.argv;
if (!['online', 'offline', 'rack'].includes(phase)) {
  console.error('usage: node scripts/smoke-browser.mjs online|rack|offline [baseUrl]');
  process.exit(2);
}
if (phase === 'rack') {
  // This phase presses Try it on. Only a mock-mode server may be used, so no credit can be spent.
  const status = await fetch(`${base}/api/status`).then((r) => r.json()).catch(() => null);
  if (!status || status.mode !== 'mock') {
    console.error(`The rack check presses Try it on, so it only runs against a server in mock mode. ${base} answered mode "${status?.mode ?? 'none'}". Start the server without CLOTHSY_API_KEY.`);
    process.exit(2);
  }
}

const CANDIDATES = [
  process.env.BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
].filter(Boolean);
const browser = CANDIDATES.find((p) => existsSync(p));
if (!browser) { console.error('No Edge or Chrome found. Set BROWSER to its path.'); process.exit(2); }

const PORT = Number(process.env.CDP_PORT || 9333);
// `rack` has its own profile, so it does not wipe what `online` saved for `offline` to find.
const profile = process.env.SMOKE_PROFILE || path.join(os.tmpdir(), phase === 'rack' ? 'bumptrue-smoke-rack-profile' : 'bumptrue-smoke-profile');
if (phase !== 'offline') rmSync(profile, { recursive: true, force: true });

const results = [];
const log = (...a) => console.log(...a);
const check = (name, ok, detail = '') => { results.push(!!ok); log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`); };

const child = spawn(browser, [
  '--headless=new', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,1000', 'about:blank',
], { stdio: 'ignore' });

async function json(urlPath) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}${urlPath}`); if (r.ok) return r.json(); } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('The browser did not start.');
}

const problems = [];
let ws; let nextId = 1;
const pending = new Map();
const listeners = [];
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
async function ev(expression) {
  const r = await Promise.race([
    send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }),
    sleep(15000).then(() => { throw new Error(`The page stopped responding while running: ${expression.slice(0, 100)}`); }),
  ]);
  if (r.exceptionDetails) throw new Error(`Script failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value;
}
async function waitFor(expression, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await ev(expression)) return true; } catch { /* the page may be navigating */ }
    await sleep(150);
  }
  return false;
}
async function open(url) {
  const loaded = new Promise((resolve) => listeners.push((m) => { if (m.method === 'Page.loadEventFired') resolve(); }));
  await send('Page.navigate', { url });
  await Promise.race([loaded, sleep(15000)]);
}

const SET = `window.__set = (sel, v) => { const e = document.querySelector(sel); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }; 1`;
// Opening a database that does not exist would create it, so look first.
const DB = 'bumptrue-wardrobe';
const DB_NAMES = '(async () => (await indexedDB.databases()).map((d) => d.name))()';
const DB_ITEMS = `(async () => { if (!(await indexedDB.databases()).some((d) => d.name === '${DB}')) return []; return new Promise((res) => { const r = indexedDB.open('${DB}'); r.onsuccess = () => { const db = r.result; const q = db.transaction('items').objectStore('items').getAll(); q.onsuccess = () => { res(q.result.map((i) => i.name)); db.close(); }; q.onerror = () => res(['ERROR']); }; r.onerror = () => res(['ERROR']); }); })()`;
const FLAG = `localStorage.getItem('bumptrue.wardrobe-saved')`;
const hasDb = async () => (await ev(DB_NAMES)).includes(DB);
const tryText = (value) => JSON.stringify(value).slice(0, 220);

async function addItem(name, category) {
  await ev(`__set('#wd-name', ${JSON.stringify(name)}); __set('#wd-category', ${JSON.stringify(category)}); document.querySelector('#wd-form').requestSubmit(); 1`);
  await sleep(350);
}
const wardrobeCards = () => ev(`document.querySelectorAll('#wd-list > li.wd-item').length`);

async function online() {
  await open(`${base}/`);
  await waitFor(`document.documentElement.lang === 'en' && !!document.querySelector('#wd-list')`, 10000);
  await sleep(1500);
  await ev(SET);
  const title = await ev('document.title');
  check('the page loads and its script starts', title.startsWith('BumpTrue') && (await ev(`document.querySelector('#wd-category').options.length`)) >= 10, title);
  check('the wardrobe area has its five tabs', (await ev(`document.querySelectorAll('#platform [role="tab"]').length`)) === 5);

  const sw = await ev(`(async () => { const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 12000))]); return reg ? reg.active?.state : 'none'; })()`);
  check('the service worker is active', sw === 'activated', sw);
  await sleep(800);
  const caches = await ev(`(async () => { const out = {}; for (const k of await caches.keys()) out[k] = (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname); return out; })()`);
  const names = Object.keys(caches);
  const saved = names.length === 1 ? caches[names[0]] : [];
  check('one cache holds the app files', names.length === 1 && saved.length >= 50, `${names.join(',')} ${saved.length} files`);
  check('nothing from /api/ or models/ is cached', !saved.some((p) => p.includes('/api/') || p.includes('/models/')));

  let tabsOk = true;
  for (const t of ['wardrobe', 'outfits', 'capsule', 'shop', 'charts']) {
    await ev(`document.querySelector('#tab-${t}').click(); 1`);
    const visible = await ev(`[...document.querySelectorAll('#platform [role="tabpanel"]')].filter((p) => !p.hidden).map((p) => p.id)`);
    if (visible.length !== 1 || visible[0] !== `panel-${t}`) tabsOk = false;
  }
  check('each tab shows only its own panel', tabsOk);
  await ev(`document.querySelector('#tab-wardrobe').click(); document.querySelector('#tab-wardrobe').focus(); document.querySelector('#tab-wardrobe').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); 1`);
  check('the right arrow key moves focus to the next tab', (await ev('document.activeElement.id')) === 'tab-outfits', await ev('document.activeElement.id'));
  await ev(`document.querySelector('#tab-wardrobe').click(); 1`);

  check('no database exists before the shopper agrees to save', !(await hasDb()), tryText(await ev(DB_NAMES)));
  for (const [name, cat] of [['Navy wrap dress', 'dress'], ['Cotton tee', 'top'], ['Black leggings', 'leggings'], ['Grey cardigan', 'cardigan']]) await addItem(name, cat);
  check('items are listed', (await wardrobeCards()) === 4, await wardrobeCards());
  check('adding items without consent still creates no database and no flag', !(await hasDb()) && (await ev(FLAG)) === null);

  await ev(`document.querySelector('#wd-consent').click(); 1`);
  await waitFor(`${FLAG} === '1'`, 5000);
  await sleep(600);
  check('agreeing creates the database and the opt-in flag', (await hasDb()) && (await ev(FLAG)) === '1');
  await addItem('Black palazzo', 'palazzo');
  const stored = await ev(DB_ITEMS);
  check('items are written to the database after agreeing', stored.includes('Black palazzo'), tryText(stored));
  log(`       items added before agreeing ${stored.includes('Navy wrap dress') ? 'were' : 'were not'} saved with it`);

  await ev(`document.querySelector('#tab-outfits').click(); __set('#of-occasion', 'casual'); __set('#of-stage', 'pregnant'); document.querySelector('#of-form').requestSubmit(); 1`);
  await sleep(500);
  const outfits = await ev(`[...document.querySelectorAll('#of-list > li')].map((l) => l.textContent.replace(/\\s+/g, ' ').slice(0, 140))`);
  check('outfits are suggested from what is owned', outfits.length > 0, tryText(outfits.slice(0, 1)));

  await ev(`document.querySelector('#tab-shop').click(); __set('#sp-name', 'Feeding kurti with hidden zips'); __set('#sp-price', '899'); __set('#sp-currency', 'INR'); __set('#sp-notes', 'Soft cotton kurti with feeding zips'); document.querySelector('#shop-form').requestSubmit(); 1`);
  await sleep(500);
  await ev(`__set('#sp-name', 'Wrap maxi dress'); __set('#sp-price', '1500'); document.querySelector('#shop-form').requestSubmit(); 1`);
  await sleep(500);
  const shop = await ev(`[...document.querySelectorAll('#shop-list > li')].map((l) => l.textContent.replace(/\\s+/g, ' '))`);
  check('products added by hand reach the shopping list', shop.length === 2, tryText(shop.map((s) => s.slice(0, 60))));
  check('nursing access is read from the product text and labelled as such', /Nursing access: yes, from the product text/.test(shop[0] || ''));
  check('a product with no photo cannot be added to the try-on rack', await ev(`[...document.querySelectorAll('#shop-list button')].filter((b) => /try-on rack/.test(b.textContent)).every((b) => b.disabled)`));

  await ev(`document.querySelector('#tab-capsule').click(); __set('#cp-stage', 'nursing'); __set('#cp-budget', '5000'); document.querySelector('#cp-form').requestSubmit(); 1`);
  await sleep(500);
  const capsule = await ev(`document.querySelector('#cp-result').textContent.replace(/\\s+/g, ' ').slice(0, 300)`);
  check('the capsule plan produces a result', capsule.length > 20 && /Buy /.test(capsule), capsule.slice(0, 120));

  await ev(`document.querySelector('#tab-charts').click(); 1`);
  await sleep(300);
  const charts = await ev(`[...document.querySelector('#chart-select').options].map((o) => o.textContent)`);
  check('the built-in chart is listed as an example', charts.length >= 1 && /example/i.test(charts.join(' ')), tryText(charts));
  await ev(`__set('#chart-text', 'S 8-10 84-92 88-96 104\\nM 12-14 94-102 98-106 110\\nL 16-18 104-112 108-116 118'); document.querySelector('#chart-check').click(); 1`);
  await sleep(600);
  const draft = await ev(`({ rows: document.querySelectorAll('#chart-verify tbody tr').length, status: document.querySelector('#chart-status').textContent.slice(0, 120) })`);
  check('a pasted size table becomes a draft to verify, not a chart', draft.rows >= 3 && /Check every number/.test(draft.status), tryText(draft));

  // languages
  await ev(`document.querySelector('#tab-wardrobe').click(); 1`);
  const english = await ev(`document.querySelector('h1').textContent`);
  const inLang = async (code) => {
    await ev(`__set('#language', '${code}'); 1`);
    await waitFor(`document.documentElement.lang === '${code}'`, 5000);
    await sleep(800);
    return ev(`({ h1: document.querySelector('h1').textContent, title: document.title, lang: document.documentElement.lang, tab: document.querySelector('#tab-wardrobe').textContent, brand: document.querySelector('.brand').textContent, placeholder: document.querySelector('#wd-name').placeholder, option: document.querySelector('#of-occasion').options[0].textContent, saved: localStorage.getItem('bumptrue.lang') })`);
  };
  const hi = await inLang('hi');
  const deva = /[\u0900-\u097F]/;
  check('Hindi changes the heading, tab title, tab, placeholder, select options and lang attribute',
    [hi.h1, hi.title, hi.tab, hi.placeholder, hi.option].every((s) => deva.test(s)) && hi.lang === 'hi' && hi.saved === 'hi', tryText(hi));
  check('the brand name is left as it is', hi.brand === 'BumpTrue', hi.brand);
  const bn = await inLang('bn');
  check('Bengali changes the heading and the tab title', /[\u0980-\u09FF]/.test(bn.h1) && /[\u0980-\u09FF]/.test(bn.title), tryText({ h1: bn.h1 }));
  const back = await inLang('en');
  check('switching back restores the exact English text', back.h1 === english && back.tab === 'Wardrobe' && back.title.startsWith('BumpTrue: maternity'), tryText(back));
  await inLang('hi'); // leave Hindi saved, so the offline phase can show it comes back
}

async function offline() {
  await open(`${base}/`);
  await waitFor(`!!document.querySelector('#wd-list')`, 10000);
  await sleep(2000);
  await ev(SET);
  const page = await ev(`({ title: document.title, lang: document.documentElement.lang, controlled: !!navigator.serviceWorker.controller, consent: document.querySelector('#wd-consent').checked })`);
  check('the app opens with the server off, from the saved copy', page.title.startsWith('BumpTrue'), tryText(page));
  check('the page is controlled by the service worker', page.controlled);
  check('the saved language is applied', page.lang === 'hi' && /[\u0900-\u097F]/.test(page.title), page.lang);
  const cards = await wardrobeCards();
  const stored = await ev(DB_ITEMS);
  check('the saved wardrobe comes back from this device', cards >= 1 && page.consent === true && stored.length === cards, tryText({ cards, consent: page.consent, stored }));
  const api = await ev(`(async () => { try { const r = await fetch('api/status'); return 'status ' + r.status; } catch { return 'network error'; } })()`);
  check('an API call fails offline instead of being answered from a cache', api === 'network error', api);

  await ev(`document.querySelector('#wd-consent').click(); 1`);
  await waitFor(`${FLAG} === null`, 5000);
  await sleep(700);
  check('turning saving off erases the database and the flag', !(await hasDb()) && (await ev(FLAG)) === null);
  await addItem('One more', 'top');
  await ev(`document.querySelector('#wd-consent').click(); 1`);
  await waitFor(`${FLAG} === '1'`, 5000);
  await sleep(500);
  check('turning it on again saves again', (await hasDb()) && (await ev(DB_ITEMS)).includes('One more'));
  await ev(`document.querySelector('#wd-delete').click(); 1`); // the confirmation dialog is accepted by the handler above
  await waitFor(`document.querySelectorAll('#wd-list > li.wd-item').length === 0`, 5000);
  await sleep(700);
  const after = { cards: await wardrobeCards(), database: await hasDb(), flag: await ev(FLAG), consent: await ev(`document.querySelector('#wd-consent').checked`) };
  check('Delete my wardrobe empties the list, the database, the flag and the checkbox', after.cards === 0 && !after.database && after.flag === null && after.consent === false, tryText(after));
}

// ---------- rack: one press runs one piece, so it makes one try-on request ----------

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
// A small RGB picture made here, so the test needs no photo of anyone. pixel(x, y) returns [r, g, b].
function png(width, height, pixel) {
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * row + 1 + x * 3);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8; // bit depth
  head[9] = 2; // RGB
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', head), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

// Runs before the page's own scripts. It records the title of every try-on request the page makes, and defines a
// stand-in for the body model: the same pose and outline for any picture, built like the ones in tests/shape.test.js.
const STAND_IN = `(() => {
  globalThis.__tryonCalls = [];
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, init) => {
    try {
      const url = typeof input === 'string' ? input : input.url;
      if (/(^|\\/)api\\/tryon(\\?|$)/.test(url) && init && init.method === 'POST') globalThis.__tryonCalls.push(JSON.parse(init.body).title);
    } catch { /* not a try-on call */ }
    return realFetch(input, init);
  };
  const point = (x, y) => ({ x: x / 1000, y: y / 1500, z: 0, visibility: 0.99 });
  globalThis.__standIn = async (canvas) => {
    const lm = Array.from({ length: 33 }, () => point(500, 200));
    const at = { 0: [500, 150], 11: [420, 350], 12: [580, 350], 13: [380, 500], 14: [620, 500], 15: [300, 650], 16: [700, 650], 23: [450, 700], 24: [550, 700], 25: [455, 1000], 26: [545, 1000], 27: [455, 1350], 28: [545, 1350] };
    for (const [i, [x, y]] of Object.entries(at)) lm[i] = point(x, y);
    const mw = 400;
    const mh = 600;
    const data = new Float32Array(mw * mh);
    const shoulderY = 140;
    const hipY = 280;
    for (let y = shoulderY - 10; y < hipY + 40; y++) {
      const f = (y - shoulderY) / (hipY - shoulderY);
      const w = f >= 0.6 && f <= 0.95 ? 90 : f > 0.95 ? 77 : 64;
      const left = Math.round(200 - w / 2);
      for (let x = left; x < left + w; x++) data[y * mw + x] = 1;
    }
    const W = canvas.width;
    const H = canvas.height;
    return { width: W, height: H, raw: [lm], poses: [lm.map((p) => ({ x: p.x * W, y: p.y * H, z: 0, visibility: p.visibility }))], masks: [{ width: mw, height: mh, data }] };
  };
})();`;

// Serves vision.js with two hooks added, so the page uses the stand-in instead of downloading the body model.
async function patchVision(requestId) {
  try {
    const { body, base64Encoded } = await send('Fetch.getResponseBody', { requestId });
    let src = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
    const hooks = [
      ['export function loadBodyModel() {', 'if (globalThis.__standIn) return Promise.resolve(null);'],
      ['export async function analyze(canvas) {', 'if (globalThis.__standIn) return globalThis.__standIn(canvas);'],
    ];
    for (const [head, add] of hooks) {
      if (!src.includes(head)) throw new Error(`vision.js no longer contains "${head}", so the stand-in needs updating`);
      src = src.replace(head, `${head}\n  ${add}`);
    }
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }, { name: 'Cache-Control', value: 'no-store' }],
      body: Buffer.from(src, 'utf8').toString('base64'),
    });
  } catch (err) {
    problems.push(`stand-in: ${err.message}`);
    await send('Fetch.continueRequest', { requestId }).catch(() => {});
  }
}

async function rack() {
  const dir = path.join(os.tmpdir(), 'bumptrue-smoke-pieces');
  mkdirSync(dir, { recursive: true });
  const noise = (x, y) => ((x * 73856093) ^ (y * 19349663)) & 31;
  const person = path.join(dir, 'person.png');
  writeFileSync(person, png(480, 720, (x, y) => [170 + noise(x, y), 165 + noise(y, x), 160 + noise(x, x + y)]));
  const pieces = [['dress-one', [190, 60, 90]], ['dress-two', [40, 80, 160]], ['dress-three', [30, 130, 90]], ['dress-four', [200, 150, 30]]];
  const files = pieces.map(([name, [r, g, b]]) => {
    const file = path.join(dir, `${name}.png`);
    writeFileSync(file, png(240, 320, (x, y) => { const n = noise(x, y); return [Math.min(255, r + n), Math.min(255, g + n), Math.min(255, b + n)]; }));
    return file;
  });

  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: STAND_IN });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/js/vision.js*', requestStage: 'Response' }] });
  listeners.push((m) => { if (m.method === 'Fetch.requestPaused') patchVision(m.params.requestId); });
  await send('DOM.enable');

  await open(`${base}/`);
  await waitFor(`!!document.querySelector('#consent-go')`, 10000);
  await ev(`document.querySelector('#c-adult').click(); document.querySelector('#c-photo').click(); document.querySelector('#consent-go').click(); 1`);
  await waitFor(`!document.querySelector('#app').hidden`, 5000);
  const { root } = await send('DOM.getDocument', { depth: 0 });
  const attach = async (selector, paths) => {
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
    await send('DOM.setFileInputFiles', { nodeId, files: paths });
  };

  await attach('#person-file', [person]);
  const photoPassed = await waitFor(`document.querySelectorAll('#photo-checks li').length > 0 && !document.querySelector('#photo-checks li.block')`, 15000);
  check('the photo check passes with the stand-in body model', photoPassed, tryText(await ev(`[...document.querySelectorAll('#photo-checks li')].map((l) => l.textContent)`)));

  await attach('#garment-file', files);
  await waitFor(`document.querySelectorAll('#rack-list > li.rack-item').length === 4`, 15000);
  await sleep(1500); // the pieces are classified in a worker, and the list is drawn again when that finishes
  const calls = () => ev('__tryonCalls');
  const picks = () => ev(`[...document.querySelectorAll('input[name="tryon-piece"]')].map((r) => r.checked)`);
  const hint = () => ev(`document.querySelector('#tryon-hint').textContent.replace(/\\s+/g, ' ')`);
  const cards = () => ev(`document.querySelectorAll('#rack-results > li.rack-card').length`);
  const goDisabled = () => ev(`document.querySelector('#tryon-go').disabled`);
  check('four pieces are on the rack and nothing has been sent yet', (await ev(`document.querySelectorAll('#rack-list > li.rack-item').length`)) === 4 && (await calls()).length === 0);
  check('the newest piece is the one picked for Try it on', JSON.stringify(await picks()) === '[false,false,false,true]', JSON.stringify(await picks()));
  check('the hint names that piece and says one credit', /^Tries on only dress four and uses one try-on credit\./.test(await hint()), (await hint()).slice(0, 90));
  check('Try it on is ready', (await goDisabled()) === false);

  // One press, one piece.
  const press = async (sent, shown) => {
    await ev(`document.querySelector('#tryon-go').click(); 1`);
    return waitFor(`__tryonCalls.length === ${sent} && document.querySelector('#progress').hidden && document.querySelectorAll('#rack-results > li.rack-card').length === ${shown} && !document.querySelector('#rack-results .spinner')`, 30000);
  };
  check('the first press finishes', await press(1, 1), tryText(await calls()));
  check('four pieces on the rack, one try-on request, for the newest piece', JSON.stringify(await calls()) === '["dress four"]', tryText(await calls()));
  check('that piece cannot be run again by accident', (await goDisabled()) === true && /^dress four has already been tried on, so there is no credit to spend/.test(await hint()), (await hint()).slice(0, 90));
  check('one result is not ranked or called best', (await ev(`document.querySelector('#rack-tools').hidden`)) === true && !(await ev(`document.querySelector('#rack-results').textContent.includes('Best pick')`)));

  await ev(`document.querySelectorAll('input[name="tryon-piece"]')[1].click(); 1`);
  check('picking another piece changes what the hint says and marks it', /^Tries on only dress two and uses one try-on credit\./.test(await hint()) && JSON.stringify(await ev(`[...document.querySelectorAll('#rack-list > li.rack-item')].map((l) => l.classList.contains('selected'))`)) === '[false,true,false,false]', (await hint()).slice(0, 60));
  check('the second press finishes', await press(2, 2), tryText(await calls()));
  check('the second request was for the piece she picked', JSON.stringify(await calls()) === '["dress four","dress two"]', tryText(await calls()));
  check('two results are ranked and can be compared', (await ev(`document.querySelector('#rack-tools').hidden`)) === false && (await ev(`document.querySelector('#rack-results').textContent`)).includes('1. '));

  await ev(`document.querySelector('#tryon-go').click(); 1`);
  await sleep(800);
  check('pressing Try it on for a piece that is already done sends nothing', (await calls()).length === 2, tryText(await calls()));

  await ev(`document.querySelectorAll('#rack-list .rack-remove')[1].click(); 1`); // dress two
  await sleep(500);
  check('removing a piece removes its result, and the pick falls back to the newest piece', (await cards()) === 1 && JSON.stringify(await picks()) === '[false,false,true]' && /^dress four has already been tried on/.test(await hint()), `${await cards()} result, ${await hint()}`.slice(0, 120));

  await ev(`document.querySelectorAll('input[name="tryon-piece"]')[0].click(); 1`); // dress one
  check('the third press finishes', await press(3, 2), tryText(await calls()));
  check('three presses made three requests, with four pieces on the rack', JSON.stringify(await calls()) === '["dress four","dress two","dress one"]', tryText(await calls()));

  // With one piece left the full single-piece view is used, and it still works.
  await ev(`document.querySelectorAll('#rack-list .rack-remove')[1].click(); 1`); // dress three
  await sleep(300);
  await ev(`document.querySelectorAll('#rack-list .rack-remove')[1].click(); 1`); // dress four
  await sleep(500);
  check('one piece left: no pick buttons, and Try it on is ready again', (await ev(`document.querySelectorAll('input[name="tryon-piece"]').length`)) === 0 && (await goDisabled()) === false);
  await ev(`document.querySelector('#tryon-go').click(); 1`);
  const single = await waitFor(`__tryonCalls.length === 4 && document.querySelector('#progress').hidden && !document.querySelector('#verdict').hidden`, 30000);
  check('with one piece the detailed single view still appears, from one request', single && (await calls()).length === 4 && /shape was kept/i.test(await ev(`document.querySelector('#verdict').textContent`)), tryText(await ev(`document.querySelector('#verdict').textContent`)));
}

try {
  const page = (await json('/json/list')).find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('Could not connect to the browser.')); });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
      return;
    }
    if (m.method === 'Runtime.exceptionThrown') problems.push(`exception: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) problems.push(`console ${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
    if (m.method === 'Log.entryAdded' && ['error', 'warning'].includes(m.params.entry.level)) problems.push(`${m.params.entry.level}: ${m.params.entry.text} ${m.params.entry.url || ''}`);
    if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    listeners.forEach((fn) => fn(m));
  };
  for (const domain of ['Runtime', 'Page', 'Log', 'Network']) await send(`${domain}.enable`);
  if (phase === 'online') await online();
  else if (phase === 'rack') await rack();
  else await offline();

  // With the server off, the page's own start-up call to /api/status is refused. That is expected, so it is not counted.
  const unexpected = problems.filter((p) => !(phase === 'offline' && /ERR_CONNECTION_REFUSED/.test(p)));
  log(`\nconsole and log problems: ${unexpected.length}`);
  unexpected.slice(0, 20).forEach((p) => log(`   ${p.slice(0, 300)}`));
  if (unexpected.length) results.push(false);
  log(`\n${results.filter(Boolean).length} passed, ${results.filter((r) => !r).length} failed`);
  await send('Browser.close').catch(() => {});
} catch (err) {
  log('The smoke test could not finish:', err.message);
  results.push(false);
} finally {
  await sleep(500);
  child.kill();
  try { if (phase !== 'online') rmSync(profile, { recursive: true, force: true }); } catch { /* the browser may still hold files */ }
  try { rmSync(path.join(os.tmpdir(), 'bumptrue-smoke-pieces'), { recursive: true, force: true }); } catch { /* nothing to remove */ }
  process.exit(results.length && results.every(Boolean) ? 0 : 1);
}
