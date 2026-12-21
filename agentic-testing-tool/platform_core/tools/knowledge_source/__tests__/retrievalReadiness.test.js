'use strict';

// Stage 1 retrieval enforcement, at runtime: the real Run Manager state model, the real knowledge_source CLI (`main`, called with
// `--run` exactly as the skill calls it) and the real approval check. Disposable projects, caches and fixture repositories only;
// no real run, module or source is touched. See knowledge_source/retrievalEvidence.js for the contract being enforced.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ks = require('../index');
const runPins = require('../runPin');
const readiness = require('../readiness');
const evidence = require('../retrievalEvidence');
const rs = require('../../run_manager/runState');
const recorder = require('../../observability/recorder');
const { createRun } = require('../../run_manager/createRun');
const fx = require('./fixtures');
const rh = require('./retrievalHelpers');

const T0 = new Date('2031-02-01T09:00:00Z');
const at = (min) => new Date(T0.getTime() + min * 60000);
const pc = (mod) => `modules/${mod}/context/ProjectContext.md`;
let root; let n = 0; let prevEnv;

before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'ksr-')); prevEnv = process.env[ks.cache.ENV_CACHE]; process.env[ks.cache.ENV_CACHE] = path.join(root, 'cache'); });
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
  fx.write(dir, 'README.md', '# Handbook\n\nA release needs two reviewers.\n\n## Refunds\n\nRefunds take five days.\n');
  const repo = { dir, commit: fx.commitAll(dir) };
  repo.advance = () => { fx.write(dir, 'README.md', `# Handbook\n\nChanged ${Math.random()}. A release needs reviewers.\n`); repo.commit = fx.commitAll(dir, 'c'); return repo.commit; };
  repo.away = () => fs.renameSync(dir, `${dir}-away`); repo.back = () => fs.renameSync(`${dir}-away`, dir);
  return repo;
}
function addSource(P, repo, id = 'wiki', extra = {}) {
  ks.register(P.roots, { id, repoUrl: repo.dir, branch: 'main', include: ['**/*.md'], ...extra }, { by: 'Test Human' });
  ks.approve(P.roots, id, { by: 'Test Human', reason: 'fixture' });
}
const newRun = (P, modules = ['login']) => createRun(P.runsDir, { scope: 'Module', target: 'Login', now: at(P.tick()), extraRunJson: { modules, moduleScope: modules.length > 1 ? 'multiple' : 'single' } }).folderName;
const start = (P, run) => rs.startStage(P.runsDir, run, { stageId: '1', invocationPath: 'Pipeline', now: at(P.tick()) });
const doc = (P, run) => runPins.readPinDoc(P.dataRoot, run);
const stage1 = (P, run) => JSON.parse(fs.readFileSync(rs.runJsonPath(P.runsDir, run), 'utf8')).stages['1'];
const syncRows = (P, run) => Object.values((doc(P, run) || { sources: {} }).sources).map((s) => [s.id, s.status, s.commit ? s.commit.slice(0, 12) : '—', s.note || '—']);

/** Writes a module's Project Context: Sync status from the run's record, and a Queries table unless `queries` is null. */
function writePC(P, run, mod, queries, { status = 'Pending Review' } = {}) {
  const sync = `#### Sync status\n\n| Source | Sync status | Knowledge commit | Note |\n|---|---|---|---|\n${syncRows(P, run).map((r) => `| ${r.join(' | ')} |`).join('\n')}\n`;
  const file = path.join(P.dataRoot, pc(mod)); fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `# Project Context\n\n| Field | Value |\n|---|---|\n| Status | ${status} |\n\n## 9. Supporting Knowledge\n\n### Retrieval record\n\n${sync}\n${queries === null ? '' : rh.queriesTable(queries)}\n## 10. Next\n`);
}
const submit = (P, run, mods = ['login']) => rs.requestApproval(P.runsDir, run, { stageId: '1', artifacts: mods.map(pc), now: at(P.tick()) });
const blocked = (fn, re) => assert.throws(fn, (e) => e.code === 'KNOWLEDGE_NOT_READY' && re.test(e.message), `expected KNOWLEDGE_NOT_READY ${re}`);
const check = (P, run, mods = ['login']) => readiness.evaluate({ dataRoot: P.dataRoot, run, stageRecord: stage1(P, run), artifactFiles: mods.map((m) => path.join(P.dataRoot, pc(m))) });
const ctx = (P, run, source = 'wiki', mod = 'login') => rh.contextQuery(P.roots, run, source, mod);
const ready = () => { const P = project(); const repo = repoOf(); addSource(P, repo); const run = newRun(P); start(P, run); return { P, repo, run }; };

