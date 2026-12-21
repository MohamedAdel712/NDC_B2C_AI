'use strict';

// The evaluation-dataset checks (Phase 0): validation, summary, citation re-verification and query replay.
// Uses a throw-away source; no project term and no real dataset.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ks = require('../index');
const ev = require('../evaluation/dataset');
const { main } = require('../evaluation/cli');
const fx = require('./fixtures');

let ws; let project; let env; let commit; let file;
const codeOf = (code) => (e) => e instanceof ks.KnowledgeSourceError && e.code === code;
const NOW = new Date();

before(() => {
  ws = fx.makeWorkspace();
  const dir = path.join(ws.root, 'repo-e');
  fs.mkdirSync(dir, { recursive: true });
  fx.git(dir, ['init', '--quiet', '--initial-branch=main']);
  fx.write(dir, 'docs/rules.md', '# Rules\n\n## Table\n\n| Rule | Statement |\n|---|---|\n| Alpha | The alpha rule applies first. |\n| Beta | The beta rule applies second. [unverified] Maybe. |\n');
  commit = fx.commitAll(dir);
  project = fx.makeProject(ws, 'project-e');
  env = { [ks.cache.ENV_CACHE]: ws.cacheBase };
  ks.register(project, { id: 'source-e', repoUrl: dir, branch: 'main', include: ['docs/**/*.md'], markers: { inferred: ['[unverified]'] }, policy: { maxCacheMb: 5 } }, { by: 'Test Human' });
  ks.approve(project, 'source-e', { by: 'Test Human', reason: 'fixture' });
  ks.sync(project, 'source-e', { env });
  file = path.join(ws.root, 'dataset.json');
});
after(() => ws.cleanup());

const c12 = () => commit.slice(0, 12);
const evidence = (id, lines, anchor, classification) => ({ id, citation: `source-e:docs/rules.md:${lines}@${c12()}`, path: 'docs/rules.md', lines, commit, classification, anchor, supports: 'x' });
const gap = (id, second, evid, extra = {}) => ({
  id, area: 'Area', definition: 'A question.', prdRefs: ['REF-1'],
  original: { status: 'Unresolved', basis: 'b' }, secondPass: { status: second, rationale: 'r' },
  evidence: evid, proposedGold: { label: second, rationale: 'r', proposedBy: 'Proposer' },
  humanReview: { status: 'pending', reviewer: null, reviewedAt: null }, uncertainties: [], businessConfirmationRequired: true, ...extra,
});
const dataset = () => ({
  schema: ev.SCHEMA,
  dataset: { id: 'd', module: 'm' },
  source: { id: 'source-e', commit, commitDate: '2026-01-01T00:00:00Z', definitionSha256: 'a'.repeat(64) },
  firstPass: { queries: [{ id: 'Q1', command: 'search', request: { terms: ['alpha'], evidence: 'unit', top: 5 }, returned: 1 }, { id: 'Q2', command: 'context', request: { terms: ['beta'], evidence: 'unit' }, returned: 1 }], totals: { returned: 2 }, cost: { queries: 2, expansions: 0, instrumented: false, note: 'n' } },
  secondPass: { cost: { queries: null, expansions: null, instrumented: false, note: 'not measured' } },
  gaps: [
    gap('G-1', 'Resolved', [evidence('e1', '7-7', 'alpha rule applies first', 'Documented')]),
    gap('G-2', 'Partially Resolved', [evidence('e2', '8-8', 'beta rule applies second', 'Assumption')]),
    gap('G-3', 'Unresolved', []),
  ],
  newDiscoveries: [{ ...gap('N-1', 'New Gap Discovered', [evidence('e3', '7-7', 'alpha', 'Documented')]), original: undefined }],
});
const problemsOf = (d) => ev.validateDataset(d).problems;
const mutate = (fn) => { const d = dataset(); fn(d); return d; };

