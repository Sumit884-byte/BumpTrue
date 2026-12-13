import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalizeChart, validateChart, parseChartJson, parseChartCsv, chartToCsv, parseChartText, rowsToChart,
  toBodyChart, compareSizes, compareCharts, chartForProduct, chartAge, createChartRegistry, parseUkSizes,
} from '../public/js/core/charts.js';
import { convertSize, inToCm, cmToIn, letterRank } from '../public/js/core/units.js';
import { planSizes } from '../public/js/core/sizes.js';

const base = JSON.parse(readFileSync(new URL('../public/data/size-chart.json', import.meta.url)));
const defaults = { growth: base.growth, stretchAllowance: base.stretchAllowance };

const CSV = `# brand: Example Brand
# name: Maternity
# unit: cm
# kind: brand-published
# source: https://example.test/size-guide
# retrieved: 2026-11-01
label,uk,bust_min,bust_max,underbump_min,underbump_max,bump_max
S,8-10,84,92,88,96,104
M,12,92,98,96,102,112
L,14-16,98,106,102,110,120
`;

test('unit helpers convert and say when a size cannot be converted', () => {
  assert.equal(inToCm(10), 25.4);
  assert.equal(cmToIn(25.4), 10);
  assert.equal(convertSize(10, 'UK', 'US'), 6);
  assert.equal(convertSize(10, 'UK', 'EU'), 38);
  assert.equal(convertSize(6, 'US', 'UK'), 10);
  assert.equal(convertSize(38, 'EU', 'UK'), 10);
  assert.equal(convertSize(10, 'IN', 'UK'), null); // India has no single numeric scale
  assert.equal(convertSize('x', 'UK', 'US'), null);
  assert.equal(letterRank('xl'), 5);
  assert.equal(letterRank('42'), null);
  assert.deepEqual(parseUkSizes('8-12'), ['8', '10', '12']);
  assert.deepEqual(parseUkSizes('14, 16'), ['14', '16']);
});

test('a CSV chart parses, keeps its source, and round-trips', () => {
  const r = parseChartCsv(CSV, { defaults });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.chart.brand, 'Example Brand');
  assert.equal(r.chart.source.kind, 'brand-published');
  assert.equal(r.chart.source.retrievedAt, '2026-11-01');
  assert.deepEqual(r.chart.sizes[0].prePregnancy, ['8', '10']);
  assert.deepEqual(r.chart.sizes[1].bust, [92, 98]);
  const again = parseChartCsv(chartToCsv(r.chart), { defaults });
  assert.equal(again.ok, true);
  assert.deepEqual(again.chart.sizes.map((s) => [s.label, s.bust, s.underBump, s.bumpMax]),
    r.chart.sizes.map((s) => [s.label, s.bust, s.underBump, s.bumpMax]));
  assert.equal(again.chart.source.url, 'https://example.test/size-guide');
});

test('inches are converted to centimetres on import', () => {
  const r = parseChartCsv('# unit: in\nlabel,bust,underbump,bump_max\nM,36-38,38-40,44\n', { defaults });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.chart.sizes[0].bust, [91.4, 96.5]);
  assert.equal(r.chart.sizes[0].bumpMax, 111.8);
  assert.equal(r.chart.unit, 'cm');
});

test('bad charts are rejected with the row to fix, never silently repaired', () => {
  const bad = parseChartCsv('label,bust_min,bust_max,underbump_min,underbump_max,bump_max\nS,90,80,88,96,104\nM,92,98,,,112\nS,98,106,102,110,120\n', { defaults });
  assert.equal(bad.ok, false);
  const text = bad.errors.map((e) => e.message).join(' | ');
  assert.match(text, /S: bust minimum 90 is above its maximum 80/);
  assert.match(text, /Row 3: a bust, under-bump or bump value is missing/);
  assert.match(text, /duplicate size label/);
  assert.equal(parseChartCsv('size\nS\n').ok, false);
  assert.equal(parseChartCsv('label\n').ok, false);
  assert.equal(parseChartJson('not json').ok, false);
  assert.equal(parseChartJson('[]').ok, false);
  assert.equal(validateChart({ sizes: [] }).ok, false);
});

test('JSON charts validate; examples, old charts and unusual units are flagged as warnings', () => {
  const example = normalizeChart({ ...base, source: { kind: 'example', retrievedAt: '2024-01-01' } }, { defaults });
  const v = validateChart(example, { now: new Date('2026-12-01') });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.ok(v.warnings.some((w) => /example chart/.test(w)));
  assert.ok(v.warnings.some((w) => /more than a year ago/.test(w)));
  assert.equal(chartAge(example, new Date('2026-12-01')).stale, true);
  assert.equal(chartAge({ source: {} }).days, null);
  const odd = normalizeChart({ brand: 'X', sizes: [{ label: 'M', bust: [36, 38], underBump: [38, 40], bumpMax: 44 }] }); // inches given as cm
  assert.ok(validateChart(odd).warnings.some((w) => /looks unusual/.test(w)));
  const j = parseChartJson(JSON.stringify({ brand: 'B', name: 'N', sizes: [{ label: 'S', uk: '8', bust: [84, 90], underBump: [88, 94], bumpMax: 100 }] }), { defaults });
  assert.equal(j.ok, true);
  assert.equal(j.chart.id, 'b-n');
});

