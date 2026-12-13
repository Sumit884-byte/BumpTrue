// Estimates body measurements in centimetres from a front photo, an optional side photo and something of
// known size. Pure functions, no DOM. With no reliable scale it returns a reason, never a number.
//
// Every figure is a range. We repeat the whole calculation with the inputs moved by plausible errors and
// report where 90% of the answers fall. The error sizes in ERR are reasoned starting values, not results
// of a validation study: scripts/measure-accuracy.mjs compares estimates with a real tape measure.
import { LM, runWidth, clipArms } from './shape.js';
import { focalPx, fitSheet, sheetMismatch, onPlane } from './camera.js';
import { SHEETS, sheetSize, isConvex } from './sheet.js';

export const ERR = {
  corner: 1.2, // px, how exactly a corner can be placed
  focalKnown: 0.04, // relative, when the photo says which lens was used
  focalGuess: 0.2, // relative, when it does not
  tilt: 5, // degrees a phone is usually tilted
  heldTilt: 12, // degrees a sheet she holds is usually turned
  halfDepth: 4, // cm, half the depth of her body when there is no side photo
  halfDepthSide: 2, // cm, with a side photo
  gap: 4, // cm, distance from her back to the wall
  heightTyped: 1, // cm
  hairAndShoes: { mean: 1.5, sd: 1.5 }, // cm, what the outline adds to her height
  outline: 0.7, // cm, both edges of the person mask together
  sideScale: 0.04, // relative, torso length read in the front and the side photo
};
const DEFAULT_FOCAL35 = 27; // the main camera of most phones is 24 to 28 mm
const DEFAULT_HALF_DEPTH = 13; // cm
const MAX_DISAGREE = 0.08; // between the sheet and her height
const MAX_SPREAD = 0.12; // half the torso's range over its value: beyond this the scale is a guess
const PLAUSIBLE_DEPTH = { bust: 1.1, bump: 1.4, underBump: 1.3 }; // depth over width; more means an arm is in the side outline
const DRAWS = 240;

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const quantile = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.round((s.length - 1) * p)];
};
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

// Seeded, so the same photo always gives the same numbers.
function randomSource(seed) {
  let a = seed;
  const uniform = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    uniform,
    normal: (m = 0, sd = 1) => m + sd * Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform()),
  };
}

/**
 * Length round a body slice w wide and d deep. `power` 2 is an ellipse; a little more is a fuller,
 * squarer slice. We take real torsos to sit between the two, so the range covers both.
 */
export function roundTheBody(w, d, power = 2) {
  const N = 48;
  let sum = 0;
  let prev = [w / 2, 0];
  for (let i = 1; i <= N; i++) {
    const a = (i / N) * (Math.PI / 2);
    const p = [(w / 2) * Math.max(0, Math.cos(a)) ** (2 / power), (d / 2) * Math.sin(a) ** (2 / power)];
    sum += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    prev = p;
  }
  return sum * 4;
}

/** Outline of her torso in the front photo, one row every 2.5% of the way from shoulders to hips. */
export function frontSlices(landmarks, mask) {
  const s = mid(landmarks[LM.L_SHOULDER], landmarks[LM.R_SHOULDER]);
  const h = mid(landmarks[LM.L_HIP], landmarks[LM.R_HIP]);
  const torso = h.y - s.y;
  const shoulderW = Math.hypot(landmarks[LM.L_SHOULDER].x - landmarks[LM.R_SHOULDER].x, landmarks[LM.L_SHOULDER].y - landmarks[LM.R_SHOULDER].y);
  if (!(torso > 0) || !(shoulderW > 0)) return [];
  const rows = [];
  for (let i = 4; i <= 44; i++) {
    const f = i * 0.025;
    const y = s.y + f * torso;
    const cx = s.x + f * (h.x - s.x);
    const run = clipArms(runWidth(mask, y, cx), y, cx, landmarks, shoulderW);
    if (run.w > 0) rows.push({ f, y, l: run.l, r: run.r + 1 });
  }
  return rows;
}