test('a well-formed dataset validates, and its summary counts each status once', () => {
  const d = dataset();
  assert.deepEqual(problemsOf(d), []);
  const s = ev.summarize(d);
  assert.deepEqual([s.original.Unresolved, s.secondPass.Resolved, s.secondPass['Partially Resolved'], s.secondPass.Unresolved], [3, 1, 1, 1]);
  assert.equal(s.totalGaps, 3);
  assert.equal(s.newDiscoveries, 1);
  assert.equal(s.coverage.gapsWithEvidence, 2);
  assert.equal(s.coverage.gapsWithAnsweringEvidence, 2);
  assert.equal(s.secondPass.resolvedPercent, 33.3);
  assert.equal(s.statusChanges, 2);
  assert.equal(s.humanApproved, 0);
  assert.equal(s.humanReview.pending, 4);
});

test('a proposed label cannot be marked approved without a named reviewer, nor by its own proposer', () => {
  assert.ok(problemsOf(mutate((d) => { d.gaps[0].humanReview = { status: 'approved', reviewer: null, reviewedAt: null }; })).some((p) => /names its reviewer/.test(p)));
  assert.ok(problemsOf(mutate((d) => { d.gaps[0].humanReview = { status: 'approved', reviewer: 'proposer', reviewedAt: '2026-11-16' }; })).some((p) => /cannot be approved by the person or agent who proposed it/.test(p)));
  assert.ok(problemsOf(mutate((d) => { d.gaps[0].humanReview = { status: 'pending', reviewer: 'Someone', reviewedAt: null }; })).some((p) => /pending review has no reviewer/.test(p)));
  assert.deepEqual(problemsOf(mutate((d) => { d.gaps[0].humanReview = { status: 'approved', reviewer: 'Independent Human', reviewedAt: '2026-11-16' }; })), []);
  assert.equal(ev.summarize(mutate((d) => { d.gaps[0].humanReview = { status: 'approved', reviewer: 'Independent Human', reviewedAt: '2026-11-16' }; })).humanApproved, 1);
});

test('a Resolved status needs Documented evidence and cannot rest on Assumption evidence alone', () => {
  assert.ok(problemsOf(mutate((d) => { d.gaps[0].evidence = []; })).some((p) => /Resolved status needs at least one Documented/.test(p)));
  assert.ok(problemsOf(mutate((d) => { d.gaps[0].evidence = [evidence('e1', '8-8', 'beta', 'Assumption')]; })).some((p) => /Resolved/.test(p)));
});

test('structural problems are all reported: statuses, citations, commits, duplicates, missing fields, unmeasured costs', () => {
  const bad = mutate((d) => {
    d.gaps[0].secondPass.status = 'Done';
    d.gaps[1].evidence[0].citation = 'not-a-citation';
    d.gaps[2].id = 'G-1';
    d.gaps.push(gap('G-4', 'Resolved', [{ ...evidence('e9', '7-7', 'a', 'Documented'), citation: `source-e:docs/rules.md:7-7@${'0'.repeat(12)}` }]));
    d.gaps.push({ ...gap('N-9', 'Unresolved', []) });
    delete d.firstPass.cost.note;
    d.firstPass.totals.returned = 99;
    d.gaps[0].businessConfirmationRequired = 'yes';
  });
  const p = problemsOf(bad).join('\n');
  for (const expected of [/secondPass.status must be one of/, /citation is not source:path:start-end@commit12/, /duplicate id/, /another commit than the dataset/, /keep N- entries in newDiscoveries/, /firstPass.cost needs instrumented/, /does not equal the sum/, /businessConfirmationRequired must be true or false/]) assert.match(p, expected);
  assert.equal(ev.validateDataset(null).valid, false);
  assert.equal(ev.validateDataset({ schema: 'other' }).valid, false);
  assert.equal(ev.parseCitation('source-e:docs/rules.md:7-7@' + c12()).start, 7);
  assert.equal(ev.parseCitation('nope'), null);
});

