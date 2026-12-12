// Garment fidelity analysis. Pure image/array functions; no network or paid API.
// Colour, texture and pattern are compared separately from body-shape checks.

import { LM, runWidth, clipArms } from './shape.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

export function downsampleImageData(imageData, maxSide = 192) {
  const { width, height, data } = imageData;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  if (w === width && h === height) return { width, height, data: new Uint8ClampedArray(data) };
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * height / h);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * height / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * width / w);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * width / w));
      let r = 0; let g = 0; let b = 0; let a = 0; let n = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * width + sx) * 4;
          r += data[i]; g += data[i + 1]; b += data[i + 2]; a += data[i + 3]; n++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
    }
  }
  return { width: w, height: h, data: out };
}

function downsampleMask(mask, width, height) {
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(mask.height - 1, Math.floor(y * mask.height / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(mask.width - 1, Math.floor(x * mask.width / width));
      out[y * width + x] = mask.data[sy * mask.width + sx] > 0.5 ? 1 : 0;
    }
  }
  return out;
}

export function estimateBackground(imageData) {
  const { width: w, height: h, data } = imageData;
  const patch = Math.max(2, Math.floor(Math.min(w, h) * 0.08));
  const samples = [];
  for (const [x0, y0] of [[0, 0], [w - patch, 0], [0, h - patch], [w - patch, h - patch]]) {
    for (let y = y0; y < y0 + patch; y++) {
      for (let x = x0; x < x0 + patch; x++) {
        const i = (y * w + x) * 4;
        samples.push([data[i], data[i + 1], data[i + 2]]);
      }
    }
  }
  const background = [0, 1, 2].map((c) => median(samples.map((p) => p[c])));
  const variance = median(samples.map((p) => Math.hypot(p[0] - background[0], p[1] - background[1], p[2] - background[2])));
  const confidence = clamp(1 - variance / 70, 0.1, 1);
  const threshold = Math.max(18, variance * 2.5);
  const mask = new Uint8Array(w * h);
  const backgroundMask = new Uint8Array(w * h);
  const queue = [];
  const isBackground = (i) => {
    const p = i * 4;
    return Math.hypot(data[p] - background[0], data[p + 1] - background[1], data[p + 2] - background[2]) <= threshold;
  };
  const enqueue = (x, y) => {
    const i = y * w + x;
    if (backgroundMask[i] || !isBackground(i)) return;
    backgroundMask[i] = 1;
    queue.push(i);
  };
  for (let x = 0; x < w; x++) { enqueue(x, 0); enqueue(x, h - 1); }
  for (let y = 0; y < h; y++) { enqueue(0, y); enqueue(w - 1, y); }
  // Flood only from the border. A white logo or stripe inside a garment is not
  // background and must stay part of the fidelity comparison.
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head];
    const x = i % w;
    const y = Math.floor(i / w);
    if (x > 0) enqueue(x - 1, y);
    if (x + 1 < w) enqueue(x + 1, y);
    if (y > 0) enqueue(x, y - 1);
    if (y + 1 < h) enqueue(x, y + 1);
  }
  for (let i = 0; i < w * h; i++) mask[i] = backgroundMask[i] ? 0 : 1;
  return { mask, background, confidence };
}

function maskBounds(mask, w, h) {
  let minX = w; let minY = h; let maxX = -1; let maxY = -1; let area = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      area++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return area ? { minX, minY, maxX, maxY, area } : null;
}

function bandWidth(mask, w, y0, y1) {
  let total = 0;
  let rows = 0;
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(mask.length / w, Math.ceil(y1)); y++) {
    let count = 0;
    for (let x = 0; x < w; x++) if (mask[y * w + x]) count++;
    if (count) { total += count; rows++; }
  }
  return rows ? total / rows : 0;
}

