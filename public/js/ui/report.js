// The shopping report: what to buy, in which size, and what to check when it arrives.
// No photo goes in it, so it is safe to print or share.
import { el } from './dom.js';

const SHAPE = {
  pass: 'Kept in the preview',
  warn: 'Small change, look closely',
  fail: 'Changed by the AI, preview hidden',
  unverifiable: 'Could not verify, not a best pick',
  error: 'Not checked, the try-on did not finish',
};
const FIDELITY = {
  pass: 'Matches product photo',
  warn: 'May differ, look closely',
  fail: 'Different from product photo',
  unverifiable: 'Not verified',
};

// entries: ranked results with { name, verdict, plan, size, costText, best }
export function renderReport(root, { entries, why, basket, currencyTotal, week, target, sample, chart }) {
  const row = (e) => el('tr', e.best ? { class: 'best' } : {},
    el('th', { scope: 'row' }, e.name, e.best ? el('span', { class: 'best-tag' }, 'Best pick') : ''),
    el('td', { 'data-label': 'Your shape' }, SHAPE[e.verdict]),
    el('td', { 'data-label': 'Garment' }, FIDELITY[e.fidelity?.verdict] || 'Not checked'),
    el('td', { 'data-label': 'Size to buy' }, e.plan?.mode === 'measured' ? (e.size?.label || 'None on this chart') : 'Add measurements'),
    el('td', { 'data-label': 'How long it fits' }, e.plan?.mode === 'measured' ? e.lasts : 'Not known yet'),
    el('td', { 'data-label': 'Cost' }, e.costText || 'No price given'));
  root.replaceChildren(
    el('p', {}, `Week ${week} now, planned through week ${target}. ${new Date().toLocaleDateString('en', { dateStyle: 'long' })}.${sample ? ' Sample run.' : ''}`),
    ...(why ? [el('p', { class: 'headline' }, `Best pick: ${entries[0].name}. ${why}`)] : []),
    el('table', { class: 'report-table' },
      el('thead', {}, el('tr', {}, ...['Piece', 'Your shape', 'Garment', 'Size to buy', 'How long it fits', 'Cost'].map((t) => el('th', { scope: 'col' }, t)))),
      el('tbody', {}, ...entries.map(row))),
    ...(basket?.picks.length ? [el('p', {}, `Within your budget: ${basket.picks.map((p) => p.name).join(', ')} (${currencyTotal}).`)] : []),
    el('p', {}, el('b', {}, 'When it arrives, '), 'try it on over your bump sitting as well as standing, check the waistband or side seams don\'t pull, and look at the front hem. Keep the tags on until you have.'),
    el('p', { class: 'hint' }, `Sizes come from the ${chart} and an estimate of growth, so compare them with the shop's own chart. This is not medical advice.`));
}
