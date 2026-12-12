import test from 'node:test';
import assert from 'node:assert/strict';
import { rankRack, explainBest } from '../public/js/core/rack.js';
import { verifyBody } from '../public/js/core/verification.js';

const plan = { mode: 'measured', now: { label: 'S' }, later: { label: 'S' }, targetWeek: 36, outgrowWeek: null };

test('ranking keeps body shape first and does not recommend a garment-fidelity failure', () => {
  const items = [
    { name: 'wrong garment', verdict: 'pass', plan, fidelity: { verdict: 'fail' } },
    { name: 'good', verdict: 'pass', plan, fidelity: { verdict: 'pass' } },
    { name: 'body changed', verdict: 'fail', plan, fidelity: { verdict: 'pass' } },
  ];
  const ranked = rankRack(items);
  assert.deepEqual(ranked.map((r) => r.name), ['good', 'wrong garment', 'body changed']);
  assert.equal(ranked[0].best, true);
  assert.equal(ranked.find((r) => r.name === 'wrong garment').best, false);
  assert.match(explainBest(ranked), /colours and details/);
});

test('verification result carries into ranking without hiding a fail', () => {
  const cmp = { verdict: 'pass', checks: [], notes: [] };
  const before = { shoulderW: 100, hipW: 90, torsoLen: 200, legLen: 300, bodyHeight: 500 };
  const verification = verifyBody({
    before,
    after: { ...before, shoulderW: 140 },
    cmp,
    beforeLandmarks: null,
    afterLandmarks: null,
  });
  const ranked = rankRack([
    { name: 'changed proportions', verdict: verification.verdict, plan, fidelity: { verdict: 'pass' } },
    { name: 'verified', verdict: 'pass', plan, fidelity: { verdict: 'pass' } },
  ]);
  assert.equal(verification.verdict, 'fail');
  assert.equal(ranked[0].name, 'verified');
  assert.equal(ranked[1].best, false);
});