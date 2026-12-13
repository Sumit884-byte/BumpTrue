// The shopping list: products she is thinking about. Kept for this visit only, and turned into a
// wardrobe item (owned) when she says she bought it. Pure; the page subscribes to changes.
import { normalizeItem } from './wardrobe.js';
import { guessCategory } from './taxonomy.js';
import { colourFromName } from './colour.js';
import { detectNursingFeatures } from './nursing.js';

/** A wardrobe-shaped item from a product (imported, from a catalog, or typed in). */
export function productToItem(product, extra = {}) {
  // A type the shopper chose wins. Otherwise guess from the words in the title, category and description.
  const guess = extra.categoryKey
    ? { category: extra.categoryKey, guessed: false }
    : guessCategory(product.name, product.category, product.description);
  const nursing = extra.nursing || detectNursingFeatures(`${product.name} ${product.description || ''} ${product.notes || ''}`);
  const stages = ['pregnant'];
  if (nursing.access === 'yes') stages.push('nursing');
  const item = normalizeItem({
    id: extra.id || product.id,
    name: product.name,
    category: guess.category,
    colour: product.colour ? colourFromName(product.colour) : null,
    photo: extra.photo || '',
    price: product.price,
    currency: product.currency,
    stages,
    nursingAccess: nursing.access,
    nursingSource: nursing.access === 'unknown' ? 'user' : 'product text',
    profile: product.composition || (product.stretch && product.stretch !== '')
      ? { source: 'product', composition: product.composition || '', stretch: product.stretch || undefined, length: product.length || undefined }
      : null,
    notes: (product.description || product.notes || '').slice(0, 300),
    owned: false,
  });
  // Flagged whenever the shopper did not pick the type, including when no word matched and "top" is only the default.
  return { ...item, product: { url: product.url || '', imageUrl: product.imageUrl || '', sizes: product.sizes || [], brand: product.brand || '', source: product.source || 'manual' }, guessed: !extra.categoryKey };
}

export function createShoppingList() {
  let items = [];
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn(items.map((i) => ({ ...i }))));
  return {
    list: () => items.map((i) => ({ ...i })),
    get: (id) => items.find((i) => i.id === id) || null,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** Adds, or replaces an earlier copy of the same product. Returns whether it was new. */
    add(item) {
      const fresh = !items.some((i) => i.id === item.id);
      items = fresh ? [...items, item] : items.map((i) => (i.id === item.id ? { ...i, ...item } : i));
      emit();
      return fresh;
    },
    update(id, patch) { items = items.map((i) => (i.id === id ? { ...i, ...patch } : i)); emit(); },
    remove(id) { items = items.filter((i) => i.id !== id); emit(); },
    clear() { items = []; emit(); },
    /** She bought it: it leaves the list as an owned wardrobe item (the caller stores it). */
    markBought(id, { now = new Date() } = {}) {
      const item = items.find((i) => i.id === id);
      if (!item) return null;
      const { product, guessed, ...rest } = item;
      items = items.filter((i) => i.id !== id);
      emit();
      return { ...rest, owned: true, addedAt: now.toISOString().slice(0, 10) };
    },
  };
}