function splitScore(mask, w, bounds) {
  const y0 = Math.floor(bounds.minY + (bounds.maxY - bounds.minY) * 0.72);
  let splitRows = 0;
  let rows = 0;
  for (let y = y0; y <= bounds.maxY; y++) {
    let runs = 0;
    let inside = false;
    let gap = 0;
    let maxGap = 0;
    for (let x = bounds.minX; x <= bounds.maxX; x++) {
      if (mask[y * w + x]) {
        if (!inside) { runs++; inside = true; }
        gap = 0;
      } else if (inside) {
        gap++;
        maxGap = Math.max(maxGap, gap);
      }
    }
    if (runs) {
      rows++;
      if (runs >= 2 && maxGap >= Math.max(2, (bounds.maxX - bounds.minX) * 0.08)) splitRows++;
    }
  }
  return rows ? splitRows / rows : 0;
}

export function extractGarmentFeatures(imageData, { mask = null, maxSide = 192 } = {}) {
  const small = downsampleImageData(imageData, maxSide);
  const w = small.width;
  const h = small.height;
  let useMask;
  let maskConfidence;
  if (mask) {
    const maskObject = mask.data ? mask : { width: imageData.width, height: imageData.height, data: mask };
    useMask = downsampleMask(maskObject, w, h);
    maskConfidence = 0.8;
  } else {
    const bg = estimateBackground(small);
    useMask = bg.mask;
    maskConfidence = bg.confidence;
  }
  const bounds = maskBounds(useMask, w, h);
  if (!bounds || bounds.area < 8) {
    return {
      width: w, height: h, pixels: 0, maskConfidence: 0,
      color: null, texture: null, shape: null, mask: useMask,
    };
  }

  const hue = new Float64Array(18);
  const sat = new Float64Array(8);
  const val = new Float64Array(8);
  const shade = new Float64Array(8);
  const gray = new Float64Array(w * h);
  const cellSum = Array.from({ length: 16 }, () => [0, 0, 0, 0]);
  let pixels = 0;
  let saturationSum = 0;
  let valueSum = 0;
  let graySum = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!useMask[i]) continue;
      const p = i * 4;
      const r = small.data[p]; const g = small.data[p + 1]; const b = small.data[p + 2];
      const hsv = rgbToHsv(r, g, b);
      hue[Math.min(17, Math.floor(hsv.h / 20))] += hsv.s;
      sat[Math.min(7, Math.floor(hsv.s * 8))]++;
      val[Math.min(7, Math.floor(hsv.v * 8))]++;
      gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      saturationSum += hsv.s;
      valueSum += hsv.v;
      graySum += gray[i];
      const cx = Math.min(3, Math.floor((x - bounds.minX) / Math.max(1, bounds.maxX - bounds.minX + 1) * 4));
      const cy = Math.min(3, Math.floor((y - bounds.minY) / Math.max(1, bounds.maxY - bounds.minY + 1) * 4));
      const cell = cellSum[cy * 4 + cx];
      cell[0] += r; cell[1] += g; cell[2] += b; cell[3]++;
      pixels++;
    }
  }

  const normalize = (hist) => {
    const sum = hist.reduce((a, b) => a + b, 0) || 1;
    return [...hist].map((v) => v / sum);
  };
  const meanGray = pixels ? graySum / pixels : 1;

  let gradientSum = 0;
  let edgeCount = 0;
  let gradientSamples = 0;
  const gradientHist = new Float64Array(8);
  for (let y = bounds.minY; y <= bounds.maxY; y++) {
    for (let x = bounds.minX; x <= bounds.maxX; x++) {
      const i = y * w + x;
      if (!useMask[i]) continue;
      const gx = x + 1 < w && useMask[i + 1] ? gray[i + 1] - gray[i] : 0;
      const gy = y + 1 < h && useMask[i + w] ? gray[i + w] - gray[i] : 0;
      const magnitude = Math.hypot(gx, gy);
      gradientSum += magnitude;
      gradientSamples++;
      if (magnitude > 22) edgeCount++;
      gradientHist[Math.min(7, Math.floor(magnitude / 24))]++;
      shade[Math.min(7, Math.floor(clamp(gray[i] / Math.max(meanGray, 1), 0, 1.999) * 4))]++;
    }
  }
  const edgeDensity = gradientSamples ? edgeCount / gradientSamples : 0;
  const color = {
    hue: normalize(hue), sat: normalize(sat), val: normalize(val), shade: normalize(shade),
    meanSaturation: saturationSum / pixels,
    meanValue: valueSum / pixels,
  };
  const spatial = [];
  const cellMeans = [];
  for (const [r, g, b, n] of cellSum) {
    const mean = n ? [r / n, g / n, b / n] : [0, 0, 0];
    cellMeans.push(mean);
    spatial.push(...mean.map((v) => v / 255));
  }
  const cellBrightness = cellMeans.filter((m) => m.some((v) => v > 0)).map((m) => (m[0] + m[1] + m[2]) / 3);
  const meanBrightness = cellBrightness.length ? cellBrightness.reduce((a, b) => a + b, 0) / cellBrightness.length : 0;
  const patternStrength = cellBrightness.length
    ? clamp(Math.sqrt(cellBrightness.reduce((s, v) => s + (v - meanBrightness) ** 2, 0) / cellBrightness.length) / 45, 0, 1)
    : 0;

  const bboxW = bounds.maxX - bounds.minX + 1;
  const bboxH = bounds.maxY - bounds.minY + 1;
  return {
    width: w,
    height: h,
    pixels,
    maskConfidence: clamp(maskConfidence * clamp(pixels / 500, 0.35, 1), 0, 1),
    color,
    texture: {
      edgeDensity,
      meanGradient: gradientSamples ? gradientSum / gradientSamples : 0,
      gradientHist: normalize(gradientHist),
      patternStrength,
    },
    shape: {
      aspectRatio: bboxH / bboxW,
      areaRatio: bounds.area / (w * h),
      topWidth: bandWidth(useMask, w, bounds.minY, bounds.minY + bboxH * 0.2) / bboxW,
      midWidth: bandWidth(useMask, w, bounds.minY + bboxH * 0.4, bounds.minY + bboxH * 0.6) / bboxW,
      bottomWidth: bandWidth(useMask, w, bounds.maxY - bboxH * 0.2, bounds.maxY + 1) / bboxW,
      bottomSplit: splitScore(useMask, w, bounds),
      spatial,
    },
    mask: useMask,
  };
}

