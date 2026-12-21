'use strict';

/**
 * Time Breakdown — the companion page of a QA report (`<report>_TimeBreakdown.html`).
 *
 * Same design system as the report (report.css) plus time_breakdown.css. Layout, in this order:
 *   1. Time Breakdown (category cards, bars, reconciliation)  — always visible
 *   2. Execution Phases   3. Claude / AI Operations   4. Test Case Time   5. Timeline   6. Other / Overhead
 *
 * THE GOVERNING RULE (observability README §1): measure what can be proven, mark the rest Unavailable.
 * A category whose `ms` is `null` renders "Unavailable" with its `reason` — never `0s`, never an estimate.
 * Unavailable categories are left out of every sum, and the reconciliation line says so.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { ReportModelError, DEFAULT_STATUSES, TONES } = require('./model');

const ASSETS_DIR = path.join(__dirname, 'assets');
// LF only — see render.js: CRLF in an inline script changes the CSP hash the browser computes.
const readAsset = (name) => fs.readFileSync(path.join(ASSETS_DIR, name), 'utf8').replace(/\r\n/g, '\n').trimEnd();

const CATEGORY_DEFAULTS = {
  exec: { label: 'Test Case Execution', swatch: 'time-exec' },
  wait: { label: 'Waiting', swatch: 'time-wait' },
  claude: { label: 'Claude / AI Processing', swatch: 'time-claude' },
  report: { label: 'Reporting', swatch: 'time-report' },
  overhead: { label: 'Other / Overhead', swatch: 'time-overhead' },
};
const CATEGORY_ORDER = Object.keys(CATEGORY_DEFAULTS);

const esc = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function fail(p, m) { throw new ReportModelError(`${p}: ${m}`); }
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---- formatting -------------------------------------------------------------------------------
function fmtDur(ms) {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60;
  return `${h ? `${h}h ` : ''}${h || m ? `${m}m ` : ''}${r}s`;
}
/** Millisecond precision for short values, like the reference. */
function fmtPrecise(ms) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 10000) return `${(ms / 1000).toFixed(2)}s`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return fmtDur(ms);
}
const fmtTime = (iso) => (iso ? new Date(iso).toISOString().slice(11, 19) : '-');
const fmtUtc = (iso) => (iso ? `${new Date(iso).toISOString().replace('T', ' ').slice(0, 19)} UTC` : 'Unavailable');
const pct = (v, total) => (total > 0 ? (v / total) * 100 : 0).toFixed(1);

// ---- normalisation ----------------------------------------------------------------------------
function ms(value, p, { allowNull = true } = {}) {
  if (value === undefined || value === null) {
    if (allowNull) return null;
    fail(p, 'is required');
  }
  if (!Number.isFinite(value) || value < 0) fail(p, 'must be a non-negative number of milliseconds (or null when not measured)');
  return value;
}
function iso(value, p) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail(p, 'must be an ISO-8601 timestamp');
  if (!/Z$|[+-]\d\d:?\d\d$/.test(value)) fail(p, 'must carry a UTC offset (use "…Z") — a local time is ambiguous');
  return value;
}
function str(value, p, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) fail(p, 'must be a non-empty string');
    return null;
  }
  if (typeof value !== 'string') fail(p, 'must be a string');
  return value;
}
function arr(value, p) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(p, 'must be an array');
  return value;
}
function detail(value, p) {
  if (value === undefined || value === null) return null;
  if (!isObj(value)) fail(p, 'must be an object');
  return {
    before: str(value.before, `${p}.before`),
    after: str(value.after, `${p}.after`),
    steps: arr(value.steps, `${p}.steps`).map((s, i) => str(s, `${p}.steps[${i}]`, { required: true })),
    note: str(value.note, `${p}.note`),
  };
}

