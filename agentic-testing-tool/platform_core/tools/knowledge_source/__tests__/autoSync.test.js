'use strict';

// Automatic synchronization, versioned cache, run-scoped pins and conservative retention — every test uses its own temporary
// project, cache folder, fixture repositories and disposable runs. Nothing here touches a real cache or a real repository.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync: realExecFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ks = require('../index');
const versions = require('../versions');
const retention = require('../retention');
const runPins = require('../runPin');
const { providerFor, supportedTypes } = require('../providers');
const fx = require('./fixtures');

let ws; let seq = 0;
const codeOf = (code) => (e) => e instanceof ks.KnowledgeSourceError && e.code === code;
before(() => { ws = fx.makeWorkspace(); });
after(() => ws.cleanup());

const subcommandOf = (args) => { for (let i = 0; i < args.length; i += 1) { if (args[i] === '-c') { i += 1; continue; } return args[i]; } return ''; };
const spy = () => { const calls = []; const fn = (cmd, args, opts) => { calls.push(subcommandOf(args)); return realExecFileSync(cmd, args, opts); }; fn.calls = calls; return fn; };

/** A fresh project with its own cache folder. */
function setup(name) {
  seq += 1;
  const p = fx.makeProject(ws, `proj-${name}-${seq}`);
  const env = { [ks.cache.ENV_CACHE]: path.join(ws.root, `cache-${name}-${seq}`) };
  return { p, env, S: (id) => ks.cache.sourceDirOf(ks.cache.resolveCacheBase({ env, roots: p }), p.dataRoot, id) };
}
function makeRepo(name, files = { 'README.md': '# Handbook\n\nHow the team works.\n\n## Releases\n\nA release needs two reviewers.\n' }) {
  seq += 1;
  const dir = path.join(ws.root, `repo-${name}-${seq}`);
  fs.mkdirSync(dir, { recursive: true });
  fx.git(dir, ['init', '--quiet', '--initial-branch=main']);
  for (const [rel, text] of Object.entries(files)) fx.write(dir, rel, text);
  return { dir, commit: fx.commitAll(dir) };
}
const advance = (repo, text = `\nMore ${Math.random()}\n`) => { fx.write(repo.dir, 'README.md', `# Handbook\n\nChanged.${text}`); repo.commit = fx.commitAll(repo.dir, 'change'); return repo.commit; };
const away = (repo) => { fs.renameSync(repo.dir, `${repo.dir}-away`); };
const back = (repo) => { fs.renameSync(`${repo.dir}-away`, repo.dir); };
const defOf = (repo, id) => ({ id, repoUrl: repo.dir, branch: 'main', include: ['**/*.md'] });
function addSource(w, repo, id, { approve = true } = {}) {
  ks.register(w.p, defOf(repo, id), { by: 'Test Human' });
  if (approve) ks.approve(w.p, id, { by: 'Test Human', reason: 'fixture' });
}
function mkRun(w, name, { stage1 = 'Not Started', schema = 1 } = {}) {
  const meta = path.join(w.p.dataRoot, 'runs', name, 'metadata');
  fs.mkdirSync(meta, { recursive: true });
  fs.writeFileSync(path.join(meta, 'run.json'), JSON.stringify({ stateSchemaVersion: schema, status: 'Preparing', stages: stage1 ? { 1: { stageId: '1', status: stage1 } } : {} }));
  return name;
}
const ensure = (w, run, o = {}) => ks.ensureRunSync(w.p, run, { env: w.env, ...o });
const docOf = (w, run) => runPins.readPinDoc(w.p.dataRoot, run);
const searchPinned = (w, id, run) => ks.search(w.p, id, { terms: ['reviewers', 'Changed', 'handbook'] }, { env: w.env, run });
const commitOf = (w, id, run) => ks.freshness(w.p, id, { env: w.env, run }).knowledgeCommit;

// ---------------------------------------------------------------------------------------------
// Change detection and the status of each source
// ---------------------------------------------------------------------------------------------

