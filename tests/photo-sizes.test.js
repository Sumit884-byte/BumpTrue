import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LM } from '../public/js/core/shape.js';
import { photoChecks, laplacianVariance, meanLuminance } from '../public/js/core/photo.js';
import { planSizes, project } from '../public/js/core/sizes.js';

const chart = JSON.parse(readFileSync(new URL('../public/data/size-chart.json', import.meta.url)));
const goodStats = { width: 1000, height: 1500, luma: 130, sharpness: 120 };

function pose(overrides = {}) {
  const lm = Array.from({ length: 33 }, () => ({ x: 500, y: 200, visibility: 0.99 }));
  lm[LM.NOSE] = { x: 500, y: 150, visibility: 0.99 };
  lm[LM.L_SHOULDER] = { x: 420, y: 350, visibility: 0.99 };
  lm[LM.R_SHOULDER] = { x: 580, y: 350, visibility: 0.99 };
  lm[LM.L_HIP] = { x: 450, y: 700, visibility: 0.99 };
  lm[LM.R_HIP] = { x: 550, y: 700, visibility: 0.99 };
  lm[LM.L_KNEE] = { x: 455, y: 1000, visibility: 0.99 };
  lm[LM.R_KNEE] = { x: 545, y: 1000, visibility: 0.99 };
  lm[LM.L_ANKLE] = { x: 455, y: 1350, visibility: 0.99 };
  lm[LM.R_ANKLE] = { x: 545, y: 1350, visibility: 0.99 };
  lm[LM.L_WRIST] = { x: 300, y: 650, visibility: 0.99 };
  lm[LM.R_WRIST] = { x: 700, y: 650, visibility: 0.99 };
  for (const [k, v] of Object.entries(overrides)) lm[k] = { ...lm[k], ...v };
  return lm;
}

test('a good photo passes', () => {
  const r = photoChecks([pose()], goodStats);
  assert.equal(r.ok, true);
  assert.ok(r.checks.every((c) => c.ok));
});

test('no person, two people, cut-off hips and side view are blocked', () => {
  assert.equal(photoChecks([], goodStats).ok, false);
  assert.equal(photoChecks([pose(), pose()], goodStats).ok, false);
  const short = { ...goodStats, height: 740 }; // cropped just below the hip joints
  const cut = photoChecks([pose()], short);
  assert.equal(cut.ok, false);
  assert.equal(cut.checks.find((c) => c.id === 'in-frame').ok, false);
  const side = photoChecks([pose({ [LM.L_SHOULDER]: { x: 495 }, [LM.R_SHOULDER]: { x: 505 } })], goodStats);
  assert.equal(side.checks.find((c) => c.id === 'frontal').ok, false);
  const turned = photoChecks([pose({ [LM.L_SHOULDER]: { z: -300 }, [LM.R_SHOULDER]: { z: 100 } })], goodStats);
  assert.equal(turned.checks.find((c) => c.id === 'frontal').ok, false);
});

test('feet out of frame warn but are not blocked', () => {
  // Typical maternity photo: cropped at the knees; MediaPipe still guesses ankles.
  const r = photoChecks([pose({ [LM.L_ANKLE]: { y: 1600, visibility: 0.7 }, [LM.R_ANKLE]: { y: 1600, visibility: 0.7 } })], goodStats);
  assert.equal(r.ok, true);
  assert.equal(r.checks.find((c) => c.id === 'feet').level, 'warn');
});

test('dark or blurry photos warn but are not blocked', () => {
  const r = photoChecks([pose()], { ...goodStats, luma: 30, sharpness: 5 });
  assert.equal(r.ok, true);
  assert.equal(r.checks.find((c) => c.id === 'lighting').level, 'warn');
  assert.equal(r.checks.find((c) => c.id === 'sharpness').level, 'warn');
});

test('image stats behave', () => {
  const flat = new Float32Array(100).fill(100);
  assert.equal(meanLuminance(flat), 100);
  assert.equal(laplacianVariance(flat, 10, 10), 0);
  const checker = Float32Array.from({ length: 100 }, (_, i) => ((i % 10) + Math.floor(i / 10)) % 2 ? 255 : 0);
  assert.ok(laplacianVariance(checker, 10, 10) > 1000);
});

test('projection only grows after week 12 and stops at week 40', () => {
  assert.equal(project(90, 'bump', 8, 12, chart.growth, 'typical'), 90);
  assert.equal(project(90, 'bump', 30, 50, chart.growth, 'typical'), 90 + 10 * 0.8);
});

test('planner: no measurements falls back to pre-pregnancy size', () => {
  const p = planSizes({ prePregnancy: '10', week: 20, garment: 'dress', stretch: 'some' }, chart);
  assert.equal(p.mode, 'prePregnancy');
  assert.equal(p.now.label, 'S');
});

test('planner: bump growth moves a dress up a size by week 36', () => {
  const p = planSizes({ prePregnancy: '10', week: 20, bust: 90, underBump: 94, bump: 96, garment: 'dress', stretch: 'none', targetWeek: 36 }, chart);
  assert.equal(p.now.label, 'S');
  // Bump 96 + 16 weeks × 1.1 = 113.6 cm, over S (108), within M (114).
  assert.equal(p.later.label, 'M');
  assert.ok(p.outgrowWeek > 20 && p.outgrowWeek <= 36);
  assert.match(p.headline, /If you want to buy once, choose M/);
});

test('planner: under-bump bottoms ignore the bump', () => {
  const p = planSizes({ week: 20, underBump: 94, bump: 120, garment: 'underBump', stretch: 'none', targetWeek: 36 }, chart);
  assert.equal(p.now.label, 'S');
});

test('planner: stays the same size when there is room', () => {
  const p = planSizes({ week: 30, bust: 88, bump: 95, garment: 'top', stretch: 'none', targetWeek: 36 }, chart);
  assert.equal(p.now.label, 'S');
  assert.equal(p.later.label, 'S');
  assert.match(p.headline, /Buy S/);
});
