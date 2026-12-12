import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LM } from '../public/js/core/shape.js';
import { torsoProfile, shapeMap, describeMap } from '../public/js/core/heatmap.js';
import { fitSegments, roomAt, usableWeeks, describeSegments } from '../public/js/core/timeline.js';
import { costPerWear, bestBasket, money } from '../public/js/core/cost.js';
import { rankRack, explainBest } from '../public/js/core/rack.js';
import { planSizes } from '../public/js/core/sizes.js';

const chart = JSON.parse(readFileSync(new URL('../public/data/size-chart.json', import.meta.url)));
const [XS, S, M] = chart.sizes;

// A person as a stack of rows: half-width 50 everywhere, scaled by k, with `band(f)` changing the torso.
function person({ k = 1, band = () => 1, arm = false } = {}) {
  const w = 400 * k;
  const h = 600 * k;
  const lm = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 0 }));
  const set = (i, x, y) => { lm[i] = { x: x * k, y: y * k, visibility: 1 }; };
  set(LM.L_SHOULDER, 245, 100); set(LM.R_SHOULDER, 155, 100);
  set(LM.L_HIP, 225, 300); set(LM.R_HIP, 175, 300);
  if (arm) { set(LM.L_ELBOW, 255, 200); set(LM.L_WRIST, 255, 290); }
  const data = new Float32Array(w * h);
  for (let y = 60 * k; y < 560 * k; y++) {
    const half = 50 * k * band((y / k - 100) / 200);
    for (let x = Math.round(200 * k - half); x <= 200 * k + half + (arm ? 15 * k : 0); x++) data[y * w + x] = 1;
  }
  return torsoProfile(lm, { width: w, height: h, data });
}

test('shape map: an unchanged body at another scale is kept everywhere', () => {
  const rows = shapeMap(person(), person({ k: 2 }), 2);
  assert.ok(rows.every((r) => r.status === 'kept'), JSON.stringify(rows.map((r) => r.status)));
  assert.match(describeMap(rows)[0], /No part of your outline/);
  assert.ok(Math.abs(rows[10].after.l - rows[10].l) <= 1); // outlines line up on her photo
});

test('shape map: slimming the bump turns only the bump red', () => {
  const rows = shapeMap(person(), person({ band: (f) => (f > 0.5 && f < 0.9 ? 0.8 : 1) }), 1);
  const red = rows.filter((r) => r.status === 'narrower');
  assert.ok(red.length > 10);
  assert.ok(red.every((r) => r.zone === 'belly'));
  assert.ok(rows.filter((r) => r.zone === 'hip').every((r) => r.status === 'kept'));
  assert.match(describeMap(rows)[0], /across the bump: 20% narrower/);
  // The sentence quotes the shape check, so the two can never disagree on screen.
  assert.match(describeMap(rows, [{ key: 'belly', change: -0.17 }])[0], /across the bump: 17% narrower/);
});

test('shape map: loose fabric is wider, never red; narrowing below the bust is only uncertain', () => {
  const wide = shapeMap(person(), person({ band: () => 1.3 }), 1);
  assert.ok(wide.every((r) => r.status === 'wider'));
  assert.match(describeMap(wide)[1], /never counts against/);
  const ribs = shapeMap(person(), person({ band: (f) => (f < 0.44 ? 0.7 : 1) }), 1);
  assert.equal(ribs.some((r) => r.status === 'narrower'), false);
  assert.equal(ribs[0].status, 'uncertain');
});

test('shape map: an arm in both images is flagged as less exact, in one image as unknown', () => {
  const both = shapeMap(person({ arm: true }), person({ arm: true }), 1);
  assert.ok(both.some((r) => r.armed));
  assert.ok(both.every((r) => r.status === 'kept'));
  assert.match(describeMap(both).at(-1), /less exact/);
  const one = shapeMap(person({ arm: true }), person(), 1);
  assert.ok(one.some((r) => r.status === 'unknown'));
  assert.match(describeMap(one).at(-1), /shown in grey/);
});

const body = { week: 20, bust: 90, underBump: 94, bump: 96, garment: 'dress', stretch: 'some' };

