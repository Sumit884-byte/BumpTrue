import test from 'node:test';
import assert from 'node:assert/strict';
import { focalPx, readFocal35, homography, fitSheet, sheetMismatch, onPlane } from '../public/js/core/camera.js';
import { findSheet, orderCorners, SHEETS } from '../public/js/core/sheet.js';
import { estimateBody, roundTheBody, accuracyOf, headToFeet } from '../public/js/core/measure.js';
import { sideProfileOf } from '../public/js/core/profile.js';
import { LM } from '../public/js/core/shape.js';
import { normalizeProfile, effectiveStretch } from '../public/js/core/fabric.js';

// ---------- A synthetic woman of known size, photographed by a synthetic phone ----------
const W = 768;
const H = 1024;
const F = focalPx(27, W, H);

// Half width, half depth and forward shift in cm at a height above the floor.
const TALL = 166;
const SHOULDER = 136;
const HIP = 86;
function body(y) {
  if (y > 144) return { w: 8, d: 9, fwd: 0 }; // head
  if (y > SHOULDER) return { w: 8 + (144 - y) * 1.4, d: 8, fwd: 0 };
  if (y > 78) {
    const f = (SHOULDER - y) / (SHOULDER - HIP);
    const bump = Math.max(0, 1 - ((f - 0.72) / 0.32) ** 2);
    return { w: 16.5 + 1.5 * bump + (f > 0.8 ? (f - 0.8) * 8 : 0), d: 11.5 + 5 * bump, fwd: 5 * bump };
  }
  return { w: 13, d: 8, fwd: 0 };
}

// Camera D cm away at `eye` cm above the floor, tilted down by `tilt` degrees.
function camera({ D = 260, eye = 100, tilt = 0 } = {}) {
  const a = (tilt * Math.PI) / 180;
  return (x, y, z = 0) => {
    const down = eye - y;
    const deep = D - z;
    const Y = down * Math.cos(a) - deep * Math.sin(a);
    const Z = deep * Math.cos(a) + down * Math.sin(a);
    return { x: W / 2 + (F * x) / Z, y: H / 2 + (F * Y) / Z };
  };
}

function shoot(view, opts) {
  const cam = camera(opts);
  const data = new Float32Array(W * H);
  for (let y = 0.1; y < TALL; y += 0.1) {
    const b = body(y);
    const [l, r] = view === 'front' ? [cam(-b.w, y), cam(b.w, y)] : [cam(-b.d + b.fwd, y), cam(b.d + b.fwd, y)];
    const row = Math.round(l.y);
    if (row < 0 || row >= H) continue;
    for (let x = Math.max(0, Math.round(l.x)); x < Math.min(W, Math.round(r.x)); x++) data[row * W + x] = 1;
  }
  const landmarks = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 0 }));
  const put = (i, x, y) => { landmarks[i] = { ...cam(x, y), visibility: 0.99 }; };
  const front = view === 'front';
  put(LM.NOSE, front ? 0 : 9, 154);
  put(LM.L_SHOULDER, front ? 16 : 2, SHOULDER);
  put(LM.R_SHOULDER, front ? -16 : -2, SHOULDER);
  put(LM.L_HIP, front ? 10 : 2, HIP);
  put(LM.R_HIP, front ? -10 : -2, HIP);
  put(LM.L_ANKLE, 8, 8);
  put(LM.R_ANKLE, -8, 8);
  return { landmarks, mask: { width: W, height: H, data }, cam };
}
const paperAt = (cam, cx, cy, z) => [[-10.5, 14.85], [10.5, 14.85], [10.5, -14.85], [-10.5, -14.85]].map(([x, y]) => cam(cx + x, cy + y, z));
const sideOf = (opts) => { const s = shoot('side', opts); return sideProfileOf(s.landmarks, s.mask); };

const perimeter = (b) => roundTheBody(b.w * 2, b.d * 2, 2.3);
const truth = { bust: perimeter(body(SHOULDER - 0.4 * 50)), bump: perimeter(body(SHOULDER - 0.75 * 50)), bumpWidth: 36 };
const near = (got, want, part, what) => assert.ok(Math.abs(got / want - 1) <= part, `${what}: got ${got}, want ${want}`);
const inside = (e, want, what) => assert.ok(e.low <= want && want <= e.high, `${what}: ${want} is outside ${e.low} to ${e.high}`);

test('a slice with equal width and depth is a circle, and a fuller slice is longer round', () => {
  near(roundTheBody(20, 20), Math.PI * 20, 0.001, 'circle');
  near(roundTheBody(40, 26), 104.8, 0.005, 'ellipse');
  assert.ok(roundTheBody(40, 26, 2.6) > roundTheBody(40, 26, 2));
});

