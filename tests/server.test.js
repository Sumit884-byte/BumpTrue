import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, SESSION_TTL_MS } from '../server/app.js';

// 1×1 JPEG
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
const GARMENT = `data:image/jpeg;base64,${Buffer.from('garment').toString('base64')}`;
const SID = 'test-session-0123456789';

async function start(env, opts) {
  const app = createApp(env, { mockDelayMs: 10, ...opts });
  const { server } = app;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { ...app, server, base };
}

const post = (base, path, body, headers = {}) => fetch(base + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Session-Id': SID, ...headers },
  body: JSON.stringify(body),
});

async function stop(server) {
  const closed = new Promise((resolve) => server.close(resolve));
  server.closeAllConnections();
  await closed;
}

test('mock mode: status, try-on, cache, consent, end session', async () => {
  const { server, base } = await start({});
  try {
    const status = await (await fetch(base + '/api/status')).json();
    assert.equal(status.mode, 'mock');

    const noConsent = await post(base, '/api/tryon', { person: JPEG, garment: JPEG });
    assert.equal(noConsent.status, 403);

    const r1 = await (await post(base, '/api/tryon', { person: JPEG, garment: JPEG, consent: true })).json();
    assert.equal(r1.cached, false);
    assert.equal(r1.image, JPEG);
    assert.ok(r1.timing.totalMs >= 0);

    const r2 = await (await post(base, '/api/tryon', { person: JPEG, garment: JPEG, consent: true })).json();
    assert.equal(r2.cached, true);

    const end = await (await post(base, '/api/session/end', {})).json();
    assert.equal(end.removed, 1);

    const bad = await post(base, '/api/tryon', { person: 'data:text/plain;base64,aGk=', garment: JPEG, consent: true });
    assert.equal(bad.status, 400);
  } finally {
    await stop(server);
  }
});

test('static files are served and traversal is blocked', async () => {
  const { server, base } = await start({});
  try {
    const page = await fetch(base + '/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /BumpTrue/);
    const trav = await fetch(base + '/..%2fserver%2fapp.js');
    assert.notEqual(trav.status, 200);
  } finally {
    await stop(server);
  }
});

test('live mode talks to Clothsy with the right contract', async () => {
  const calls = [];
  let polls = 0;
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/images')) return json(201, { id: `img_${calls.length}`, expiresAt: 'x' });
    if (url.endsWith('/tryons')) return json(202, { id: 'try_1', status: 'pending', pollUrl: '/api/v1/tryons/try_1' });
    if (url.endsWith('/tryons/try_1')) {
      polls++;
      return json(200, polls < 2 ? { id: 'try_1', status: 'pending' } : { id: 'try_1', status: 'success', resultUrl: 'https://cdn.example/r.jpg' });
    }
    if (url === 'https://cdn.example/r.jpg') return new Response(Buffer.from('fakejpeg'), { headers: { 'content-type': 'image/jpeg' } });
    if (url.endsWith('/account')) return json(200, { credits: 99 });
    return json(404, {});
  };
  const { server, base } = await start(
    { CLOTHSY_API_KEY: 'clothsy_live_test', LIVE_ACCESS_CODE: 'judge' },
    { fetchImpl: fakeFetch },
  );
  // Speed up polling: the client sleeps 2.5 s between polls; two polls ≈ 5 s.
  try {
    const denied = await post(base, '/api/tryon', { person: JPEG, garment: JPEG, consent: true });
    assert.equal(denied.status, 403);

    const res = await post(base, '/api/tryon', { person: JPEG, garment: GARMENT, consent: true, title: 'Wrap dress' }, { 'X-Access-Code': 'judge' });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.mode, 'live');
    assert.equal(body.image, `data:image/jpeg;base64,${Buffer.from('fakejpeg').toString('base64')}`);

    const start = calls.find((c) => c.url.endsWith('/tryons'));
    assert.equal(start.headers.Authorization, 'Bearer clothsy_live_test');
    assert.match(start.headers['Idempotency-Key'], /^bt_[a-f0-9]{40}_a1$/);
    const payload = JSON.parse(start.body);
    assert.equal(payload.consent, true);
    assert.equal(payload.title, 'Wrap dress');
    assert.ok(payload.personImageId && payload.garmentImageId);
    assert.equal(calls.filter((c) => c.url.endsWith('/images')).length, 2);
  } finally {
    await stop(server);
  }
});

