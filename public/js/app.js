import {
  loadBodyModel, analyze, measureOf, imageStats, fileToCanvas, loadCanvas,
  canvasToDataUrl, cropToBody, drawWithLines,
} from './vision.js';
import { photoChecks } from './core/photo.js';
import { compareShape, chooseLegRef } from './core/shape.js';
import { planSizes } from './core/sizes.js';
import { rankRack, explainBest, PRIORITIES, MAX_RACK } from './core/rack.js';
import { fitSegments, roomAt, usableWeeks } from './core/timeline.js';
import { costPerWear, bestBasket, money, CURRENCIES } from './core/cost.js';
import { slimWarp } from './sim.js';
import { $, el } from './ui/dom.js';
import { buildViewer } from './ui/viewer.js';
import { renderTape } from './ui/tape.js';
import { renderReport } from './ui/report.js';

const newSessionId = () => (crypto.randomUUID ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''));
const api = (path) => `${window.BUMPTRUE_API ? `${window.BUMPTRUE_API}/` : ''}api/${path}`;
const sec = (ms) => `${(ms / 1000).toFixed(1)} s`;

const state = {
  sessionId: newSessionId(),
  status: null,
  person: null, // { canvas, analysis }
  rack: [], // [{ dataUrl, title, type, stretch, price, perWeek, sample? }]
  results: null, // rack results, kept so the ranking updates when her measurements change
  single: null, // { garment, run } after a one-piece try-on
  sample: null, // set while a saved sample run is shown
  chart: null,
  busy: false,
};

// ---------- Status + consent ----------
async function loadStatus() {
  const pill = $('#mode-pill');
  if (!state.status) { pill.hidden = false; pill.textContent = 'Connecting…'; }
  try {
    state.status = await (await fetch(api('status'))).json();
  } catch {
    state.status = { mode: 'offline' };
  }
  pill.hidden = false;
  pill.classList.remove('mock');
  if (state.status.mode === 'live') {
    pill.textContent = state.status.credits != null ? `Live · ${state.status.credits} credits left` : 'Live try-on';
  } else {
    pill.textContent = state.status.mode === 'mock' ? 'Mock mode · no API key' : 'Server offline';
    pill.classList.add('mock');
  }
  $('#access-wrap').hidden = !state.status.accessCodeRequired;
  keepAccessFieldReachable();
  const dev = state.status.mode === 'mock' || new URLSearchParams(location.search).has('dev');
  $('#dev-panel').hidden = !dev;
  state.dev = dev;
  updateTryButton();
}

// The code field sits in the consent step. If she left that step without a code (skipped it, or a
// sleeping backend answered late), move the field next to the try-on button.
function keepAccessFieldReachable() {
  const wrap = $('#access-wrap');
  if ($('#consent').hidden && $('#consent').contains(wrap) && !$('#access-code').value.trim()) {
    $('#tryon-go').parentElement.before(wrap);
  }
}

function wireConsent() {
  const update = () => { $('#consent-go').disabled = !($('#c-adult').checked && $('#c-photo').checked); };
  $('#c-adult').addEventListener('change', update);
  $('#c-photo').addEventListener('change', update);
  $('#consent-go').addEventListener('click', () => {
    $('#consent').hidden = true;
    $('#app').hidden = false;
    keepAccessFieldReachable();
    $('#person-file').focus();
    showModelStatus('Loading the body model (about 19 MB, first time only)…');
    loadBodyModel()
      .then(() => hideModelStatus())
      .catch(() => showModelStatus('Could not load the body model. Check your connection and reload.'));
  });
}

function showModelStatus(text) { const s = $('#model-status'); s.hidden = false; s.textContent = text; }
function hideModelStatus() { $('#model-status').hidden = true; }

// ---------- Photo check ----------
function renderChecks(list, checks) {
  list.replaceChildren(...checks.map((c) => {
    const cls = c.ok ? 'ok' : c.level;
    const icon = c.ok ? '✓' : c.level === 'warn' ? '!' : '✕';
    return el('li', { class: cls }, el('span', { class: 'ico', 'aria-hidden': 'true' }, icon), el('span', {}, c.message));
  }));
}