// Build a garment region from the person mask, using landmarks only to bound
// the likely garment area. This reuses the shape check's segmentation mask.
export function garmentMaskFromPerson(imageData, personMask, landmarks, type = 'dress') {
  const w = imageData.width;
  const h = imageData.height;
  const out = new Uint8Array(w * h);
  if (!personMask) return out;
  let y0 = 0;
  let y1 = h;
  let lmMask = null;
  let shoulderW = 0;
  let centreX = personMask.width / 2;
  if (landmarks?.length) {
    const point = (i) => landmarks[i];
    const shoulder = [point(LM.L_SHOULDER), point(LM.R_SHOULDER)].filter(Boolean);
    const hip = [point(LM.L_HIP), point(LM.R_HIP)].filter(Boolean);
    const ankle = [point(LM.L_ANKLE), point(LM.R_ANKLE)].filter(Boolean);
    if (shoulder.length && hip.length) {
      const shoulderY = shoulder.reduce((s, p) => s + p.y, 0) / shoulder.length;
      const hipY = hip.reduce((s, p) => s + p.y, 0) / hip.length;
      const ankleY = ankle.length ? ankle.reduce((s, p) => s + p.y, 0) / ankle.length : hipY + (hipY - shoulderY) * 2;
      const torso = Math.max(1, hipY - shoulderY);
      if (type === 'top') {
        y0 = shoulderY - torso * 0.2;
        y1 = hipY + torso * 0.2;
      } else if (type === 'underBump' || type === 'overBump') {
        y0 = hipY - torso * 0.5;
        y1 = ankleY + torso * 0.1;
      } else {
        y0 = shoulderY - torso * 0.2;
        y1 = Math.max(hipY + torso * 0.5, ankleY);
      }
      const sx = personMask.width / w;
      const sy = personMask.height / h;
      lmMask = landmarks.map((p) => ({ ...p, x: p.x * sx, y: p.y * sy }));
      shoulderW = Math.hypot(
        (point(LM.L_SHOULDER).x - point(LM.R_SHOULDER).x) * sx,
        (point(LM.L_SHOULDER).y - point(LM.R_SHOULDER).y) * sy,
      );
      centreX = ((point(LM.L_HIP).x + point(LM.R_HIP).x) / 2) * sx;
    }
  }
  const central = type === 'dress' || type === 'top';
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(h, Math.ceil(y1)); y++) {
    const my = Math.min(personMask.height - 1, Math.floor(y * personMask.height / h));
    if (central && lmMask) {
      const run = clipArms(runWidth(personMask, my, centreX), my, centreX, lmMask, shoulderW);
      if (run.w > 0) {
        const x0 = Math.max(0, Math.floor(run.l * w / personMask.width));
        const x1 = Math.min(w - 1, Math.ceil(run.r * w / personMask.width));
        for (let x = x0; x <= x1; x++) out[y * w + x] = 1;
        continue;
      }
    }
    for (let x = 0; x < w; x++) {
      const mx = Math.min(personMask.width - 1, Math.floor(x * personMask.width / w));
      if (personMask.data[my * personMask.width + mx] > 0.5) out[y * w + x] = 1;
    }
  }
  return out;
}

