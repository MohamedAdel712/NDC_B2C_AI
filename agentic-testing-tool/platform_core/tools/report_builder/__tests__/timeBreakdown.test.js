const test = require('node:test');
const assert = require('node:assert/strict');

const { renderTimeBreakdown, normalizeTimeBreakdown } = require('../timeBreakdown');
const { timeBreakdownFromMetrics } = require('../timeBreakdownFromMetrics');
const { renderReport } = require('..');

const base = () => ({
  meta: { totalMs: 100000, start: '2026-11-09T09:00:00Z', end: '2026-11-09T09:01:40Z' },
  categories: [
    { key: 'exec', ms: 60000 }, { key: 'wait', ms: 10000 }, { key: 'claude', ms: 5000 }, { key: 'report', ms: 5000 },
  ],
});

test('overhead is the residual and the page reconciles', () => {
  const html = renderTimeBreakdown(base());
  assert.match(html, /Other \/ Overhead/);
  assert.match(html, /Accounted Time: <b>1m 40s<\/b>/);
});

test('an unmeasured category renders Unavailable with its reason, never 0s', () => {
  const m = base();
  m.categories[1] = { key: 'wait', ms: null, reason: 'no wait events' };
  const html = renderTimeBreakdown(m);
  assert.match(html, /Unavailable/);
  assert.match(html, /no wait events/);
  assert.doesNotMatch(html, /<div class="val">0s<\/div>/);
});

test('null ms without a reason is refused', () => {
  const m = base();
  m.categories[0] = { key: 'exec', ms: null };
  assert.throws(() => normalizeTimeBreakdown(m), /reason/);
});

test('categories exceeding the total produce a warning, not a negative overhead', () => {
  const m = base();
  m.meta.totalMs = 50000;
  const html = renderTimeBreakdown(m);
  assert.match(html, /discrepancy/);
  assert.doesNotMatch(html, /-\d+m|-\d+s/);
});

test('a local (offset-less) timestamp is refused', () => {
  const m = base();
  m.meta.start = '2026-11-09T09:00:00';
  assert.throws(() => normalizeTimeBreakdown(m), /UTC offset/);
});

test('captured text is escaped', () => {
  const m = base();
  m.testCases = [{ id: '<img src=x onerror=alert(1)>', status: 'PASS' }];
  assert.doesNotMatch(renderTimeBreakdown(m), /<img src=x/);
});

test('not-instrumented metrics yield Unavailable everywhere, not zeros', () => {
  const model = timeBreakdownFromMetrics({ run: { durationMs: { value: null, available: false, reason: 'not instrumented' } }, stages: {}, skills: [] });
  const html = renderTimeBreakdown(model);
  assert.match(html, /Total Duration<\/span><span class="v">Unavailable/);
  assert.match(html, /not instrumented/);
});

test('report links to its Time Breakdown only as a safe sibling file', () => {
  const rep = (href) => renderReport({ title: 'R', summary: { duration: '1m', timeBreakdownHref: href }, testCases: { categories: [{ key: 'positive', cases: [{ id: 'T1', title: 't', status: 'PASS' }] }] } });
  assert.match(rep('R_TimeBreakdown.html'), /href="\.\/R_TimeBreakdown\.html">View Time Breakdown/);
  assert.throws(() => rep('https://evil.example/x.html'), /sibling file/);
  assert.throws(() => rep('../x.html'), /sibling file/);
});