test('initializes a missing cache, reuses an unchanged one without downloading, and updates a changed one', () => {
  const w = setup('basic'); const repo = makeRepo('basic'); addSource(w, repo, 'src-basic');
  const s1 = spy();
  const c1 = repo.commit;
  const r1 = ensure(w, mkRun(w, 'run-1'), { execFileSync: s1 });
  assert.equal(r1.sources[0].status, 'initialized');
  assert.ok(s1.calls.includes('clone'), 'a first sync downloads');
  assert.equal(r1.sources[0].commit, repo.commit);
  assert.equal(r1.sources[0].usable, true);
  assert.ok(fs.existsSync(path.join(w.S('src-basic'), 'current.json')), 'new caches use the versioned layout');

  const s2 = spy();
  const r2 = ensure(w, mkRun(w, 'run-2'), { execFileSync: s2 });
  assert.equal(r2.sources[0].status, 'current');
  assert.deepEqual(s2.calls.filter((c) => c === 'clone'), [], 'an unchanged source is not downloaded');
  assert.ok(s2.calls.includes('ls-remote'), 'but its origin is asked');
  assert.equal(r2.sources[0].versionId, r1.sources[0].versionId);

  const c2 = advance(repo);
  const s3 = spy();
  const r3 = ensure(w, mkRun(w, 'run-3'), { execFileSync: s3 });
  assert.equal(r3.sources[0].status, 'updated');
  assert.equal(r3.sources[0].commit, c2);
  assert.equal(r3.sources[0].previousCommit, c1);
  assert.ok(s3.calls.includes('clone'));
});

test('only the project\'s own approved sources are synchronized; unapproved and stale-approval sources are skipped and never downloaded', () => {
  const w = setup('approval'); const a = makeRepo('appr-a'); const b = makeRepo('appr-b'); const c = makeRepo('appr-c');
  addSource(w, a, 'src-approved'); addSource(w, b, 'src-proposed', { approve: false }); addSource(w, c, 'src-stale');
  ks.register(w.p, { ...defOf(c, 'src-stale'), include: ['**/*.md', '**/*.txt'] }, { by: 'Test Human' }); // re-registering drops the approval; re-approve the OLD one is impossible: edit the registry file instead
  ks.approve(w.p, 'src-stale', { by: 'Test Human', reason: 'fixture' });
  const regFile = ks.registry.registryFile(w.p.dataRoot);
  const reg = JSON.parse(fs.readFileSync(regFile, 'utf8'));
  reg.sources.find((s) => s.id === 'src-stale').include = ['**/*.md']; // the definition changes after approval
  fs.writeFileSync(regFile, JSON.stringify(reg));
  const spied = spy();
  const r = ensure(w, mkRun(w, 'run-approval'), { execFileSync: spied });
  const by = Object.fromEntries(r.sources.map((s) => [s.id, s.status]));
  assert.deepEqual(by, { 'src-approved': 'initialized', 'src-proposed': 'skipped-not-approved', 'src-stale': 'skipped-approval-stale' });
  assert.equal(fs.existsSync(w.S('src-proposed')), false, 'nothing was downloaded for the unapproved source');
  assert.equal(fs.existsSync(w.S('src-stale')), false, 'nothing was downloaded for the stale-approval source');
  assert.equal(r.sources.find((s) => s.id === 'src-proposed').usable, false);
});

test('several sources: one unreachable source does not stop the others, and is never shown as current', () => {
  const w = setup('multi'); const a = makeRepo('multi-a'); const b = makeRepo('multi-b');
  addSource(w, a, 'src-up'); addSource(w, b, 'src-down');
  away(b);
  try {
    const r = ensure(w, mkRun(w, 'run-multi'));
    const by = Object.fromEntries(r.sources.map((s) => [s.id, s]));
    assert.equal(by['src-up'].status, 'initialized');
    assert.equal(by['src-down'].status, 'unavailable');
    assert.equal(by['src-down'].usable, false);
    assert.equal(by['src-down'].commit, null);
    assert.equal(by['src-down'].error.code, 'SOURCE_UNAVAILABLE');
    assert.notEqual(by['src-down'].status, 'current');
  } finally { back(b); }
});

