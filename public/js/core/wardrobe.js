// The shopper's wardrobe: items, wear history, outfits, and the checks that use them.
// Pure and storage-agnostic. Nothing is written to a backend until the shopper consents.
import { CATEGORIES, DEFAULT_NEEDS, STAGES } from './taxonomy.js';
import { hueDistance } from './colour.js';

const clean = (v, max = 120) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : null; };

export function normalizeItem(raw = {}, { now = () => new Date() } = {}) {
  const category = CATEGORIES[raw.category] ? raw.category : 'top';
  const base = CATEGORIES[category];
  const stages = Array.isArray(raw.stages) ? raw.stages.filter((s) => STAGES.includes(s)) : [];
  return {
    id: clean(raw.id, 80) || `w_${now().getTime().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: clean(raw.name, 80) || base.label,
    category,
    colour: raw.colour && Number.isFinite(raw.colour.h) ? raw.colour : null,
    photo: typeof raw.photo === 'string' && raw.photo.startsWith('data:image/') ? raw.photo : '',
    price: num(raw.price),
    currency: clean(raw.currency, 3).toUpperCase(),
    size: clean(raw.size, 12),
    wears: Math.max(0, Math.floor(num(raw.wears) ?? 0)),
    lastWorn: /^\d{4}-\d{2}-\d{2}$/.test(raw.lastWorn || '') ? raw.lastWorn : '',
    addedAt: /^\d{4}-\d{2}-\d{2}/.test(raw.addedAt || '') ? raw.addedAt.slice(0, 10) : now().toISOString().slice(0, 10),
    favourite: !!raw.favourite,
    occasions: Array.isArray(raw.occasions) && raw.occasions.length ? raw.occasions : base.occasions,
    warmth: [1, 2, 3].includes(raw.warmth) ? raw.warmth : base.warmth,
    length: ['mini', 'knee', 'midi', 'maxi'].includes(raw.length) ? raw.length : '',
    stages: stages.length ? stages : ['pregnant'],
    nursingAccess: ['yes', 'maybe', 'no', 'unknown'].includes(raw.nursingAccess) ? raw.nursingAccess : (base.nursingDefault || 'unknown'),
    nursingSource: ['user', 'product text', 'category'].includes(raw.nursingSource) ? raw.nursingSource : (base.nursingDefault ? 'category' : 'user'),
    profile: raw.profile && typeof raw.profile === 'object' ? raw.profile : null,
    notes: clean(raw.notes, 300),
    owned: raw.owned !== false,
  };
}

// ---------- storage with consent ----------

export function createMemoryBackend() {
  const stores = { items: new Map(), outfits: new Map(), meta: new Map() };
  return {
    async getAll(name) { return [...stores[name].values()]; },
    async put(name, value) { stores[name].set(value.id, structuredClone(value)); },
    async delete(name, id) { stores[name].delete(id); },
    async clear() { for (const m of Object.values(stores)) m.clear(); },
  };
}

/**
 * persist: false until consent is given. Without consent everything lives in memory for the page only.
 * Consent can be withdrawn, which erases what was saved on the device.
 */
export function createWardrobe(backend, { now = () => new Date() } = {}) {
  let items = [];
  let outfits = [];
  let consent = false;
  let settings = {}; // her own answers, such as the sizes she might wear after birth
  const write = (store, value) => (consent && backend ? backend.put(store, value) : Promise.resolve());
  const today = () => now().toISOString().slice(0, 10);

  return {
    get consent() { return consent; },

    /** Load what was saved earlier. Only meaningful after the shopper has opted in on this device. */
    async load() {
      if (!backend) return;
      items = (await backend.getAll('items')).map((i) => normalizeItem(i, { now }));
      outfits = await backend.getAll('outfits');
      const meta = await backend.getAll('meta');
      consent = meta.some((m) => m.id === 'consent' && m.value === true);
      settings = Object.fromEntries(meta.filter((m) => m.id.startsWith('setting:')).map((m) => [m.id.slice(8), m.value]));
    },

    async setConsent(on) {
      if (on === consent) return;
      consent = !!on;
      if (!backend) return;
      if (consent) {
        await backend.put('meta', { id: 'consent', value: true });
        for (const i of items) await backend.put('items', i);
        for (const o of outfits) await backend.put('outfits', o);
        for (const [k, v] of Object.entries(settings)) await backend.put('meta', { id: `setting:${k}`, value: v });
      } else {
        await backend.clear();
      }
    },

    getSetting: (key, fallback = null) => (key in settings ? settings[key] : fallback),
    async setSetting(key, value) {
      settings = { ...settings, [key]: value };
      if (consent && backend) await backend.put('meta', { id: `setting:${key}`, value });
    },

    list: () => items.map((i) => ({ ...i })),
    outfits: () => outfits.map((o) => ({ ...o })),
    get: (id) => items.find((i) => i.id === id) || null,

    async add(raw) {
      const item = normalizeItem(raw, { now });
      items = [...items.filter((i) => i.id !== item.id), item];
      await write('items', item);
      return item;
    },

    async update(id, patch) {
      const cur = items.find((i) => i.id === id);
      if (!cur) return null;
      const next = normalizeItem({ ...cur, ...patch, id }, { now });
      items = items.map((i) => (i.id === id ? next : i));
      await write('items', next);
      return next;
    },

    async remove(id) {
      items = items.filter((i) => i.id !== id);
      if (consent && backend) await backend.delete('items', id);
    },

    async logWear(id, date = today()) {
      const cur = items.find((i) => i.id === id);
      if (!cur) return null;
      return this.update(id, { wears: cur.wears + 1, lastWorn: date > cur.lastWorn ? date : cur.lastWorn });
    },

    async toggleFavourite(id) {
      const cur = items.find((i) => i.id === id);
      return cur ? this.update(id, { favourite: !cur.favourite }) : null;
    },

    async saveOutfit({ pieces, occasion = '', note = '' }, date = today()) {
      const outfit = {
        id: `o_${now().getTime().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        date, occasion, note: clean(note, 200), pieces: pieces.map((p) => (typeof p === 'string' ? p : p.id)),
      };
      outfits = [...outfits, outfit];
      await write('outfits', outfit);
      for (const id of outfit.pieces) await this.logWear(id, date);
      return outfit;
    },

    /** Everything the shopper has stored, as JSON they can keep. */
    exportJson: () => JSON.stringify({ exportedAt: now().toISOString(), items, outfits, settings }, null, 2),

    /** Remove everything, in memory and on the device. */
    async deleteAll() {
      items = [];
      outfits = [];
      settings = {};
      if (backend) await backend.clear();
      consent = false;
    },
  };
}

