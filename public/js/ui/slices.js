// Her torso as a stack of slices, each as wide as in the front photo and as deep as in the side photo.
// It is a picture of the measurements, not a scan: the shape between front and side is assumed to be rounded.
import { el } from './dom.js';

const W = 300;
const H = 320;

/** slices: from core/measure.js. marks: { bust, bump, underBump } as a fraction of the torso, or missing. */
export function sliceModel(slices, marks) {
  const canvas = el('canvas', { width: W * 2, height: H * 2, class: 'slice-model', role: 'img', 'aria-label': 'Your torso drawn as rounded slices, from below the shoulders to the hips' });
  const turn = el('input', { type: 'range', min: '0', max: '90', value: '35' });
  const ctx = canvas.getContext('2d');
  const mid = slices.reduce((s, r) => s + r.front - r.d / 2, 0) / slices.length;
  const tall = slices[slices.length - 1].f - slices[0].f;
  const torso = 50; // only sets how far apart the slices are drawn
  const scale = (H * 2 * 0.8) / (tall * torso + 12);

  function ring(r, yaw) {
    const pts = [];
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * Math.PI * 2;
      const pow = (v) => Math.sign(v) * Math.abs(v) ** (2 / 2.3);
      const x = (r.w / 2) * pow(Math.cos(a));
      const z = (r.d / 2) * pow(Math.sin(a)) + (r.front - r.d / 2 - mid); // towards the camera
      const across = x * Math.cos(yaw) + z * Math.sin(yaw);
      const toward = z * Math.cos(yaw) - x * Math.sin(yaw);
      pts.push([W + across * scale, H * 0.2 + ((r.f - slices[0].f) * torso + 6 + toward * 0.3) * scale]);
    }
    return pts;
  }
  function draw() {
    const css = getComputedStyle(canvas);
    const brand = css.getPropertyValue('--brand').trim() || '#5b3cc4';
    const card = css.getPropertyValue('--card').trim() || '#fff';
    const tape = css.getPropertyValue('--tape').trim() || '#f7cf47';
    const yaw = (Number(turn.value) * Math.PI) / 180;
    const marked = new Set(Object.values(marks).filter((v) => v != null).map((f) => slices.reduce((a, b) => (Math.abs(b.f - f) < Math.abs(a.f - f) ? b : a))));
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const r of [...slices].reverse()) { // bottom up, so each slice covers the one below
      ctx.beginPath();
      ring(r, yaw).forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x, y));
      ctx.closePath();
      ctx.fillStyle = card;
      ctx.fill();
      ctx.globalAlpha = 0.14;
      ctx.fillStyle = brand;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = marked.has(r) ? tape : brand;
      ctx.lineWidth = marked.has(r) ? 7 : 1.6;
      ctx.stroke();
    }
  }
  turn.addEventListener('input', draw);
  requestAnimationFrame(draw); // the theme colours are known once it is on the page
  return el('div', { class: 'slices' }, canvas, el('label', { class: 'mini' }, 'Turn from front to side', turn));
}
