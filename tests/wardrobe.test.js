import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWardrobe, createMemoryBackend, normalizeItem, findSimilar, gapAnalysis, reuseOrLetGo, costPerWearOwned,
} from '../public/js/core/wardrobe.js';
import { makeColour, hexToHsv, nameColour, compatibility, dominantColour } from '../public/js/core/colour.js';
import { CATEGORIES, canPair, warmthBand } from '../public/js/core/taxonomy.js';

const clock = (iso = '2026-12-01T10:00:00Z') => () => new Date(iso);
const navy = makeColour(hexToHsv('#1f2a5a'));
const red = makeColour(hexToHsv('#c0302a'));

test('nothing is saved on the device until the shopper agrees, and agreeing is reversible', async () => {
  const backend = createMemoryBackend();
  const w = createWardrobe(backend, { now: clock() });
  const dress = await w.add({ name: 'Wrap dress', category: 'dress', price: 1200, photo: 'data:image/jpeg;base64,AAAA' });
  assert.equal(w.consent, false);
  assert.equal((await backend.getAll('items')).length, 0); // kept in memory only
  assert.equal(w.list().length, 1);

  await w.setConsent(true);
  assert.equal((await backend.getAll('items')).length, 1);
  assert.equal((await backend.getAll('items'))[0].photo, 'data:image/jpeg;base64,AAAA');
  await w.logWear(dress.id);
  assert.equal((await backend.getAll('items'))[0].wears, 1);

  const fresh = createWardrobe(backend, { now: clock() });
  await fresh.load();
  assert.equal(fresh.consent, true);
  assert.equal(fresh.list()[0].name, 'Wrap dress');

  await w.setConsent(false); // withdrawing erases what was stored
  assert.equal((await backend.getAll('items')).length, 0);
  assert.equal(w.list().length, 1); // but this visit keeps working
});

test('delete everything removes memory and device, and export is plain JSON', async () => {
  const backend = createMemoryBackend();
  const w = createWardrobe(backend, { now: clock() });
  await w.setConsent(true);
  const a = await w.add({ name: 'Top', category: 'top' });
  await w.saveOutfit({ pieces: [a], occasion: 'casual' });
  const exported = JSON.parse(w.exportJson());
  assert.equal(exported.items.length, 1);
  assert.equal(exported.outfits.length, 1);
  await w.deleteAll();
  assert.equal(w.list().length, 0);
  assert.equal(w.outfits().length, 0);
  assert.equal((await backend.getAll('items')).length + (await backend.getAll('outfits')).length + (await backend.getAll('meta')).length, 0);
  assert.equal(w.consent, false);
});

test('wearing, favourites and outfit history are tracked', async () => {
  const w = createWardrobe(null, { now: clock() });
  const top = await w.add({ name: 'Kurti', category: 'kurti', price: 600 });
  const skirt = await w.add({ name: 'Palazzo', category: 'palazzo', price: 400 });
  const outfit = await w.saveOutfit({ pieces: [top, skirt], occasion: 'festive' }, '2026-12-02');
  assert.deepEqual(outfit.pieces, [top.id, skirt.id]);
  assert.equal(w.get(top.id).wears, 1);
  assert.equal(w.get(top.id).lastWorn, '2026-12-02');
  await w.logWear(top.id, '2026-11-20'); // an older date never moves "last worn" back
  assert.equal(w.get(top.id).lastWorn, '2026-12-02');
  assert.equal(w.get(top.id).wears, 2);
  assert.equal((await w.toggleFavourite(top.id)).favourite, true);
  assert.equal(costPerWearOwned(w.get(top.id)), 300);
  assert.equal(costPerWearOwned({ price: null, wears: 3 }), null);
  assert.equal(costPerWearOwned({ price: 100, wears: 0 }), 100);
  assert.equal(await w.update('missing', {}), null);
  await w.remove(skirt.id);
  assert.equal(w.list().length, 1);
});

test('items are normalised: unknown values fall back, photos must be images', () => {
  const i = normalizeItem({ name: '  ', category: 'spacesuit', photo: 'http://evil/x.png', stages: ['pregnant', 'bogus'], warmth: 9, wears: -4, price: 'abc' }, { now: clock() });
  assert.equal(i.category, 'top');
  assert.equal(i.name, 'Top');
  assert.equal(i.photo, '');
  assert.deepEqual(i.stages, ['pregnant']);
  assert.equal(i.warmth, 1);
  assert.equal(i.wears, 0);
  assert.equal(i.price, null);
  assert.equal(normalizeItem({ category: 'nursingTop' }).nursingAccess, 'yes');
  assert.equal(normalizeItem({ category: 'nursingTop' }).nursingSource, 'category');
});

