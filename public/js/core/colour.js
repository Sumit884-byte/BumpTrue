// Colour naming and a simple "do these go together" score. A heuristic for suggestions,
// not a style rule: the shopper's own taste always wins.
import { rgbToHsv } from './garment.js';

export function hexToHsv(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return rgbToHsv((n >> 16) & 255, (n >> 8) & 255, n & 255);
}

export function nameColour({ h, s, v }) {
  if (v < 0.18) return 'black';
  if (s < 0.12) return v > 0.88 ? 'white' : 'grey';
  if (h >= 15 && h < 50 && s < 0.35 && v >= 0.6) return 'beige';
  if (h >= 10 && h < 50 && v < 0.55) return 'brown';
  if (h >= 200 && h < 260 && v < 0.4) return 'navy';
  if ((h < 15 || h >= 330) && s < 0.55 && v >= 0.7) return 'pink'; // light reds read as pink
  if (h >= 330 && h < 345) return v < 0.58 ? 'maroon' : 'pink';
  if (h < 15 || h >= 345) return v < 0.58 ? 'maroon' : 'red';
  if (h < 45) return 'orange';
  if (h < 70) return 'yellow';
  if (h < 165) return 'green';
  if (h < 195) return 'teal';
  if (h < 255) return 'blue';
  if (h < 290) return 'purple';
  return 'pink';
}

export const NEUTRALS = new Set(['black', 'white', 'grey', 'beige', 'brown', 'navy']);
export const isNeutral = (name) => NEUTRALS.has(name);

export function makeColour(hsv) {
  if (!hsv) return null;
  return { h: Math.round(hsv.h), s: +hsv.s.toFixed(2), v: +hsv.v.toFixed(2), name: nameColour(hsv) };
}

// Most prominent colour of a garment, from the hue histogram garment.js already computes.
export function dominantColour(features) {
  const c = features?.color;
  if (!c?.hue) return null;
  let best = 0;
  for (let i = 1; i < c.hue.length; i++) if (c.hue[i] > c.hue[best]) best = i;
  return makeColour({ h: (best + 0.5) * (360 / c.hue.length), s: c.meanSaturation, v: c.meanValue });
}

// Retailers write colours as words ("Navy Blue", "burgundy", "off white"). Map the common ones.
const COLOUR_WORDS = [
  [/off[-\s]?white|ivory|cream|\bwhite\b/i, { h: 0, s: 0, v: 0.97 }],
  [/charcoal|\bgr[ae]y\b|silver|slate/i, { h: 0, s: 0, v: 0.5 }],
  [/\bblack\b/i, { h: 0, s: 0, v: 0.08 }],
  [/beige|nude|tan|khaki|sand|camel|taupe|stone/i, { h: 35, s: 0.25, v: 0.8 }],
  [/brown|chocolate|coffee|mocha|rust/i, { h: 25, s: 0.6, v: 0.4 }],
  [/navy|midnight|indigo/i, { h: 230, s: 0.7, v: 0.3 }],
  [/maroon|burgundy|wine|oxblood|claret/i, { h: 350, s: 0.8, v: 0.4 }],
  [/blush|baby\s?pink|light pink|peach|rose/i, { h: 350, s: 0.3, v: 0.95 }],
  [/pink|magenta|fuchsia|rani/i, { h: 330, s: 0.6, v: 0.9 }],
  [/\bred\b|scarlet|crimson|vermilion/i, { h: 5, s: 0.85, v: 0.8 }],
  [/orange|coral|saffron|mustard\s?orange/i, { h: 25, s: 0.85, v: 0.95 }],
  [/yellow|mustard|gold|lemon/i, { h: 50, s: 0.85, v: 0.95 }],
  [/teal|turquoise|aqua|peacock/i, { h: 180, s: 0.7, v: 0.6 }],
  [/olive|green|mint|sage|emerald|bottle|lime/i, { h: 130, s: 0.6, v: 0.55 }],
  [/sky|light blue|royal blue|cobalt|blue|denim/i, { h: 215, s: 0.7, v: 0.8 }],
  [/lavender|lilac|purple|violet|plum|mauve/i, { h: 275, s: 0.5, v: 0.7 }],
];

export function colourFromName(text) {
  const s = String(text ?? '');
  for (const [re, hsv] of COLOUR_WORDS) if (re.test(s)) return makeColour(hsv);
  return null;
}

export const hueDistance = (a, b) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

export function compatibility(a, b) {
  if (!a || !b) return { score: 0.6, reason: 'Colour not known, so it is not part of the score.' };
  const na = isNeutral(a.name);
  const nb = isNeutral(b.name);
  if (na && nb) return { score: 0.95, reason: `${a.name} and ${b.name} are both neutrals.` };
  if (na || nb) return { score: 0.9, reason: `${na ? a.name : b.name} goes with ${na ? b.name : a.name}.` };
  const d = hueDistance(a.h, b.h);
  if (d <= 20) return { score: 0.85, reason: `${a.name} and ${b.name} are close shades.` };
  if (d <= 50) return { score: 0.8, reason: `${a.name} and ${b.name} are neighbouring colours.` };
  if (d >= 150) {
    const loud = a.s > 0.6 && b.s > 0.6 && a.v > 0.6 && b.v > 0.6;
    return loud
      ? { score: 0.5, reason: `${a.name} and ${b.name} are strong opposites, which can look loud.` }
      : { score: 0.7, reason: `${a.name} and ${b.name} are opposite colours that balance each other.` };
  }
  if (d >= 100 && d <= 140) return { score: 0.55, reason: `${a.name} and ${b.name} contrast strongly. They work best with one softer shade.` };
  return { score: 0.4, reason: `${a.name} and ${b.name} may clash.` };
}
