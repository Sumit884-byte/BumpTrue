import {
  loadBodyModel, analyze, measureOf, imageStats, fileToCanvas, loadCanvas,
  canvasToDataUrl, cropToBody, drawWithLines, sideProfileOf, analyzeGarmentImage,
  terminateGarmentWorker,
} from './vision.js';
import { photoChecks } from './core/photo.js';
import { readFocal35 } from './core/camera.js';
import { compareShape, chooseLegRef } from './core/shape.js';
import { sidePhotoChecks, compareSideProfiles, sideSummary } from './core/profile.js';
import { verifyBody, VERDICT_LABEL, confidenceText } from './core/verification.js';
import { compareGarmentFidelity, fidelityLabel } from './core/garment.js';
import { analyzeFabric, fabricLabel, normalizeProfile } from './core/fabric.js';
import { buildGrowthModel, describeGrowthModel } from './core/personalization.js';
import { planSizes } from './core/sizes.js';
import { rankRack, explainBest, tryOnTarget, tryOnPlan, PRIORITIES, MAX_RACK } from './core/rack.js';
import { fitSegments, roomAt, usableWeeks } from './core/timeline.js';
import { costPerWear, bestBasket, money, CURRENCIES } from './core/cost.js';
import { slimWarp } from './sim.js';
import { CATEGORIES } from './core/taxonomy.js';
import { initLanguage, announce as say } from './lang.js';
import { initPlatform } from './platform.js';
import { $, el } from './ui/dom.js';
import { buildViewer } from './ui/viewer.js';
import { renderTape } from './ui/tape.js';
import { renderReport } from './ui/report.js';
import { initMeasure } from './ui/measure-ui.js';

const newSessionId = () => (crypto.randomUUID ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''));
const api = (path) => `${window.BUMPTRUE_API ? `${window.BUMPTRUE_API}/` : ''}api/${path}`;
const sec = (ms) => `${(ms / 1000).toFixed(1)} s`;

const HISTORY_KEY = 'bumptrue.measurement-history.v1';

function storedHistory() {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const state = {
  sessionId: newSessionId(),
  status: null,
  person: null, // { canvas, analysis, focal35 }
  side: null, // { canvas, analysis, profile }, browser-only
  sideResult: null, // optional local test result
  rack: [], // [{ dataUrl, title, type, stretch, price, perWeek, profile, classification, features, sample? }]
  selected: null, // the rack piece Try it on runs for: the one she added or picked last (see tryOnTarget)
  results: null, // pieces tried so far with several on the rack, kept so the ranking updates as she tries more or changes her measurements
  single: null, // { garment, run } after a one-piece try-on
  sample: null, // set while a saved sample run is shown
  chart: null,
  estimates: {}, // planner fields filled from photos, as { low, value, high }, until she types her own number
  busy: false,
  growthMode: 'high',
  history: storedHistory(),
  persistHistory: false,
};

state.persistHistory = state.history.length > 0;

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
  say(checks.map((c) => c.message).join(' ')); // the photo checks, read out for screen reader users
}

// The lens, when a JPEG says which one. It is at the start of the file, so there is no need to read it all.
const focalOf = async (file) => readFocal35(await file.slice(0, 256 * 1024).arrayBuffer());

// A photo used only for measuring. It has to pass the same checks and never leaves the browser.
async function readMeasurePhoto(file) {
  const canvas = await fileToCanvas(file);
  const analysis = await analyze(canvas);
  const { ok, checks } = photoChecks(analysis.poses, imageStats(canvas));
  if (!ok) throw new Error(checks.find((c) => !c.ok && c.level === 'block').message);
  return { canvas, analysis, focal35: await focalOf(file) };
}

async function onPersonFile(file) {
  state.person = null;
  forgetResults(); // earlier previews were made on the old photo, so they cannot be compared with new ones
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
    if (result.ok) state.person = { canvas, analysis, focal35: await focalOf(file) };
  } catch (err) {
    hideModelStatus();
    renderChecks(list, [{ ok: false, level: 'block', message: err.message || 'Could not read that photo.' }]);
  }
  updateTryButton();
  measure.refresh();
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

// ---------- Optional side photo (browser-only) ----------
async function onSideFile(file) {
  state.side = null;
  state.sideResult = null;
  $('#side-checks').replaceChildren();
  $('#side-summary').textContent = '';
  $('#side-result-summary').textContent = '';
  try {
    const canvas = await fileToCanvas(file);
    const preview = $('#side-preview');
    preview.width = canvas.width;
    preview.height = canvas.height;
    preview.getContext('2d').drawImage(canvas, 0, 0);
    preview.hidden = false;
    $('#side-drop-text').hidden = true;
    showModelStatus('Checking your side photo…');
    const analysis = await analyze(canvas);
    hideModelStatus();
    const result = sidePhotoChecks(analysis.poses, imageStats(canvas));
    renderChecks($('#side-checks'), result.checks);
    if (!result.ok) {
      $('#side-summary').textContent = 'This side photo was not used. You can still try on without it.';
      return;
    }
    const profile = sideProfileOf(analysis);
    if (!profile) {
      $('#side-summary').textContent = 'We could not trace a clear side outline. This photo was not used.';
      return;
    }
    state.side = { canvas, analysis, profile };
    $('#side-summary').textContent = sideSummary(profile);
    measure.refresh();
  } catch (err) {
    hideModelStatus();
    renderChecks($('#side-checks'), [{ ok: false, level: 'block', message: err.message || 'Could not read that side photo.' }]);
  }
}

