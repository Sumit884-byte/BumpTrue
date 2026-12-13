// Wardrobe, outfits and capsule panels.
import { $, el } from './dom.js';
import {
  fillSelect, thumb, button, priceText, download, plural, SLOT_LABEL, STAGE_LABEL, OCCASION_LABEL, BAND_LABEL,
} from './common.js';
import { CATEGORIES, OCCASIONS, STAGES, COLOUR_NAMES } from '../core/taxonomy.js';
import { colourFromName, dominantColour } from '../core/colour.js';
import { findSimilar, gapAnalysis, reuseOrLetGo, costPerWearOwned } from '../core/wardrobe.js';
import { suggestStages, reuseAdvice, postpartumCompatibility } from '../core/nursing.js';
import { suggestOutfits, describeOutfit } from '../core/outfits.js';
import { planCapsule, futureRequirements, seasonalPlan } from '../core/capsule.js';
import { createIdbBackend, indexedDbAvailable, deleteDatabase } from '../storage.js';

const FLAG = 'bumptrue.wardrobe-saved'; // only records that she opted in; it holds no personal data
const parseSizes = (text) => String(text ?? '').split(/[,;/\s]+/).map((s) => s.trim().toUpperCase()).filter(Boolean).slice(0, 8);
const categoryOptions = () => Object.entries(CATEGORIES).map(([k, c]) => [k, c.label]);

