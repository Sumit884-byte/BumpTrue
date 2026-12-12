// Build step for hosting public/ on a static host such as Vercel, with the API elsewhere.
// Needs API_BASE_URL, e.g. https://bumptrue.onrender.com
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let api;
try {
  api = new URL(process.env.API_BASE_URL || '');
} catch {
  console.error('Set API_BASE_URL to the backend URL, e.g. https://bumptrue.onrender.com');
  process.exit(1);
}
if (api.protocol !== 'https:' && api.hostname !== 'localhost') {
  console.error('API_BASE_URL must use https.');
  process.exit(1);
}
const file = fileURLToPath(new URL('../public/config.js', import.meta.url));
const config = readFileSync(file, 'utf8');
writeFileSync(file, config.replace(/^window\.BUMPTRUE_API = .*$/m, () => `window.BUMPTRUE_API = ${JSON.stringify(api.origin)};`));
console.log(`Frontend will call ${api.origin}`);
await import('./fetch-model.mjs');
