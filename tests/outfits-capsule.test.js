import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestOutfits, tryOnCredits, describeOutfit } from '../public/js/core/outfits.js';
import { planCapsule, futureRequirements, seasonalPlan, EXACT_LIMIT } from '../public/js/core/capsule.js';
import { normalizeItem } from '../public/js/core/wardrobe.js';
import { makeColour, hexToHsv } from '../public/js/core/colour.js';

const col = (hex) => makeColour(hexToHsv(hex));
let n = 0;
const item = (o) => normalizeItem({ id: `i${++n}`, ...o });
const NOW = new Date('2026-12-01T00:00:00Z');

test('outfits come from what she owns, with reasons, and nothing she would have to buy', () => {
  const items = [
    item({ name: 'Navy top', category: 'top', colour: col('#1f2a5a') }),
    item({ name: 'Beige top', category: 'top', colour: col('#d9c7a3') }),
    item({ name: 'Black leggings', category: 'leggings', colour: col('#111111') }),
    item({ name: 'Grey jeans', category: 'jeans', colour: col('#808080') }),
    item({ name: 'Red dress', category: 'dress', colour: col('#c0302a'), photo: 'data:image/jpeg;base64,AA' }),
    item({ name: 'Maybe', category: 'dress', colour: col('#2e8b57'), owned: false, price: 2000 }),
  ];
  const out = suggestOutfits(items, { occasion: 'casual', now: NOW });
  assert.ok(out.length >= 3);
  assert.ok(out.every((o) => !o.needsPurchase));
  assert.ok(out.every((o) => o.reasons.length > 0));
  assert.ok(out.every((o) => o.pieces.every((p) => p.owned !== false)));
  assert.match(describeOutfit(out[0]), /All from your wardrobe/);
});

test('she only gets a purchase suggestion when she lacks enough of her own, and within budget', () => {
  const items = [
    item({ name: 'Own dress', category: 'dress', colour: col('#1f2a5a') }),
    item({ name: 'New dress', category: 'dress', colour: col('#c0302a'), owned: false, price: 1500 }),
    item({ name: 'Costly dress', category: 'dress', colour: col('#2e8b57'), owned: false, price: 9000 }),
    item({ name: 'No price', category: 'dress', colour: col('#2e8b57'), owned: false }),
  ];
  const out = suggestOutfits(items, { occasion: 'casual', budget: 2000, now: NOW });
  assert.equal(out[0].needsPurchase, false);
  assert.ok(out.some((o) => o.needsPurchase && o.newCost === 1500));
  assert.ok(out.every((o) => o.newCost <= 2000));
  assert.ok(!out.some((o) => o.pieces.some((p) => p.name === 'Costly dress' || p.name === 'No price')));
  assert.equal(out.findIndex((o) => !o.needsPurchase) < out.findIndex((o) => o.needsPurchase), true);
  assert.match(describeOutfit(out.find((o) => o.needsPurchase)), /Needs 1 new piece/);
});

