// Cost per wear and the best basket for a budget. Pure functions, no conversion between currencies.

export const CURRENCIES = ['USD', 'INR', 'EUR', 'GBP', 'VND'];

export function money(value, currency) {
  const whole = currency === 'VND' || (Number.isInteger(value) && value >= 1);
  return new Intl.NumberFormat('en', {
    style: 'currency', currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2,
  }).format(value);
}

// weeks: { low, high } from usableWeeks. Returns null when there is nothing honest to say.
export function costPerWear({ price, perWeek, weeks }) {
  if (!(price > 0) || !(perWeek > 0) || !weeks?.low) return null;
  const wears = { low: Math.max(1, Math.round(weeks.low * perWeek)), high: Math.max(1, Math.round(weeks.high * perWeek)) };
  return { wears, high: price / wears.low, low: price / wears.high };
}

/**
 * Which pieces to buy with this budget: the affordable set with the most wears, then the cheapest.
 * items: [{ id, price, wears, verdict }]. Only pieces that kept her shape can be picked.
 * A rack has at most 4 pieces, so trying every combination is exact and instant.
 */
export function bestBasket(items, budget, maxPieces = items.length) {
  const reason = (i) => {
    if (i.verdict === 'fail' || i.verdict === 'error') return 'shape';
    if (i.verdict === 'warn') return 'check';
    if (!(i.price > 0)) return 'price';
    if (!i.wears) return 'fit';
    return null;
  };
  const ok = items.filter((i) => !reason(i));
  let best = { picks: [], total: 0, wears: 0 };
  for (let bits = 1; bits < 1 << ok.length; bits++) {
    const picks = ok.filter((_, n) => bits & (1 << n));
    const total = picks.reduce((s, i) => s + i.price, 0);
    const wears = picks.reduce((s, i) => s + i.wears, 0);
    if (picks.length > maxPieces || total > budget + 1e-9) continue;
    if (wears > best.wears || (wears === best.wears && total < best.total)) best = { picks, total, wears };
  }
  return {
    ...best,
    left: items.filter((i) => !best.picks.includes(i)).map((i) => ({
      id: i.id, reason: reason(i) || (i.price > budget ? 'budget' : 'value'),
    })),
  };
}
