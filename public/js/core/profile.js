// Side-profile analysis: a separate, conservative check for an optional side photo.
// All measurements are ratios in the torso's own frame. A single uncalibrated photo
// cannot provide trustworthy centimetres, so this module never invents them.
import { LM } from './shape.js';
import { PHOTO_LIMITS, photoChecks } from './photo.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const percentile = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))];
};

function geometry(lm) {
  const ls = lm[LM.L_SHOULDER];
  const rs = lm[LM.R_SHOULDER];
  const lh = lm[LM.L_HIP];
  const rh = lm[LM.R_HIP];
  const shoulderY = (ls.y + rs.y) / 2;
  const hipY = (lh.y + rh.y) / 2;
  return {
    shoulderY,
    hipY,
    torso: hipY - shoulderY,
    shoulderW: Math.hypot(ls.x - rs.x, ls.y - rs.y),
    shoulderX: (ls.x + rs.x) / 2,
  };
}

export function sideOrientation(lm, L = PHOTO_LIMITS) {
  if (!lm) return { side: false, ratio: null, facing: 1, torso: 0 };
  const g = geometry(lm);
  const ratio = g.torso > 0 ? g.shoulderW / g.torso : null;
  const nose = lm[LM.NOSE];
  const noseOffset = nose ? Math.abs(nose.x - g.shoulderX) : 0;
  // A side pose has a narrow shoulder line relative to torso length. The nose
  // offset is a second cue, but loose hair or a turned head can move it.
  const side = g.torso > 0 && ratio < Math.max(0.45, L.frontalRatio) && noseOffset > g.torso * 0.03;
  return { side, ratio, facing: nose && nose.x >= g.shoulderX ? 1 : -1, torso: g.torso, noseOffset };
}

// The front photo gate intentionally rejects side views. This companion check
// keeps the same quality checks but requires a side pose instead.
export function sidePhotoChecks(poses, stats, L = PHOTO_LIMITS) {
  const base = photoChecks(poses, stats, L);
  const checks = base.checks.filter((c) => c.id !== 'frontal');
  if (!poses.length) {
    checks.push({
      id: 'side', ok: false, level: 'block',
      message: 'We could not find a person. Use a side-on photo of you standing.',
    });
  } else {
    const orientation = sideOrientation(poses[0], L);
    checks.push({
      id: 'side',
      ok: orientation.side,
      level: orientation.side ? 'ok' : 'block',
      message: orientation.side
        ? 'Side view detected'
        : 'Turn so your shoulders are side-on to the camera and your bump points to one side of the photo.',
    });
  }
  const blocked = checks.some((c) => !c.ok && c.level === 'block');
  return { ok: !blocked, checks };
}

function rowExtents(mask, y) {
  const row = Math.round(y);
  if (row < 0 || row >= mask.height) return null;
  let left = -1;
  let right = -1;
  const start = row * mask.width;
  for (let x = 0; x < mask.width; x++) {
    if (mask.data[start + x] <= 0.5) continue;
    if (left < 0) left = x;
    right = x;
  }
  return left < 0 ? null : { left, right };
}