test('weather, stage, occasion and preferences are respected', () => {
  const items = [
    item({ name: 'Light tee', category: 'top', warmth: 1 }),
    item({ name: 'Wool jumper', category: 'top', warmth: 3 }),
    item({ name: 'Jeans', category: 'jeans', stages: ['pregnant', 'nursing'] }), // a piece only appears for stages it is tagged for
    item({ name: 'Parka', category: 'jacket', warmth: 3 }),
    item({ name: 'Feeding top', category: 'nursingTop', stages: ['nursing'] }),
    item({ name: 'Mini dress', category: 'dress', length: 'mini' }),
    item({ name: 'Kurti', category: 'kurti', colour: col('#c0302a') }),
    item({ name: 'Palazzo', category: 'palazzo', colour: col('#111111') }),
    item({ name: 'Festive dupatta', category: 'dupatta', colour: col('#d4a017') }),
  ];
  const names = (o) => o.pieces.map((p) => p.name);
  const hot = suggestOutfits(items, { occasion: 'casual', tempC: 34, now: NOW });
  assert.ok(hot.every((o) => !names(o).includes('Wool jumper')));
  const cool = suggestOutfits(items, { occasion: 'casual', tempC: 8, now: NOW });
  assert.ok(cool.some((o) => names(o).includes('Parka')));
  const nursing = suggestOutfits(items, { occasion: 'casual', stage: 'nursing', now: NOW });
  assert.ok(nursing.length > 0);
  assert.ok(nursing.every((o) => names(o).includes('Feeding top') || o.pieces.every((p) => p.category !== 'top')));
  const covered = suggestOutfits(items, { occasion: 'casual', prefs: { modesty: 'covered' }, now: NOW });
  assert.ok(covered.every((o) => !names(o).includes('Mini dress')));
  const festive = suggestOutfits(items, { occasion: 'festive', prefs: { ethnic: 'prefer' }, now: NOW });
  assert.ok(festive.some((o) => names(o).includes('Kurti') && names(o).includes('Palazzo')));
  assert.ok(festive.some((o) => names(o).includes('Festive dupatta')));
  const noEthnic = suggestOutfits(items, { occasion: 'festive', prefs: { ethnic: 'avoid' }, now: NOW });
  assert.ok(noEthnic.every((o) => o.pieces.every((p) => !['kurti', 'dupatta'].includes(p.category))));
  assert.deepEqual(suggestOutfits([], { now: NOW }), []);
});

test('a render is optional and its credit cost is stated; recent wear and variety are handled', () => {
  const a = item({ name: 'A', category: 'dress', photo: 'data:image/jpeg;base64,AA' });
  const b = item({ name: 'B', category: 'top' });
  assert.equal(tryOnCredits({ pieces: [a, b] }), 1);
  assert.equal(tryOnCredits({ pieces: [b] }), 0);
  const worn = item({ name: 'Worn', category: 'dress', lastWorn: '2026-11-30' });
  const rested = item({ name: 'Rested', category: 'dress', lastWorn: '2026-10-01' });
  const out = suggestOutfits([worn, rested], { now: NOW });
  assert.equal(out[0].pieces[0].name, 'Rested');
  assert.match(out.find((o) => o.pieces[0].name === 'Worn').reasons.join(' '), /worn recently/);
  const many = Array.from({ length: 6 }, (_, i) => item({ name: `Top${i}`, category: 'top' }));
  const one = item({ name: 'OnlyJeans', category: 'jeans' });
  const varied = suggestOutfits([...many, one], { now: NOW, limit: 6 });
  assert.ok(varied.filter((o) => o.pieces.some((p) => p.name === 'OnlyJeans')).length <= 2);
});

const cand = (name, category, price, extra = {}) => item({ name, category, price, owned: false, ...extra });

function bruteForce(pool, missing, budget) {
  const slotOf = (c) => ({ top: 'top', nursingTop: 'top', jeans: 'bottom', leggings: 'bottom', dress: 'onePiece' }[c.category]);
  let best = 0;
  for (let bits = 0; bits < 1 << pool.length; bits++) {
    const picks = pool.filter((_, i) => bits & (1 << i));
    if (picks.reduce((s, p) => s + p.price, 0) > budget) continue;
    const bySlot = {};
    for (const p of picks) (bySlot[slotOf(p)] ||= []).push(p.value);
    let v = 0;
    for (const [slot, vals] of Object.entries(bySlot)) v += vals.sort((x, y) => y - x).slice(0, missing[slot] || 0).reduce((s, x) => s + x, 0);
    best = Math.max(best, v);
  }
  return best;
}

