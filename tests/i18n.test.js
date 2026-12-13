import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createTranslator, translateTree, pickLocale, interpolate, norm, LOCALES } from '../public/js/i18n.js';
import { coverage, pageStrings, keyIsUsed } from '../scripts/i18n-coverage.mjs';

// A very small DOM: enough tree, attributes and walker to exercise translateTree honestly.
function text(value) { return { nodeType: 3, nodeValue: value, parentNode: null }; }
function elem(tagName, attrs = {}, children = []) {
  const n = {
    nodeType: 1, tagName, attrs: { ...attrs }, children, parentNode: null,
    hasAttribute: (k) => k in n.attrs, getAttribute: (k) => n.attrs[k], setAttribute: (k, v) => { n.attrs[k] = v; },
  };
  children.forEach((c) => { c.parentNode = n; });
  return n;
}
function walkerFor(root, whatToShow, filter) {
  const order = [];
  const visit = (node) => {
    const verdict = node === root ? 1 : filter.acceptNode(node);
    if (verdict === 2) return;
    if (verdict === 1 && ((node.nodeType === 1 && (whatToShow & 1)) || (node.nodeType === 3 && (whatToShow & 4)))) order.push(node);
    (node.children || []).forEach(visit);
  };
  visit(root);
  let i = 0;
  return { get currentNode() { return order[0]; }, nextNode() { i++; return order[i] || null; } };
}
const fakeDoc = { createTreeWalker: (root, what, filter) => walkerFor(root, what, filter) };
const withDoc = (root) => { root.ownerDocument = fakeDoc; return root; };

const hi = { 'Try it on': 'आज़माएँ', 'Your photo': 'आपकी फ़ोटो', 'Choose a photo': 'फ़ोटो चुनें', 'Hello {name}': 'नमस्ते {name}' };

test('a translation is used when there is one, and English when there is not', () => {
  const tr = createTranslator({ hi }, 'hi');
  assert.equal(tr.t('Try it on'), 'आज़माएँ');
  assert.equal(tr.t('  Try it on '), '  आज़माएँ '); // surrounding space is kept
  assert.equal(tr.t('Try   it\n on'), 'आज़माएँ'); // spacing in the source does not matter
  assert.equal(tr.t('Something new'), 'Something new'); // missing: English
  assert.equal(tr.t('Hello {name}', { name: 'Asha' }), 'नमस्ते Asha');
  assert.equal(tr.t('Unknown {x}', { x: 'y' }), 'Unknown y');
  assert.equal(tr.has('Try it on'), true);
  assert.equal(tr.has('Something new'), false);
  tr.setLocale('en');
  assert.equal(tr.t('Try it on'), 'Try it on');
  tr.setLocale('xx'); // unsupported falls back to English
  assert.equal(tr.locale, 'en');
  assert.equal(createTranslator({ hi: { A: '   ' } }, 'hi').t('A'), 'A'); // an empty translation is not used
  assert.equal(createTranslator({}, 'bn').t('A'), 'A');
});

test('the language is chosen from a saved choice, then the browser, then English', () => {
  assert.equal(pickLocale('hi', ['bn']), 'hi');
  assert.equal(pickLocale(null, ['bn-IN', 'en']), 'bn');
  assert.equal(pickLocale('zz', ['fr', 'hi-IN']), 'hi');
  assert.equal(pickLocale(null, ['fr']), 'en');
  assert.equal(pickLocale(undefined, []), 'en');
  assert.equal(norm('  a \n b  '), 'a b');
  assert.equal(interpolate('{a}-{b}', { a: 1 }), '1-{b}');
  assert.deepEqual(Object.keys(LOCALES), ['en', 'hi', 'bn']);
});

test('a page is translated in place, switches back, and leaves scripts and marked parts alone', () => {
  const heading = text('Your photo');
  const button = elem('BUTTON', { 'aria-label': 'Choose a photo' }, [text('Try it on')]);
  const code = elem('CODE', {}, [text('Try it on')]);
  const skipped = elem('SPAN', { 'data-no-i18n': '' }, [text('Try it on')]);
  const input = elem('INPUT', { placeholder: 'Choose a photo', value: 'Try it on' });
  const root = withDoc(elem('MAIN', {}, [elem('H2', {}, [heading]), button, code, skipped, input]));
  const tr = createTranslator({ hi }, 'hi');

  translateTree(root, tr);
  assert.equal(heading.nodeValue, 'आपकी फ़ोटो');
  assert.equal(button.children[0].nodeValue, 'आज़माएँ');
  assert.equal(button.attrs['aria-label'], 'फ़ोटो चुनें');
  assert.equal(input.attrs.placeholder, 'फ़ोटो चुनें');
  assert.equal(input.attrs.value, 'Try it on'); // values typed by the shopper are never translated
  assert.equal(code.children[0].nodeValue, 'Try it on');
  assert.equal(skipped.children[0].nodeValue, 'Try it on');

  translateTree(root, tr); // running it again changes nothing
  assert.equal(heading.nodeValue, 'आपकी फ़ोटो');

  tr.setLocale('en');
  translateTree(root, tr);
  assert.equal(heading.nodeValue, 'Your photo');
  assert.equal(button.attrs['aria-label'], 'Choose a photo');

  tr.setLocale('hi');
  heading.nodeValue = 'Try it on'; // the app changed the text while Hindi was on
  translateTree(root, tr);
  assert.equal(heading.nodeValue, 'आज़माएँ');
});

