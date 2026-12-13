// Fetch a URL on behalf of a shopper without letting her (or a redirect, or DNS) reach our network.
// Rules: http(s) on ports 80/443 only, no credentials, public addresses only, checked again for every
// redirect and at connection time (so DNS rebinding cannot swap in a private address), a time limit,
// a size limit that is enforced while reading, and no compressed responses.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

export class FetchError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function v4(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return p;
}

function publicV4(p) {
  const [a, b, c] = p;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local, including cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

export function parseV6(ip) {
  let s = String(ip).split('%')[0].toLowerCase();
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const p = v4(dotted[1]);
    if (!p) return null;
    s = `${s.slice(0, -dotted[1].length)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : null;
  const groups = tail === null ? head : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return nums.some(Number.isNaN) ? null : nums;
}

export function isPublicAddress(ip) {
  const kind = net.isIP(ip);
  if (kind === 4) return publicV4(v4(ip));
  if (kind !== 6) return false;
  const g = parseV6(ip);
  if (!g) return false;
  if (g.every((x) => x === 0) || (g.slice(0, 7).every((x) => x === 0) && g[7] === 1)) return false; // :: and ::1
  const embedded = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255];
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return publicV4(embedded); // ::ffff:a.b.c.d
  if (g.slice(0, 6).every((x) => x === 0)) return false; // deprecated IPv4-compatible
  if (g[0] === 0x64 && g[1] === 0xff9b) return false; // NAT64
  if ((g[0] & 0xfe00) === 0xfc00) return false; // unique local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return false; // link-local, site-local
  if ((g[0] & 0xff00) === 0xff00) return false; // multicast
  if (g[0] === 0x2001 && (g[1] === 0x0db8 || g[1] === 0)) return false; // documentation, Teredo
  if (g[0] === 0x2002) return false; // 6to4
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return false; // discard
  return true;
}

const BLOCKED_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home\.arpa|localdomain)$/i;

export function validateUrl(input, { isAddressAllowed = isPublicAddress, ports = [80, 443] } = {}) {
  let u;
  try { u = new URL(String(input)); } catch { return { ok: false, error: 'That is not a valid web address.' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'Only http and https addresses are allowed.' };
  if (u.username || u.password) return { ok: false, error: 'Addresses with a user name or password are not allowed.' };
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  if (!ports.includes(port)) return { ok: false, error: 'Only the standard web ports are allowed.' };
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) return { ok: false, error: 'That address has no host name.' };
  if (net.isIP(host)) {
    if (!isAddressAllowed(host)) return { ok: false, error: 'That address points to a private or reserved network.' };
  } else if (BLOCKED_NAMES.test(host) || !host.includes('.')) {
    return { ok: false, error: 'That host name is not a public website.' };
  }
  u.hash = '';
  return { ok: true, url: u };
}

// A lookup that refuses private answers, so a name that resolves inside our network is stopped
// at connection time even if it looked fine earlier.
function guardedLookup(isAddressAllowed, resolver) {
  return (hostname, options, callback) => {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'function' ? {} : options || {};
    resolver(hostname, { all: true, family: opts.family || 0 }, (err, addresses) => {
      if (err) return cb(err);
      const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: net.isIP(addresses) }];
      if (!list.length || list.some((a) => !isAddressAllowed(a.address))) {
        return cb(new FetchError('BLOCKED_ADDRESS', 'That host resolves to a private or reserved network.'));
      }
      return opts.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
    });
  };
}

function requestOnce(url, { method, headers, maxBytes, timeoutMs, accept, isAddressAllowed, resolver }) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    let done = false;
    const finish = (fn, value) => { if (done) return; done = true; clearTimeout(timer); fn(value); };
    const req = lib.request({
      method, hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || undefined, path: `${url.pathname}${url.search}`,
      headers: { 'Accept-Encoding': 'identity', Connection: 'close', ...headers },
      lookup: guardedLookup(isAddressAllowed, resolver), agent: false,
    }, (res) => {
      const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const redirect = [301, 302, 303, 307, 308].includes(res.statusCode);
      if (!redirect && accept && res.statusCode < 400 && !accept.test(type)) {
        res.destroy();
        return finish(reject, new FetchError('WRONG_TYPE', `The page is ${type || 'of an unknown type'}, not what we expected.`));
      }
      const declared = Number(res.headers['content-length']);
      if (!redirect && Number.isFinite(declared) && declared > maxBytes) {
        res.destroy();
        return finish(reject, new FetchError('TOO_LARGE', 'The response is larger than the size limit.'));
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) { res.destroy(); finish(reject, new FetchError('TOO_LARGE', 'The response is larger than the size limit.')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => finish(resolve, { status: res.statusCode, headers: res.headers, type, body: Buffer.concat(chunks) }));
      res.on('error', (err) => finish(reject, err));
    });
    const timer = setTimeout(() => { req.destroy(); finish(reject, new FetchError('TIMEOUT', 'The site took too long to answer.')); }, timeoutMs);
    req.on('error', (err) => finish(reject, err.code === 'BLOCKED_ADDRESS' ? err : new FetchError('NETWORK', 'Could not reach that site.')));
    req.end();
  });
}

/** Follows up to `maxRedirects` redirects, checking every hop. Resolves with { status, headers, type, body, url }. */
export async function safeFetch(input, {
  method = 'GET', headers = {}, maxBytes = 1_500_000, timeoutMs = 8000, maxRedirects = 3, accept = null,
  isAddressAllowed = isPublicAddress, resolver = dns.lookup, ports,
} = {}) {
  let current = input;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const checked = validateUrl(current, { isAddressAllowed, ports });
    if (!checked.ok) throw new FetchError('BLOCKED_URL', checked.error);
    const res = await requestOnce(checked.url, { method, headers, maxBytes, timeoutMs, accept, isAddressAllowed, resolver });
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      current = new URL(res.headers.location, checked.url).href;
      continue;
    }
    return { ...res, url: checked.url.href };
  }
  throw new FetchError('TOO_MANY_REDIRECTS', 'The address redirected too many times.');
}
