import test from 'node:test';
import assert from 'node:assert/strict';
import { LM, measureBody, compareShape, runWidth, chooseLegRef } from '../public/js/core/shape.js';

const W = 800;
const H = 1000;

function landmarks({ shoulderY = 200, hipY = 500, ankleY = 900, legScale = 1 } = {}) {
  const lm = Array.from({ length: 33 }, () => ({ x: 400, y: 100, visibility: 1 }));
  lm[LM.L_SHOULDER] = { x: 300, y: shoulderY, visibility: 1 };
  lm[LM.R_SHOULDER] = { x: 500, y: shoulderY, visibility: 1 };
  lm[LM.L_HIP] = { x: 340, y: hipY, visibility: 1 };
  lm[LM.R_HIP] = { x: 460, y: hipY, visibility: 1 };
  lm[LM.L_KNEE] = { x: 350, y: hipY + 200 * legScale, visibility: 1 };
  lm[LM.R_KNEE] = { x: 450, y: hipY + 200 * legScale, visibility: 1 };
  lm[LM.L_ANKLE] = { x: 350, y: hipY + (ankleY - 500) * legScale, visibility: 1 };
  lm[LM.R_ANKLE] = { x: 450, y: hipY + (ankleY - 500) * legScale, visibility: 1 };
  return lm;
}

// Body mask: 200px-wide torso with a wider bump between 60% and 95% of the torso.
function mask({ bumpW = 280, hipW = 240, shoulderY = 200, hipY = 500 } = {}) {
  const data = new Float32Array(W * H);
  const fill = (y, w) => {
    const l = Math.round(400 - w / 2);
    for (let x = l; x < l + w; x++) data[y * W + x] = 1;
  };
  for (let y = shoulderY - 20; y < hipY + 80; y++) {
    const f = (y - shoulderY) / (hipY - shoulderY);
    if (f >= 0.6 && f <= 0.95) fill(y, bumpW);
    else if (f > 0.95) fill(y, hipW);
    else fill(y, 200);
  }
  return { width: W, height: H, data };
}

test('runWidth measures the run through the centre', () => {
  const m = mask();
  assert.equal(runWidth(m, 300, 400).w, 200);
  assert.equal(runWidth(m, 450, 400).w, 280);
  assert.equal(runWidth(m, 950, 400).w, 0);
});

test('measureBody gives scale-free ratios', () => {
  const b = measureBody(landmarks(), mask());
  assert.equal(b.shoulderW, 200);
  assert.equal(b.bellyW, 280);
  assert.ok(Math.abs(b.ratios.belly - 1.4) < 1e-9);
  assert.ok(Math.abs(b.ratios.torsoLeg - 300 / 400) < 1e-9);
});

test('identical images pass', () => {
  const b = measureBody(landmarks(), mask());
  assert.equal(compareShape(b, b).verdict, 'pass');
});

test('a 15% narrower bump fails', () => {
  const before = measureBody(landmarks(), mask());
  const after = measureBody(landmarks(), mask({ bumpW: 238 }));
  const cmp = compareShape(before, after);
  assert.equal(cmp.verdict, 'fail');
  assert.equal(cmp.checks.find((c) => c.key === 'belly').status, 'fail');
});

test('a 7% narrower bump warns, 3% passes', () => {
  const before = measureBody(landmarks(), mask());
  assert.equal(compareShape(before, measureBody(landmarks(), mask({ bumpW: 260 }))).verdict, 'warn');
  assert.equal(compareShape(before, measureBody(landmarks(), mask({ bumpW: 272 }))).verdict, 'pass');
});

test('a wider (loose) garment is not a failure', () => {
  const before = measureBody(landmarks(), mask());
  const cmp = compareShape(before, measureBody(landmarks(), mask({ bumpW: 330, hipW: 300 })));
  assert.equal(cmp.verdict, 'pass');
  assert.match(cmp.checks[0].message, /wider/);
});

test('longer legs (AI elongation) fail on height to shoulders', () => {
  const before = measureBody(landmarks(), mask());
  const after = measureBody(landmarks({ legScale: 1.3 }), mask());
  const cmp = compareShape(before, after);
  assert.equal(cmp.checks.find((c) => c.key === 'height').status, 'fail');
  assert.match(cmp.checks.find((c) => c.key === 'height').message, /taller/);
});

