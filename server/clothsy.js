// Minimal Clothsy AI (FabricVTON) client. Server-side only: the key never reaches the browser.
// Contract: POST /images (multipart "file") -> { id }
//           POST /tryons  { personImageId, garmentImageId, title, consent:true } + Idempotency-Key -> { id, status }
//           GET  /tryons/:id -> { status: pending|success|failed, resultUrl, message }
//           GET  /account -> { credits }
// Docs: https://clothsyai.fabricvton.com/docs/api

import { createLimiter } from './limiter.js';

// Clothsy allows 12 try-on starts a minute per account.
const STARTS_PER_MINUTE = 12;
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const BACKOFF_MS = [1000, 2000, 4000];

export class ClothsyError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const FRIENDLY = {
  INVALID_API_KEY: 'The server\'s Clothsy API key is invalid.',
  INSUFFICIENT_CREDITS: 'The try-on account is out of credits.',
  CONSENT_REQUIRED: 'Consent is required before a try-on.',
  PERSON_PHOTO_REJECTED: 'Clothsy rejected the photo. Try a clear, front-facing, full-body photo.',
  IMAGE_TOO_LARGE: 'An image is over 4 MB.',
  IMAGE_REJECTED: 'Clothsy could not read one of the images.',
  RATE_LIMITED: 'Too many try-ons at once. Wait a minute and try again.',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchWithTimeout(fetchImpl, url, options, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function createClothsy({ apiKey, base, pollMs = 2500, timeoutMs = 150_000, fetchImpl = fetch }) {
  const root = base.replace(/\/$/, '');
  const takeStartSlot = createLimiter({ max: STARTS_PER_MINUTE, windowMs: 60_000 });

  async function call(method, path, { body, headers = {}, timeout = 30_000 } = {}) {
    for (let attempt = 0; ; attempt++) {
      let res;
        try {
          res = await fetchWithTimeout(fetchImpl, `${root}${path}`, {
            method,
            headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json', ...headers },
            body: typeof body === 'function' ? body() : body,
          }, timeout);
        } catch (err) {
        if (attempt < BACKOFF_MS.length) { await sleep(BACKOFF_MS[attempt]); continue; }
        throw new ClothsyError('UNAVAILABLE', `Could not reach Clothsy (${err.name}).`, 503);
      }
      if (res.ok) return res.json();
      if (RETRYABLE.has(res.status) && attempt < BACKOFF_MS.length) {
        const ra = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60_000) : BACKOFF_MS[attempt]);
        continue;
      }
      let info = {};
      try { info = await res.json(); } catch { /* not JSON */ }
      const code = info.code || {
        401: 'INVALID_API_KEY', 402: 'INSUFFICIENT_CREDITS', 403: 'CONSENT_REQUIRED',
        413: 'IMAGE_TOO_LARGE', 422: 'IMAGE_REJECTED', 429: 'RATE_LIMITED',
      }[res.status] || 'CLOTHSY_ERROR';
      throw new ClothsyError(code, FRIENDLY[code] || info.error || `Clothsy returned ${res.status}.`, res.status);
    }
  }

  async function upload(bytes, type) {
    const ext = type === 'image/png' ? 'png' : 'jpg';
    const out = await call('POST', '/images', {
      body: () => {
        const form = new FormData();
        form.append('file', new Blob([bytes], { type }), `image.${ext}`);
        return form;
      },
    });
    return out.id;
  }

  async function start({ personImageId, garmentImageId, title, idempotencyKey }) {
    const payload = JSON.stringify({
      personImageId, garmentImageId, consent: true,
      ...(title ? { title: title.slice(0, 120) } : {}),
    });
    return call('POST', '/tryons', {
      body: payload,
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    });
  }

  async function waitFor(id) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(pollMs);
      const body = await call('GET', `/tryons/${encodeURIComponent(id)}`);
      const status = String(body.status || 'pending').toLowerCase();
      if (status === 'failed') {
        throw new ClothsyError('RENDER_FAILED', body.message || 'The try-on failed; the credit was refunded.', 502);
      }
      if (status === 'success') {
        if (!body.resultUrl) {
          throw new ClothsyError('NO_RESULT', 'Clothsy reported success but sent no image (a repeated request). Try again.', 502);
        }
        return body.resultUrl;
      }
    }
    throw new ClothsyError('TIMEOUT', 'The try-on took too long. No result was shown.', 504);
  }

  async function download(url) {
    const res = await fetchWithTimeout(fetchImpl, url, {}, 60_000);
    if (!res.ok) throw new ClothsyError('DOWNLOAD_FAILED', 'Could not download the try-on result.', 502);
    return { bytes: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') || 'image/jpeg' };
  }

  // Full try-on with timings for each stage. `uploadImage` lets the caller reuse image ids.
  async function tryOn({ person, garment, title, idempotencyKey, uploadImage = (img) => upload(img.bytes, img.type) }) {
    const t0 = performance.now();
    const [personImageId, garmentImageId] = await Promise.all([
      uploadImage(person),
      uploadImage(garment),
    ]);
    const tq = performance.now();
    await takeStartSlot();
    const t1 = performance.now();
    const started = await start({ personImageId, garmentImageId, title, idempotencyKey });
    const resultUrl = started.status === 'success' && started.resultUrl
      ? started.resultUrl
      : await waitFor(started.id);
    const t2 = performance.now();
    const image = await download(resultUrl);
    const t3 = performance.now();
    return {
      image,
      tryonId: started.id,
      timing: { uploadMs: tq - t0, queueMs: t1 - tq, renderMs: t2 - t1, downloadMs: t3 - t2, totalMs: t3 - t0 },
    };
  }

  async function account() {
    return call('GET', '/account');
  }

  return { tryOn, account, upload, start, waitFor };
}
