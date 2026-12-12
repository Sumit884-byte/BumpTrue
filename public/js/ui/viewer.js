// The result viewer: slide between photo and try-on, or see the shape map on her own photo.
import { el } from './dom.js';
import { profileOf, drawWithLines } from '../vision.js';
import { shapeMap, describeMap } from '../core/heatmap.js';

const COLOUR = { kept: '#2fa36b', uncertain: '#f2b632', narrower: '#e0352b', wider: '#7f9bff', unknown: '#a5a2b0' };
const LEGEND = { kept: 'kept', uncertain: 'small change', narrower: 'made narrower', wider: 'wider, loose fabric', unknown: 'can\'t tell' };

// Rows are computed once per run, from masks the shape check already made.
function mapOf(run) {
  run.map ??= shapeMap(profileOf(run.base.analysis), profileOf(run.analysis), run.cmp.scale);
  return run.map;
}

function drawMap(run) {
  const rows = mapOf(run);
  const photo = run.base.canvas;
  const c = document.createElement('canvas');
  c.width = photo.width;
  c.height = photo.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(photo, 0, 0);
  ctx.fillStyle = 'rgba(24,18,44,.38)';
  ctx.fillRect(0, 0, c.width, c.height);
  const s = photo.width / run.base.analysis.masks[0].width;
  const h = Math.abs(rows[1].y - rows[0].y) * s;
  for (const r of rows) {
    const top = Math.round(r.y * s - h / 2); // whole pixels, so bands meet without seams
    const height = Math.round(r.y * s + h / 2) - top;
    const bar = (l, right, alpha) => {
      if (right <= l) return;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = COLOUR[r.status];
      ctx.fillRect(l * s, top, (right - l) * s, height);
    };
    bar(r.l, r.r, 0.5);
    if (r.status === 'narrower' || r.status === 'uncertain') { // the part of her the AI took away
      bar(r.l, Math.min(r.r, r.after.l), 0.95);
      bar(Math.max(r.l, r.after.r), r.r, 0.95);
    }
  }
  ctx.globalAlpha = 1;
  const outline = (edge, colour, dash) => {
    ctx.setLineDash(dash);
    for (const side of ['l', 'r']) {
      ctx.beginPath();
      let pen = false;
      for (const r of rows) {
        const e = edge(r);
        if (!e || r.status === 'unknown') { pen = false; continue; }
        if (pen) ctx.lineTo(e[side] * s, r.y * s); else ctx.moveTo(e[side] * s, r.y * s);
        pen = true;
      }
      for (const [w, col] of [[5, 'rgba(24,18,44,.65)'], [2.5, colour]]) {
        ctx.lineWidth = (w * c.width) / 600;
        ctx.strokeStyle = col;
        ctx.stroke();
      }
    }
  };
  const u = c.width / 600;
  outline((r) => r, '#ffffff', []);
  outline((r) => r.after, '#ffd84d', [9 * u, 6 * u]);
  return c;
}

// Put the try-on on the photo's frame, so the slider compares the same body at the same place.
function alignToPhoto(run) {
  const photo = run.base.canvas;
  const c = document.createElement('canvas');
  c.width = photo.width;
  c.height = photo.height;
  const ctx = c.getContext('2d');
  if (run.cmp.cues?.frame || !run.after) {
    ctx.drawImage(run.resultCanvas, 0, 0, c.width, c.height);
    return c;
  }
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  const toPhoto = photo.width / run.base.analysis.masks[0].width;
  const toResult = run.resultCanvas.width / run.analysis.masks[0].width;
  const at = (m, k) => ({ x: ((m.lines.shoulder.l + m.lines.shoulder.r) / 2) * k, y: m.lines.shoulder.y * k });
  const b = at(run.before, toPhoto);
  const a = at(run.after, toResult);
  const k = toPhoto / run.cmp.scale / toResult;
  ctx.drawImage(run.resultCanvas, b.x - a.x * k, b.y - a.y * k, run.resultCanvas.width * k, run.resultCanvas.height * k);
  return c;
}