const intersection = (a = [], b = []) => a.reduce((sum, v, i) => sum + Math.min(v, b[i] ?? 0), 0);
const cosine = (a = [], b = []) => {
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * (b[i] ?? 0); na += a[i] ** 2; nb += (b[i] ?? 0) ** 2; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};
const statusAbove = (value, pass, warn) => (value >= pass ? 'pass' : value >= warn ? 'warn' : 'fail');

export function levenshteinSimilarity(a, b) {
  const left = String(a || '').trim().toLowerCase();
  const right = String(b || '').trim().toLowerCase();
  if (!left && !right) return 1;
  if (!left || !right) return 0;
  const row = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let i = 1; i <= left.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const temp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (left[i - 1] === right[j - 1] ? 0 : 1));
      prev = temp;
    }
  }
  return 1 - row[right.length] / Math.max(left.length, right.length);
}

export function compareGarmentFidelity(source, result, { ocrSource = null, ocrResult = null } = {}) {
  if (!source?.color || !result?.color) {
    return {
      verdict: 'unverifiable',
      score: null,
      confidence: 0,
      checks: [],
      notes: ['The garment region was not clear enough to compare.'],
    };
  }
  const chroma = Math.min(source.color.meanSaturation, result.color.meanSaturation);
  const hueI = intersection(source.color.hue, result.color.hue);
  const satI = intersection(source.color.sat, result.color.sat);
  const valI = intersection(source.color.val, result.color.val);
  const shadeI = intersection(source.color.shade, result.color.shade);
  const colorScore = chroma < 0.08
    ? 0.25 * satI + 0.2 * valI + 0.55 * shadeI
    : 0.65 * Math.min(hueI, shadeI) + 0.35 * (0.5 * hueI + 0.2 * satI + 0.1 * valI + 0.2 * shadeI);
  const edgeSimilarity = 1 - Math.min(1, Math.abs(source.texture.edgeDensity - result.texture.edgeDensity)
    / Math.max(0.05, source.texture.edgeDensity, result.texture.edgeDensity));
  const textureScore = 0.5 * intersection(source.texture.gradientHist, result.texture.gradientHist)
    + 0.3 * edgeSimilarity
    + 0.2 * (1 - Math.abs(source.texture.patternStrength - result.texture.patternStrength));
  const patternScore = 0.55 * cosine(source.shape.spatial, result.shape.spatial)
    + 0.45 * (1 - Math.abs(source.texture.patternStrength - result.texture.patternStrength));
  const aspectRatio = source.shape.aspectRatio > 0 && result.shape.aspectRatio > 0
    ? Math.min(source.shape.aspectRatio / result.shape.aspectRatio, result.shape.aspectRatio / source.shape.aspectRatio)
    : 0;
  const shapeScore = clamp(aspectRatio, 0, 1);
  const hasOcr = ocrSource != null || ocrResult != null;
  const logoScore = hasOcr ? levenshteinSimilarity(ocrSource, ocrResult) : null;

  const checks = [
    { key: 'color', label: 'Colour and print colours', score: colorScore, status: statusAbove(colorScore, 0.72, 0.5), message: colorScore >= 0.72 ? 'Colours are consistent.' : colorScore >= 0.5 ? 'Colours differ somewhat; lighting or folds may explain it.' : 'The main colours are different from the product photo.' },
    { key: 'texture', label: 'Fabric texture', score: textureScore, status: statusAbove(textureScore, 0.65, 0.45), message: textureScore >= 0.65 ? 'Texture looks consistent.' : 'Texture or surface detail differs; folds and lighting can cause this.' },
    { key: 'pattern', label: 'Print and pattern', score: patternScore, status: statusAbove(patternScore, 0.6, 0.4), message: patternScore >= 0.6 ? 'Print placement is broadly consistent.' : 'The print or pattern may have changed.' },
    { key: 'silhouette', label: 'Garment silhouette', score: shapeScore, status: statusAbove(shapeScore, 0.5, 0.3), message: 'Silhouette is only a weak cue: pose and loose fabric change it.' },
  ];
  if (logoScore != null) {
    checks.push({
      key: 'text', label: 'Logos and text', score: logoScore,
      status: statusAbove(logoScore, 0.85, 0.55),
      message: logoScore >= 0.85 ? 'Visible text matches.' : 'Visible text or logos may have changed.',
    });
  }

  const confidence = clamp(Math.min(source.maskConfidence, result.maskConfidence), 0, 1);
  let verdict;
  if (confidence < 0.35) verdict = 'unverifiable';
  else if (checks.find((c) => c.key === 'color').status === 'fail'
    || (checks.find((c) => c.key === 'texture').status === 'fail' && colorScore < 0.72)
    || (logoScore != null && logoScore < 0.55)) verdict = 'fail';
  else if (checks.some((c) => c.status === 'warn' || c.status === 'fail')) verdict = 'warn';
  else verdict = 'pass';

  const notes = [
    'Colour comparison is weighted towards hue and saturation so ordinary lighting changes matter less.',
    'A wider or different outline is not treated as proof that the garment changed.',
  ];
  if (!hasOcr) notes.push('No OCR engine is enabled, so logos and small text were not read.');
  if (verdict === 'unverifiable') notes.push('The garment was too small, hidden or poorly separated from the background.');

  return {
    verdict,
    score: clamp(0.5 * colorScore + 0.25 * textureScore + 0.15 * patternScore + 0.1 * shapeScore, 0, 1),
    confidence,
    checks,
    notes,
  };
}

export function fidelityLabel(fidelity) {
  if (!fidelity) return 'Garment fidelity not checked';
  const score = fidelity.score == null ? '' : ` (${Math.round(fidelity.score * 100)}%)`;
  return {
    pass: `Garment looks consistent${score}`,
    warn: `Garment may differ${score}`,
    fail: `Garment differs from the product photo${score}`,
    unverifiable: 'Garment fidelity could not be verified',
  }[fidelity.verdict] || 'Garment fidelity not checked';
}