test('an arm resting against the hip is not counted as body width', () => {
  // Arm hanging at the left side, merged into the mask from y=380 to y=600.
  const lm = landmarks();
  lm[LM.L_ELBOW] = { x: 270, y: 380, visibility: 1 };
  lm[LM.L_WRIST] = { x: 268, y: 560, visibility: 1 };
  lm[LM.R_ELBOW] = { x: 600, y: 380, visibility: 1 };
  lm[LM.R_WRIST] = { x: 640, y: 560, visibility: 1 };
  const m = mask();
  for (let y = 380; y < 600; y++) for (let x = 250; x < 300; x++) m.data[y * W + x] = 1;
  const clean = measureBody(lm, mask());
  const withArm = measureBody(lm, m);
  assert.ok(Math.abs(withArm.hipW - clean.hipW) <= 2, `hip ${withArm.hipW} vs ${clean.hipW}`);
  assert.equal(compareShape(withArm, clean).verdict, 'pass');
});

test('same ratios at a different photo scale pass', () => {
  // Shopper photo at full size vs result at half size: ratios match.
  const small = { width: W / 2, height: H / 2, data: new Float32Array((W / 2) * (H / 2)) };
  const big = mask();
  for (let y = 0; y < H / 2; y++) for (let x = 0; x < W / 2; x++) small.data[y * (W / 2) + x] = big.data[(y * 2) * W + x * 2];
  const lmSmall = landmarks().map((p) => ({ ...p, x: p.x / 2, y: p.y / 2 }));
  const cmp = compareShape(measureBody(landmarks(), big), measureBody(lmSmall, small));
  assert.equal(cmp.verdict, 'pass');
});

const norm = (lm) => lm.map((p) => ({ ...p, x: p.x / W, y: p.y / H }));

test('chooseLegRef falls back to knees when ankles are hidden', () => {
  const a = norm(landmarks());
  const b = norm(landmarks());
  b[LM.L_ANKLE] = { ...b[LM.L_ANKLE], visibility: 0.1 };
  assert.equal(chooseLegRef(a, a), 'ankle');
  assert.equal(chooseLegRef(a, b), 'knee');
});

test('chooseLegRef ignores "visible" ankles outside the photo', () => {
  const a = norm(landmarks());
  const b = norm(landmarks());
  for (const i of [LM.L_ANKLE, LM.R_ANKLE]) b[i] = { ...b[i], y: 1.12, visibility: 0.75 };
  assert.equal(chooseLegRef(a, b), 'knee');
});

test('chooseLegRef gives up when knees are hidden too', () => {
  const a = norm(landmarks());
  const b = norm(landmarks());
  for (const i of [LM.L_ANKLE, LM.R_ANKLE, LM.L_KNEE]) b[i] = { ...b[i], visibility: 0.1 };
  assert.equal(chooseLegRef(a, b), null);
});

test('legs out of frame: height is skipped, not guessed', () => {
  const before = measureBody(landmarks(), mask(), { legRef: null });
  const after = measureBody(landmarks({ legScale: 1.4 }), mask(), { legRef: null });
  const cmp = compareShape(before, after);
  const h = cmp.checks.find((c) => c.key === 'height');
  assert.equal(h.status, 'skip');
  assert.equal(cmp.verdict, 'pass');
});

test('a garment that moves the shoulder landmarks does not fake a narrower body', () => {
  // Real try-on (non-pregnant, body unchanged): shoulder landmarks moved 7.5%
  // wider under the dress's seams. Dividing by shoulder width alone warned.
  const lm = landmarks();
  lm[LM.L_SHOULDER] = { ...lm[LM.L_SHOULDER], x: 292.5 };
  lm[LM.R_SHOULDER] = { ...lm[LM.R_SHOULDER], x: 507.5 };
  const cmp = compareShape(measureBody(landmarks(), mask()), measureBody(lm, mask()));
  assert.equal(cmp.verdict, 'pass', JSON.stringify(cmp.checks.map((c) => [c.key, c.change])));
});

test('an erased bump fails even when the shoulders shift a little', () => {
  // Real Clothsy result on a pregnant photo: bump outline −15%, shoulders −4%.
  const lm = landmarks();
  lm[LM.L_SHOULDER] = { ...lm[LM.L_SHOULDER], x: 304 };
  lm[LM.R_SHOULDER] = { ...lm[LM.R_SHOULDER], x: 496 };
  const cmp = compareShape(measureBody(landmarks(), mask()), measureBody(lm, mask({ bumpW: 238 })));
  assert.equal(cmp.checks.find((c) => c.key === 'belly').status, 'fail');
});