test('a failed check with an intact older snapshot uses it, marked potentially outdated, and changes nothing on disk', () => {
  const w = setup('fallback'); const repo = makeRepo('fallback'); addSource(w, repo, 'src-fb');
  ensure(w, mkRun(w, 'run-fb-0'));
  const before = fx.snapshotTree(w.S('src-fb'));
  away(repo);
  try {
    const r = ensure(w, mkRun(w, 'run-fb-1'));
    assert.equal(r.sources[0].status, 'stale-fallback');
    assert.equal(r.sources[0].usable, true);
    assert.equal(r.sources[0].potentiallyOutdated, true);
    assert.equal(r.sources[0].error.code, 'SOURCE_UNAVAILABLE');
    assert.equal(r.sources[0].commit, repo.commit);
    const after = fx.snapshotTree(w.S('src-fb'));
    assert.deepEqual(after.files.filter((f) => !f.startsWith('snapshots/')), before.files.filter((f) => !f.startsWith('snapshots/')), 'no cache file appeared or vanished');
  } finally { back(repo); }
});

test('no valid snapshot and an unreachable origin: unavailable; a damaged older cache is not accepted as a fallback', () => {
  const w = setup('unavail'); const repo = makeRepo('unavail'); addSource(w, repo, 'src-un');
  away(repo);
  try { assert.equal(ensure(w, mkRun(w, 'run-un-0')).sources[0].status, 'unavailable'); } finally { back(repo); }
  // now a real cache, damaged, with the origin unreachable
  ensure(w, mkRun(w, 'run-un-1'));
  const cur = versions.readCurrent(w.S('src-un'));
  fs.rmSync(path.join(versions.versionsDir(w.S('src-un')), cur.versionId, 'docs', 'README.md'));
  away(repo);
  try {
    const r = ensure(w, mkRun(w, 'run-un-2'));
    assert.equal(r.sources[0].status, 'unavailable', 'a cache with a missing document is not valid evidence');
    assert.equal(r.sources[0].usable, false);
  } finally { back(repo); }
});

test('the origin repository is only read: HEAD and the working tree are unchanged', () => {
  const w = setup('readonly'); const repo = makeRepo('readonly'); addSource(w, repo, 'src-ro');
  const headBefore = fx.git(repo.dir, ['rev-parse', 'HEAD']);
  ensure(w, mkRun(w, 'run-ro'));
  assert.equal(fx.git(repo.dir, ['rev-parse', 'HEAD']), headBefore);
  assert.equal(fx.git(repo.dir, ['status', '--porcelain']).trim(), '');
});

test('a source type without a provider is refused by name; only implemented providers are claimed', () => {
  assert.deepEqual(supportedTypes(), ['git-markdown']);
  assert.throws(() => providerFor('confluence'), codeOf('SOURCE_TYPE_UNSUPPORTED'));
  assert.throws(() => providerFor('constructor'), codeOf('SOURCE_TYPE_UNSUPPORTED'), 'a prototype name is not a provider');
  assert.equal(typeof providerFor('git-markdown').remoteRevision, 'function');
});

test('a project with no knowledge sources continues normally and writes no record', () => {
  const w = setup('none'); const run = mkRun(w, 'run-none');
  const r = ensure(w, run);
  assert.equal(r.recorded, false);
  assert.equal(fs.existsSync(runPins.pinFile(w.p.dataRoot, run)), false);
  assert.deepEqual(ks.syncAll(w.p, { env: w.env }).sources, []);
});

// ---------------------------------------------------------------------------------------------
// Atomic promotion and rollback
// ---------------------------------------------------------------------------------------------

test('a failure while promoting leaves the current version — and every reader — exactly where it was', () => {
  const w = setup('rollback'); const repo = makeRepo('rollback'); addSource(w, repo, 'src-rb');
  ks.sync(w.p, 'src-rb', { env: w.env });
  const cur0 = fs.readFileSync(path.join(w.S('src-rb'), 'current.json'), 'utf8');
  const c0 = repo.commit; advance(repo);
  for (const hook of ['beforeVersionMove', 'beforeCurrentWrite']) {
    versions.hooks[hook] = () => { throw new ks.KnowledgeSourceError('simulated crash', 'SOURCE_UNAVAILABLE'); };
    try { assert.throws(() => ks.sync(w.p, 'src-rb', { env: w.env }), /simulated crash/, hook); } finally { delete versions.hooks[hook]; }
    assert.equal(fs.readFileSync(path.join(w.S('src-rb'), 'current.json'), 'utf8'), cur0, `${hook}: the pointer did not move`);
    assert.equal(ks.freshness(w.p, 'src-rb', { env: w.env }).knowledgeCommit, c0, `${hook}: readers still see the old snapshot`);
    assert.deepEqual(fs.readdirSync(w.S('src-rb')).filter((n) => n.startsWith('.staged') || n.startsWith('.work')), [], `${hook}: no staging folder is left`);
  }
  const r = ks.sync(w.p, 'src-rb', { env: w.env });
  assert.equal(r.downloaded, true, 'the next sync completes the update');
  assert.equal(ks.freshness(w.p, 'src-rb', { env: w.env }).knowledgeCommit, repo.commit);
});