test('a homography maps the four points it was made from, and refuses points on a line', () => {
  const from = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const to = [{ x: 3, y: 4 }, { x: 30, y: 8 }, { x: 28, y: 40 }, { x: 1, y: 35 }];
  const h = homography(from, to);
  from.forEach((p, i) => {
    const w = h[6] * p.x + h[7] * p.y + h[8];
    near((h[0] * p.x + h[1] * p.y + h[2]) / w, to[i].x, 1e-6, 'x');
    near((h[3] * p.x + h[4] * p.y + h[5]) / w, to[i].y, 1e-6, 'y');
  });
  assert.equal(homography(from.map((p) => ({ x: p.x, y: p.x })), to), null);
});

test('the distance and tilt of a sheet come back from its corners', () => {
  for (const tilt of [0, 8, 15]) {
    const cam = camera({ D: 250, eye: 120, tilt });
    const centred = (p) => ({ x: p.x - W / 2, y: p.y - H / 2 });
    const px = paperAt(cam, 12, 110, 0).map(centred);
    const pose = fitSheet(px, 21, 29.7, F, { noise: 0.01 }); // exact corners, so trust them
    near(pose.distance, Math.hypot(250, 10, 12), 0.001, 'distance');
    assert.ok(Math.abs(pose.tilt - tilt) < 0.1, `tilt ${pose.tilt}`);
    assert.ok(sheetMismatch(px, 21, 29.7, F) < 0.001);
    // Any two points on that plane are measured correctly, however the camera is tilted.
    const plane = { point: pose.centre, normal: pose.normal };
    near(onPlane(centred(cam(-20, 150)), centred(cam(20, 60)), plane, F), Math.hypot(40, 90), 0.001, 'length on the wall');
  }
});

test('a one pixel error in the corners does not pull the sheet closer', () => {
  const px = paperAt(camera({ D: 250 }), 0, 110, 0).map((p) => ({ x: p.x - W / 2, y: p.y - H / 2 }));
  const off = [[1, 0], [-1, 1], [0, -1], [1, 1], [-1, -1], [0, 1]];
  const found = off.map((_, k) => fitSheet(px.map((p, i) => ({ x: p.x + off[(i + k) % 6][0], y: p.y + off[(i * 2 + k) % 6][1] })), 21, 29.7, F, { usual: 5 }).distance);
  near(found.reduce((a, b) => a + b, 0) / found.length, Math.hypot(250, 10), 0.01, 'average distance');
  found.forEach((d) => near(d, Math.hypot(250, 10), 0.035, 'distance'));
});

test('the lens is read from a JPEG, and anything else gives null', () => {
  const jpeg = (little) => {
    const v = new DataView(new ArrayBuffer(80));
    const u16 = (o, n) => v.setUint16(12 + o, n, little);
    const u32 = (o, n) => v.setUint32(12 + o, n, little);
    v.setUint16(0, 0xffd8); v.setUint16(2, 0xffe1); v.setUint16(4, 70); v.setUint32(6, 0x45786966);
    v.setUint16(12, little ? 0x4949 : 0x4d4d); u16(2, 42); u32(4, 8);
    u16(8, 1); u16(10, 0x8769); u16(12, 4); u32(14, 1); u32(18, 26);
    u16(26, 1); u16(28, 0xa405); u16(30, 3); u32(32, 1); u16(36, 26);
    return v.buffer;
  };
  assert.equal(readFocal35(jpeg(true)), 26);
  assert.equal(readFocal35(jpeg(false)), 26);
  assert.equal(readFocal35(jpeg(true).slice(0, 40)), null);
  assert.equal(readFocal35(new ArrayBuffer(4)), null);
  assert.equal(readFocal35(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]).buffer), null);
});

// ---------- Finding the paper ----------
function scene(corners, { paper = 225, wall = 120, w = 400, h = 520 } = {}) {
  const data = new Uint8ClampedArray(w * h * 4);
  const onPaper = (x, y) => corners.every((a, i) => { const b = corners[(i + 1) % 4]; return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) >= 0; });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = (onPaper(x + 0.5, y + 0.5) ? paper : wall) + ((x * 7919 + y * 104729) % 11) - 5;
      data.set([v, v, v, 255], (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data };
}
const A4 = [{ x: 100, y: 80 }, { x: 163, y: 80 }, { x: 163, y: 169 }, { x: 100, y: 169 }];