// ---------------------------------------------------------------------------------------------
// Successful retrieval
// ---------------------------------------------------------------------------------------------

test('successful retrieval: context, search and a bounded read, all pinned and recorded, pass the approval check', () => {
  const { P, run } = ready();
  assert.equal(stage1(P, run).knowledgeSync.retrieval, 1, 'a newly started Stage 1 carries the enforcement marker');
  const q = [ctx(P, run), rh.searchQuery(P.roots, run, 'wiki', ['reviewers'], { moduleName: 'login' }), rh.readQuery(P.roots, run, 'wiki', 'README.md', '1-3', { moduleName: 'login' })];
  writePC(P, run, 'login', q);
  const res = submit(P, run);
  assert.equal(res.state.stages['1'].status, 'Waiting For Approval');
  const k = stage1(P, run).knowledgeReadiness;
  assert.equal(k.decision, 'pass'); assert.deepEqual(k.warnings, []);
  assert.deepEqual(k.retrieval.map((e) => [e.source, e.module, e.context, e.search, e.read]), [['wiki', 'login', 1, 1, 1]]);
});

test('the run telemetry records what the check needs: run, source, module, pinned snapshot, version and a hash of the terms — never the terms', () => {
  const { P, run } = ready();
  ctx(P, run); rh.searchQuery(P.roots, run, 'wiki', ['reviewers'], { moduleName: 'login' });
  const spans = rh.spansOf(P.dataRoot, run);
  assert.deepEqual(spans.map((s) => s.kind), ['context', 'search']);
  const pin = doc(P, run).sources.wiki;
  for (const s of spans) {
    assert.equal(s.meta.sourceId, 'wiki'); assert.equal(s.meta.module, 'login');
    assert.equal(s.meta.snapshotMode, 'pinned', 'the key is not "pinned": telemetry would redact it as secret-shaped');
    assert.equal(s.meta.versionId, pin.versionId); assert.equal(s.meta.knowledgeCommit, pin.commit); assert.equal(s.meta.evidence, 'unit');
  }
  assert.equal(spans[1].meta.termsSha256, evidence.termsSha256(['reviewers']));
  assert.equal(evidence.termsSha256(['Reviewers']), evidence.termsSha256(['  reviewers ']), 'case and spacing do not change the hash');
  const text = fs.readFileSync(recorder.readEvents({ runFolder: run, dataRoot: P.dataRoot }).path, 'utf8');
  assert.ok(!/reviewers/i.test(text), 'the raw search terms are never written to telemetry');
});

test('empty results are accepted when the retrieval genuinely completed', () => {
  const { P, run } = ready();
  const s = rh.searchQuery(P.roots, run, 'wiki', ['zzqqxxnothing'], { moduleName: 'login' });
  assert.equal(s[4], '0');
  writePC(P, run, 'login', [ctx(P, run), s]);
  assert.equal(submit(P, run).state.stages['1'].status, 'Waiting For Approval');
});

// ---------------------------------------------------------------------------------------------
// Missing and partial retrieval
// ---------------------------------------------------------------------------------------------

test('missing retrieval: a synchronized source that nobody queried cannot be submitted', () => {
  const { P, run } = ready();
  writePC(P, run, 'login', []);
  blocked(() => submit(P, run), /Source "wiki", module "login": no completed context query .*Synchronization alone is not retrieval/s);
  writePC(P, run, 'login', null);
  blocked(() => submit(P, run), /no "Queries" table/);
  assert.equal(stage1(P, run).status, 'Running', 'a refused submission leaves the stage unchanged');
});

