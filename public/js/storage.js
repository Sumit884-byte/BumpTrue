// IndexedDB backend for the wardrobe. It is only created when the shopper opts in, and it holds
// only what the wardrobe module writes to it: items (with photos), outfits and the consent flag.

const STORES = ['items', 'outfits', 'meta'];

const wrap = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error('Storage failed.'));
});

export function indexedDbAvailable() {
  try { return typeof indexedDB !== 'undefined' && indexedDB !== null; } catch { return false; }
}

/**
 * The wardrobe is created before the shopper decides anything. This stand-in does nothing until a real
 * backend is attached, which only happens after she has agreed to save on this device.
 */
export function createLateBackend() {
  let real = null;
  return {
    get attached() { return !!real; },
    attach(backend) { real = backend; },
    detach() { try { real?.close?.(); } catch { /* already closed */ } real = null; },
    getAll: async (n) => (real ? real.getAll(n) : []),
    put: async (n, v) => { if (real) await real.put(n, v); },
    delete: async (n, id) => { if (real) await real.delete(n, id); },
    clear: async () => { if (real) await real.clear(); },
  };
}

export async function createIdbBackend(name = 'bumptrue-wardrobe') {
  if (!indexedDbAvailable()) return null;
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => { for (const s of STORES) open.result.createObjectStore(s, { keyPath: 'id' }); };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error || new Error('Could not open storage.'));
    open.onblocked = () => reject(new Error('Storage is blocked by another tab.'));
  });
  const store = (n, mode) => db.transaction(n, mode).objectStore(n);
  return {
    getAll: (n) => wrap(store(n, 'readonly').getAll()),
    put: (n, value) => wrap(store(n, 'readwrite').put(value)),
    delete: (n, id) => wrap(store(n, 'readwrite').delete(id)),
    async clear() { for (const n of STORES) await wrap(store(n, 'readwrite').clear()); },
    close: () => db.close(),
  };
}

export async function deleteDatabase(name = 'bumptrue-wardrobe') {
  if (!indexedDbAvailable()) return;
  await new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}
