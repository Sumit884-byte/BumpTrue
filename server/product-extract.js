// Pull product facts out of a page's own structured data (schema.org JSON-LD, then Open Graph).
// No page scraping by guesswork: if the site does not publish a field, we leave it empty.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(s) {
  return String(s ?? '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const text = (v, max = 500) => decodeEntities(String(v ?? '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** "1,299.00", "1.299,00", "₹1299", "1 299,50" -> number, or null. */
export function parsePrice(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  let s = String(value ?? '').replace(/[^\d.,]/g, '');
  if (!s) return null;
  const dot = s.lastIndexOf('.');
  const comma = s.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) {
    const decimal = dot > comma ? '.' : ',';
    s = s.split(decimal === '.' ? ',' : '.').join('').replace(decimal, '.');
  } else if (comma >= 0) {
    s = /,\d{2}$/.test(s) && s.indexOf(',') === comma ? s.replace(',', '.') : s.replace(/,/g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function jsonLdBlocks(html) {
  const out = [];
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    try { out.push(JSON.parse(decodeEntities(m[1]).trim())); } catch { /* a broken block is skipped */ }
  }
  return out;
}

function* walk(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return;
  if (Array.isArray(node)) { for (const n of node) yield* walk(n, depth + 1); return; }
  yield node;
  for (const key of ['@graph', 'mainEntity', 'itemListElement', 'item']) if (node[key]) yield* walk(node[key], depth + 1);
}

const isType = (node, type) => [].concat(node['@type'] ?? []).some((t) => String(t).toLowerCase() === type);
const first = (v) => (Array.isArray(v) ? v[0] : v);

function imageList(v) {
  return [].concat(v ?? []).flatMap((i) => (typeof i === 'string' ? [i] : i?.url ? [i.url] : i?.contentUrl ? [i.contentUrl] : []));
}

function offerList(product) {
  const o = [].concat(product.offers ?? []);
  return o.flatMap((x) => (x?.offers ? [].concat(x.offers) : x?.['@type'] === 'AggregateOffer' && x.lowPrice != null ? [{ ...x, price: x.lowPrice }] : [x])).filter(Boolean);
}

function sizesOf(product, offers) {
  const set = new Set();
  const add = (v) => { for (const s of [].concat(v ?? [])) { const t = text(typeof s === 'object' ? s.name ?? s.value : s, 12); if (t) set.add(t); } };
  add(product.size);
  for (const variant of [].concat(product.hasVariant ?? [])) add(variant?.size);
  for (const o of offers) { add(o.size); add(o.itemOffered?.size); }
  for (const prop of [].concat(product.additionalProperty ?? [])) if (/size/i.test(prop?.name ?? '')) add(prop.value);
  return [...set].slice(0, 30);
}

function meta(html, key) {
  const re = new RegExp(`<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${key}["'][^>]*>`, 'i');
  const tag = re.exec(html)?.[0];
  if (!tag) return '';
  return decodeEntities(/content\s*=\s*"([^"]*)"|content\s*=\s*'([^']*)'/i.exec(tag)?.slice(1).find(Boolean) ?? '');
}

const abs = (u, base) => { try { const x = new URL(u, base); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : ''; } catch { return ''; } };

/** Returns { found, source, product } where product has only fields the page actually published. */
export function extractProduct(html, pageUrl) {
  const page = String(html ?? '').slice(0, 2_000_000);
  let node = null;
  for (const block of jsonLdBlocks(page)) {
    for (const n of walk(block)) { if (isType(n, 'product') || isType(n, 'productgroup')) { node = n; break; } }
    if (node) break;
  }
  const og = (k) => text(meta(page, k));
  if (node) {
    const offers = offerList(node);
    const offer = offers[0] || {};
    const brand = typeof node.brand === 'string' ? node.brand : first(node.brand)?.name;
    const props = Object.fromEntries([].concat(node.additionalProperty ?? []).map((p) => [String(p?.name ?? '').toLowerCase(), text(p?.value, 120)]));
    const images = imageList(node.image).map((u) => abs(u, pageUrl)).filter(Boolean);
    const product = {
      name: text(node.name, 120) || og('og:title'),
      brand: text(brand, 80),
      description: text(node.description, 600),
      imageUrl: images[0] || abs(og('og:image'), pageUrl),
      price: parsePrice(offer.price ?? offer.lowPrice),
      currency: text(offer.priceCurrency, 3).toUpperCase(),
      url: abs(offer.url || meta(page, 'og:url') || pageUrl, pageUrl),
      colour: text(node.color, 40),
      composition: text(node.material || props.material || props.fabric || props.composition, 160),
      sizes: sizesOf(node, offers),
      availability: text(String(offer.availability ?? '').split('/').pop(), 30),
      category: text(node.category, 60),
    };
    return { found: true, source: 'json-ld', product };
  }
  const name = og('og:title') || text(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(page)?.[1], 120);
  if (!name) return { found: false, source: 'none', product: null };
  const ogPrice = parsePrice(meta(page, 'product:price:amount') || meta(page, 'og:price:amount'));
  return {
    found: true,
    source: ogPrice != null || meta(page, 'og:title') ? 'open-graph' : 'html-title',
    product: {
      name, brand: og('og:site_name'), description: og('og:description'), imageUrl: abs(og('og:image'), pageUrl),
      price: ogPrice, currency: text(meta(page, 'product:price:currency') || meta(page, 'og:price:currency'), 3).toUpperCase(),
      url: abs(meta(page, 'og:url') || pageUrl, pageUrl), colour: '', composition: '', sizes: [], availability: '', category: '',
    },
  };
}