test('partial retrieval: every usable source and every module needs its own context query', () => {
  const P = project(); const a = repoOf(); const b = repoOf(); addSource(P, a, 'wiki'); addSource(P, b, 'ops');
  const run = newRun(P); start(P, run);
  const cw = ctx(P, run, 'wiki');
  writePC(P, run, 'login', [cw]);
  blocked(() => submit(P, run), /Source "ops", module "login": no completed context query/);
  writePC(P, run, 'login', [cw, ctx(P, run, 'ops')]);
  assert.equal(submit(P, run).state.stages['1'].status, 'Waiting For Approval');

  const P2 = project(); addSource(P2, repoOf());
  const r2 = newRun(P2, ['login', 'orders']); start(P2, r2);
  writePC(P2, r2, 'login', [rh.contextQuery(P2.roots, r2, 'wiki', 'login')]);
  writePC(P2, r2, 'orders', []);
  blocked(() => submit(P2, r2, ['login', 'orders']), /module "orders": no completed context query/);
  writePC(P2, r2, 'orders', [rh.contextQuery(P2.roots, r2, 'wiki', 'orders')]);
  assert.equal(submit(P2, r2, ['login', 'orders']).state.stages['1'].status, 'Waiting For Approval');
});

test('a read without --max-lines 20 (or less) and a query without --evidence unit are not counted', () => {
  const { P, run } = ready();
  const bad = rh.contextQuery(P.roots, run, 'wiki', 'login', { evidence: null });
  const wide = rh.readQuery(P.roots, run, 'wiki', 'README.md', '1-3', { moduleName: 'login', maxLines: null });
  writePC(P, run, 'login', [bad, wide]);
  blocked(() => submit(P, run), /no completed context query/);
  const w = check(P, run).warnings.join('\n');
  assert.match(w, /without --evidence unit/); assert.match(w, /did not pass --max-lines 20/);
  writePC(P, run, 'login', [ctx(P, run)]);
  assert.equal(submit(P, run).state.stages['1'].status, 'Waiting For Approval', 'the uncounted calls need no record row');
});

// ---------------------------------------------------------------------------------------------
// Wrong run, wrong module, unpinned and stale evidence
// ---------------------------------------------------------------------------------------------

test('wrong run: another run\'s queries, or a copied telemetry file, are not this run\'s evidence', () => {
  const P = project(); addSource(P, repoOf());
  const a = newRun(P); start(P, a); const b = newRun(P); start(P, b);
  const rows = [ctx(P, a)];
  writePC(P, b, 'login', rows);
  blocked(() => submit(P, b), /no completed context query/);

  const from = recorder.readEvents({ runFolder: a, dataRoot: P.dataRoot }).path;
  const to = from.split(a).join(b);
  fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to);
  blocked(() => submit(P, b), /no completed context query/);
  assert.match(check(P, b).warnings.join('\n'), /telemetry stream has \d+ problem/);
});

test('wrong module: a context query for another module does not satisfy this module', () => {
  const { P, run } = ready();
  writePC(P, run, 'login', [rh.contextQuery(P.roots, run, 'wiki', 'orders')]);
  blocked(() => submit(P, run), /module "login": no completed context query/);
});

test('unpinned retrieval: a query without --run leaves no evidence and cannot satisfy the stage', () => {
  const { P, run } = ready();
  const out = rh.run(P.roots, ['context', '--source', 'wiki', '--module', 'login', '--evidence', 'unit']);
  assert.equal(out.snapshot.pinned, false);
  assert.equal(rh.spansOf(P.dataRoot, run).length, 0, 'nothing is recorded without --run');
  writePC(P, run, 'login', [rh.row('wiki', 'context --source wiki --module login --evidence unit', 'the module', 'OK', 1)]);
  blocked(() => submit(P, run), /no completed context query/);
});

