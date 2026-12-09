// Photo check: pure functions. Decides whether a photo is good enough to spend a
// try-on credit on, and tells the shopper exactly what to fix.
import { LM } from './shape.js';

const vis = (p) => (p && p.visibility !== undefined ? p.visibility : 1);

// Mean luminance (0–255) of a grayscale array.
export function meanLuminance(gray) {
  let s = 0;
  for (let i = 0; i < gray.length; i++) s += gray[i];
  return gray.length ? s / gray.length : 0;
}

// Variance of the Laplacian: a standard blur measure. Low = blurry.
export function laplacianVariance(gray, w, h) {
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
      sum += v;
      sumSq += v * v;
      n++;
    }
  }
  if (!n) return 0;
  const m = sum / n;
  return sumSq / n - m * m;
}

export const PHOTO_LIMITS = {
  minSide: 512,
  lumaMin: 60,
  lumaMax: 210,
  sharpMin: 40, // Laplacian variance on a 256px-wide grayscale copy
  minVis: 0.5,
  torsoVis: 0.65,
  frontalRatio: 0.35, // shoulder width / torso length; side views are far lower
  maxShoulderTurn: 1.2, // shoulder depth difference / shoulder width
};

// poses: array of landmark arrays in pixel coords of the image.
// stats: { width, height, luma, sharpness }
export function photoChecks(poses, stats, L = PHOTO_LIMITS) {
  const checks = [];
  const add = (id, ok, level, okMsg, fix) =>
    checks.push({ id, ok, level: ok ? 'ok' : level, message: ok ? okMsg : fix });

  add('one-person', poses.length === 1, 'block',
    'One person in the photo',
    poses.length === 0
      ? 'We could not find a person. Use a photo of you standing and facing the camera.'
      : 'More than one person is in the photo. Use a photo of just you.');

  const lm = poses[0];
  if (lm) {
    const inside = (p) => p.x >= 0 && p.x <= stats.width && p.y >= 0 && p.y <= stats.height;
    // The shape check needs head to just below the hips (bump and hip lines).
    // Feet are optional: without them only the height check is skipped. Most
    // maternity photos are cropped at the thigh or knee, so requiring feet
    // would turn most people away.
    const upper = [LM.NOSE, LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP];
    const tlen = (lm[LM.L_HIP].y + lm[LM.R_HIP].y) / 2 - (lm[LM.L_SHOULDER].y + lm[LM.R_SHOULDER].y) / 2;
    const hipsClear = Math.max(lm[LM.L_HIP].y, lm[LM.R_HIP].y) + 0.2 * Math.max(tlen, 0) <= stats.height;
    add('in-frame', upper.every((i) => vis(lm[i]) >= L.minVis && inside(lm[i])) && hipsClear, 'block',
      'Head to hips in frame',
      'Part of your body is cut off. Step back so your head, bump and hips are all in the photo.');
    const legs = [LM.L_KNEE, LM.R_KNEE, LM.L_ANKLE, LM.R_ANKLE];
    add('feet', legs.every((i) => vis(lm[i]) >= L.minVis && inside(lm[i])), 'warn',
      'Feet in frame, so we can also check your height',
      'Your feet are not in the photo, so we can check your bump and hips but not your height. Step back to include your feet.');

    const torso = [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP]
      .every((i) => vis(lm[i]) >= L.torsoVis);
    add('torso', torso, 'block', 'Torso and bump clearly visible',
      'Your torso is hidden or unclear. Stand facing the camera with nothing in front of your body.');

    const sw = Math.hypot(lm[LM.L_SHOULDER].x - lm[LM.R_SHOULDER].x, lm[LM.L_SHOULDER].y - lm[LM.R_SHOULDER].y);
    const tl = (lm[LM.L_HIP].y + lm[LM.R_HIP].y) / 2 - (lm[LM.L_SHOULDER].y + lm[LM.R_SHOULDER].y) / 2;
    // Depth difference between the shoulders: near 0 facing the camera, 2+ when
    // turned. Measured: 0.4 on a front-facing photo, 2.3–4.7 on angled ones.
    const zTurn = Math.abs((lm[LM.L_SHOULDER].z || 0) - (lm[LM.R_SHOULDER].z || 0)) / Math.max(sw, 1);
    const frontal = tl > 0 && sw / tl >= L.frontalRatio && zTurn <= L.maxShoulderTurn;
    add('frontal', frontal, 'block', 'Facing the camera',
      'This looks like a side or angled view. Face the camera straight on.');

    // Arms pressed to the sides add width to the hip line. A warning, not a block.
    const hipL = Math.min(lm[LM.L_HIP].x, lm[LM.R_HIP].x);
    const hipR = Math.max(lm[LM.L_HIP].x, lm[LM.R_HIP].x);
    const hipPad = (hipR - hipL) * 0.35;
    const wristsClose = [LM.L_WRIST, LM.R_WRIST].some((i) => {
      const w = lm[i];
      return vis(w) >= L.minVis && Math.abs(w.y - (lm[LM.L_HIP].y + lm[LM.R_HIP].y) / 2) < tl * 0.25
        && ((w.x < hipL && hipL - w.x < hipPad) || (w.x > hipR && w.x - hipR < hipPad));
    });
    add('arms', !wristsClose, 'warn', 'Arms clear of your sides',
      'Your arms are close to your hips. Holding them slightly away makes the shape check more accurate.');
  }

  add('resolution', Math.min(stats.width, stats.height) >= L.minSide, 'warn',
    'Image is large enough', `The photo is small (${stats.width}×${stats.height}). Use a larger photo if you can.`);
  add('lighting', stats.luma >= L.lumaMin && stats.luma <= L.lumaMax, 'warn',
    'Lighting is fine',
    stats.luma < L.lumaMin ? 'The photo is dark. Try near a window or with more light.' : 'The photo is very bright. Avoid direct light behind or on you.');
  add('sharpness', stats.sharpness >= L.sharpMin, 'warn', 'Photo is sharp',
    'The photo looks blurry. Hold the camera still or use a timer.');

  const blocked = checks.some((c) => !c.ok && c.level === 'block');
  return { ok: !blocked, checks };
}
