'use strict';

// The Project Context lifecycle: every way Stage 1 can begin, resume, be retried, be reopened or be submitted — against the
// Run Manager's real state model, with disposable projects, runs, caches and fixture repositories.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ks = require('../index');
const versions = require('../versions');
const runPins = require('../runPin');
const rs = require('../../run_manager/runState');
const { createRun } = require('../../run_manager/createRun');
const fx = require('./fixtures');
const rh = require('./retrievalHelpers');

const T0 = new Date('2031-01-01T09:00:00Z');
const at = (min) => new Date(T0.getTime() + min * 60000);
const SCOPE = { modules: ['login'], moduleScope: 'single' };
const PC = 'modules/login/context/ProjectContext.md';
let root; let n = 0; let prevEnv;

before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'kse-')); prevEnv = process.env[ks.cache.ENV_CACHE]; process.env[ks.cache.ENV_CACHE] = path.join(root, 'cache'); });
after(() => { if (prevEnv === undefined) delete process.env[ks.cache.ENV_CACHE]; else process.env[ks.cache.ENV_CACHE] = prevEnv; fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });

function project() {
  n += 1;
  const dataRoot = path.join(root, `p${n}`, 'data'); const runsDir = path.join(dataRoot, 'runs');
  fs.mkdirSync(runsDir, { recursive: true }); fs.mkdirSync(path.join(dataRoot, 'knowledge_base'), { recursive: true });
  const P = { dataRoot, runsDir, roots: { dataRoot }, minute: 0 };
  P.tick = () => { P.minute += 3; return P.minute; };
  return P;
}
function repoOf() {
  n += 1;
  const dir = path.join(root, `r${n}`); fs.mkdirSync(dir, { recursive: true });
  fx.git(dir, ['init', '--quiet', '--initial-branch=main']);
  fx.write(dir, 'README.md', '# Handbook\n\nA release needs two reviewers.\n');
  const repo = { dir, commit: fx.commitAll(dir) };
  repo.advance = () => { fx.write(dir, 'README.md', `# Handbook\n\nChanged ${Math.random()}.\n`); repo.commit = fx.commitAll(dir, 'c'); return repo.commit; };
  repo.away = () => fs.renameSync(dir, `${dir}-away`); repo.back = () => fs.renameSync(`${dir}-away`, dir);
  return repo;
}
function addSource(P, repo, id = 'wiki', { approve = true } = {}) {
  ks.register(P.roots, { id, repoUrl: repo.dir, branch: 'main', include: ['**/*.md'] }, { by: 'Test Human' });
  if (approve) ks.approve(P.roots, id, { by: 'Test Human', reason: 'fixture' });
}
const newRun = (P) => createRun(P.runsDir, { scope: 'Module', target: 'Login', now: at(P.tick()), extraRunJson: SCOPE }).folderName;
const start = (P, run, invocationPath = 'Pipeline', extra = {}) => rs.startStage(P.runsDir, run, { stageId: '1', invocationPath, now: at(P.tick()), ...extra });
const doc = (P, run) => runPins.readPinDoc(P.dataRoot, run);
const runJson = (P, run) => JSON.parse(fs.readFileSync(rs.runJsonPath(P.runsDir, run), 'utf8'));
const stage1 = (P, run) => runJson(P, run).stages['1'];

// Since Stage 1 enforces retrieval (retrievalEvidence.js), a run that started with enforcement is only submitted after the stage
// has really queried its sources: `retrieveAll` drives the real CLI (`context --run`, Rule 15's first query) once per run, and the
// Project Context lists exactly those calls in its Queries table. Runs that started without enforcement (the legacy cases) are untouched.
const retrieved = new Map();
function retrieveAll(P, run) {
  const marker = doc(P, run) && stage1(P, run).knowledgeSync;
  if (!marker || marker.retrieval !== 1) { P.queries = null; return null; }
  const key = `${P.dataRoot}|${run}`;
  if (!retrieved.has(key)) retrieved.set(key, rh.usableIds(P.dataRoot, run).map((id) => rh.contextQuery(P.roots, run, id, 'login')));
  P.queries = retrieved.get(key);
  return P.queries;
}

