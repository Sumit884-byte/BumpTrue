// Product import from a web address: robots.txt first, then the page's own structured data.
// A site that does not allow it is never fetched around: the shopper adds the product by hand.
import { safeFetch, FetchError } from './safe-fetch.js';
import { createRobotsChecker } from './robots.js';
import { extractProduct } from './product-extract.js';
import { detectNursingFeatures } from '../public/js/core/nursing.js';

export const USER_AGENT = 'BumpTrueBot/1.0 (reads one product page when a shopper asks)';
export const AFFILIATE_DISCLOSURE = 'This is an affiliate link. BumpTrue may earn a commission if you buy, at no extra cost to you.';
const MAX_IMAGE = 4 * 1024 * 1024;

export class ImportError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

/** AFFILIATE_LINKS is JSON: { "shop.example": "ref=abc" }. A host that is not listed gets a plain link. */
export function parseAffiliateConfig(raw) {
  if (!raw) return {};
  let parsed;
  try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return {}; }
  const out = {};
  for (const [host, query] of Object.entries(parsed || {})) {
    const params = new URLSearchParams(String(query));
    const safe = [...params].filter(([k, v]) => /^[\w.-]{1,40}$/.test(k) && /^[\w.~-]{1,80}$/.test(v));
    if (safe.length) out[host.toLowerCase()] = safe;
  }
  return out;
}

export function buildPurchaseLink(url, config = {}) {
  let u;
  try { u = new URL(url); } catch { return { url: '', affiliate: false, disclosure: '' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { url: '', affiliate: false, disclosure: '' };
  const host = u.hostname.toLowerCase();
  const key = Object.keys(config).find((h) => host === h || host.endsWith(`.${h}`));
  if (!key) return { url: u.href, affiliate: false, disclosure: '' };
  for (const [k, v] of config[key]) u.searchParams.set(k, v);
  return { url: u.href, affiliate: true, disclosure: AFFILIATE_DISCLOSURE };
}

function sniffImage(bytes) {
  if (bytes.length > 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length > 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

export function createImporter({ fetcher = safeFetch, affiliate = {}, fetchOptions = {} } = {}) {
  const get = (url, options = {}) => fetcher(url, { ...fetchOptions, ...options, headers: { 'User-Agent': USER_AGENT, ...options.headers } });
  const robotsAllowed = createRobotsChecker({ fetcher: (u, o) => get(u, o), userAgent: USER_AGENT });

  async function guard(url) {
    try {
      if (!(await robotsAllowed(url))) {
        throw new ImportError(403, 'ROBOTS', 'That site asks automated tools not to read this page, so we did not. Add the product by hand, or upload its photo.');
      }
    } catch (err) {
      if (err instanceof ImportError) throw err;
      throw wrap(err);
    }
  }

  function wrap(err) {
    if (err instanceof ImportError) return err;
    if (err instanceof FetchError) {
      const status = { BLOCKED_URL: 400, BLOCKED_ADDRESS: 400, WRONG_TYPE: 415, TOO_LARGE: 413, TIMEOUT: 504, TOO_MANY_REDIRECTS: 502 }[err.code] || 502;
      return new ImportError(status, err.code, err.message);
    }
    return new ImportError(502, 'NETWORK', 'Could not read that address.');
  }

  return {
    async importUrl(url) {
      try {
        await guard(url);
        const res = await get(url, { maxBytes: 1_500_000, timeoutMs: 8000, accept: /^(text\/html|application\/xhtml\+xml)$/ });
        if (res.status >= 400) throw new ImportError(502, 'UPSTREAM', `The site answered with an error (${res.status}).`);
        const { found, source, product } = extractProduct(res.body.toString('utf8'), res.url);
        if (!found) throw new ImportError(422, 'NO_DATA', 'That page does not publish product details we can read. Add the product by hand.');
        const link = buildPurchaseLink(product.url || res.url, affiliate);
        const nursing = detectNursingFeatures(`${product.name} ${product.description}`);
        const warnings = [];
        if (source !== 'json-ld') warnings.push('This page has no structured product data, so only basic details were found. Please check them.');
        if (product.price == null) warnings.push('No price was published. Add it yourself to see cost per wear.');
        if (!product.composition) warnings.push('No fabric composition was published, so stretch and comfort are unknown.');
        return { source, product: { ...product, url: link.url || res.url }, purchase: link, nursing, warnings };
      } catch (err) { throw wrap(err); }
    },

    /** The product photo, checked by its first bytes and handed back as a data URL. */
    async importImage(url) {
      try {
        await guard(url);
        const res = await get(url, { maxBytes: MAX_IMAGE, timeoutMs: 10_000, accept: /^image\// });
        if (res.status >= 400) throw new ImportError(502, 'UPSTREAM', `The site answered with an error (${res.status}).`);
        const type = sniffImage(res.body);
        if (!type) throw new ImportError(415, 'BAD_IMAGE', 'That is not a JPEG, PNG or WebP image.');
        return { type, bytes: res.body.length, dataUrl: `data:${type};base64,${res.body.toString('base64')}` };
      } catch (err) { throw wrap(err); }
    },
  };
}
