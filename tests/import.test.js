import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { isPublicAddress, validateUrl, safeFetch, FetchError } from '../server/safe-fetch.js';
import { parseRobots, isAllowed, createRobotsChecker } from '../server/robots.js';
import { extractProduct, parsePrice, decodeEntities } from '../server/product-extract.js';
import { createImporter, buildPurchaseLink, parseAffiliateConfig, ImportError, USER_AGENT, AFFILIATE_DISCLOSURE } from '../server/importer.js';
import { createApp } from '../server/app.js';

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const stop = async () => {
    const closed = new Promise((r) => server.close(r));
    server.closeAllConnections();
    await closed;
  };
  return { server, port, base: `http://127.0.0.1:${port}`, stop };
}
const rejects = (promise, code) => assert.rejects(promise, (e) => e.code === code, `expected ${code}`);

test('private, loopback, link-local and reserved addresses are never public', () => {
  const blocked = ['127.0.0.1', '127.8.8.8', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0',
    '100.64.0.1', '224.0.0.1', '255.255.255.255', '192.0.2.1', '198.18.0.1', '::', '::1', 'fe80::1', 'fc00::1', 'fd12:3456::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::1', '2001:db8::1', '2002:7f00:1::', 'ff02::1', 'not-an-ip', ''];
  for (const ip of blocked) assert.equal(isPublicAddress(ip), false, ip);
  const open = ['8.8.8.8', '93.184.216.34', '172.32.0.1', '172.15.255.255', '11.0.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'];
  for (const ip of open) assert.equal(isPublicAddress(ip), true, ip);
});

test('web addresses are checked before anything is fetched', () => {
  const bad = {
    'file:///etc/passwd': /http and https/, 'ftp://example.com/x': /http and https/, 'javascript:alert(1)': /http and https/,
    'http://user:pw@example.com/': /user name/, 'http://example.com:8080/': /standard web ports/, 'http://example.com:22/': /standard web ports/,
    'http://localhost/': /not a public website/, 'http://printer/': /not a public website/, 'http://metadata.google.internal/': /not a public website/,
    'http://127.0.0.1/': /private or reserved/, 'http://[::1]/': /private or reserved/, 'http://2130706433/': /private or reserved/,
    'http://0x7f.1/': /private or reserved/, 'http://169.254.169.254/latest/meta-data/': /private or reserved/, 'not a url': /not a valid web address/,
  };
  for (const [url, why] of Object.entries(bad)) {
    const r = validateUrl(url);
    assert.equal(r.ok, false, url);
    assert.match(r.error, why, url);
  }
  const ok = validateUrl('https://shop.example.com/p/1#frag');
  assert.equal(ok.ok, true);
  assert.equal(ok.url.hash, '');
});

