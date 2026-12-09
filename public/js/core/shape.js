// Shape check: pure functions, no DOM. Runs in the browser and under `node --test`.
//
// Idea: measure scale-free body ratios on the shopper's photo and on the try-on
// result, then flag the result if the AI narrowed the bump or hips, or stretched
// the torso/legs. Ratios (not pixels) make photo distance and resolution irrelevant.

// MediaPipe Pose landmark indices.
export const LM = {
  NOSE: 0,
  L_SHOULDER: 11, R_SHOULDER: 12,
  L_ELBOW: 13, R_ELBOW: 14,
  L_WRIST: 15, R_WRIST: 16,
  L_HIP: 23, R_HIP: 24,
  L_KNEE: 25, R_KNEE: 26,
  L_ANKLE: 27, R_ANKLE: 28,
};

// Relative change limits. A drop (after smaller than before) beyond `fail` means
// the AI reshaped her. Small changes fall in a warning band, not a hard fail.
// Calibrated with /calibrate.html on openly licensed photos of pregnant women
// (see README "Calibration"): a Clothsy try-on that erased a bump measured −15%;
// garment-only changes stayed within −2%…+45% (loose garments only add width).
export const THRESHOLDS = {
  belly: { warn: 0.05, fail: 0.10 },
  hip: { warn: 0.05, fail: 0.10 },
  height: { warn: 0.06, fail: 0.12 }, // shoulders-to-feet ÷ shoulder width, either direction
  maskCut: 0.5, // mask confidence counted as "person"
};

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const vis = (p) => (p && p.visibility !== undefined ? p.visibility : 1);

// Convert MediaPipe normalised landmarks to pixel coordinates of a w×h frame.
export function toPixels(landmarks, w, h) {
  return landmarks.map((p) => ({ x: p.x * w, y: p.y * h, z: (p.z || 0) * w, visibility: vis(p) }));
}

// Width of the contiguous person-mask run on row y that contains (or is nearest to) cx.
export function runWidth(mask, y, cx, cut = THRESHOLDS.maskCut) {
  const { width: w, height: h, data } = mask;
  const row = Math.round(y);
  if (row < 0 || row >= h) return { w: 0, l: 0, r: 0 };
  const base = row * w;
  let x = Math.min(w - 1, Math.max(0, Math.round(cx)));
  if (data[base + x] < cut) {
    // Centre line fell on a gap (e.g. between arm and body): look nearby.
    const reach = Math.round(w * 0.05);
    let found = -1;
    for (let d = 1; d <= reach && found < 0; d++) {
      if (x - d >= 0 && data[base + x - d] >= cut) found = x - d;
      else if (x + d < w && data[base + x + d] >= cut) found = x + d;
    }
    if (found < 0) return { w: 0, l: 0, r: 0 };
    x = found;
  }
  let l = x;
  let r = x;
  while (l > 0 && data[base + l - 1] >= cut) l--;
  while (r < w - 1 && data[base + r + 1] >= cut) r++;
  return { w: r - l + 1, l, r };
}

// x of the arm (shoulder→elbow→wrist) at row y, or null if the arm doesn't cross it.
function armXAt(landmarks, side, y) {
  const [s, e, w] = side === 'L'
    ? [LM.L_SHOULDER, LM.L_ELBOW, LM.L_WRIST]
    : [LM.R_SHOULDER, LM.R_ELBOW, LM.R_WRIST];
  for (const [a, b] of [[landmarks[s], landmarks[e]], [landmarks[e], landmarks[w]]]) {
    if (!a || !b || vis(a) < 0.5 || vis(b) < 0.5) continue;
    if (a.y === b.y || y < Math.min(a.y, b.y) || y > Math.max(a.y, b.y)) continue;
    const t = (y - a.y) / (b.y - a.y);
    return a.x + t * (b.x - a.x);
  }
  return null;
}

