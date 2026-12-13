// Brand size charts: normalise, validate, import (CSV, JSON, OCR text), compare across brands.
// Pure functions. Internally every chart is in centimetres and has the shape the planner reads:
// sizes[{ label, prePregnancy[], bust:[min,max], underBump:[min,max], bumpMax }], growth, stretchAllowance.
import { parseCsv, toCsv } from './csv.js';
import { inToCm } from './units.js';

const num = (v) => {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const r1 = (v) => Math.round(v * 10) / 10;
const mid = (r) => (r[0] + r[1]) / 2;
const slug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export const SOURCE_KINDS = ['example', 'brand-published', 'user-imported', 'ocr-verified'];

export function normalizeSource(source = {}) {
  const s = source && typeof source === 'object' ? source : {};
  return {
    kind: SOURCE_KINDS.includes(s.kind) ? s.kind : 'user-imported',
    url: typeof s.url === 'string' ? s.url.slice(0, 500) : '',
    retrievedAt: /^\d{4}-\d{2}-\d{2}$/.test(s.retrievedAt || '') ? s.retrievedAt : '',
    note: typeof s.note === 'string' ? s.note.slice(0, 300) : '',
  };
}

// "8-10" -> ['8','10']; "8" -> ['8']; "8, 10" -> ['8','10']. Used for the pre-pregnancy size picker.
export function parseUkSizes(text) {
  const s = String(text ?? '').trim();
  if (!s) return [];
  const m = /^(\d{1,2})\s*[-–]\s*(\d{1,2})$/.exec(s);
  if (m) {
    const out = [];
    for (let n = Number(m[1]); n <= Number(m[2]); n += 2) out.push(String(n));
    return out;
  }
  return s.split(/[,/\s]+/).filter((x) => /^\d{1,2}$/.test(x));
}

/**
 * Accepts a raw chart in cm or inches and returns one in cm with every field the planner needs.
 * It does not judge the numbers: call validateChart for that.
 */
// The same growth and stretch assumptions as public/data/size-chart.json. A chart from a brand has
// sizes but no growth data of its own, so it borrows these. A test keeps the two copies identical.
export const DEFAULT_GROWTH = {
  fromWeek: 12, toWeek: 40,
  bust: { typical: 0.12, high: 0.2 }, underBump: { typical: 0.2, high: 0.35 }, bump: { typical: 0.8, high: 1.1 },
};
export const DEFAULT_STRETCH = { none: 0, some: 2, high: 4 };

export function normalizeChart(raw = {}, { defaults = null } = {}) {
  const k = raw.unit === 'in' ? 1 : 0; // in: convert at the end of each number
  const conv = (rng) => {
    if (!Array.isArray(rng) || rng.length !== 2) return null;
    const [a, b] = [num(rng[0]), num(rng[1])];
    if (a == null || b == null) return null;
    return k ? [inToCm(a), inToCm(b)] : [r1(a), r1(b)];
  };
  const sizes = (Array.isArray(raw.sizes) ? raw.sizes : []).map((s) => {
    const out = { label: String(s?.label ?? '').trim() };
    for (const key of ['uk', 'us', 'eu']) {
      if (s?.[key] != null && String(s[key]).trim() !== '') out[key] = String(s[key]).trim();
    }
    out.prePregnancy = Array.isArray(s?.prePregnancy) ? s.prePregnancy.map(String) : parseUkSizes(s?.uk);
    out.bust = conv(s?.bust);
    out.underBump = conv(s?.underBump);
    const bump = num(s?.bumpMax);
    out.bumpMax = bump == null ? null : (k ? inToCm(bump) : r1(bump));
    return out;
  });
  const brand = String(raw.brand ?? '').trim();
  const name = String(raw.name ?? '').trim();
  return {
    id: String(raw.id || slug(`${brand} ${name}`) || 'chart'),
    brand,
    name,
    region: ['UK', 'US', 'EU', 'IN'].includes(raw.region) ? raw.region : 'other',
    unit: 'cm',
    basis: raw.basis === 'garment' ? 'garment' : 'body',
    flat: !!raw.flat,
    stretchedMeasurement: !!raw.stretchedMeasurement,
    source: normalizeSource(raw.source),
    note: String(raw.note ?? raw.source?.note ?? '').slice(0, 300),
    sizes,
    growth: raw.growth || defaults?.growth || DEFAULT_GROWTH,
    stretchAllowance: raw.stretchAllowance || defaults?.stretchAllowance || DEFAULT_STRETCH,
  };
}

export function chartAge(chart, now = new Date()) {
  const when = chart?.source?.retrievedAt;
  if (!when) return { days: null, stale: false, label: 'No date recorded for this chart.' };
  const days = Math.floor((new Date(now).getTime() - new Date(`${when}T00:00:00Z`).getTime()) / 86_400_000);
  const stale = days > 365;
  return { days, stale, label: stale ? `Retrieved ${when}, more than a year ago. Check the brand's current chart.` : `Retrieved ${when}.` };
}

/** Returns { ok, errors[{size?,message}], warnings[] }. Errors must be fixed before a chart is used. */
export function validateChart(chart, { now = new Date() } = {}) {
  const errors = [];
  const warnings = [];
  const sizes = Array.isArray(chart?.sizes) ? chart.sizes : [];
  if (!sizes.length) errors.push({ message: 'The chart has no sizes.' });
  const seen = new Set();
  sizes.forEach((s, i) => {
    const label = s.label || `row ${i + 1}`;
    const bad = (message) => errors.push({ size: label, message: `${label}: ${message}` });
    if (!s.label) bad('missing size label.');
    else if (seen.has(s.label.toLowerCase())) bad('duplicate size label.');
    seen.add((s.label || '').toLowerCase());
    for (const [key, name] of [['bust', 'bust'], ['underBump', 'under-bump']]) {
      const r = s[key];
      if (!r) bad(`missing ${name} range.`);
      else if (!(r[0] > 0 && r[1] > 0)) bad(`${name} must be a positive number.`);
      else if (r[0] > r[1]) bad(`${name} minimum ${r[0]} is above its maximum ${r[1]}.`);
      else if (r[0] < 40 || r[1] > 250) warnings.push(`${label}: ${name} ${r[0]} to ${r[1]} cm looks unusual. Check the unit.`);
    }
    if (s.bumpMax == null) bad('missing bump maximum.');
    else if (!(s.bumpMax > 0)) bad('bump maximum must be positive.');
  });
  if (!errors.length) {
    for (let i = 1; i < sizes.length; i++) {
      const [a, b] = [sizes[i - 1], sizes[i]];
      if (mid(b.bust) < mid(a.bust) || b.bumpMax < a.bumpMax) {
        warnings.push(`${b.label} is not larger than ${a.label}. Sizes should run smallest to largest.`);
      }
      if (b.bust[0] - a.bust[1] > 6) warnings.push(`There is a gap of ${r1(b.bust[0] - a.bust[1])} cm in bust between ${a.label} and ${b.label}.`);
    }
  }
  if (chart?.source?.kind === 'example') warnings.push('This is an example chart, not a brand\'s published sizes.');
  const age = chartAge(chart, now);
  if (!chart?.source?.retrievedAt) warnings.push('No retrieval date recorded.');
  else if (age.stale) warnings.push(age.label);
  return { ok: errors.length === 0, errors, warnings };
}

// ---------- import and export ----------

function finish(raw, defaults, extraErrors = []) {
  const chart = normalizeChart(raw, { defaults });
  const check = validateChart(chart);
  const errors = [...extraErrors, ...check.errors];
  return { ok: errors.length === 0, chart, errors, warnings: check.warnings };
}

export function parseChartJson(text, { defaults = null } = {}) {
  let raw;
  try { raw = typeof text === 'string' ? JSON.parse(text) : text; } catch {
    return { ok: false, chart: null, errors: [{ message: 'The chart is not valid JSON.' }], warnings: [] };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, chart: null, errors: [{ message: 'The chart must be a JSON object with a sizes list.' }], warnings: [] };
  }
  return finish(raw, defaults);
}

