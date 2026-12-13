import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rankRack, fitOutlook, tryOnTarget, tryOnPlan, MAX_RACK } from '../public/js/core/rack.js';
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

// ---------- Try it on runs one piece, so one press costs one credit ----------

const pieces = (n) => Array.from({ length: n }, (_, i) => ({ title: `Dress ${i + 1}` }));

test('Try it on targets the piece picked last, or the newest one, and never more than one', () => {
  const rack = pieces(4);
  assert.equal(tryOnTarget(rack, undefined), rack[3], 'nothing picked: the newest piece');
  assert.equal(tryOnTarget(rack, rack[1]), rack[1], 'a picked piece wins');
  assert.equal(tryOnTarget(rack, { title: 'removed' }), rack[3], 'a pick that is no longer on the rack falls back to the newest');
  assert.equal(tryOnTarget([], rack[0]), null);
  assert.equal(tryOnTarget(undefined, undefined), null);
  for (let n = 1; n <= MAX_RACK; n++) {
    const plan = tryOnPlan({ rack: pieces(n), selected: null });
    assert.equal(plan.credits, 1, `${n} pieces on the rack`);
    assert.ok(plan.target && !Array.isArray(plan.target), 'a single piece, never a list');
  }
});

test('a piece that already has a result is not run again, and one that failed to finish can be', () => {
  const rack = pieces(3);
  assert.deepEqual(tryOnPlan({ rack: [], selected: null }), { target: null, credits: 0, blocked: 'empty' });
  assert.deepEqual(tryOnPlan({ rack, selected: rack[0], tried: [{ garment: rack[0] }] }), { target: rack[0], credits: 0, blocked: 'already-tried' });
  assert.deepEqual(tryOnPlan({ rack, selected: rack[0], tried: [{ garment: rack[0], error: 'Try-on failed (502).' }] }), { target: rack[0], credits: 1, blocked: null });
  // Another piece's result does not block this one.
  assert.deepEqual(tryOnPlan({ rack, selected: rack[1], tried: [{ garment: rack[0] }] }), { target: rack[1], credits: 1, blocked: null });
  // Picking the newest after trying the others still costs exactly one credit.
  assert.equal(tryOnPlan({ rack, selected: null, tried: [{ garment: rack[0] }, { garment: rack[1] }] }).credits, 1);
});
