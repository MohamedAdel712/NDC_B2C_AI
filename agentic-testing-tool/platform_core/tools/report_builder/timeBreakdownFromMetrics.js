'use strict';

/**
 * ObservabilityMetrics -> Time Breakdown model. Pure: no clock, no I/O, no estimation.
 *
 * Observability is the only source of timing the platform has (observability README §1, "measure what can be
 * proven"), so this maps what it measured and leaves the rest `null` with a reason:
 *
 *   Test Case Execution  = sum of the measured per-test durations (execution.byTest[].durationMs)
 *   Reporting            = Stage 6A span, when it was reached AND closed
 *   Waiting              = Unavailable — the platform has no wait event
 *   Claude / AI          = Unavailable — the platform records no AI-time event (no token/cost/AI-time source exists)
 *   Other / Overhead     = residual, computed by the renderer from what WAS measured, and labelled as such
 *
 * A run that was never instrumented yields Total Duration Unavailable and every category Unavailable — not zeros.
 */

const val = (m) => (m && m.available === true && Number.isFinite(m.value) ? m.value : null);
const reasonOf = (m, fallback) => (m && m.reason) || fallback;
const isoMs = (t) => { const v = Date.parse(t); return Number.isFinite(v) ? v : null; };

// Stages that produce a report of their own. The report is not tied to one of them: whichever ran can be reported.
const REPORT_STAGES = ['4M', '5A', '6A'];

function toneFor(status) {
  if (/^pass/i.test(status)) return 'pass';
  if (/fail|error|defect/i.test(status)) return 'fail';
  if (/block|skip|inconclusive/i.test(status)) return 'blocked';
  return 'neutral';
}