async function onSideResultFile(file) {
  state.sideResult = null;
  if (!state.side) {
    $('#side-result-summary').textContent = 'Add and pass the side photo check first.';
    return;
  }
  try {
    const canvas = await fileToCanvas(file);
    const analysis = await analyze(canvas);
    const profile = sideProfileOf(analysis);
    const comparison = compareSideProfiles(state.side.profile, profile);
    state.sideResult = { canvas, analysis, profile, comparison };
    $('#side-result-summary').textContent = comparison.verdict === 'unverifiable'
      ? 'Side result could not be verified from this image.'
      : `Side result: ${comparison.verdict}. ${comparison.checks.map((c) => c.message).join(' ')}`;
  } catch (err) {
    $('#side-result-summary').textContent = err.message || 'Could not read that side result.';
  }
}

// Short labels: these selects are narrow.
const STRETCH_LABEL = { none: 'Little stretch', some: 'Some stretch', high: 'Very stretchy' };
const TYPE_LABEL = { dress: 'Dress', top: 'Top', overBump: 'Over-bump bottoms', underBump: 'Under-bump bottoms' };

const STRETCH_OF = { low: 'none', medium: 'some', high: 'high' };

// One way onto the rack for every source: an upload, a wardrobe piece or a product.
// `known` carries what the shopper or a product page already told us, which beats any guess.
function pushRackEntry(canvas, title, known = {}) {
  const confirmed = !!known.type;
  const entry = {
    dataUrl: canvasToDataUrl(canvas),
    title: String(title || '').slice(0, 120),
    type: known.type || 'dress',
    stretch: STRETCH_OF[known.profile?.stretch] || 'some',
    price: known.price > 0 ? String(known.price) : '',
    perWeek: '2',
    profile: normalizeProfile(known.profile || { source: 'user' }),
    classification: null,
    features: null,
    featuresPromise: null,
    typeConfirmed: confirmed,
  };
  state.rack.push(entry);
  state.selected = entry; // the newest piece is the one Try it on will run for, until she picks another
  // Local classification and feature extraction. No image leaves the browser
  // for this step, and the shopper can always override the suggestion.
  entry.featuresPromise = analyzeGarmentImage(canvas, { type: entry.type })
    .then((result) => {
      entry.features = result.features;
      entry.classification = result.classification;
      if (!entry.typeConfirmed && result.classification.type && result.classification.confidence >= 0.55) {
        entry.type = result.classification.type;
      }
      renderRackList();
    })
    .catch(() => {
      entry.features = null;
      entry.classification = null;
    });
  return entry;
}

async function onGarmentFiles(files) {
  const room = MAX_RACK - state.rack.length;
  const problems = files.length > room ? [`A rack holds ${MAX_RACK} pieces, so we left out the last ${files.length - room}.`] : [];
  for (const file of files.slice(0, room)) {
    try {
      const canvas = await fileToCanvas(file);
      pushRackEntry(canvas, file.name.replace(/\.[a-z]+$/i, '').replace(/[-_]+/g, ' '));
    } catch (err) {
      problems.push(`${file.name}: ${err.message || 'could not read that image.'}`);
    }
  }
  $('#garment-error').textContent = problems.join(' ');
  $('#garment-error').hidden = !problems.length;
  renderRackList();
}

// A wardrobe or shopping-list piece joins the rack. Nothing is spent until she presses Try it on.
// The picture is loaded into a canvas first, so it is checked and re-encoded like any upload.
async function addToRack({ dataUrl, title, category, price, profile }) {
  if (state.rack.length >= MAX_RACK || !dataUrl) return null;
  let canvas;
  try { canvas = await loadCanvas(dataUrl); } catch { return null; }
  if (state.rack.length >= MAX_RACK) return null; // another piece may have taken the last place meanwhile
  const entry = pushRackEntry(canvas, title, { type: CATEGORIES[category]?.planner, price, profile });
  renderRackList();
  return entry;
}

