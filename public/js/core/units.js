// Units and size conventions. Conversions between conventions are approximations:
// brands differ, so the app always shows the brand's own label first.

export const CM_PER_IN = 2.54;
export const inToCm = (v) => Math.round(v * CM_PER_IN * 10) / 10;
export const cmToIn = (v) => Math.round((v / CM_PER_IN) * 10) / 10;

export const CONVENTIONS = { UK: 'UK', US: 'US', EU: 'EU', IN: 'India' };

// Numeric women's clothing sizes. The usual rule of thumb is US = UK - 4 and EU = UK + 28
// (UK 10 = US 6 = EU 38). India has no single numeric scale (brands use letters or the bust
// measurement in inches), so no number is converted to or from India.
export function convertSize(n, from, to) {
  const value = Number(n);
  if (!Number.isFinite(value)) return null;
  const uk = from === 'UK' ? value : from === 'US' ? value + 4 : from === 'EU' ? value - 28 : null;
  if (uk == null) return null;
  if (to === 'UK') return uk;
  if (to === 'US') return uk - 4;
  if (to === 'EU') return uk + 28;
  return null;
}

export const LETTER_ORDER = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL'];

// Position of a size label on the usual letter scale, or null for anything else.
export function letterRank(label) {
  const i = LETTER_ORDER.indexOf(String(label ?? '').trim().toUpperCase());
  return i < 0 ? null : i;
}