export function initWardrobe(ctx) {
  const { wardrobe, late, shopping, announce } = ctx;
  const ui = { sizes: [] };

  fillSelect($('#wd-category'), categoryOptions(), 'top');
  fillSelect($('#wd-colour'), [['auto', 'Work it out from the photo'], ['', 'Not set'], ...COLOUR_NAMES.map((c) => [c, c])], 'auto');
  fillSelect($('#of-occasion'), OCCASIONS.map((o) => [o, OCCASION_LABEL[o]]), 'casual');
  fillSelect($('#of-stage'), STAGES.map((s) => [s, STAGE_LABEL[s]]), 'pregnant');
  fillSelect($('#cp-stage'), STAGES.map((s) => [s, STAGE_LABEL[s]]), 'pregnant');

  // ---------- saving on this device (opt in) ----------
  async function setSaving(on) {
    const note = $('#wd-storage-note');
    if (on) {
      if (!indexedDbAvailable()) {
        $('#wd-consent').checked = false;
        note.textContent = 'This browser cannot save on this device, so your wardrobe stays on this page until you close it.';
        return;
      }
      try {
        late.attach(await createIdbBackend());
        await wardrobe.setConsent(true);
        localStorage.setItem(FLAG, '1');
        note.textContent = 'Saved on this device. Turn this off to erase the saved copy.';
        announce('Your wardrobe is now saved on this device.');
      } catch {
        late.detach();
        $('#wd-consent').checked = false;
        note.textContent = 'Could not save on this device. Your wardrobe stays on this page until you close it.';
      }
    } else {
      await wardrobe.setConsent(false);
      late.detach();
      localStorage.removeItem(FLAG);
      await deleteDatabase();
      note.textContent = 'The saved copy was erased. What you see here stays until you close the page.';
      announce('The saved copy of your wardrobe was erased.');
    }
  }

  async function restore() {
    let opted = false;
    try { opted = localStorage.getItem(FLAG) === '1'; } catch { /* storage may be blocked */ }
    if (!opted || !indexedDbAvailable()) return;
    try {
      late.attach(await createIdbBackend());
      await wardrobe.load();
      $('#wd-consent').checked = wardrobe.consent;
      $('#wd-storage-note').textContent = wardrobe.consent ? 'Saved on this device. Turn this off to erase the saved copy.' : '';
      const sizes = wardrobe.getSetting('postpartumSizes', []);
      ui.sizes = sizes;
      $('#wd-pp-sizes').value = sizes.join(', ');
    } catch { late.detach(); }
  }

  $('#wd-consent').addEventListener('change', (e) => setSaving(e.target.checked).then(render));
  $('#wd-pp-sizes').addEventListener('change', async (e) => {
    ui.sizes = parseSizes(e.target.value);
    await wardrobe.setSetting('postpartumSizes', ui.sizes);
    render();
  });

  $('#wd-export').addEventListener('click', () => {
    download('my-wardrobe.json', wardrobe.exportJson());
    announce('Your wardrobe was downloaded.');
  });
  $('#wd-delete').addEventListener('click', async () => {
    if (!confirm('Delete every item, outfit and setting, here and on this device?')) return;
    await wardrobe.deleteAll();
    late.detach();
    try { localStorage.removeItem(FLAG); } catch { /* ignore */ }
    await deleteDatabase();
    $('#wd-consent').checked = false;
    $('#wd-storage-note').textContent = '';
    ui.sizes = [];
    $('#wd-pp-sizes').value = '';
    announce('Your wardrobe was deleted.');
    render();
  });

  // ---------- add an item ----------
  $('#wd-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = $('#wd-photo').files[0];
    let photo = '';
    let colour = null;
    if (file) {
      try {
        const canvas = await ctx.fileToCanvas(file);
        photo = ctx.canvasToDataUrl(canvas);
        if ($('#wd-colour').value === 'auto') {
          const { features } = await ctx.analyzeGarmentImage(canvas, {});
          colour = dominantColour(features);
        }
      } catch (err) { $('#wd-note').textContent = err.message || 'Could not read that photo.'; return; }
    }
    const chosen = $('#wd-colour').value;
    if (chosen && chosen !== 'auto') colour = colourFromName(chosen);
    const stages = [...document.querySelectorAll('#wd-form input[name="stage"]:checked')].map((i) => i.value);
    const category = $('#wd-category').value;
    const raw = {
      name: $('#wd-name').value, category, colour, photo, stages: stages.length ? stages : ['pregnant'],
      price: $('#wd-price').value, size: $('#wd-size').value, currency: ctx.currency(),
      nursingAccess: $('#wd-nursing').value, nursingSource: $('#wd-nursing').value === 'unknown' ? undefined : 'user',
    };
    const same = findSimilar({ ...raw, id: 'new', colour }, wardrobe.list().length ? wardrobe.list() : []);
    const item = await wardrobe.add(raw);
    $('#wd-form').reset();
    $('#wd-note').textContent = same.length
      ? `Added ${item.name}. Note: ${same[0].reason} Think before buying more like it.`
      : `Added ${item.name}.`;
    announce(`${item.name} added to your wardrobe.`);
    render();
  });

  // ---------- wardrobe list ----------
  function itemCard(it) {
    const cat = CATEGORIES[it.category];
    const cpw = costPerWearOwned(it);
    const sug = suggestStages(it, { postpartumSizes: ui.sizes });
    const advice = reuseAdvice(it, { postpartumSizes: ui.sizes });
    const pp = postpartumCompatibility(it, { postpartumSizes: ui.sizes });
    const details = [
      cat.label, it.colour?.name, it.size && `size ${it.size}`,
      it.price ? priceText(it.price, it.currency) : '', `worn ${plural(it.wears, 'time')}`,
      cpw != null ? `${priceText(cpw, it.currency)} a wear so far` : '',
    ].filter(Boolean).join(' · ');
    const stageBox = (stage) => {
      const id = `st-${it.id}-${stage}`;
      const input = el('input', { type: 'checkbox', id });
      input.checked = it.stages.includes(stage);
      input.addEventListener('change', async () => {
        const next = STAGES.filter((s) => (s === stage ? input.checked : it.stages.includes(s)));
        await wardrobe.update(it.id, { stages: next.length ? next : ['pregnant'] });
        render();
      });
      return el('label', { class: 'check', for: id }, input, ` ${STAGE_LABEL[stage]}`);
    };
    const nursingSelect = el('select', { 'aria-label': `Nursing access for ${it.name}` },
      ...[['unknown', 'Not sure'], ['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']].map(([v, l]) => el('option', { value: v }, l)));
    nursingSelect.value = it.nursingAccess;
    nursingSelect.addEventListener('change', async () => { await wardrobe.update(it.id, { nursingAccess: nursingSelect.value, nursingSource: 'user' }); render(); });
    const categorySelect = el('select', { 'aria-label': `Type for ${it.name}` }, ...categoryOptions().map(([v, l]) => el('option', { value: v }, l)));
    categorySelect.value = it.category;
    categorySelect.addEventListener('change', async () => { await wardrobe.update(it.id, { category: categorySelect.value }); render(); });
    return el('li', { class: 'wd-item' },
      thumb(it.photo, it.name),
      el('div', { class: 'wd-body' },
        el('b', {}, it.name),
        el('p', { class: 'hint' }, details),
        it.nursingAccess !== 'unknown' ? el('p', { class: 'hint' }, `Nursing access: ${it.nursingAccess} (${it.nursingSource}).`) : '',
        advice ? el('p', { class: 'hint' }, advice) : '',
        pp.level !== 'unknown' ? el('p', { class: 'hint' }, `After birth: ${pp.level}. ${pp.note}`) : '',
        ...sug.suggested.map((stage) => el('p', { class: 'suggest' },
          `It looks usable when ${STAGE_LABEL[stage].toLowerCase()}. `,
          button('Mark it', async () => { await wardrobe.update(it.id, { stages: [...it.stages, stage] }); render(); }))),
        el('div', { class: 'row-actions' },
          button('Wore it today', async () => { await wardrobe.logWear(it.id); announce(`${it.name} marked as worn.`); render(); }),
          button(it.favourite ? '★ Favourite' : '☆ Favourite', async () => { await wardrobe.toggleFavourite(it.id); render(); }, { pressed: it.favourite }),
          button('Remove', async () => { await wardrobe.remove(it.id); announce(`${it.name} removed.`); render(); })),
        el('details', { class: 'edit' }, el('summary', {}, 'Edit details'),
          el('label', { class: 'mini' }, 'Type', categorySelect),
          el('label', { class: 'mini' }, 'Nursing access', nursingSelect),
          el('fieldset', { class: 'stages' }, el('legend', {}, 'Useful during'), ...STAGES.map(stageBox)))));
  }

  const slotText = (slot) => SLOT_LABEL[slot] || slot;
  const gapLine = (g) => `${slotText(g.slot)}: you have ${g.have} of ${g.need}${g.missing ? `, ${g.missing} missing` : ', enough'}.`;

  function insights(items) {
    const root = $('#wd-insights');
    if (!items.length) { root.replaceChildren(el('p', { class: 'hint' }, 'Add what you own to see gaps, repeats and what could carry over after birth.')); return; }
    const stage = $('#of-stage').value;
    const gaps = gapAnalysis(items, { stage });
    const idle = reuseOrLetGo(items).slice(0, 5);
    root.replaceChildren(
      el('h3', {}, `What is missing for ${STAGE_LABEL[stage].toLowerCase()}`),
      el('ul', {}, ...gaps.map((g) => el('li', {}, gapLine(g)))),
      el('p', { class: 'hint' }, 'The numbers are starting points. Change the stage in the Outfits tab to check another one.'),
      ...(idle.length ? [el('h3', {}, 'Not worn for a while'), el('ul', {}, ...idle.map((x) => el('li', {}, el('b', {}, x.item.name), ` ${x.advice}`)))] : []));
  }

  function render() {
    const items = wardrobe.list();
    const list = $('#wd-list');
    list.replaceChildren(...(items.length ? items.map(itemCard) : [el('li', { class: 'hint' }, 'Nothing here yet. Add what you own above.')]));
    insights(items);
    renderCapsuleFuture();
    ctx.onWardrobeChange?.(items);
  }

  // ---------- outfits ----------
  function outfitCard(o) {
    const allOwned = !o.needsPurchase;
    const room = ctx.rackRoom();
    const withPhotos = o.pieces.filter((p) => p.photo);
    const credits = o.creditCost;
    return el('li', { class: 'of-item' },
      el('div', { class: 'of-pieces' }, ...o.pieces.map((p) => el('figure', {}, thumb(p.photo, p.name), el('figcaption', {}, p.name, p.owned === false ? ' (to buy)' : '')))),
      el('p', {}, el('b', {}, describeOutfit(o))),
      el('ul', { class: 'hint-list' }, ...o.reasons.map((r) => el('li', {}, r))),
      el('div', { class: 'row-actions' },
        button('Wear this today', async () => {
          await wardrobe.saveOutfit({ pieces: o.pieces.map((p) => p.id), occasion: $('#of-occasion').value });
          announce('Outfit saved to your history and wear counts updated.');
          render();
        }, { disabled: !allOwned, title: allOwned ? '' : 'Some pieces are not yours yet' }),
        button(credits ? `Add to the try-on rack (${plural(credits, 'credit')} to render all)` : 'No photos to try on', async () => {
          // Added in order, so the last piece of the outfit is the one Try it on runs for first.
          const added = [];
          for (const p of withPhotos.slice(0, room)) {
            const piece = await ctx.addToRack({ dataUrl: p.photo, title: p.name, category: p.category, price: p.price, profile: p.profile });
            if (piece) added.push(piece);
          }
          announce(`${plural(added.length, 'piece')} added to the try-on rack. Nothing is spent until you press Try it on, and that tries on one piece at a time.`);
        }, { disabled: !credits || room === 0, title: 'Rendering is optional. In step 2, Try it on tries one piece at a time, and each one uses one credit.' })));
  }

  $('#of-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const pool = [...wardrobe.list(), ...shopping.list()];
    const temp = $('#of-temp').value === '' ? null : Number($('#of-temp').value);
    const budget = $('#of-budget').value === '' ? Infinity : Number($('#of-budget').value);
    const out = suggestOutfits(pool, {
      occasion: $('#of-occasion').value, stage: $('#of-stage').value, tempC: temp, budget,
      prefs: { ethnic: $('#of-ethnic').value, modesty: $('#of-modesty').value, comfort: $('#of-comfort').value },
    });
    const list = $('#of-list');
    if (!out.length) {
      const why = wardrobe.list().length
        ? 'Nothing in your wardrobe is marked for this occasion, stage and weather. Add pieces or change a setting.'
        : 'Add some of what you own in the Wardrobe tab first.';
      list.replaceChildren(el('li', { class: 'hint' }, why));
    } else list.replaceChildren(...out.map(outfitCard));
    announce(out.length ? `${plural(out.length, 'outfit')} suggested.` : 'No outfits found.');
    insights(wardrobe.list());
  });
  $('#of-stage').addEventListener('change', () => insights(wardrobe.list()));

  // ---------- capsule ----------
  function renderCapsuleFuture() {
    const items = wardrobe.list();
    const root = $('#cp-future');
    if (!items.length) { root.replaceChildren(el('p', { class: 'hint' }, 'Add what you own to see what you will need in the next stages and seasons.')); return; }
    const future = futureRequirements(items, { from: 'pregnant' });
    const seasons = seasonalPlan(items, { stage: $('#cp-stage').value });
    root.replaceChildren(
      el('ul', {}, ...future.map((f) => el('li', {}, el('b', {}, STAGE_LABEL[f.stage]), `: ${f.missing ? f.gaps.filter((g) => g.missing).map((g) => `${g.missing} ${slotText(g.slot)}`).join(', ') + ' short' : 'you have enough'}.`))),
      el('ul', {}, ...seasons.map((s) => el('li', {}, el('b', {}, BAND_LABEL[s.band]), `: ${s.missing ? s.gaps.filter((g) => g.missing).map((g) => `${g.missing} ${slotText(g.slot)}`).join(', ') + ' short' : 'covered'}.`))),
      el('p', { class: 'hint' }, 'Counts start from common defaults and only look at what you have added here.'));
  }
  $('#cp-stage').addEventListener('change', renderCapsuleFuture);

  $('#cp-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const budget = $('#cp-budget').value === '' ? Infinity : Number($('#cp-budget').value);
    const stage = $('#cp-stage').value;
    const candidates = shopping.list();
    const root = $('#cp-result');
    if (!candidates.length) { root.replaceChildren(el('p', { class: 'hint' }, 'Your shopping list is empty. Add products in the Add a product tab first.')); return; }
    const r = planCapsule({ owned: wardrobe.list(), candidates, stage, budget, postpartumSizes: ui.sizes });
    const total = r.picks[0] ? priceText(r.total, r.picks[0].currency) : '';
    root.replaceChildren(
      r.picks.length
        ? el('div', {},
          el('p', { class: 'headline' }, `Buy ${r.picks.map((p) => p.name).join(', ')}${total ? ` for ${total}` : ''}.`),
          el('ul', {}, ...r.picks.map((p) => el('li', {}, el('b', {}, p.name), ` ${priceText(p.price, p.currency)}${p.why.length ? `: ${p.why.join(', ')}` : ''}.`))))
        : el('p', { class: 'headline' }, 'Nothing on the list fills a gap within this budget.'),
      el('h3', {}, 'Where that leaves you'),
      el('ul', {}, ...r.gaps.map((g) => el('li', {}, gapLine(g)))),
      r.stillMissing.length ? el('p', {}, `Still missing: ${r.stillMissing.map((m) => `${m.missing} ${slotText(m.slot)}`).join(', ')}.`) : el('p', {}, 'Every gap is covered.'),
      r.rejected.length ? el('details', {}, el('summary', {}, 'Left out'), el('ul', {}, ...r.rejected.map((x) => el('li', {}, el('b', {}, x.item.name), `: ${x.reason}.`)))) : '',
      el('p', { class: 'hint' }, r.note));
    announce(r.picks.length ? `Capsule plan ready: ${plural(r.picks.length, 'piece')}.` : 'No pieces fit the plan.');
  });

  return {
    render, restore, postpartumSizes: () => ui.sizes,
    addOwned: async (item) => { const saved = await wardrobe.add(item); render(); return saved; },
  };
}