function normalizeTimeBreakdown(raw) {
  if (!isObj(raw)) fail('model', 'must be a JSON object');
  const total = ms(raw.meta && raw.meta.totalMs, 'meta.totalMs');
  const meta = {
    totalMs: total,
    start: iso(raw.meta && raw.meta.start, 'meta.start'),
    end: iso(raw.meta && raw.meta.end, 'meta.end'),
    totalReason: str(raw.meta && raw.meta.totalReason, 'meta.totalReason'),
    // The run had not finished when this page was built: the total is the time elapsed up to the last recorded
    // event, labelled as such — a measured elapsed time, not a final duration.
    inProgress: raw.meta && raw.meta.inProgress === true,
  };
  if (total === null && !meta.totalReason) fail('meta.totalReason', 'is required when meta.totalMs is null — say why the run duration was not measured');

  // Categories: every one declared is shown, in order; the five known keys come first when present.
  const cats = arr(raw.categories, 'categories').map((c, i) => {
    const p = `categories[${i}]`;
    if (!isObj(c)) fail(p, 'must be an object');
    const key = str(c.key, `${p}.key`, { required: true });
    const def = CATEGORY_DEFAULTS[key] || { label: key, swatch: 'time-overhead' };
    const value = ms(c.ms, `${p}.ms`);
    if (value === null && !str(c.reason, `${p}.reason`)) fail(`${p}.reason`, 'is required when ms is null — "Unavailable" must say why');
    return { key, label: str(c.label, `${p}.label`) || def.label, swatch: def.swatch, ms: value, reason: str(c.reason, `${p}.reason`) };
  });
  if (new Set(cats.map((c) => c.key)).size !== cats.length) fail('categories', 'keys must be unique');
  if (cats.length === 0) fail('categories', 'at least one category is required');

  const phases = arr(raw.phases, 'phases').map((ph, i) => {
    const p = `phases[${i}]`;
    return {
      name: str(ph.name, `${p}.name`, { required: true }), start: iso(ph.start, `${p}.start`), end: iso(ph.end, `${p}.end`),
      ms: ms(ph.ms, `${p}.ms`), detail: detail(ph.detail, `${p}.detail`),
      children: arr(ph.children, `${p}.children`).map((c, j) => ({
        name: str(c.name, `${p}.children[${j}].name`, { required: true }), start: iso(c.start, `${p}.children[${j}].start`),
        end: iso(c.end, `${p}.children[${j}].end`), ms: ms(c.ms, `${p}.children[${j}].ms`), detail: detail(c.detail, `${p}.children[${j}].detail`),
      })),
    };
  });

  const ai = arr(raw.aiOperations, 'aiOperations').map((a, i) => ({
    operation: str(a.operation, `aiOperations[${i}].operation`, { required: true }),
    relatedTcs: arr(a.relatedTcs, `aiOperations[${i}].relatedTcs`).map(String),
    start: iso(a.start, `aiOperations[${i}].start`), end: iso(a.end, `aiOperations[${i}].end`),
    ms: ms(a.ms, `aiOperations[${i}].ms`), detail: detail(a.detail, `aiOperations[${i}].detail`),
  }));

  const statuses = arr(raw.statuses, 'statuses').length
    ? raw.statuses.map((s, i) => {
      if (!TONES.includes(s.tone || 'neutral')) fail(`statuses[${i}].tone`, `unknown tone "${s.tone}"`);
      return { key: str(s.key, `statuses[${i}].key`, { required: true }), label: str(s.label, `statuses[${i}].label`) || s.key, tone: s.tone || 'neutral' };
    })
    : DEFAULT_STATUSES;
  const statusKeys = new Set(statuses.map((s) => s.key));
  const rows = arr(raw.testCases, 'testCases').map((t, i) => {
    const p = `testCases[${i}]`;
    const status = str(t.status, `${p}.status`, { required: true });
    if (!statusKeys.has(status)) fail(`${p}.status`, `"${status}" is not declared in statuses`);
    return {
      id: str(t.id, `${p}.id`, { required: true }), title: str(t.title, `${p}.title`) || '', status, category: str(t.category, `${p}.category`),
      start: iso(t.start, `${p}.start`), end: iso(t.end, `${p}.end`), partial: t.timing === 'partial',
      executionMs: ms(t.executionMs, `${p}.executionMs`), waitingMs: ms(t.waitingMs, `${p}.waitingMs`),
      claudeMs: ms(t.claudeMs, `${p}.claudeMs`), reportingMs: ms(t.reportingMs, `${p}.reportingMs`),
    };
  });

  const timeline = arr(raw.timeline, 'timeline').map((t, i) => ({ at: iso(t.at, `timeline[${i}].at`), label: str(t.label, `timeline[${i}].label`, { required: true }) }));
  const overhead = arr(raw.overhead, 'overhead').map((o, i) => ({
    label: str(o.label, `overhead[${i}].label`, { required: true }), ms: ms(o.ms, `overhead[${i}].ms`, { allowNull: false }),
    start: iso(o.start, `overhead[${i}].start`), end: iso(o.end, `overhead[${i}].end`), detail: detail(o.detail, `overhead[${i}].detail`),
  }));

  return {
    title: str(raw.title, 'title') || 'Execution Time Breakdown',
    documentTitle: str(raw.documentTitle, 'documentTitle'),
    backHref: str(raw.backHref, 'backHref'), backLabel: str(raw.backLabel, 'backLabel') || 'Back to QA Report',
    meta, categories: cats, phases, phasesNote: str(raw.phasesNote, 'phasesNote'), aiOperations: ai,
    statuses, testCases: rows, testCasesNote: str(raw.testCasesNote, 'testCasesNote'), timeline, overhead,
    overheadNote: str(raw.overheadNote, 'overheadNote'),
  };
}