/** Top of the head and bottom of the feet, or null when either is cut off or too near the edge to tell. */
export function headToFeet(landmarks, mask) {
  const { width, height, data } = mask;
  const ankles = [landmarks[LM.L_ANKLE], landmarks[LM.R_ANKLE]];
  if (ankles.some((p) => p.visibility < 0.5 || p.y > height * 0.99)) return null;
  const nose = landmarks[LM.NOSE];
  const reach = Math.abs(landmarks[LM.L_SHOULDER].x - landmarks[LM.R_SHOULDER].x) || width * 0.1;
  const filled = (y, cx, half) => {
    let n = 0;
    for (let x = Math.max(0, Math.round(cx - half)); x <= Math.min(width - 1, cx + half); x++) if (data[y * width + x] >= 0.5) n++;
    return n >= Math.max(2, half * 0.1);
  };
  let top = Math.round(nose.y);
  while (top > 0 && filled(top - 1, nose.x, reach * 0.5)) top--;
  const foot = mid(...ankles);
  let bottom = Math.round(Math.max(ankles[0].y, ankles[1].y));
  while (bottom < height - 1 && filled(bottom + 1, foot.x, Math.max(reach, Math.abs(ankles[0].x - ankles[1].x)))) bottom++;
  if (top < 2 || bottom > height - 3) return null;
  return { top: { x: nose.x, y: top }, bottom: { x: foot.x, y: bottom + 1 } };
}

const band = (rows, from, to) => rows.filter((r) => r.f >= from - 1e-9 && r.f <= to + 1e-9);

/**
 * front: { landmarks, mask }, both in the mask's pixels.
 * side: the profile from core/profile.js, or null.
 * heightCm: her own height, or null.
 * sheet: { kind, corners, place: 'body' | 'wall', gapCm }, corners in the mask's pixels, or null.
 * focal35: from the photo, or null. loose: she says her clothes hide her outline.
 *
 * Returns { ok: false, reason, message } or { ok: true, lengths, around, slices, references, notes }.
 * Entries in lengths and around are { value, low, high, confidence }.
 */