test('unpinned and stale spans never count (unit level, on the recorded span shape)', () => {
  const pin = { id: 'wiki', status: 'initialized', commit: 'c1', versionId: 'v-now' };
  const base = { dataRoot: path.join(root, 'none'), run: 'r', doc: { sources: { wiki: pin } }, usable: [{ id: 'wiki', status: 'initialized', commit: 'c1' }], contexts: [{ file: path.join('x', 'modules', 'login', 'context', 'ProjectContext.md'), text: rh.queriesTable([rh.row('wiki', 'context --source wiki --module login', 'the module', 'OK', 1)]) }] };
  let seq = 0;
  const span = (kind, meta, extra = {}) => { seq += 1; return [{ type: 'TOOL_STARTED', tool: `knowledge_source.${kind}`, spanId: `s${seq}`, seq: seq * 2 - 1 }, { type: extra.failed ? 'TOOL_FAILED' : 'TOOL_COMPLETED', tool: `knowledge_source.${kind}`, spanId: `s${seq}`, seq: seq * 2, count: 1, errorType: extra.failed, metadata: { sourceId: 'wiki', module: 'login', evidence: 'unit', ...meta } }]; };
  const run = (...spans) => evidence.evaluate({ ...base, events: spans.flat() });
  const good = { snapshotMode: 'pinned', versionId: 'v-now' };

  assert.equal(run(span('context', good)).blockers.length, 0);
  assert.match(run(span('context', { ...good, snapshotMode: 'unpinned' })).blockers.join(), /no completed context query/);
  assert.match(run(span('context', { ...good, versionId: 'v-old' })).warnings.join(), /snapshot other than the one this run pins now/);
  assert.match(run(span('context', { ...good, versionId: 'v-old' })).blockers.join(), /no completed context query/);
  assert.match(run(span('context', { ...good, evidence: 'section' })).blockers.join(), /no completed context query/);
  assert.match(run(span('context', { ...good, module: 'orders' })).blockers.join(), /no completed context query/);
  assert.match(run(span('context', { ...good, sourceId: 'other' })).blockers.join(), /no completed context query/);
  assert.equal(run(span('context', { ...good, module: undefined })).blockers.length, 0, 'an unattributed call is placed in a one-module run');
  // a failed context query with an unavailable-source code is the existing degraded policy: recorded, not blocking
  const tolerated = run(span('context', {}, { failed: 'SNAPSHOT_PIN_UNAVAILABLE' }));
  assert.equal(tolerated.blockers.filter((b) => /no completed/.test(b)).length, 0); assert.match(tolerated.warnings.join(), /SNAPSHOT_PIN_UNAVAILABLE/);
  assert.match(run(span('context', {}, { failed: 'INVALID_ARGUMENT' })).blockers.join(), /no completed context query/);
});

test('stale evidence: after a named --refresh-knowledge the older queries no longer count and the stage must retrieve again', () => {
  const { P, repo, run } = ready();
  const c1 = ctx(P, run);
  writePC(P, run, 'login', [c1]);
  submit(P, run);
  writePC(P, run, 'login', [c1], { status: 'Approved' });
  rs.approveStage(P.runsDir, run, { stageId: '1', approvedBy: 'Jane Reviewer', now: at(P.tick()) });
  repo.advance();

  rs.reopenStage(P.runsDir, run, { stageId: '1', by: 'Jane Reviewer', reason: 'plain', now: at(P.tick()) });
  assert.equal(submit(P, run).state.stages['1'].status, 'Waiting For Approval', 'a plain reopen keeps the pin, so the earlier evidence still counts');
  writePC(P, run, 'login', [c1], { status: 'Approved' });
  rs.approveStage(P.runsDir, run, { stageId: '1', approvedBy: 'Jane Reviewer', now: at(P.tick()) });

  rs.reopenStage(P.runsDir, run, { stageId: '1', by: 'Jane Reviewer', reason: 'newer docs', refreshKnowledge: true, now: at(P.tick()) });
  writePC(P, run, 'login', [c1]); // the Sync status rows now follow the new pin; the queries are the old ones
  blocked(() => submit(P, run), /no completed context query/);
  assert.match(check(P, run).warnings.join('\n'), /snapshot other than the one this run pins now/);
  const c2 = ctx(P, run);
  const fresh = rh.spansOf(P.dataRoot, run).filter((s) => s.meta.versionId === doc(P, run).sources.wiki.versionId);
  assert.equal(fresh.length, 1, 'exactly one query used the new pin');
  writePC(P, run, 'login', [c2]);
  assert.equal(submit(P, run).state.stages['1'].status, 'Waiting For Approval');
});

