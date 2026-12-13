// Colour contrast of the theme variables in styles.css, light and dark, using the WCAG 2.x formula.
// It checks the colour pairs the stylesheet is built from. It does not render the page, so a rule that
// uses a colour somewhere unexpected (a hard-coded value, an image behind text) is not covered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

function vars(block) {
  const out = {};
  for (const m of block.matchAll(/--([\w-]+)\s*:\s*(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})\b/g)) out[m[1]] = m[2];
  return out;
}
const light = vars(/:root\s*\{([^}]*)\}/.exec(css)[1]);
const darkOverrides = vars(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(css)[1]);
const dark = { ...light, ...darkOverrides };

function rgb(hex) {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
}
function luminance(hex) {
  const [r, g, b] = rgb(hex).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Text on the surfaces it is drawn on in styles.css. Normal-size text needs 4.5.
const TEXT = [
  ['ink', 'bg'], ['ink', 'card'], ['ink', 'brand-soft'],
  ['muted', 'bg'], ['muted', 'card'], ['muted', 'line'], ['muted', 'brand-soft'],
  ['brand', 'card'], ['brand', 'bg'], ['brand', 'brand-soft'],
  ['on-brand', 'brand'],
  ['ok', 'card'], ['ok', 'ok-soft'], ['ok', 'bg'],
  ['warn', 'card'], ['warn', 'warn-soft'], ['warn', 'bg'],
  ['bad', 'card'], ['bad', 'bad-soft'], ['bad', 'bg'],
  ['tape-ink', 'tape'],
];
// Edges of form controls and focus rings must stand out from what is behind them: 3 (WCAG 1.4.11).
const EDGES = [['edge', 'card'], ['edge', 'bg'], ['brand', 'card'], ['brand', 'bg']];

for (const [name, theme] of [['light', light], ['dark', dark]]) {
  test(`${name} theme: text colours are readable on the surfaces they sit on`, () => {
    const failures = [];
    for (const [fg, bg] of TEXT) {
      assert.ok(theme[fg] && theme[bg], `${fg} or ${bg} is missing from the ${name} theme`);
      const r = ratio(theme[fg], theme[bg]);
      if (r < 4.5) failures.push(`${fg} ${theme[fg]} on ${bg} ${theme[bg]} is ${r.toFixed(2)}:1`);
    }
    assert.deepEqual(failures, []);
  });

  test(`${name} theme: control edges and focus rings are visible`, () => {
    const failures = [];
    for (const [fg, bg] of EDGES) {
      const r = ratio(theme[fg], theme[bg]);
      if (r < 3) failures.push(`${fg} ${theme[fg]} against ${bg} ${theme[bg]} is ${r.toFixed(2)}:1`);
    }
    assert.deepEqual(failures, []);
  });
}

test('the contrast formula matches known values', () => {
  assert.equal(ratio('#000000', '#ffffff').toFixed(2), '21.00');
  assert.equal(ratio('#777777', '#ffffff').toFixed(2), '4.48'); // the usual "just fails" grey
  assert.equal(ratio('#ffffff', '#ffffff').toFixed(2), '1.00');
});

test('form controls use the visible edge colour, and none is hard-coded white in a dark theme', () => {
  assert.match(css, /border-color: var\(--edge\)/);
  assert.ok(!/(input|select|textarea)[^{]*\{[^}]*background:\s*#fff\b/i.test(css), 'a control with a fixed white background is unreadable with the dark theme text colour');
});
