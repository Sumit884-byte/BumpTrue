// Week-by-week fit for one size: pure functions built on the size planner.
import { GARMENT_TYPES, project, num } from './sizes.js';
import { effectiveStretch } from './fabric.js';
import { buildGrowthModel } from './personalization.js';

export const LAST_WEEK = 40;

function readInput(input, chart) {
  const uses = (GARMENT_TYPES[input.garment] || GARMENT_TYPES.dress).uses.filter((m) => num(input[m]) != null);
  const growthMode = ['typical', 'high', 'personal'].includes(input.growthRate) ? input.growthRate : 'high';
  const model = input.growthModel || buildGrowthModel(input.history, chart, growthMode);
  return {
    uses,
    week: Math.min(42, Math.max(4, Number(input.week) || 20)),
    give: effectiveStretch(input.profile, input.stretch, chart).cm,
    growth: growthMode === 'personal' ? model.growth : chart.growth,
    rate: growthMode === 'personal' ? 'personal' : growthMode,
  };
}

// Centimetres left before the size gets tight, at the measurement with the least room.
// `fast` assumes the faster growth rate, `typical` the average one.
export function roomAt(input, chart, size, atWeek) {
  const { uses, week, give, growth, rate } = readInput(input, chart);
  if (!uses.length) return null;
  const room = (r) => uses.map((m) => ({
    measure: m,
    cm: (m === 'bump' ? size.bumpMax : size[m][1]) + give - project(num(input[m]), m, week, atWeek, growth, r),
  })).reduce((a, b) => (b.cm < a.cm ? b : a));
  const fast = room(rate);
  const typical = room('typical');
  const loose = uses.some((m) => m !== 'bump' && project(num(input[m]), m, week, atWeek, chart.growth, 'typical') < size[m][0]);
  return { fast: fast.cm, typical: typical.cm, measure: fast.measure, loose };
}

// loose: below the chart's range for this size. maybe: fits at average growth, tight at fast growth.
export function stateAt(input, chart, size, atWeek) {
  const r = roomAt(input, chart, size, atWeek);
  if (!r) return null;
  if (r.typical < 0) return 'tight';
  if (r.fast < 0) return 'maybe';
  return r.loose ? 'loose' : 'fits';
}

// [{ from, to, state }] from this week to the last week, or null without measurements.
export function fitSegments(input, chart, size, toWeek = LAST_WEEK) {
  const { uses, week } = readInput(input, chart);
  if (!uses.length || !size) return null;
  const out = [];
  for (let w = week; w <= Math.max(week, toWeek); w++) {
    const state = stateAt(input, chart, size, w);
    const last = out[out.length - 1];
    if (last?.state === state) last.to = w; else out.push({ from: w, to: w, state });
  }
  return out;
}

// How many weeks the size can be worn, counting this one. `low` is the cautious figure.
export function usableWeeks(input, chart, size, toWeek) {
  const segments = fitSegments(input, chart, size, toWeek);
  if (!segments) return null;
  const weeks = (states) => segments.filter((s) => states.includes(s.state)).reduce((n, s) => n + s.to - s.from + 1, 0);
  return { low: weeks(['fits', 'loose']), high: weeks(['fits', 'loose', 'maybe']) };
}

const STATE_TEXT = { loose: 'roomy', fits: 'fits', maybe: 'may get tight', tight: 'too tight' };
export function describeSegments(segments) {
  return segments.map((s) => `${STATE_TEXT[s.state]} ${s.from === s.to ? `in week ${s.from}` : `weeks ${s.from} to ${s.to}`}`).join(', ');
}
