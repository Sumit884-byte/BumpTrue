// Starts the wardrobe, outfit, capsule, product and size chart panels. app.js hands over what they need.
import { $ } from './ui/dom.js';
import { createWardrobe } from './core/wardrobe.js';
import { createShoppingList } from './core/shopping.js';
import { createLateBackend } from './storage.js';
import { initWardrobe } from './ui/wardrobe-ui.js';
import { initShop } from './ui/shop-ui.js';
import { initCharts } from './ui/charts-ui.js';

// Tabs: arrow keys move between them, Home and End jump, and only the open one is in the tab order.
function initTabs() {
  const tabs = [...document.querySelectorAll('#platform [role="tab"]')];
  const select = (tab, focus = false) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      $(`#${t.getAttribute('aria-controls')}`).hidden = !on;
    }
    if (focus) tab.focus();
  };
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(tab);
      const next = { ArrowRight: tabs[(i + 1) % tabs.length], ArrowLeft: tabs[(i - 1 + tabs.length) % tabs.length], Home: tabs[0], End: tabs[tabs.length - 1] }[e.key];
      if (next) { e.preventDefault(); select(next, true); }
    });
  });
  return select;
}

export async function initPlatform(ctx) {
  const late = createLateBackend();
  const wardrobe = createWardrobe(late);
  const shopping = createShoppingList();
  const api = { ...ctx, wardrobe, late, shopping };
  initTabs();
  const wd = initWardrobe({ ...api, addOwned: undefined });
  api.addOwned = (item) => wd.addOwned(item);
  initShop(api);
  await initCharts(api);
  await wd.restore();
  wd.render();
  return { wardrobe, shopping };
}
