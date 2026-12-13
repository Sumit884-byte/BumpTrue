// "Add a product": read a product page, type one in, or load a CSV catalog; then the shopping list.
import { $, el } from './dom.js';
import { fillSelect, thumb, button, priceText, safeHref, readText, plural } from './common.js';
import { CATEGORIES, COLOUR_NAMES } from '../core/taxonomy.js';
import { colourFromName } from '../core/colour.js';
import { findSimilar } from '../core/wardrobe.js';
import { productToItem } from '../core/shopping.js';
import { parseCatalogCsv } from '../core/catalog.js';

const LINK_REL = 'noopener noreferrer nofollow';

export function initShop(ctx) {
  const { shopping, wardrobe, announce } = ctx;
  const say = (text, kind = '') => { const s = $('#shop-status'); s.textContent = text; s.className = `status ${kind}`.trim(); };

  fillSelect($('#sp-category'), [['', 'Work it out from the name'], ...Object.entries(CATEGORIES).map(([k, c]) => [k, c.label])], '');
  fillSelect($('#sp-colour'), [['', 'Not set'], ...COLOUR_NAMES.map((c) => [c, c])], '');

  async function post(path, body) {
    const res = await fetch(ctx.api(path), { method: 'POST', headers: { 'Content-Type': 'application/json', ...ctx.headers() }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(json.error || `The request failed (${res.status}).`), { status: res.status, code: json.code });
    return json;
  }

  // ---------- read a product page ----------
  $('#shop-url-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('#shop-url').value.trim();
    if (!url) { say('Paste the address of a product page first.', 'warn'); return; }
    const btn = $('#shop-read');
    btn.disabled = true;
    say('Reading the page…');
    try {
      const r = await post('import/url', { url });
      let photo = '';
      if (r.product.imageUrl) {
        try { photo = (await post('import/image', { url: r.product.imageUrl })).dataUrl; } catch { /* the page is still useful without its photo */ }
      }
      const item = productToItem({ ...r.product, source: r.source }, { photo, nursing: r.nursing });
      item.purchase = r.purchase;
      const fresh = shopping.add(item);
      const same = findSimilar(item, wardrobe.list());
      const notes = [...r.warnings, ...(photo ? [] : ['No product photo could be read, so this piece cannot be tried on yet.']), ...(same.length ? [same[0].reason] : [])];
      say(`${fresh ? 'Added' : 'Updated'} ${item.name}.${notes.length ? ` ${notes.join(' ')}` : ''}`, notes.length ? 'warn' : 'ok');
      announce(`${item.name} ${fresh ? 'added to' : 'updated in'} your shopping list.`);
      $('#shop-url').value = '';
    } catch (err) {
      const hint = err.code === 'ROBOTS' || err.code === 'NO_DATA' ? ' You can add the product by hand below.' : '';
      say(`${err.message}${hint}`, 'warn');
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- add by hand ----------
  $('#shop-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    let photo = '';
    const file = $('#sp-photo').files[0];
    if (file) {
      try { photo = ctx.canvasToDataUrl(await ctx.fileToCanvas(file)); } catch (err) { say(err.message || 'Could not read that photo.', 'warn'); return; }
    }
    const category = $('#sp-category').value;
    const item = productToItem({
      name: $('#sp-name').value, price: $('#sp-price').value === '' ? null : Number($('#sp-price').value),
      currency: $('#sp-currency').value.toUpperCase(), composition: $('#sp-composition').value, notes: $('#sp-notes').value,
      colour: $('#sp-colour').value, source: 'manual', id: `manual-${Date.now().toString(36)}`,
    }, { photo, categoryKey: category || undefined });
    if (!item.colour && $('#sp-colour').value) item.colour = colourFromName($('#sp-colour').value);
    shopping.add(item);
    $('#shop-form').reset();
    say(`Added ${item.name}.${item.guessed ? ' We guessed its type from the name. Check it in the list.' : ''}`, 'ok');
    announce(`${item.name} added to your shopping list.`);
  });

  // ---------- CSV catalog ----------
  $('#shop-csv').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const { products, skipped, error } = parseCatalogCsv(await readText(file));
      if (error) { say(error, 'warn'); return; }
      products.forEach((p) => shopping.add(productToItem(p)));
      const left = skipped.length ? ` Skipped ${plural(skipped.length, 'row')}: ${skipped.slice(0, 5).map((s) => `row ${s.row} (${s.reason})`).join('; ')}${skipped.length > 5 ? '…' : ''}.` : '';
      say(`Added ${plural(products.length, 'product')} from the catalog.${left}`, skipped.length ? 'warn' : 'ok');
      announce(`${plural(products.length, 'product')} imported.`);
    } catch (err) { say(err.message || 'Could not read that file.', 'warn'); }
  });

  // ---------- the list ----------
  function card(it) {
    const href = safeHref(it.product?.url);
    const aff = it.purchase?.affiliate;
    const same = findSimilar(it, wardrobe.list());
    const room = ctx.rackRoom();
    return el('li', { class: 'wd-item' },
      thumb(it.photo, it.name),
      el('div', { class: 'wd-body' },
        el('b', {}, it.name),
        el('p', { class: 'hint' }, [CATEGORIES[it.category].label, it.colour?.name, priceText(it.price, it.currency), it.product?.brand].filter(Boolean).join(' · ')),
        it.guessed ? el('p', { class: 'hint' }, 'We guessed the type from the name. Change it if it is wrong.') : '',
        it.nursingAccess !== 'unknown' ? el('p', { class: 'hint' }, `Nursing access: ${it.nursingAccess}, from the product text. Check how it opens.`) : '',
        ...same.slice(0, 1).map((s) => el('p', { class: 'warn-line' }, `${s.reason} Think before buying another.`)),
        href ? el('p', {}, el('a', { href, target: '_blank', rel: aff ? `${LINK_REL} sponsored` : LINK_REL }, 'Open the shop page')) : '',
        aff ? el('p', { class: 'hint' }, it.purchase.disclosure) : '',
        el('div', { class: 'row-actions' },
          button('Add to the try-on rack', async () => {
            const added = await ctx.addToRack({ dataUrl: it.photo, title: it.name, category: it.category, price: it.price, profile: it.profile });
            announce(added ? `${it.name} added to the try-on rack.` : 'The rack is full or the picture could not be used.');
          }, { disabled: !it.photo || room === 0, title: it.photo ? 'Nothing is spent until you press Try it on' : 'This product has no photo' }),
          button('I bought this', async () => {
            const bought = shopping.markBought(it.id);
            if (bought) { await ctx.addOwned(bought); announce(`${bought.name} moved to your wardrobe.`); }
          }),
          button('Remove', () => { shopping.remove(it.id); announce(`${it.name} removed.`); }))));
  }

  const render = (items) => {
    $('#shop-list').replaceChildren(...(items.length ? items.map(card) : [el('li', { class: 'hint' }, 'Your shopping list is empty.')]));
  };
  shopping.subscribe(render);
  render(shopping.list());
  return { render: () => render(shopping.list()) };
}