// If an arm at the side of the body overlaps the run's edge, cut the run at the
// arm's inner edge. Arms in front of the body (hands on the bump) are left alone.
export function clipArms(run, y, cx, landmarks, shoulderW) {
  if (!run.w || !landmarks[LM.L_ELBOW]) return run;
  let { l, r } = run;
  const half = 0.1 * shoulderW; // roughly half a forearm's width
  for (const side of ['L', 'R']) {
    const ax = armXAt(landmarks, side, y);
    if (ax == null || Math.abs(ax - cx) < 0.4 * shoulderW) continue;
    if (ax < cx && l < ax + half) l = Math.min(Math.max(l, ax + half), cx);
    if (ax > cx && r > ax - half) r = Math.max(Math.min(r, ax - half), cx);
  }
  return { w: r - l + 1, l, r };
}

function percentileRow(rows, p) {
  const sorted = [...rows].sort((a, b) => a.w - b.w);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
}

// Pick the leg reference every image shows clearly: ankles, else knees, else
// null (legs out of frame or hidden), in which case height is not checked.
// A guessed joint outside the photo moves 10–20% between images, which would
// raise false alarms. MediaPipe can report 0.6–0.75 visibility for ankles cut
// off by the frame, so the point must also lie inside the image.
// Takes MediaPipe's normalised landmarks (0..1).
export function chooseLegRef(...landmarkSets) {
  const ok = (p) => vis(p) > 0.5 && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
  const seen = (a, b) => landmarkSets.every((lm) => ok(lm[a]) && ok(lm[b]));
  if (seen(LM.L_ANKLE, LM.R_ANKLE)) return 'ankle';
  if (seen(LM.L_KNEE, LM.R_KNEE)) return 'knee';
  return null;
}

// landmarks: pixel coords in the mask's frame. mask: {width, height, data (0..1)}.
export function measureBody(landmarks, mask, { legRef = 'ankle' } = {}) {
  const ls = landmarks[LM.L_SHOULDER];
  const rs = landmarks[LM.R_SHOULDER];
  const lh = landmarks[LM.L_HIP];
  const rh = landmarks[LM.R_HIP];
  const sMid = mid(ls, rs);
  const hMid = mid(lh, rh);
  const legEnd = legRef === 'ankle' ? mid(landmarks[LM.L_ANKLE], landmarks[LM.R_ANKLE])
    : legRef === 'knee' ? mid(landmarks[LM.L_KNEE], landmarks[LM.R_KNEE])
      : null;

  const shoulderW = dist(ls, rs);
  const torsoLen = hMid.y - sMid.y;
  const legLen = legEnd ? legEnd.y - hMid.y : null;
  if (shoulderW <= 0 || torsoLen <= 0 || (legEnd && legLen <= 0)) {
    throw new Error('Body landmarks are not upright; cannot measure.');
  }
  const bodyHeight = legEnd ? legEnd.y - sMid.y : null;

  // An arm resting against the side (or a hand on the hip) merges into the
  // person mask and would count as body width. Clip the run at the arm.
  const row = (y, cx) => clipArms(runWidth(mask, y, cx), y, cx, landmarks, shoulderW);

  // Belly: widest part of the lower torso (where the bump is), measured as the
  // 90th-percentile row width so one stray row (a hand, a hair strand) can't win.
  const bellyRows = [];
  for (let f = 0.45; f <= 0.95 + 1e-9; f += 0.0125) {
    const y = sMid.y + f * torsoLen;
    const cx = sMid.x + f * (hMid.x - sMid.x);
    bellyRows.push({ y, ...row(y, cx) });
  }
  // Hips: around the hip landmarks, which sit slightly inside the silhouette.
  const hipRows = [];
  for (let f = -0.05; f <= 0.15 + 1e-9; f += 0.0125) {
    const y = hMid.y + f * torsoLen;
    hipRows.push({ y, ...row(y, hMid.x) });
  }
  const belly = percentileRow(bellyRows, 0.9);
  const hip = percentileRow(hipRows, 0.9);
  if (!belly.w || !hip.w) throw new Error('No body outline found around the torso.');

  return {
    legRef,
    frame: { width: mask.width, height: mask.height },
    shoulderW,
    bellyW: belly.w,
    hipW: hip.w,
    torsoLen,
    legLen,
    bodyHeight,
    ratios: {
      belly: belly.w / shoulderW,
      hip: hip.w / shoulderW,
      // Shoulders and feet stay visible whatever the garment, unlike hip and
      // knee joints under a dress, so this is the robust "made her taller" check.
      height: bodyHeight ? bodyHeight / shoulderW : null,
      torsoLeg: legLen ? torsoLen / legLen : null, // informational only
    },
    // For drawing the measurement lines on screen.
    lines: {
      shoulder: { y: sMid.y, l: Math.min(ls.x, rs.x), r: Math.max(ls.x, rs.x) },
      belly: { y: belly.y, l: belly.l, r: belly.r },
      hip: { y: hip.y, l: hip.l, r: hip.r },
    },
  };
}

