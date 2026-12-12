import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { personalGrowth, buildGrowthModel, projectPersonal, describeGrowthModel } from '../public/js/core/personalization.js';
import { planSizes } from '../public/js/core/sizes.js';

const chart = JSON.parse(readFileSync(new URL('../public/data/size-chart.json', import.meta.url)));
const history = [
  { week: 10, bust: 80, underBump: 84, bump: 90 },
  { week: 14, bust: 82, underBump: 86, bump: 94 },
  { week: 18, bust: 84, underBump: 88, bump: 98 },
  { week: 22, bust: 86, underBump: 90, bump: 102 },
];

test('personal growth uses robust slopes and rejects one bad measurement', () => {
  const growth = personalGrowth(history, 'bust');
  assert.ok(growth);
  assert.equal(growth.rate, 0.5);
  const withOutlier = personalGrowth([...history.slice(0, 3), { week: 22, bust: 140 }], 'bust');
  assert.ok(withOutlier.rate < 1, JSON.stringify(withOutlier));
  assert.ok(withOutlier.low <= withOutlier.rate && withOutlier.high >= withOutlier.rate);
  assert.equal(personalGrowth(history.slice(0, 3), 'bust'), null);
});

test('projection ranges are ordered and sourced', () => {
  const model = buildGrowthModel(history, chart, 'personal');
  assert.equal(model.source, 'personal');
  const p = projectPersonal(90, 'bump', 20, 30, model);
  assert.ok(p.low <= p.value && p.value <= p.high);
  assert.equal(p.source, 'personal');
  assert.match(describeGrowthModel(model), /not a medical prediction/);
  const chartModel = buildGrowthModel([], chart, 'typical');
  assert.equal(chartModel.source, 'chart');
});

test('planner uses the selected growth scenario and exposes week projections', () => {
  const base = { week: 20, bust: 90, underBump: 94, bump: 96, garment: 'dress', stretch: 'none', targetWeek: 40 };
  const high = planSizes({ ...base, growthRate: 'high' }, chart);
  const typical = planSizes({ ...base, growthRate: 'typical' }, chart);
  assert.ok(high.later);
  assert.ok(typical.later);
  assert.deepEqual(Object.keys(high.projections), ['30', '34', '36', '40']);
  assert.ok(high.projectionRange);
  assert.ok(high.projected.bump >= typical.projected.bump);
  assert.match(high.details.join(' '), /not a medical prediction/);
});