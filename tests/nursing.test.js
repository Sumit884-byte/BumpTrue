import test from 'node:test';
import assert from 'node:assert/strict';
import { detectNursingFeatures, postpartumCompatibility, suggestStages, reuseAdvice } from '../public/js/core/nursing.js';

test('nursing features come from product text only, and are never marked verified', () => {
  const a = detectNursingFeatures('Maternity & nursing dress with hidden feeding zips and a double layer top');
  assert.equal(a.access, 'yes');
  assert.deepEqual(a.features.map((f) => f.key).sort(), ['panel', 'zip']);
  assert.equal(a.verified, false);
  assert.equal(a.source, 'product text');
  const b = detectNursingFeatures('Cotton shirt dress with front button placket');
  assert.equal(b.access, 'maybe');
  assert.match(b.note, /does not say it is made for nursing/);
  const c = detectNursingFeatures('Wrap kurti in soft cotton');
  assert.equal(c.access, 'maybe');
  const d = detectNursingFeatures('Plain t-shirt');
  assert.equal(d.access, 'unknown');
  assert.deepEqual(d.features, []);
  assert.equal(detectNursingFeatures(null).access, 'unknown');
  assert.equal(detectNursingFeatures('Breastfeeding friendly kurti').access, 'yes');
});

test('postpartum compatibility uses adjustability and her own size list, and assumes nothing', () => {
  const adjustable = { name: 'Wrap dress', size: 'M', profile: { source: 'user', wrap: true, adjustableWaistband: true } };
  assert.equal(postpartumCompatibility(adjustable).level, 'likely');
  assert.equal(postpartumCompatibility(adjustable, { postpartumSizes: ['M', 'L'] }).sizeFit, 'in your range');
  assert.equal(postpartumCompatibility(adjustable, { postpartumSizes: ['M', 'L'] }).level, 'likely');
  assert.equal(postpartumCompatibility(adjustable, { postpartumSizes: ['XL'] }).level, 'unknown');
  assert.equal(postpartumCompatibility(adjustable, { postpartumSizes: ['XL'] }).sizeFit, 'outside your range');
  const one = { name: 'Stretch tee', profile: { source: 'user', stretch: 'high' } };
  assert.equal(postpartumCompatibility(one).level, 'possible');
  const unknown = { name: 'Dress', profile: { source: 'image-estimate', wrap: true } }; // a guess from a photo does not count
  assert.equal(postpartumCompatibility(unknown).level, 'unknown');
  assert.match(postpartumCompatibility(unknown).note, /no assumption about your body/);
  assert.equal(postpartumCompatibility({ name: 'Drawstring trousers' }).signals[0], 'elastic or tie waist');
  assert.match(postpartumCompatibility(adjustable).note, /no assumption about your body/);
});

test('stage suggestions are offered, not applied, and reuse advice is plain', () => {
  const wrap = { name: 'Wrap', size: 'M', stages: ['pregnant'], nursingAccess: 'yes', profile: { source: 'user', wrap: true, adjustableWaistband: true } };
  const s = suggestStages(wrap);
  assert.deepEqual(s.stages, ['pregnant']);
  assert.deepEqual(s.suggested, ['nursing', 'postpartum']);
  assert.match(reuseAdvice(wrap), /long-term piece/);
  assert.match(reuseAdvice({ name: 'x', stages: ['pregnant'], nursingAccess: 'unknown' }), /Made for pregnancy/);
  assert.match(reuseAdvice({ name: 'x', stages: ['pregnant'], nursingAccess: 'yes' }), /Useful while nursing/);
  assert.equal(reuseAdvice({ name: 'x', stages: ['pregnant', 'postpartum'], nursingAccess: 'no' }), '');
});
