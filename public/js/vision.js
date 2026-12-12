// Browser-only helpers: MediaPipe Pose (landmarks + person mask) and image utilities.
import { toPixels, measureBody } from './core/shape.js';
import { torsoProfile } from './core/heatmap.js';
import { sideProfileOf as sideProfileFrom } from './core/profile.js';
import { meanLuminance, laplacianVariance } from './core/photo.js';
import { extractGarmentFeatures, garmentMaskFromPerson } from './core/garment.js';
import { classifyGarment, classifyStretch } from './core/classify.js';

const MP_VERSION = '0.10.14';
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
// Served by our own server (npm start downloads it once); Google's copy is the fallback.
const MODEL_LOCAL = new URL('../models/pose_landmarker_full.task', import.meta.url).href;
const MODEL_REMOTE = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';
const INIT_TIMEOUT_MS = 60_000;

async function modelPath() {
  try {
    const res = await fetch(MODEL_LOCAL, { method: 'HEAD' });
    if (res.ok) return MODEL_LOCAL;
  } catch { /* fall through */ }
  return MODEL_REMOTE;
}

function withTimeout(promise, ms, message) {
  let t;
  return Promise.race([
    promise.finally(() => clearTimeout(t)),
    new Promise((_, reject) => { t = setTimeout(() => reject(new Error(message)), ms); }),
  ]);
}
const MAX_SIDE = 1536;
const MAX_BYTES = 3.9 * 1024 * 1024;

let landmarkerPromise = null;

export function loadBodyModel() {
  if (!landmarkerPromise) {
    landmarkerPromise = withTimeout((async () => {
      const { FilesetResolver, PoseLandmarker } = await import(`${MP_BASE}/vision_bundle.mjs`);
      const fileset = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
      const model = await modelPath();
      const options = (delegate) => ({
        baseOptions: { modelAssetPath: model, delegate },
        runningMode: 'IMAGE',
        numPoses: 2, // so we can tell when there is more than one person
        outputSegmentationMasks: true,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
      });
      try {
        return await PoseLandmarker.createFromOptions(fileset, options('GPU'));
      } catch {
        return PoseLandmarker.createFromOptions(fileset, options('CPU'));
      }
    })(), INIT_TIMEOUT_MS, 'The body model took too long to load. Check your connection and reload.');
    landmarkerPromise.catch(() => { landmarkerPromise = null; });
  }
  return landmarkerPromise;
}

// Run pose + segmentation on a canvas. Masks are copied out and closed straight away.
export async function analyze(canvas) {
  const landmarker = await loadBodyModel();
  const r = landmarker.detect(canvas);
  const masks = (r.segmentationMasks || []).map((m) => {
    const out = { width: m.width, height: m.height, data: m.getAsFloat32Array().slice() };
    m.close();
    return out;
  });
  return {
    width: canvas.width,
    height: canvas.height,
    raw: r.landmarks, // normalised
    poses: r.landmarks.map((l) => toPixels(l, canvas.width, canvas.height)),
    masks,
  };
}

// Measure pose 0 in its mask's own pixel frame.
export function measureOf(analysis, legRef) {
  const mask = analysis.masks[0];
  if (!mask || !analysis.raw[0]) throw new Error('No body found.');
  return measureBody(toPixels(analysis.raw[0], mask.width, mask.height), mask, { legRef });
}

// Outline rows of pose 0 for the shape map, in the mask's own pixel frame.
export function profileOf(analysis) {
  const mask = analysis.masks[0];
  return torsoProfile(toPixels(analysis.raw[0], mask.width, mask.height), mask);
}

export function imageStats(canvas) {
  const w = 256;
  const h = Math.max(1, Math.round((canvas.height / canvas.width) * w));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }
  return {
    width: canvas.width,
    height: canvas.height,
    luma: meanLuminance(gray),
    sharpness: laplacianVariance(gray, w, h),
  };
}

function drawScaled(source, sw, sh) {
  const scale = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * scale);
  c.height = Math.round(sh * scale);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; // PNG transparency becomes white, not black, as JPEG
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

export async function fileToCanvas(file) {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) && file.type) {
    throw new Error('Please choose a JPEG or PNG photo.');
  }
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const c = drawScaled(bitmap, bitmap.width, bitmap.height);
  bitmap.close();
  return c;
}

export function loadCanvas(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(drawScaled(img, img.naturalWidth, img.naturalHeight));
    img.onerror = () => reject(new Error('Could not read the image.'));
    img.src = src;
  });
}

export function canvasToDataUrl(canvas) {
  for (const q of [0.9, 0.82, 0.72, 0.6]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length * 0.75 < MAX_BYTES) return url;
  }
  throw new Error('The image is too large even after compressing.');
}