test('a failed update with an intact older version is reported as stale-fallback, not as updated', () => {
  const w = setup('failupd'); const repo = makeRepo('failupd'); addSource(w, repo, 'src-fu');
  ensure(w, mkRun(w, 'run-fu-0')); advance(repo);
  versions.hooks.beforeCurrentWrite = () => { throw new Error('disk full'); };
  try {
    const r = ensure(w, mkRun(w, 'run-fu-1'));
    assert.equal(r.sources[0].status, 'stale-fallback');
    assert.equal(r.sources[0].potentiallyOutdated, true);
  } finally { delete versions.hooks.beforeCurrentWrite; }
});

test('a cache over its size limit is refused before anything is promoted', () => {
  const w = setup('limit'); const repo = makeRepo('limit', { 'a.md': '# A\n\nsmall\n' }); addSource(w, repo, 'src-lim');
  ks.sync(w.p, 'src-lim', { env: w.env });
  const cur0 = fs.readFileSync(path.join(w.S('src-lim'), 'current.json'), 'utf8');
  ks.register(w.p, { ...defOf(repo, 'src-lim'), policy: { maxCacheMb: 1 } }, { by: 'Test Human' }); ks.approve(w.p, 'src-lim', { by: 'Test Human', reason: 'fixture' });
  fx.write(repo.dir, 'big.md', `# Big\n\n${'filler line of text\n'.repeat(80000)}`); fx.commitAll(repo.dir, 'big');
  assert.throws(() => ks.sync(w.p, 'src-lim', { env: w.env }), codeOf('CACHE_LIMIT_EXCEEDED'));
  assert.equal(fs.readFileSync(path.join(w.S('src-lim'), 'current.json'), 'utf8'), cur0);
});

test('two processes synchronizing the same source at once serialize and leave one valid current version', async () => {
  const w = setup('conc'); const repo = makeRepo('conc'); addSource(w, repo, 'src-conc');
  const script = `const ks=require(${JSON.stringify(path.resolve(__dirname, '..', 'index.js'))});const r=ks.sync(${JSON.stringify(w.p)},'src-conc',{env:${JSON.stringify(w.env)}});console.log(JSON.stringify({d:r.downloaded,c:r.commit}));`;
  const run = () => new Promise((resolve) => { const c = spawn(process.execPath, ['-e', script], { env: process.env }); let out = ''; let err = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; }); c.on('close', (code) => resolve({ code, out, err })); });
  const [a, b] = await Promise.all([run(), run()]);
  assert.equal(a.code, 0, a.err); assert.equal(b.code, 0, b.err);
  const ra = JSON.parse(a.out.trim().split('\n').pop()); const rb = JSON.parse(b.out.trim().split('\n').pop());
  assert.equal(ra.c, repo.commit); assert.equal(rb.c, repo.commit);
  assert.equal([ra, rb].filter((r) => r.d).length, 1, 'exactly one of them downloaded; the other found it current');
  assert.equal(versions.listVersions(w.S('src-conc')).length, 1);
  assert.equal(ks.cacheStatus(w.p, 'src-conc', { env: w.env }).intact, true);
});

// ---------------------------------------------------------------------------------------------
// Run-scoped snapshots
// ---------------------------------------------------------------------------------------------