test('a fetch returns the body and type, and follows redirects', async () => {
  const s = await listen((req, res) => {
    if (req.url === '/a') { res.writeHead(302, { Location: '/b' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<p>hello</p>');
  });
  try {
    const open = { isAddressAllowed: () => true, ports: [s.port] };
    const r = await safeFetch(`${s.base}/a`, open);
    assert.equal(r.status, 200);
    assert.equal(r.type, 'text/html');
    assert.equal(r.body.toString(), '<p>hello</p>');
    assert.equal(r.url, `${s.base}/b`);
    // The default rules refuse a loopback server outright.
    await rejects(safeFetch(`${s.base}/a`), 'BLOCKED_URL');
  } finally { await s.stop(); }
});

test('redirects are checked at every hop, and loops stop', async () => {
  const s = await listen((req, res) => {
    const to = { '/file': 'file:///etc/passwd', '/meta': 'http://169.254.169.254/latest/', '/loop': '/loop' }[req.url];
    res.writeHead(302, { Location: to }); res.end();
  });
  try {
    const open = { isAddressAllowed: (ip) => ip.startsWith('127.'), ports: [s.port] };
    await rejects(safeFetch(`${s.base}/file`, open), 'BLOCKED_URL');
    await rejects(safeFetch(`${s.base}/meta`, open), 'BLOCKED_URL');
    await rejects(safeFetch(`${s.base}/loop`, open), 'TOO_MANY_REDIRECTS');
  } finally { await s.stop(); }
});

test('size, time and type limits are enforced while reading', async () => {
  const s = await listen((req, res) => {
    if (req.url === '/big-declared') { res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': '5000000' }); return res.end('x'); }
    if (req.url === '/big-chunked') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      const timer = setInterval(() => res.write('x'.repeat(100_000)), 1);
      res.on('close', () => clearInterval(timer));
      return undefined;
    }
    if (req.url === '/slow') return undefined; // never answers
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    return res.end('binary');
  });
  try {
    const open = { isAddressAllowed: () => true, ports: [s.port] };
    await rejects(safeFetch(`${s.base}/big-declared`, { ...open, maxBytes: 1000 }), 'TOO_LARGE');
    await rejects(safeFetch(`${s.base}/big-chunked`, { ...open, maxBytes: 250_000 }), 'TOO_LARGE');
    await rejects(safeFetch(`${s.base}/slow`, { ...open, timeoutMs: 150 }), 'TIMEOUT');
    await rejects(safeFetch(`${s.base}/bin`, { ...open, accept: /^text\// }), 'WRONG_TYPE');
  } finally { await s.stop(); }
});

test('a name that resolves to a private address is stopped when connecting (DNS rebinding)', async () => {
  const s = await listen((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('secret'); });
  try {
    const to = (...addresses) => (host, opts, cb) => cb(null, addresses.map((address) => ({ address, family: 4 })));
    // Default rules: the name looks public but answers 127.0.0.1.
    await rejects(safeFetch(`http://shop.example:${s.port}/`, { resolver: to('127.0.0.1'), ports: [s.port] }), 'BLOCKED_ADDRESS');
    // One private answer among public ones is still refused.
    await rejects(safeFetch(`http://shop.example:${s.port}/`, { resolver: to('8.8.8.8', '10.0.0.5'), ports: [s.port] }), 'BLOCKED_ADDRESS');
    // And when the rules allow it, the same name connects, so the block really came from the check.
    const r = await safeFetch(`http://shop.example:${s.port}/`, { resolver: to('127.0.0.1'), isAddressAllowed: () => true, ports: [s.port] });
    assert.equal(r.body.toString(), 'secret');
  } finally { await s.stop(); }
});

test('robots.txt rules: most specific path wins, wildcards, our own agent, empty means allowed', () => {
  const groups = parseRobots(`
    User-agent: *
    Disallow: /private
    Disallow: /*.pdf$
    Allow: /private/public
    # a comment
    User-agent: BumpTrueBot
    Disallow: /products/secret
  `);
  assert.equal(isAllowed(groups, 'Other/1', '/shop'), true);
  assert.equal(isAllowed(groups, 'Other/1', '/private/x'), false);
  assert.equal(isAllowed(groups, 'Other/1', '/private/public/y'), true);
  assert.equal(isAllowed(groups, 'Other/1', '/files/a.pdf'), false);
  assert.equal(isAllowed(groups, 'Other/1', '/files/a.pdf?x=1'), true); // "$" anchors the end
  assert.equal(isAllowed(groups, 'BumpTrueBot/1.0', '/products/secret'), false);
  assert.equal(isAllowed(groups, 'BumpTrueBot/1.0', '/private/x'), true); // its own group replaces "*"
  assert.equal(isAllowed(parseRobots('User-agent: *\nDisallow:'), 'x', '/anything'), true);
  assert.equal(isAllowed(parseRobots('User-agent: *\nDisallow: /'), 'x', '/anything'), false);
  assert.equal(isAllowed([], 'x', '/anything'), true);
});

test('the robots checker caches, treats 404 as open, 5xx as closed, and passes real errors up', async () => {
  let calls = 0;
  const reply = (status, body = '') => async () => { calls++; return { status, body: Buffer.from(body), url: '', type: 'text/plain', headers: {} }; };
  const check = (fetcher, now = () => 0) => createRobotsChecker({ fetcher, userAgent: 'BumpTrueBot/1.0', now, ttlMs: 1000 });
  const disallow = check(reply(200, 'User-agent: *\nDisallow: /p'));
  assert.equal(await disallow('https://a.example/p/1'), false);
  assert.equal(await disallow('https://a.example/other'), true);
  assert.equal(calls, 1); // one robots.txt fetch for two checks
  assert.equal(await check(reply(404))('https://a.example/p'), true);
  assert.equal(await check(reply(503))('https://a.example/p'), false);
  const failing = check(async () => { throw new FetchError('TIMEOUT', 'slow'); });
  await rejects(failing('https://a.example/p'), 'TIMEOUT');
  let t = 0;
  const aging = check(reply(200, 'User-agent: *\nDisallow:'), () => t);
  calls = 0;
  await aging('https://b.example/x'); await aging('https://b.example/y');
  assert.equal(calls, 1);
  t = 5000;
  await aging('https://b.example/z');
  assert.equal(calls, 2); // the cached answer expired
});

const PAGE = `<!doctype html><html><head><title>Ignored</title>
<script type="application/ld+json">{ "@context": "https://schema.org", "@graph": [
  { "@type": "WebSite", "name": "Shop" },
  { "@type": "Product", "name": "Wrap &amp; Feed Dress", "brand": { "@type": "Brand", "name": "Example" },
    "description": "<b>Nursing</b> friendly wrap dress with hidden feeding zips.", "image": ["/img/dress.jpg", "https://cdn.example/other.jpg"],
    "color": "Navy", "material": "95% cotton, 5% elastane",
    "hasVariant": [{ "@type": "Product", "size": "S" }, { "@type": "Product", "size": "M" }],
    "additionalProperty": [{ "name": "Size", "value": "L" }],
    "offers": { "@type": "Offer", "price": "1,299.00", "priceCurrency": "inr", "availability": "https://schema.org/InStock", "url": "/p/dress" } }
] }</script>
<script type="application/ld+json">{ broken json</script></head><body>x</body></html>`;

test('product facts come from the page\'s own structured data', () => {
  const { found, source, product } = extractProduct(PAGE, 'https://shop.example/p/dress?utm=1');
  assert.equal(found, true);
  assert.equal(source, 'json-ld');
  assert.equal(product.name, 'Wrap & Feed Dress');
  assert.equal(product.brand, 'Example');
  assert.equal(product.price, 1299);
  assert.equal(product.currency, 'INR');
  assert.equal(product.imageUrl, 'https://shop.example/img/dress.jpg');
  assert.equal(product.url, 'https://shop.example/p/dress');
  assert.equal(product.composition, '95% cotton, 5% elastane');
  assert.deepEqual(product.sizes, ['S', 'M', 'L']);
  assert.equal(product.availability, 'InStock');
  assert.doesNotMatch(product.description, /<b>/);
});

test('without JSON-LD it falls back to Open Graph, then the title, then nothing', () => {
  const og = extractProduct('<head><meta property="og:title" content="Kurti &quot;Rose&quot;"><meta property="og:image" content="//cdn.example/k.jpg"><meta property="product:price:amount" content="799"><meta property="product:price:currency" content="INR"></head>', 'https://shop.example/k');
  assert.equal(og.source, 'open-graph');
  assert.equal(og.product.name, 'Kurti "Rose"');
  assert.equal(og.product.price, 799);
  assert.equal(og.product.imageUrl, 'https://cdn.example/k.jpg');
  const title = extractProduct('<title> Plain page </title>', 'https://x.example/');
  assert.equal(title.source, 'html-title');
  assert.equal(title.product.price, null);
  assert.equal(extractProduct('<p>nothing</p>', 'https://x.example/').found, false);
  assert.equal(extractProduct('<meta property="og:image" content="javascript:alert(1)"><title>T</title>', 'https://x.example/').product.imageUrl, '');
});

test('prices and entities are read carefully', () => {
  assert.equal(parsePrice('1,299.00'), 1299);
  assert.equal(parsePrice('1.299,00'), 1299);
  assert.equal(parsePrice('₹1299'), 1299);
  assert.equal(parsePrice('12,50'), 12.5);
  assert.equal(parsePrice('1,299'), 1299);
  assert.equal(parsePrice(49.9), 49.9);
  assert.equal(parsePrice('free'), null);
  assert.equal(parsePrice(-1), null);
  assert.equal(decodeEntities('a &amp; b &#65; &#x42; &bogus; &#99999999;'), 'a & b A B &bogus; &#99999999;');
});

test('affiliate links are added only for configured shops and always disclosed', () => {
  const cfg = parseAffiliateConfig('{"shop.example":"ref=bump123&campaign=maternity","bad.example":"x y=1","evil.example":"a=<script>"}');
  assert.deepEqual(Object.keys(cfg), ['shop.example']);
  const a = buildPurchaseLink('https://www.shop.example/p/1?color=navy', cfg);
  assert.equal(a.affiliate, true);
  assert.equal(a.disclosure, AFFILIATE_DISCLOSURE);
  const u = new URL(a.url);
  assert.equal(u.searchParams.get('ref'), 'bump123');
  assert.equal(u.searchParams.get('color'), 'navy');
  const plain = buildPurchaseLink('https://other.example/p', cfg);
  assert.deepEqual(plain, { url: 'https://other.example/p', affiliate: false, disclosure: '' });
  assert.equal(buildPurchaseLink('javascript:alert(1)', cfg).url, '');
  assert.deepEqual(parseAffiliateConfig('not json'), {});
  assert.deepEqual(parseAffiliateConfig(''), {});
});

function stubFetcher(routes, seen = []) {
  return async (url, options) => {
    seen.push({ url, options });
    const path = new URL(url).pathname;
    const hit = routes[path];
    if (!hit) return { status: 404, body: Buffer.from(''), type: 'text/html', url, headers: {} };
    if (hit instanceof Error) throw hit;
    return { status: 200, type: 'text/html', url, headers: {}, ...hit, body: Buffer.isBuffer(hit.body) ? hit.body : Buffer.from(hit.body) };
  };
}

test('importing a page honours robots.txt, reports what was missing and finds nursing features', async () => {
  const seen = [];
  const importer = createImporter({
    fetcher: stubFetcher({ '/robots.txt': { body: 'User-agent: *\nDisallow: /members', type: 'text/plain' }, '/p/dress': { body: PAGE }, '/members/x': { body: PAGE } }, seen),
    affiliate: parseAffiliateConfig('{"shop.example":"ref=abc"}'),
  });
  const r = await importer.importUrl('https://shop.example/p/dress');
  assert.equal(r.source, 'json-ld');
  assert.equal(r.product.name, 'Wrap & Feed Dress');
  assert.equal(r.purchase.affiliate, true);
  assert.match(r.purchase.url, /ref=abc/);
  assert.equal(r.nursing.access, 'yes');
  assert.equal(r.nursing.verified, false);
  assert.deepEqual(r.warnings, []);
  assert.ok(seen.every((s) => s.options.headers['User-Agent'] === USER_AGENT));
  await assert.rejects(importer.importUrl('https://shop.example/members/x'), (e) => e instanceof ImportError && e.status === 403 && e.code === 'ROBOTS');
  await assert.rejects(importer.importUrl('https://shop.example/nothing'), (e) => e.status === 502);
});

test('a page with little data is imported with clear warnings, and bad pages are refused', async () => {
  const importer = createImporter({
    fetcher: stubFetcher({
      '/thin': { body: '<meta property="og:title" content="Plain tee">' },
      '/none': { body: '<p>nothing</p>' },
      '/blocked': new FetchError('BLOCKED_ADDRESS', 'private'),
    }),
  });
  const r = await importer.importUrl('https://shop.example/thin');
  assert.equal(r.source, 'open-graph');
  assert.equal(r.purchase.affiliate, false);
  assert.equal(r.warnings.length, 3);
  assert.match(r.warnings.join(' '), /no structured product data.*No price.*No fabric/s);
  await assert.rejects(importer.importUrl('https://shop.example/none'), (e) => e.status === 422 && e.code === 'NO_DATA');
  await assert.rejects(importer.importUrl('https://shop.example/blocked'), (e) => e.status === 400 && e.code === 'BLOCKED_ADDRESS');
});

test('product images are checked by their first bytes and returned as data URLs', async () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(20)]);
  const importer = createImporter({
    fetcher: stubFetcher({
      '/a.jpg': { body: jpeg, type: 'image/jpeg' }, '/b.png': { body: png, type: 'image/png' }, '/c.webp': { body: webp, type: 'image/webp' },
      '/fake.jpg': { body: Buffer.from('<html>not an image</html>'), type: 'image/jpeg' },
    }),
  });
  assert.equal((await importer.importImage('https://shop.example/a.jpg')).type, 'image/jpeg');
  assert.equal((await importer.importImage('https://shop.example/b.png')).type, 'image/png');
  const w = await importer.importImage('https://shop.example/c.webp');
  assert.equal(w.type, 'image/webp');
  assert.match(w.dataUrl, /^data:image\/webp;base64,/);
  await assert.rejects(importer.importImage('https://shop.example/fake.jpg'), (e) => e.status === 415 && e.code === 'BAD_IMAGE');
});

async function appWith(env, importer) {
  const app = createApp(env, { importer, mockDelayMs: 1 });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const stop = async () => { const closed = new Promise((r) => app.server.close(r)); app.server.closeAllConnections(); await closed; };
  return { ...app, base, stop };
}
const SID = 'import-session-0123456789';
const call = (base, path, body, headers = {}) => fetch(base + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Session-Id': SID, ...headers }, body: JSON.stringify(body),
});

test('the import routes need a session, cap each session, and report the importer\'s own errors', async () => {
  const importer = {
    async importUrl(url) {
      if (url.includes('robots')) throw new ImportError(403, 'ROBOTS', 'Site says no.');
      return { source: 'json-ld', product: { name: 'Dress' }, purchase: { url, affiliate: false, disclosure: '' }, nursing: { access: 'unknown' }, warnings: [] };
    },
    async importImage() { return { type: 'image/png', bytes: 3, dataUrl: 'data:image/png;base64,AAAA' }; },
  };
  const a = await appWith({ MAX_IMPORTS_PER_SESSION: '3' }, importer);
  try {
    const status = await (await fetch(`${a.base}/api/status`)).json();
    assert.equal(status.capabilities.productImport, true);
    const noSession = await fetch(`${a.base}/api/import/url`, { method: 'POST', body: JSON.stringify({ url: 'https://x.example/p' }) });
    assert.equal(noSession.status, 400);
    assert.equal((await call(a.base, '/api/import/url', {})).status, 400);
    const ok = await call(a.base, '/api/import/url', { url: 'https://x.example/p' });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).product.name, 'Dress');
    const refused = await call(a.base, '/api/import/url', { url: 'https://x.example/robots' });
    assert.equal(refused.status, 403);
    assert.equal((await refused.json()).code, 'ROBOTS');
    const img = await call(a.base, '/api/import/image', { url: 'https://x.example/i.png' });
    assert.equal((await img.json()).dataUrl, 'data:image/png;base64,AAAA');
    const capped = await call(a.base, '/api/import/url', { url: 'https://x.example/p' });
    assert.equal(capped.status, 429);
    assert.equal((await capped.json()).code, 'IMPORT_LIMIT');
    assert.equal(a.imports.get(SID).count, 3);
    await call(a.base, '/api/session/end', {});
    assert.equal(a.imports.has(SID), false); // ending the session resets the counter
    assert.equal((await call(a.base, '/api/import/url', { url: 'https://x.example/p' })).status, 200);
  } finally { await a.stop(); }
});

test('import can be turned off, and in live mode it needs the access code', async () => {
  const importer = { async importUrl() { return { product: {}, warnings: [] }; }, async importImage() { return {}; } };
  const off = await appWith({ IMPORT_ENABLED: '0' }, importer);
  try {
    assert.equal((await call(off.base, '/api/import/url', { url: 'https://x.example/p' })).status, 404);
    assert.equal((await (await fetch(`${off.base}/api/status`)).json()).capabilities.productImport, false);
  } finally { await off.stop(); }
  const live = createApp({ CLOTHSY_API_KEY: 'k', LIVE_ACCESS_CODE: 'secret' }, {
    importer, fetchImpl: async () => new Response(JSON.stringify({ credits: 5 }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  await new Promise((r) => live.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${live.server.address().port}`;
  try {
    assert.equal((await call(base, '/api/import/url', { url: 'https://x.example/p' })).status, 403);
    assert.equal((await call(base, '/api/import/url', { url: 'https://x.example/p' }, { 'X-Access-Code': 'secret' })).status, 200);
  } finally {
    const closed = new Promise((r) => live.server.close(r));
    live.server.closeAllConnections();
    await closed;
  }
});
