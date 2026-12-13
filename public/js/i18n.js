// Translation by English text. The English wording is the key, so a missing translation shows the
// English text and nothing ever breaks. Locale files hold { "English text": "translation" }.

export const LOCALES = { en: 'English', hi: 'हिन्दी', bn: 'বাংলা' };
export const DEFAULT_LOCALE = 'en';
export const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

export function interpolate(text, vars) {
  return vars ? String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m)) : String(text);
}

/** dicts: { hi: { "Try it on": "..." }, bn: {...} }. English needs no dictionary. */
export function createTranslator(dicts = {}, locale = DEFAULT_LOCALE) {
  let current = LOCALES[locale] ? locale : DEFAULT_LOCALE;
  const lookup = (text) => {
    const key = norm(text);
    const hit = current === DEFAULT_LOCALE ? undefined : dicts[current]?.[key];
    return typeof hit === 'string' && hit.trim() ? hit : undefined;
  };
  return {
    get locale() { return current; },
    setLocale(next) { current = LOCALES[next] ? next : DEFAULT_LOCALE; },
    addDictionary(code, dict) { dicts[code] = { ...(dicts[code] || {}), ...dict }; },
    has: (text) => lookup(text) !== undefined,
    // Translate one string. Surrounding whitespace is kept, and {name} placeholders are filled in.
    t(text, vars) {
      const s = String(text ?? '');
      const hit = lookup(s);
      if (hit === undefined) return interpolate(s, vars);
      const lead = /^\s*/.exec(s)[0];
      const trail = /\s*$/.exec(s)[0];
      return interpolate(`${lead}${hit}${trail}`, vars);
    },
  };
}

// ---------- DOM ----------

const ATTRS = ['placeholder', 'aria-label', 'title', 'alt'];
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'NOSCRIPT']);
const originals = new WeakMap();

// Visit the elements and text nodes under root. A rejected element hides its whole subtree.
const FILTER_ACCEPT = 1;
const FILTER_REJECT = 2;
const FILTER_SKIP = 3;
const translatableFilter = {
  acceptNode(node) {
    if (node.nodeType === 1) {
      return SKIP.has(node.tagName) || node.hasAttribute?.('data-no-i18n') ? FILTER_REJECT : FILTER_ACCEPT;
    }
    return norm(node.nodeValue) ? FILTER_ACCEPT : FILTER_SKIP;
  },
};

function eachTranslatable(root, fn) {
  const doc = root.ownerDocument || document;
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */ | 1 /* SHOW_ELEMENT */, translatableFilter);
  for (let n = walker.currentNode; n; n = walker.nextNode()) {
    if (n.nodeType === 1) fn(n, 'attr');
    else if (n.nodeType === 3) fn(n, 'text');
  }
}

/** Translate a subtree in place. English is remembered so switching back (or to another language) works. */
export function translateTree(root, tr) {
  if (!root) return;
  const apply = (node, kind) => {
    if (kind === 'text') {
      const rec = originals.get(node);
      const english = rec && rec.shown === node.nodeValue ? rec.english : node.nodeValue;
      const shown = tr.t(english);
      if (shown !== node.nodeValue) node.nodeValue = shown;
      originals.set(node, { english, shown });
    } else {
      for (const a of ATTRS) {
        if (!node.hasAttribute(a)) continue;
        const key = `${a}`;
        const rec = originals.get(node)?.[key];
        const current = node.getAttribute(a);
        const english = rec && rec.shown === current ? rec.english : current;
        const shown = tr.t(english);
        if (shown !== current) node.setAttribute(a, shown);
        originals.set(node, { ...(originals.get(node) || {}), [key]: { english, shown } });
      }
    }
  };
  eachTranslatable(root, apply);
}

/** Keep newly rendered text translated too. Returns a function that stops watching. */
export function watchTranslations(root, tr, { schedule = (f) => requestAnimationFrame(f) } = {}) {
  let queued = new Set();
  let pending = false;
  const flush = () => {
    pending = false;
    const nodes = [...queued];
    queued = new Set();
    for (const n of nodes) if (n.isConnected) translateTree(n.nodeType === 3 ? n.parentNode : n, tr);
  };
  const observer = new MutationObserver((records) => {
    if (tr.locale === DEFAULT_LOCALE) return;
    for (const r of records) {
      if (r.type === 'characterData') queued.add(r.target);
      for (const added of r.addedNodes) queued.add(added);
    }
    if (queued.size && !pending) { pending = true; schedule(flush); }
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  return () => observer.disconnect();
}

export async function loadDictionary(code, base = 'locales') {
  if (code === DEFAULT_LOCALE) return {};
  const res = await fetch(`${base}/${code}.json`);
  if (!res.ok) throw new Error(`Could not load ${code}.`);
  const json = await res.json();
  const { _meta, ...dict } = json;
  return dict;
}

export function pickLocale(saved, languages = []) {
  if (LOCALES[saved]) return saved;
  for (const l of languages) {
    const code = String(l).slice(0, 2).toLowerCase();
    if (LOCALES[code]) return code;
  }
  return DEFAULT_LOCALE;
}
