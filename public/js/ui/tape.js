// The fit tape: one row per size (or per garment), one column per week, under a week slider.
import { el } from './dom.js';
import { describeSegments, LAST_WEEK } from '../core/timeline.js';

// rows: [{ label, note, pick, segments }]
export function renderTape(root, { week, target, rows }) {
  const last = Math.max(LAST_WEEK, week);
  const n = last - week + 1;
  root.style.setProperty('--n', n);
  root.style.setProperty('--at', target - week);
  const every = n > 16 ? 4 : n > 6 ? 2 : 1;
  root.querySelector('.ticks').replaceChildren(...Array.from({ length: n }, (_, i) => {
    const w = week + i;
    const marked = w === week || (w % every === 0 && i >= every / 2);
    return el('span', marked ? { class: 'long' } : {}, marked ? String(w) : '');
  }));
  root.querySelector('.tape-rows').replaceChildren(...rows.map((r) => el('div', { class: `tape-row${r.pick ? ' pick' : ''}` },
    el('div', { class: 'tape-label' }, el('b', {}, r.label), r.note ? el('span', {}, r.note) : ''),
    el('div', { class: 'tape-bar', role: 'img', 'aria-label': `${r.label}: ${describeSegments(r.segments)}` },
      ...r.segments.map((s) => {
        const seg = el('span', { class: `seg ${s.state}` });
        seg.style.gridColumn = `${s.from - week + 1} / ${s.to - week + 2}`;
        return seg;
      })))));
  root.classList.toggle('empty', !rows.length);
}
