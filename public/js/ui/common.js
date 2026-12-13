// Small helpers shared by the wardrobe, shopping and chart panels.
// Text from products, files and shoppers only ever goes in as text, never as HTML.
import { el } from './dom.js';
import { money } from '../core/cost.js';

export function fillSelect(select, options, value) {
  select.replaceChildren(...options.map(([v, label]) => el('option', { value: v }, label)));
  if (value !== undefined) select.value = value;
}

/** Only web addresses can become links. Anything else (javascript:, data:, file:) is dropped. */
export function safeHref(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
  } catch { return ''; }
}

export function priceText(price, currency) {
  if (!(price > 0)) return '';
  try { return currency ? money(price, currency) : String(price); } catch { return `${price} ${currency}`; }
}

export function download(name, text, type = 'application/json') {
  const a = el('a', { download: name, href: URL.createObjectURL(new Blob([text], { type })) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export const readText = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result ?? ''));
  r.onerror = () => reject(new Error('Could not read that file.'));
  r.readAsText(file);
});

export function thumb(photo, label) {
  return photo
    ? el('img', { class: 'thumb', src: photo, alt: label })
    : el('div', { class: 'thumb none', role: 'img', 'aria-label': `${label}, no photo` }, '👗');
}

export function button(label, onClick, { ghost = true, pressed = null, disabled = false, title = '' } = {}) {
  const b = el('button', { type: 'button', class: ghost ? 'btn ghost small' : 'btn small' }, label);
  if (pressed !== null) b.setAttribute('aria-pressed', String(pressed));
  if (title) b.title = title;
  b.disabled = disabled;
  b.addEventListener('click', onClick);
  return b;
}

export const SLOT_LABEL = { top: 'tops', bottom: 'bottoms', onePiece: 'dresses and one-piece outfits', outer: 'layers', accessory: 'accessories' };
export const STAGE_LABEL = { pregnant: 'Pregnancy', nursing: 'Nursing', postpartum: 'After birth' };
export const OCCASION_LABEL = { casual: 'Casual', office: 'Office', festive: 'Festival or celebration', photoshoot: 'Maternity photoshoot', travel: 'Travel', hospital: 'Hospital', home: 'At home' };
export const BAND_LABEL = { hot: 'Hot weather', mild: 'Mild weather', cool: 'Cool weather' };

export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}