const HEADER_ALIASES = {
  label: ['label', 'size'], uk: ['uk'], us: ['us'], eu: ['eu'],
  bustMin: ['bust_min', 'bustmin'], bustMax: ['bust_max', 'bustmax'], bust: ['bust'],
  underMin: ['underbump_min', 'underbumpmin', 'under_bump_min'], underMax: ['underbump_max', 'underbumpmax', 'under_bump_max'],
  under: ['underbump', 'under_bump', 'under-bump'],
  bumpMax: ['bump_max', 'bumpmax', 'bump'],
};

function splitRange(v) {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:[.,]\d+)?)\s*$/i.exec(String(v ?? ''));
  return m ? [num(m[1]), num(m[2])] : null;
}

/** CSV with optional "# key: value" lines on top (brand, name, unit, region, basis, flat, source, retrieved). */
export function parseChartCsv(text, { defaults = null, meta = {} } = {}) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const info = { ...meta };
  const body = [];
  for (const line of lines) {
    const m = /^#\s*([A-Za-z_]+)\s*:\s*(.*)$/.exec(line);
    if (m) info[m[1].toLowerCase()] = m[2].trim(); else body.push(line);
  }
  let rows;
  try { rows = parseCsv(body.join('\n')); } catch (err) {
    return { ok: false, chart: null, errors: [{ message: err.message }], warnings: [] };
  }
  if (rows.length < 2) return { ok: false, chart: null, errors: [{ message: 'The CSV needs a header row and at least one size.' }], warnings: [] };
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = {};
  for (const [key, names] of Object.entries(HEADER_ALIASES)) {
    const i = header.findIndex((h) => names.includes(h));
    if (i >= 0) col[key] = i;
  }
  if (col.label == null) return { ok: false, chart: null, errors: [{ message: 'The CSV needs a "label" (or "size") column.' }], warnings: [] };
  const extra = [];
  const sizes = rows.slice(1).map((r, n) => {
    const get = (k) => (col[k] == null ? '' : (r[col[k]] ?? '').trim());
    const range = (combined, min, max) => {
      if (col[combined] != null && splitRange(get(combined))) return splitRange(get(combined));
      if (col[min] == null || col[max] == null) return null;
      const pair = [num(get(min)), num(get(max))];
      return pair.some((x) => x == null) ? null : pair; // a blank cell is a missing range, not a range of nothing
    };
    const s = { label: get('label'), uk: get('uk'), us: get('us'), eu: get('eu') };
    s.bust = range('bust', 'bustMin', 'bustMax');
    s.underBump = range('under', 'underMin', 'underMax');
    s.bumpMax = num(get('bumpMax'));
    if (!s.bust || !s.underBump || s.bumpMax == null) extra.push({ row: n + 2, message: `Row ${n + 2}: a bust, under-bump or bump value is missing or not a number.` });
    return s;
  });
  return finish({
    brand: info.brand, name: info.name, unit: info.unit === 'in' ? 'in' : 'cm', region: info.region,
    basis: info.basis, flat: /^(true|yes|1)$/i.test(info.flat || ''), stretchedMeasurement: /^(true|yes|1)$/i.test(info.stretched || ''),
    source: { kind: info.kind || 'user-imported', url: info.source, retrievedAt: info.retrieved, note: info.note },
    id: info.id, sizes,
  }, defaults, extra);
}