// ---------------------------------------------------------------------------------------------
// The Retrieval record must match the calls actually made
// ---------------------------------------------------------------------------------------------

test('Retrieval record inconsistencies: a row without a call, a wrong outcome, a wrong count, other terms, an unknown source', () => {
  const { P, run } = ready();
  const c = ctx(P, run); const s = rh.searchQuery(P.roots, run, 'wiki', ['reviewers'], { moduleName: 'login' });
  const attempt = (rows, re) => { writePC(P, run, 'login', rows); blocked(() => submit(P, run), re); };

  attempt([c, s, rh.row('wiki', 'search --source wiki invented --run x --evidence unit', 'an area', 'OK', 1)], /lists 2 search row\(s\) for source "wiki", but this run's telemetry holds 1 counted search call/);
  attempt([c], /lists 0 search row\(s\) for source "wiki", but this run's telemetry holds 1/);
  attempt([c, s.map((x, i) => (i === 3 ? 'exit 1 SOURCE_UNAVAILABLE' : x))], /says "exit 1 SOURCE_UNAVAILABLE", but the call completed/);
  attempt([c, s.map((x, i) => (i === 4 ? '99' : x))], /returned 99 item\(s\), but the call returned/);
  attempt([c, s.map((x, i) => (i === 1 ? x.replace('reviewers', 'something else') : x))], /names terms that differ from the call this run made/);
  attempt([c, s, rh.row('ghost', 'context --source ghost --module login', 'the module', 'OK', 0)], /Queries row for source "ghost", which this run did not record/);
  writePC(P, run, 'login', [c, s]);
  assert.equal(submit(P, run).state.stages['1'].status, 'Waiting For Approval', 'the consistent record passes');
});

test('a failed query must be recorded with its failure code, and is never accepted as a completed one', () => {
  const { P, run } = ready();
  const ok = ctx(P, run);
  const bad = rh.readQuery(P.roots, run, 'wiki', 'missing/file.md', '1-2', { moduleName: 'login' });
  assert.match(bad[3], /exit 1/);
  writePC(P, run, 'login', [ok, bad.map((x, i) => (i === 3 ? 'OK' : x))]);
  blocked(() => submit(P, run), /read row 1 .* says "OK", but the call failed with/);
  writePC(P, run, 'login', [ok, bad]);
  assert.equal(submit(P, run).state.stages['1'].status, 'Waiting For Approval');
});

test('Rule 15 ceilings: more than 40 context/search calls, or 20 reads, for a module block approval', () => {
  const pin = { id: 'wiki', status: 'initialized', commit: 'c1', versionId: 'v1' };
  let seq = 0;
  const mk = (kind, count) => Array.from({ length: count }, () => { seq += 1; const meta = { sourceId: 'wiki', module: 'login', snapshotMode: 'pinned', versionId: 'v1', evidence: 'unit', maxLines: 20 }; return [{ type: 'TOOL_STARTED', tool: `knowledge_source.${kind}`, spanId: `s${seq}`, seq: seq * 2 - 1 }, { type: 'TOOL_COMPLETED', tool: `knowledge_source.${kind}`, spanId: `s${seq}`, seq: seq * 2, count: 0, metadata: meta }]; }).flat();
  const r = (events) => evidence.evaluate({ dataRoot: path.join(root, 'none'), run: 'r', doc: { sources: { wiki: pin } }, usable: [{ id: 'wiki', status: 'initialized', commit: 'c1' }], contexts: [], events });
  assert.equal(r([...mk('context', 1), ...mk('search', 39)]).blockers.length, 0);
  assert.match(r([...mk('context', 1), ...mk('search', 40)]).blockers.join(), /exceed Rule 15's hard ceiling of 40/);
  assert.match(r([...mk('context', 1), ...mk('read', 21)]).blockers.join(), /21 reads exceed Rule 15's hard ceiling of 20/);
});

// ---------------------------------------------------------------------------------------------
// Source policy, legacy runs and the standalone CLI
// ---------------------------------------------------------------------------------------------

test('unavailable sources never block Stage 1, and a source not approved for the module needs no retrieval for it', () => {
  const P = project(); const dead = repoOf(); addSource(P, dead); dead.away();
  try {
    const run = newRun(P); start(P, run);
    assert.equal(doc(P, run).sources.wiki.status, 'unavailable');
    writePC(P, run, 'login', null);
    assert.equal(submit(P, run).state.stages['1'].status, 'Waiting For Approval');
    assert.equal(stage1(P, run).knowledgeReadiness.retrieval, undefined, 'nothing was required');
    assert.match(stage1(P, run).knowledgeReadiness.warnings.join(), /unavailable/);
  } finally { dead.back(); }

  const P2 = project(); addSource(P2, repoOf(), 'wiki', { scopes: { modules: ['orders'] } });
  const r2 = newRun(P2); start(P2, r2);
  writePC(P2, r2, 'login', null);
  assert.equal(submit(P2, r2).state.stages['1'].status, 'Waiting For Approval', 'wiki is only approved for orders; login requires nothing from it');
});

test('a project with no knowledge sources is untouched', () => {
  const P = project(); const run = newRun(P); start(P, run);
  assert.equal(stage1(P, run).knowledgeSync, undefined);
  writePC(P, run, 'login', null);
  assert.equal(submit(P, run).state.stages['1'].status, 'Waiting For Approval');
});

test('legacy runs are never retroactively held to retrieval: a stage without the marker submits as before', () => {
  const { P, run } = ready();
  const file = rs.runJsonPath(P.runsDir, run);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete j.stages['1'].knowledgeSync.retrieval; // a Stage 1 that started before enforcement existed (disposable project)
  fs.writeFileSync(file, JSON.stringify(j));
  writePC(P, run, 'login', null);
  const res = submit(P, run);
  assert.equal(res.state.stages['1'].status, 'Waiting For Approval');
  assert.equal(stage1(P, run).knowledgeReadiness.retrieval, undefined);
  assert.equal(stage1(P, run).knowledgeSync.retrieval, undefined, 'the marker is never added to an earlier stage');

  // and a stage that began before any source existed, then had one registered, keeps its old behaviour
  const P2 = project(); const run2 = newRun(P2); start(P2, run2); addSource(P2, repoOf());
  assert.equal(runPins.runMode(P2.dataRoot, run2), 'legacy');
  writePC(P2, run2, 'login', null);
  assert.equal(rs.requestApproval(P2.runsDir, run2, { stageId: '1', artifacts: [pc('login')], now: at(P2.tick()) }).state.stages['1'].status, 'Waiting For Approval');
});

test('standalone CLI use is unchanged: without --run nothing is recorded; a legacy run reads unpinned and says so', () => {
  const P = project(); const run0 = newRun(P); start(P, run0); const repo = repoOf(); addSource(P, repo); // run0: legacy
  rh.run(P.roots, ['sync', '--source', 'wiki']);
  const plain = rh.run(P.roots, ['search', '--source', 'wiki', 'reviewers']);
  assert.ok(plain.count > 0); assert.equal(plain.snapshot.pinned, false);
  assert.equal(rh.spansOf(P.dataRoot, run0).length, 0, 'no --run, no knowledge telemetry');
  assert.equal(rh.run(P.roots, ['search', '--source', 'wiki', 'reviewers', '--module', 'anything']).count, plain.count, '--module only labels a search; it filters nothing');

  const legacy = rh.run(P.roots, ['search', '--source', 'wiki', 'reviewers', '--run', run0]);
  assert.equal(legacy.snapshot.pinned, false);
  assert.equal(rh.spansOf(P.dataRoot, run0)[0].meta.snapshotMode, 'unpinned');
  assert.equal(doc(P, run0), null, 'no record is created for a legacy run');
  assert.ok(Array.isArray(rh.run(P.roots, ['list', '--json'])), 'the other commands behave as before');
});