// Landmarks and mask must be in the same pixel frame (vision.js arranges this).
export function sideProfileOf(landmarks, mask) {
  if (!landmarks || !mask) return null;
  const needed = [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP];
  if (needed.some((i) => !landmarks[i])) return null;
  const g = geometry(landmarks);
  if (!(g.torso > 0)) return null;
  const orientation = sideOrientation(landmarks);
  const facing = orientation.facing;
  const rows = [];
  for (let f = 0; f <= 1.15001; f += 0.025) {
    const y = g.shoulderY + f * g.torso;
    const ext = rowExtents(mask, y);
    if (!ext) continue;
    const forward = (v) => (facing > 0 ? v : -v);
    const front = forward(facing > 0 ? ext.right : ext.left);
    const back = forward(facing > 0 ? ext.left : ext.right);
    rows.push({ f, y, front, back, depth: (front - back) / g.torso });
  }
  if (rows.length < 10) return null;

  const inBand = (a, b) => rows.filter((r) => r.f >= a && r.f <= b);
  const chest = inBand(0.1, 0.35);
  const bump = inBand(0.45, 0.95);
  const hip = inBand(0.9, 1.1);
  if (!chest.length || !bump.length) return null;

  const chestFront = median(chest.map((r) => r.front)) / g.torso;
  const bumpFront = percentile(bump.map((r) => r.front), 0.9) / g.torso;
  const depth = (band) => median(band.map((r) => r.depth));
  const visible = needed.reduce((n, i) => n + (landmarks[i].visibility ?? 1), 0) / needed.length;
  const coverage = rows.length / 47;
  const confidence = clamp(0.2 + coverage * 0.45 + visible * 0.35, 0, 1);

  return {
    facing,
    torsoPx: g.torso,
    bumpProtrusion: bumpFront - chestFront,
    bumpDepthRatio: depth(bump),
    chestDepthRatio: depth(chest),
    hipDepthRatio: hip.length ? depth(hip) : null,
    confidence,
    uncertainty: 0.02 + (1 - confidence) * 0.08,
    rows,
  };
}

function statusFor(change, warn, fail) {
  if (change <= -fail) return 'fail';
  if (change <= -warn) return 'warn';
  return 'pass';
}

export function compareSideProfiles(before, after) {
  if (!before || !after) {
    return {
      verdict: 'unverifiable',
      confidence: 0,
      checks: [],
      notes: ['A side-profile comparison needs a clear side photo and a side-view result.'],
    };
  }
  const confidence = Math.min(before.confidence ?? 0, after.confidence ?? 0);
  const protrusionWarn = Math.max(0.025, Math.abs(before.bumpProtrusion) * 0.15);
  const protrusionFail = Math.max(0.05, Math.abs(before.bumpProtrusion) * 0.3);
  const protrusionChange = after.bumpProtrusion - before.bumpProtrusion;
  const depthChange = before.bumpDepthRatio
    ? (after.bumpDepthRatio - before.bumpDepthRatio) / before.bumpDepthRatio
    : 0;
  const checks = [
    {
      key: 'protrusion', label: 'Bump protrusion',
      change: protrusionChange,
      status: statusFor(protrusionChange, protrusionWarn, protrusionFail),
      message: protrusionChange <= -protrusionFail
        ? 'The side view shows much less bump protruding than your photo.'
        : protrusionChange <= -protrusionWarn
          ? 'The side view shows a little less bump protruding; look closely.'
          : 'Bump protrusion is consistent with your side photo.',
    },
    {
      key: 'depth', label: 'Bump depth',
      change: depthChange,
      status: statusFor(depthChange, 0.12, 0.25),
      message: depthChange <= -0.25
        ? 'The bump is much flatter in the side-view result.'
        : depthChange <= -0.12
          ? 'The bump is a little flatter in the side-view result; look closely.'
          : 'Bump depth is consistent with your side photo.',
    },
  ];
  let verdict = checks.some((c) => c.status === 'fail') ? 'fail'
    : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass';
  const notes = [
    'Side-profile measurements are relative to torso length, not centimetres.',
    'Loose clothing and pose can change the outline, so this is a conservative check.',
  ];
  if (confidence < 0.35) {
    verdict = 'unverifiable';
    notes.push('The side outline was not clear enough for a reliable comparison.');
  }
  return { verdict, checks, confidence, notes };
}

export function sideSummary(profile) {
  if (!profile) return 'No side-profile measurement.';
  const p = Math.max(0, profile.bumpProtrusion);
  const confidence = profile.confidence >= 0.75 ? 'clear' : profile.confidence >= 0.5 ? 'fair' : 'rough';
  return `Side photo (${confidence} outline): the bump protrudes about ${p.toFixed(2)} torso lengths beyond the chest line. This is a relative measure, not centimetres.`;
}