test('verify-citations re-reads each range through the supported read and checks commit, anchor and classification', () => {
  const ok = ev.verifyCitations(dataset(), project, { env, now: NOW });
  assert.deepEqual([ok.checked, ok.verified, ok.failed.length], [3, 3, 0]);
  const wrongAnchor = ev.verifyCitations(mutate((d) => { d.gaps[0].evidence[0].anchor = 'not there'; }), project, { env, now: NOW });
  assert.match(wrongAnchor.failed[0].problem, /anchor text is not in the cited lines/);
  const wrongClass = ev.verifyCitations(mutate((d) => { d.gaps[0].evidence[0].classification = 'Assumption'; }), project, { env, now: NOW });
  assert.match(wrongClass.failed[0].problem, /tool classifies the range as Documented/);
  const wrongLines = ev.verifyCitations(mutate((d) => { d.gaps[0].evidence[0].citation = `source-e:docs/rules.md:7-99@${c12()}`; }), project, { env, now: NOW });
  assert.equal(wrongLines.failed[0].problem, 'INVALID_RANGE');
  const otherCommit = ev.verifyCitations(mutate((d) => { d.source.commit = 'f'.repeat(40); }), project, { env, now: NOW });
  assert.match(otherCommit.failed[0].problem, /another commit/);
  const missingDoc = ev.verifyCitations(mutate((d) => { d.gaps[0].evidence[0].citation = `source-e:docs/gone.md:7-7@${c12()}`; }), project, { env, now: NOW });
  assert.equal(missingDoc.failed[0].problem, 'DOCUMENT_NOT_CACHED');
});

test('replay re-runs the recorded queries and reports whether each still returns what was recorded', () => {
  const r = ev.replayQueries(dataset(), project, { env, now: NOW });
  assert.equal(r.queries.length, 2);
  assert.ok(r.queries.every((q) => typeof q.returnedNow === 'number'));
  assert.equal(r.returned, r.queries.reduce((n, q) => n + q.returnedNow, 0));
  assert.ok(r.distinctCitations <= r.returned);
  const changed = ev.replayQueries(mutate((d) => { d.firstPass.queries[0].returned = 7; }), project, { env, now: NOW });
  assert.equal(changed.queries[0].same, false);
});

test('the command line validates, summarizes, verifies and replays, and exits 1 on a problem', () => {
  const run = (argv) => {
    const out = []; const orig = console.log; const err = console.error;
    console.log = (s) => out.push(s); console.error = (s) => out.push(String(s));
    const prev = process.env[ks.cache.ENV_CACHE]; process.env[ks.cache.ENV_CACHE] = ws.cacheBase;
    try { return { code: main(argv, { projectRoots: project }), out: out.join('\n') }; } finally { console.log = orig; console.error = err; if (prev === undefined) delete process.env[ks.cache.ENV_CACHE]; else process.env[ks.cache.ENV_CACHE] = prev; }
  };
  fs.writeFileSync(file, JSON.stringify(dataset()));
  assert.equal(run(['validate', '--file', file]).code, 0);
  assert.equal(JSON.parse(run(['summary', '--file', file]).out).totalGaps, 3);
  assert.equal(run(['verify-citations', '--file', file]).code, 0);
  assert.equal(JSON.parse(run(['replay', '--file', file]).out).queries.length, 2);
  fs.writeFileSync(file, JSON.stringify(mutate((d) => { d.gaps[0].evidence[0].anchor = 'absent'; })));
  assert.equal(run(['verify-citations', '--file', file]).code, 1);
  fs.writeFileSync(file, JSON.stringify(mutate((d) => { d.gaps[0].secondPass.status = 'Nope'; })));
  assert.equal(run(['validate', '--file', file]).code, 1);
  assert.equal(run(['summary', '--file', file]).code, 1, 'an invalid dataset is not summarized');
  assert.equal(run(['validate']).code, 1);
  assert.equal(run(['bogus']).code, 1);
  assert.equal(run(['validate', '--file', path.join(ws.root, 'missing.json')]).code, 1);
  assert.throws(() => ks.read(project, 'source-e', { path: '../x', lines: '1' }, { env }), codeOf('PATH_NOT_ALLOWED'));
});
