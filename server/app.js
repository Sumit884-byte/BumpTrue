import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createClothsy, ClothsyError } from './clothsy.js';
import { createImporter, parseAffiliateConfig, ImportError } from './importer.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MAX_BODY = 14 * 1024 * 1024;
const MAX_IMAGE = 4 * 1024 * 1024;
const CACHE_TTL_MS = 30 * 60 * 1000;
export const SESSION_TTL_MS = CACHE_TTL_MS;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.task': 'application/octet-stream',
};

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function parseDataUrl(s, what) {
  const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(s || '');
  if (!m) throw new HttpError(400, 'BAD_IMAGE', `The ${what} must be a JPEG or PNG image.`);
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > MAX_IMAGE) throw new HttpError(413, 'IMAGE_TOO_LARGE', `The ${what} is over 4 MB.`);
  return { type: m[1], bytes };
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, 'BODY_TOO_LARGE', 'Request too large.');
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {
    throw new HttpError(400, 'BAD_JSON', 'Request body is not JSON.');
  }
}

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  });
  res.end(data);
}

export function createApp(env = process.env, {
  fetchImpl = fetch, mockDelayMs = 1200, now = Date.now, sweepMs = 60_000, importer: injectedImporter = null,
} = {}) {
  const apiKey = env.CLOTHSY_API_KEY || '';
  const mode = (env.TRYON_MODE || (apiKey ? 'live' : 'mock')).toLowerCase();
  if (mode === 'live' && !apiKey) throw new Error('TRYON_MODE=live needs CLOTHSY_API_KEY.');
  const accessCode = env.LIVE_ACCESS_CODE || '';
  // Extra origins allowed to call the API, when the frontend is hosted elsewhere. Comma separated.
  const allowedOrigins = new Set((env.ALLOWED_ORIGIN || '').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean));
  const maxPerSession = Number(env.MAX_TRYONS_PER_SESSION || 8);
  const clock = () => now();
  const clothsy = mode === 'live'
    ? createClothsy({ apiKey, base: env.CLOTHSY_API_BASE || 'https://api.clothsyai.fabricvton.com/api/v1', fetchImpl })
    : null;

  // In-memory only. Entries are scoped to a browser session and expire after 30 min,
  // or immediately when the shopper presses "End session".
  const cache = new Map(); // key -> { sessionId, payload, at }
  const uploads = new Map(); // session + image hash -> { sessionId, id: Promise<image id>, at }
  const usage = new Map(); // sessionId -> { count, at }
  const imports = new Map(); // sessionId -> { count, at }, product imports this session
  const importEnabled = env.IMPORT_ENABLED !== '0';
  const maxImports = Number(env.MAX_IMPORTS_PER_SESSION || 20);
  const MAX_IMPORTS_AT_ONCE = 4;
  let importsRunning = 0;
  const importer = injectedImporter || createImporter({ affiliate: parseAffiliateConfig(env.AFFILIATE_LINKS) });
  const sweep = setInterval(() => {
    const t = clock();
    for (const map of [cache, uploads]) {
      for (const [k, v] of map) if (t - v.at > CACHE_TTL_MS) map.delete(k);
    }
    for (const map of [usage, imports]) {
      for (const [k, v] of map) if (t - v.at > CACHE_TTL_MS) map.delete(k);
    }
  }, sweepMs);
  sweep.unref();

  // Upload each image once per session and share the id, also between try-ons running in parallel.
  // Clothsy ids last 24 hours, far longer than CACHE_TTL_MS.
  function uploadOnce(sessionId, image) {
    const key = `${sessionId}:${crypto.createHash('sha256').update(image.bytes).digest('hex')}`;
    const hit = uploads.get(key);
    if (hit) return hit.id;
    const id = clothsy.upload(image.bytes, image.type);
    uploads.set(key, { sessionId, id, at: clock() });
    id.catch(() => uploads.delete(key)); // a failed upload must not be reused
    return id;
  }

  let creditsCache = { at: 0, value: null };
  async function credits() {
    if (!clothsy) return null;
    if (clock() - creditsCache.at < 60_000) return creditsCache.value;
    try {
      const a = await clothsy.account();
      creditsCache = { at: clock(), value: a.credits ?? null };
    } catch { creditsCache = { at: clock(), value: null }; }
    return creditsCache.value;
  }

  async function handleTryOn(req, res) {
    const body = await readJson(req);
    const sessionId = String(req.headers['x-session-id'] || '');
    if (!/^[A-Za-z0-9-]{16,64}$/.test(sessionId)) throw new HttpError(400, 'NO_SESSION', 'Missing session id.');
    if (body.consent !== true) throw new HttpError(403, 'CONSENT_REQUIRED', 'Consent is required before a try-on.');
    if (mode === 'live' && accessCode && req.headers['x-access-code'] !== accessCode) {
      throw new HttpError(403, 'ACCESS_CODE', 'This demo needs an access code for live try-ons.');
    }
    const person = parseDataUrl(body.person, 'photo');
    const garment = parseDataUrl(body.garment, 'garment image');
    const title = String(body.title || 'Maternity garment').slice(0, 120);
    const attempt = Math.min(5, Math.max(1, Number(body.attempt) || 1));

    const hash = crypto.createHash('sha256')
      .update(sessionId).update(person.bytes).update(garment.bytes).update(title)
      .digest('hex').slice(0, 40);
    const idempotencyKey = `bt_${hash}_a${attempt}`;

    const hit = cache.get(idempotencyKey);
    if (hit && hit.sessionId === sessionId) return send(res, 200, { ...hit.payload, cached: true });

    const used = usage.get(sessionId)?.count || 0;
    if (used >= maxPerSession) {
      throw new HttpError(429, 'SESSION_LIMIT', `This session has used its ${maxPerSession} try-ons.`);
    }
    usage.set(sessionId, { count: used + 1, at: clock() });

    let result;
    if (mode === 'live') {
      result = await clothsy.tryOn({
        person, garment, title, idempotencyKey,
        uploadImage: (image) => uploadOnce(sessionId, image),
      });
      creditsCache.at = 0;
    } else {
      // Mock: returns her own photo after a short wait, so the whole flow runs without a key.
      const t0 = performance.now();
      await new Promise((r) => setTimeout(r, mockDelayMs));
      result = {
        image: person,
        tryonId: `mock_${hash.slice(0, 12)}`,
        timing: { uploadMs: 0, queueMs: 0, renderMs: performance.now() - t0, downloadMs: 0, totalMs: performance.now() - t0 },
      };
    }
    const payload = {
      mode,
      tryonId: result.tryonId,
      image: `data:${result.image.type.split(';')[0]};base64,${result.image.bytes.toString('base64')}`,
      timing: Object.fromEntries(Object.entries(result.timing).map(([k, v]) => [k, Math.round(v)])),
      attempt,
    };
    // Skip the cache if she ended the session while this was rendering.
    if (usage.has(sessionId)) cache.set(idempotencyKey, { sessionId, payload, at: clock() });
    console.log(`[tryon] ${mode} attempt=${attempt} total=${payload.timing.totalMs}ms render=${payload.timing.renderMs}ms`);
    send(res, 200, { ...payload, cached: false });
  }

  // Set on the response up front, so error replies carry the headers too.
  function applyCors(req, res) {
    if (!allowedOrigins.size) return;
    res.setHeader('Vary', 'Origin');
    if (!allowedOrigins.has(req.headers.origin)) return;
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Session-Id, X-Access-Code');
    res.setHeader('Access-Control-Max-Age', '600');
  }

  function endSession(req, res) {
    // Header from the button; ?sid= from navigator.sendBeacon on page close (it can't set headers).
    const sessionId = String(req.headers['x-session-id'] || new URL(req.url, 'http://x').searchParams.get('sid') || '');
    if (!sessionId) return send(res, 400, { error: 'Missing session id.' });
    let removed = 0;
    for (const [k, v] of cache) if (v.sessionId === sessionId) { cache.delete(k); removed++; }
    for (const [k, v] of uploads) if (v.sessionId === sessionId) uploads.delete(k);
    usage.delete(sessionId);
    imports.delete(sessionId);
    send(res, 200, { removed });
  }

  // Reads one product page or photo for a shopper. It is a fetch on our network's behalf, so it is
  // limited like a try-on: a session id, the access code in live mode, a per-session cap, few at once.
  async function handleImport(req, res, kind) {
    if (!importEnabled) throw new HttpError(404, 'IMPORT_OFF', 'Product import is turned off on this server.');
    const sessionId = String(req.headers['x-session-id'] || '');
    if (!/^[A-Za-z0-9-]{16,64}$/.test(sessionId)) throw new HttpError(400, 'NO_SESSION', 'Missing session id.');
    if (mode === 'live' && accessCode && req.headers['x-access-code'] !== accessCode) {
      throw new HttpError(403, 'ACCESS_CODE', 'This demo needs an access code.');
    }
    const body = await readJson(req);
    const url = String(body.url || '').trim();
    if (!url || url.length > 2000) throw new HttpError(400, 'BAD_URL', 'Send a web address in "url".');
    const used = imports.get(sessionId)?.count || 0;
    if (used >= maxImports) throw new HttpError(429, 'IMPORT_LIMIT', `This session has used its ${maxImports} imports.`);
    if (importsRunning >= MAX_IMPORTS_AT_ONCE) throw new HttpError(429, 'BUSY', 'Too many imports are running. Try again in a moment.');
    imports.set(sessionId, { count: used + 1, at: clock() });
    importsRunning++;
    try {
      const result = kind === 'image' ? await importer.importImage(url) : await importer.importUrl(url);
      send(res, 200, result);
    } finally {
      importsRunning--;
    }
  }

  async function serveStatic(req, res) {
    const url = new URL(req.url, 'http://x');
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(ROOT, '.' + rel);
    if (!file.startsWith(ROOT + path.sep)) return send(res, 403, { error: 'Forbidden' });
    try {
      const data = await readFile(file);
      send(res, 200, data, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    } catch {
      send(res, 404, { error: 'Not found' });
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://x');
      if (pathname.startsWith('/api/')) {
        applyCors(req, res);
        if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      }
      if (pathname === '/api/status' && req.method === 'GET') {
        return send(res, 200, {
          mode,
          accessCodeRequired: mode === 'live' && !!accessCode,
          credits: await credits(),
          maxPerSession,
          capabilities: { sideProfileRender: false, sideProfileVerification: true, garmentFidelity: true, productImport: importEnabled },
        });
      }
      if (pathname === '/api/import/url' && req.method === 'POST') return await handleImport(req, res, 'page');
      if (pathname === '/api/import/image' && req.method === 'POST') return await handleImport(req, res, 'image');
      if (pathname === '/api/tryon' && req.method === 'POST') return await handleTryOn(req, res);
      if (pathname === '/api/session/end' && req.method === 'POST') return endSession(req, res);
      if (pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
      return await serveStatic(req, res);
    } catch (err) {
      if (err instanceof HttpError || err instanceof ClothsyError || err instanceof ImportError) {
        return send(res, err.status || 500, { error: err.message, code: err.code });
      }
      console.error(err);
      return send(res, 500, { error: 'Something went wrong on the server.', code: 'INTERNAL' });
    }
  });
  server.on('close', () => clearInterval(sweep));
  return { server, mode, usage, cache, uploads, imports };
}
