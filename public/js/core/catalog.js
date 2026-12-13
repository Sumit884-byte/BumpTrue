// Product catalogs: CSV in, validated products out, and back to CSV. Pure functions.
import { parseCsv, toCsv } from './csv.js';

export const MAX_CATALOG_BYTES = 2 * 1024 * 1024;

const ALIASES = {
  name: ['name', 'title', 'product', 'product_name'],
  brand: ['brand', 'vendor'],
  price: ['price', 'cost'],
  currency: ['currency', 'currency_code'],
  url: ['url', 'link', 'product_url'],
  imageUrl: ['imageurl', 'image_url', 'image'],
  category: ['category', 'type'],
  colour: ['colour', 'color'],
  chartId: ['chartid', 'chart_id', 'size_chart'],
  composition: ['composition', 'material', 'fabric'],
  stretch: ['stretch'],
  length: ['length'],
  nursing: ['nursing', 'nursing_access'],
  sizes: ['sizes', 'available_sizes'],
  description: ['description'],
};

export const PRODUCT_FIELDS = Object.keys(ALIASES);

const httpUrl = (v) => {
  if (!v) return '';
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
};

const clean = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

/** One validated product, or { error } saying why it cannot be used. */
export function normalizeProduct(raw = {}) {
  const name = clean(raw.name, 120);
  if (!name) return { error: 'missing product name' };
  let price = null;
  if (raw.price !== '' && raw.price != null) {
    price = Number(String(raw.price).replace(/[, ]/g, ''));
    if (!Number.isFinite(price) || price < 0) return { error: `price "${raw.price}" is not a number` };
  }
  // Check the whole value: cutting it to three letters first would let "rupees" pass as "RUP".
  const currency = clean(raw.currency, 20).toUpperCase();
  if (currency && !/^[A-Z]{3}$/.test(currency)) return { error: `currency "${raw.currency}" is not a 3-letter code` };
  const url = httpUrl(clean(raw.url, 500));
  if (url === null) return { error: 'the product link is not an http(s) address' };
  const imageUrl = httpUrl(clean(raw.imageUrl, 500));
  if (imageUrl === null) return { error: 'the image link is not an http(s) address' };
  const sizes = Array.isArray(raw.sizes) ? raw.sizes : String(raw.sizes ?? '').split(/[;|,]/);
  const product = {
    name,
    brand: clean(raw.brand, 80),
    price,
    currency: currency || '',
    url,
    imageUrl,
    category: clean(raw.category, 40),
    colour: clean(raw.colour, 40),
    chartId: clean(raw.chartId, 80),
    composition: clean(raw.composition, 160),
    stretch: ['low', 'medium', 'high'].includes(raw.stretch) ? raw.stretch : '',
    length: ['mini', 'knee', 'midi', 'maxi'].includes(raw.length) ? raw.length : '',
    nursing: clean(raw.nursing, 20),
    sizes: sizes.map((s) => clean(s, 12)).filter(Boolean).slice(0, 30),
    description: clean(raw.description, 500),
    source: clean(raw.source, 20) || 'manual',
  };
  product.id = clean(raw.id, 120) || `${product.brand}|${product.name}|${product.url}`.toLowerCase();
  return { product };
}

/** CSV in. Rows that cannot be used are skipped and reported by row number, never guessed at. */
export function parseCatalogCsv(text) {
  if (String(text ?? '').length > MAX_CATALOG_BYTES) {
    return { products: [], skipped: [], error: 'The catalog is over the 2 MB limit.' };
  }
  let rows;
  try { rows = parseCsv(text); } catch (err) { return { products: [], skipped: [], error: err.message }; }
  if (rows.length < 2) return { products: [], skipped: [], error: 'The catalog needs a header row and at least one product.' };
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    const i = header.findIndex((h) => names.includes(h));
    if (i >= 0) col[field] = i;
  }
  if (col.name == null) return { products: [], skipped: [], error: 'The catalog needs a "name" (or "title") column.' };
  const products = [];
  const skipped = [];
  const seen = new Set();
  rows.slice(1).forEach((r, n) => {
    const raw = { source: 'csv' };
    for (const [field, i] of Object.entries(col)) raw[field] = r[i] ?? '';
    const { product, error } = normalizeProduct(raw);
    if (error) { skipped.push({ row: n + 2, reason: error }); return; }
    if (seen.has(product.id)) { skipped.push({ row: n + 2, reason: 'duplicate of an earlier row' }); return; }
    seen.add(product.id);
    products.push(product);
  });
  return { products, skipped, error: null };
}

export function printCatalogCsv(products) {
  const head = ['name', 'brand', 'price', 'currency', 'url', 'imageUrl', 'category', 'colour', 'chartId', 'composition', 'stretch', 'length', 'nursing', 'sizes', 'description'];
  return toCsv([head, ...products.map((p) => head.map((h) => (h === 'sizes' ? p.sizes.join(';') : p[h] ?? '')))]);
}
