// Advanced body-shape verification: proportions, pose compensation and a
// confidence/unverifiable state around the existing front-view shape check.
import { LM } from './shape.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function angleAt(a, b, c) {
  const v1 = { x: a.x - b.x, y: a.y - b.y };
  const v2 = { x: c.x - b.x, y: c.y - b.y };
  const n1 = Math.hypot(v1.x, v1.y);
  const n2 = Math.hypot(v2.x, v2.y);
  if (!n1 || !n2) return null;
  const cosine = clamp((v1.x * v2.x + v1.y * v2.y) / (n1 * n2), -1, 1);
  return Math.acos(cosine) * 180 / Math.PI;
}

const JOINTS = [
  [LM.L_SHOULDER, LM.L_ELBOW, LM.L_WRIST],
  [LM.R_SHOULDER, LM.R_ELBOW, LM.R_WRIST],
  [LM.L_HIP, LM.L_KNEE, LM.L_ANKLE],
  [LM.R_HIP, LM.R_KNEE, LM.R_ANKLE],
  [LM.L_SHOULDER, LM.L_HIP, LM.L_KNEE],
  [LM.R_SHOULDER, LM.R_HIP, LM.R_KNEE],
];

// Compare joint angles, which are insensitive to scale and most pose translations.
export function poseDifference(beforeLandmarks, afterLandmarks) {
  if (!beforeLandmarks || !afterLandmarks) {
    return { state: 'unknown', score: 0, angleDelta: null };
  }
  const deltas = [];
  for (const [a, b, c] of JOINTS) {
    const p = beforeLandmarks[a];
    const q = beforeLandmarks[b];
    const r = beforeLandmarks[c];
    const p2 = afterLandmarks[a];
    const q2 = afterLandmarks[b];
    const r2 = afterLandmarks[c];
    if (![p, q, r, p2, q2, r2].every(Boolean)) continue;
    const before = angleAt(p, q, r);
    const after = angleAt(p2, q2, r2);
    if (before != null && after != null) deltas.push(Math.abs(before - after));
  }
  if (!deltas.length) return { state: 'unknown', score: 0, angleDelta: null };
  const angleDelta = Math.max(...deltas);
  const score = clamp(1 - angleDelta / 45, 0, 1);
  return { state: angleDelta > 30 ? 'different' : 'same', score, angleDelta };
}

function ratioCheck(key, label, before, after, { warn = 0.08, fail = 0.15 } = {}) {
  if (!(before > 0) || !(after > 0)) {
    return { key, label, before, after, change: null, status: 'skip', message: `${label} could not be compared.` };
  }
  const change = after / before - 1;
  const status = Math.abs(change) >= fail ? 'fail' : Math.abs(change) >= warn ? 'warn' : 'pass';
  const direction = change > 0 ? 'larger' : 'smaller';
  return {
    key, label, before, after, change, status,
    message: status === 'pass'
      ? `${label} is preserved.`
      : `${label} looks ${Math.round(Math.abs(change) * 100)}% ${direction} in the result.`,
  };
}

export function proportionChecks(before, after) {
  if (!before || !after) return [];
  return [
    ratioCheck('shoulderHip', 'Shoulder-to-hip proportion',
      before.hipW ? before.shoulderW / before.hipW : null,
      after.hipW ? after.shoulderW / after.hipW : null),
    ratioCheck('torsoLeg', 'Torso-to-leg proportion',
      before.legLen ? before.torsoLen / before.legLen : null,
      after.legLen ? after.torsoLen / after.legLen : null),
  ];
}

export function verificationConfidence({ cmp, pose, side, proportions = [] } = {}) {
  if (!cmp) return { score: 0, label: 'low' };
  let score = 1;
  if (pose?.state === 'unknown') score -= 0.15;
  if (pose?.state === 'different') score -= 0.35;
  if (proportions.some((c) => c.status === 'skip')) score -= 0.1;
  if (side?.verdict === 'unverifiable') score -= 0.2;
  if (cmp?.checks?.some((c) => c.status === 'skip')) score -= 0.05;
  score = clamp(score, 0, 1);
  return { score, label: score >= 0.75 ? 'high' : score >= 0.5 ? 'medium' : 'low' };
}

/**
 * Combine the existing front shape check with body proportions, pose and an
 * optional side-profile result. A front failure is never downgraded.
 */
export function verifyBody({ before, after, cmp, beforeLandmarks, afterLandmarks, side } = {}) {
  if (!before || !after || !cmp) {
    return {
      verdict: cmp?.verdict === 'fail' ? 'fail' : 'unverifiable',
      checks: cmp?.checks || [],
      notes: cmp?.notes?.length ? cmp.notes : ['The body could not be measured reliably in both images.'],
      confidence: { score: 0, label: 'low' },
      frontVerdict: cmp?.verdict === 'fail' ? 'fail' : 'unverifiable',
      sideVerdict: side?.verdict || 'not-checked',
    };
  }
  const pose = poseDifference(beforeLandmarks, afterLandmarks);
  const proportions = proportionChecks(before, after);
  const notes = [...(cmp.notes || [])];
  let verdict = cmp.verdict;

  if (proportions.some((c) => c.status === 'fail')) verdict = 'fail';
  else if (proportions.some((c) => c.status === 'warn') && verdict === 'pass') verdict = 'warn';

  if (pose.state === 'different') {
    notes.push(`The pose changed by about ${Math.round(pose.angleDelta)}° at the joints, so the comparison is less certain.`);
    if (verdict === 'pass') verdict = 'warn';
  } else if (pose.state === 'unknown') {
    notes.push('Pose could not be compared from the visible landmarks.');
  }

  if (side) {
    notes.push(...(side.notes || []));
    if (side.verdict === 'fail') verdict = 'fail';
    else if (side.verdict === 'warn' && verdict === 'pass') verdict = 'warn';
    else if (side.verdict === 'unverifiable') notes.push('The side profile was not clear enough to verify.');
  }

  const confidence = verificationConfidence({ cmp, pose, side, proportions });
  // Only downgrade a passing/warning result when the evidence is too weak.
  // A measured narrowing failure stays a failure and cannot be recommended.
  if (verdict === 'pass' && confidence.score < 0.35) verdict = 'unverifiable';
  if (verdict === 'warn' && confidence.score < 0.25) verdict = 'unverifiable';

  return {
    verdict,
    checks: [...(cmp.checks || []), ...proportions],
    notes,
    confidence,
    pose,
    proportions,
    frontVerdict: cmp.verdict,
    sideVerdict: side?.verdict || 'not-checked',
  };
}

export const VERDICT_LABEL = {
  pass: 'Body shape preserved',
  warn: 'Small change, look closely',
  fail: 'Body shape changed, preview hidden',
  unverifiable: 'Could not verify the body shape',
  error: 'Verification did not finish',
};

export function confidenceText(confidence) {
  if (!confidence) return '';
  return `${confidence.label} confidence (${Math.round(confidence.score * 100)}%)`;
}