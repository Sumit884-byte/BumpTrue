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
// Tune with /calibrate.html before spending credits.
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

// Pick the leg reference both images can use, so torso/leg is comparable.
export function chooseLegRef(...landmarkSets) {
  const anklesOk = landmarkSets.every(
    (lm) => vis(lm[LM.L_ANKLE]) > 0.5 && vis(lm[LM.R_ANKLE]) > 0.5,
  );
  return anklesOk ? 'ankle' : 'knee';
}

// landmarks: pixel coords in the mask's frame. mask: {width, height, data (0..1)}.
export function measureBody(landmarks, mask, { legRef = 'ankle' } = {}) {
  const ls = landmarks[LM.L_SHOULDER];
  const rs = landmarks[LM.R_SHOULDER];
  const lh = landmarks[LM.L_HIP];
  const rh = landmarks[LM.R_HIP];
  const sMid = mid(ls, rs);
  const hMid = mid(lh, rh);
  const legEnd = legRef === 'ankle'
    ? mid(landmarks[LM.L_ANKLE], landmarks[LM.R_ANKLE])
    : mid(landmarks[LM.L_KNEE], landmarks[LM.R_KNEE]);

  const shoulderW = dist(ls, rs);
  const torsoLen = hMid.y - sMid.y;
  const legLen = legEnd.y - hMid.y;
  if (shoulderW <= 0 || torsoLen <= 0 || legLen <= 0) {
    throw new Error('Body landmarks are not upright; cannot measure.');
  }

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
    shoulderW,
    bellyW: belly.w,
    hipW: hip.w,
    torsoLen,
    legLen,
    bodyHeight: legEnd.y - sMid.y,
    ratios: {
      belly: belly.w / shoulderW,
      hip: hip.w / shoulderW,
      // Shoulders and feet stay visible whatever the garment, unlike hip and
      // knee joints under a dress, so this is the robust "made her taller" check.
      height: (legEnd.y - sMid.y) / shoulderW,
      torsoLeg: torsoLen / legLen, // informational only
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

// Compare before (her photo) with after (try-on result).
export function compareShape(before, after, t = THRESHOLDS) {
  const checks = [];
  const notes = [];

  const widthCheck = (key, label, limits) => {
    const change = after.ratios[key] / before.ratios[key] - 1;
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
    checks.push({ key, label, before: before.ratios[key], after: after.ratios[key], change, status, message });
  };

  widthCheck('belly', 'Bump width', t.belly);
  widthCheck('hip', 'Hip width', t.hip);

  const h = after.ratios.height / before.ratios.height - 1;
  let hStatus = 'pass';
  let hMsg = `Height to shoulder width kept (${pct(h)})`;
  const how = h > 0 ? 'taller or narrower-shouldered' : 'shorter or broader-shouldered';
  if (Math.abs(h) >= t.height.fail) {
    hStatus = 'fail';
    hMsg = `Height to shoulder width changed ${pct(h)}: the AI made her ${how}`;
  } else if (Math.abs(h) >= t.height.warn) {
    hStatus = 'warn';
    hMsg = `Height to shoulder width changed ${pct(h)}: small change, check it`;
  }
  checks.push({
    key: 'height', label: 'Height to shoulders', before: before.ratios.height,
    after: after.ratios.height, change: h, status: hStatus, message: hMsg,
  });

  if (before.legRef === 'knee') notes.push('Your feet were not clear in both images, so height was measured to the knees.');

  let verdict = 'pass';
  if (checks.some((c) => c.status === 'fail')) verdict = 'fail';
  else if (checks.some((c) => c.status === 'warn')) verdict = 'warn';

  return { verdict, checks, notes };
}