test('a run keeps reading the snapshot it pinned while another run moves the source forward', () => {
  const w = setup('pin'); const repo = makeRepo('pin'); addSource(w, repo, 'src-pin');
  const runA = mkRun(w, 'run-a'); const c1 = repo.commit;
  ensure(w, runA);
  const c2 = advance(repo);
  const runB = mkRun(w, 'run-b');
  assert.equal(ensure(w, runB).sources[0].status, 'updated');
  assert.equal(commitOf(w, 'src-pin', runA), c1, 'run A still reads its own snapshot');
  assert.equal(commitOf(w, 'src-pin', runB), c2, 'run B reads the new one');
  assert.equal(commitOf(w, 'src-pin'), c2, 'a read with no run uses the current one');
  const sA = searchPinned(w, 'src-pin', runA);
  assert.equal(sA.snapshot.pinned, true);
  assert.equal(sA.freshness.knowledgeCommit, c1);
  assert.equal(searchPinned(w, 'src-pin', runB).freshness.knowledgeCommit, c2);
  assert.equal(ks.search(w.p, 'src-pin', { terms: ['Changed'] }, { env: w.env }).snapshot.pinned, false, 'unpinned reads say so');
  assert.equal(ks.read(w.p, 'src-pin', { path: 'README.md', lines: '1' }, { env: w.env, run: runA }).snapshot.pinned, true);
  assert.equal(ks.context(w.p, 'src-pin', { terms: ['handbook'] }, { env: w.env, run: runA }).snapshot.versionId, versions.versionIdOf(c1, ks.list(w.p)[0].fingerprint));
});

test('a pinned snapshot that is gone fails the read; it never switches to a newer snapshot', () => {
  const w = setup('gone'); const repo = makeRepo('gone'); addSource(w, repo, 'src-gone');
  const runA = mkRun(w, 'run-gone'); ensure(w, runA); advance(repo); ks.sync(w.p, 'src-gone', { env: w.env });
  const pinned = docOf(w, runA).sources['src-gone'].versionId;
  fs.rmSync(path.join(versions.versionsDir(w.S('src-gone')), pinned), { recursive: true, force: true });
  assert.throws(() => searchPinned(w, 'src-gone', runA), codeOf('SNAPSHOT_PIN_UNAVAILABLE'));
  assert.throws(() => ks.read(w.p, 'src-gone', { path: 'README.md', lines: '1' }, { env: w.env, run: runA }), codeOf('SNAPSHOT_PIN_UNAVAILABLE'));
  assert.ok(ks.search(w.p, 'src-gone', { terms: ['Changed'] }, { env: w.env }).count >= 0, 'the current snapshot is still readable without a run');
  assert.equal(ks.UNAVAILABLE_CODES.has('SNAPSHOT_PIN_UNAVAILABLE'), true, 'exit code 2: unavailable');
});

test('a run with no record, no entry for the source, or an unavailable source cannot read it', () => {
  const w = setup('norec'); const repo = makeRepo('norec'); addSource(w, repo, 'src-nr'); ks.sync(w.p, 'src-nr', { env: w.env });
  const bare = mkRun(w, 'run-bare');
  assert.throws(() => searchPinned(w, 'src-nr', bare), codeOf('RUN_SYNC_MISSING'));
  const down = makeRepo('norec-down'); addSource(w, down, 'src-down'); away(down);
  const runX = mkRun(w, 'run-x');
  try { ensure(w, runX); } finally { back(down); }
  assert.equal(docOf(w, runX).sources['src-down'].status, 'unavailable');
  assert.throws(() => searchPinned(w, 'src-down', runX), codeOf('SNAPSHOT_PIN_UNAVAILABLE'), 'nothing newer is used silently even though the origin is back');
  addSource(w, makeRepo('norec-late'), 'src-late');
  assert.throws(() => searchPinned(w, 'src-late', runX), codeOf('RUN_SYNC_MISSING'), 'a source approved after the run started is not part of it');
});