// A tighter crop around the body, used for the one retry after a failed shape check.
export function cropToBody(canvas, landmarksPx) {
  const pts = landmarksPx.filter((p) => p.visibility > 0.3);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const h = Math.max(...ys) - Math.min(...ys);
  const m = h * 0.15;
  const x0 = Math.max(0, Math.min(...xs) - m);
  const y0 = Math.max(0, Math.min(...ys) - m * 1.4); // more room above for hair
  const x1 = Math.min(canvas.width, Math.max(...xs) + m);
  const y1 = Math.min(canvas.height, Math.max(...ys) + m);
  const c = document.createElement('canvas');
  c.width = Math.round(x1 - x0);
  c.height = Math.round(y1 - y0);
  c.getContext('2d').drawImage(canvas, x0, y0, c.width, c.height, 0, 0, c.width, c.height);
  return c;
}

// Draw the measured shoulder / bump / hip lines over an image.
export function drawWithLines(canvas, measure, maskWidth) {
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  if (!measure) return out;
  const s = canvas.width / maskWidth;
  const lw = Math.max(2, canvas.width / 220);
  const colours = { shoulder: '#ffffff', belly: '#ff5fa2', hip: '#7cc4ff' };
  for (const [key, line] of Object.entries(measure.lines)) {
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = lw + 2;
    ctx.beginPath(); ctx.moveTo(line.l * s, line.y * s); ctx.lineTo(line.r * s, line.y * s); ctx.stroke();
    ctx.strokeStyle = colours[key];
    ctx.lineWidth = lw;
    ctx.beginPath(); ctx.moveTo(line.l * s, line.y * s); ctx.lineTo(line.r * s, line.y * s); ctx.stroke();
    for (const x of [line.l, line.r]) {
      ctx.beginPath(); ctx.arc(x * s, line.y * s, lw * 1.6, 0, Math.PI * 2); ctx.fillStyle = colours[key]; ctx.fill();
    }
  }
  return out;
}

// Side profile of pose 0, in the mask's own pixel frame.
export function sideProfileOf(analysis) {
  const mask = analysis?.masks?.[0];
  if (!mask || !analysis?.raw?.[0]) return null;
  return sideProfileFrom(toPixels(analysis.raw[0], mask.width, mask.height), mask);
}

export function imageDataOf(canvas, maxSide = 192) {
  const scale = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
  const width = Math.max(1, Math.round(canvas.width * scale));
  const height = Math.max(1, Math.round(canvas.height * scale));
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(canvas, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height);
}

function localGarmentAnalysis({ imageData, personMask, landmarks, type }) {
  const mask = personMask ? garmentMaskFromPerson(imageData, personMask, landmarks, type) : null;
  const features = extractGarmentFeatures(imageData, { mask });
  return { features, classification: classifyGarment(features), stretch: classifyStretch(features) };
}

let garmentWorker = null;
let garmentWorkerSeq = 0;
const garmentPending = new Map();

function ensureGarmentWorker() {
  if (garmentWorker !== null) return garmentWorker || null;
  if (typeof Worker === 'undefined') { garmentWorker = false; return null; }
  try {
    const worker = new Worker(new URL('./workers/garment-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (event) => {
      const { id, error, ...result } = event.data;
      const pending = garmentPending.get(id);
      if (!pending) return;
      clearTimeout(pending.timer);
      garmentPending.delete(id);
      pending.resolve(error ? localGarmentAnalysis(pending.payload) : result);
    };
    worker.onerror = () => {
      for (const pending of garmentPending.values()) {
        clearTimeout(pending.timer);
        pending.resolve(localGarmentAnalysis(pending.payload));
      }
      garmentPending.clear();
      worker.terminate();
      garmentWorker = false;
    };
    garmentWorker = worker;
  } catch {
    garmentWorker = false;
  }
  return garmentWorker || null;
}

// Analyze a garment or try-on image off the main thread when possible. The
// result shape is { features, classification, stretch }.
export async function analyzeGarmentImage(canvas, { personMask = null, landmarks = null, type = 'dress', maxSide = 192 } = {}) {
  const imageData = imageDataOf(canvas, maxSide);
  let scaledLandmarks = landmarks;
  if (landmarks && canvas.width && canvas.height) {
    const sx = imageData.width / canvas.width;
    const sy = imageData.height / canvas.height;
    scaledLandmarks = landmarks.map((p) => ({ ...p, x: p.x * sx, y: p.y * sy }));
  }
  const payload = { imageData, personMask, landmarks: scaledLandmarks, type };
  const worker = ensureGarmentWorker();
  if (!worker) return localGarmentAnalysis(payload);
  return new Promise((resolve) => {
    const id = ++garmentWorkerSeq;
    const timer = setTimeout(() => {
      garmentPending.delete(id);
      resolve(localGarmentAnalysis(payload));
    }, 15_000);
    garmentPending.set(id, { resolve, payload, timer });
    worker.postMessage({ id, ...payload });
  });
}

export function terminateGarmentWorker() {
  if (garmentWorker) garmentWorker.terminate();
  garmentWorker = null;
  for (const pending of garmentPending.values()) clearTimeout(pending.timer);
  garmentPending.clear();
}