test('CORS: an allowed origin can preflight and read replies, including errors', async () => {
  const origin = 'https://bumptrue.vercel.app';
  const { server, base } = await start({ ALLOWED_ORIGIN: `${origin}/, http://localhost:5000` });
  try {
    const pre = await fetch(base + '/api/tryon', { method: 'OPTIONS', headers: { Origin: origin } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), origin);
    for (const h of ['Content-Type', 'X-Session-Id', 'X-Access-Code']) {
      assert.ok(pre.headers.get('access-control-allow-headers').includes(h));
    }
    const denied = await post(base, '/api/tryon', { person: JPEG, garment: JPEG }, { Origin: origin });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('access-control-allow-origin'), origin);
  } finally {
    await stop(server);
  }
});

test('CORS: other origins get no access, and it is off by default', async () => {
  for (const env of [{}, { ALLOWED_ORIGIN: 'https://bumptrue.vercel.app' }]) {
    const { server, base } = await start(env);
    try {
      const res = await fetch(base + '/api/status', { headers: { Origin: 'https://evil.example' } });
      assert.equal(res.headers.get('access-control-allow-origin'), null);
    } finally {
      await stop(server);
    }
  }
});

test('rack: parallel try-ons upload her photo once, and ending the session forgets it', async () => {
  let uploads = 0;
  const starts = [];
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fakeFetch = async (url, init = {}) => {
    if (url.endsWith('/images')) return json(201, { id: `img_${++uploads}` });
    if (url.endsWith('/tryons')) {
      starts.push(JSON.parse(init.body));
      return json(200, { id: `try_${starts.length}`, status: 'success', resultUrl: 'https://cdn.example/r.jpg' });
    }
    return new Response(Buffer.from('fakejpeg'), { headers: { 'content-type': 'image/jpeg' } });
  };
  const { server, base } = await start({ CLOTHSY_API_KEY: 'clothsy_live_test' }, { fetchImpl: fakeFetch });
  const image = (text) => `data:image/jpeg;base64,${Buffer.from(text).toString('base64')}`;
  const tryOn = (garment) => post(base, '/api/tryon', { person: image('her'), garment: image(garment), consent: true });
  try {
    const all = await Promise.all(['dress', 'top', 'jeans'].map(tryOn));
    assert.deepEqual(all.map((r) => r.status), [200, 200, 200]);
    assert.equal(uploads, 4); // her photo once, plus three garments
    assert.equal(new Set(starts.map((s) => s.personImageId)).size, 1);
    assert.equal(new Set(starts.map((s) => s.garmentImageId)).size, 3);

    await post(base, '/api/session/end', {});
    await tryOn('dress');
    assert.equal(uploads, 6);
  } finally {
    await stop(server);
  }
});


test('session usage expires with the photo cache, and side rendering is reported disabled', async () => {
  let clock = 0;
  const { server, base, usage } = await start(
    { MAX_TRYONS_PER_SESSION: '1' },
    { now: () => clock, sweepMs: 5 },
  );
  try {
    const status = await (await fetch(base + '/api/status')).json();
    assert.equal(status.capabilities.sideProfileRender, false);
    assert.equal(status.capabilities.sideProfileVerification, true);

    const body = (title) => ({ person: JPEG, garment: JPEG, consent: true, title });
    const first = await post(base, '/api/tryon', body('one'));
    assert.equal(first.status, 200);
    const limited = await post(base, '/api/tryon', body('two'));
    assert.equal(limited.status, 429);
    assert.equal(usage.get(SID).count, 1);

    clock = SESSION_TTL_MS + 1;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(usage.has(SID), false);
    const afterExpiry = await post(base, '/api/tryon', body('three'));
    assert.equal(afterExpiry.status, 200);
    assert.equal(usage.get(SID).count, 1);
  } finally {
    await stop(server);
  }
});