test('fit timeline: agrees with the planner and separates fast from average growth', () => {
  const seg = fitSegments(body, chart, S);
  assert.deepEqual(seg.map((s) => s.state), ['fits', 'maybe', 'tight'].slice(0, seg.length));
  assert.equal(seg[0].from, 20);
  assert.equal(seg.at(-1).to, 40);
  const plan = planSizes({ ...body, targetWeek: 40 }, chart);
  assert.equal(plan.now, S);
  assert.equal(seg[0].to + 1, plan.outgrowWeek); // "fits" ends exactly when the planner says it gets tight
  assert.match(describeSegments(seg), /^fits weeks 20 to 32, may get tight/);
});

test('fit timeline: a size above her range is roomy, one below is tight from the start', () => {
  assert.equal(fitSegments(body, chart, M)[0].state, 'loose');
  assert.equal(fitSegments(body, chart, XS)[0].state, 'tight');
  assert.equal(usableWeeks(body, chart, XS, 40).low, 0);
  assert.equal(fitSegments({ week: 20, garment: 'dress' }, chart, S), null);
  const now = roomAt(body, chart, S, 20);
  assert.equal(now.fast, now.typical);
  assert.ok(roomAt(body, chart, S, 36).fast < roomAt(body, chart, S, 36).typical);
});

test('cost per wear: a range from cautious and average growth, nothing without a price', () => {
  const c = costPerWear({ price: 60, perWeek: 2, weeks: { low: 10, high: 15 } });
  assert.deepEqual(c, { wears: { low: 20, high: 30 }, high: 3, low: 2 });
  assert.equal(costPerWear({ price: '', perWeek: 2, weeks: { low: 10, high: 15 } }), null);
  assert.equal(costPerWear({ price: 60, perWeek: 2, weeks: { low: 0, high: 0 } }), null);
  assert.equal(money(60, 'USD'), '$60');
  assert.equal(money(2.5, 'GBP'), '£2.50');
});

test('budget: picks the most wears it can afford, and never a piece that failed the shape check', () => {
  const items = [
    { id: 'fake', price: 1, wears: 999, verdict: 'fail' },
    { id: 'warned', price: 1, wears: 999, verdict: 'warn' },
    { id: 'big', price: 80, wears: 40, verdict: 'pass' },
    { id: 'a', price: 50, wears: 25, verdict: 'pass' },
    { id: 'b', price: 45, wears: 25, verdict: 'pass' },
  ];
  const r = bestBasket(items, 100);
  assert.deepEqual(r.picks.map((i) => i.id), ['a', 'b']);
  assert.equal(r.total, 95);
  assert.deepEqual(r.left, [{ id: 'fake', reason: 'shape' }, { id: 'warned', reason: 'check' }, { id: 'big', reason: 'value' }]);
  assert.deepEqual(bestBasket(items, 100, 1).picks.map((i) => i.id), ['big']);
  assert.deepEqual(bestBasket(items, 10).picks, []);
});

test('ranking by price or cost per wear still puts shape first and unwearable pieces last', () => {
  const plan = (o) => planSizes({ ...body, targetWeek: 36, ...o }, chart);
  const items = [
    { name: 'failCheap', verdict: 'fail', plan: plan(), price: 1, perWear: 0.1 },
    { name: 'noSize', verdict: 'pass', checks: [], plan: plan({ bust: 150 }), price: 2, perWear: null },
    { name: 'dear', verdict: 'pass', checks: [], plan: plan(), price: 90, perWear: 1 },
    { name: 'cheap', verdict: 'pass', checks: [], plan: plan(), price: 30, perWear: 3 },
  ];
  const order = (p) => rankRack(items, p).map((x) => x.name);
  assert.deepEqual(order('price'), ['cheap', 'dear', 'noSize', 'failCheap']);
  assert.deepEqual(order('perWear'), ['dear', 'cheap', 'noSize', 'failCheap']);
  assert.equal(explainBest(rankRack(items, 'price'), 'price'), 'It kept your shape and has the lowest price.');
  assert.match(explainBest(rankRack(items.slice(0, 3), 'price'), 'price'), /only piece/);
  assert.equal(rankRack([items[1], items[0]])[0].best, false);
});
