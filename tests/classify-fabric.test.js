import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyGarment, classifyStretch } from '../public/js/core/classify.js';
import { normalizeProfile, effectiveStretch, analyzeFabric } from '../public/js/core/fabric.js';
import { readFileSync } from 'node:fs';

const chart = JSON.parse(readFileSync(new URL('../public/data/size-chart.json', import.meta.url)));
const shape = (o) => ({ areaRatio: 0.25, aspectRatio: 1.5, bottomSplit: 0, topWidth: 0.4, midWidth: 0.5, bottomWidth: 0.65, ...o });

test('local classifier distinguishes silhouette categories and stays uncertain', () => {
  assert.equal(classifyGarment({ shape: shape({}) }).type, 'dress');
  assert.equal(classifyGarment({ shape: shape({ aspectRatio: 0.85, bottomWidth: 0.4 }) }).type, 'top');
  const bottoms = classifyGarment({ shape: shape({ bottomSplit: 0.6 }) });
  assert.equal(bottoms.type, 'underBump');
  assert.ok(bottoms.confidence < 0.7);
  assert.equal(classifyGarment({ shape: null }).type, null);
  assert.equal(classifyStretch().stretch, null);
});

test('effective stretch uses one source and never double-counts', () => {
  assert.equal(effectiveStretch({ stretch: 'high' }, 'none', chart).cm, 4);
  assert.equal(effectiveStretch({ stretch: 'high', stretchAllowanceCm: 2 }, 'high', chart).cm, 2);
  assert.equal(effectiveStretch(null, 'some', chart).cm, 2);
});

test('fabric intelligence only states what the source supports', () => {
  const unknown = analyzeFabric(undefined);
  assert.equal(unknown.known, false);
  assert.equal(unknown.fitPressure, null);
  assert.equal(unknown.breathability, 'unknown');

  const imageGuess = analyzeFabric(normalizeProfile({ source: 'image-estimate', stretch: 'high' }));
  assert.equal(imageGuess.known, false);
  assert.equal(imageGuess.elasticity, 'unknown');

  const user = analyzeFabric({
    source: 'user', verified: true, stretch: 'high', nursingAccess: 'panel',
    adjustableWaistband: true, fabricWeight: 'light',
  }, { roomCm: 1, stage: 'nursing' });
  assert.equal(user.known, true);
  assert.equal(user.elasticity, 'high');
  assert.equal(user.fitPressure, 'medium');
  assert.equal(user.nursingAccess, 'panel');
  assert.equal(user.postpartum, 'adaptable');
});

import { fabricLabel } from '../public/js/core/fabric.js';
import { classificationLabel } from '../public/js/core/classify.js';

test('composition, length and nursing notes come only from supplied details', () => {
  const elastane = analyzeFabric({ source: 'product', composition: '92% cotton, 8% elastane' });
  assert.equal(elastane.elasticity, 'high');
  const low = analyzeFabric({ source: 'product', composition: '100% cotton', stretch: 'low' });
  assert.equal(low.elasticity, 'low');
  const mid = analyzeFabric({ source: 'product', composition: 'Elastane 4%, viscose 96%' });
  assert.equal(mid.elasticity, 'medium');

  const mini = analyzeFabric({ source: 'user', length: 'mini', maternityPanel: true }, { garmentType: 'underBump', roomCm: -1 });
  assert.ok(mini.notes.some((n) => /hem can ride up/.test(n)));
  assert.ok(mini.notes.some((n) => /under-bump/.test(n)));
  assert.equal(mini.fitPressure, 'high');
  assert.equal(analyzeFabric({ source: 'user', stretch: 'low' }, { roomCm: 5 }).fitPressure, 'low');

  const nursing = analyzeFabric({ source: 'user', stretch: 'low' }, { stage: 'nursing' });
  assert.ok(nursing.notes.some((n) => /Nursing access is not documented/.test(n)));
  const light = analyzeFabric({ source: 'user', fabricWeight: 'light' });
  assert.equal(light.breathability, 'medium');
  const stated = analyzeFabric({ source: 'user', breathability: 'high' });
  assert.equal(stated.breathability, 'high');
});

test('labels never overstate what is known', () => {
  assert.equal(fabricLabel(analyzeFabric(undefined)), 'Fabric not verified');
  const details = analyzeFabric({ source: 'user', stretch: 'high', nursingAccess: 'wrap' }, { roomCm: 1 });
  assert.match(fabricLabel(details), /high stretch.*medium estimated fit pressure.*nursing: wrap/);
  assert.equal(fabricLabel({ known: true, elasticity: 'unknown', fitPressure: null, nursingAccess: 'unknown' }), 'Fabric details supplied');
  assert.match(classificationLabel({ type: 'dress', confidence: 0.7 }), /dress \(70% confidence, local estimate\)/);
  assert.equal(classificationLabel(null), 'Type not detected');
});

test('invalid profile input is normalised, not trusted', () => {
  const p = normalizeProfile({
    source: 'nope', stretch: 'huge', length: 'long', fabricWeight: 'x', nursingAccess: 'y',
    stretchAllowanceCm: -3, composition: 'a'.repeat(500), season: ['summer', 5], adjustableWaistband: 'yes',
  });
  assert.equal(p.source, 'unknown');
  assert.equal(p.stretch, 'unknown');
  assert.equal(p.length, 'unknown');
  assert.equal(p.stretchAllowanceCm, null);
  assert.equal(p.composition.length, 160);
  assert.deepEqual(p.season, ['summer']);
  assert.equal(p.adjustableWaistband, null);
});