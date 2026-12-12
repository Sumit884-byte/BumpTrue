import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractGarmentFeatures, compareGarmentFidelity, garmentMaskFromPerson, levenshteinSimilarity,
} from '../public/js/core/garment.js';

function image({ color = [190, 35, 45], bg = [255, 255, 255], x0 = 20, x1 = 75, stripes = false, brightness = 1 } = {}) {
  const width = 96;
  const height = 128;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = bg[0]; data[i * 4 + 1] = bg[1]; data[i * 4 + 2] = bg[2]; data[i * 4 + 3] = 255;
  }
  for (let y = 18; y < 112; y++) {
    for (let x = x0; x < x1; x++) {
      const stripe = stripes && Math.floor(x / 5) % 2 === 0;
      const c = stripe ? [30, 30, 30] : color;
      const i = (y * width + x) * 4;
      data[i] = Math.min(255, c[0] * brightness);
      data[i + 1] = Math.min(255, c[1] * brightness);
      data[i + 2] = Math.min(255, c[2] * brightness);
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

const features = (options) => extractGarmentFeatures(image(options));

test('identical garment images pass; a colour change is caught', () => {
  const source = features();
  const same = compareGarmentFidelity(source, features());
  assert.equal(same.verdict, 'pass', JSON.stringify(same));
  assert.ok(same.score > 0.8);
  const changed = compareGarmentFidelity(source, features({ color: [30, 70, 190] }));
  assert.equal(changed.verdict, 'fail');
  assert.equal(changed.checks.find((c) => c.key === 'color').status, 'fail');
});

test('lighting and silhouette changes are not treated as proof of a different garment', () => {
  const source = features();
  const darker = compareGarmentFidelity(source, features({ brightness: 0.65 }));
  assert.equal(darker.verdict, 'pass', JSON.stringify(darker.checks));
  const wider = compareGarmentFidelity(source, features({ x1: 90 }));
  assert.notEqual(wider.verdict, 'fail');
  assert.ok(wider.notes.some((n) => /wider or different outline/.test(n)));
});

test('texture/pattern differences and OCR mismatches are reported separately', () => {
  const source = features();
  const patterned = compareGarmentFidelity(source, features({ stripes: true }));
  assert.notEqual(patterned.verdict, 'pass');
  assert.ok(patterned.checks.some((c) => c.key === 'pattern'));
  const ocr = compareGarmentFidelity(source, features(), { ocrSource: 'BUMPTRUE', ocrResult: 'OTHER' });
  assert.equal(ocr.verdict, 'fail');
  assert.equal(ocr.checks.find((c) => c.key === 'text').status, 'fail');
  assert.equal(levenshteinSimilarity('abc', 'abc'), 1);
  assert.equal(levenshteinSimilarity('abc', 'xyz'), 0);
});

test('an empty garment region is unverifiable', () => {
  const blank = { width: 32, height: 32, data: new Uint8ClampedArray(32 * 32 * 4).fill(255) };
  const f = extractGarmentFeatures(blank);
  assert.equal(f.color, null);
  assert.equal(compareGarmentFidelity(f, f).verdict, 'unverifiable');
});

test('person mask can be bounded to the garment area without another pose pass', () => {
  const width = 100;
  const height = 200;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const person = new Float32Array(width * height).fill(1);
  const landmarks = Array.from({ length: 33 }, () => ({ x: 50, y: 100, visibility: 1 }));
  landmarks[11] = { x: 40, y: 50, visibility: 1 };
  landmarks[12] = { x: 60, y: 50, visibility: 1 };
  landmarks[23] = { x: 40, y: 100, visibility: 1 };
  landmarks[24] = { x: 60, y: 100, visibility: 1 };
  landmarks[27] = { x: 40, y: 180, visibility: 1 };
  landmarks[28] = { x: 60, y: 180, visibility: 1 };
  const mask = garmentMaskFromPerson({ width, height, data }, { width, height, data: person }, landmarks, 'top');
  const area = mask.reduce((a, b) => a + b, 0);
  assert.ok(area > 0);
  assert.ok(area < width * height);
});

import { rgbToHsv, downsampleImageData, estimateBackground, fidelityLabel } from '../public/js/core/garment.js';

test('colour conversion and downsampling behave', () => {
  assert.deepEqual(rgbToHsv(255, 0, 0), { h: 0, s: 1, v: 1 });
  assert.equal(Math.round(rgbToHsv(0, 255, 0).h), 120);
  assert.equal(Math.round(rgbToHsv(0, 0, 255).h), 240);
  assert.equal(rgbToHsv(128, 128, 128).s, 0);
  const big = image();
  const small = downsampleImageData(big, 48);
  // maxSide caps the longest side (the 128 px height), so 96x128 becomes 36x48.
  assert.equal(small.height, 48);
  assert.equal(small.width, 36);
  assert.equal(downsampleImageData(big, 4096).width, big.width);
  const bg = estimateBackground(downsampleImageData(big, 96));
  assert.ok(bg.confidence > 0.8);
  assert.ok(bg.mask.some((v) => v === 1) && bg.mask.some((v) => v === 0));
});

test('a supplied mask is used instead of background removal', () => {
  const img = image();
  const mask = new Uint8Array(img.width * img.height);
  for (let y = 30; y < 100; y++) for (let x = 30; x < 70; x++) mask[y * img.width + x] = 1;
  const withMask = extractGarmentFeatures(img, { mask });
  assert.ok(withMask.pixels > 0);
  assert.ok(withMask.maskConfidence > 0);
  const objectMask = extractGarmentFeatures(img, { mask: { width: img.width, height: img.height, data: Float32Array.from(mask) } });
  assert.ok(objectMask.pixels > 0);
});

test('fidelity labels describe every verdict', () => {
  assert.match(fidelityLabel({ verdict: 'pass', score: 0.9 }), /consistent \(90%\)/);
  assert.match(fidelityLabel({ verdict: 'warn', score: 0.5 }), /may differ/);
  assert.match(fidelityLabel({ verdict: 'fail', score: 0.2 }), /differs/);
  assert.match(fidelityLabel({ verdict: 'unverifiable', score: null }), /could not be verified/);
  assert.match(fidelityLabel(null), /not checked/);
});

test('arms are clipped out of a dress or top region, but not bottoms', () => {
  const width = 200;
  const height = 400;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const person = new Float32Array(width * height);
  // Torso x 80..120, plus an arm hanging at x 130..145 from the shoulder down.
  for (let y = 60; y < 360; y++) {
    for (let x = 80; x <= 120; x++) person[y * width + x] = 1;
    if (y > 80 && y < 220) for (let x = 130; x <= 145; x++) person[y * width + x] = 1;
  }
  const lm = Array.from({ length: 33 }, () => ({ x: 100, y: 200, visibility: 1 }));
  lm[11] = { x: 120, y: 80, visibility: 1 };
  lm[12] = { x: 80, y: 80, visibility: 1 };
  lm[23] = { x: 115, y: 220, visibility: 1 };
  lm[24] = { x: 85, y: 220, visibility: 1 };
  lm[27] = { x: 115, y: 350, visibility: 1 };
  lm[28] = { x: 85, y: 350, visibility: 1 };
  lm[13] = { x: 138, y: 150, visibility: 1 };
  lm[15] = { x: 138, y: 215, visibility: 1 };
  const frame = { width, height, data };
  const columns = (mask) => { const set = new Set(); mask.forEach((v, i) => { if (v) set.add(i % width); }); return [Math.min(...set), Math.max(...set)]; };
  const dress = garmentMaskFromPerson(frame, { width, height, data: person }, lm, 'dress');
  const bottoms = garmentMaskFromPerson(frame, { width, height, data: person }, lm, 'underBump');
  assert.ok(columns(dress)[1] <= 125, `dress right edge ${columns(dress)[1]}`);
  assert.ok(dress.reduce((a, b) => a + b, 0) > 0);
  assert.ok(bottoms.reduce((a, b) => a + b, 0) > 0);
  assert.equal(garmentMaskFromPerson(frame, null, lm, 'dress').reduce((a, b) => a + b, 0), 0);
});