test('buying the same thing twice is caught', async () => {
  const w = createWardrobe(null, { now: clock() });
  await w.add({ name: 'Navy wrap dress', category: 'dress', colour: navy, wears: 4 });
  await w.add({ name: 'Red kurti', category: 'kurti', colour: red });
  const same = findSimilar(normalizeItem({ name: 'Navy wrap midi dress', category: 'dress', colour: navy, owned: false }), w.list());
  assert.equal(same.length, 1);
  assert.match(same[0].reason, /already own Navy wrap dress.*4 times/);
  assert.equal(findSimilar(normalizeItem({ name: 'Green dress', category: 'dress', colour: makeColour(hexToHsv('#2e8b57')) }), w.list()).length, 0);
  assert.equal(findSimilar(normalizeItem({ name: 'Navy kurti', category: 'kurti', colour: navy }), w.list()).length, 0);
});

test('gaps, future needs and letting go are suggestions with reasons', async () => {
  const w = createWardrobe(null, { now: clock('2026-12-01T00:00:00Z') });
  await w.add({ name: 'A', category: 'top' });
  await w.add({ name: 'B', category: 'top' });
  await w.add({ name: 'C', category: 'jeans' });
  await w.add({ name: 'D', category: 'jacket', warmth: 3 });
  const gaps = gapAnalysis(w.list(), { stage: 'pregnant' });
  assert.deepEqual(gaps.find((g) => g.slot === 'top'), { slot: 'top', need: 4, have: 2, missing: 2, stage: 'pregnant' });
  assert.equal(gaps.find((g) => g.slot === 'outer').missing, 0);
  const hot = gapAnalysis(w.list(), { stage: 'pregnant', band: 'hot' });
  assert.equal(hot.find((g) => g.slot === 'outer').missing, 1); // a warm jacket does not count in the heat
  const nursing = gapAnalysis(w.list(), { stage: 'nursing' });
  assert.equal(nursing.find((g) => g.slot === 'top').have, 0); // none is marked for nursing yet

  await w.add({ name: 'Old dress', category: 'dress', addedAt: '2026-08-01' });
  await w.add({ name: 'Adjustable', category: 'dress', addedAt: '2026-08-01', stages: ['pregnant', 'postpartum'] });
  await w.add({ name: 'Fav', category: 'dress', addedAt: '2026-08-01', favourite: true });
  const idle = reuseOrLetGo(w.list(), { now: new Date('2026-12-01') });
  const byName = Object.fromEntries(idle.map((x) => [x.item.name, x]));
  assert.equal(byName['Old dress'].action, 'let-go');
  assert.match(byName['Old dress'].advice, /do not have resale or rental prices/);
  assert.equal(byName.Adjustable.action, 'keep');
  assert.equal(byName.Fav, undefined);
});

test('colour naming and pairing follow simple, explained rules', () => {
  assert.equal(nameColour(hexToHsv('#000000')), 'black');
  assert.equal(nameColour(hexToHsv('#ffffff')), 'white');
  assert.equal(nameColour(hexToHsv('#1f2a5a')), 'navy');
  assert.equal(nameColour(hexToHsv('#c0302a')), 'red');
  assert.equal(hexToHsv('nope'), null);
  assert.ok(compatibility(navy, makeColour(hexToHsv('#f5f5f5'))).score >= 0.9);
  assert.ok(compatibility(red, makeColour(hexToHsv('#2e8b57'))).score < compatibility(red, makeColour(hexToHsv('#222222'))).score);
  assert.match(compatibility(null, red).reason, /not known/);
  // Bucket 16 of 18 is centred on 330 degrees, a strong pink; a light red is pink too.
  assert.equal(dominantColour({ color: { hue: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0], meanSaturation: 0.7, meanValue: 0.8 } }).name, 'pink');
  assert.equal(nameColour(hexToHsv('#f4a6b8')), 'pink');
  assert.equal(nameColour(hexToHsv('#8b1a2b')), 'maroon');
  assert.equal(dominantColour(null), null);
});

test('taxonomy: ethnic tops pair only with ethnic-friendly bottoms; temperature maps to a band', () => {
  assert.equal(canPair('kurti', 'palazzo'), true);
  assert.equal(canPair('kurti', 'skirt'), false);
  assert.equal(canPair('top', 'skirt'), true);
  assert.equal(canPair('dress', 'jeans'), false);
  assert.equal(warmthBand(32), 'hot');
  assert.equal(warmthBand(10), 'cool');
  assert.equal(warmthBand(22), 'mild');
  assert.equal(warmthBand(NaN), 'mild');
  for (const [key, c] of Object.entries(CATEGORIES)) assert.ok(c.label && c.slot && c.occasions.length, key);
});

import { guessCategory } from '../public/js/core/taxonomy.js';
import { colourFromName } from '../public/js/core/colour.js';

