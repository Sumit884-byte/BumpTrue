// Rack mode: rank several try-ons by shape first, then by how long a size will last. Pure functions.

export const MAX_RACK = 4;

/**
 * Which piece Try it on runs for. Exactly one, so a press never costs more than one credit: the piece
 * she picked last, or the newest one on the rack if she has not picked, or if the pick was removed.
 */
export function tryOnTarget(rack, selected) {
  if (!rack?.length) return null;
  return rack.includes(selected) ? selected : rack[rack.length - 1];
}

/**
 * What pressing Try it on would do. `tried` is the list of pieces already tried on, each { garment, error }.
 * A piece that already has a result is not run again (it would only come back from the cache), and a piece
 * whose try-on failed to finish can be run again.
 * Returns { target, credits, blocked } where `credits` is at most 1 and `blocked` is null, 'empty' or 'already-tried'.
 */
export function tryOnPlan({ rack, selected, tried = [] }) {
  const target = tryOnTarget(rack, selected);
  if (!target) return { target: null, credits: 0, blocked: 'empty' };
  const done = tried.find((t) => t.garment === target);
  if (done && !done.error) return { target, credits: 0, blocked: 'already-tried' };
  return { target, credits: 1, blocked: null };
}

const SHAPE_ORDER = { pass: 0, warn: 1, unverifiable: 2, fail: 3, error: 4 };
const FIDELITY_ORDER = { pass: 0, warn: 1, unverifiable: 2, fail: 3 };
const fidelityRank = (item) => (item.fidelity ? (FIDELITY_ORDER[item.fidelity.verdict] ?? 2) : 0);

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

export const PRIORITIES = {
  lasts: 'Lasts longest',
  perWear: 'Lowest cost per wear',
  price: 'Lowest price',
};

const bigger = (a, b) => b - a;
const cheaper = (a, b) => (a ?? Infinity) === (b ?? Infinity) ? 0 : (a ?? Infinity) - (b ?? Infinity);

/**
 * items: [{ verdict: 'pass'|'warn'|'fail'|'error', checks, plan, price, perWear }]
 * Returns new objects with `fit`, best first. `best` marks the top item only if it kept her shape
 * and some size fits her. Shape always outranks fit and cost: neither a long-lasting size nor a
 * low price can make up for a misleading picture.
 */
export function rankRack(items, priority = 'lasts') {
  const ranked = items.map((item) => ({ ...item, fit: fitOutlook(item.plan) }));
  const noSize = (x) => (x.fit.level === 'none' ? 1 : 0);
  ranked.sort((a, b) => SHAPE_ORDER[a.verdict] - SHAPE_ORDER[b.verdict]
    || fidelityRank(a) - fidelityRank(b)
    || noSize(a) - noSize(b)
    || (priority === 'perWear' ? cheaper(a.perWear, b.perWear) : 0)
    || (priority === 'price' ? cheaper(a.price, b.price) : 0)
    || bigger(a.fit.score, b.fit.score)
    || bigger(a.plan?.outgrowWeek ?? 0, b.plan?.outgrowWeek ?? 0)
    || worstNarrowing(a.checks) - worstNarrowing(b.checks));
  return ranked.map((item, i) => ({
    ...item, rank: i + 1,
    best: i === 0 && item.verdict === 'pass' && item.fidelity?.verdict !== 'fail' && !noSize(item) && items.length > 1,
  }));
}

// One sentence on why the top piece won, naming only what really separated it from the others.
export function explainBest(ranked, priority = 'lasts') {
  const [top, ...others] = ranked;
  if (!top?.best) return null;
  const rivals = others.filter((x) => x.verdict === 'pass' && x.fit.level !== 'none');
  if (!rivals.length) return 'It is the only piece that kept your shape and comes in a size that fits.';
  const beats = (key) => top[key] != null && rivals.every((r) => r[key] == null || top[key] < r[key]);
  if (priority === 'perWear' && beats('perWear')) return 'It kept your shape and costs the least per wear.';
  if (priority === 'price' && beats('price')) return 'It kept your shape and has the lowest price.';
  if (top.fidelity?.verdict === 'pass' && rivals.some((r) => r.fidelity && r.fidelity.verdict !== 'pass')) {
    return 'It kept your shape, and its colours and details match the product photo best.';
  }
  if (rivals.every((r) => top.fit.score > r.fit.score)) return 'It kept your shape, and its size lasts the longest.';
  return 'It kept your shape. The other pieces that did are close behind, so style can decide.';
}
