// Capsule wardrobe: which few pieces to buy to fill the gaps, within a budget, and what she
// will need at later stages. Exact search for short lists, a stated approximation for long ones.
import { CATEGORIES, DEFAULT_NEEDS, STAGES } from './taxonomy.js';
import { gapAnalysis, findSimilar } from './wardrobe.js';
import { isNeutral } from './colour.js';
import { postpartumCompatibility } from './nursing.js';

export const EXACT_LIMIT = 16;

function candidateValue(c, ctx) {
  const reasons = [];
  let v = 1;
  const extraStages = c.stages.filter((s) => s !== ctx.stage).length;
  if (extraStages) { v += 0.4 * extraStages; reasons.push(`works for ${c.stages.length} stages`); }
  if (c.nursingAccess === 'yes') { v += 0.3; reasons.push('has nursing access'); }
  if (postpartumCompatibility(c, { postpartumSizes: ctx.postpartumSizes }).level === 'likely') { v += 0.3; reasons.push('likely to adjust after birth'); }
  if (c.colour && isNeutral(c.colour.name)) { v += 0.2; reasons.push('neutral colour pairs with more'); }
  v += Math.min(0.3, (c.occasions.length - 1) * 0.05);
  const same = findSimilar(c, ctx.owned);
  if (same.length) { v -= 1; reasons.push(`similar to ${same[0].item.name}, which you own`); }
  // A near-copy of something she owns is only worth considering if it adds a stage or nursing access.
  const addsSomethingNew = extraStages > 0 || c.nursingAccess === 'yes';
  return { value: +v.toFixed(2), reasons, duplicate: same.length > 0 && !addsSomethingNew };
}

// Total value of a set: in each slot only as many pieces as are missing count, best first.
function setValue(picks, missing) {
  const bySlot = new Map();
  for (const p of picks) {
    const slot = CATEGORIES[p.category].slot;
    bySlot.set(slot, [...(bySlot.get(slot) || []), p.value]);
  }
  let total = 0;
  for (const [slot, values] of bySlot) total += values.sort((a, b) => b - a).slice(0, missing[slot] || 0).reduce((s, v) => s + v, 0);
  return total;
}

/**
 * owned: wardrobe items. candidates: products she is considering (each with price, category, stages...).
 * Returns the picks that cover the most missing slots for the most value within the budget.
 */
export function planCapsule({
  owned, candidates, stage = 'pregnant', needs = DEFAULT_NEEDS[stage], budget = Infinity, band = 'mild', postpartumSizes = [],
}) {
  const gaps = gapAnalysis(owned, { stage, needs, band });
  const missing = Object.fromEntries(gaps.map((g) => [g.slot, g.missing]));
  const ctx = { stage, owned, postpartumSizes };
  const rejected = [];
  const pool = [];
  for (const c of candidates) {
    const slot = CATEGORIES[c.category].slot;
    const reason = !(c.price > 0) ? 'it has no price'
      : !c.stages.includes(stage) ? `it is not marked for the ${stage} stage`
        : !(missing[slot] > 0) ? 'you already have enough in that slot'
          : c.price > budget ? 'it costs more than your budget' : null;
    if (reason) { rejected.push({ item: c, reason }); continue; }
    const v = candidateValue(c, ctx);
    if (v.duplicate) { rejected.push({ item: c, reason: v.reasons.find((r) => r.startsWith('similar')) || 'it duplicates something you own' }); continue; }
    pool.push({ ...c, value: v.value, why: v.reasons });
  }

  let best = { picks: [], total: 0, value: 0 };
  let exact = true;
  if (pool.length <= EXACT_LIMIT) {
    for (let bits = 1; bits < 1 << pool.length; bits++) {
      const picks = pool.filter((_, n) => bits & (1 << n));
      const total = picks.reduce((s, p) => s + p.price, 0);
      if (total > budget + 1e-9) continue;
      const value = setValue(picks, missing);
      // The same value for less money is better, and so is fewer pieces for the same value.
      if (value > best.value + 1e-9 || (Math.abs(value - best.value) <= 1e-9 && (total < best.total - 1e-9
        || (Math.abs(total - best.total) <= 1e-9 && picks.length < best.picks.length)))) best = { picks, total, value };
    }
  } else {
    exact = false;
    let spent = 0;
    const remaining = { ...missing };
    for (const p of [...pool].sort((a, b) => b.value / b.price - a.value / a.price)) {
      const slot = CATEGORIES[p.category].slot;
      if (remaining[slot] > 0 && spent + p.price <= budget) { best.picks.push(p); spent += p.price; remaining[slot]--; }
    }
    best = { picks: best.picks, total: spent, value: setValue(best.picks, missing) };
  }
  for (const p of pool) if (!best.picks.includes(p)) rejected.push({ item: p, reason: 'other pieces give more for the money or fill the same gap' });

  const filled = { ...missing };
  for (const p of best.picks) filled[CATEGORIES[p.category].slot] = Math.max(0, (filled[CATEGORIES[p.category].slot] || 0) - 1);
  return {
    gaps, picks: best.picks, total: best.total, value: +best.value.toFixed(2), exact, rejected,
    stillMissing: Object.entries(filled).filter(([, n]) => n > 0).map(([slot, n]) => ({ slot, missing: n })),
    note: exact ? 'Best set found by checking every combination.' : 'More than 16 candidates, so this is a close approximation, not a guaranteed best.',
  };
}

/** What the wardrobe lacks for each later stage, so she can plan ahead. */
export function futureRequirements(items, { from = 'pregnant', needs = DEFAULT_NEEDS } = {}) {
  const later = STAGES.slice(STAGES.indexOf(from) + 1);
  return later.map((stage) => {
    const gaps = gapAnalysis(items, { stage, needs: needs[stage] });
    return { stage, gaps, missing: gaps.reduce((s, g) => s + g.missing, 0) };
  });
}

/** The same check for hot, mild and cool weather, to plan for the season ahead. */
export function seasonalPlan(items, { stage = 'pregnant', needs = DEFAULT_NEEDS[stage] } = {}) {
  return ['hot', 'mild', 'cool'].map((band) => {
    const gaps = gapAnalysis(items, { stage, needs, band });
    return { band, gaps, missing: gaps.reduce((s, g) => s + g.missing, 0) };
  });
}
