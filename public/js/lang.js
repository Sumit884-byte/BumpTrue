// Language switching: Hindi and Bengali packs, with English as the fallback for anything missing.
import { $ } from './ui/dom.js';
import {
  createTranslator, translateTree, watchTranslations, loadDictionary, pickLocale, LOCALES, DEFAULT_LOCALE,
} from './i18n.js';

const KEY = 'bumptrue.lang';
const ENGLISH_TITLE = document.title; // the tab title is outside <body>, so it is translated separately
export const tr = createTranslator({}, DEFAULT_LOCALE);

export function announce(message) {
  const live = $('#live');
  if (!live) return;
  live.textContent = '';
  // A change of text is what screen readers announce, so clear first and set on the next turn.
  setTimeout(() => { live.textContent = message; }, 30);
}

async function apply(code, { announceIt = false } = {}) {
  if (code !== DEFAULT_LOCALE) {
    try { tr.addDictionary(code, await loadDictionary(code)); } catch {
      code = DEFAULT_LOCALE; // the pack could not be loaded: stay in English
      announce('The language pack could not be loaded, so the page stays in English.');
    }
  }
  tr.setLocale(code);
  document.documentElement.lang = code;
  $('#language').value = code;
  translateTree(document.body, tr);
  document.title = tr.t(ENGLISH_TITLE);
  try { localStorage.setItem(KEY, code); } catch { /* the choice just will not be remembered */ }
  if (announceIt) announce(tr.t('Language changed.'));
}

export async function initLanguage() {
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* ignore */ }
  const select = $('#language');
  select.addEventListener('change', () => apply(select.value, { announceIt: true }));
  watchTranslations(document.body, tr);
  await apply(pickLocale(saved, navigator.languages || [navigator.language]));
  return { apply, locales: LOCALES };
}
