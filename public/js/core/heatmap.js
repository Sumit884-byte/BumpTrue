// Shape map: where between the bust and the hips did the outline change? Pure functions.
// Uses the same rows, masks and arm clipping as the shape check, so it needs no extra inference.
import { LM, THRESHOLDS, runWidth, clipArms } from './shape.js';

const FROM = 0.3; // above this the arms always join the body outline
const TO = 1.15;
const STEP = 0.025;
const WIDER = 0.08;

const zoneOf = (f) => (f < 0.45 ? 'ribs' : f <= 0.95 ? 'belly' : 'hip');
export const ZONE_LABEL = { ribs: 'below the bust', belly: 'across the bump', hip: 'at the hips' };

// Outline rows down the torso. `armed` marks rows where an arm covered the edge of the body.
export function torsoProfile(landmarks, mask) {
  const mid = (a, b) => ({ x: (landmarks[a].x + landmarks[b].x) / 2, y: (landmarks[a].y + landmarks[b].y) / 2 });
  const s = mid(LM.L_SHOULDER, LM.R_SHOULDER);
  const h = mid(LM.L_HIP, LM.R_HIP);
  const shoulderW = Math.hypot(landmarks[LM.L_SHOULDER].x - landmarks[LM.R_SHOULDER].x, landmarks[LM.L_SHOULDER].y - landmarks[LM.R_SHOULDER].y);
  const rows = [];
  for (let i = 0; FROM + i * STEP <= TO + 1e-9; i++) {
    const f = FROM + i * STEP;
    const y = s.y + f * (h.y - s.y);
    const cx = s.x + Math.min(1, f) * (h.x - s.x);
    const raw = runWidth(mask, y, cx);
    const run = clipArms(raw, y, cx, landmarks, shoulderW);
    rows.push({ f, y, cx, ...run, armed: raw.w > 0 && (raw.w - run.w) / raw.w > 0.05 });
  }
  return rows;
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/**
 * Compare two profiles. `scale` comes from compareShape (how much larger she is drawn in the result).
 * Row status: kept | uncertain | narrower | wider | unknown. `after` holds the result's edges moved
 * into the photo's frame, so both outlines can be drawn on her own photo.
 */
export function shapeMap(before, after, scale, t = THRESHOLDS) {
  const raw = before.map((b, i) => {
    const a = after[i];
    // An arm over the edge in both images is cut at the arm, as in the shape check, and compares
    // like with like. An arm in only one of them compares two different things.
    return !b.w || !a.w || b.armed !== a.armed ? null : a.w / b.w / scale - 1;
  });
  return before.map((b, i) => {
    const a = after[i];
    const zone = zoneOf(b.f);
    const near = raw.slice(Math.max(0, i - 2), i + 3).filter((v) => v != null); // one stray row can't colour the map
    const change = raw[i] == null ? null : median(near);
    const limits = zone === 'hip' ? t.hip : t.belly;
    let status = 'kept';
    if (change == null) status = 'unknown';
    // Above the bump a fitted garment can pull in loose clothes, so narrowing there proves nothing.
    else if (change <= -limits.fail && zone !== 'ribs') status = 'narrower';
    else if (change <= -limits.warn) status = 'uncertain';
    else if (change >= WIDER) status = 'wider';
    return {
      f: b.f, y: b.y, l: b.l, r: b.r, zone, change, status, armed: b.armed && a.armed,
      after: a.w ? { l: b.cx + (a.l - a.cx) / scale, r: b.cx + (a.r - a.cx) / scale } : null,
    };
  });
}

const pct = (v) => `${Math.round(Math.abs(v) * 100)}%`;

// Plain sentences for the map. They double as its text alternative. `checks` are the shape check's
// results: a single row can be thrown off by a hand, so where a check measured the same zone its
// number is the one we quote. Otherwise it is the median of the coloured rows.
export function describeMap(rows, checks = []) {
  const known = rows.filter((r) => r.change != null);
  if (!known.length) return ['We could not compare the outlines row by row.'];
  const out = [];
  const bad = known.filter((r) => r.status === 'narrower');
  const unsure = known.filter((r) => r.status === 'uncertain');
  const wider = known.filter((r) => r.status === 'wider');
  // The zone that changed most among these rows, and by how much.
  const worst = (list, sign) => [...new Set(list.map((r) => r.zone))].map((zone) => {
    const check = checks.find((c) => c.key === zone && c.change != null && sign * c.change > 0.045);
    return { zone, change: check ? check.change : median(list.filter((r) => r.zone === zone).map((r) => r.change)) };
  }).reduce((m, r) => (sign * r.change > sign * m.change ? r : m));
  if (bad.length) {
    const r = worst(bad, -1);
    out.push(`The biggest change is ${ZONE_LABEL[r.zone]}: ${pct(r.change)} narrower than in your photo.`);
  } else if (unsure.length) {
    const r = worst(unsure, -1);
    out.push(`About ${pct(r.change)} narrower ${ZONE_LABEL[r.zone]}.${r.zone === 'ribs' ? ' A fitted garment can do that by pulling in loose clothes.' : ' That is a small change, so look closely.'}`);
  } else {
    out.push('No part of your outline got noticeably narrower.');
  }
  if (wider.length) {
    const r = worst(wider, 1);
    out.push(`About ${pct(r.change)} wider ${ZONE_LABEL[r.zone]}, most likely loose fabric. That never counts against the preview.`);
  }
  const share = (n) => n / rows.length;
  const armed = share(known.filter((r) => r.armed).length);
  if (armed > 0.1) out.push(`Your arm covers the edge of your body over ${pct(armed)} of this area. We measure up to the arm there, so it is less exact.`);
  const unknown = share(rows.length - known.length);
  if (unknown > 0.1) out.push(`We can't compare ${pct(unknown)} of this area, shown in grey.`);
  return out;
}