async function onPersonFile(file) {
  state.person = null;
  updateTryButton();
  const list = $('#photo-checks');
  list.replaceChildren();
  try {
    const canvas = await fileToCanvas(file);
    showPreview(canvas, null);
    showModelStatus('Checking your photo…');
    const analysis = await analyze(canvas);
    hideModelStatus();
    const result = photoChecks(analysis.poses, imageStats(canvas));
    let measure = null;
    if (result.ok) {
      try {
        measure = measureOf(analysis, chooseLegRef(analysis.raw[0]));
      } catch {
        result.ok = false;
        result.checks.push({ id: 'outline', ok: false, level: 'block', message: 'We could not trace your outline. Try a plainer background.' });
      }
    }
    renderChecks(list, result.checks);
    showPreview(canvas, measure && drawWithLines(canvas, measure, analysis.masks[0].width));
    if (result.ok) state.person = { canvas, analysis };
  } catch (err) {
    hideModelStatus();
    renderChecks(list, [{ ok: false, level: 'block', message: err.message || 'Could not read that photo.' }]);
  }
  updateTryButton();
}

function showPreview(canvas, withLines) {
  const prev = $('#person-preview');
  const src = withLines || canvas;
  prev.width = src.width;
  prev.height = src.height;
  prev.getContext('2d').drawImage(src, 0, 0);
  prev.hidden = false;
  $('#person-drop-text').hidden = true;
}

// Short labels: these selects are narrow.
const STRETCH_LABEL = { none: 'Little stretch', some: 'Some stretch', high: 'Very stretchy' };
const TYPE_LABEL = { dress: 'Dress', top: 'Top', overBump: 'Over-bump bottoms', underBump: 'Under-bump bottoms' };

async function onGarmentFiles(files) {
  const room = MAX_RACK - state.rack.length;
  const problems = files.length > room ? [`A rack holds ${MAX_RACK} pieces, so we left out the last ${files.length - room}.`] : [];
  for (const file of files.slice(0, room)) {
    try {
      const canvas = await fileToCanvas(file);
      state.rack.push({
        dataUrl: canvasToDataUrl(canvas),
        title: file.name.replace(/\.[a-z]+$/i, '').replace(/[-_]+/g, ' ').slice(0, 120),
        type: 'dress',
        stretch: 'some',
        price: '',
        perWeek: '2',
      });
    } catch (err) {
      problems.push(`${file.name}: ${err.message || 'could not read that image.'}`);
    }
  }
  $('#garment-error').textContent = problems.join(' ');
  $('#garment-error').hidden = !problems.length;
  renderRackList();
}

function renderRackList() {
  const select = (label, options, value, onChange) => {
    const s = el('select', { 'aria-label': label }, ...Object.entries(options).map(([v, t]) => el('option', { value: v }, t)));
    s.value = value;
    s.addEventListener('change', () => { onChange(s.value); renderPlan(); });
    return s;
  };
  const number = (label, value, attrs, onChange) => {
    const i = el('input', { type: 'number', inputmode: 'decimal', ...attrs });
    i.value = value;
    i.addEventListener('input', () => { onChange(i.value); renderPlan(); });
    return el('label', { class: 'mini' }, label, i);
  };
  $('#rack-list').replaceChildren(...state.rack.map((g) => {
    const name = el('input', { type: 'text', maxlength: '120', 'aria-label': 'Garment name', placeholder: 'Garment name' });
    name.value = g.title;
    name.addEventListener('input', () => { g.title = name.value; renderPlan(); });
    const remove = el('button', { type: 'button', class: 'rack-remove', 'aria-label': `Remove ${garmentName(g)}` }, 'Remove');
    remove.addEventListener('click', () => {
      state.rack = state.rack.filter((x) => x !== g);
      renderRackList();
    });
    return el('li', { class: 'rack-item' },
      el('img', { src: g.dataUrl, alt: '' }),
      el('div', { class: 'fields' }, el('div', { class: 'name-row' }, name, remove),
        select('Garment type', TYPE_LABEL, g.type, (v) => { g.type = v; }),
        select('Fabric', STRETCH_LABEL, g.stretch, (v) => { g.stretch = v; }),
        number('Price', g.price, { min: '0', step: 'any', placeholder: 'optional' }, (v) => { g.price = v; }),
        number('Wears a week', g.perWeek, { min: '0', max: '14', step: 'any' }, (v) => { g.perWeek = v; })));
  }));
  $('#currency-wrap').hidden = !state.rack.length;
  $('#garment-file').closest('.drop').hidden = state.rack.length >= MAX_RACK;
  $('#garment-drop-text').textContent = state.rack.length ? 'Add another piece' : 'Choose product photos';
  updateTryButton();
  renderPlan();
}

const garmentName = (g) => g.title.trim() || 'Maternity garment';