function writePC(P, status, rows, { table = true } = {}) {
  const queries = P.queries && P.queries.length ? `\n${rh.queriesTable(P.queries)}` : '';
  const body = table ? `#### Sync status\n\n| Source | Sync status | Knowledge commit | Note |\n|---|---|---|---|\n${rows.map((r) => `| ${r.join(' | ')} |`).join('\n')}\n${queries}` : '(no table)\n';
  const file = path.join(P.dataRoot, PC); fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `# Project Context\n\n| Field | Value |\n|---|---|\n| Status | ${status} |\n\n## 9. Supporting Knowledge\n\n### Retrieval record\n\n${body}\n## 10. Next\n`);
}
const rowsFor = (P, run) => Object.values(doc(P, run).sources).map((s) => [s.id, s.status, s.commit ? s.commit.slice(0, 12) : '—', s.note || '—']);
const submit = (P, run, opts = {}) => { retrieveAll(P, run); writePC(P, 'Pending Review', opts.rows || rowsFor(P, run), opts); return rs.requestApproval(P.runsDir, run, { stageId: '1', artifacts: [PC], now: at(P.tick()) }); };
const blocked = (fn, re) => assert.throws(fn, (e) => e.code === 'KNOWLEDGE_NOT_READY' && re.test(e.message), `expected KNOWLEDGE_NOT_READY ${re}`);

// ---------------------------------------------------------------------------------------------
// Beginning Stage 1
// ---------------------------------------------------------------------------------------------

test('starting Stage 1 records the run\'s snapshot on every supported invocation path, before anything is queried', () => {
  const P = project(); const repo = repoOf(); addSource(P, repo);
  for (const inv of ['Pipeline', 'Direct', 'Direct (degraded)']) {
    const run = newRun(P);
    assert.equal(doc(P, run), null, 'nothing is recorded before the stage starts');
    const res = start(P, run, inv);
    const d = doc(P, run);
    assert.equal(d.sources.wiki.commit, repo.commit, inv);
    assert.ok(['initialized', 'current'].includes(d.sources.wiki.status), inv);
    assert.equal(stage1(P, run).knowledgeSync.lifecycle, 1, `${inv}: the stage carries the lifecycle marker`);
    assert.ok((res.advisories || []).some((l) => /knowledge sync: wiki: /.test(l)), `${inv}: the person starting the stage is told`);
    assert.equal(res.state.stages['1'].status, 'Running');
  }
});

test('a project with no knowledge sources starts Stage 1 exactly as before: no record, no marker, no readiness block', () => {
  const P = project(); const run = newRun(P);
  const res = start(P, run);
  assert.equal(res.state.stages['1'].status, 'Running');
  assert.equal(doc(P, run), null);
  assert.equal(stage1(P, run).knowledgeSync, undefined);
  assert.equal((res.advisories || []).length, 0);
  assert.equal(fs.existsSync(path.join(P.runsDir, run, 'metadata', 'knowledge_sync.json')), false);
  const rr = submit(P, run, { rows: [] });
  assert.equal(rr.state.stages['1'].status, 'Waiting For Approval');
  assert.equal(stage1(P, run).knowledgeReadiness, undefined);
});

test('a source that cannot be synchronized never stops Stage 1 from starting', () => {
  const P = project(); const repo = repoOf(); addSource(P, repo); repo.away();
  try {
    const run = newRun(P);
    const res = start(P, run);
    assert.equal(res.state.stages['1'].status, 'Running');
    assert.equal(doc(P, run).sources.wiki.status, 'unavailable');
    assert.ok((res.advisories || []).some((l) => /unavailable/.test(l)));
  } finally { repo.back(); }
});

test('resume, retry and recovery keep the snapshot the run already pinned; a new run checks again', () => {
  const P = project(); const repo = repoOf(); addSource(P, repo); const c1 = repo.commit;
  const run = newRun(P); start(P, run);
  const events = doc(P, run).events.length;
  repo.advance();
  rs.pauseRun(P.runsDir, run, { by: 'Test Human', reason: 'lunch', now: at(P.tick()) });
  rs.resumeRun(P.runsDir, run, { by: 'Test Human', now: at(P.tick()) });
  start(P, run); // resume
  rs.failStage(P.runsDir, run, { stageId: '1', reason: 'tool crashed', now: at(P.tick()) });
  start(P, run); // retry
  rs.recoverStage(P.runsDir, run, { stageId: '1', by: 'Test Human', reason: 'session lost', now: at(P.tick()) });
  start(P, run); // retry after recovery
  assert.equal(doc(P, run).sources.wiki.commit, c1, 'still the first snapshot');
  assert.equal(doc(P, run).events.length, events, 'no re-check happened');
  const other = newRun(P); start(P, other);
  assert.equal(doc(P, other).sources.wiki.status, 'updated', 'a new task checks the origin again');
  assert.equal(doc(P, other).sources.wiki.commit, repo.commit);
  assert.equal(doc(P, run).sources.wiki.commit, c1, 'and the first run is unaffected');
});