test('paper is found to within about two pixels: upright, sideways, and tilted in shade', () => {
  const cases = [
    [A4, {}],
    [[{ x: 100, y: 80 }, { x: 189, y: 84 }, { x: 186, y: 147 }, { x: 97, y: 143 }], {}],
    [[{ x: 200, y: 300 }, { x: 262, y: 306 }, { x: 258, y: 396 }, { x: 196, y: 386 }], { paper: 165, wall: 70 }],
  ];
  for (const [corners, opts] of cases) {
    const found = findSheet(scene(corners, opts), SHEETS.a4);
    assert.ok(found, 'found');
    found.corners.forEach((p, i) => assert.ok(Math.hypot(p.x - corners[i].x, p.y - corners[i].y) < 2.5, `corner ${i}: ${JSON.stringify(p)}`));
  }
});

test('a white square, no paper, or paper on a white wall gives no suggestion', () => {
  const square = [{ x: 100, y: 80 }, { x: 170, y: 80 }, { x: 170, y: 150 }, { x: 100, y: 150 }];
  assert.equal(findSheet(scene(square), SHEETS.a4), null);
  assert.equal(findSheet(scene(A4, { paper: 120 }), SHEETS.a4), null);
  assert.equal(findSheet(scene(A4, { wall: 226 }), SHEETS.a4), null);
});

test('corners can be given in any order', () => {
  const want = [{ x: 0, y: 0 }, { x: 5, y: 1 }, { x: 5, y: 8 }, { x: 0, y: 7 }];
  assert.deepEqual(orderCorners([want[2], want[0], want[3], want[1]]), want);
});

// ---------- Measuring ----------
test('her height gives the scale: widths and the measurements round her body come back right', () => {
  const front = shoot('front');
  const r = estimateBody({ front, side: sideOf(), heightCm: 164.5, focal35: 27 }); // hair and shoes make up the rest
  assert.equal(r.ok, true, r.message);
  near(r.lengths.torso.value, 50, 0.02, 'torso');
  near(r.lengths.bumpWidth.value, truth.bumpWidth, 0.04, 'bump width');
  near(r.around.bust.value, truth.bust, 0.04, 'bust');
  near(r.around.bump.value, truth.bump, 0.04, 'bump');
  inside(r.around.bust, truth.bust, 'bust');
  inside(r.around.bump, truth.bump, 'bump');
  assert.equal(r.lengths.height, undefined); // what she typed is not handed back as a finding
  assert.deepEqual(estimateBody({ front, side: sideOf(), heightCm: 164.5, focal35: 27 }).around, r.around); // repeatable
});

test('paper she holds and paper on the wall both give the scale, from near and far', () => {
  for (const D of [210, 260, 340]) {
    const front = shoot('front', { D });
    const side = sideOf({ D });
    const sheets = {
      held: { kind: 'a4', place: 'body', corners: paperAt(front.cam, 0, 112, 14) },
      wall: { kind: 'a4', place: 'wall', gapCm: 10, corners: paperAt(front.cam, 45, 120, -24) },
    };
    for (const [name, sheet] of Object.entries(sheets)) {
      const r = estimateBody({ front, side, sheet, focal35: 27 });
      assert.equal(r.ok, true, r.message);
      near(r.around.bump.value, truth.bump, 0.06, `${name} at ${D}, bump`);
      inside(r.around.bump, truth.bump, `${name} at ${D}, bump`);
      inside(r.around.bust, truth.bust, `${name} at ${D}, bust`);
    }
  }
});

test('not saying how far the wall is behind her gives a torso that is too long', () => {
  const front = shoot('front', { D: 200 });
  const corners = paperAt(front.cam, 45, 120, -43);
  const torso = (gapCm) => estimateBody({ front, sheet: { kind: 'a4', place: 'wall', gapCm, corners }, focal35: 27 }).lengths.torso.value;
  near(torso(30), 50, 0.03, 'with the gap');
  assert.ok(torso(0) > 55, String(torso(0)));
});

test('a camera tilted down is corrected from paper on the wall, and the range still holds', () => {
  const opts = { D: 230, eye: 150, tilt: 12 };
  const front = shoot('front', opts);
  const r = estimateBody({ front, sheet: { kind: 'a4', place: 'wall', gapCm: 0, corners: paperAt(front.cam, 45, 125, -13) }, focal35: 27 });
  assert.equal(r.ok, true, r.message);
  near(r.lengths.torso.value, 50, 0.04, 'torso');
  inside(r.lengths.torso, 50, 'torso');
});