// ---- rendering --------------------------------------------------------------------------------
const dataAttr = (d) => esc(JSON.stringify(d));

function popup(title, startIso, endIso, durMs, totalMs, d) {
  return {
    title,
    start: fmtUtc(startIso), end: fmtUtc(endIso), duration: durMs === null ? 'Unavailable' : fmtPrecise(durMs),
    share: durMs !== null && totalMs ? `${pct(durMs, totalMs)}% of total` : 'Unavailable',
    before: (d && d.before) || '-', after: (d && d.after) || '-',
    steps: d && d.steps.length ? d.steps : ['No notes were recorded for this window.'], note: (d && d.note) || '',
  };
}
const durCell = (v, cls = 'num') => (v === null
  ? `<td class="${cls}"><span class="tb-unavailable-val" title="Not measured">Unavailable</span></td>`
  : `<td class="${cls}">${fmtPrecise(v)}</td>`);

function renderTimeBreakdown(rawModel) {
  const m = normalizeTimeBreakdown(rawModel);
  const total = m.meta.totalMs;

  // Overhead is a RESIDUAL. Computed only from what was measured, and only when no explicit one was given.
  let cats = m.categories.slice();
  const explicitOverhead = cats.find((c) => c.key === 'overhead');
  const measuredSum = cats.filter((c) => c.key !== 'overhead' && c.ms !== null).reduce((s, c) => s + c.ms, 0);
  const unmeasured = cats.filter((c) => c.key !== 'overhead' && c.ms === null);
  let discrepancy = null;
  if (!explicitOverhead && total !== null) {
    const residual = total - measuredSum;
    if (residual < -1000) {
      discrepancy = `The measured categories add up to ${fmtDur(measuredSum)}, more than the Total Duration (${fmtDur(total)}). `
        + 'A category was summed raw instead of merged, or the log is wrong — Other / Overhead is not shown as a negative number.';
      cats.push({ key: 'overhead', label: CATEGORY_DEFAULTS.overhead.label, swatch: 'time-overhead', ms: null, reason: 'Would be negative — see the discrepancy warning.' });
    } else {
      cats.push({
        key: 'overhead', label: CATEGORY_DEFAULTS.overhead.label, swatch: 'time-overhead', ms: Math.max(0, residual),
        reason: unmeasured.length ? `Includes ${unmeasured.map((c) => c.label).join(' and ')}, which were not measured` : null,
      });
    }
  }
  cats = [...CATEGORY_ORDER.map((k) => cats.find((c) => c.key === k)).filter(Boolean), ...cats.filter((c) => !CATEGORY_ORDER.includes(c.key))];

  const card = (c) => {
    if (c.ms === null) {
      return `<div class="tb-cat-card unavailable dashboard-card"><div class="val tb-unavailable-val">Unavailable</div><div class="pct">&mdash;</div><div class="lbl"><span class="swatch" style="background:var(--time-unavailable)"></span>${esc(c.label)}</div><div class="why">${esc(c.reason)}</div></div>`;
    }
    return `<div class="tb-cat-card ${esc(c.key)} dashboard-card"><div class="val">${fmtDur(c.ms)}</div><div class="pct">${total ? `${pct(c.ms, total)}%` : '&mdash;'}</div><div class="lbl"><span class="swatch" style="background:var(--${c.swatch})"></span>${esc(c.label)}</div>${c.reason ? `<div class="why">${esc(c.reason)}</div>` : ''}</div>`;
  };
  const bar = (c) => {
    const w = c.ms !== null && total ? pct(c.ms, total) : '0.0';
    const val = c.ms === null ? 'Unavailable' : `${fmtDur(c.ms)}${total ? ` &middot; ${pct(c.ms, total)}%` : ''}`;
    return `<div class="tb-bar-row"><div class="tb-bar-label"><span class="swatch" style="display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--${c.ms === null ? 'time-unavailable' : c.swatch})"></span>${esc(c.label)}</div><div class="tb-bar-track"><div class="tb-bar-fill" style="width:${w}%;background:var(--${c.swatch})"></div></div><div class="tb-bar-value">${val}</div></div>`;
  };

  const accounted = cats.filter((c) => c.ms !== null).reduce((s, c) => s + c.ms, 0);
  let reconcile;
  if (discrepancy) {
    reconcile = `<div class="tb-warning"><div class="w-title">&#9888; Time accounting discrepancy detected</div>${esc(discrepancy)}</div>`;
  } else if (total === null) {
    reconcile = `<div class="tb-reconcile">Total Duration is <b>Unavailable</b> &mdash; ${esc(m.meta.totalReason)}. Categories above are shown as measured; they cannot be reconciled to a total.</div>`;
  } else if (Math.abs(Math.round(accounted / 1000) - Math.round(total / 1000)) > 1) {
    reconcile = `<div class="tb-warning"><div class="w-title">&#9888; Time accounting discrepancy detected</div>Total Duration: ${fmtDur(total)}<br>Accounted Duration: ${fmtDur(accounted)}<br>Difference: ${fmtDur(Math.abs(total - accounted))}</div>`;
  } else {
    reconcile = `<div class="tb-reconcile">Accounted Time: <b>${fmtDur(accounted)}</b> &nbsp;=&nbsp; ${m.meta.inProgress ? 'Elapsed So Far' : 'Total Duration'}: <b>${fmtDur(total)}</b> &nbsp;&#10003;${unmeasured.length ? ` &mdash; ${esc(unmeasured.map((c) => c.label).join(' and '))} not measured, so counted inside Other / Overhead` : ''}</div>`;
  }

  const out = [];
  out.push(m.backHref ? `<a class="tb-back" href="${esc(m.backHref)}">&larr; ${esc(m.backLabel)}</a>` : '');
  out.push(`<div class="header"><h1>${esc(m.title)}</h1></div>`);
  out.push(`<div class="meta-card dashboard-card"><div class="field-row">
<div class="field"><span class="k">${m.meta.inProgress ? 'Elapsed So Far' : 'Total Duration'}</span><span class="v">${total === null ? 'Unavailable' : fmtDur(total)}</span></div>
<div class="field"><span class="k">Execution Start</span><span class="v">${fmtUtc(m.meta.start)}</span></div>
<div class="field"><span class="k">${m.meta.inProgress ? 'Last Recorded Event' : 'Execution End'}</span><span class="v">${fmtUtc(m.meta.end)}</span></div>
</div></div>`);
  out.push(`<h2 class="section-num">1. Time Breakdown</h2>
<div class="tb-cat-cards">
${cats.map(card).join('\n')}
</div>
<div class="dashboard-card"><div class="tb-bars">
${cats.map(bar).join('\n')}
</div>
${reconcile}
</div>`);

  // 2. Phases
  const phaseRow = (name, start, end, d, durMs, sub) => `<tr class="tb-oh-click${sub ? ' tb-sub' : ''}" role="button" tabindex="0" data-detail="${dataAttr(popup(name, start, end, durMs, total, d))}"><td>${sub ? '<span class="tb-sub-arrow">&#8627;</span>' : ''}${esc(name)}</td><td>${fmtTime(start)}</td><td>${fmtTime(end)}</td>${durCell(durMs)}<td class="num">${durMs !== null && total ? `${pct(durMs, total)}%` : '&mdash;'}</td><td class="oh-more">Details &rsaquo;</td></tr>`;
  const phaseRows = m.phases.flatMap((ph) => [
    phaseRow(ph.name, ph.start, ph.end, ph.detail, ph.ms, false),
    ...ph.children.map((c) => phaseRow(c.name, c.start, c.end, c.detail, c.ms, true)),
  ]).join('\n');
  const repCat = cats.find((c) => c.key === 'report');
  const tfoot = repCat && repCat.ms !== null
    ? `<tfoot><tr><td colspan="3"><b>Total Reporting Time</b> <span class="tb-foot-note">(the Reporting card)</span></td><td class="num"><b>${fmtPrecise(repCat.ms)}</b></td><td colspan="2"></td></tr></tfoot>` : '';
  const sec2 = `<details class="tb-sec" open><summary>2. Execution Phases</summary>
${m.phasesNote ? `<div class="tb-phase-note">${esc(m.phasesNote)}</div>` : ''}
<div class="dashboard-card tb-table-wrap">
${m.phases.length ? `<table class="tb-table">
<thead><tr><th>Phase</th><th>Start</th><th>End</th><th class="num">Duration</th><th class="num">%</th><th></th></tr></thead>
<tbody>
${phaseRows}
</tbody>
${tfoot}
</table>` : '<div class="empty">No phases recorded for this run.</div>'}
</div>
</details>`;

  // 3. AI operations
  const aiRows = m.aiOperations.map((a) => `<tr class="tb-oh-click" role="button" tabindex="0" data-detail="${dataAttr(popup(a.operation, a.start, a.end, a.ms, total, a.detail))}"><td>${esc(a.operation)}</td><td>${esc(a.relatedTcs.join(', '))}</td><td>${fmtTime(a.start)}</td><td>${fmtTime(a.end)}</td>${durCell(a.ms)}<td class="oh-more">Details &rsaquo;</td></tr>`).join('');
  const aiCat = cats.find((c) => c.key === 'claude');
  const aiEmpty = aiCat && aiCat.ms === null
    ? `<div class="empty">Unavailable &mdash; ${esc(aiCat.reason)}</div>` : '<div class="empty">No AI operations recorded for this run.</div>';
  const sec3 = `<details class="tb-sec" open><summary>3. Claude / AI Operations</summary>
<div class="dashboard-card tb-table-wrap">
${m.aiOperations.length ? `<table class="tb-table">
<thead><tr><th>Operation</th><th>Related TC</th><th>Start</th><th>End</th><th class="num">Duration</th><th></th></tr></thead>
<tbody>${aiRows}</tbody>
</table>` : aiEmpty}
</div>
</details>`;

  // 4. Test case time
  const slugCat = (c) => String(c || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const catList = [...new Set(m.testCases.map((t) => t.category).filter(Boolean))];
  const toneOf = new Map(m.statuses.map((s) => [s.key, s]));
  const sumKnown = (vals) => (vals.every((v) => v === null) ? null : vals.reduce((s, v) => s + (v || 0), 0));
  const tcRows = m.testCases.map((t, i) => {
    const rowTotal = sumKnown([t.executionMs, t.waitingMs, t.claudeMs, t.reportingMs]);
    const num = (v) => (v === null ? '<td class="num" data-sort-v="-1"><span class="tb-unavailable-val" title="Not measured">Unavailable</span></td>' : `<td class="num" data-sort-v="${Math.round(v)}">${fmtPrecise(v)}</td>`);
    const st = toneOf.get(t.status);
    return `<tr data-tcid="${esc(t.id)}" data-title="${esc(t.title)}" data-status="${esc(t.status)}" data-cat="${esc(slugCat(t.category))}">
<td data-sort-v="${i + 1}">${i + 1}</td>
<td>${esc(t.id)}</td>
<td>${esc(t.title)}</td>
<td><span class="badge tone-${esc(st.tone)}">${esc(st.key)}</span></td>
<td data-sort-v="${t.start ? Date.parse(t.start) : 0}">${fmtTime(t.start)}</td>
<td data-sort-v="${t.end ? Date.parse(t.end) : 0}">${t.partial ? '<span class="timing-partial">Timing: Partial</span>' : fmtTime(t.end)}</td>
${num(t.executionMs)}${num(t.waitingMs)}${num(t.claudeMs)}${num(t.reportingMs)}${num(rowTotal)}
</tr>`;
  }).join('\n');
  const sec4 = `<details class="tb-sec" open><summary>4. Test Case Time</summary>
${m.testCases.length ? `<div class="tc-toolbar dashboard-card">
<input type="search" id="tcbSearch" placeholder="Search test case ID or title...">
<select id="tcbStatusFilter">
<option value="">All statuses</option>
${m.statuses.map((s) => `<option value="${esc(s.key)}">${esc(s.label)}</option>`).join('\n')}
</select>
<select id="tcbCategoryFilter">
<option value="">All categories</option>
${catList.map((c) => `<option value="${esc(slugCat(c))}">${esc(c)}</option>`).join('\n')}
</select>
<button type="button" id="tcbReset">Reset</button>
<span class="tc-count" id="tcbCount">${m.testCases.length} / ${m.testCases.length} shown</span>
</div>
<div class="tb-no-results js-hidden" id="tcbNoResults">No test cases match the current search/filter.</div>
<div class="dashboard-card tb-table-wrap">
<table class="tcb-table" id="tcbTable">
<thead><tr>
<th data-sort="idx" data-type="num">#</th><th data-sort="tcid" data-type="text">Test Case ID</th><th data-sort="title" data-type="text">Test Case</th><th data-sort="status" data-type="text">Status</th>
<th data-sort="start" data-type="num">Start</th><th data-sort="end" data-type="num">End</th><th data-sort="exec" data-type="num" class="num">Execution</th>
<th data-sort="wait" data-type="num" class="num">Waiting</th><th data-sort="claude" data-type="num" class="num">Claude</th><th data-sort="report" data-type="num" class="num">Reporting</th><th data-sort="total" data-type="num" class="num">Total</th>
</tr></thead>
<tbody>
${tcRows}
</tbody>
</table>
</div>
${m.testCasesNote ? `<div class="tb-reconcile">${esc(m.testCasesNote)}</div>` : ''}` : '<div class="dashboard-card"><div class="empty">No per-test-case timing was recorded for this run.</div></div>'}
</details>`;

  // 5. Timeline
  const tl = m.timeline.slice().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const sec5 = `<details class="tb-sec" open><summary>5. Timeline</summary>
<div class="dashboard-card">
${tl.length ? `<div class="tb-timeline">
${tl.map((t) => `<div class="tb-tl-row"><div class="tb-tl-time">${fmtTime(t.at)}</div><div class="tb-tl-label">${esc(t.label)}</div></div>`).join('\n')}
</div>` : '<div class="empty">No timeline events recorded for this run.</div>'}
</div>
</details>`;

  // 6. Overhead
  const ovCat = cats.find((c) => c.key === 'overhead');
  const ovRows = m.overhead.map((o) => `<div class="tb-oh-row tb-oh-click" role="button" tabindex="0" data-detail="${dataAttr(popup(o.label, o.start, o.end, o.ms, total, o.detail))}"><span class="oh-label">${esc(o.label)}</span><span class="oh-val">${fmtPrecise(o.ms)}</span><span class="oh-more">Details &rsaquo;</span></div>`).join('\n');
  const ovTitle = ovCat && ovCat.ms !== null ? `What's in Other / Overhead (${fmtDur(ovCat.ms)})${m.overhead.length ? ' &mdash; click a row for details' : ''}` : 'Other / Overhead';
  const sec6 = `<details class="tb-sec" open><summary>6. Other / Overhead</summary>
<div class="dashboard-card"><div class="tb-overhead-box">
<div class="oh-title">${ovTitle}</div>
${m.overheadNote ? `<div class="tb-phase-note">${esc(m.overheadNote)}</div>` : ''}
${ovRows ? `<div class="tb-oh-rows">\n${ovRows}\n</div>` : `<div class="empty">${ovCat && ovCat.reason ? esc(ovCat.reason) : 'No overhead windows were recorded.'}</div>`}
</div></div>
</details>`;

  out.push(`<div class="tc-actions"><button type="button" id="tbExpandAll">Expand all</button><button type="button" id="tbCollapseAll">Collapse all</button></div>`);
  out.push(sec2, sec3, sec4, sec5, sec6);
  out.push(`<div class="tb-modal js-hidden" id="tbModal" role="dialog" aria-modal="true" aria-labelledby="tbModalTitle">
<div class="tb-modal-card">
<div class="tb-modal-head"><div class="tb-modal-title" id="tbModalTitle"></div><button type="button" class="tb-modal-x" id="tbModalClose" aria-label="Close">&times;</button></div>
<div class="tb-modal-grid" id="tbModalGrid"></div>
<h4>Right before</h4><p id="tbModalBefore"></p>
<h4>What happened in this window</h4><ol id="tbModalSteps"></ol>
<h4>Right after</h4><p id="tbModalAfter"></p>
<div class="mnote" id="tbModalNote"></div>
</div>
</div>`);

  const script = `\n${readAsset('time_breakdown.js')}\n`;
  const scriptHash = crypto.createHash('sha256').update(script, 'utf8').digest('base64');
  const csp = `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'`;
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(rawModel), 'utf8').digest('hex');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="report-model-sha256" content="${fingerprint}">
<title>${esc(m.documentTitle || m.title)}</title>
<style>
${readAsset('report.css')}
${readAsset('time_breakdown.css')}
</style>
</head><body><div class="wrap">
${out.filter(Boolean).join('\n')}
</div><script>${script}</script>
</body></html>
`;
}

module.exports = { normalizeTimeBreakdown, renderTimeBreakdown, fmtDur, fmtPrecise };