test('a skill that skips `state start` still gets the snapshot recorded by its first run-scoped read, and the later start finds it', () => {
  const P = project(); const repo = repoOf(); addSource(P, repo);
  const run = newRun(P);
  assert.equal(runPins.runMode(P.dataRoot, run), 'new');
  const prep = ks.prepareRun(P.roots, run);
  assert.equal(prep.pinned, true);
  assert.equal(doc(P, run).sources.wiki.commit, repo.commit);
  const events = doc(P, run).events.length;
  const res = start(P, run);
  assert.equal(doc(P, run).events.length, events, 'the start did not repeat the check');
  assert.equal(stage1(P, run).knowledgeSync.lifecycle, 1);
  assert.equal(res.state.stages['1'].status, 'Running');
});

// ---------------------------------------------------------------------------------------------
// Reopening Stage 1
// ---------------------------------------------------------------------------------------------

function approvedRun(P) {
  const run = newRun(P); start(P, run);
  submit(P, run);
  writePC(P, 'Approved', rowsFor(P, run));
  rs.approveStage(P.runsDir, run, { stageId: '1', approvedBy: 'Jane Reviewer', now: at(P.tick()) });
  return run;
}

test('reopening Stage 1 keeps the pinned snapshot; --refresh-knowledge (named human, reason) selects a newer one without touching approved evidence', () => {
  const P = project(); const repo = repoOf(); addSource(P, repo); const c1 = repo.commit;
  const run = approvedRun(P);
  const approvedBytes = fs.readFileSync(path.join(P.dataRoot, PC), 'utf8');
  const c2 = repo.advance();

  rs.reopenStage(P.runsDir, run, { stageId: '1', by: 'Jane Reviewer', reason: 'wording', now: at(P.tick()) });
  assert.equal(doc(P, run).sources.wiki.commit, c1, 'a plain reopen keeps the pin');
  rs.requestApproval(P.runsDir, run, { stageId: '1', artifacts: [PC], now: at(P.tick()) });
  writePC(P, 'Approved', rowsFor(P, run));
  rs.approveStage(P.runsDir, run, { stageId: '1', approvedBy: 'Jane Reviewer', now: at(P.tick()) });

  assert.throws(() => rs.reopenStage(P.runsDir, run, { stageId: '1', refreshKnowledge: true, reason: 'newer docs', now: at(P.tick()) }), (e) => e.code === 'MISSING_FIELD' || /named|by/i.test(e.message), 'a refresh needs a named human');
  const before = fs.readFileSync(path.join(P.dataRoot, PC), 'utf8');
  const res = rs.reopenStage(P.runsDir, run, { stageId: '1', by: 'Jane Reviewer', reason: 'newer docs', refreshKnowledge: true, now: at(P.tick()) });
  const e = doc(P, run).sources.wiki;
  assert.equal(e.commit, c2);
  assert.equal(e.history.length, 1); assert.equal(e.history[0].commit, c1); assert.equal(e.history[0].by, 'Jane Reviewer'); assert.equal(e.history[0].reason, 'newer docs');
  assert.ok((res.advisories || []).some((l) => /Review what the newer snapshot affects/.test(l)), 'the person is told to review what changed');
  assert.equal(fs.readFileSync(path.join(P.dataRoot, PC), 'utf8'), before, 'the Project Context file is not changed by the refresh');
  assert.ok(approvedBytes.length > 0);
  assert.equal(res.state.stages['1'].status, 'Running', 'the reopened stage must be approved again');
  assert.equal(versions.listVersions(ks.cache.sourceDirOf(ks.cache.resolveCacheBase({ roots: P.roots }), P.dataRoot, 'wiki')).length, 2, 'the earlier snapshot is still on disk');
  assert.equal(ks.freshness(P.roots, 'wiki', { run }).knowledgeCommit, c2, 'reads by this run now use the new pin');
  // the old Sync status rows no longer match the pin, so the stale Project Context cannot be re-submitted unchanged
  blocked(() => rs.requestApproval(P.runsDir, run, { stageId: '1', artifacts: [PC], now: at(P.tick()) }), /says source "wiki" is "initialized", but the run recorded "updated"/);
});