test('an unknown lens widens the range for paper, and hardly matters for height', () => {
  const front = shoot('front');
  const sheet = { kind: 'a4', place: 'body', corners: paperAt(front.cam, 0, 112, 14) };
  const wide = (r) => r.lengths.torso.high - r.lengths.torso.low;
  assert.ok(wide(estimateBody({ front, sheet })) > wide(estimateBody({ front, sheet, focal35: 27 })));
  near(estimateBody({ front, heightCm: 166 }).lengths.torso.value, estimateBody({ front, heightCm: 166, focal35: 50 }).lengths.torso.value, 0.001, 'lens');
});

test('two references that agree narrow the range, and two that do not are refused', () => {
  const front = shoot('front');
  const sheet = { kind: 'a4', place: 'body', corners: paperAt(front.cam, 0, 112, 14) };
  const wide = (r) => r.lengths.torso.high - r.lengths.torso.low;
  const both = estimateBody({ front, sheet, heightCm: 165, focal35: 27 });
  assert.equal(both.references.length, 2);
  assert.ok(Math.abs(both.disagreement) < 0.03, String(both.disagreement));
  assert.ok(wide(both) < wide(estimateBody({ front, sheet, focal35: 27 })));
  const wrong = estimateBody({ front, sheet, heightCm: 190, focal35: 27 });
  assert.equal(wrong.reason, 'disagree');
  assert.match(wrong.message, /about 16[2-8] cm tall/);
});

test('no scale, a cropped photo, wrong corners or loose clothes never produce a made-up number', () => {
  const front = shoot('front');
  assert.equal(estimateBody({ front }).reason, 'scale');
  assert.equal(estimateBody({ front, heightCm: 1.66 }).reason, 'height');
  const cropped = shoot('front', { D: 150 }); // head and feet out of the frame
  assert.equal(headToFeet(cropped.landmarks, cropped.mask), null);
  assert.equal(estimateBody({ front: cropped, heightCm: 166 }).reason, 'feet');
  const [a, b, c, d] = paperAt(front.cam, 0, 112, 14);
  const squashed = [a, b, { ...c, y: c.y - 30 }, { ...d, y: d.y - 30 }];
  assert.equal(estimateBody({ front, sheet: { kind: 'a4', place: 'body', corners: squashed } }).reason, 'corners');
  assert.deepEqual(estimateBody({ front, heightCm: 166 }).around, {}); // depth unknown, so nothing round her body
  const loose = estimateBody({ front, side: sideOf(), heightCm: 166, loose: true });
  assert.deepEqual(loose.around, {});
  assert.equal(loose.lengths.bumpWidth, undefined);
  assert.equal(loose.slices, null);
});

test('a scale that is mostly a guess is refused, and so is an arm in the side outline', () => {
  const front = shoot('front', { D: 230 });
  // Paper far behind her, and the photo does not say which lens: the distance to her cannot be known.
  const far = { kind: 'a4', place: 'wall', gapCm: 120, corners: paperAt(front.cam, 60, 120, -133) };
  assert.equal(estimateBody({ front, sheet: far }).reason, 'unsure');
  const side = sideOf({ D: 230 });
  const elbow = { ...side, rows: side.rows.map((r) => (r.f > 0.2 && r.f < 0.45 ? { ...r, depth: r.depth * 1.9 } : r)) };
  const r = estimateBody({ front, side: elbow, heightCm: 165 });
  assert.equal(r.around.bust, undefined);
  assert.ok(r.around.bump.value > 90);
  assert.equal(r.slices, null);
  assert.match(r.notes.join(' '), /an arm/);
});

test('accuracy against a tape: error, bias and how often the range held', () => {
  const r = accuracyOf([{ value: 100, low: 95, high: 105, actual: 102 }, { value: 90, low: 88, high: 92, actual: 86 }, { value: NaN, low: 1, high: 2, actual: 3 }]);
  assert.deepEqual(r, { n: 2, meanAbsoluteError: 3, bias: 1, worst: 4, coverage: 0.5 });
  assert.equal(accuracyOf([]), null);
});

// ---------- A bug found while building this ----------
test('a stretch allowance that was not given stays not given, however often the profile is cleaned up', () => {
  const chart = { stretchAllowance: { none: 0, some: 2, high: 4 } };
  const twice = normalizeProfile(normalizeProfile({ source: 'user' }));
  assert.equal(twice.stretchAllowanceCm, null);
  assert.equal(effectiveStretch(twice, 'some', chart).cm, 2);
  assert.equal(normalizeProfile({ stretchAllowanceCm: 0 }).stretchAllowanceCm, 0); // a real zero is kept
});
