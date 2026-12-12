// Trimester size planner: pure functions. Nothing here leaves the browser.
import { effectiveStretch } from './fabric.js';
import { buildGrowthModel, projectPersonal, describeGrowthModel } from './personalization.js';

// Which measurements matter for each garment type.
export const GARMENT_TYPES = {
  dress: { label: 'Dress', uses: ['bust', 'bump'] },
  top: { label: 'Top', uses: ['bust', 'bump'] },
  overBump: { label: 'Bottoms, over-bump panel', uses: ['underBump', 'bump'] },
  underBump: { label: 'Bottoms, under-bump waist', uses: ['underBump'] },
};

const MEASURE_LABEL = { bust: 'bust', underBump: 'under-bump', bump: 'bump' };

// Project one measurement from the current week to a later week.
export function project(value, measure, week, targetWeek, growth, rate = 'high') {
  if (value == null || Number.isNaN(value)) return null;
  const from = Math.max(week, growth.fromWeek);
  const to = Math.min(targetWeek, growth.toWeek);
  const weeks = Math.max(0, to - from);
  return value + weeks * growth[measure][rate];
}

function limitFor(size, measure) {
  if (measure === 'bump') return size.bumpMax;
  return size[measure][1];
}

// Smallest size where every relevant measurement fits (with stretch allowance).
export function sizeFor(measures, uses, chart, stretch = 0) {
  const relevant = uses.filter((m) => measures[m] != null && !Number.isNaN(measures[m]));
  if (!relevant.length) return null;
  for (const size of chart.sizes) {
    if (relevant.every((m) => measures[m] <= limitFor(size, m) + stretch)) {
      return { size, limiting: limitingMeasure(measures, relevant, size, stretch) };
    }
  }
  return { size: null, limiting: relevant[0] };
}

function limitingMeasure(measures, relevant, size, stretch) {
  // The measurement with the least room left decides the size.
  let best = relevant[0];
  let bestRoom = Infinity;
  for (const m of relevant) {
    const room = limitFor(size, m) + stretch - measures[m];
    if (room < bestRoom) { bestRoom = room; best = m; }
  }
  return best;
}

export function sizeFromPrePregnancy(pre, chart) {
  if (!pre) return null;
  return chart.sizes.find((s) => s.prePregnancy.includes(String(pre)) || s.label === pre) || null;
}

/**
 * input: { prePregnancy, week, bust, underBump, bump, garment, stretch, targetWeek }
 * Returns a plain-language plan.
 */
export function planSizes(input, chart) {
  const garment = GARMENT_TYPES[input.garment] || GARMENT_TYPES.dress;
  const stretchInfo = effectiveStretch(input.profile, input.stretch, chart);
  const stretch = stretchInfo.cm;
  const growthMode = ['typical', 'high', 'personal'].includes(input.growthRate) ? input.growthRate : 'high';
  const growthModel = input.growthModel || buildGrowthModel(input.history, chart, growthMode);
  const growth = growthMode === 'personal' ? growthModel.growth : chart.growth;
  const rate = growthMode === 'personal' ? 'personal' : growthMode;
  const week = Math.min(42, Math.max(4, Number(input.week) || 20));
  const targetWeek = Math.max(week, Number(input.targetWeek) || 36);
  const now = {
    bust: num(input.bust), underBump: num(input.underBump), bump: num(input.bump),
  };
  const pre = sizeFromPrePregnancy(input.prePregnancy, chart);
  const hasMeasures = garment.uses.some((m) => now[m] != null);

  if (!hasMeasures) {
    return {
      mode: 'prePregnancy',
      now: pre, later: pre, week, targetWeek,
      headline: pre
        ? `Start with ${pre.label}, the size that matches your pre-pregnancy size.`
        : 'Add your measurements or pre-pregnancy size to get a size.',
      details: ['Maternity ranges are cut to grow with you, so most brands advise your pre-pregnancy size. Your measurements give a better answer.'],
    };
  }

  const later = {};
  for (const m of Object.keys(now)) later[m] = project(now[m], m, week, targetWeek, growth, rate);

  const fitNow = sizeFor(now, garment.uses, chart, stretch);
  const fitLater = sizeFor(later, garment.uses, chart, stretch);

  // When does the "now" size stop fitting? Walk forward a week at a time.
  let outgrowWeek = null;
  if (fitNow?.size && fitLater?.size !== fitNow.size) {
    for (let w = week + 1; w <= targetWeek; w++) {
      const proj = {};
      for (const m of Object.keys(now)) proj[m] = project(now[m], m, week, w, growth, rate);
      const f = sizeFor(proj, garment.uses, chart, stretch);
      if (f?.size !== fitNow.size) { outgrowWeek = w; break; }
    }
  }

  const details = [];
  let headline;
  if (!fitNow?.size) {
    headline = 'Your measurements are above this chart. Check the brand\'s extended sizes.';
  } else if (!fitLater?.size) {
    headline = `${fitNow.size.label} fits now. By week ${targetWeek} you may need a size above this chart.`;
  } else if (fitNow.size === fitLater.size) {
    headline = `Buy ${fitNow.size.label}. It should still fit at week ${targetWeek}.`;
  } else {
    headline = `${fitNow.size.label} fits now; ${fitLater.size.label} should still fit at week ${targetWeek}. If you want to buy once, choose ${fitLater.size.label}.`;
    details.push(`${fitNow.size.label} is likely to feel tight from about week ${outgrowWeek}, mainly at the ${MEASURE_LABEL[fitLater.limiting]}.`);
  }
  if (pre && fitNow?.size && Math.abs(chart.sizes.indexOf(pre) - chart.sizes.indexOf(fitNow.size)) >= 2) {
    details.push(`Your measurements point to ${fitNow.size.label}, two or more sizes from your pre-pregnancy ${pre.label}. Double-check the tape measure.`);
  }
  if (stretch) details.push(`Counted ${stretch} cm of give for ${input.stretch === 'high' ? 'very stretchy' : 'stretchy'} fabric (${stretchInfo.source}).`);
  details.push(describeGrowthModel(growthModel));

  const projectionWeeks = Array.isArray(input.projectionWeeks) ? input.projectionWeeks : [30, 34, 36, 40];
  const projections = {};
  for (const w of projectionWeeks) {
    const projected = {};
    for (const m of Object.keys(now)) projected[m] = project(now[m], m, week, w, growth, rate);
    projections[w] = { size: sizeFor(projected, garment.uses, chart, stretch)?.size || null, measurements: projected };
  }
  const lowMeasurements = {};
  const highMeasurements = {};
  for (const m of Object.keys(now)) {
    const range = projectPersonal(now[m], m, week, targetWeek, growthModel);
    if (range) { lowMeasurements[m] = range.low; highMeasurements[m] = range.high; }
  }
  const projectionRange = Object.keys(lowMeasurements).length ? {
    low: sizeFor(lowMeasurements, garment.uses, chart, stretch)?.size || null,
    high: sizeFor(highMeasurements, garment.uses, chart, stretch)?.size || null,
    lowMeasurements,
    highMeasurements,
  } : null;

  return {
    mode: 'measured',
    now: fitNow?.size || null,
    later: fitLater?.size || null,
    outgrowWeek,
    week,
    targetWeek,
    projected: later,
    projections,
    projectionRange,
    growth: { mode: growthMode, source: growthModel.source, model: growthModel },
    stretchSource: stretchInfo.source,
    headline,
    details,
  };
}

export function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}
