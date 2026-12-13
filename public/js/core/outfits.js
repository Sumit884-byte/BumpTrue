// Rule-based outfit suggestions. No model and no LLM: every suggestion lists its reasons, and the
// shopper's own pieces always come before anything she would have to buy.
import { CATEGORIES, canPair, warmthBand } from './taxonomy.js';
import { compatibility } from './colour.js';

const DAY = 86_400_000;

export const DEFAULT_PREFS = { modesty: 'any', comfort: 'any', ethnic: 'any', style: '' };

function suits(item, { occasion, stage, band, prefs }) {
  const cat = CATEGORIES[item.category];
  if (!item.stages.includes(stage)) return false;
  if (occasion && !item.occasions.includes(occasion)) return false;
  if (prefs.ethnic === 'avoid' && cat.ethnic) return false;
  if (prefs.modesty === 'covered' && item.length === 'mini') return false;
  if (band === 'hot' && item.warmth > 2 && cat.slot !== 'outer') return false;
  if (stage === 'nursing' && ['top', 'onePiece'].includes(cat.slot) && !['yes', 'maybe'].includes(item.nursingAccess)) return false;
  return true;
}

function pieceScore(item, ctx) {
  const reasons = [];
  let s = 0;
  if (item.favourite) { s += 0.05; reasons.push(`${item.name} is a favourite.`); }
  if (ctx.prefs.ethnic === 'prefer' && CATEGORIES[item.category].ethnic) { s += 0.08; reasons.push(`${item.name} fits your preference for ethnic wear.`); }
  if (ctx.prefs.comfort === 'high') {
    const p = item.profile || {};
    if (p.stretch === 'high' || p.adjustableWaistband || p.wrap) { s += 0.06; reasons.push(`${item.name} is stretchy or adjustable.`); }
  }
  if (ctx.prefs.modesty === 'covered' && ['midi', 'maxi', 'knee'].includes(item.length)) { s += 0.04; }
  if (item.lastWorn) {
    const idle = (ctx.now - new Date(`${item.lastWorn}T00:00:00Z`).getTime()) / DAY;
    if (idle < 3) { s -= 0.15; reasons.push(`${item.name} was worn recently.`); }
  }
  return { s, reasons };
}

function colourScore(pieces) {
  let total = 0;
  let n = 0;
  const reasons = [];
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      const c = compatibility(pieces[i].colour, pieces[j].colour);
      total += c.score; n++;
      if (c.score >= 0.8 || c.score <= 0.5) reasons.push(c.reason);
    }
  }
  return { score: n ? total / n : 0.8, reasons };
}

/**
 * Suggest outfits. `items` may include pieces with owned:false (products she is considering);
 * these only appear when she does not have enough of her own to fill the occasion.
 */
export function suggestOutfits(items, {
  occasion = 'casual', stage = 'pregnant', tempC = null, band = warmthBand(tempC), prefs = {}, budget = Infinity,
  limit = 5, minOwned = 3, now = new Date(),
} = {}) {
  const p = { ...DEFAULT_PREFS, ...prefs };
  const ctx = { occasion, stage, band, prefs: p, now: new Date(now).getTime() };
  const pool = items.filter((i) => suits(i, ctx));
  const by = (slot) => pool.filter((i) => CATEGORIES[i.category].slot === slot);
  const base = [];
  for (const dress of by('onePiece')) base.push([dress]);
  for (const top of by('top')) for (const bottom of by('bottom')) if (canPair(top.category, bottom.category)) base.push([top, bottom]);

  const outers = by('outer');
  const accessories = by('accessory');
  const combos = [];
  for (const core of base) {
    combos.push(core);
    if (band === 'cool') for (const o of outers) combos.push([...core, o]);
    const formalCore = core.some((c) => CATEGORIES[c.category].formality >= 3);
    if (formalCore || p.ethnic === 'prefer') for (const a of accessories) if (CATEGORIES[core[0].category].ethnic || core.some((c) => CATEGORIES[c.category].ethnic)) combos.push([...core, a]);
  }

  const scored = combos.map((pieces) => {
    const unowned = pieces.filter((x) => x.owned === false);
    const newCost = unowned.reduce((sum, x) => sum + (x.price || 0), 0);
    if (unowned.some((x) => !(x.price > 0)) || newCost > budget) return null;
    const reasons = [`Suits a ${occasion} occasion.`];
    const colour = colourScore(pieces);
    reasons.push(...colour.reasons.slice(0, 1));
    let score = 0.45 + 0.3 * colour.score;
    for (const piece of pieces) { const ps = pieceScore(piece, ctx); score += ps.s; reasons.push(...ps.reasons.slice(0, 1)); }
    score -= 0.25 * unowned.length;
    if (band === 'cool' && pieces.some((x) => CATEGORIES[x.category].slot === 'outer')) { score += 0.05; reasons.push('A warmer layer for the cooler weather.'); }
    if (band === 'hot') reasons.push('Light pieces for the heat.');
    if (stage === 'nursing') reasons.push('Top or dress has nursing access.');
    return { pieces, score: +score.toFixed(3), reasons: [...new Set(reasons)].slice(0, 4), newCost, needsPurchase: unowned.length > 0 };
  }).filter(Boolean);

  const ownedOnly = scored.filter((o) => !o.needsPurchase).sort((a, b) => b.score - a.score);
  const chosen = ownedOnly.length >= Math.min(minOwned, limit)
    ? ownedOnly
    : [...ownedOnly, ...scored.filter((o) => o.needsPurchase).sort((a, b) => b.score - a.score)];

  // Keep the list varied: no single piece in more than two suggestions.
  const used = new Map();
  const out = [];
  for (const o of chosen) {
    if (o.pieces.some((x) => (used.get(x.id) || 0) >= 2)) continue;
    o.pieces.forEach((x) => used.set(x.id, (used.get(x.id) || 0) + 1));
    out.push({ ...o, creditCost: tryOnCredits(o) });
    if (out.length >= limit) break;
  }
  return out;
}

/** An AI render is optional and costs one credit per piece that has a photo. */
export function tryOnCredits(outfit) {
  return outfit.pieces.filter((p) => p.photo).length;
}

export function describeOutfit(outfit) {
  const names = outfit.pieces.map((p) => p.name).join(' + ');
  const cost = outfit.needsPurchase ? ` Needs ${outfit.pieces.filter((p) => p.owned === false).length} new piece(s), ${outfit.newCost} in total.` : ' All from your wardrobe.';
  return `${names}.${cost}`;
}
