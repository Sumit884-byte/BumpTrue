// Optional personal growth projections. Uses robust pairwise slopes, not an LLM.
// These are clothing-fit estimates, never medical or fetal-growth predictions.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const roundHalf = (v) => Math.round(v * 2) / 2;

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function medianAbsoluteDeviation(values) {
  const med = median(values);
  return med == null ? null : median(values.map((v) => Math.abs(v - med)));
}

function theilSen(points) {
  const slopes = [];
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const weeks = points[j].week - points[i].week;
      if (weeks > 0) slopes.push((points[j].value - points[i].value) / weeks);
    }
  }
  return slopes.length ? median(slopes) : 0;
}

function fitLine(points) {
  const rate = theilSen(points);
  const intercept = median(points.map((p) => p.value - rate * p.week));
  const residuals = points.map((p) => p.value - (intercept + rate * p.week));
  return { rate, intercept, score: residuals.reduce((sum, r) => sum + Math.abs(r), 0) / residuals.length };
}

// Theil-Sen style estimate with leave-one-out outlier rejection. With at least
// four points, one bad measurement does not get to set the growth rate.
export function personalGrowth(history = [], measure, { minPoints = 4 } = {}) {
  const points = history
    .map((h) => ({ week: Number(h.week), value: Number(h[measure]) }))
    .filter((p) => Number.isFinite(p.week) && Number.isFinite(p.value) && p.value > 0)
    .sort((a, b) => a.week - b.week);
  const unique = points.filter((p, i) => i === 0 || p.week !== points[i - 1].week);
  if (unique.length < minPoints) return null;

  let best = fitLine(unique);
  if (unique.length >= 4) {
    for (let i = 0; i < unique.length; i++) {
      const candidate = fitLine(unique.filter((_, index) => index !== i));
      if (candidate.score < best.score - 1e-9) best = candidate;
    }
  }
  const rate = clamp(best.rate, -0.5, 3);
  const residuals = unique.map((p) => p.value - (best.intercept + best.rate * p.week));
  const residualMad = medianAbsoluteDeviation(residuals) ?? 0;
  const spread = Math.max(1.4826 * residualMad, Math.abs(rate) * 0.15, 0.05);
  const consistency = clamp(1 - spread / Math.max(0.5, Math.abs(rate) + spread), 0, 1);
  return {
    rate,
    low: rate - spread,
    high: rate + spread,
    points: unique.length,
    confidence: clamp(0.25 + unique.length * 0.1 + consistency * 0.25, 0.2, 0.95),
    source: 'personal',
  };
}

export function buildGrowthModel(history, chart, mode = 'high') {
  const selected = ['typical', 'high', 'personal'].includes(mode) ? mode : 'high';
  const rates = {};
  let usedPersonal = false;
  for (const measure of ['bust', 'underBump', 'bump']) {
    const personal = personalGrowth(history || [], measure);
    const chartRates = chart?.growth?.[measure] || { typical: 0, high: 0 };
    if (selected === 'personal' && personal) {
      rates[measure] = personal;
      usedPersonal = true;
    } else {
      const rate = chartRates[selected] ?? chartRates.high ?? 0;
      rates[measure] = {
        rate,
        low: Math.min(chartRates.typical ?? rate, rate),
        high: Math.max(chartRates.high ?? rate, rate),
        source: 'chart',
      };
    }
  }
  const growth = {
    fromWeek: chart?.growth?.fromWeek ?? 12,
    toWeek: chart?.growth?.toWeek ?? 40,
  };
  for (const [measure, r] of Object.entries(rates)) {
    growth[measure] = {
      typical: r.low,
      high: r.high,
      personal: r.rate,
      low: r.low,
      high: r.high,
    };
  }
  return {
    mode: selected,
    source: usedPersonal ? 'personal' : 'chart',
    rates,
    growth,
    points: Math.max(0, ...Object.values(rates).map((r) => r.points || 0)),
  };
}

export function projectPersonal(value, measure, week, targetWeek, model) {
  const entry = model?.rates?.[measure];
  if (value == null || !entry) return null;
  const weeks = Math.max(0, Number(targetWeek) - Number(week));
  const low = value + Math.min(entry.low, entry.high) * weeks;
  const high = value + Math.max(entry.low, entry.high) * weeks;
  return {
    value: roundHalf(value + entry.rate * weeks),
    low: roundHalf(Math.min(low, high)),
    high: roundHalf(Math.max(low, high)),
    source: entry.source,
  };
}

export function describeGrowthModel(model) {
  if (!model) return '';
  if (model.source === 'personal') {
    return `Personal projection from ${model.points} saved measurements. It is a clothing-fit estimate, not a medical prediction.`;
  }
  if (model.mode === 'typical') return 'Projection uses average growth. Real growth varies; this is not a medical prediction.';
  return 'Projection uses faster-than-average growth to be cautious. Real growth varies; this is not a medical prediction.';
}