test('reference parity: hops, steps, positive/negative sub-headers and erratum render', () => {
  const html = renderReport({
    title: 'R',
    errata: ['BUG-17 was re-classified as BUG-09.'],
    testCases: { categories: [{ key: 'flow', cases: [
      { id: 'T1', title: 'flow', status: 'FAIL', group: 'negative',
        hops: { items: [
          { name: 'Search', status: 'PASS', rows: [{ label: 'Request', value: 'POST /s' }, { label: 'Response', value: '200' }] },
          { name: 'Book', status: 'FAIL', rows: [{ label: 'Actual', value: '500' }], exchanges: [{ request: { line: 'POST to /b' }, response: { line: 'Status code 500' } }] },
        ] } },
      { id: 'T2', title: 'ui', status: 'PASS', group: 'positive', hops: { ui: true, items: [{ name: 'Login', status: 'PASS', rows: [{ label: 'Observed', value: 'ok' }] }] } },
    ] }] },
  });
  assert.match(html, /<details class="hops"><summary>Hops \(2\)/);
  assert.match(html, /<summary>Steps \(1\)/);
  assert.match(html, /class="hop ui-step"/);
  assert.match(html, /<div class="hop-reqres-panel">/);
  assert.match(html, /tc-subhead-label neg">Negative Cases/);
  assert.match(html, /tc-subhead-label pos">Positive Cases/);
  assert.match(html, /class="erratum"[\s\S]*Correction \(post-publication\)[\s\S]*BUG-09/);
  assert.throws(() => renderReport({ title: 'R', testCases: { categories: [{ key: 'a', cases: [{ title: 't', status: 'PASS', hops: { items: [{ name: 'x', status: 'NOPE' }] } }] }] } }), /not declared/);
});

test('the inline script is LF-only and matches its CSP hash (a CRLF checkout must not get it blocked)', () => {
  const crypto = require('node:crypto');
  const pages = [
    renderReport({ title: 'R', summary: null }),
    renderTimeBreakdown({ meta: { totalMs: 1000 }, categories: [{ key: 'exec', ms: 1000 }] }),
  ];
  for (const html of pages) {
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    assert.doesNotMatch(script, /\r/);
    const hash = crypto.createHash('sha256').update(script, 'utf8').digest('base64');
    assert.ok(html.includes(`'sha256-${hash}'`));
  }
});

test('an unfinished run after 4M shows elapsed-so-far, and Reporting is not blamed on Stage 6A', () => {
  const ok = (v) => ({ value: v, available: true });
  const model = timeBreakdownFromMetrics({
    run: { startedTime: '2026-11-09T09:00:00Z', durationMs: { value: null, available: false, reason: 'not finished' } },
    stages: { '4M': { id: '4M', name: 'Stage 4M', startedAt: '2026-11-09T09:00:10Z', completedAt: '2026-11-09T09:10:10Z', durationMs: ok(600000), status: 'Completed', source: 'skill' } },
    skills: [],
    execution: { byTest: [{ testCaseId: 'TC-1', status: 'Passed', durationMs: 90000 }] },
  }, { reportStage: '4M' });
  assert.equal(model.meta.totalMs, 610000);
  assert.equal(model.meta.inProgress, true);
  const report = model.categories.find((c) => c.key === 'report');
  assert.equal(report.ms, null);
  assert.match(report.reason, /Stage 4M/);
  assert.doesNotMatch(report.reason, /6A was not reached/);
  const html = renderTimeBreakdown(model);
  assert.match(html, /Elapsed So Far/);
  assert.match(html, /Last Recorded Event/);
});

test('a run with only a start and no recorded event stays Unavailable, never a made-up elapsed time', () => {
  const model = timeBreakdownFromMetrics({
    run: { startedTime: '2026-11-09T09:00:00Z', durationMs: { value: null, available: false, reason: 'not finished' } },
    stages: {}, skills: [],
  });
  assert.equal(model.meta.totalMs, null);
  assert.equal(model.meta.inProgress, false);
});

test('a finished run reports a Total Duration, not elapsed-so-far', () => {
  const model = timeBreakdownFromMetrics({
    run: { startedTime: '2026-11-09T09:00:00Z', finishedTime: '2026-11-09T09:05:00Z', durationMs: { value: 300000, available: true } },
    stages: {}, skills: [],
  });
  assert.equal(model.meta.totalMs, 300000);
  assert.equal(model.meta.inProgress, false);
  assert.match(renderTimeBreakdown(model), /Total Duration/);
});
