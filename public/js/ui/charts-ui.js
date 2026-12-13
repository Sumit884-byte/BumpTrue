// Size chart panel: pick a chart, add one from a file / pasted table / screenshot, compare brands.
import { $, el } from './dom.js';
import { fillSelect, button, download, readText } from './common.js';
import {
  normalizeChart, validateChart, chartAge, parseChartCsv, parseChartJson, parseChartText, rowsToChart,
  chartToCsv, toBodyChart, compareSizes, createChartRegistry,
} from '../core/charts.js';

const STORE = 'bumptrue.charts.v1'; // brand charts are public information, not personal data
const COLUMNS = ['label', 'uk', 'us', 'eu', 'bust', 'underBump', 'bumpMax'];
const today = () => new Date().toISOString().slice(0, 10);

function saved() {
  try { const v = JSON.parse(localStorage.getItem(STORE) || '{}'); return { charts: Array.isArray(v.charts) ? v.charts : [], active: v.active || '' }; } catch { return { charts: [], active: '' }; }
}

export async function initCharts(ctx) {
  const { announce } = ctx;
  const registry = createChartRegistry();
  const ease = new Map();
  let draft = null; // the table being checked, before it becomes a chart
  let defaults = null;

  const persist = () => {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        charts: registry.list().filter((c) => c.source.kind !== 'example'), active: $('#chart-select').value,
      }));
    } catch { /* storage may be blocked; the charts still work for this visit */ }
  };
  const say = (text, kind = '') => { const s = $('#chart-status'); s.textContent = text; s.className = `status ${kind}`.trim(); };

  // The chart the planner reads: a garment-measurement chart is turned into body sizes first.
  function effective(chart) {
    if (chart.basis !== 'garment') return { chart, notes: [] };
    return toBodyChart(chart, { easeCm: ease.get(chart.id) ?? 4 });
  }

  function info(chart) {
    const root = $('#chart-info');
    const check = validateChart(chart);
    const age = chartAge(chart);
    const eff = effective(chart);
    const kind = { example: 'Example data, not a real brand', 'brand-published': "Brand's published chart", 'user-imported': 'Imported by you', 'ocr-verified': 'Read from a picture and checked by you' }[chart.source.kind];
    const rows = [
      el('p', {}, el('b', {}, chart.brand || chart.name || 'Chart'), chart.name && chart.brand ? ` · ${chart.name}` : ''),
      el('p', { class: 'hint' }, `${kind}. ${age.label}`),
      chart.source.url ? el('p', { class: 'hint' }, 'Source: ', el('span', { 'data-no-i18n': '' }, chart.source.url)) : '',
      chart.note ? el('p', { class: 'hint' }, chart.note) : '',
      ...check.warnings.filter((w) => !/example chart|Retrieved|more than a year|No retrieval/.test(w)).map((w) => el('p', { class: 'warn-line' }, w)),
      ...(chart.basis === 'garment' ? [
        el('p', { class: 'hint' }, 'These are garment measurements, not body measurements.'),
        (() => {
          const input = el('input', { type: 'number', min: '0', max: '20', step: '0.5', value: String(ease.get(chart.id) ?? 4), 'aria-label': 'Wearing ease in centimetres' });
          input.addEventListener('change', () => { ease.set(chart.id, Number(input.value) || 0); use(chart.id); });
          return el('label', { class: 'mini' }, 'Wearing ease (cm) taken off the garment size', input);
        })(),
        ...eff.notes.map((n) => el('p', { class: 'hint' }, n)),
      ] : []),
      el('div', { class: 'row-actions' },
        button('Download this chart (CSV)', () => download(`${chart.id}.csv`, chartToCsv(chart), 'text/csv')),
        chart.source.kind !== 'example' ? button('Remove this chart', () => { registry.remove(chart.id); refreshSelect(registry.list()[0]?.id); persist(); announce('Chart removed.'); }) : ''),
    ];
    root.replaceChildren(...rows);
  }

  function refreshSelect(active) {
    const sel = $('#chart-select');
    fillSelect(sel, registry.list().map((c) => [c.id, `${c.brand || c.name}${c.name && c.brand ? ` · ${c.name}` : ''}${c.source.kind === 'example' ? ' (example)' : ''}`]));
    sel.value = registry.get(active) ? active : registry.list()[0].id;
    use(sel.value);
    refreshCompare();
  }

  function use(id) {
    const chart = registry.get(id);
    if (!chart) return;
    ctx.setChart(effective(chart).chart, chart);
    info(chart);
    refreshCompare();
  }

  // ---------- compare ----------
  function refreshCompare() {
    const current = registry.get($('#chart-select').value);
    if (!current) return;
    const others = registry.list().filter((c) => c.id !== current.id);
    const a = $('#cmp-a');
    const b = $('#cmp-b');
    fillSelect(a, current.sizes.map((s) => [s.label, `${current.brand || current.name} ${s.label}`]));
    fillSelect(b, others.length ? others.map((c) => [c.id, `${c.brand || c.name}`]) : [['', 'Add another chart first']]);
    showCompare();
  }
  function showCompare() {
    const current = registry.get($('#chart-select').value);
    const other = registry.get($('#cmp-b').value);
    const root = $('#cmp-result');
    if (!current || !other) { root.replaceChildren(el('p', { class: 'hint' }, 'Add a second brand chart to compare sizes.')); return; }
    const r = compareSizes(effective(current).chart, $('#cmp-a').value, effective(other).chart);
    root.replaceChildren(r ? el('p', {}, r.note) : el('p', { class: 'hint' }, 'Could not compare those sizes.'),
      r ? el('p', { class: 'hint' }, 'Labels are not standard between brands, so the comparison uses the measurements.') : '');
  }
  $('#cmp-a').addEventListener('change', showCompare);
  $('#cmp-b').addEventListener('change', showCompare);
  $('#chart-select').addEventListener('change', (e) => { use(e.target.value); persist(); announce('Size chart changed. The size planner now uses it.'); });

  // ---------- adding a chart ----------
  function accept(result, label) {
    if (!result.ok) {
      say(`${label} was not added. ${result.errors.slice(0, 6).map((e) => e.message).join(' ')}${result.errors.length > 6 ? ' …' : ''}`, 'warn');
      return false;
    }
    registry.add(result.chart);
    refreshSelect(result.chart.id);
    persist();
    say(`Added ${result.chart.brand || result.chart.name || 'the chart'}.${result.warnings.length ? ` ${result.warnings.join(' ')}` : ''}`, result.warnings.length ? 'warn' : 'ok');
    announce('Size chart added and selected.');
    return true;
  }

  $('#chart-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await readText(file);
      const result = /\.json$/i.test(file.name) || /^\s*[{[]/.test(text) ? parseChartJson(text, { defaults }) : parseChartCsv(text, { defaults });
      if (result.ok && !result.chart.source.retrievedAt) result.chart.source.retrievedAt = today();
      accept(result, file.name);
    } catch (err) { say(err.message || 'Could not read that file.', 'warn'); }
  });

  // ---------- a screenshot or pasted text, checked cell by cell ----------
  function parseColumns() {
    const names = $('#chart-columns').value.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    const bad = names.filter((n) => !COLUMNS.includes(n));
    if (bad.length) { say(`Unknown column name: ${bad.join(', ')}. Use: ${COLUMNS.join(', ')}.`, 'warn'); return null; }
    if (!names.includes('label') || !names.includes('bust') || !names.includes('underBump') || !names.includes('bumpMax')) {
      say('The column order must include label, bust, underBump and bumpMax.', 'warn');
      return null;
    }
    return names;
  }

  $('#chart-read').addEventListener('click', async () => {
    const file = $('#chart-image').files[0];
    if (!file) { say('Choose a screenshot first.', 'warn'); return; }
    say('Loading the screenshot reader and reading the picture. This can take a little while the first time…');
    try {
      const { readTableText } = await import('../ocr.js');
      const canvas = await ctx.fileToCanvas(file);
      const text = await readTableText(canvas);
      $('#chart-text').value = text;
      say('Read the picture. Check the text, fix any mistakes, then press "Check the table".', 'ok');
    } catch (err) { say(`${err.message || 'The reader failed.'} You can paste the table text instead.`, 'warn'); }
  });

  $('#chart-check').addEventListener('click', () => {
    const columns = parseColumns();
    if (!columns) return;
    const { rows, skipped } = parseChartText($('#chart-text').value, { columns });
    if (!rows.length) { say('No table rows found. Each row should start with the size, then the numbers.', 'warn'); return; }
    draft = rows;
    say(`Found ${rows.length} row${rows.length === 1 ? '' : 's'}.${skipped.length ? ` Skipped ${skipped.length} line${skipped.length === 1 ? '' : 's'} that did not look like a size.` : ''} Check every number against the original.`, 'ok');
    verifyTable(rows);
  });

  function cellInput(row, key, i, value) {
    const flagged = row.issues.includes(key) || row.corrected.includes(key);
    const input = el('input', { type: 'text', inputmode: 'decimal', 'aria-label': `${row.cells.label || `row ${row.line}`} ${key} ${i === 0 ? 'minimum' : i === 1 ? 'maximum' : ''}`.trim(), size: '6' });
    input.value = value ?? '';
    if (flagged) { input.classList.add('check'); input.title = row.corrected.includes(key) ? 'We changed a letter to a digit. Please check.' : 'We could not read this. Please type it.'; }
    return input;
  }

  function verifyTable(rows) {
    const root = $('#chart-verify');
    const table = el('table', { class: 'verify-table' },
      el('thead', {}, el('tr', {}, ...['Size', 'UK', 'Bust min', 'Bust max', 'Under-bump min', 'Under-bump max', 'Bump max'].map((h) => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, ...rows.map((r) => {
        const c = r.cells;
        const label = el('input', { type: 'text', 'aria-label': `Size name, row ${r.line}`, size: '5' }); label.value = c.label || '';
        const uk = el('input', { type: 'text', 'aria-label': `UK size, row ${r.line}`, size: '5' }); uk.value = c.uk || '';
        const cells = [label, uk, cellInput(r, 'bust', 0, c.bust?.[0]), cellInput(r, 'bust', 1, c.bust?.[1]), cellInput(r, 'underBump', 0, c.underBump?.[0]), cellInput(r, 'underBump', 1, c.underBump?.[1]), cellInput(r, 'bumpMax', 0, c.bumpMax)];
        return el('tr', { 'data-line': String(r.line) }, ...cells.map((i) => el('td', {}, i)));
      })));
    const meta = {
      brand: el('input', { type: 'text', maxlength: '60', 'aria-label': 'Brand' }),
      name: el('input', { type: 'text', maxlength: '60', 'aria-label': 'Chart name' }),
      unit: el('select', { 'aria-label': 'Unit' }, el('option', { value: 'cm' }, 'Centimetres'), el('option', { value: 'in' }, 'Inches')),
      basis: el('select', { 'aria-label': 'What the numbers measure' }, el('option', { value: 'body' }, 'Body measurements'), el('option', { value: 'garment' }, 'Garment measurements')),
      url: el('input', { type: 'url', maxlength: '300', 'aria-label': 'Where the chart is published' }),
      date: el('input', { type: 'date', 'aria-label': 'Date you read it', value: today() }),
    };
    const confirm = el('input', { type: 'checkbox', id: 'chart-confirm' });
    const use$ = el('button', { type: 'button', class: 'btn', disabled: '' }, 'Use this chart');
    confirm.addEventListener('change', () => { use$.disabled = !confirm.checked; });
    use$.addEventListener('click', () => {
      const edited = [...table.querySelectorAll('tbody tr')].map((tr) => {
        const [label, uk, b0, b1, u0, u1, bump] = [...tr.querySelectorAll('input')].map((i) => i.value.trim());
        return { label, uk, bust: [b0, b1], underBump: [u0, u1], bumpMax: bump };
      });
      const result = rowsToChart(edited, {
        brand: meta.brand.value, name: meta.name.value, unit: meta.unit.value, basis: meta.basis.value,
        source: { kind: 'ocr-verified', url: meta.url.value, retrievedAt: meta.date.value, note: 'Typed or read from a picture, then checked by the shopper.' },
      }, { defaults });
      if (accept(result, 'The table')) { root.replaceChildren(); draft = null; }
    });
    root.replaceChildren(
      el('p', { class: 'hint' }, 'Boxes with a coloured edge were hard to read. Nothing is used until you tick the box below.'),
      el('div', { class: 'table-scroll' }, table),
      el('div', { class: 'grid' },
        el('label', { class: 'field' }, 'Brand', meta.brand), el('label', { class: 'field' }, 'Chart name', meta.name),
        el('label', { class: 'field' }, 'Unit', meta.unit), el('label', { class: 'field' }, 'The numbers measure', meta.basis),
        el('label', { class: 'field' }, 'Where it is published (optional)', meta.url), el('label', { class: 'field' }, 'Date you read it', meta.date)),
      el('label', { class: 'check', for: 'chart-confirm' }, confirm, ' I checked every number against the brand\'s own chart.'),
      el('div', { class: 'actions' }, use$));
  }

  // ---------- start up ----------
  const raw = await ctx.loadExampleChart();
  defaults = { growth: raw.growth, stretchAllowance: raw.stretchAllowance };
  registry.add(normalizeChart({ ...raw, source: { kind: 'example', note: raw.note } }, { defaults }));
  const memory = saved();
  for (const c of memory.charts) {
    const r = parseChartJson(c, { defaults });
    if (r.ok) registry.add(r.chart);
  }
  refreshSelect(memory.active || registry.list()[0].id);
  return { registry };
}