test('resume and retry keep the pin; only an unavailable source is attempted again; a refresh re-selects and keeps history', () => {
  const w = setup('life'); const repo = makeRepo('life'); const down = makeRepo('life-down');
  addSource(w, repo, 'src-life'); addSource(w, down, 'src-down2'); away(down);
  const run = mkRun(w, 'run-life'); const c1 = repo.commit;
  try { ensure(w, run); } finally { back(down); }
  const d1 = docOf(w, run);
  assert.equal(d1.sources['src-life'].commit, c1);
  const c2 = advance(repo);

  const retry = ensure(w, run, { trigger: 'start' }); // resume / retry
  assert.deepEqual(retry.sources.map((s) => s.id), ['src-down2'], 'only the unavailable source is attempted again');
  assert.equal(retry.sources[0].status, 'initialized');
  assert.equal(docOf(w, run).sources['src-life'].commit, c1, 'the usable pin did not move');
  assert.equal(ensure(w, run).sources.length, 0, 'a third start has nothing to do');

  const refreshed = ensure(w, run, { trigger: 'reopen-refresh', refresh: true, by: 'Test Human', reason: 'newer docs' });
  const d2 = docOf(w, run).sources['src-life'];
  assert.equal(d2.commit, c2);
  assert.equal(d2.status, 'updated');
  assert.equal(d2.history.length, 1);
  assert.equal(d2.history[0].commit, c1);
  assert.equal(d2.history[0].by, 'Test Human');
  assert.deepEqual(refreshed.changed.map((c) => [c.id, c.from.commit, c.to.commit]), [['src-life', c1, c2]]);
  assert.ok(docOf(w, run).events.length >= 3, 'every attempt is logged');
  assert.ok(versions.listVersions(w.S('src-life')).length >= 2, 'the superseded version is still on disk');
});

test('a refresh that fails keeps the run\'s existing pin and records the failed attempt', () => {
  const w = setup('rfail'); const repo = makeRepo('rfail'); addSource(w, repo, 'src-rf');
  const run = mkRun(w, 'run-rf'); const c1 = repo.commit; ensure(w, run); advance(repo);
  away(repo);
  try { ensure(w, run, { refresh: true, trigger: 'reopen-refresh', by: 'Test Human', reason: 'try' }); } finally { back(repo); }
  const e = docOf(w, run).sources['src-rf'];
  assert.equal(e.commit, c1, 'the pin is where it was');
  assert.equal(e.status, 'initialized', 'the entry still says how the pin was selected');
  assert.equal(e.refreshError.status, 'stale-fallback', 'the failed attempt is recorded beside it');
  assert.equal(commitOf(w, 'src-rf', run), c1);
});

// ---------------------------------------------------------------------------------------------
// Legacy caches and runs
// ---------------------------------------------------------------------------------------------

/** Rewrites a versioned cache into the layout that existed before versions: content at the source folder's root. */
function toLegacy(w, id) {
  const S = w.S(id); const cur = versions.readCurrent(S);
  const v = path.join(versions.versionsDir(S), cur.versionId);
  for (const n of ['docs', 'meta', 'index.json', 'manifest.json']) { try { fs.renameSync(path.join(v, n), path.join(S, n)); } catch { /* no meta */ } }
  fs.rmSync(versions.versionsDir(S), { recursive: true, force: true }); fs.rmSync(path.join(S, 'current.json'));
  return S;
}

test('a cache in the legacy layout stays readable in place, can be pinned, and is never moved, rewritten or removed', () => {
  const w = setup('legacy'); const repo = makeRepo('legacy'); addSource(w, repo, 'src-lg');
  ks.sync(w.p, 'src-lg', { env: w.env }); const c1 = repo.commit;
  const S = toLegacy(w, 'src-lg');
  const legacyBefore = fx.snapshotTree(S);
  assert.equal(ks.freshness(w.p, 'src-lg', { env: w.env }).knowledgeCommit, c1, 'readable with no versions folder and no pointer');
  assert.equal(ks.search(w.p, 'src-lg', { terms: ['reviewers'] }, { env: w.env }).count > 0, true);

  const run = mkRun(w, 'run-lg'); const r = ensure(w, run);
  assert.equal(r.sources[0].status, 'current');
  assert.equal(r.sources[0].versionId, 'legacy');
  assert.equal(commitOf(w, 'src-lg', run), c1);
  assert.deepEqual(fx.snapshotTree(S).files.filter((f) => !f.startsWith('snapshots/')), legacyBefore.files.filter((f) => !f.startsWith('snapshots/')), 'the check changed no cache file');

  advance(repo);
  assert.equal(ensure(w, mkRun(w, 'run-lg-2')).sources[0].status, 'updated');
  assert.equal(commitOf(w, 'src-lg', run), c1, 'the legacy-pinned run still reads the legacy cache');
  for (const f of legacyBefore.files.filter((x) => !x.startsWith('snapshots/'))) assert.ok(fs.existsSync(path.join(S, f)), `legacy file kept: ${f}`);
  const p = retention.prune({ base: ks.cache.resolveCacheBase({ env: w.env, roots: w.p }), sourceDir: S, dataRoot: w.p.dataRoot, sourceId: 'src-lg' });
  assert.deepEqual(p.removed, []);
  for (const f of legacyBefore.files.filter((x) => !x.startsWith('snapshots/'))) assert.ok(fs.existsSync(path.join(S, f)), `legacy file still kept after retention: ${f}`);
});