// ---------------------------------------------------------------------------------------------
// Submitting Stage 1 for approval
// ---------------------------------------------------------------------------------------------

test('approval check: a current snapshot passes and the stage keeps what was checked', () => {
  const P = project(); const repo = repoOf(); addSource(P, repo);
  const run = newRun(P); start(P, run);
  const res = submit(P, run);
  assert.equal(res.state.stages['1'].status, 'Waiting For Approval');
  const k = stage1(P, run).knowledgeReadiness;
  assert.equal(k.decision, 'pass'); assert.equal(k.sources[0].id, 'wiki'); assert.deepEqual(k.warnings, []);
});

test('approval check: the Project Context must carry a Sync status table that agrees with the record', () => {
  const P = project(); const repo = repoOf(); addSource(P, repo);
  const run = newRun(P); start(P, run);
  blocked(() => submit(P, run, { table: false }), /no "Sync status" table/);
  blocked(() => submit(P, run, { rows: [] }), /no Sync status row for source "wiki"/);
  blocked(() => submit(P, run, { rows: [['wiki', 'updated', repo.commit.slice(0, 12), '—']] }), /says source "wiki" is "updated", but the run recorded/);
  blocked(() => submit(P, run, { rows: [['wiki', 'initialized', 'deadbeefcafe', '—']] }), /cites commit "deadbeefcafe"/);
  assert.equal(stage1(P, run).status, 'Running', 'a refused submission leaves the stage Running and unchanged');
  assert.equal(stage1(P, run).knowledgeReadiness, undefined);
  assert.equal(submit(P, run).state.stages['1'].status, 'Waiting For Approval');
});

test('approval check: stale-fallback and unavailable sources pass the existing unavailability policy — visibly, never as current', () => {
  const P = project(); const repo = repoOf(); addSource(P, repo);
  const warm = newRun(P); start(P, warm); // a real cache now exists
  const dead = repoOf(); addSource(P, dead, 'ghost'); dead.away();
  repo.away();
  try {
    const run = newRun(P); start(P, run);
    const d = doc(P, run).sources;
    assert.equal(d.wiki.status, 'stale-fallback'); assert.equal(d.wiki.potentiallyOutdated, true);
    assert.equal(d.ghost.status, 'unavailable');
    blocked(() => submit(P, run, { rows: [['wiki', 'current', d.wiki.commit.slice(0, 12), '—'], ['ghost', 'unavailable', '—', '—']] }), /says source "wiki" is "current", but the run recorded "stale-fallback"/);
    const res = submit(P, run);
    assert.equal(res.state.stages['1'].status, 'Waiting For Approval');
    const warnings = stage1(P, run).knowledgeReadiness.warnings.join('\n');
    assert.match(warnings, /wiki.*potentially outdated/); assert.match(warnings, /ghost.*unavailable/);
    assert.ok((res.advisories || []).some((l) => /potentially outdated/.test(l)), 'the reviewer is told');
  } finally { repo.back(); dead.back(); }
});

test('approval check: a snapshot that is gone or damaged, or a definition that changed, blocks acceptance', () => {
  const P = project(); const repo = repoOf(); addSource(P, repo);
  const S = ks.cache.sourceDirOf(ks.cache.resolveCacheBase({ roots: P.roots }), P.dataRoot, 'wiki');
  let run = newRun(P); start(P, run);
  const vdir = path.join(versions.versionsDir(S), doc(P, run).sources.wiki.versionId);
  fs.rmSync(path.join(vdir, 'docs', 'README.md'));
  blocked(() => submit(P, run), /damaged or incomplete/);
  fs.rmSync(vdir, { recursive: true, force: true });
  blocked(() => submit(P, run), /SNAPSHOT_PIN_UNAVAILABLE/);

  const P2 = project(); const repo2 = repoOf(); addSource(P2, repo2);
  run = newRun(P2); start(P2, run);
  const regFile = ks.registry.registryFile(P2.dataRoot); const reg = JSON.parse(fs.readFileSync(regFile, 'utf8'));
  reg.sources[0].include = ['docs/**/*.md']; fs.writeFileSync(regFile, JSON.stringify(reg)); // changed after approval
  blocked(() => submit(P2, run), /no longer approved \(approval-stale\)/);
});

