// Four markers on the corners of the paper, moved by pointer or arrow keys, with a close-up of the one in use.
import { el } from './dom.js';

const NAMES = ['Top left corner', 'Top right corner', 'Bottom right corner', 'Bottom left corner'];
const ZOOM = 5;
const LENS = 132;

/** corners: canvas pixels, changed in place. onChange runs after every move. */
export function cornerEditor(canvas, corners, onChange) {
  const photo = el('canvas', { width: canvas.width, height: canvas.height, role: 'img', 'aria-label': 'Your photo with a marker on each corner of the paper' });
  const lens = el('canvas', { width: LENS, height: LENS, class: 'corner-lens', 'aria-hidden': 'true' });
  const ctx = photo.getContext('2d');
  const zoom = lens.getContext('2d');
  const handles = corners.map((c, i) => el('button', { type: 'button', class: 'corner', 'aria-label': NAMES[i] }));

  function draw() {
    ctx.drawImage(canvas, 0, 0);
    const path = () => { ctx.beginPath(); corners.forEach((c, i) => ctx[i ? 'lineTo' : 'moveTo'](c.x, c.y)); ctx.closePath(); };
    const thin = Math.max(1.5, canvas.width / 400);
    path(); ctx.lineWidth = thin * 2.4; ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.stroke();
    path(); ctx.lineWidth = thin; ctx.strokeStyle = '#f7cf47'; ctx.stroke();
    handles.forEach((h, i) => {
      h.style.left = `${(corners[i].x / canvas.width) * 100}%`;
      h.style.top = `${(corners[i].y / canvas.height) * 100}%`;
    });
  }
  function magnify(i) {
    const { x, y } = corners[i];
    const r = LENS / ZOOM / 2;
    zoom.fillStyle = '#000';
    zoom.fillRect(0, 0, LENS, LENS);
    zoom.imageSmoothingEnabled = false;
    zoom.drawImage(canvas, x - r, y - r, r * 2, r * 2, 0, 0, LENS, LENS);
    zoom.strokeStyle = '#f7cf47';
    zoom.lineWidth = 1.5;
    zoom.beginPath();
    zoom.moveTo(LENS / 2, 0); zoom.lineTo(LENS / 2, LENS); zoom.moveTo(0, LENS / 2); zoom.lineTo(LENS, LENS / 2);
    zoom.stroke();
    lens.classList.toggle('left', x > canvas.width / 2); // keep out of the way of the marker
    lens.hidden = false;
  }
  function move(i, x, y) {
    corners[i].x = Math.min(canvas.width, Math.max(0, x));
    corners[i].y = Math.min(canvas.height, Math.max(0, y));
    draw();
    magnify(i);
    onChange();
  }

  handles.forEach((h, i) => {
    h.addEventListener('pointerdown', (e) => {
      const box = photo.getBoundingClientRect();
      const k = canvas.width / box.width;
      const from = { px: e.clientX, py: e.clientY, ...corners[i] };
      h.setPointerCapture(e.pointerId);
      const drag = (m) => move(i, from.x + (m.clientX - from.px) * k, from.y + (m.clientY - from.py) * k);
      const stop = () => { h.removeEventListener('pointermove', drag); h.removeEventListener('pointerup', stop); h.removeEventListener('pointercancel', stop); };
      h.addEventListener('pointermove', drag);
      h.addEventListener('pointerup', stop);
      h.addEventListener('pointercancel', stop);
      magnify(i);
    });
    h.addEventListener('focus', () => magnify(i));
    h.addEventListener('blur', () => { lens.hidden = true; });
    h.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 10 : 1;
      const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key] || [];
      if (dx == null) return;
      e.preventDefault();
      move(i, corners[i].x + dx, corners[i].y + dy);
    });
  });
  lens.hidden = true;
  draw();
  return el('div', { class: 'corner-stage' }, photo, ...handles, lens);
}