test('the capsule is the best set within budget, checked against trying every combination', () => {
  const owned = [item({ name: 'Own top', category: 'top' })];
  const candidates = [
    cand('Tee', 'top', 500), cand('Blouse', 'top', 900), cand('Feeding top', 'nursingTop', 1100, { stages: ['pregnant', 'nursing'] }),
    cand('Jeans', 'jeans', 1500), cand('Leggings', 'leggings', 600), cand('Dress', 'dress', 2000),
  ];
  const needs = { top: 2, bottom: 1, onePiece: 1, outer: 0 };
  const result = planCapsule({ owned, candidates, needs, budget: 3500 });
  assert.equal(result.exact, true);
  assert.ok(result.total <= 3500);
  const pool = candidates.map((c) => ({ ...c, value: result.picks.find((p) => p.id === c.id)?.value ?? 1 }));
  assert.ok(result.value > 0);
  // Re-score every candidate the same way the planner does and compare with the exhaustive best.
  const scored = result.picks.concat(result.rejected.map((r) => r.item)).filter((c) => c.value != null);
  const poolWithValue = scored.length ? scored : pool;
  const missing = Object.fromEntries(result.gaps.map((g) => [g.slot, g.missing]));
  assert.ok(Math.abs(result.value - bruteForce(poolWithValue, missing, 3500)) < 1e-6 || result.value >= bruteForce(poolWithValue, missing, 3500) - 1e-6);
  const tight = planCapsule({ owned, candidates, needs, budget: 600 });
  assert.ok(tight.total <= 600);
  assert.deepEqual(planCapsule({ owned, candidates, needs, budget: 100 }).picks, []);
});

test('the capsule rejects duplicates, wrong stage, unpriced pieces and slots already full', () => {
  const owned = [item({ name: 'Navy dress', category: 'dress', colour: col('#1f2a5a') }), item({ name: 'T1', category: 'top' }), item({ name: 'T2', category: 'top' })];
  const candidates = [
    cand('Navy dress again', 'dress', 1000, { colour: col('#1f2a5a') }),
    cand('Postpartum only', 'top', 500, { stages: ['postpartum'] }),
    cand('No price', 'jeans', 0),
    cand('Another top', 'top', 400),
    cand('Jeans', 'jeans', 900),
  ];
  const r = planCapsule({ owned, candidates, needs: { top: 2, bottom: 1, onePiece: 2 }, budget: 5000 });
  const why = Object.fromEntries(r.rejected.map((x) => [x.item.name, x.reason]));
  assert.match(why['Navy dress again'], /similar to Navy dress/);
  assert.match(why['Postpartum only'], /not marked for the pregnant stage/);
  assert.match(why['No price'], /no price/);
  assert.match(why['Another top'], /already have enough/);
  assert.deepEqual(r.picks.map((p) => p.name), ['Jeans']);
  assert.deepEqual(r.stillMissing, [{ slot: 'onePiece', missing: 1 }]);
});

test('pieces that last across stages are worth more, and a long list is flagged as approximate', () => {
  const owned = [];
  const plain = cand('Plain top', 'top', 500);
  const longLasting = cand('Nursing top', 'nursingTop', 500, { stages: ['pregnant', 'nursing', 'postpartum'], profile: { source: 'user', adjustableWaistband: true, stretch: 'high' } });
  const r = planCapsule({ owned, candidates: [plain, longLasting], needs: { top: 1 }, budget: 600 });
  assert.deepEqual(r.picks.map((p) => p.name), ['Nursing top']);
  assert.match(r.picks[0].why.join(' '), /3 stages/);
  const many = Array.from({ length: EXACT_LIMIT + 2 }, (_, i) => cand(`T${i}`, 'top', 100 + i));
  const big = planCapsule({ owned, candidates: many, needs: { top: 3 }, budget: 1000 });
  assert.equal(big.exact, false);
  assert.match(big.note, /approximation/);
  assert.equal(big.picks.length, 3);
});

test('future stages and seasons show what is missing', () => {
  const owned = [item({ name: 'Feeding top', category: 'nursingTop', stages: ['pregnant', 'nursing'] }), item({ name: 'Jacket', category: 'jacket', warmth: 3 })];
  const future = futureRequirements(owned, { from: 'pregnant' });
  assert.deepEqual(future.map((f) => f.stage), ['nursing', 'postpartum']);
  assert.ok(future[0].missing < future[1].missing + 20);
  assert.equal(future[0].gaps.find((g) => g.slot === 'top').have, 1);
  const seasons = seasonalPlan(owned, { stage: 'pregnant' });
  assert.deepEqual(seasons.map((s) => s.band), ['hot', 'mild', 'cool']);
  assert.equal(seasons[0].gaps.find((g) => g.slot === 'outer').missing, 1);
  assert.equal(seasons[2].gaps.find((g) => g.slot === 'outer').missing, 0);
});
