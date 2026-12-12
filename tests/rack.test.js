import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rankRack, fitOutlook } from '../public/js/core/rack.js';
import { planSizes } from '../public/js/core/sizes.js';
import { createLimiter } from '../server/limiter.js';

const chart = JSON.parse(readFileSync(new URL('../public/data/size-chart.json', import.meta.url)));
const body = { week: 20, bust: 90, underBump: 94, bump: 96, targetWeek: 36 };
const plan = (garment, stretch) => planSizes({ ...body, garment, stretch }, chart);
const kept = (change = 0) => [{ key: 'belly', change, status: 'pass' }];

test('shape outranks fit, and a changed shape is never the best pick', () => {
  const lasts = plan('underBump', 'some');
  const sizeUp = plan('dress', 'none');
  const r = rankRack([
    { name: 'failed', verdict: 'fail', checks: [], plan: lasts },
    { name: 'error', verdict: 'error', plan: lasts },
    { name: 'warned', verdict: 'warn', checks: [], plan: lasts },
    { name: 'kept', verdict: 'pass', checks: kept(), plan: sizeUp },
  ]);
  assert.deepEqual(r.map((x) => x.name), ['kept', 'warned', 'failed', 'error']);
  assert.deepEqual(r.map((x) => x.best), [true, false, false, false]);
  assert.equal(rankRack([{ verdict: 'fail' }, { verdict: 'warn' }]).some((x) => x.best), false);
});

test('among pieces that kept her shape, the one that lasts longer comes first', () => {
  const r = rankRack([
    { name: 'sizeUp', verdict: 'pass', checks: kept(), plan: plan('dress', 'none') },
    { name: 'lasts', verdict: 'pass', checks: kept(-0.03), plan: plan('underBump', 'some') },
  ]);
  assert.deepEqual(r.map((x) => [x.name, x.fit.level]), [['lasts', 'lasts'], ['sizeUp', 'sizeUp']]);
});

test('no measurements: nothing is claimed about fit, and the closest shape wins', () => {
  const none = planSizes({ prePregnancy: '10', garment: 'dress' }, chart);
  assert.equal(fitOutlook(none).level, 'unknown');
  const r = rankRack([
    { name: 'a', verdict: 'pass', checks: kept(-0.04), plan: none },
    { name: 'b', verdict: 'pass', checks: kept(0.1), plan: none },
  ]);
  assert.equal(r[0].name, 'b');
});

test('limiter: calls over the limit wait for the window, in order', async () => {
  let clock = 0;
  const take = createLimiter({ max: 2, windowMs: 1000, now: () => clock, sleep: async (ms) => { clock += ms; } });
  const at = [];
  await Promise.all([0, 1, 2, 3, 4].map((i) => take().then(() => at.push([i, clock]))));
  assert.deepEqual(at.map(([i]) => i), [0, 1, 2, 3, 4]);
  assert.equal(clock, 2000); // five calls at two per second need two waits
});
