// How close are the photo estimates to a tape measure?
//   node scripts/measure-accuracy.mjs results.csv
// One row per measurement, with a header: measure,value,low,high,actual
//   bump,108,103,113,106
// value, low and high come from the app. actual is measured with a tape by someone else, before looking at
// the estimate. Use consenting adults only, and no names: the script needs none.
import { readFileSync } from 'node:fs';
import { accuracyOf } from '../public/js/core/measure.js';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/measure-accuracy.mjs results.csv');
  process.exit(1);
}
const [head, ...lines] = readFileSync(file, 'utf8').trim().split(/\r?\n/).map((l) => l.split(',').map((c) => c.trim()));
const rows = lines.map((l) => Object.fromEntries(head.map((h, i) => [h, h === 'measure' ? l[i] : Number(l[i])])));
const print = (name, r) => r && console.log(`${name.padEnd(12)} n=${r.n}  mean absolute error ${r.meanAbsoluteError.toFixed(1)} cm  bias ${r.bias.toFixed(1)} cm  worst ${r.worst.toFixed(1)} cm  tape inside the range ${Math.round(r.coverage * 100)}%`);
for (const m of new Set(rows.map((r) => r.measure))) print(m, accuracyOf(rows.filter((r) => r.measure === m)));
print('all', accuracyOf(rows));
console.log('The ranges are meant to hold 90% of the time. With few people, these figures are only a first impression.');