test('runMode: a run that already started Stage 1 (or has no run state) is legacy and stays unpinned; a new run is recorded', () => {
  const w = setup('mode'); const repo = makeRepo('mode'); addSource(w, repo, 'src-mode'); ks.sync(w.p, 'src-mode', { env: w.env });
  const started = mkRun(w, 'run-started', { stage1: 'Completed' }); const noState = mkRun(w, 'run-nostate', { schema: null }); const fresh = mkRun(w, 'run-fresh');
  assert.equal(runPins.runMode(w.p.dataRoot, started), 'legacy');
  assert.equal(runPins.runMode(w.p.dataRoot, noState), 'legacy');
  assert.equal(runPins.runMode(w.p.dataRoot, fresh), 'new');
  assert.equal(ks.prepareRun(w.p, started, { env: w.env }).pinned, false);
  assert.equal(fs.existsSync(runPins.pinFile(w.p.dataRoot, started)), false, 'a legacy run gets no record');
  const prep = ks.prepareRun(w.p, fresh, { env: w.env });
  assert.equal(prep.pinned, true);
  assert.equal(runPins.runMode(w.p.dataRoot, fresh), 'pinned');
});

// ---------------------------------------------------------------------------------------------
// Conservative retention
// ---------------------------------------------------------------------------------------------

function manyVersions(name, n) {
  const w = setup(name); const repo = makeRepo(name); addSource(w, repo, 'src-ret');
  const commits = [];
  for (let i = 0; i < n; i += 1) { if (i) advance(repo); ks.sync(w.p, 'src-ret', { env: w.env, now: new Date(Date.UTC(2031, 0, 1 + i)) }); commits.push(repo.commit); }
  const S = w.S('src-ret'); const base = ks.cache.resolveCacheBase({ env: w.env, roots: w.p });
  const prune = () => retention.prune({ base, sourceDir: S, dataRoot: w.p.dataRoot, sourceId: 'src-ret' });
  const ids = {};
  for (const c of commits) ids[c] = versions.listVersions(S).find((v) => v.startsWith(c));
  const idOf = (c) => ids[c]; // captured before any pruning, so a removed version can still be named
  return { w, repo, commits, S, prune, idOf, exists: (c) => fs.existsSync(path.join(versions.versionsDir(S), ids[c])) };
}

test('retention removes only versions nothing depends on, and keeps the current and the newest three', () => {
  const m = manyVersions('ret1', 6);
  assert.equal(versions.listVersions(m.S).length, 6);
  const r = m.prune();
  assert.equal(r.removed.length, 3);
  assert.deepEqual(versions.listVersions(m.S).sort(), [m.commits[3], m.commits[4], m.commits[5]].map(m.idOf).sort());
});

test('a version a run pinned or ever pinned is kept, whatever the run\'s status', () => {
  const m = manyVersions('ret2', 6);
  const mkPin = (name, c, history = []) => { const run = mkRun(m.w, name, { stage1: 'Completed' }); fs.writeFileSync(runPins.pinFile(m.w.p.dataRoot, run), JSON.stringify({ schema: runPins.SCHEMA, sources: { 'src-ret': { status: 'current', versionId: m.idOf(c), commit: c, history } } })); };
  mkPin('run-old', m.commits[0]);
  mkPin('run-hist', m.commits[5], [{ versionId: m.idOf(m.commits[1]), commit: m.commits[1] }]);
  const r = m.prune();
  assert.deepEqual(r.removed, [m.idOf(m.commits[2])], 'only the one nothing depends on is removed');
  for (const c of [m.commits[0], m.commits[1]]) assert.ok(m.exists(c), 'pinned / ever-pinned versions remain');
});

