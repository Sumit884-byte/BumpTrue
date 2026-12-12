import test from 'node:test';
import assert from 'node:assert/strict';
import { LM } from '../public/js/core/shape.js';
import { poseDifference, proportionChecks, verifyBody, verificationConfidence } from '../public/js/core/verification.js';

const measure = (k = 1) => ({
  shoulderW: 100 * k, hipW: 90 * k, torsoLen: 200 * k, legLen: 300 * k, bodyHeight: 500 * k,
});

function landmarks(k = 1) {
  const lm = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 1 }));
  const set = (i, x, y) => { lm[i] = { x: x * k, y: y * k, visibility: 1 }; };
  set(LM.L_SHOULDER, 120, 100); set(LM.R_SHOULDER, 80, 100);
  set(LM.L_HIP, 115, 300); set(LM.R_HIP, 85, 300);
  set(LM.L_KNEE, 115, 450); set(LM.R_KNEE, 85, 450);
  set(LM.L_ANKLE, 115, 600); set(LM.R_ANKLE, 85, 600);
  set(LM.L_ELBOW, 140, 190); set(LM.R_ELBOW, 60, 190);
  set(LM.L_WRIST, 145, 280); set(LM.R_WRIST, 55, 280);
  return lm;
}

test('proportions are scale-independent', () => {
  const checks = proportionChecks(measure(), measure(1.4));
  assert.ok(checks.every((c) => c.status === 'pass'));
});

test('body verification catches proportion changes and side failures', () => {
  const before = measure();
  const after = { ...measure(), shoulderW: 135 };
  const cmp = { verdict: 'pass', checks: [], notes: [] };
  const result = verifyBody({ before, after, cmp, beforeLandmarks: landmarks(), afterLandmarks: landmarks() });
  assert.equal(result.verdict, 'fail');
  assert.ok(result.checks.some((c) => c.key === 'shoulderHip' && c.status === 'fail'));

  const side = { verdict: 'fail', checks: [], notes: [], confidence: 0.9 };
  const withSide = verifyBody({ before, after: measure(), cmp, beforeLandmarks: landmarks(), afterLandmarks: landmarks(), side });
  assert.equal(withSide.verdict, 'fail');
});

test('pose difference lowers confidence and unverifiable is explicit', () => {
  const before = landmarks();
  const after = landmarks();
  after[LM.L_WRIST] = { x: 40, y: 150, visibility: 1 };
  const pose = poseDifference(before, after);
  assert.equal(pose.state, 'different');
  assert.ok(pose.score < 0.8);

  const cmp = { verdict: 'pass', checks: [], notes: [] };
  const result = verifyBody({ before: measure(), after: measure(), cmp, beforeLandmarks: before, afterLandmarks: after });
  assert.equal(result.verdict, 'warn');
  assert.ok(result.confidence.score < 0.8);
  assert.equal(verifyBody({}).verdict, 'unverifiable');
  assert.equal(verificationConfidence({}).label, 'low');
});