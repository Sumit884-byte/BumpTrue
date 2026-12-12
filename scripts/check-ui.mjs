// Static consistency check: every #id the browser code looks up must exist in index.html,
// and every changed JS file must parse. Run with: node scripts/check-ui.mjs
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
const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const jsFiles = [...walk(join(root, 'public', 'js')), ...walk(join(root, 'server'))].filter((f) => f.endsWith('.js'));

let problems = 0;
for (const file of jsFiles) {
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (check.status !== 0) { console.log(`SYNTAX ${file}\n${check.stderr}`); problems++; }
}

// Ids created at run time by the page itself.
const dynamic = new Set(['a11y-live']);
for (const file of jsFiles.filter((f) => f.includes('public'))) {
  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(/\$\('#([A-Za-z0-9_-]+)'\)/g)) {
    if (!ids.has(m[1]) && !dynamic.has(m[1])) { console.log(`MISSING #${m[1]} used in ${file.replace(root, '')}`); problems++; }
  }
}
console.log(problems ? `${problems} problem(s)` : `ok: ${jsFiles.length} files parse, all #ids resolve`);
process.exit(problems ? 1 : 0);