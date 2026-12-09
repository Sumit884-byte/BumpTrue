// Dev/test only: make a deliberately slimmed copy of an image, the way some AI
// try-ons narrow a pregnant body. Used to prove the shape check catches it
// without spending try-on credits.
import { LM } from './core/shape.js';

// factor 0.85 = torso band squeezed to 85% width at its strongest point.
export function slimWarp(canvas, landmarksPx, factor = 0.85) {
  const w = canvas.width;
  const h = canvas.height;
  const src = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h);
  const out = new ImageData(w, h);
  out.data.set(src.data);

  const sY = (landmarksPx[LM.L_SHOULDER].y + landmarksPx[LM.R_SHOULDER].y) / 2;
  const hY = (landmarksPx[LM.L_HIP].y + landmarksPx[LM.R_HIP].y) / 2;
  const sX = (landmarksPx[LM.L_SHOULDER].x + landmarksPx[LM.R_SHOULDER].x) / 2;
  const hX = (landmarksPx[LM.L_HIP].x + landmarksPx[LM.R_HIP].x) / 2;
  const torso = hY - sY;
  const top = sY + torso * 0.2;
  const bottom = hY + torso * 0.35;
  const smooth = (t) => t * t * (3 - 2 * t);

  for (let y = Math.max(0, Math.floor(top)); y < Math.min(h, Math.ceil(bottom)); y++) {
    const t = (y - top) / (bottom - top);
    const weight = smooth(Math.min(1, t / 0.2)) * smooth(Math.min(1, (1 - t) / 0.2));
    const s = 1 - (1 - factor) * weight;
    const f = Math.min(1, Math.max(0, (y - sY) / torso));
    const cx = sX + f * (hX - sX);
    for (let x = 0; x < w; x++) {
      const sx = Math.round(cx + (x - cx) / s);
      const di = (y * w + x) * 4;
      if (sx < 0 || sx >= w) continue;
      const si = (y * w + sx) * 4;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = 255;
    }
  }
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').putImageData(out, 0, 0);
  return c;
}