export function chartToCsv(chart) {
  const head = [];
  for (const [k, v] of [['id', chart.id], ['brand', chart.brand], ['name', chart.name], ['unit', 'cm'], ['region', chart.region],
    ['basis', chart.basis], ['flat', chart.flat], ['stretched', chart.stretchedMeasurement], ['kind', chart.source?.kind],
    ['source', chart.source?.url], ['retrieved', chart.source?.retrievedAt], ['note', chart.source?.note]]) {
    if (v !== '' && v != null && v !== false) head.push(`# ${k}: ${v}`);
  }
  const rows = [['label', 'uk', 'us', 'eu', 'bust_min', 'bust_max', 'underbump_min', 'underbump_max', 'bump_max'],
    ...chart.sizes.map((s) => [s.label, s.uk ?? '', s.us ?? '', s.eu ?? '', s.bust[0], s.bust[1], s.underBump[0], s.underBump[1], s.bumpMax])];
  return `${head.join('\n')}${head.length ? '\n' : ''}${toCsv(rows)}`;
}

export function chartToJson(chart) {
  return JSON.stringify(chart, null, 2);
}

// ---------- text from a screenshot (OCR) ----------

const OCR_DIGIT_FIX = { O: '0', o: '0', l: '1', I: '1', '|': '1' };

