// "Estimate from your photos": asks for something of known size, shows ranges, and fills the size planner.
import { $, el } from './dom.js';
import { estimateBody } from '../core/measure.js';
import { findSheet, orderCorners, SHEETS } from '../core/sheet.js';
import { toPixels } from '../core/shape.js';
import { imageDataOf } from '../vision.js';
import { cornerEditor } from './corners.js';
import { sliceModel } from './slices.js';

const LABEL = {
  bust: 'Bust', underBump: 'Under-bump', bump: 'Bump',
  height: 'Height', torso: 'Shoulder to hip joint', bustWidth: 'Bust width, from the front',
  bumpWidth: 'Bump width, from the front', hipWidth: 'Hip width, from the front', protrusion: 'How far your bump sticks out',
};
const WORD = { good: 'Narrow range', fair: 'Medium range', rough: 'Wide range' };

/**
 * ctx: getPhoto() -> { canvas, analysis, focal35 } or null (the try-on photo), getSide() -> side profile or null,
 * readPhoto(file) -> the same shape as getPhoto, use(around) fills the planner.
 */
export function initMeasure(ctx) {
  const own = { photo: null }; // a photo added here, kept in this page only
  let paper = null; // { canvas, kind, corners, found, confirmed }
  let timer = null;
  const photo = () => own.photo || ctx.getPhoto();
  const status = (text, bad = false) => { const s = $('#m-status'); s.textContent = text; s.classList.toggle('bad', bad); };

  function showFields() {
    const sheet = $('#m-sheet').value;
    $('#m-place-wrap').hidden = !sheet;
    $('#m-gap-wrap').hidden = !sheet || $('#m-place').value !== 'wall';
    $('#m-corners').hidden = !sheet || !photo();
  }

  function placeCorners() {
    const kind = $('#m-sheet').value;
    const p = photo();
    if (!kind || !p) { paper = null; $('#m-corners').replaceChildren(); return; }
    if (paper?.canvas === p.canvas && paper.kind === kind) return;
    const small = imageDataOf(p.canvas, 800);
    const k = p.canvas.width / small.width;
    const found = findSheet(small, SHEETS[kind]);
    const [w, h] = [p.canvas.width, p.canvas.height];
    const corners = found ? found.corners.map((c) => ({ x: c.x * k, y: c.y * k }))
      : [[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6]].map(([x, y]) => ({ x: x * w, y: y * h }));
    paper = { canvas: p.canvas, kind, corners, confirmed: false };
    const mine = paper;
    const confirm = el('button', { type: 'button', class: 'btn ghost' }, 'The markers are on the corners');
    confirm.addEventListener('click', () => { mine.confirmed = true; confirm.hidden = true; calculate(); });
    $('#m-corners').replaceChildren(
      el('p', { class: 'hint' }, found
        ? 'We think this is the paper. Check all four markers: drag one, or select it and use the arrow keys.'
        : 'We could not find the paper, which happens on a light wall. Drag a marker onto each corner, or select one and use the arrow keys.'),
      cornerEditor(p.canvas, corners, () => { if (mine.confirmed) soon(); }),
      confirm);
  }

  function soon() { clearTimeout(timer); timer = setTimeout(calculate, 250); }

  function calculate() {
    clearTimeout(timer);
    const p = photo();
    const out = $('#m-result');
    out.replaceChildren();
    if (!p) return status('Add your photo in step 2 first, or a separate one here.');
    const sheetKind = $('#m-sheet').value;
    const heightCm = $('#m-height').value;
    if (!heightCm && !sheetKind) return status('Enter your height, or choose the paper that is in the photo.');
    if (sheetKind && !paper?.confirmed) return status('Check the four markers on the paper, then confirm them.');
    const mask = p.analysis.masks[0];
    const k = mask.width / p.canvas.width;
    const r = estimateBody({
      front: { landmarks: toPixels(p.analysis.raw[0], mask.width, mask.height), mask },
      side: ctx.getSide(),
      heightCm,
      focal35: p.focal35,
      loose: $('#m-clothes').value === 'loose',
      sheet: sheetKind ? {
        kind: sheetKind, place: $('#m-place').value, gapCm: $('#m-gap').value,
        corners: orderCorners(paper.corners).map((c) => ({ x: c.x * k, y: c.y * k })),
      } : null,
    });
    if (!r.ok) return status(r.message, true);
    show(r, out);
  }

  function table(title, entries, unit) {
    return el('table', { class: 'measures' },
      el('caption', {}, title),
      el('thead', {}, el('tr', {}, ...['Measurement', 'Estimate', 'Likely between', 'Certainty'].map((t) => el('th', { scope: 'col' }, t)))),
      el('tbody', {}, ...Object.entries(entries).map(([key, e]) => el('tr', {},
        el('th', { scope: 'row' }, LABEL[key]),
        el('td', {}, `${Math.round(e.value)} ${unit}`),
        el('td', {}, `${Math.floor(e.low)} to ${Math.ceil(e.high)} ${unit}`),
        el('td', {}, el('span', { class: `certainty ${e.confidence}` }, WORD[e.confidence]))))));
  }

  function show(r, out) {
    const [first, second] = r.references;
    const from = { sheet: 'the paper', height: 'your height' };
    status(second
      ? `Scale from the paper and your height. They agree to within ${Math.max(1, Math.round(Math.abs(r.disagreement) * 100))}%.`
      : `Scale from ${from[first.kind]}.${first.distance ? ` You were about ${(first.distance / 100).toFixed(1)} m from the camera.` : ''}`);
    const round = Object.keys(r.around).length;
    const tables = el('div', {},
      round ? table('Round your body', r.around, 'cm') : '',
      table(round ? 'Also measured' : 'What we could measure', r.lengths, 'cm'));
    out.append(
      el('div', { class: r.slices ? 'measure-out' : '' }, tables,
        r.slices ? sliceModel(r.slices, { bust: 0.35, bump: 0.75, underBump: 1.025 }) : ''),
      ...r.notes.map((n) => el('p', { class: 'hint' }, n)));
    if (round) {
      const use = el('button', { type: 'button', class: 'btn' }, 'Use these in the size planner');
      use.addEventListener('click', () => {
        ctx.use(r.around);
        status('The planner below now uses these estimates. You can change any of them.');
      });
      out.append(el('div', { class: 'actions' }, use, el('span', { class: 'hint' }, 'A tape measure is still more exact. Use one if you have it.')));
    }
  }

  function refresh() { showFields(); placeCorners(); calculate(); }

  for (const id of ['#m-height', '#m-gap']) $(id).addEventListener('input', soon);
  for (const id of ['#m-sheet', '#m-place', '#m-clothes']) $(id).addEventListener('change', refresh);
  $('#m-photo').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    status('Checking your photo…');
    try {
      own.photo = await ctx.readPhoto(file);
      refresh();
    } catch (err) {
      own.photo = null;
      e.target.value = '';
      showFields();
      placeCorners();
      $('#m-result').replaceChildren();
      status(err.message, true);
    }
  });
  $('#measure').addEventListener('toggle', () => { if ($('#measure').open) refresh(); });
  showFields();
  return { refresh: () => { if ($('#measure').open) refresh(); } };
}
