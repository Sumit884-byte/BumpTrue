import {
  loadBodyModel, analyze, measureOf, imageStats, fileToCanvas, loadCanvas,
  canvasToDataUrl, cropToBody, drawWithLines,
} from './vision.js';
import { photoChecks } from './core/photo.js';
import { compareShape, chooseLegRef } from './core/shape.js';
import { planSizes } from './core/sizes.js';
import { slimWarp } from './sim.js';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v; else n.setAttribute(k, v);
  }
  for (const k of kids) n.append(k);
  return n;
};
const newSessionId = () => (crypto.randomUUID ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''));
const api = (path) => `${window.BUMPTRUE_API ? `${window.BUMPTRUE_API}/` : ''}api/${path}`;
const sec = (ms) => `${(ms / 1000).toFixed(1)} s`;

const state = {
  sessionId: newSessionId(),
  status: null,
  person: null, // { canvas, analysis }
  garment: null, // { dataUrl }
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

async function onGarmentFile(file) {
  try {
    const canvas = await fileToCanvas(file);
    state.garment = { dataUrl: canvasToDataUrl(canvas) };
    const img = $('#garment-preview');
    img.src = state.garment.dataUrl;
    img.hidden = false;
    $('#garment-drop-text').hidden = true;
    if (!$('#garment-title').value) $('#garment-title').value = file.name.replace(/\.[a-z]+$/i, '').replace(/[-_]+/g, ' ').slice(0, 120);
  } catch (err) {
    state.garment = null;
    alert(err.message || 'Could not read that image.');
  }
  updateTryButton();
}

function updateTryButton() {
  const ready = state.status && state.person && state.garment && !state.busy;
  $('#tryon-go').disabled = !ready;
  $('#tryon-hint').textContent = state.busy ? 'Working…'
    : !state.person ? 'Add a photo that passes the check.'
      : !state.garment ? 'Add a garment photo.'
        : !state.status ? 'Connecting to the try-on server…' : 'Uses one try-on credit. If the shape check fails we try once more.';
}

// ---------- Try-on + shape check ----------
async function callTryOn(personCanvas, attempt) {
  const res = await fetch(api('tryon'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Session-Id': state.sessionId,
      ...(state.status?.accessCodeRequired ? { 'X-Access-Code': $('#access-code').value.trim() } : {}),
    },
    body: JSON.stringify({
      person: canvasToDataUrl(personCanvas),
      garment: state.garment.dataUrl,
      title: $('#garment-title').value.trim() || 'Maternity garment',
      consent: true,
      attempt,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Try-on failed (${res.status}).`);
  return body;
}

function simFor(attempt) {
  if ($('#dev-panel').hidden) return null;
  const mode = $('#sim-mode').value;
  if (mode === 'all' || (mode === 'first' && attempt === 1)) return Number($('#sim-strength').value);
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

let timerHandle = null;
function startProgress(text) {
  $('#progress').hidden = false;
  $('#progress-text').textContent = text;
  const t0 = performance.now();
  clearInterval(timerHandle);
  timerHandle = setInterval(() => { $('#progress-timer').textContent = sec(performance.now() - t0); }, 100);
}
function stopProgress() { clearInterval(timerHandle); $('#progress').hidden = true; }

async function runTryOn() {
  state.busy = true;
  updateTryButton();
  $('#step-result').hidden = false;
  for (const id of ['#verdict', '#figures', '#shape-checks', '#attempt-log']) $(id).replaceChildren();
  $('#verdict').hidden = true;
  $('#shape-notes').textContent = '';
  $('#timing').textContent = '';
  $('#step-result').scrollIntoView({ behavior: 'smooth', block: 'start' });

  let base = state.person;
  const attempts = [];
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      startProgress(attempt === 1 ? 'Making your try-on with Clothsy…' : 'Shape changed. Trying once more with a tighter crop…');
      const res = await callTryOn(base.canvas, attempt);
      $('#progress-text').textContent = 'Checking your shape was kept…';
      let resultCanvas = await loadCanvas(res.image);
      const t0 = performance.now();
      const sim = simFor(attempt);
      if (sim) {
        const pre = await analyze(resultCanvas);
        if (pre.poses.length) resultCanvas = slimWarp(resultCanvas, pre.poses[0], sim);
      }
      const check = await shapeCheck(base, resultCanvas);
      const shapeMs = performance.now() - t0;
      attempts.push({ attempt, res, base, resultCanvas, shapeMs, sim, ...check });
      renderAttemptLog(attempts);
      if (check.cmp.verdict !== 'fail') break;
      if (attempt === 1) {
        const cropped = cropToBody(base.canvas, base.analysis.poses[0]);
        const ca = await analyze(cropped);
        if (ca.raw.length === 1 && ca.masks.length) base = { canvas: cropped, analysis: ca };
      }
    }
    stopProgress();
    renderResult(attempts);
  } catch (err) {
    stopProgress();
    showVerdict('error', 'The try-on did not finish', err.message);
    renderAttemptLog(attempts);
  } finally {
    state.busy = false;
    updateTryButton();
    loadStatus();
  }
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
  const maskW = (an) => an.masks[0]?.width || an.width;

  if (cmp.verdict === 'pass') {
    const height = cmp.checks.some((c) => c.key === 'height' && c.status !== 'skip');
    showVerdict('pass', 'Your shape was kept', `We measured the width of your bump and hips${height ? ' and your height' : ''} on your photo and on the preview. They match. A front view can't show how far your bump sticks out, so under a loose garment, check that it still looks like you.`);
  } else if (cmp.verdict === 'warn') {
    showVerdict('warn', 'Shown with a warning', 'We measured a small change. Look closely before relying on this preview.');
  } else {
    showVerdict('fail', 'We hid this preview', `The AI changed your body shape, and it happened again when we retried. We won't show you a preview that misrepresents your body. Try another photo (plain fitted clothes, arms away from your sides) or another garment.`);
  }

  const yours = drawWithLines(last.base.canvas, last.before, maskW(last.base.analysis));
  const figs = [el('figure', {}, yours, el('figcaption', {}, 'Your photo'))];
  if (cmp.verdict === 'fail') {
    const box = el('div', { class: 'hidden-preview' }, 'Preview hidden because it changed your shape.');
    if (state.dev) {
      // Test mode only: inspect what was hidden, to tell real reshaping from a false alarm.
      const btn = el('button', { class: 'btn ghost', type: 'button' }, 'Show it anyway (test mode)');
      btn.addEventListener('click', () => box.replaceWith(drawWithLines(last.resultCanvas, last.after, maskW(last.analysis))));
      box.append(el('br'), btn);
    }
    figs.push(el('figure', {}, box, el('figcaption', {}, 'Try-on result (hidden)')));
  } else {
    const theirs = drawWithLines(last.resultCanvas, last.after, maskW(last.analysis));
    figs.push(el('figure', {}, theirs, el('figcaption', {}, `Try-on: ${$('#garment-title').value || 'garment'}`)));
  }
  $('#figures').replaceChildren(...figs);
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

function renderPlan() {
  if (!state.chart) return;
  const input = readForm();
  const plan = planSizes(input, state.chart);
  const box = $('#size-result');
  const tile = (lbl, val) => el('div', { class: 'tile' }, el('div', { class: 'lbl' }, lbl), el('div', { class: 'big' }, val || '—'));
  const kids = [];
  if (plan.now || plan.later) {
    kids.push(el('div', { class: 'tiles' },
      tile(`Fits now (week ${plan.week})`, plan.now?.label),
      tile(`Still fits at week ${plan.targetWeek}`, plan.later?.label)));
  }
  kids.push(el('p', { class: 'headline' }, plan.headline));
  if (plan.details.length) kids.push(el('ul', {}, ...plan.details.map((d) => el('li', {}, d))));
  box.replaceChildren(...kids);
  renderLimits(input);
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

// ---------- End session ----------
async function endSession() {
  try {
    await fetch(api('session/end'), { method: 'POST', headers: { 'X-Session-Id': state.sessionId } });
  } catch { /* server unreachable: nothing stored there anyway */ }
  location.reload();
}

// ---------- Wire up ----------
wireConsent();
loadStatus();
loadChart();
$('#person-file').addEventListener('change', (e) => e.target.files[0] && onPersonFile(e.target.files[0]));
$('#garment-file').addEventListener('change', (e) => e.target.files[0] && onGarmentFile(e.target.files[0]));
$('#tryon-go').addEventListener('click', () => { if (!state.busy) runTryOn(); });
$('#size-form').addEventListener('input', renderPlan);
$('#end-session').addEventListener('click', endSession);
window.addEventListener('pagehide', () => {
  navigator.sendBeacon?.(api(`session/end?sid=${encodeURIComponent(state.sessionId)}`));
});