export function estimateBody({ front, side = null, heightCm = null, sheet = null, focal35 = null, loose = false }) {
  const { landmarks, mask } = front;
  const fail = (reason, message) => ({ ok: false, reason, message });
  const notes = [];
  const rows = frontSlices(landmarks, mask);
  if (rows.length < 30) return fail('outline', 'We could not trace your outline all the way down. Use a photo with your arms away from your sides and a plain background.');

  const centre = (p) => ({ x: p.x - mask.width / 2, y: p.y - mask.height / 2 });
  const ends = headToFeet(landmarks, mask);
  const height = Number(heightCm) > 0 ? Number(heightCm) : null;
  if (height && (height < 120 || height > 220)) return fail('height', 'Enter your height in centimetres, from 120 to 220.');
  if (height && !ends && !sheet) return fail('feet', 'To use your height, the photo must show you from head to feet, with a little space above and below. Or put a sheet of paper in the photo.');
  if (height && !ends) notes.push('Your feet or the top of your head are not in the photo, so your height could not be used.');
  const useHeight = !!(height && ends);
  if (!useHeight && !sheet) return fail('scale', 'A photo alone has no scale. Enter your height, or put a sheet of paper in the photo.');

  const f0 = focalPx(focal35 || DEFAULT_FOCAL35, mask.width, mask.height);
  const focalErr = focal35 ? ERR.focalKnown : ERR.focalGuess;
  const sMid = centre(mid(landmarks[LM.L_SHOULDER], landmarks[LM.R_SHOULDER]));
  const hMid = centre(mid(landmarks[LM.L_HIP], landmarks[LM.R_HIP]));

  let paper = null;
  if (sheet) {
    const corners = sheet.corners.map(centre);
    const size = SHEETS[sheet.kind] && isConvex(corners) ? sheetSize(corners, SHEETS[sheet.kind]) : null;
    const mismatch = size && sheetMismatch(corners, size.w, size.h, f0);
    if (mismatch == null || mismatch > 0.2) return fail('corners', `Those corners do not match ${SHEETS[sheet.kind]?.label ?? 'that'} paper. Move each marker onto a corner, and check that the paper lies flat.`);
    const wall = sheet.place === 'wall';
    const pose = fitSheet(corners, size.w, size.h, f0, { noise: ERR.corner, usual: wall ? ERR.tilt : ERR.heldTilt });
    if (!pose || pose.tilt > 35) return fail('tilt', 'The paper is turned too far from the camera. Hold it flat and facing the camera.');
    paper = { corners, size, pose, wall, gapCm: Math.max(0, Number(sheet.gapCm) || 0) };
  }

  // With `rnd` null every input keeps its best value, otherwise each one moves a little.
  const about = (rnd, m, sd) => (rnd ? rnd.normal(m, sd) : m);
  const facing = (z, rnd) => {
    const a = (about(rnd, 0, ERR.tilt) * Math.PI) / 180;
    return { point: [0, 0, z], normal: [0, Math.sin(a), Math.cos(a)] };
  };
  // The plane through the middle of her body, found from the paper.
  const planeFromSheet = (f, half, halfSd, rnd) => {
    const usual = paper.wall ? ERR.tilt : ERR.heldTilt;
    const lean = [0, 0].map(() => (about(rnd, 0, usual) * Math.PI) / 180);
    const corners = rnd ? paper.corners.map((p) => ({ x: rnd.normal(p.x, ERR.corner), y: rnd.normal(p.y, ERR.corner) })) : paper.corners;
    const pose = fitSheet(corners, paper.size.w, paper.size.h, f, { noise: ERR.corner, usual, lean });
    if (!pose) return null;
    const depth = about(rnd, half, halfSd);
    if (!paper.wall) return facing(pose.centre[2] + depth, rnd); // her middle is behind the paper she holds
    const ahead = depth + Math.max(0, about(rnd, paper.gapCm, paper.gapCm ? ERR.gap : 1)); // and in front of the wall
    return { point: pose.centre.map((v, i) => v + pose.normal[i] * ahead), normal: pose.normal };
  };
  const planeFromHeight = (f, rnd) => {
    const real = about(rnd, height, ERR.heightTyped) + about(rnd, ERR.hairAndShoes.mean, ERR.hairAndShoes.sd);
    return facing((f * real) / (ends.bottom.y - ends.top.y), rnd);
  };

  // With a side photo, the depth of her body follows from the scale.
  const sideDepth = side ? quantile(band(side.rows, 0.5, 0.95).map((r) => r.depth), 0.75) : null;
  const torsoOn = (plane) => onPlane(sMid, hMid, plane, f0);
  const half = paper && sideDepth
    ? (sideDepth * torsoOn(planeFromSheet(f0, DEFAULT_HALF_DEPTH, 0, null))) / 2
    : DEFAULT_HALF_DEPTH;
  const halfSd = sideDepth ? ERR.halfDepthSide : ERR.halfDepth;

  const references = [];
  if (paper) references.push({ kind: 'sheet', torso: torsoOn(planeFromSheet(f0, half, halfSd, null)), distance: paper.pose.distance, tilt: paper.pose.tilt });
  if (useHeight) references.push({ kind: 'height', torso: torsoOn(planeFromHeight(f0, null)) });
  let disagreement = null;
  if (references.length === 2) {
    disagreement = references[0].torso / references[1].torso - 1;
    if (Math.abs(disagreement) > MAX_DISAGREE) {
      const says = Math.round((height + ERR.hairAndShoes.mean) * (1 + disagreement) - ERR.hairAndShoes.mean);
      return { ...fail('disagree', `The paper and your height do not agree: going by the paper you would be about ${says} cm tall. Check the corners, where the paper is, and your height.`), disagreement };
    }
  }
  const torsoCm = mean(references.map((r) => r.torso));
  if (!(torsoCm >= 30 && torsoCm <= 75)) return fail('implausible', `That scale would make your torso ${Math.round(torsoCm)} cm long, which cannot be right. Check the paper corners or your height.`);

  const sideRow = (f) => side.rows.reduce((a, b) => (Math.abs(b.f - f) < Math.abs(a.f - f) ? b : a));
  const bustRows = band(rows, 0.25, 0.425); // any lower and the top of the bump counts as bust
  const bumpRows = band(rows, 0.5, 1);
  const hipRows = band(rows, 0.95, 1.1);

  // One full calculation, from the scale to the measurements.
  const calculate = (rnd, weights) => {
    const f = f0 * (rnd ? Math.exp(rnd.normal(0, focalErr)) : 1);
    const planes = [];
    if (paper) planes.push(planeFromSheet(f, half, halfSd, rnd));
    if (useHeight) planes.push(planeFromHeight(f, rnd));
    if (planes.some((p) => !p || !(p.point[2] > 20))) return null;
    const cm = (p, q) => planes.reduce((s, plane, i) => s + (weights[i] ? onPlane(p, q, plane, f) * weights[i] : 0), 0);
    const edge = about(rnd, 0, ERR.outline);
    const width = (r) => cm(centre({ x: r.l, y: r.y }), centre({ x: r.r, y: r.y })) + edge;
    const torso = cm(sMid, hMid);
    const out = {
      torso,
      bustWidth: quantile(bustRows.map(width), 0.9),
      bumpWidth: quantile(bumpRows.map(width), 0.9),
      hipWidth: quantile(hipRows.map(width), 0.5),
    };
    if (ends && !useHeight) out.height = cm(centre(ends.top), centre(ends.bottom)) - about(rnd, ERR.hairAndShoes.mean, ERR.hairAndShoes.sd);
    if (side) {
      const scale = torso * (rnd ? rnd.normal(1, ERR.sideScale) : 1);
      const power = rnd ? 2 + 0.6 * rnd.uniform() : 2.3;
      const round = (r) => roundTheBody(width(r), sideRow(r.f).depth * scale, power);
      const deepest = (list) => quantile(list.map((r) => (sideRow(r.f).depth * scale) / width(r)), 0.5);
      out.protrusion = Math.max(0, side.bumpProtrusion) * scale;
      out.deep = { bust: deepest(bustRows), bump: deepest(bumpRows), underBump: deepest(hipRows) };
      out.bust = quantile(bustRows.map(round), 0.9);
      out.bump = quantile(bumpRows.map(round), 0.9);
      out.underBump = quantile(hipRows.map(round), 0.5);
      if (!rnd) {
        out.slices = rows.map((r) => {
          const s = sideRow(r.f);
          return { f: r.f, w: width(r), d: s.depth * scale, front: (s.front / side.torsoPx) * scale };
        });
      }
    }
    return out;
  };

  // With two references, trust each in proportion to how steady it is.
  let weights = [1];
  if (references.length === 2) {
    const trust = [[1, 0], [0, 1]].map((w) => {
      const rnd = randomSource(11);
      const t = Array.from({ length: 120 }, () => calculate(rnd, w)?.torso).filter((v) => v > 0);
      const m = mean(t);
      return 1 / mean(t.map((v) => (v - m) ** 2));
    });
    weights = trust.map((s) => s / (trust[0] + trust[1]));
  }

  const central = calculate(null, weights);
  if (!central) return fail('implausible', 'That scale cannot be right. Check the paper corners or your height.');
  const rnd = randomSource(42);
  const draws = Array.from({ length: DRAWS }, () => calculate(rnd, weights)).filter(Boolean);
  const entry = (key) => {
    const value = central[key];
    const all = draws.map((d) => d[key]);
    const low = Math.min(value, quantile(all, 0.05));
    const high = Math.max(value, quantile(all, 0.95));
    const spread = (high - low) / 2 / value;
    return { value, low, high, confidence: spread <= 0.05 ? 'good' : spread <= 0.09 ? 'fair' : 'rough' };
  };
  const steady = entry('torso');
  if ((steady.high - steady.low) / 2 / steady.value > MAX_SPREAD || (central.height && (central.height < 130 || central.height > 210))) {
    return fail('unsure', 'The scale from this photo is too uncertain to give you numbers. Add your height, hold the paper flat against your body, or use the original photo from the phone, which says which lens took it.');
  }
  const pick = (keys) => Object.fromEntries(keys.filter((k) => central[k] > 0).map((k) => [k, entry(k)]));

  if (!focal35 && paper) notes.push('The photo does not say which lens took it, so the ranges are a little wider.');
  if (loose) notes.push('Loose clothes hide your outline, so we left out the measurements of your body. Take the photos in fitted clothes to get them.');
  else if (!side) notes.push('Add the side photo in step 2 to get the measurements round your body. From the front we only see width.');
  const armInside = central.deep ? Object.keys(PLAUSIBLE_DEPTH).filter((k) => central.deep[k] > PLAUSIBLE_DEPTH[k]) : [];
  if (armInside.length && !loose) notes.push('In the side photo an arm seems to be part of your outline, so we left out the measurements it would make too large. Retake it with your arms straight down at your sides, elbows not bent.');
  return {
    ok: true,
    lengths: pick(loose ? ['height', 'torso'] : ['height', 'torso', 'bustWidth', 'bumpWidth', 'hipWidth', 'protrusion']),
    around: loose || !side ? {} : pick(['bust', 'underBump', 'bump'].filter((k) => !armInside.includes(k))),
    slices: loose || armInside.length ? null : central.slices || null,
    references,
    disagreement,
    notes,
  };
}

/** How estimates compare with a tape measure. pairs: [{ value, low, high, actual }]. */
export function accuracyOf(pairs) {
  const ok = pairs.filter((p) => [p.value, p.low, p.high, p.actual].every(Number.isFinite));
  if (!ok.length) return null;
  const errors = ok.map((p) => p.value - p.actual);
  return {
    n: ok.length,
    meanAbsoluteError: mean(errors.map(Math.abs)),
    bias: mean(errors),
    worst: Math.max(...errors.map(Math.abs)),
    coverage: ok.filter((p) => p.actual >= p.low && p.actual <= p.high).length / ok.length,
  };
}