function updateTryButton() {
  const n = state.rack.length;
  const ready = state.status && state.person && n && !state.busy;
  $('#tryon-go').disabled = !ready;
  $('#tryon-go').textContent = n > 1 ? `Try on all ${n}` : 'Try it on';
  $('#tryon-hint').textContent = state.busy ? 'Working…'
    : !state.person ? 'Add a photo that passes the check.'
      : !n ? 'Add a garment photo.'
        : !state.status ? 'Connecting to the try-on server…'
          : n > 1 ? `Uses ${n} try-on credits, one per piece.` : 'Uses one try-on credit. If the shape check fails we try once more.';
}

// ---------- Try-on + shape check ----------
async function callTryOn(personCanvas, garment, attempt) {
  if (garment.sample) return { ...garment.sample, cached: true };
  const res = await fetch(api('tryon'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Session-Id': state.sessionId,
      ...(state.status?.accessCodeRequired ? { 'X-Access-Code': $('#access-code').value.trim() } : {}),
    },
    body: JSON.stringify({
      person: canvasToDataUrl(personCanvas),
      garment: garment.dataUrl,
      title: garmentName(garment),
      consent: true,
      attempt,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Try-on failed (${res.status}).`);
  return body;
}

function simFor(attempt, index) {
  if ($('#dev-panel').hidden) return null;
  const mode = $('#sim-mode').value;
  if (mode === 'all' || (attempt === 1 && (mode === 'first' || (mode === 'alternate' && index % 2 === 1)))) return Number($('#sim-strength').value);
  return null;
}

async function shapeCheck(base, resultCanvas) {
  let analysis = await analyze(resultCanvas);
  if (!analysis.raw.length || !analysis.masks.length) {
    return { analysis, cmp: { verdict: 'fail', checks: [], notes: ['We could not find your body in the result, so we cannot confirm your shape was kept.'] } };
  }
  const legRef = chooseLegRef(base.analysis.raw[0], analysis.raw[0]);
  try {
    const before = measureOf(base.analysis, legRef);
    const after = measureOf(analysis, legRef);
    return { analysis, before, after, cmp: compareShape(before, after) };
  } catch (err) {
    return { analysis, cmp: { verdict: 'fail', checks: [], notes: [`We could not measure the result: ${err.message}`] } };
  }
}

// One Clothsy call plus the shape check on what came back.
async function tryOnce(base, garment, attempt, { index = 0, onChecking }) {
  const res = await callTryOn(base.canvas, garment, attempt);
  onChecking();
  let resultCanvas = await loadCanvas(res.image);
  const t0 = performance.now();
  const sim = simFor(attempt, index);
  if (sim) {
    const pre = await analyze(resultCanvas);
    if (pre.poses.length) resultCanvas = slimWarp(resultCanvas, pre.poses[0], sim);
  }
  const check = await shapeCheck(base, resultCanvas);
  return { attempt, res, base, resultCanvas, shapeMs: performance.now() - t0, sim, ...check };
}

// A tighter crop for the second attempt. Falls back to the same photo if the crop can't be read.
async function croppedBase(base) {
  const cropped = cropToBody(base.canvas, base.analysis.poses[0]);
  const analysis = await analyze(cropped);
  return analysis.raw.length === 1 && analysis.masks.length ? { canvas: cropped, analysis } : base;
}

let timerHandle = null;
function startProgress(text) {
  $('#progress').hidden = false;
  $('#progress-text').textContent = text;
  const t0 = performance.now();
  clearInterval(timerHandle);
  timerHandle = setInterval(() => { $('#progress-timer').textContent = sec(performance.now() - t0); }, 100);
}
function stopProgress() { clearInterval(timerHandle); $('#progress').hidden = true; }

function clearResults() {
  $('#step-result').hidden = false;
  for (const id of ['#verdict', '#viewer', '#shape-checks', '#attempt-log', '#rack-results']) $(id).replaceChildren();
  $('#verdict').hidden = true;
  for (const id of ['#shape-notes', '#timing', '#rack-summary']) $(id).textContent = '';
  state.results = null;
  state.single = null;
  $('#rack-tools').hidden = true;
  $('#budget').hidden = true;
  $('#step-report').hidden = true;
  $('#lines-key').hidden = state.rack.length < 2;
  $('#step-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function runTryOn() {
  if (state.busy) return;
  state.busy = true;
  updateTryButton();
  clearResults();
  try {
    if (state.rack.length > 1) await runRack([...state.rack], state.person);
    else await runSingle(state.rack[0], state.person);
  } finally {
    stopProgress();
    state.busy = false;
    updateTryButton();
    renderRack(); // retry buttons become clickable
    $('#sample-save').disabled = !state.results && !state.single;
    if (!state.sample) loadStatus();
  }
}

async function runSingle(garment, base) {
  const attempts = [];
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      startProgress(attempt === 1 ? 'Making your try-on with Clothsy…' : 'Shape changed. Trying once more with a tighter crop…');
      const run = await tryOnce(base, garment, attempt, { onChecking: () => { $('#progress-text').textContent = 'Checking your shape was kept…'; } });
      attempts.push(run);
      renderAttemptLog(attempts);
      if (run.cmp.verdict !== 'fail' || garment.sample) break;
      if (attempt === 1) base = await croppedBase(base);
    }
    stopProgress();
    state.single = { garment, run: attempts[attempts.length - 1] };
    renderResult(attempts);
  } catch (err) {
    showVerdict('error', 'The try-on did not finish', err.message);
    renderAttemptLog(attempts);
  }
}

// ---------- Rack: several garments at once ----------
// No automatic retry here, so the cost is always one credit per piece. She can retry a hidden one.
async function runRack(garments, base) {
  const t0 = performance.now();
  state.results = { base, items: garments.map((garment, index) => ({ garment, index, status: 'rendering' })) };
  startProgress(`Trying on ${garments.length} pieces at once…`);
  renderRack();
  await Promise.all(state.results.items.map((item) => runRackItem(item, base, 1)));
  renderRackSummary(state.results.items, performance.now() - t0);
}

async function runRackItem(item, base, attempt) {
  item.status = 'rendering';
  renderRack();
  try {
    item.run = await tryOnce(base, item.garment, attempt, {
      index: item.index,
      onChecking: () => { item.status = 'checking'; renderRack(); },
    });
    item.error = null;
  } catch (err) {
    item.run = null;
    item.error = err.message;
  }
  item.status = 'done';
  renderRack();
}

async function retryRackItem(item) {
  if (state.busy) return;
  state.busy = true;
  updateTryButton();
  const { base } = state.results;
  try {
    // After an error, repeat the same request: same idempotency key, so it is never charged twice.
    const reshaped = item.run?.cmp.verdict === 'fail';
    if (reshaped) item.retried = true;
    const attempt = item.retried ? 2 : 1;
    await runRackItem(item, attempt === 2 ? await croppedBase(base) : base, attempt);
  } finally {
    state.busy = false;
    updateTryButton();
    renderRack();
    loadStatus();
  }
}

function renderRack() {
  if (!state.results) return;
  const { items } = state.results;
  const waiting = items.filter((i) => i.status !== 'done');
  const ranked = rankRack(items.filter((i) => i.status === 'done').map(resultEntry), $('#priority').value);
  const final = !waiting.length; // places mean nothing until every piece is back
  $('#rack-tools').hidden = $('#budget').hidden = !final;
  $('#rack-why').textContent = (final && explainBest(ranked, $('#priority').value)) || '';
  if (final) renderReportFor(ranked, renderBudget(ranked));
  $('#rack-results').replaceChildren(
    ...ranked.map((r) => rackCard(r, final)),
    ...waiting.map((item) => el('li', { class: 'rack-card' },
      el('div', { class: 'wait' }, el('div', { class: 'spinner', 'aria-hidden': 'true' }),
        item.status === 'checking' ? 'Checking your shape was kept…' : 'Making the try-on…'),
      el('div', { class: 'head' }, garmentName(item.garment)))),
  );
}

// Everything the ranking, the budget and the report need to know about one finished piece.
function resultEntry(item) {
  const { garment: g, run } = item;
  const plan = state.chart && planFor(g);
  const size = plan?.mode === 'measured' ? plan.later || plan.now : null;
  const input = { ...readForm(), garment: g.type, stretch: g.stretch };
  const weeks = size && usableWeeks(input, state.chart, size, plan.targetWeek);
  const price = Number(g.price) > 0 ? Number(g.price) : null;
  const cost = costPerWear({ price, perWeek: Number(g.perWeek), weeks });
  return {
    item, plan, size, weeks, price, cost,
    name: garmentName(g),
    verdict: item.error ? 'error' : run.cmp.verdict,
    checks: run?.cmp.checks,
    perWear: cost?.high ?? null, // rank on the cautious figure
    wears: cost?.wears.low ?? 0,
  };
}

const currency = () => $('#currency').value;
const range = (a, b) => (a === b ? a : `${a} to ${b}`);

function costText({ price, cost, plan }) {
  if (!price) return null;
  if (!cost) return money(price, currency());
  return `${money(price, currency())}, about ${range(money(cost.low, currency()), money(cost.high, currency()))} a wear (${range(cost.wears.low, cost.wears.high)} wears by week ${plan.targetWeek})`;
}

const LEFT_OUT = {
  shape: 'the preview changed your shape',
  check: 'the preview changed your shape a little, so look closely first',
  price: 'it has no price yet',
  fit: 'add your measurements and wears a week to count it',
  budget: 'it costs more than the budget',
  value: 'leaving it out gets you more wears within this budget and number of pieces',
};

function renderBudget(ranked) {
  const max = Number($('#budget-max').value);
  const out = $('#budget-result');
  if (!(max > 0)) {
    out.replaceChildren(el('p', { class: 'hint' }, 'Enter an amount and we pick the pieces that give you the most wears for it. Only pieces that kept your shape count.'));
    return null;
  }
  const basket = bestBasket(ranked.map((r) => ({ id: r, name: r.name, price: r.price, wears: r.wears, verdict: r.verdict })), max, Number($('#budget-pieces').value));
  basket.totalText = money(basket.total, currency());
  out.replaceChildren(
    el('p', { class: 'headline' }, basket.picks.length
      ? `Buy ${basket.picks.map((p) => p.name).join(' and ')}: ${basket.totalText}, about ${basket.wears} wears.`
      : 'Nothing on this rack fits the budget yet.'),
    el('ul', {}, ...basket.left.map((l) => el('li', {}, `${l.id.name}: ${LEFT_OUT[l.reason]}.`))));
  return basket;
}

function fitSpan({ weeks, plan }) {
  const all = plan.targetWeek - plan.week + 1;
  return weeks.low === all ? `Through week ${plan.targetWeek}` : `${range(weeks.low, weeks.high)} of the ${all} weeks to week ${plan.targetWeek}`;
}

function renderReportFor(entries, basket = null) {
  if (!entries.length) return;
  const form = readForm();
  $('#step-report').hidden = false;
  renderReport($('#report'), {
    entries: entries.map((e) => ({
      ...e,
      costText: costText(e),
      lasts: e.weeks ? fitSpan(e) : '',
    })),
    why: explainBest(entries, $('#priority').value),
    basket,
    currencyTotal: basket?.totalText,
    week: form.week || 20,
    target: entries[0].plan?.targetWeek ?? form.targetWeek,
    sample: !!state.sample,
    chart: state.chart ? state.chart.brand : 'size chart',
  });
}

function openViewer(item) {
  $('#compare-title').textContent = garmentName(item.garment);
  $('#compare-body').replaceChildren(buildViewer(item.run, { hidden: item.run.cmp.verdict === 'fail', dev: state.dev }));
  $('#compare').showModal();
}

function rackCard(entry, final) {
  const { item, verdict, checks, fit, rank, best } = entry;
  const { run, garment } = item;
  const worst = checks?.find((c) => c.status === verdict);
  const shapeText = {
    pass: 'Shape kept',
    warn: worst?.message,
    fail: worst?.message || run?.cmp.notes[0],
    error: item.error,
  }[verdict];
  const hidden = verdict === 'fail' || verdict === 'error';
  const card = el('li', { class: `rack-card${final && best ? ' best' : ''}` },
    hidden
      ? el('div', { class: 'wait' }, verdict === 'fail' ? 'Preview hidden because it changed your shape.' : 'The try-on did not finish.')
      : (run.lined ??= drawWithLines(run.resultCanvas, run.after, run.analysis.masks[0].width)),
    el('div', { class: 'head' }, el('span', {}, final ? `${rank}. ${garmentName(garment)}` : garmentName(garment)),
      final && best ? el('span', { class: 'best-tag' }, 'Best pick') : ''),
    el('p', { class: `shape ${verdict}` }, shapeText),
    el('p', {}, fit.text));
  const cost = costText(entry);
  if (cost) card.append(el('p', {}, `${cost}.`));
  if (run) {
    const took = `Clothsy took ${sec(run.res.timing.totalMs)}`;
    card.append(el('p', { class: 'timing' }, state.sample ? `${took} when this was recorded` : run.res.cached ? 'Cached, no credit used' : `Ready in ${sec(run.res.timing.totalMs)}`));
    if (verdict !== 'fail' || (run.before && run.after)) {
      const look = el('button', { class: 'btn ghost', type: 'button' }, verdict === 'fail' ? 'See what changed' : 'Compare with your photo');
      look.addEventListener('click', () => openViewer(item));
      card.append(look);
    }
  }
  if (verdict === 'error' || (verdict === 'fail' && !item.retried && !state.sample)) {
    const btn = el('button', { class: 'btn ghost', type: 'button' }, verdict === 'fail' ? 'Try once more (1 credit)' : 'Try again');
    btn.disabled = state.busy;
    btn.addEventListener('click', () => retryRackItem(item));
    card.append(btn);
  }
  return card;
}

function renderRackSummary(items, wallMs) {
  const fresh = items.filter((i) => i.run && !i.run.res.cached);
  // Waiting for our own rate limiter is not render time, so it doesn't count as time saved.
  const oneByOne = fresh.reduce((sum, { run: { res: { timing: t } } }) => sum + t.totalMs - t.queueMs, 0);
  let text = `Finished in ${sec(wallMs)}.`;
  if (fresh.length === items.length && oneByOne > wallMs) {
    text = `${items.length} pieces in ${sec(wallMs)}, shape checks included. One after another, the same try-ons add up to ${sec(oneByOne)}.`;
  }
  if (state.sample) text = `${items.length} pieces from a saved run. The shape checks just ran again in your browser.`;
  else text += fresh[0]?.run.res.mode === 'mock' ? ' Mock mode: not real render times.' : ' Your photo was uploaded to Clothsy once and reused for every piece.';
  $('#rack-summary').textContent = text;
}

function showVerdict(kind, title, text) {
  const v = $('#verdict');
  v.className = `verdict ${kind}`;
  v.replaceChildren(el('b', {}, title), el('span', {}, text));
  v.hidden = false;
}

function renderAttemptLog(attempts) {
  $('#attempt-log').replaceChildren(...attempts.map((a) => {
    const worst = a.cmp.checks.find((c) => c.status === 'fail') || a.cmp.checks.find((c) => c.status === 'warn');
    const what = a.cmp.verdict === 'pass' ? 'shape kept'
      : worst ? worst.message[0].toLowerCase() + worst.message.slice(1) : (a.cmp.notes[0] || 'could not check');
    const extra = [a.res.cached ? 'cached, no credit used' : null, a.sim ? `simulated ${Math.round((1 - a.sim) * 100)}% slimming` : null]
      .filter(Boolean).join(', ');
    return el('li', {}, `Attempt ${a.attempt}: ${what}${extra ? ` (${extra})` : ''}.`);
  }));
}

function renderResult(attempts) {
  const last = attempts[attempts.length - 1];
  const { cmp } = last;

  if (cmp.verdict === 'pass') {
    const height = cmp.checks.some((c) => c.key === 'height' && c.status !== 'skip');
    showVerdict('pass', 'Your shape was kept', `We measured the width of your bump and hips${height ? ' and your height' : ''} on your photo and on the preview. They match. A front view can't show how far your bump sticks out, so under a loose garment, check that it still looks like you.`);
  } else if (cmp.verdict === 'warn') {
    showVerdict('warn', 'Shown with a warning', 'We measured a small change. Look closely before relying on this preview.');
  } else {
    showVerdict('fail', 'We hid this preview', `The AI changed your body shape, and it happened again when we retried. We won't show you a preview that misrepresents your body. Try another photo (plain fitted clothes, arms away from your sides) or another garment.`);
  }

  $('#viewer').replaceChildren(buildViewer(last, { hidden: cmp.verdict === 'fail', dev: state.dev }));
  renderReportFor(rankRack([resultEntry(state.single)]));
  if (state.dev) window.__bt = { attempts };

  const ICON = { pass: '✓', warn: '!', fail: '✕', skip: '–' };
  $('#shape-checks').replaceChildren(...cmp.checks.map((c) => el('li', { class: c.status === 'pass' ? 'ok' : c.status },
    el('span', { class: 'ico', 'aria-hidden': 'true' }, ICON[c.status]),
    el('span', {}, c.message),
    el('span', { class: 'nums' }, c.before == null ? '' : `${c.before.toFixed(2)} → ${c.after.toFixed(2)}`))));
  $('#shape-notes').textContent = cmp.notes.join(' ');

  const t = last.res.timing;
  const total = attempts.reduce((s, a) => s + a.res.timing.totalMs, 0);
  $('#timing').textContent = `Clothsy try-on: ${sec(t.totalMs)} (upload ${sec(t.uploadMs)} · render ${sec(t.renderMs)} · download ${sec(t.downloadMs)}) · shape check ${Math.round(last.shapeMs)} ms`
    + (attempts.length > 1 ? ` · ${attempts.length} attempts, ${sec(total)} in total` : '')
    + (last.res.mode === 'mock' ? ' · mock mode' : '');
}

// ---------- Size planner ----------
function readForm() {
  return Object.fromEntries(new FormData($('#size-form')).entries());
}

const planFor = (g) => planSizes({ ...readForm(), garment: g.type, stretch: g.stretch }, state.chart);

function planDetail(plan) {
  const tile = (lbl, val) => el('div', { class: 'tile' }, el('div', { class: 'lbl' }, lbl), el('div', { class: 'big' }, val || '—'));
  const kids = [];
  if (plan.now || plan.later) {
    kids.push(el('div', { class: 'tiles' },
      tile(`Fits now (week ${plan.week})`, plan.now?.label),
      tile(`Still fits at week ${plan.targetWeek}`, plan.later?.label)));
  }
  kids.push(el('p', { class: 'headline' }, plan.headline));
  if (plan.details.length) kids.push(el('ul', {}, ...plan.details.map((d) => el('li', {}, d))));
  return kids;
}

// With pieces on the rack, each one brings its own type and fabric, so the form stops asking.
function renderPlan() {
  if (!state.chart) return;
  const { rack } = state;
  const weekNow = Math.min(42, Math.max(4, Number($('#size-form').elements.week.value) || 20));
  $('#target-week').max = Math.max(40, weekNow);
  $('#target-week').min = weekNow; // before reading the form: the slider can't point at a past week
  document.querySelectorAll('[data-single]').forEach((f) => { f.hidden = rack.length > 0; });
  const input = readForm();
  // Once a piece has a row on the tape, repeating its size in words adds nothing.
  $('#size-result').replaceChildren(...(rack.length > 1
    ? rack.filter((g) => { const p = planFor(g); return p.mode !== 'measured' || !p.now; }).map((g) => el('div', { class: 'plan-row' }, el('b', {}, garmentName(g)), planFor(g).headline))
    : planDetail(rack.length ? planFor(rack[0]) : planSizes(input, state.chart))));
  renderWeeks(input, weekNow);
  const leastStretch = ['none', 'some', 'high'].find((v) => rack.some((g) => g.stretch === v));
  renderLimits({ stretch: leastStretch || input.stretch });
  renderRack();
  if (state.single) renderReportFor(rankRack([resultEntry(state.single)]));
}

// One row per size for a single piece, one row per piece (in the size to buy) for a rack.
function renderWeeks(form, week) {
  const { chart, rack } = state;
  const target = Number(form.targetWeek);
  $('#target-out').textContent = `week ${target}`;
  const rowFor = (g, size, label, pick) => {
    const input = { ...form, garment: g.type, stretch: g.stretch };
    const segments = fitSegments(input, chart, size);
    if (!segments) return null;
    const { fast, typical, measure } = roomAt(input, chart, size, target);
    const [lo, hi] = [Math.round(fast), Math.round(typical)];
    const where = { bust: 'bust', underBump: 'under-bump', bump: 'bump' }[measure];
    const note = lo >= 0 ? `${range(lo, hi)} cm spare at the ${where}`
      : hi >= 0 ? `up to ${hi} cm spare, or ${-lo} cm short at the ${where}` : `${range(-hi, -lo)} cm short at the ${where}`;
    return { label, note, pick, segments };
  };
  let rows;
  if (rack.length > 1) {
    rows = rack.map((g) => {
      const plan = planFor(g);
      const size = plan.later || plan.now;
      return plan.mode === 'measured' && size && rowFor(g, size, `${garmentName(g)}, ${size.label}`);
    });
  } else {
    const g = rack[0] || { type: form.garment, stretch: form.stretch };
    const plan = planFor(g);
    const buy = plan.later || plan.now;
    const at = (size) => chart.sizes.indexOf(size);
    const from = plan.now ? at(plan.now) : chart.sizes.length - 1;
    const sizes = chart.sizes.slice(Math.max(0, from - 1), (buy ? at(buy) : from) + 2);
    rows = plan.mode === 'measured' ? sizes.map((size) => rowFor(g, size, size.label, size === buy)) : [];
  }
  renderTape($('#tape'), { week, target, rows: rows.filter(Boolean) });
}

function renderLimits(input) {
  const items = [
    ['Stretch and give.', input.stretch === 'none'
      ? 'This fabric has little stretch, so the size matters more than the picture suggests. A preview can\'t show tightness.'
      : 'The picture can\'t show how the fabric stretches over your bump or how it recovers after wear.'],
    ['Length on a growing bump.', 'As your bump grows, front hems and waistbands ride up. A dress that reaches your knee today can sit noticeably higher in the third trimester.'],
    ['Fabric weight and drape.', 'An AI image can\'t show if the fabric is thin, clingy, heavy or see-through.'],
    ['Bump depth.', 'A front photo shows how wide your bump is, not how far it sticks out, so we can only check width.'],
    ['Colour.', 'Colours vary between the AI image, your screen and the real garment.'],
    ['It is a preview, not a fit guarantee.', 'The try-on is an AI image. Use it to judge style, and the size planner to choose a size.'],
  ];
  $('#limits').replaceChildren(...items.map(([b, t]) => el('li', {}, el('b', {}, b), ' ', t)));
}

async function loadChart() {
  try {
    state.chart = await (await fetch('data/size-chart.json')).json();
    $('#chart-note').textContent = `Size chart: ${state.chart.brand}. ${state.chart.note}`;
    renderPlan();
  } catch {
    $('#size-result').textContent = 'Could not load the size chart.';
  }
}

// ---------- Sample run ----------
// A saved run lets anyone see the whole flow without a photo, a credit or a live backend.
// Only the try-on images are saved: the shape checks, ranking and sizes all run again for real.
async function startSample() {
  const btn = $('#sample-go');
  btn.disabled = true;
  btn.textContent = 'Loading the sample…';
  try {
    const sample = await (await fetch(window.BUMPTRUE_SAMPLE)).json();
    const canvas = await loadCanvas(sample.person);
    await loadBodyModel();
    const analysis = await analyze(canvas);
    state.sample = sample;
    state.person = { canvas, analysis };
    state.rack = sample.items.map(({ garment, image, mode, timing, ...g }) => ({ ...g, dataUrl: garment, sample: { image, mode, timing } }));
    for (const [k, v] of Object.entries(sample.form)) {
      const field = $('#size-form').elements[k];
      if (field) field.value = v;
    }
    $('#currency').value = sample.currency;
    $('#consent').hidden = true;
    $('#app').hidden = false;
    $('#step-inputs').hidden = true;
    $('#sample-offer').hidden = true;
    $('#sample-banner').hidden = false;
    $('#sample-note').textContent = `Sample run, recorded ${sample.recorded}. ${sample.items.some((i) => i.mode === 'mock') ? 'Mock images, not real AI results.' : 'The try-ons are real Clothsy results.'}${sample.credit ? ` ${sample.credit}` : ''}`;
    renderPlan();
    await runTryOn();
  } catch {
    btn.disabled = false;
    btn.textContent = 'Try the sample again';
  }
}

function saveSample() {
  const items = state.results ? state.results.items : [state.single];
  const sample = {
    recorded: new Date().toISOString().slice(0, 10),
    credit: '',
    currency: currency(),
    form: readForm(),
    person: canvasToDataUrl((state.results ? state.results.base : state.single.run.base).canvas),
    items: items.filter((i) => i.run && !i.run.sim && i.run.attempt === 1).map(({ garment: { dataUrl, ...g }, run: { res } }) => ({
      ...g, garment: dataUrl, image: res.image, mode: res.mode, timing: res.timing,
    })),
  };
  const a = el('a', { download: 'rack.json', href: URL.createObjectURL(new Blob([JSON.stringify(sample)], { type: 'application/json' })) });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ---------- End session ----------
async function endSession() {
  try {
    await fetch(api('session/end'), { method: 'POST', headers: { 'X-Session-Id': state.sessionId } });
  } catch { /* server unreachable: nothing stored there anyway */ }
  location.reload();
}

// ---------- Wire up ----------
$('#currency').append(...CURRENCIES.map((c) => el('option', {}, c)));
$('#priority').append(...Object.entries(PRIORITIES).map(([v, t]) => el('option', { value: v }, t)));
for (const id of ['#currency', '#priority', '#budget-max', '#budget-pieces']) $(id).addEventListener('input', renderPlan);
$('#sample-offer').hidden = !window.BUMPTRUE_SAMPLE;
$('#sample-go').addEventListener('click', startSample);
$('#sample-exit').addEventListener('click', () => location.reload());
$('#sample-save').addEventListener('click', saveSample);
$('#report-print').addEventListener('click', () => window.print());
$('#compare-close').addEventListener('click', () => $('#compare').close());
$('#compare').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$('#compare').addEventListener('close', () => $('#compare-body').replaceChildren());
wireConsent();
loadStatus();
loadChart();
$('#person-file').addEventListener('change', (e) => e.target.files[0] && onPersonFile(e.target.files[0]));
$('#garment-file').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = ''; // so a removed photo can be added again
  if (files.length) onGarmentFiles(files);
});
$('#tryon-go').addEventListener('click', runTryOn);
$('#size-form').addEventListener('input', renderPlan);
$('#end-session').addEventListener('click', endSession);
window.addEventListener('pagehide', () => {
  navigator.sendBeacon?.(api(`session/end?sid=${encodeURIComponent(state.sessionId)}`));
});