const copyOf = (canvas) => {
  const c = document.createElement('canvas');
  c.width = canvas.width;
  c.height = canvas.height;
  c.getContext('2d').drawImage(canvas, 0, 0);
  return c;
};

function slidePane(run) {
  const range = el('input', { type: 'range', min: '0', max: '100', value: '50', 'aria-label': 'Slide between your photo and the try-on' });
  const top = alignToPhoto(run);
  const box = el('div', { class: 'slide' }, copyOf(run.base.canvas), top,
    el('span', { class: 'slide-tag left' }, 'Your photo'), el('span', { class: 'slide-tag right' }, 'Try-on'),
    el('span', { class: 'slide-line', 'aria-hidden': 'true' }), range);
  const move = () => {
    box.style.setProperty('--x', `${range.value}%`);
    range.setAttribute('aria-valuetext', `${range.value}% your photo, ${100 - range.value}% try-on`);
  };
  range.addEventListener('input', move);
  move();
  return box;
}

function mapPane(run) {
  const canvas = drawMap(run);
  const lines = describeMap(mapOf(run), run.cmp.checks);
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `Shape map. ${lines.join(' ')}`);
  const seen = new Set(mapOf(run).map((r) => r.status));
  return el('div', { class: 'map' }, canvas, el('div', { class: 'map-text' },
    ...lines.map((t) => el('p', {}, t)),
    el('ul', { class: 'legend' },
      el('li', {}, el('span', { class: 'swatch solid' }), 'your outline'),
      el('li', {}, el('span', { class: 'swatch dashed' }), 'outline in the try-on'),
      ...Object.keys(LEGEND).filter((k) => seen.has(k)).map((k) => {
        const sw = el('span', { class: 'swatch' });
        sw.style.background = COLOUR[k];
        return el('li', {}, sw, LEGEND[k]);
      }))));
}

function linesPane(run) {
  const maskW = (an) => an.masks[0]?.width || an.width;
  return el('div', { class: 'figures' },
    el('figure', {}, drawWithLines(run.base.canvas, run.before, maskW(run.base.analysis)), el('figcaption', {}, 'Your photo')),
    el('figure', {}, drawWithLines(run.resultCanvas, run.after, maskW(run.analysis)), el('figcaption', {}, 'Try-on')));
}

/**
 * hidden: the preview failed the check. Then only the map is offered: it is drawn on her own photo,
 * so it explains the change without showing the misleading picture. `dev` adds a way to inspect it.
 */
export function buildViewer(run, { hidden = false, dev = false } = {}) {
  const measured = run.before && run.after;
  const panes = {
    ...(hidden ? {} : { slide: ['Slide to compare', slidePane] }),
    ...(measured ? { map: ['Shape map', mapPane] } : {}),
    ...(hidden ? {} : { lines: ['Side by side', linesPane] }),
  };
  const root = el('div', { class: 'viewer' });
  if (hidden) root.append(el('p', { class: 'hidden-note' }, measured
    ? 'This is your own photo, with what the AI changed marked on it. The preview itself stays hidden.'
    : 'We hid the preview because we could not confirm it kept your shape.'));
  const stage = el('div', { class: 'stage' });
  const keys = Object.keys(panes);
  const show = (key) => {
    stage.replaceChildren(panes[key][1](run));
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.key === key));
  };
  const tabs = el('div', { class: 'tabs', role: 'group', 'aria-label': 'Ways to compare' }, ...keys.map((key) => {
    const b = el('button', { type: 'button', 'data-key': key }, panes[key][0]);
    b.addEventListener('click', () => show(key));
    return b;
  }));
  if (keys.length > 1) root.append(tabs);
  if (keys.length) { root.append(stage); show(keys[0]); }
  if (hidden && dev) {
    const b = el('button', { type: 'button', class: 'btn ghost' }, 'Show the hidden preview (test mode)');
    b.addEventListener('click', () => b.replaceWith(linesPane(run)));
    root.append(b);
  }
  return root;
}