test('an imported chart works in the planner and changes the answer', () => {
  const { chart } = parseChartCsv(CSV, { defaults });
  const plan = planSizes({ week: 20, bust: 90, underBump: 94, bump: 98, garment: 'dress', stretch: 'none', targetWeek: 36 }, chart);
  assert.equal(plan.mode, 'measured');
  assert.ok(plan.now && plan.later);
  const pre = planSizes({ prePregnancy: '12', garment: 'dress' }, chart);
  assert.equal(pre.now.label, 'M');
});

test('OCR-style text becomes draft rows with every doubtful cell listed', () => {
  const text = [
    'Size UK Bust Under bump Bump',
    'S 8-10 84-92 88-96 104',
    'M | 12 | 92 - 98 | 96–102 | 112',
    'L 14-16 98-1O6 102-110 12O',
    'XL 18 oops 110-118 126',
    '',
  ].join('\n');
  const { rows, skipped } = parseChartText(text);
  assert.equal(skipped.length, 1); // the header line
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0].cells.bust, [84, 92]);
  assert.equal(rows[0].cells.bumpMax, 104);
  assert.deepEqual(rows[1].cells.bust, [92, 98]);
  assert.deepEqual(rows[1].cells.underBump, [96, 102]);
  assert.deepEqual(rows[2].cells.bust, [98, 106]); // 1O6 read as 106
  assert.equal(rows[2].cells.bumpMax, 120); // 12O read as 120
  assert.deepEqual(rows[2].corrected.sort(), ['bumpMax', 'bust']);
  assert.deepEqual(rows[3].issues, ['bust']);
  assert.equal(rowsToChart(rows, { brand: 'OCR' }, { defaults }).ok, false); // the bad row blocks it
  const fixed = rows.slice(0, 3);
  assert.equal(rowsToChart(fixed, { brand: 'OCR', source: { kind: 'ocr-verified' } }, { defaults }).ok, true);
});

test('garment dimensions are turned into body sizes without counting stretch twice', () => {
  const garment = normalizeChart({
    brand: 'G', name: 'Dress', basis: 'garment', flat: true,
    sizes: [
      { label: 'S', bust: [0.1, 50], underBump: [0.1, 48], bumpMax: 54 },
      { label: 'M', bust: [0.1, 54], underBump: [0.1, 52], bumpMax: 58 },
    ],
  }, { defaults });
  const body = toBodyChart(garment, { easeCm: 4 });
  assert.equal(body.chart.basis, 'body');
  assert.equal(body.chart.sizes[0].bust[1], 96); // 50 x 2 - 4
  assert.equal(body.chart.sizes[1].bust[0], 96);
  assert.equal(body.chart.sizes[1].bumpMax, 112);
  assert.ok(body.notes.some((n) => /doubled/.test(n)));
  assert.deepEqual(body.chart.stretchAllowance, defaults.stretchAllowance);
  const stretched = toBodyChart({ ...garment, stretchedMeasurement: true });
  assert.deepEqual(stretched.chart.stretchAllowance, { none: 0, some: 0, high: 0 });
  assert.ok(stretched.notes.some((n) => /not added a second time/.test(n)));
  assert.equal(toBodyChart({ basis: 'body', id: 'x' }).chart.id, 'x');
});

test('sizes are compared across brands by measurements, not labels', () => {
  const a = parseChartCsv(CSV, { defaults }).chart;
  const b = parseChartCsv('# brand: Other\nlabel,bust_min,bust_max,underbump_min,underbump_max,bump_max\nS,80,88,84,92,100\nM,88,94,92,98,108\nL,94,102,98,106,116\n', { defaults }).chart;
  const m = compareSizes(a, 'M', b);
  assert.equal(m.size.label, 'L');
  assert.equal(m.sameLabel, false);
  assert.match(m.note, /labels differ/);
  assert.equal(compareSizes(a, 'S', a).sameLabel, true);
  assert.equal(compareSizes(a, 'nope', b), null);
  assert.equal(compareCharts(a, b).length, 3);
});

test('a product uses its own size table first, then its chart, then a flagged fallback', () => {
  const brand = parseChartCsv(CSV, { defaults }).chart;
  const registry = createChartRegistry([brand]);
  const fallback = base;
  const own = { sizes: [{ label: 'S' }] };
  assert.equal(chartForProduct({ sizeChart: own, chartId: brand.id }, registry.list(), fallback).source, 'product');
  assert.equal(chartForProduct({ chartId: brand.id }, registry.list(), fallback).chart, brand);
  const none = chartForProduct({ chartId: 'missing' }, registry.list(), fallback);
  assert.equal(none.generic, true);
  registry.remove(brand.id);
  assert.equal(registry.list().length, 0);
});

import { DEFAULT_GROWTH, DEFAULT_STRETCH } from '../public/js/core/charts.js';

test('a chart with no growth data of its own borrows the shipped assumptions, and they match the example file', () => {
  assert.deepEqual(DEFAULT_GROWTH, { fromWeek: base.growth.fromWeek, toWeek: base.growth.toWeek, bust: base.growth.bust, underBump: base.growth.underBump, bump: base.growth.bump });
  assert.deepEqual(DEFAULT_STRETCH, base.stretchAllowance);
  const bare = parseChartCsv('label,bust_min,bust_max,underbump_min,underbump_max,bump_max\nS,84,92,88,96,104\n');
  assert.equal(bare.ok, true);
  assert.deepEqual(bare.chart.growth, DEFAULT_GROWTH);
  const plan = planSizes({ week: 20, bust: 88, underBump: 92, bump: 96, garment: 'dress', stretch: 'none' }, bare.chart);
  assert.equal(plan.mode, 'measured'); // the planner does not crash on a chart that came without growth data
});
