// Camera geometry for measuring from a photo: pure functions, no DOM.
// Pixel points here are relative to the image centre, which we take as the optical centre.

const FULL_FRAME_DIAGONAL = 43.27; // mm, what "35 mm equivalent" focal lengths refer to

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(...a);
const unit = (a) => a.map((v) => v / norm(a));

/** Focal length in pixels from the 35 mm equivalent a phone writes in the photo. */
export const focalPx = (focal35, width, height) => (focal35 * Math.hypot(width, height)) / FULL_FRAME_DIAGONAL;

/** 35 mm equivalent focal length from a JPEG's EXIF data, or null. Reads nothing else (no date, no location). */
export function readFocal35(buffer) {
  try {
    const v = new DataView(buffer);
    if (v.getUint16(0) !== 0xffd8) return null;
    let at = 2;
    while (at + 4 < v.byteLength) {
      const marker = v.getUint16(at);
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) return null;
      if (marker === 0xffe1 && v.getUint32(at + 4) === 0x45786966) break; // "Exif"
      at += 2 + v.getUint16(at + 2);
    }
    const tiff = at + 10;
    const little = v.getUint16(tiff) === 0x4949;
    const u16 = (o) => v.getUint16(tiff + o, little);
    const u32 = (o) => v.getUint32(tiff + o, little);
    const find = (ifd, tag) => {
      for (let i = 0; i < u16(ifd); i++) {
        const entry = ifd + 2 + i * 12;
        if (u16(entry) === tag) return entry + 8;
      }
      return null;
    };
    const exif = find(u32(4), 0x8769);
    const focal = exif && find(u32(exif), 0xa405);
    const mm = focal ? u16(focal) : 0;
    return mm >= 10 && mm <= 300 ? mm : null;
  } catch {
    return null; // cut short or malformed: treat as not given
  }
}

// Solve a·x = b in place (Gauss-Jordan with partial pivoting). Rows of `m` are [...a, b]. Null when singular.
function solve(m) {
  const n = m.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-10) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = m[r][c] / m[c][c];
      for (let j = c; j <= n; j++) m[r][j] -= k * m[c][j];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

/** 3×3 homography (row-major, last value 1) that maps four `from` points onto four `to` points, or null. */
export function homography(from, to) {
  const m = [];
  from.forEach(({ x, y }, i) => {
    const { x: u, y: v } = to[i];
    m.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  });
  const h = solve(m);
  return h && [...h, 1];
}

const flatSheet = (w, h) => [{ x: -w / 2, y: -h / 2 }, { x: w / 2, y: -h / 2 }, { x: w / 2, y: h / 2 }, { x: -w / 2, y: h / 2 }];

/** How far four corners are from any view of a w×h sheet: 0 is a perfect match, null is no sheet at all. */
export function sheetMismatch(corners, w, h, f) {
  const H = homography(flatSheet(w, h), corners);
  if (!H) return null;
  const a = [H[0] / f, H[3] / f, H[6]];
  const b = [H[1] / f, H[4] / f, H[7]];
  return Math.max(Math.abs(norm(a) / norm(b) - 1), Math.abs(dot(unit(a), unit(b))));
}

/**
 * Where a flat w×h cm sheet is, from its corners (top left, top right, bottom right, bottom left).
 * Reading the tilt of a small sheet from four corners alone is unstable: a one pixel error looks like a tilted
 * sheet and pulls it closer. So this is a least-squares fit that also weighs how sheets are usually held:
 * `usual` is that spread in degrees around `lean` (radians), `noise` the corner error in px.
 * Returns { centre, normal, distance, tilt }: cm from the camera, normal pointing at the camera, tilt in degrees.
 */
export function fitSheet(corners, w, h, f, { noise = 1, usual = 10, lean = [0, 0] } = {}) {
  const [tl, tr, br, bl] = corners;
  const flat = flatSheet(w, h);
  const spread = (usual * Math.PI) / 180;
  const axes = ([rx, ry, rz]) => {
    const [cx, sx, cy, sy, cz, sz] = [Math.cos(rx), Math.sin(rx), Math.cos(ry), Math.sin(ry), Math.cos(rz), Math.sin(rz)];
    return [[cz * cy, sz * cy, -sy], [cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx]];
  };
  const errors = (p) => {
    const [a, b] = axes(p);
    const out = flat.flatMap(({ x, y }, i) => {
      const [X, Y, Z] = [0, 1, 2].map((k) => a[k] * x + b[k] * y + p[3 + k]);
      return [((f * X) / Z - corners[i].x) / noise, ((f * Y) / Z - corners[i].y) / noise];
    });
    return [...out, (p[0] - lean[0]) / spread, (p[1] - lean[1]) / spread];
  };
  const side = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  const z = (f * Math.sqrt(w * h)) / Math.sqrt(((side(tl, tr) + side(bl, br)) / 2) * ((side(tl, bl) + side(tr, br)) / 2));
  const at = (k) => ((tl[k] + tr[k] + br[k] + bl[k]) / 4) * (z / f);
  let p = [0, 0, Math.atan2(tr.y - tl.y + br.y - bl.y, tr.x - tl.x + br.x - bl.x), at('x'), at('y'), z];
  for (let round = 0; round < 8; round++) { // Gauss-Newton
    const e = errors(p);
    const step = [1e-5, 1e-5, 1e-5, 1e-3, 1e-3, 1e-3];
    const J = step.map((d, k) => errors(p.map((v, i) => (i === k ? v + d : v))).map((v, i) => (v - e[i]) / d));
    const move = solve(J.map((r) => [...J.map((c) => r.reduce((s, v, i) => s + v * c[i], 0)), -r.reduce((s, v, i) => s + v * e[i], 0)]));
    if (!move) return null;
    p = p.map((v, i) => v + move[i]);
    if (!(p[5] > 1)) return null;
    if (Math.abs(move[5]) < 1e-3 && Math.abs(move[0]) + Math.abs(move[1]) < 1e-5) break;
  }
  const [a, b] = axes(p);
  const centre = p.slice(3);
  let normal = unit(cross(a, b));
  if (dot(normal, centre) > 0) normal = normal.map((v) => -v);
  return { centre, normal, distance: norm(centre), tilt: (Math.acos(Math.min(1, Math.abs(normal[2]))) * 180) / Math.PI };
}

/** Distance in cm between two pixels that both lie on the plane through `point` with this `normal`. */
export function onPlane(p, q, plane, f) {
  const hit = ({ x, y }) => {
    const ray = [x / f, y / f, 1];
    const s = dot(plane.normal, plane.point) / dot(plane.normal, ray);
    return ray.map((v) => v * s);
  };
  const [a, b] = [hit(p), hit(q)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