test('approval check: a source approved after the run started, or marker without a record, blocks; nothing is silently accepted', () => {
  const P = project(); const repo = repoOf(); addSource(P, repo);
  const run = newRun(P); start(P, run);
  const late = repoOf(); addSource(P, late, 'late');
  blocked(() => submit(P, run), /"late" is approved but the run's sync record has no decision/);

  const P2 = project(); const repo2 = repoOf(); addSource(P2, repo2); addSource(P2, repoOf(), 'draft', { approve: false });
  const r2 = newRun(P2); start(P2, r2);
  assert.equal(doc(P2, r2).sources.draft.status, 'skipped-not-approved');
  assert.equal(submit(P2, r2, { rows: rowsFor(P2, r2) }).state.stages['1'].status, 'Waiting For Approval', 'unapproved at start and still unapproved: disclosed, not blocking');
  const P3 = project(); const repo3 = repoOf(); addSource(P3, repo3, 'wiki', { approve: false });
  const r3 = newRun(P3); start(P3, r3);
  ks.approve(P3.roots, 'wiki', { by: 'Test Human', reason: 'late approval' });
  blocked(() => submit(P3, r3), /approved after the run recorded it as skipped-not-approved/);

  const P4 = project(); addSource(P4, repoOf());
  const r4 = newRun(P4); start(P4, r4);
  fs.rmSync(runPins.pinFile(P4.dataRoot, r4));
  blocked(() => submit(P4, r4, { rows: [] }), /no sync record/);
});

test('backward compatibility: a Stage 1 that started before this existed is never retroactively blocked, migrated or rewritten', () => {
  const P = project(); const run = newRun(P);
  start(P, run); // no sources registered yet: exactly what an older run looked like (no record, no marker)
  const repo = repoOf(); addSource(P, repo); // a source is registered and approved later
  const before = fs.readFileSync(rs.runJsonPath(P.runsDir, run), 'utf8');
  assert.equal(runPins.runMode(P.dataRoot, run), 'legacy');
  assert.equal(ks.prepareRun(P.roots, run).pinned, false);
  assert.equal(doc(P, run), null, 'reads by a legacy run create no record');
  const res = submit(P, run, { rows: [] });
  assert.equal(res.state.stages['1'].status, 'Waiting For Approval');
  const after = runJson(P, run).stages['1'];
  assert.equal(after.knowledgeReadiness, undefined, 'nothing about knowledge was added to the legacy stage');
  assert.equal(after.knowledgeSync, undefined);
  assert.equal(doc(P, run), null);
  assert.ok(before.length > 0);
  // and an approved run is likewise untouched by a later plain reopen
  const P2 = project(); const r2 = newRun(P2); start(P2, r2); submit(P2, r2, { rows: [] });
  writePC(P2, 'Approved', []); rs.approveStage(P2.runsDir, r2, { stageId: '1', approvedBy: 'Jane Reviewer', now: at(P2.tick()) });
  addSource(P2, repoOf());
  rs.reopenStage(P2.runsDir, r2, { stageId: '1', by: 'Jane Reviewer', reason: 'edit', now: at(P2.tick()) });
  assert.equal(doc(P2, r2), null);
  assert.equal(submit(P2, r2, { rows: [] }).state.stages['1'].status, 'Waiting For Approval');
});

// ---------------------------------------------------------------------------------------------
// Concurrent runs
// ---------------------------------------------------------------------------------------------

test('concurrent runs each keep their own snapshot through start, update, retry and submission', () => {
  const P = project(); const repo = repoOf(); addSource(P, repo); const c1 = repo.commit;
  const a = newRun(P); start(P, a);
  const c2 = repo.advance();
  const b = newRun(P); start(P, b);
  assert.equal(ks.freshness(P.roots, 'wiki', { run: a }).knowledgeCommit, c1);
  assert.equal(ks.freshness(P.roots, 'wiki', { run: b }).knowledgeCommit, c2);
  rs.failStage(P.runsDir, a, { stageId: '1', reason: 'x', now: at(P.tick()) }); start(P, a);
  assert.equal(ks.freshness(P.roots, 'wiki', { run: a }).knowledgeCommit, c1, 'a retry of A does not move it to the newer snapshot');
  assert.equal(submit(P, a).state.stages['1'].status, 'Waiting For Approval');
  assert.equal(submit(P, b).state.stages['1'].status, 'Waiting For Approval');
});
