// robots.txt: the site's own statement of what automated tools may read. We honour it.
// 4xx means "no rules", 5xx means "assume closed", as search engines do.

export function parseRobots(text) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((key === 'allow' || key === 'disallow') && cur) {
      cur.rules.push({ allow: key === 'allow', path: value });
      lastWasAgent = false;
    } else lastWasAgent = false;
  }
  return groups;
}

function toRegex(path) {
  const anchored = path.endsWith('$');
  const body = (anchored ? path.slice(0, -1) : path).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

export function isAllowed(groups, userAgent, path) {
  const ua = String(userAgent).toLowerCase();
  const specific = groups.filter((g) => g.agents.some((a) => a !== '*' && ua.includes(a)));
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes('*'));
  let best = null;
  for (const g of chosen) {
    for (const r of g.rules) {
      if (r.path === '') continue; // "Disallow:" with nothing means allow everything
      if (!toRegex(r.path).test(path)) continue;
      // Longest match wins, and Allow beats Disallow when they are equally specific.
      if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
    }
  }
  return best ? best.allow : true;
}

export function createRobotsChecker({ fetcher, userAgent, ttlMs = 3_600_000, now = () => Date.now(), max = 200 }) {
  const cache = new Map();
  return async function allowed(url) {
    const u = new URL(url);
    const key = u.origin;
    const hit = cache.get(key);
    let groups;
    if (hit && now() - hit.at < ttlMs) groups = hit.groups;
    else {
      try {
        const res = await fetcher(`${key}/robots.txt`, { maxBytes: 200_000, timeoutMs: 5000, accept: /^text\//, headers: { 'User-Agent': userAgent } });
        if (res.status >= 500) groups = [{ agents: ['*'], rules: [{ allow: false, path: '/' }] }];
        else if (res.status >= 400) groups = [];
        else groups = parseRobots(res.body.toString('utf8'));
      } catch (err) {
        if (err.code === 'WRONG_TYPE' || err.code === 'TOO_LARGE') groups = [];
        else throw err;
      }
      if (cache.size >= max) cache.delete(cache.keys().next().value);
      cache.set(key, { at: now(), groups });
    }
    return isAllowed(groups, userAgent, `${u.pathname}${u.search}`);
  };
}
