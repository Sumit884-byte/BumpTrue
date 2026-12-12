import test from 'node:test';
import assert from 'node:assert/strict';
import { LM } from '../public/js/core/shape.js';
import { sidePhotoChecks, sideOrientation, sideProfileOf, compareSideProfiles, sideSummary } from '../public/js/core/profile.js';

function sidePose({ shoulderWidth = 10, noseX = 230 } = {}) {
  const lm = Array.from({ length: 33 }, () => ({ x: 200, y: 200, visibility: 0 }));
  const set = (i, x, y, visibility = 1) => { lm[i] = { x, y, visibility }; };
  set(LM.NOSE, noseX, 60);
  set(LM.L_SHOULDER, 200 + shoulderWidth / 2, 100);
  set(LM.R_SHOULDER, 200 - shoulderWidth / 2, 100);
  set(LM.L_HIP, 205, 300);
  set(LM.R_HIP, 195, 300);
  set(LM.L_KNEE, 205, 420, 0.9);
  set(LM.R_KNEE, 195, 420, 0.9);
  set(LM.L_ANKLE, 205, 560, 0.9);
  set(LM.R_ANKLE, 195, 560, 0.9);
  return lm;
}

function sideAnalysis({ bumpX = 150, chestX = 100 } = {}) {
  const width = 400;
  const height = 500;
  const data = new Float32Array(width * height);
  for (let y = 100; y <= 340; y++) {
    const f = (y - 100) / 200;
    const front = f >= 0.45 && f <= 0.95 ? bumpX : f >= 0.1 && f <= 0.35 ? chestX : 110;
    for (let x = 50; x <= front; x++) data[y * width + x] = 1;
  }
  return {
    landmarks: sidePose(),
    mask: { width, height, data },
  };
}

test('side photo check accepts a side pose and rejects a front pose', () => {
  const stats = { width: 1000, height: 1500, luma: 130, sharpness: 120 };
  const side = sidePhotoChecks([sidePose()], stats);
  assert.equal(side.ok, true, JSON.stringify(side.checks));
  assert.equal(sideOrientation(sidePose()).side, true);
  const front = sidePhotoChecks([sidePose({ shoulderWidth: 140, noseX: 200 })], stats);
  assert.equal(front.ok, false);
  assert.equal(front.checks.find((c) => c.id === 'side').ok, false);
});

test('side profile measures relative bump protrusion and compares side results', () => {
  const { landmarks, mask } = sideAnalysis();
  const profile = sideProfileOf(landmarks, mask);
  assert.ok(profile);
  assert.ok(profile.bumpProtrusion > 0.2, JSON.stringify(profile));
  assert.ok(profile.confidence > 0.7);
  assert.match(sideSummary(profile), /relative measure, not centimetres/);

  const same = compareSideProfiles(profile, sideProfileOf(landmarks, sideAnalysis().mask));
  assert.equal(same.verdict, 'pass');
  const flat = sideProfileOf(landmarks, sideAnalysis({ bumpX: 105 }).mask);
  const changed = compareSideProfiles(profile, flat);
  assert.equal(changed.verdict, 'fail');
  assert.ok(changed.checks.some((c) => c.key === 'protrusion' && c.status === 'fail'));
  assert.equal(compareSideProfiles(profile, null).verdict, 'unverifiable');
});