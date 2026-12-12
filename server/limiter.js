// Sliding-window limiter. Callers wait in order for a slot instead of hitting the API's 429.
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createLimiter({ max, windowMs, now = Date.now, sleep = realSleep }) {
  const taken = []; // times of the slots used in the current window
  let queue = Promise.resolve();

  async function next() {
    for (;;) {
      const t = now();
      while (taken.length && t - taken[0] >= windowMs) taken.shift();
      if (taken.length < max) { taken.push(t); return; }
      await sleep(windowMs - (t - taken[0]));
    }
  }

  return function take() {
    queue = queue.then(next);
    return queue;
  };
}
