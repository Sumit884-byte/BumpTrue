// Static consistency check, run with: node scripts/check-ui.mjs
//  - every browser and server JS file parses
//  - every #id the browser code looks up exists in index.html
//  - every id in index.html is unique, and every for=, aria-controls=, aria-labelledby= and #link points at one
// It does not run the page. A selector built at run time is only checked where the pieces are literal.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const walk = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});

const html = readFileSync(join(root, 'public', 'index.html'), 'utf8');
const idList = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const ids = new Set(idList);
const jsFiles = [...walk(join(root, 'public', 'js')), ...walk(join(root, 'server')), join(root, 'public', 'sw.js')].filter((f) => f.endsWith('.js'));

let problems = 0;
const report = (message) => { console.log(message); problems++; };

for (const file of jsFiles) {
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (check.status !== 0) report(`SYNTAX ${file}\n${check.stderr}`);
}

// Ids created at run time by the page itself.
const dynamic = new Set(['a11y-live']);
const lookups = [
  /\$\('#([A-Za-z0-9_-]+)'\)/g,
  /getElementById\('([A-Za-z0-9_-]+)'\)/g,
  /querySelector\('#([A-Za-z0-9_-]+)'\)/g,
];
for (const file of jsFiles.filter((f) => f.includes('public'))) {
  const src = readFileSync(file, 'utf8');
  for (const re of lookups) {
    for (const m of src.matchAll(re)) {
      if (!ids.has(m[1]) && !dynamic.has(m[1])) report(`MISSING #${m[1]} used in ${file.replace(root, '')}`);
    }
  }
}

for (const id of new Set(idList.filter((id, i) => idList.indexOf(id) !== i))) report(`DUPLICATE id="${id}" in index.html`);

const references = [
  [/\sfor="([^"]+)"/g, 'for'],
  [/\saria-controls="([^"]+)"/g, 'aria-controls'],
  [/\saria-labelledby="([^"]+)"/g, 'aria-labelledby'],
  [/\saria-describedby="([^"]+)"/g, 'aria-describedby'],
  [/\shref="#([^"]+)"/g, 'href'],
];
for (const [re, name] of references) {
  for (const m of html.matchAll(re)) {
    for (const target of m[1].split(/\s+/)) {
      if (!ids.has(target)) report(`BROKEN ${name}="${m[1]}" in index.html: no element has id="${target}"`);
    }
  }
}

console.log(problems ? `${problems} problem(s)` : `ok: ${jsFiles.length} files parse, ${ids.size} ids are unique, every lookup and reference resolves`);
process.exit(problems ? 1 : 0);