test('product words become a category and a colour, and an unknown stays flagged as a guess', () => {
  const cases = {
    'Cotton anarkali kurta set': 'anarkali', 'Maternity Kurti with feeding zips': 'kurti', 'Printed Palazzo pants': 'palazzo',
    'Nursing top with hidden zips': 'nursingTop', 'Hospital gown for delivery': 'hospitalGown', 'Silk saree': 'saree',
    'Cotton dupatta': 'dupatta', 'Stretch leggings': 'leggings', 'Straight jeans': 'jeans', 'Midi skirt': 'skirt',
    'Knit cardigan': 'cardigan', 'Denim jacket': 'jacket', 'Wrap dress': 'dress', 'Maxi dress': 'maxiDress',
    'Salwar suit set': 'salwarSuit', 'Night suit': 'nightwear', 'Cotton shirt': 'top',
  };
  for (const [text, want] of Object.entries(cases)) assert.equal(guessCategory(text).category, want, text);
  assert.equal(guessCategory('Mystery item', '').guessed, false);
  assert.equal(guessCategory('x', 'Maternity kurta').category, 'kurti');
  assert.equal(colourFromName('Navy Blue').name, 'navy');
  assert.equal(colourFromName('Burgundy').name, 'maroon');
  assert.equal(colourFromName('off white').name, 'white');
  assert.equal(colourFromName('Mustard').name, 'yellow');
  assert.equal(colourFromName('sparkly'), null);
  assert.equal(colourFromName(undefined), null);
});

import { createShoppingList, productToItem } from '../public/js/core/shopping.js';
import { createLateBackend } from '../public/js/storage.js';

test('a product becomes a wardrobe-shaped item, with nursing found in its text and nothing invented', () => {
  const item = productToItem({
    name: 'Cotton kurti with feeding zips', brand: 'Example', price: 899, currency: 'INR', colour: 'Maroon',
    composition: '100% cotton', url: 'https://shop.example/k', imageUrl: 'https://shop.example/k.jpg', sizes: ['M', 'L'], description: 'Soft kurti.',
  });
  assert.equal(item.category, 'kurti');
  assert.equal(item.owned, false);
  assert.equal(item.colour.name, 'maroon');
  assert.equal(item.nursingAccess, 'yes');
  assert.equal(item.nursingSource, 'product text');
  assert.deepEqual(item.stages, ['pregnant', 'nursing']);
  assert.equal(item.profile.source, 'product');
  assert.equal(item.product.url, 'https://shop.example/k');
  const plain = productToItem({ name: 'Mystery', price: 100 });
  assert.equal(plain.guessed, true);
  assert.equal(plain.nursingAccess, 'unknown');
  assert.equal(plain.profile, null);
  assert.equal(productToItem({ name: 'Mystery' }, { categoryKey: 'palazzo' }).category, 'palazzo');
});

test('the shopping list adds once, announces changes, and hands a bought item to the wardrobe', () => {
  const list = createShoppingList();
  const seen = [];
  const stop = list.subscribe((items) => seen.push(items.length));
  const a = productToItem({ name: 'Wrap dress', price: 500, id: 'a' });
  assert.equal(list.add(a), true);
  assert.equal(list.add({ ...a, price: 450 }), false); // the same product again updates it
  assert.equal(list.list().length, 1);
  assert.equal(list.get('a').price, 450);
  list.update('a', { price: 400 });
  const bought = list.markBought('a', { now: new Date('2026-12-05') });
  assert.equal(bought.owned, true);
  assert.equal(bought.addedAt, '2026-12-05');
  assert.equal(bought.product, undefined);
  assert.equal(list.list().length, 0);
  assert.equal(list.markBought('nope'), null);
  stop();
  list.add(a);
  list.clear();
  assert.deepEqual(seen, [1, 1, 1, 0]); // the 5th and later changes are not heard after unsubscribing
});

test('settings follow the same consent rule as items, and the late backend does nothing until attached', async () => {
  const late = createLateBackend();
  const w = createWardrobe(late, { now: clock() });
  await w.setSetting('postpartumSizes', ['M', 'L']);
  assert.deepEqual(w.getSetting('postpartumSizes'), ['M', 'L']);
  await w.add({ name: 'Top', category: 'top' });
  assert.equal(late.attached, false);
  assert.deepEqual(await late.getAll('items'), []); // nothing stored anywhere

  const real = createMemoryBackend();
  late.attach(real);
  await w.setConsent(true);
  assert.equal((await real.getAll('items')).length, 1);
  assert.deepEqual((await real.getAll('meta')).find((m) => m.id === 'setting:postpartumSizes').value, ['M', 'L']);

  const again = createWardrobe(real, { now: clock() });
  await again.load();
  assert.deepEqual(again.getSetting('postpartumSizes'), ['M', 'L']);
  assert.equal(again.getSetting('missing', 'x'), 'x');
  await again.deleteAll();
  assert.equal(again.getSetting('postpartumSizes'), null);
  assert.equal((await real.getAll('meta')).length, 0);
  late.detach();
  assert.equal(late.attached, false);
});
