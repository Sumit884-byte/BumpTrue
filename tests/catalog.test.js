import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCatalogCsv, printCatalogCsv, normalizeProduct, MAX_CATALOG_BYTES } from '../public/js/core/catalog.js';
import { parseCsv, toCsv } from '../public/js/core/csv.js';

const CSV = `name,brand,price,currency,url,image_url,category,colour,composition,stretch,sizes,description
Wrap dress,Example,"1,299.50",INR,https://shop.example/p/1,https://shop.example/i/1.jpg,dress,navy,95% cotton 5% elastane,high,S;M;L,"Soft, wrap front"
Kurti,Example,799,inr,https://shop.example/p/2,,kurti,maroon,,,M,
,Example,10,USD,,,,,,,,
Bad price,Example,cheap,USD,,,,,,,,
Bad link,Example,10,USD,javascript:alert(1),,,,,,,
Wrap dress,Example,1299.5,INR,https://shop.example/p/1,,,,,,,
`;

test('CSV reading handles quotes, commas, newlines and a byte-order mark', () => {
  const rows = parseCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\n"line\nbreak",z\n');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'say "hi"'], ['line\nbreak', 'z']]);
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
  assert.throws(() => parseCsv('a,"b'), /unclosed/);
});

test('a catalog imports the good rows and reports each bad one by row number', () => {
  const r = parseCatalogCsv(CSV);
  assert.equal(r.error, null);
  assert.deepEqual(r.products.map((p) => p.name), ['Wrap dress', 'Kurti']);
  assert.equal(r.products[0].price, 1299.5);
  assert.equal(r.products[0].currency, 'INR');
  assert.deepEqual(r.products[0].sizes, ['S', 'M', 'L']);
  assert.equal(r.products[1].currency, 'INR');
  assert.deepEqual(r.skipped, [
    { row: 4, reason: 'missing product name' },
    { row: 5, reason: 'price "cheap" is not a number' },
    { row: 6, reason: 'the product link is not an http(s) address' },
    { row: 7, reason: 'duplicate of an earlier row' },
  ]);
});

test('a catalog survives printing and reading again', () => {
  const first = parseCatalogCsv(CSV).products;
  const second = parseCatalogCsv(printCatalogCsv(first)).products;
  assert.deepEqual(second, first);
});

test('catalog errors are explained, and oversize files are refused', () => {
  assert.match(parseCatalogCsv('foo,bar\n1,2\n').error, /"name"/);
  assert.match(parseCatalogCsv('name\n').error, /header row/);
  assert.match(parseCatalogCsv('x'.repeat(MAX_CATALOG_BYTES + 1)).error, /2 MB/);
  assert.match(parseCatalogCsv('name\n"oops').error, /unclosed/);
});

test('product fields are cleaned, not trusted', () => {
  const { product } = normalizeProduct({ name: ` ${'x'.repeat(300)}\u0007 `, price: '2,500', stretch: 'bouncy', length: 'long', url: 'https://a.example/p' });
  assert.equal(product.name.length, 120);
  assert.equal(product.price, 2500);
  assert.equal(product.stretch, '');
  assert.equal(product.length, '');
  assert.equal(normalizeProduct({ name: 'a', currency: 'rupees' }).error, 'currency "rupees" is not a 3-letter code');
  assert.equal(normalizeProduct({ name: 'a', price: -5 }).error, 'price "-5" is not a number');
  assert.equal(normalizeProduct({ name: 'a', imageUrl: 'data:text/html,hi' }).error, 'the image link is not an http(s) address');
});
