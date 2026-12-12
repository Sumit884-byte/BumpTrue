// Local micro-benchmark for Phase 3 pure browser logic. No network, no model.
import { performance } from 'node:perf_hooks';
import { extractGarmentFeatures, compareGarmentFidelity } from '../public/js/core/garment.js';
import { classifyGarment } from '../public/js/core/classify.js';
import { sideProfileOf } from '../public/js/core/profile.js';
import { LM } from '../public/js/core/shape.js';

function makeImage(size = 512) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = 245; data[i * 4 + 1] = 245; data[i * 4 + 2] = 245; data[i * 4 + 3] = 255;
  }
  for (let y = 80; y < size - 60; y++) {
    for (let x = 120; x < size - 120; x++) {
      const i = (y * size + x) * 4;
      data[i] = (x + y) % 40 < 20 ? 170 : 190;
      data[i + 1] = 40; data[i + 2] = 55; data[i + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

function measure(name, fn, iterations) {
  for (let i = 0; i < 3; i++) fn(); // warm up
  const times = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
  console.log(`${name}: mean ${mean.toFixed(3)} ms, p95 ${p95.toFixed(3)} ms (${iterations} runs)`);
}

const image = makeImage();
const features = extractGarmentFeatures(image);
const other = extractGarmentFeatures(image, { maxSide: 192 });
measure('extractGarmentFeatures 512px -> 192px', () => extractGarmentFeatures(image), 50);
measure('compareGarmentFidelity', () => compareGarmentFidelity(features, other), 500);
measure('classifyGarment', () => classifyGarment(features), 1000);

const landmarks = Array.from({ length: 33 }, () => ({ x: 200, y: 200, visibility: 1 }));
landmarks[LM.L_SHOULDER] = { x: 205, y: 100, visibility: 1 };
landmarks[LM.R_SHOULDER] = { x: 195, y: 100, visibility: 1 };
landmarks[LM.L_HIP] = { x: 205, y: 300, visibility: 1 };
landmarks[LM.R_HIP] = { x: 195, y: 300, visibility: 1 };
landmarks[LM.NOSE] = { x: 240, y: 60, visibility: 1 };
const maskData = new Float32Array(400 * 500);
for (let y = 100; y <= 340; y++) for (let x = 50; x <= 150; x++) maskData[y * 400 + x] = 1;
measure('sideProfileOf', () => sideProfileOf(landmarks, { width: 400, height: 500, data: maskData }), 500);

console.log('Benchmark uses synthetic images and no network/model calls. Browser worker overhead is not included.');