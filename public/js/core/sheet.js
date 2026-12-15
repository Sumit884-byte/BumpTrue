// Finds a sheet of white paper in a photo: pure functions on RGBA pixels.
// It only suggests corners. The shopper always sees them on the photo and can move them.

// Only paper, whose size is standardised. Not bank cards: a photo of one shows its number.
export const SHEETS = {
  a4: { label: 'A4', short: 21, long: 29.7 },
  letter: { label: 'US Letter', short: 21.59, long: 27.94 },
};

const area2 = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function polygonArea(p) {
  return Math.abs(p.reduce((s, a, i) => s + a.x * p[(i + 1) % p.length].y - p[(i + 1) % p.length].x * a.y, 0)) / 2;
}

/** Corners as top left, top right, bottom right, bottom left. */
export function orderCorners(points) {
  const cx = points.reduce((s, p) => s + p.x, 0) / 4;
  const cy = points.reduce((s, p) => s + p.y, 0) / 4;
  const round = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  const first = round.reduce((best, p, i) => (p.x + p.y < round[best].x + round[best].y ? i : best), 0);
  return [0, 1, 2, 3].map((i) => round[(first + i) % 4]);
}

/** Width and height in cm of a sheet seen with these corners, portrait or landscape. */
export function sheetSize(corners, sheet) {
  const [tl, tr, br, bl] = corners;
  const wide = gap(tl, tr) + gap(bl, br) > gap(tl, bl) + gap(tr, br);
  return wide ? { w: sheet.long, h: sheet.short } : { w: sheet.short, h: sheet.long };
}

export const isConvex = (p) => {
  const turns = p.map((a, i) => Math.sign(area2(a, p[(i + 1) % 4], p[(i + 2) % 4])));
  return turns.every((t) => t !== 0 && t === turns[0]);
};

function hull(points) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length > 1 && area2(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

// Drop the hull point that changes the shape least until four are left.
function toQuad(points) {
  const p = [...points];
  while (p.length > 4) {
    let drop = 0;
    let least = Infinity;
    p.forEach((b, i) => {
      const a = Math.abs(area2(p[(i + p.length - 1) % p.length], b, p[(i + 1) % p.length]));
      if (a < least) { least = a; drop = i; }
    });
    p.splice(drop, 1);
  }
  return p;
}

/**
 * image: { width, height, data } in RGBA, best at 600 to 900 px on the long side.
 * Returns { corners, score } or null when nothing looks enough like this sheet.
 */
export function findSheet({ width, height, data }, sheet) {
  const n = width * height;
  const white = new Uint8Array(n); // brightness of neutral-coloured pixels, 0 for coloured ones
  for (let i = 0; i < n; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const lo = Math.min(r, g, b);
    white[i] = Math.max(r, g, b) - lo < 45 ? lo : 0;
  }
  const ratio = sheet.long / sheet.short;
  let best = null;
  for (let cut = 235; cut >= 130; cut -= 15) { // paper in shade is grey, so try several levels
    const seen = new Uint8Array(n);
    const stack = [];
    for (let start = 0; start < n; start++) {
      if (seen[start] || white[start] < cut) continue;
      const left = new Map(); // first and last x of each row is all the hull needs
      let size = 0;
      let edge = false;
      stack.push(start);
      seen[start] = 1;
      while (stack.length) {
        const i = stack.pop();
        const x = i % width;
        const y = (i - x) / width;
        size++;
        const row = left.get(y);
        if (!row) left.set(y, [x, x]);
        else { if (x < row[0]) row[0] = x; if (x > row[1]) row[1] = x; }
        if (x === 0 || y === 0 || x === width - 1 || y === height - 1) edge = true;
        for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
          if (j >= 0 && j < n && !seen[j] && white[j] >= cut) { seen[j] = 1; stack.push(j); }
        }
      }
      if (edge || size < n * 0.0015 || size > n * 0.2) continue;
      // Pixel corners rather than pixel centres, or the sheet would come out one pixel small.
      const outline = hull([...left].flatMap(([y, [a, b]]) => [{ x: a, y }, { x: b + 1, y }, { x: a, y: y + 1 }, { x: b + 1, y: y + 1 }]));
      if (outline.length < 4) continue;
      const quad = orderCorners(toQuad(outline));
      if (!isConvex(quad)) continue;
      const fill = size / polygonArea(quad);
      const [tl, tr, br, bl] = quad;
      const sides = [(gap(tl, tr) + gap(bl, br)) / 2, (gap(tl, bl) + gap(tr, br)) / 2].sort((a, b) => a - b);
      const off = Math.abs(sides[1] / sides[0] / ratio - 1);
      if (fill < 0.88 || fill > 1.12 || off > 0.22) continue;
      const score = 1 - Math.abs(1 - fill) * 2 - off * 1.5 + Math.min(0.2, (size / n) * 5);
      if (!best || score > best.score) best = { corners: quad, score };
    }
  }
  return best;
}
