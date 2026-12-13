// Lists the text on the page that a language pack can translate, and reports how much of it each pack covers.
//   node scripts/i18n-coverage.mjs            prints coverage, missing strings and keys that match nothing
//   node scripts/i18n-coverage.mjs --missing  prints only the strings no pack translates yet
// The same extraction is used by tests/i18n.test.js, so what the report counts is what the test checks.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

const VOID = new Set(['input', 'br', 'img', 'meta', 'link', 'hr', 'source', 'path', 'rect', 'circle']);
const SKIP_TAGS = new Set(['script', 'style', 'textarea', 'code', 'pre', 'noscript']);
const ATTRS = ['placeholder', 'aria-label', 'title', 'alt'];
// Values that are not words a person reads: codes, example web addresses, a sample table row.
const NOT_WORDS = new Set(['INR', 'S 8-10 84-92 88-96 104']);
// Text the app rewrites as soon as it runs. Translating the first value would leave the later ones in English.
const REWRITTEN_BY_SCRIPT = new Set(['week 36', 'Sending to Clothsy…']);

const looksTranslatable = (s) => (/[A-Za-z]{2}/.test(s) || /^e\.g\./.test(s))
  && !/^https?:\/\//i.test(s) && !NOT_WORDS.has(s) && !REWRITTEN_BY_SCRIPT.has(s);

/** The English strings in an HTML page that translateTree would visit. Parts marked data-no-i18n, code and scripts are left out. */
export function pageStrings(html) {
  const found = new Map(); // text -> 'text' | 'attribute'
  const stack = []; // open elements: { name, skip }
  const skipping = () => stack.some((e) => e.skip);
  const add = (text, kind) => {
    const s = norm(text);
    if (looksTranslatable(s) && !found.has(s)) found.set(s, kind);
  };
  const pieces = html.match(/<!--[\s\S]*?-->|<[^>]+>|[^<]+/g) || [];
  for (const piece of pieces) {
    if (piece.startsWith('<!--') || piece.startsWith('<!')) continue;
    if (!piece.startsWith('<')) { if (!skipping()) add(piece, 'text'); continue; }
    const closing = /^<\//.test(piece);
    const name = (/^<\/?([a-zA-Z][\w-]*)/.exec(piece) || [])[1]?.toLowerCase();
    if (!name) continue;
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].name === name) { stack.length = i; break; }
      }
      continue;
    }
    const noI18n = /\sdata-no-i18n(\s|=|>|\/)/.test(piece);
    const skip = noI18n || SKIP_TAGS.has(name);
    if (!skipping() && !skip) {
      for (const a of ATTRS) {
        const m = new RegExp(`\\s${a}="([^"]*)"`).exec(piece);
        if (m) add(m[1], 'attribute');
      }
    }
    if (!VOID.has(name) && !/\/>$/.test(piece)) stack.push({ name, skip });
  }
  return [...found.keys()];
}

/** Every English string a pack may legitimately hold: page text, plus labels the scripts put on the page. */
export function jsSources() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.js')) out.push(readFileSync(full, 'utf8'));
    }
  };
  walk(path.join(root, 'js'));
  return out.join('\n');
}

/** A key is in use if the page has it or a script contains it as a literal (quotes escaped as the source writes them). */
export function keyIsUsed(key, strings, sources) {
  if (strings.includes(key)) return true;
  return [key, key.replace(/'/g, "\\'"), key.replace(/"/g, '\\"')].some((k) => sources.includes(k));
}

export function loadPack(code) {
  const { _meta, ...dict } = JSON.parse(readFileSync(path.join(root, 'locales', `${code}.json`), 'utf8'));
  return { meta: _meta, dict };
}

export function coverage() {
  const strings = pageStrings(readFileSync(path.join(root, 'index.html'), 'utf8'));
  const sources = jsSources();
  const result = { total: strings.length, packs: {} };
  for (const code of ['hi', 'bn']) {
    const { dict } = loadPack(code);
    const missing = strings.filter((s) => !dict[s]);
    const unused = Object.keys(dict).filter((k) => !keyIsUsed(k, strings, sources));
    result.packs[code] = { covered: strings.length - missing.length, missing, unused, keys: Object.keys(dict).length };
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const onlyMissing = process.argv.includes('--missing');
  if (process.argv.includes('--list')) {
    for (const s of pageStrings(readFileSync(path.join(root, 'index.html'), 'utf8'))) console.log(JSON.stringify(s));
  } else {
    const r = coverage();
    for (const [code, p] of Object.entries(r.packs)) {
      const pct = r.total ? ((p.covered / r.total) * 100).toFixed(1) : '0';
      if (!onlyMissing) console.log(`${code}: ${p.covered} of ${r.total} page strings translated (${pct}%), ${p.keys} keys in the pack`);
      for (const s of p.missing) console.log(`  ${code} missing: ${JSON.stringify(s)}`);
      if (!onlyMissing) for (const k of p.unused) console.log(`  ${code} matches nothing: ${JSON.stringify(k)}`);
    }
  }
}
