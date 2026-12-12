// Rack mode: rank several try-ons by shape first, then by how long a size will last. Pure functions.

export const MAX_RACK = 4;

const SHAPE_ORDER = { pass: 0, warn: 1, fail: 2, error: 3 };

// How long one purchase lasts, from a size plan (see sizes.js).
export function fitOutlook(plan) {
  if (!plan || plan.mode !== 'measured') {
    return { level: 'unknown', score: 0, text: 'Add your measurements in step 4 to see if it will still fit later.' };
  }
  const { now, later, targetWeek, outgrowWeek } = plan;
  if (!now) return { level: 'none', score: 0, text: 'No size on this chart fits you now.' };
  if (later && later === now) {
    return { level: 'lasts', score: 3, text: `Buy ${now.label}: fits now and at week ${targetWeek}.` };
  }
  if (later) {
    return { level: 'sizeUp', score: 2, text: `Buy ${later.label} to last to week ${targetWeek}. ${now.label} fits now but gets tight from about week ${outgrowWeek}.` };
  }
  return { level: 'outgrown', score: 1, text: `${now.label} fits now, but no size on this chart lasts to week ${targetWeek}. Tight from about week ${outgrowWeek}.` };
}

// The largest narrowing the shape check measured, 0 when nothing got narrower.
export function worstNarrowing(checks = []) {
  return Math.max(0, ...checks.filter((c) => c.key !== 'height' && c.change != null).map((c) => -c.change));
}

/**
 * items: [{ verdict: 'pass'|'warn'|'fail'|'error', checks, plan }]
 * Returns new objects with `fit`, best first. `best` marks the top item only if it kept her shape.
 * Shape always outranks fit: a long-lasting size can't make up for a misleading picture.
 */
export function rankRack(items) {
  const ranked = items.map((item) => ({ ...item, fit: fitOutlook(item.plan) }));
  ranked.sort((a, b) => SHAPE_ORDER[a.verdict] - SHAPE_ORDER[b.verdict]
    || b.fit.score - a.fit.score
    || (b.plan?.outgrowWeek ?? 0) - (a.plan?.outgrowWeek ?? 0)
    || worstNarrowing(a.checks) - worstNarrowing(b.checks));
  return ranked.map((item, i) => ({ ...item, rank: i + 1, best: i === 0 && item.verdict === 'pass' && items.length > 1 }));
}