const pct = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 100))}%`;
const median = (xs) => {
  const v = [...xs].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

// How much bigger (>1) or smaller (<1) the person is drawn in `after` than in
// `before`, from several independent cues. No single cue is trusted: a dress's
// shoulder seams move the shoulder landmarks (we measured +7.5% on a real
// try-on whose body was unchanged), a dress hides the hip joints, and legs can
// be cut off. The median of the cues ignores one that a garment threw off.
// Clothsy keeps the photo's framing, so when the aspect ratio matches the
// frame width is a cue too.
export function scaleCues(before, after) {
  const cues = {
    shoulders: after.shoulderW / before.shoulderW,
    torso: after.torsoLen / before.torsoLen,
  };
  if (before.bodyHeight && after.bodyHeight && before.legRef === after.legRef) {
    cues.height = after.bodyHeight / before.bodyHeight;
  }
  const fb = before.frame;
  const fa = after.frame;
  if (fb && fa && Math.abs(fa.width / fa.height - fb.width / fb.height) < 0.01 * (fb.width / fb.height)) {
    cues.frame = fa.width / fb.width;
  }
  return cues;
}

// Compare before (her photo) with after (try-on result).
export function compareShape(before, after, t = THRESHOLDS) {
  const checks = [];
  const notes = [];
  const cues = scaleCues(before, after);
  const scale = median(Object.values(cues));

  const widthCheck = (key, label, field, limits) => {
    const change = after[field] / before[field] / scale - 1;
    let status = 'pass';
    let message = `${label} kept (${pct(change)})`;
    if (change <= -limits.fail) {
      status = 'fail';
      message = `${label} is ${Math.round(-change * 100)}% narrower: the AI slimmed it`;
    } else if (change <= -limits.warn) {
      status = 'warn';
      message = `${label} is ${Math.round(-change * 100)}% narrower: small change, check it`;
    } else if (change >= 0.08) {
      message = `${label} ${pct(change)} wider, most likely a loose garment`;
    }
    // Shown as width ÷ shoulder width, with the result put on the photo's scale.
    const b = before.ratios[key];
    checks.push({ key, label, before: b, after: b * (1 + change), change, status, message });
  };

  widthCheck('belly', 'Bump width', 'bellyW', t.belly);
  widthCheck('hip', 'Hip width', 'hipW', t.hip);

  if (cues.height) {
    // Height against the frame when Clothsy kept it (the most stable cue),
    // otherwise against shoulder width.
    const ref = cues.frame && Math.abs(cues.frame / cues.shoulders - 1) < 0.15 ? cues.frame : cues.shoulders;
    const h = cues.height / ref - 1;
    let status = 'pass';
    let message = `Height kept (${pct(h)})`;
    const how = h > 0 ? 'taller' : 'shorter';
    if (Math.abs(h) >= t.height.fail) {
      status = 'fail';
      message = `Height changed ${pct(h)}: the AI made her ${how}`;
    } else if (Math.abs(h) >= t.height.warn) {
      status = 'warn';
      message = `Height changed ${pct(h)}: small change, check it`;
    }
    const b = before.ratios.height;
    checks.push({ key: 'height', label: 'Height', before: b, after: b * (1 + h), change: h, status, message });
    if (before.legRef === 'knee') notes.push('Your feet were not clear in both images, so height was measured to the knees.');
  } else {
    checks.push({
      key: 'height', label: 'Height', before: null, after: null, change: null, status: 'skip',
      message: 'Height not checked: your legs are not clearly visible in both images',
    });
  }

  let verdict = 'pass';
  if (checks.some((c) => c.status === 'fail')) verdict = 'fail';
  else if (checks.some((c) => c.status === 'warn')) verdict = 'warn';

  return { verdict, checks, notes, scale, cues };
}