// ---------- checks on a list of items ----------

export function costPerWearOwned(item) {
  if (!(item.price > 0)) return null;
  return +(item.price / Math.max(1, item.wears)).toFixed(2);
}

const colourClose = (a, b) => {
  if (!a || !b) return 0.5;
  if (a.name === b.name) return 1;
  if (a.s < 0.15 || b.s < 0.15) return a.name === b.name ? 1 : 0;
  return hueDistance(a.h, b.h) <= 20 && Math.abs(a.v - b.v) < 0.3 ? 0.8 : 0;
};

const words = (s) => new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
const overlap = (a, b) => {
  const [x, y] = [words(a), words(b)];
  if (!x.size || !y.size) return 0;
  return [...x].filter((w) => y.has(w)).length / Math.min(x.size, y.size);
};

/** Pieces she already owns that look like this one, so she can think before buying another. */
export function findSimilar(candidate, items) {
  const out = [];
  for (const it of items) {
    if (it.owned === false || it.id === candidate.id) continue;
    if (it.category !== candidate.category) continue;
    const colour = colourClose(it.colour, candidate.colour);
    const name = overlap(it.name, candidate.name);
    const score = 0.5 + 0.35 * colour + 0.15 * name;
    if (colour > 0 && score >= 0.75) {
      out.push({
        item: it, score: +score.toFixed(2),
        reason: `You already own ${it.name}, a ${it.colour?.name ?? ''} ${CATEGORIES[it.category].label.toLowerCase()}${it.wears ? ` you have worn ${it.wears} time${it.wears === 1 ? '' : 's'}` : ''}.`.replace(/\s+/g, ' '),
      });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

const suitsStage = (item, stage) => item.stages.includes(stage);
const suitsBand = (item, band) => (band === 'hot' ? item.warmth <= 2 : band === 'cool' ? item.warmth >= 2 || item.category === 'dupatta' : true);

/**
 * Where the wardrobe falls short for a stage. `needs` are starting counts she can change.
 * Run it for the next stage to see what to plan ahead for.
 */
export function gapAnalysis(items, { stage = 'pregnant', needs = DEFAULT_NEEDS[stage], band = 'mild' } = {}) {
  const owned = items.filter((i) => i.owned !== false);
  return Object.entries(needs).map(([slot, need]) => {
    const have = owned.filter((i) => CATEGORIES[i.category].slot === slot && suitsStage(i, stage) && suitsBand(i, band)
      && (stage !== 'nursing' || slot === 'bottom' || slot === 'outer' || i.nursingAccess === 'yes' || i.nursingAccess === 'maybe')).length;
    return { slot, need, have, missing: Math.max(0, need - have), stage };
  });
}

/** Pieces she has not worn for a while and that will not carry over, as gentle suggestions only. */
export function reuseOrLetGo(items, { now = new Date(), days = 60 } = {}) {
  const today = new Date(now).getTime();
  const out = [];
  for (const it of items) {
    if (it.owned === false || it.favourite) continue;
    const since = it.lastWorn || it.addedAt;
    const idle = Math.floor((today - new Date(`${since}T00:00:00Z`).getTime()) / 86_400_000);
    if (idle < days) continue;
    const carries = it.stages.length > 1 || it.nursingAccess === 'yes';
    out.push({
      item: it, idleDays: idle,
      advice: carries
        ? `Not worn for ${idle} days, but it can carry over to another stage. Keep it in mind before buying more.`
        : `Not worn for ${idle} days. Consider swapping, selling or donating it. We do not have resale or rental prices.`,
      action: carries ? 'keep' : 'let-go',
    });
  }
  return out.sort((a, b) => b.idleDays - a.idleDays);
}