function fixNumeric(token) {
  // Only touch tokens that are otherwise numbers or ranges, so a size label like "L" is left alone.
  if (!/\d/.test(token) || !/^[\dOolI|.,\-–—\s]+$/.test(token)) return { text: token, corrected: false };
  const text = token.replace(/[OolI|]/g, (c) => OCR_DIGIT_FIX[c]);
  return { text, corrected: text !== token };
}

/**
 * Turn OCR (or pasted) table text into draft rows the shopper can check and edit.
 * columns: the order of the columns in the picture, e.g. ['label','uk','bust','underBump','bumpMax'].
 * Each row lists the cells it could not read, so nothing is trusted without a look.
 */
export function parseChartText(text, { columns = ['label', 'uk', 'bust', 'underBump', 'bumpMax'] } = {}) {
  const rows = [];
  const skipped = [];
  for (const [index, line] of String(text ?? '').split(/\r?\n/).entries()) {
    const raw = line.trim();
    if (!raw) continue;
    const tidy = raw
      .replace(/(\d)\s*(?:-|–|—|to)\s*(\d)/gi, '$1-$2')
      .replace(/\s*\|\s*/g, ' ')
      .replace(/\t+/g, ' ');
    const tokens = tidy.split(/\s+/).filter(Boolean);
    if (tokens.length < columns.length || !/\d/.test(tidy)) { skipped.push({ line: index + 1, text: raw }); continue; }
    const cells = {};
    const issues = [];
    const corrected = [];
    columns.forEach((name, i) => {
      const token = tokens[i];
      if (name === 'label') { cells.label = token.toUpperCase(); return; }
      if (name === 'uk' || name === 'us' || name === 'eu') { cells[name] = token; return; }
      const fixed = fixNumeric(token);
      if (fixed.corrected) corrected.push(name);
      if (name === 'bumpMax') {
        const n = num(fixed.text);
        // A range in a "max" column: take the larger end, and say so.
        const range = splitRange(fixed.text);
        cells.bumpMax = n ?? (range ? range[1] : null);
        if (n == null && range) corrected.push(name);
        if (cells.bumpMax == null) issues.push(name);
        return;
      }
      const range = splitRange(fixed.text);
      if (range && range[0] != null && range[1] != null) cells[name] = range;
      else { cells[name] = null; issues.push(name); }
    });
    rows.push({ line: index + 1, raw, cells, issues, corrected });
  }
  return { rows, skipped };
}

export function rowsToChart(rows, meta = {}, { defaults = null } = {}) {
  return finish({ ...meta, sizes: rows.map((r) => r.cells ?? r) }, defaults);
}

// ---------- garment dimensions vs body measurements ----------

/**
 * Brands sometimes publish the finished garment (often flat, laid out, so half the circumference).
 * That is not the body. Subtract wearing ease to get the body size it suits. If the chart says its
 * measurements were taken stretched, fabric stretch is NOT added again by the planner.
 */