test('a version cited in any artifact is kept, and an ambiguous short prefix protects every version it matches', () => {
  const m = manyVersions('ret3', 6);
  fs.mkdirSync(path.join(m.w.p.dataRoot, 'modules', 'x', 'context'), { recursive: true });
  fs.writeFileSync(path.join(m.w.p.dataRoot, 'modules', 'x', 'context', 'ProjectContext.md'), `Evidence src-ret:README.md:1-3@${m.commits[1].slice(0, 12)} and a citation of another source other-src:a.md:1-2@${m.commits[2].slice(0, 12)}.\n`);
  const r = m.prune();
  assert.ok(m.exists(m.commits[1]), 'the cited commit is kept');
  assert.deepEqual(r.removed.sort(), [m.idOf(m.commits[0]), m.idOf(m.commits[2])].sort(), 'a citation of a different source protects nothing here');
  // an ambiguous prefix: 7 characters that match more than one version (forced by a version whose commit starts the same way)
  const S = m.S; const fake = `${m.commits[4].slice(0, 7)}${'0'.repeat(33)}__${'a'.repeat(12)}`;
  fs.mkdirSync(path.join(versions.versionsDir(S), fake)); fs.writeFileSync(path.join(versions.versionsDir(S), fake, 'manifest.json'), JSON.stringify({ commit: fake.split('__')[0], syncedAt: '2030-01-01T00:00:00.000Z' }));
  fs.writeFileSync(path.join(m.w.p.dataRoot, 'modules', 'x', 'context', 'ProjectContext.md'), `Evidence src-ret:README.md:1-3@${m.commits[4].slice(0, 7)}\n`);
  m.prune();
  assert.ok(fs.existsSync(path.join(versions.versionsDir(S), fake)), 'the version the short prefix also matches is kept');
});

test('when the project cannot be searched reliably, retention removes nothing', () => {
  const m = manyVersions('ret4', 6);
  const run = mkRun(m.w, 'run-broken'); fs.writeFileSync(runPins.pinFile(m.w.p.dataRoot, run), '{ not json');
  const r = m.prune();
  assert.deepEqual(r.removed, []);
  assert.match(r.note, /Nothing was removed/);
  assert.equal(versions.listVersions(m.S).length, 6);
  // an unparsable record is also what a reader of that run sees: reported, never silently ignored
  assert.throws(() => runPins.readPinDoc(m.w.p.dataRoot, run), codeOf('RUN_SYNC_INVALID'));
});

// ---------------------------------------------------------------------------------------------
// Manual commands keep working
// ---------------------------------------------------------------------------------------------

test('the manual commands behave as before: sync, sync --force, history, compare, snapshot, unregister', () => {
  const w = setup('manual'); const repo = makeRepo('manual'); addSource(w, repo, 'src-man');
  const r1 = ks.sync(w.p, 'src-man', { env: w.env });
  assert.equal(r1.downloaded, true); assert.equal(r1.changed, true); assert.equal(r1.previousCommit, null);
  const r2 = ks.sync(w.p, 'src-man', { env: w.env });
  assert.equal(r2.downloaded, false); assert.equal(r2.changed, false);
  const r3 = ks.sync(w.p, 'src-man', { env: w.env, force: true });
  assert.equal(r3.downloaded, true); assert.equal(r3.changed, false);
  assert.equal(versions.listVersions(w.S('src-man')).length, 1, 'a forced re-sync of the same commit reuses its version');
  advance(repo); ks.sync(w.p, 'src-man', { env: w.env, now: new Date(Date.now() + 5000) });
  assert.equal(ks.history(w.p, 'src-man', { env: w.env }).snapshots.length, 2);
  assert.ok(ks.compare(w.p, 'src-man', { env: w.env }).changes);
  assert.equal(ks.snapshot(w.p, 'src-man', { env: w.env }).stored, true);
  const u = ks.unregister(w.p, 'src-man', { by: 'Test Human', reason: 'done', env: w.env });
  assert.equal(u.cacheRemoved, true);
  assert.equal(fs.existsSync(w.S('src-man')), false);
});