function profileDetails(g) {
  const p = g.profile || normalizeProfile({ source: 'user' });
  const update = (key, value) => {
    g.profile = { ...p, [key]: value, source: 'user' };
    Object.assign(p, g.profile);
    renderPlan();
  };
  const select = (label, key, options) => {
    const s = el('select', { 'aria-label': label }, ...Object.entries(options).map(([v, text]) => el('option', { value: v }, text)));
    s.value = p[key] ?? '';
    s.addEventListener('change', () => update(key, s.value));
    return el('label', {}, label, s);
  };
  const text = (label, key, placeholder) => {
    const i = el('input', { type: 'text', placeholder, 'aria-label': label });
    i.value = p[key] || '';
    i.addEventListener('input', () => update(key, i.value));
    return el('label', {}, label, i);
  };
  const check = (label, key) => {
    const i = el('input', { type: 'checkbox', 'aria-label': label });
    i.checked = p[key] === true;
    i.addEventListener('change', () => update(key, i.checked));
    return el('label', {}, i, ` ${label}`);
  };
  const verified = check('I checked these details', 'verified');
  return el('details', { class: 'profile-details' },
    el('summary', {}, 'Fabric and fit details'),
    el('div', { class: 'profile-grid' },
      text('Composition', 'composition', 'e.g. 95% cotton, 5% elastane'),
      select('Length', 'length', { unknown: 'Unknown', mini: 'Mini', knee: 'Knee', midi: 'Midi', maxi: 'Maxi' }),
      select('Fabric weight', 'fabricWeight', { unknown: 'Unknown', light: 'Light', medium: 'Medium', heavy: 'Heavy' }),
      select('Nursing access', 'nursingAccess', { unknown: 'Unknown', none: 'None', buttons: 'Buttons', zip: 'Zip', panel: 'Nursing panel', wrap: 'Wrap' }),
      select('Stretch (from product details)', 'stretch', { unknown: 'Unknown', low: 'Low', medium: 'Medium', high: 'High' }),
      check('Adjustable waistband', 'adjustableWaistband'),
      check('Maternity panel', 'maternityPanel'),
      check('Wrap design', 'wrap'),
      verified));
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
  // With several pieces on the rack she picks the one Try it on will run for. One piece needs no choice.
  const several = state.rack.length > 1;
  const chosen = selectedPiece();
  const rows = [];
  const markChosen = () => rows.forEach(([piece, row]) => row.classList.toggle('selected', piece === selectedPiece()));
  $('#rack-list').replaceChildren(...state.rack.map((g) => {
    const name = el('input', { type: 'text', maxlength: '120', 'aria-label': 'Garment name', placeholder: 'Garment name' });
    name.value = g.title;
    const pick = several ? el('input', { type: 'radio', name: 'tryon-piece' }) : null;
    const relabel = () => pick?.setAttribute('aria-label', `Try on ${garmentName(g)}`);
    if (pick) {
      pick.checked = g === chosen;
      relabel();
      pick.addEventListener('change', () => { state.selected = g; markChosen(); updateTryButton(); });
    }
    name.addEventListener('input', () => { g.title = name.value; relabel(); renderPlan(); updateTryButton(); });
    const remove = el('button', { type: 'button', class: 'rack-remove', 'aria-label': `Remove ${garmentName(g)}` }, 'Remove');
    remove.addEventListener('click', () => {
      state.rack = state.rack.filter((x) => x !== g);
      forgetPiece(g);
      renderRackList();
    });
    const row = el('li', { class: `rack-item${several && g === chosen ? ' selected' : ''}` },
      el('img', { src: g.dataUrl, alt: '' }),
      el('div', { class: 'fields' }, el('div', { class: 'name-row' }, name, remove),
        pick ? el('label', { class: 'rack-pick' }, pick, ' Try on this one') : '',
        select('Garment type', TYPE_LABEL, g.type, (v) => { g.type = v; g.typeConfirmed = true; }),
        select('Fabric', STRETCH_LABEL, g.stretch, (v) => {
          g.stretch = v;
          g.profile = { ...(g.profile || normalizeProfile({ source: 'user' })), stretch: { none: 'low', some: 'medium', high: 'high' }[v] };
        }),
        number('Price', g.price, { min: '0', step: 'any', placeholder: 'optional' }, (v) => { g.price = v; }),
        number('Wears a week', g.perWeek, { min: '0', max: '14', step: 'any' }, (v) => { g.perWeek = v; }),
        g.classification?.type
          ? el('p', { class: `classification${g.typeConfirmed ? ' confirmed' : ''}` }, g.typeConfirmed
            ? `Type confirmed by you: ${TYPE_LABEL[g.type]}.`
            : `Local estimate: ${TYPE_LABEL[g.classification.type]} (${Math.round(g.classification.confidence * 100)}% confidence). Change it if it is wrong.`)
          : '',
        profileDetails(g)));
    rows.push([g, row]);
    return row;
  }));
  $('#currency-wrap').hidden = !state.rack.length;
  $('#garment-file').closest('.drop').hidden = state.rack.length >= MAX_RACK;
  $('#garment-drop-text').textContent = state.rack.length ? 'Add another piece' : 'Choose product photos';
  updateTryButton();
  renderPlan();
}

const garmentName = (g) => g.title.trim() || 'Maternity garment';

// Try it on runs for one piece only, so a press costs one credit however many pieces are on the rack.
const selectedPiece = () => tryOnTarget(state.rack, state.selected);
const tryOnNow = () => tryOnPlan({
  rack: state.rack,
  selected: state.selected,
  tried: state.rack.length > 1 ? state.results?.items ?? [] : [], // one piece on the rack is shown in full and may be run again from the cache
});

// Short sentences with the piece's name between them, so each fixed part can be translated.
function showHint(...parts) {
  $('#tryon-hint').replaceChildren(...parts.map((p) => (p.name ? el('b', {}, p.name) : p)));
}

// Pieces a Try all press would run: every one without a finished result.
const untried = () => {
  const done = new Set(state.results?.items.filter((i) => i.status === 'done' && !i.error).map((i) => i.garment));
  if (state.single) done.add(state.single.garment);
  return state.rack.filter((g) => !done.has(g));
};