export function toBodyChart(chart, { easeCm = 4 } = {}) {
  if (chart.basis !== 'garment') return { chart, notes: [] };
  const f = chart.flat ? 2 : 1;
  const notes = [`Garment dimensions converted to body sizes with ${easeCm} cm of wearing ease. Change it if the brand states otherwise.`];
  if (chart.flat) notes.push('Flat measurements were doubled to a full circumference.');
  let prevBust = null;
  let prevUnder = null;
  const sizes = chart.sizes.map((s) => {
    const bustMax = r1(s.bust[1] * f - easeCm);
    const underMax = r1(s.underBump[1] * f - easeCm);
    const out = {
      ...s,
      bust: [prevBust ?? r1(bustMax - 6), bustMax],
      underBump: [prevUnder ?? r1(underMax - 6), underMax],
      bumpMax: r1(s.bumpMax * f - easeCm),
    };
    prevBust = bustMax;
    prevUnder = underMax;
    return out;
  });
  let stretchAllowance = chart.stretchAllowance;
  if (chart.stretchedMeasurement) {
    stretchAllowance = { none: 0, some: 0, high: 0 };
    notes.push('These garment measurements were taken stretched, so fabric stretch is not added a second time.');
  } else {
    notes.push('Fabric stretch is added once, from the garment\'s fabric details.');
  }
  return {
    chart: { ...chart, basis: 'body', flat: false, sizes, stretchAllowance, derivedFrom: chart.id },
    notes,
  };
}

// ---------- compare brands, pick a chart for a product ----------

/** Which size in chart `b` is closest to size `label` in chart `a`, and do the labels agree? */
export function compareSizes(a, label, b) {
  const from = a.sizes.find((s) => s.label.toLowerCase() === String(label).toLowerCase());
  if (!from || !b.sizes.length) return null;
  const vec = (s) => [mid(s.bust), mid(s.underBump), s.bumpMax];
  const v = vec(from);
  let best = null;
  for (const s of b.sizes) {
    const w = vec(s);
    const diffs = v.map((x, i) => r1(w[i] - x));
    const distance = r1(diffs.reduce((sum, d) => sum + Math.abs(d), 0) / diffs.length);
    if (!best || distance < best.distance) best = { size: s, distance, diffs };
  }
  const sameLabel = best.size.label.toLowerCase() === from.label.toLowerCase();
  return {
    from, ...best, sameLabel,
    note: sameLabel
      ? `${a.brand || a.name} ${from.label} and ${b.brand || b.name} ${best.size.label} are about ${best.distance} cm apart on average.`
      : `${a.brand || a.name} ${from.label} is closest to ${b.brand || b.name} ${best.size.label} (about ${best.distance} cm apart). The labels differ even though the measurements are close.`,
  };
}

export function compareCharts(a, b) {
  return a.sizes.map((s) => compareSizes(a, s.label, b)).filter(Boolean);
}

/** A product's own size table wins, then the chart it names, then the fallback (flagged generic). */
export function chartForProduct(product, charts, fallback) {
  if (product?.sizeChart?.sizes?.length) return { chart: product.sizeChart, source: 'product', generic: false };
  const byId = product?.chartId ? charts.find((c) => c.id === product.chartId) : null;
  if (byId) return { chart: byId, source: 'registry', generic: false };
  return { chart: fallback, source: 'fallback', generic: true };
}

export function createChartRegistry(initial = []) {
  const list = [];
  const api = {
    add(chart) {
      const i = list.findIndex((c) => c.id === chart.id);
      if (i >= 0) list[i] = chart; else list.push(chart);
      return chart;
    },
    remove(id) { const i = list.findIndex((c) => c.id === id); if (i >= 0) list.splice(i, 1); },
    get: (id) => list.find((c) => c.id === id) || null,
    list: () => [...list],
  };
  initial.forEach((c) => api.add(c));
  return api;
}