function timeBreakdownFromMetrics(metrics, { backHref = null, backLabel = 'Back to QA Report', title, reportStage = null } = {}) {
  if (!metrics || typeof metrics !== 'object' || !metrics.run) {
    throw new Error('timeBreakdownFromMetrics needs an ObservabilityMetrics object (it has no `run`).');
  }
  const run = metrics.run;
  let total = val(run.durationMs);

  // ---- phases: stages, with the skills each one ran as nested rows -------------------------------
  const stages = Object.values(metrics.stages || {});
  const skills = metrics.skills || [];

  // ---- Total Duration, whichever stage the report is built after ---------------------------------
  // A finished run has a duration. A run still in progress has an elapsed time: the span from its start to the last
  // event the platform recorded. That is a measurement (two recorded timestamps), not an estimate, and the page labels
  // it "Elapsed So Far". With no recorded event after the start there is nothing to measure, so it stays Unavailable.
  const stamps = [run.startedTime, run.finishedTime]
    .concat(stages.flatMap((s) => [s.startedAt, s.completedAt]), skills.flatMap((k) => [k.startedAt, k.completedAt]))
    .map((t) => (t ? isoMs(t) : null)).filter((n) => n !== null);
  const firstMs = stamps.length ? Math.min(...stamps) : null;
  const lastMs = stamps.length ? Math.max(...stamps) : null;
  const startIso = run.startedTime || (firstMs !== null ? new Date(firstMs).toISOString() : null);
  let inProgress = false;
  let lastEventIso = null;
  if (total === null && !run.finishedTime && firstMs !== null && lastMs > firstMs) {
    total = lastMs - firstMs;
    inProgress = true;
    lastEventIso = new Date(lastMs).toISOString();
  }
  const phases = stages.map((s) => ({
    name: s.name,
    start: s.startedAt || null,
    end: s.completedAt || null,
    ms: val(s.durationMs),
    detail: {
      before: null,
      after: null,
      steps: [s.status === 'Completed'
        ? `${s.name} completed. Source: ${s.source}.`
        : `${s.name} was opened and never closed, so no duration was measured (reported as Incomplete, not as elapsed time).`],
      note: 'Phase times are wall-clock spans emitted by the platform; they are not the categories in section 1.',
    },
    children: skills.filter((k) => String(k.stage) === String(s.id)).map((k) => ({
      name: k.skill,
      start: k.startedAt || null,
      end: k.completedAt || null,
      ms: val(k.durationMs),
      detail: { steps: [`Skill span (${k.status}). Source: ${k.source}.`] },
    })),
  }));

  // ---- test cases -------------------------------------------------------------------------------
  const byTest = (metrics.execution && metrics.execution.byTest) || [];
  const seen = new Map();
  const statusKeys = [];
  const testCases = byTest.map((t, i) => {
    const key = t.testCaseId || `result-${i + 1}`;
    const n = (seen.get(key) || 0) + 1; seen.set(key, n);
    if (!statusKeys.includes(t.status)) statusKeys.push(t.status);
    return {
      id: n > 1 ? `${key} (attempt ${t.attempt || n})` : key,
      title: t.classification ? `Classification: ${t.classification}` : '',
      status: t.status,
      executionMs: Number.isFinite(t.durationMs) ? t.durationMs : null,
      waitingMs: null,
      claudeMs: null,
      reportingMs: null,
    };
  });
  const measuredTests = testCases.filter((t) => t.executionMs !== null);

  // ---- categories -------------------------------------------------------------------------------
  const exec = measuredTests.length
    ? {
      key: 'exec',
      ms: measuredTests.reduce((s, t) => s + t.executionMs, 0),
      reason: measuredTests.length < testCases.length ? `${testCases.length - measuredTests.length} of ${testCases.length} results carried no duration and are not included` : null,
    }
    : {
      key: 'exec',
      ms: null,
      reason: testCases.length ? 'No test result carried a measured duration.' : 'No test execution results were recorded for this run.',
    };

  // Reporting. The platform has one reporting span: Stage 6A. 4M and 5A report inside their own stage and emit no
  // separate reporting event, so for those the time is Unavailable with the real reason, not "6A was not reached".
  const reached = (id) => stages.find((s) => String(s.id) === id);
  const builtAfter = REPORT_STAGES.includes(String(reportStage)) ? String(reportStage)
    : (REPORT_STAGES.slice().reverse().find((id) => reached(id)) || null);
  const reporting = reached('6A');
  const reportMs = reporting ? val(reporting.durationMs) : null;
  let reportReason = null;
  if (reportMs === null) {
    if (reporting) reportReason = reasonOf(reporting.durationMs, 'Stage 6A was opened and never closed.');
    else if (builtAfter === '4M' || builtAfter === '5A') reportReason = `This report was built after Stage ${builtAfter}. Reporting happens inside that stage and the platform records no separate reporting span for it, so it is not measured.`;
    else reportReason = 'No reporting span was recorded for this run.';
  }
  const categories = [
    exec,
    { key: 'wait', ms: null, reason: 'The platform records no waiting events, so waiting is not measured.' },
    { key: 'claude', ms: null, reason: 'The platform records no AI-processing time, so it is not measured (and never estimated).' },
    { key: 'report', ms: reportMs, reason: reportReason },
  ];

  const timeline = [];
  if (startIso) timeline.push({ at: startIso, label: 'Run started' });
  stages.forEach((s) => {
    if (s.startedAt) timeline.push({ at: s.startedAt, label: `${s.name} started` });
    if (s.completedAt) timeline.push({ at: s.completedAt, label: `${s.name} ended` });
  });
  if (run.finishedTime) timeline.push({ at: run.finishedTime, label: 'Run finished' });

  const model = {
    title: title || 'Execution Time Breakdown',
    backHref,
    backLabel,
    meta: {
      totalMs: total,
      start: startIso,
      end: inProgress ? lastEventIso : (run.finishedTime || null),
      inProgress,
      totalReason: total === null ? reasonOf(run.durationMs, 'The run has no measured duration.') : null,
    },
    categories,
    phases,
    phasesNote: stages.length ? 'Phases are the platform stages, in wall-clock time. Click a row for what the platform recorded.' : null,
    aiOperations: [],
    statuses: statusKeys.map((k) => ({ key: k, label: k, tone: toneFor(k) })),
    testCases,
    testCasesNote: testCases.length
      ? 'Only the execution time the platform measured per test is shown; Waiting, Claude and Reporting are run-level and are not split across tests.'
      : null,
    timeline,
    overhead: [],
    overheadNote: 'Other / Overhead is the Total Duration minus every category that was measured. Categories shown as Unavailable are inside it, not zero.',
  };
  if (!model.statuses.length) delete model.statuses;
  return model;
}

module.exports = { timeBreakdownFromMetrics };