function updateTryButton() {
  const n = state.rack.length;
  const plan = tryOnNow();
  const ready = state.status && state.person && plan.target && !plan.blocked && !state.busy;
  $('#tryon-go').disabled = !ready;
  $('#tryon-go').textContent = 'Try it on';
  const left = untried().length;
  const all = $('#tryon-all');
  all.hidden = n < 2 || left < 2 || !!state.sample;
  all.disabled = !state.status || !state.person || state.busy;
  all.textContent = `Try all ${left} at once (${left} credits)`;
  if (state.busy) showHint('Working…');
  else if (!state.person) showHint('Add a photo that passes the check.');
  else if (!n) showHint('Add a garment photo.');
  else if (!state.status) showHint('Connecting to the try-on server…');
  else if (n === 1) showHint('Uses one try-on credit. If the shape check fails we try once more.');
  else if (plan.blocked === 'already-tried') showHint({ name: garmentName(plan.target) }, ' has already been tried on, so there is no credit to spend. Pick another piece to try it on.');
  else showHint('Tries on only ', { name: garmentName(plan.target) }, ' and uses one try-on credit. The other pieces stay on the rack and cost nothing. If the shape check fails, you choose whether to spend another.');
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
  const verification = verifyBody({
    before: check.before,
    after: check.after,
    cmp: check.cmp,
    beforeLandmarks: base.analysis.poses[0],
    afterLandmarks: check.analysis?.poses?.[0],
    side: state.sideResult?.comparison,
  });
  let fidelity = { verdict: 'unverifiable', score: null, confidence: 0, checks: [], notes: ['Garment analysis was not available.'] };
  const t1 = performance.now();
  try {
    await garment.featuresPromise;
    const personMask = check.analysis?.masks?.[0];
    if (garment.features && personMask) {
      const resultFeatures = await analyzeGarmentImage(resultCanvas, {
        personMask,
        landmarks: check.analysis.poses[0],
        type: garment.type,
      });
      fidelity = compareGarmentFidelity(garment.features, resultFeatures.features);
    }
  } catch {
    fidelity = { verdict: 'unverifiable', score: null, confidence: 0, checks: [], notes: ['Garment analysis could not run.'] };
  }
  return {
    attempt, res, base, resultCanvas, shapeMs: performance.now() - t0, sim, ...check,
    verification, fidelity, analysisMs: performance.now() - t1,
  };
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

// Empties the result area. `keepComparison` leaves the cards of pieces already tried, because with several
// pieces on the rack each Try it on adds one piece to them.
function resetResults({ keepComparison = false } = {}) {
  for (const id of ['#verdict', '#viewer', '#shape-checks', '#attempt-log', '#verification', '#fidelity']) $(id).replaceChildren();
  $('#verdict').hidden = true;
  for (const id of ['#shape-notes', '#timing', '#rack-summary']) $(id).textContent = '';
  state.single = null;
  if (!keepComparison) {
    state.results = null;
    $('#rack-results').replaceChildren();
    $('#rack-tools').hidden = true;
    $('#budget').hidden = true;
    $('#step-report').hidden = true;
  }
  $('#lines-key').hidden = state.rack.length < 2;
}

function clearResults(options) {
  resetResults(options);
  $('#step-result').hidden = false;
  $('#step-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Drops every result and hides the area, for example when her photo changes.
function forgetResults() {
  resetResults();
  $('#step-result').hidden = true;
  $('#sample-save').disabled = true;
}

// A piece left the rack: its result goes too, so the ranking never counts something she removed.
function forgetPiece(garment) {
  if (state.single?.garment === garment) forgetResults();
  if (!state.results) return;
  state.results.items = state.results.items.filter((i) => i.garment !== garment);
  if (!state.results.items.length) forgetResults();
}

// Every piece without a result, in parallel. One credit each, which the button says before she presses it.
async function runAll() {
  const pieces = untried();
  if (state.busy || !state.person || pieces.length < 2) return;
  state.busy = true;
  updateTryButton();
  adoptSingleResult();
  clearResults({ keepComparison: true });
  const t0 = performance.now();
  try {
    const { items, base } = comparison(state.person);
    const fresh = pieces.map((garment) => {
      const item = items.find((i) => i.garment === garment) || { garment };
      if (!items.includes(item)) items.push(item);
      return Object.assign(item, { index: state.rack.indexOf(garment), status: 'rendering', run: null, error: null, retried: false });
    });
    startProgress(`Trying on ${fresh.length} pieces at once…`);
    renderRack();
    await Promise.all(fresh.map((item) => runRackItem(item, base, 1)));
    renderRackSummary(fresh, performance.now() - t0);
  } finally {
    stopProgress();
    state.busy = false;
    updateTryButton();
    renderRack();
    $('#sample-save').disabled = !state.results;
    loadStatus();
  }
}

async function runTryOn() {
  if (state.busy) return;
  const piece = selectedPiece();
  if (!piece) return;
  // A saved sample costs nothing, so it shows every piece. Otherwise one press runs one piece.
  const several = state.rack.length > 1;
  const addToComparison = several && !state.sample;
  if (addToComparison && tryOnNow().blocked) return;
  state.busy = true;
  updateTryButton();
  if (addToComparison) adoptSingleResult(); // a piece tried on alone earlier joins the comparison
  clearResults({ keepComparison: addToComparison });
  try {
    if (state.sample) await (several ? runRack([...state.rack], state.person) : runSingle(state.rack[0], state.person));
    else if (several) await runRackPiece(piece, state.person);
    else await runSingle(piece, state.person);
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
      if (run.cmp.verdict !== 'fail' && run.verification?.frontVerdict !== 'fail') break;
      if (garment.sample) break;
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

// ---------- Rack: several pieces ----------
// Only a saved sample runs every piece at once, because a sample costs nothing. A real try-on runs one
// piece per press (runRackPiece), with no automatic retry, so a press costs exactly one credit and she
// decides whether a hidden piece is worth another.
async function runRack(garments, base) {
  const t0 = performance.now();
  state.results = { base, items: garments.map((garment, index) => ({ garment, index, status: 'rendering' })) };
  startProgress(`Trying on ${garments.length} pieces at once…`);
  renderRack();
  await Promise.all(state.results.items.map((item) => runRackItem(item, base, 1)));
  renderRackSummary(state.results.items, performance.now() - t0);
}

// The pieces tried so far with this photo. A new photo starts a new comparison.
function comparison(base) {
  if (!state.results || state.results.base !== base) state.results = { base, items: [] };
  return state.results;
}

// A piece tried on alone (one piece on the rack) joins the comparison once a second piece arrives.
function adoptSingleResult() {
  const earlier = state.single;
  if (!earlier || !state.person || !state.rack.includes(earlier.garment)) return;
  const { items } = comparison(state.person);
  if (!items.some((i) => i.garment === earlier.garment)) {
    items.push({ garment: earlier.garment, index: state.rack.indexOf(earlier.garment), status: 'done', run: earlier.run, error: null, retried: earlier.run.attempt > 1 });
  }
  state.single = null;
}

// One press, one piece, one credit. The result is added to the cards of the pieces tried before.
async function runRackPiece(garment, base) {
  const t0 = performance.now();
  const { items } = comparison(base);
  let item = items.find((i) => i.garment === garment);
  if (item) Object.assign(item, { status: 'rendering', run: null, error: null, retried: false }); // it failed to finish last time
  else {
    item = { garment, index: state.rack.indexOf(garment), status: 'rendering' };
    items.push(item);
  }
  startProgress(`Trying on ${garmentName(garment)}…`);
  renderRack();
  await runRackItem(item, base, 1);
  const res = item.run?.res;
  const spent = item.error ? 'It did not finish, so you can try it again.'
    : res.mode === 'mock' ? 'Mock mode, so no credit was used.'
      : res.cached ? 'Cached, no credit used.' : 'That used one credit.';
  $('#rack-summary').textContent = `${garmentName(garment)} took ${sec(performance.now() - t0)}, shape check included. ${spent} `
    + `${items.filter((i) => i.status === 'done' && !i.error).length} of ${state.rack.length} pieces tried so far. Each piece you try next uses one more credit.`;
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
    const reshaped = item.run?.cmp.verdict === 'fail' || item.run?.verification?.frontVerdict === 'fail';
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
  const compare = final && ranked.length > 1; // and nothing until two pieces can be compared
  $('#rack-tools').hidden = $('#budget').hidden = !compare;
  $('#rack-why').textContent = (compare && explainBest(ranked, $('#priority').value)) || '';
  if (final) renderReportFor(ranked, compare ? renderBudget(ranked) : null);
  $('#rack-results').replaceChildren(
    ...ranked.map((r) => rackCard(r, compare)),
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
  const input = { ...readForm(), garment: g.type, stretch: g.stretch, profile: g.profile, growthRate: state.growthMode, history: state.history };
  const weeks = size && usableWeeks(input, state.chart, size, plan.targetWeek);
  const price = Number(g.price) > 0 ? Number(g.price) : null;
  const cost = costPerWear({ price, perWeek: Number(g.perWeek), weeks });
  return {
    item, plan, size, weeks, price, cost,
    name: garmentName(g),
    verdict: item.error ? 'error' : (run.verification?.verdict || run.cmp.verdict),
    checks: run?.verification?.checks || run?.cmp.checks,
    verification: run?.verification || null,
    fidelity: run?.fidelity || null,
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
  $('#compare-body').replaceChildren(buildViewer(item.run, { hidden: item.run.verification?.verdict === 'fail', dev: state.dev }));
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
    unverifiable: 'Body shape could not be verified',
    error: item.error,
  }[verdict];
  const hidden = verdict === 'fail' || verdict === 'error';
  const fabric = analyzeFabric(garment.profile, { garmentType: garment.type, stage: 'pregnant' });
  const card = el('li', { class: `rack-card${final && best ? ' best' : ''}` },
    hidden
      ? el('div', { class: 'wait' }, verdict === 'fail' ? 'Preview hidden because it changed your shape.' : 'The try-on did not finish.')
      : (run.lined ??= drawWithLines(run.resultCanvas, run.after, run.analysis.masks[0].width)),
    el('div', { class: 'head' }, el('span', {}, final ? `${rank}. ${garmentName(garment)}` : garmentName(garment)),
      final && best ? el('span', { class: 'best-tag' }, 'Best pick') : ''),
    el('p', { class: `shape ${verdict}` }, shapeText),
    el('p', {}, fit.text),
    el('p', { class: 'profile-line' }, fabricLabel(fabric)),
    entry.fidelity ? el('p', { class: `fidelity-line ${entry.fidelity.verdict}` }, fidelityLabel(entry.fidelity)) : '');
  const cost = costText(entry);
  if (cost) card.append(el('p', {}, `${cost}.`));
  if (entry.verification?.confidence) {
    card.append(el('p', { class: 'hint' }, `Body check: ${confidenceText(entry.verification.confidence)}.`));
  }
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
  say(`${title}. ${text}`); // read out for screen reader users
}

function renderAttemptLog(attempts) {
  $('#attempt-log').replaceChildren(...attempts.map((a) => {
    const worst = a.cmp.checks.find((c) => c.status === 'fail') || a.cmp.checks.find((c) => c.status === 'warn');
    const verdict = a.verification?.verdict || a.cmp.verdict;
    const what = verdict === 'pass' ? 'shape kept'
      : verdict === 'unverifiable' ? 'could not verify the body shape'
      : worst ? worst.message[0].toLowerCase() + worst.message.slice(1) : (a.cmp.notes[0] || 'could not check');
    const extra = [a.res.cached ? 'cached, no credit used' : null, a.sim ? `simulated ${Math.round((1 - a.sim) * 100)}% slimming` : null]
      .filter(Boolean).join(', ');
    return el('li', {}, `Attempt ${a.attempt}: ${what}${extra ? ` (${extra})` : ''}.`);
  }));
}

function renderResult(attempts) {
  const last = attempts[attempts.length - 1];
  const { cmp } = last;
  const verification = last.verification;
  const verdict = verification?.verdict || cmp.verdict;

  if (verdict === 'pass') {
    const height = cmp.checks.some((c) => c.key === 'height' && c.status !== 'skip');
    showVerdict('pass', 'Your shape was kept', `We measured the width of your bump and hips${height ? ' and your height' : ''} on your photo and on the preview. They match. A front view can't show how far your bump sticks out, so under a loose garment, check that it still looks like you.`);
  } else if (verdict === 'warn') {
    showVerdict('warn', 'Shown with a warning', 'We measured a small change or the pose was different. Look closely before relying on this preview.');
  } else if (verdict === 'unverifiable') {
    showVerdict('unverifiable', 'We could not verify this preview', 'The pose, clothing or image quality prevented a reliable comparison. It is not a best pick. You can try another photo with a similar pose and fitted clothing.');
  } else {
    showVerdict('fail', 'We hid this preview', `The AI changed your body shape${attempts.length > 1 ? ', and it happened again when we retried' : ''}. We won't show you a preview that misrepresents your body. Try another photo (plain fitted clothes, arms away from your sides) or another garment.`);
  }

  $('#viewer').replaceChildren(buildViewer(last, { hidden: verdict === 'fail', dev: state.dev }));
  renderReportFor(rankRack([resultEntry(state.single)]));
  if (state.dev) window.__bt = { attempts };

  const ICON = { pass: '✓', warn: '!', fail: '✕', skip: '–', unverifiable: '–' };
  const checks = verification?.checks || cmp.checks;
  $('#shape-checks').replaceChildren(...checks.map((c) => el('li', { class: c.status === 'pass' ? 'ok' : c.status },
    el('span', { class: 'ico', 'aria-hidden': 'true' }, ICON[c.status] || '–'),
    el('span', {}, c.message),
    el('span', { class: 'nums' }, c.before == null ? '' : `${c.before.toFixed(2)} → ${c.after.toFixed(2)}`))));
  $('#shape-notes').textContent = (verification?.notes || cmp.notes).join(' ');

  const verify = $('#verification');
  verify.replaceChildren(
    el('p', {}, el('b', {}, VERDICT_LABEL[verdict] || 'Verification'),
      verification?.confidence ? ` · ${confidenceText(verification.confidence)}` : ''),
    ...(verification?.pose?.state === 'different'
      ? [el('p', { class: 'hint' }, `Pose changed by about ${Math.round(verification.pose.angleDelta)}°. The comparison accounts for this and is less certain.`)]
      : []),
    ...(verification?.sideVerdict && verification.sideVerdict !== 'not-checked'
      ? [el('p', { class: 'hint' }, `Side profile: ${verification.sideVerdict}.`)]
      : []));

  const fidelity = last.fidelity;
  const fidelityRoot = $('#fidelity');
  fidelityRoot.replaceChildren(
    el('p', {}, el('b', {}, fidelityLabel(fidelity))),
    ...(fidelity?.checks?.length
      ? [el('ul', { class: 'fidelity-list' }, ...fidelity.checks.map((c) => el('li', { class: c.status },
        el('span', { class: 'dot', 'aria-hidden': 'true' }, c.status === 'pass' ? '✓' : c.status === 'fail' ? '✕' : '!'),
        el('span', {}, c.message),
        el('span', { class: 'score' }, `${Math.round((c.score ?? 0) * 100)}%`))))]
      : []),
    ...(fidelity?.notes?.length ? [el('p', { class: 'hint' }, fidelity.notes.join(' '))] : []));

  const t = last.res.timing;
  const total = attempts.reduce((s, a) => s + a.res.timing.totalMs, 0);
  $('#timing').textContent = `Clothsy try-on: ${sec(t.totalMs)} (upload ${sec(t.uploadMs)} · render ${sec(t.renderMs)} · download ${sec(t.downloadMs)}) · shape check ${Math.round(last.shapeMs)} ms`
    + (last.analysisMs != null ? ` · local garment check ${Math.round(last.analysisMs)} ms` : '')
    + (attempts.length > 1 ? ` · ${attempts.length} attempts, ${sec(total)} in total` : '')
    + (last.res.mode === 'mock' ? ' · mock mode' : '');
}

// ---------- Size planner ----------
function readForm() {
  return Object.fromEntries(new FormData($('#size-form')).entries());
}

const planFor = (g) => planSizes({
  ...readForm(),
  garment: g.type,
  stretch: g.stretch,
  profile: g.profile,
  growthRate: state.growthMode,
  history: state.history,
}, state.chart);

function planDetail(plan) {
  const tile = (lbl, val) => el('div', { class: 'tile' }, el('div', { class: 'lbl' }, lbl), el('div', { class: 'big' }, val || '—'));
  const kids = [];
  if (plan.now || plan.later) {
    kids.push(el('div', { class: 'tiles' },
      tile(`Fits now (week ${plan.week})`, plan.now?.label),
      tile(`Still fits at week ${plan.targetWeek}`, plan.later?.label)));
  }
  kids.push(el('p', { class: 'headline' }, plan.headline));
  if (plan.projections) {
    kids.push(el('ul', { class: 'projections' }, ...Object.entries(plan.projections).map(([week, p]) =>
      el('li', {}, `Week ${week}: ${p.size?.label || 'no size on this chart'}`))));
  }
  if (plan.projectionRange && plan.projectionRange.low?.label !== plan.projectionRange.high?.label) {
    kids.push(el('p', { class: 'projection-range' },
      `Across the growth range, week ${plan.targetWeek} could be ${plan.projectionRange.low?.label || 'no size'} to ${plan.projectionRange.high?.label || 'no size'}. Treat this as a range, not a precise prediction.`));
  }
  if (plan.growth?.model) kids.push(el('p', { class: 'hint' }, describeGrowthModel(plan.growth.model)));
  if (plan.details.length) kids.push(el('ul', {}, ...plan.details.map((d) => el('li', {}, d))));
  return kids;
}

// ---------- Measurements estimated from photos ----------
const measure = initMeasure({
  getPhoto: () => state.person,
  getSide: () => state.side?.profile || null,
  readPhoto: readMeasurePhoto,
  use(around) {
    const form = $('#size-form').elements;
    state.estimates = {};
    for (const [key, e] of Object.entries(around)) {
      form[key].value = Math.round(e.value);
      state.estimates[key] = e;
    }
    renderPlan();
    $('#size-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
});

// What the uncertainty means for the decision she has to make: does the size change within the range?
function renderEstimateNote() {
  const note = $('#estimate-note');
  const used = Object.keys(state.estimates);
  note.hidden = !used.length;
  if (!used.length) return;
  const at = (end) => Object.fromEntries(used.map((k) => [k, state.estimates[k][end]]));
  const sizes = (g, end) => {
    const p = planSizes({ ...readForm(), ...at(end), ...(g && { garment: g.type, stretch: g.stretch, profile: g.profile }), growthRate: state.growthMode, history: state.history }, state.chart);
    return (p.later || null)?.label ?? null;
  };
  const lines = (state.rack.length ? state.rack : [null]).map((g) => {
    const [low, high] = [sizes(g, 'low'), sizes(g, 'high')];
    const name = g ? `${garmentName(g)}: ` : '';
    if (!low && !high) return `${name}above this chart across the whole range. Look for the brand's extended sizes.`;
    return low === high
      ? `${name}${low} across the whole range, so the estimate is good enough to choose.`
      : `${name}between ${low ?? 'a size above this chart'} and ${high ?? 'a size above this chart'}. Measure with a tape before you buy.`;
  });
  note.replaceChildren(
    el('p', {}, el('b', {}, 'These measurements are estimates from your photos.'), ' The size to buy:'),
    el('ul', {}, ...lines.map((l) => el('li', {}, l))));
}

function saveHistory() {
  try {
    if (state.persistHistory) localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history));
    else localStorage.removeItem(HISTORY_KEY);
  } catch { /* storage can be unavailable */ }
}

function addHistory() {
  if (Object.keys(state.estimates).length) {
    $('#history-summary').textContent = 'These are estimates from photos. Saved week after week, their error would look like growth, so only tape measurements can be remembered.';
    return;
  }
  const form = readForm();
  const entry = {
    week: Number(form.week),
    bust: Number(form.bust) || null,
    underBump: Number(form.underBump) || null,
    bump: Number(form.bump) || null,
    recordedAt: new Date().toISOString().slice(0, 10),
  };
  if (!Number.isFinite(entry.week) || entry.week < 1 || entry.week > 42) {
    $('#history-summary').textContent = 'Enter a week from 1 to 42 first.';
    return;
  }
  if (![entry.bust, entry.underBump, entry.bump].some((v) => v > 0)) {
    $('#history-summary').textContent = 'Enter at least one measurement before saving it.';
    return;
  }
  // One entry per week, so a correction replaces the old value.
  state.history = [...state.history.filter((h) => Number(h.week) !== entry.week), entry]
    .sort((a, b) => Number(a.week) - Number(b.week));
  saveHistory();
  renderHistorySummary();
  renderPlan();
}

function renderHistorySummary() {
  const elSummary = $('#history-summary');
  if (!elSummary) return;
  if (!state.history.length) {
    elSummary.textContent = 'No measurements saved. Personal projections need at least 4 weeks of entries.';
    return;
  }
  const model = state.chart ? buildGrowthModel(state.history, state.chart, state.growthMode) : null;
  elSummary.textContent = `${state.history.length} saved week${state.history.length === 1 ? '' : 's'}. ${model ? describeGrowthModel(model) : ''}`;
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
    : planDetail(rack.length ? planFor(rack[0]) : planSizes({ ...input, growthRate: state.growthMode, history: state.history }, state.chart))));
  renderWeeks(input, weekNow);
  renderEstimateNote();
  renderHistorySummary();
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
    const input = { ...form, garment: g.type, stretch: g.stretch, profile: g.profile, growthRate: state.growthMode, history: state.history };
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
    ['Bump depth.', state.side
      ? sideSummary(state.side.profile)
      : 'A front photo shows how wide your bump is, not how far it sticks out. Add an optional side photo for a relative side-profile check. A single photo cannot measure centimetres.'],
    ['Colour.', 'Colours vary between the AI image, your screen and the real garment.'],
    ['It is a preview, not a fit guarantee.', 'The try-on is an AI image. Use it to judge style, and the size planner to choose a size.'],
  ];
  $('#limits').replaceChildren(...items.map(([b, t]) => el('li', {}, el('b', {}, b), ' ', t)));
}

let exampleChart = null;

// The planner reads `chart` (always in body measurements); the note describes the chart the shopper picked.
function setChart(chart, picked = chart) {
  state.chart = chart;
  const name = [picked.brand, picked.name].filter(Boolean).join(' · ');
  $('#chart-note').textContent = `Size chart: ${name || 'chart'}.${picked.note ? ` ${picked.note}` : ''}`;
  renderPlan();
}

async function loadChart() {
  try {
    exampleChart = await (await fetch('data/size-chart.json')).json();
    setChart(exampleChart);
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
    items: items.filter((i) => i.run && !i.run.sim && i.run.attempt === 1).map(({ garment: { dataUrl, features, featuresPromise, classification, typeConfirmed, ...g }, run: { res } }) => ({
      ...g, garment: dataUrl, image: res.image, mode: res.mode, timing: res.timing,
    })),
  };
  const a = el('a', { download: 'rack.json', href: URL.createObjectURL(new Blob([JSON.stringify(sample)], { type: 'application/json' })) });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ---------- End session ----------
async function endSession() {
  state.history = [];
  state.persistHistory = false;
  try { localStorage.removeItem(HISTORY_KEY); } catch { /* ignore */ }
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

// The try-on works as soon as the example chart is loaded. The language packs and the wardrobe,
// product and chart panels start after that, and a failure in them never stops the try-on.
(async () => {
  await loadChart();
  try { await initLanguage(); } catch (err) { console.error(err); }
  try {
    await initPlatform({
      api,
      headers: () => ({
        'X-Session-Id': state.sessionId,
        ...(state.status?.accessCodeRequired ? { 'X-Access-Code': $('#access-code').value.trim() } : {}),
      }),
      announce: say,
      fileToCanvas, canvasToDataUrl, analyzeGarmentImage,
      currency: () => $('#currency').value,
      rackRoom: () => MAX_RACK - state.rack.length,
      addToRack,
      setChart,
      loadExampleChart: async () => exampleChart || (await fetch('data/size-chart.json')).json(),
    });
  } catch (err) {
    console.error(err);
    const p = $('#platform');
    if (p) p.prepend(el('p', { class: 'warn-line', role: 'alert' }, 'The wardrobe tools could not start. The try-on above still works.'));
  }
})();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => { /* installing is optional */ }); });
}
$('#person-file').addEventListener('change', (e) => e.target.files[0] && onPersonFile(e.target.files[0]));
$('#side-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) onSideFile(file);
});
$('#side-result-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) onSideResultFile(file);
});
$('#growth-mode').addEventListener('change', (e) => {
  state.growthMode = e.target.value;
  renderPlan();
});
$('#history-add').addEventListener('click', addHistory);
$('#history-persist').checked = state.persistHistory;
$('#history-persist').addEventListener('change', (e) => {
  state.persistHistory = e.target.checked;
  saveHistory();
  renderHistorySummary();
});
renderHistorySummary();
$('#garment-file').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = ''; // so a removed photo can be added again
  if (files.length) onGarmentFiles(files);
});
$('#tryon-go').addEventListener('click', runTryOn);
$('#tryon-all').addEventListener('click', runAll);
$('#size-form').addEventListener('input', (e) => {
  delete state.estimates[e.target.name]; // her own number replaces the estimate
  renderPlan();
});
$('#end-session').addEventListener('click', endSession);
window.addEventListener('pagehide', () => {
  navigator.sendBeacon?.(api(`session/end?sid=${encodeURIComponent(state.sessionId)}`));
  terminateGarmentWorker();
});