// ---------- the real locale files ----------

const LOCALE_DIR = new URL('../public/locales/', import.meta.url);
const english = () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  return html;
};

test('every locale file is valid, labelled as a draft, and has no empty or placeholder-breaking entries', () => {
  const files = readdirSync(LOCALE_DIR).filter((f) => f.endsWith('.json'));
  assert.deepEqual(files.sort(), ['bn.json', 'hi.json']);
  for (const f of files) {
    const json = JSON.parse(readFileSync(new URL(f, LOCALE_DIR), 'utf8'));
    assert.match(json._meta.status, /draft/i, f);
    assert.ok(json._meta.note.length > 20, f);
    for (const [key, value] of Object.entries(json)) {
      if (key === '_meta') continue;
      assert.equal(typeof value, 'string', `${f}: ${key}`);
      assert.ok(value.trim().length > 0, `${f}: empty translation for "${key}"`);
      assert.equal(key, norm(key), `${f}: key has stray spaces: "${key}"`);
      const holes = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
      assert.equal(holes(value), holes(key), `${f}: placeholders differ in "${key}"`);
    }
  }
});

test('Hindi and Bengali cover the main page text, with the same text in both', () => {
  const html = english();
  const strings = new Set();
  for (const m of html.matchAll(/>([^<>]{3,})</g)) {
    const s = norm(m[1].replace(/&[a-z]+;/g, ' '));
    if (/[A-Za-z]{3}/.test(s) && !s.includes('{')) strings.add(s);
  }
  const hiDict = JSON.parse(readFileSync(new URL('hi.json', LOCALE_DIR), 'utf8'));
  const bnDict = JSON.parse(readFileSync(new URL('bn.json', LOCALE_DIR), 'utf8'));
  const covered = (dict) => [...strings].filter((s) => dict[s]).length / strings.size;
  assert.ok(strings.size > 50);
  assert.ok(covered(hiDict) >= 0.5, `Hindi covers ${(covered(hiDict) * 100).toFixed(0)}% of page strings`);
  assert.ok(covered(bnDict) >= 0.5, `Bengali covers ${(covered(bnDict) * 100).toFixed(0)}% of page strings`);
  const keys = (d) => Object.keys(d).filter((k) => k !== '_meta').sort().join('|');
  assert.equal(keys(hiDict), keys(bnDict), 'the two languages should translate the same strings');
});

test('the packs keep up with the page: most strings translated, and no key left over from text that was removed', () => {
  const r = coverage();
  assert.ok(r.total > 150, `only ${r.total} page strings found, the extractor may be broken`);
  for (const [code, p] of Object.entries(r.packs)) {
    assert.ok(p.covered / r.total >= 0.9, `${code} covers ${p.covered} of ${r.total} page strings; missing: ${p.missing.slice(0, 5).join(' | ')}`);
    assert.deepEqual(p.unused, [], `${code} has keys that match no page text or script label`);
  }
});

test('the string extractor skips what must not be translated', () => {
  const found = pageStrings(`
    <title>Page title</title>
    <a class="brand" data-no-i18n>Bump<span>True</span></a>
    <p>Hello <b>there</b> friend</p>
    <input placeholder="Type a name" value="Typed by the user" aria-label="Name box">
    <code>some code here</code><script>var x = "script text";</script>
    <select data-no-i18n><option>English</option></select>
    <p>1</p><p>https://example.com/shop</p>`);
  assert.deepEqual(found.sort(), ['Hello', 'Name box', 'Page title', 'Type a name', 'friend', 'there'].sort());
  assert.equal(keyIsUsed("Don't", [], "say('Don\\'t')"), true);
  assert.equal(keyIsUsed('Gone', ['Here'], 'nothing'), false);
});
