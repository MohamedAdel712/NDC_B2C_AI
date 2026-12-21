'use strict';

// End-to-end through the real command-line tools, as a user's machine would run them: a brand-new project (its own tool root,
// data root and EMPTY cache folder — the state of a fresh clone), a registered and approved source, and nobody ever running a
// Knowledge Source command by hand. Everything lives in the temp folder; no real cache, repository or run is touched.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createRun } = require('../../run_manager/createRun');
const fx = require('./fixtures');

const TOOLS = path.resolve(__dirname, '..', '..');
const KS = path.join(TOOLS, 'knowledge_source', 'cli.js');
const RM = path.join(TOOLS, 'run_manager', 'cli.js');
const PC = 'modules/login/context/ProjectContext.md';
let T; let env; let data; let repo; let seq = 0; let firstRun;

before(() => {
  T = fs.mkdtempSync(path.join(os.tmpdir(), 'kse2e-'));
  const tool = path.join(T, 'tool'); data = path.join(tool, 'platform_core_data');
  fs.mkdirSync(path.join(data, 'runs'), { recursive: true }); fs.mkdirSync(path.join(data, 'knowledge_base'), { recursive: true }); fs.mkdirSync(path.join(T, 'target'));
  fs.writeFileSync(path.join(tool, 'platform.config.json'), '{"configVersion":1}');
  env = { ...process.env, AGENTIC_TESTING_TOOL_ROOT: tool, AGENTIC_TESTING_DATA_ROOT: data, AGENTIC_TESTING_TARGET_ROOT: path.join(T, 'target'), AGENTIC_TESTING_KNOWLEDGE_CACHE: path.join(T, 'cache') };
  repo = path.join(T, 'wiki-repo'); fs.mkdirSync(repo);
  fx.git(repo, ['init', '--quiet', '--initial-branch=main']);
  fx.write(repo, 'docs/guide.md', '# Guide\n\nA release needs two reviewers.\n\n## Refunds\n\nRefunds take five days.\n');
  repo = { dir: repo, commit: fx.commitAll(repo) };
});
after(() => fs.rmSync(T, { recursive: true, force: true, maxRetries: 5 }));

const sh = (cli, args) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', cwd: TOOLS });
const ksj = (args) => { const r = sh(KS, args); let json = null; try { json = JSON.parse(r.stdout); } catch { /* not JSON */ } return { ...r, json }; };
const newRun = () => { seq += 1; return createRun(path.join(data, 'runs'), { scope: 'Module', target: 'Login', now: new Date(Date.UTC(2031, 0, 1, 9, seq)), extraRunJson: { modules: ['login'], moduleScope: 'single' } }).folderName; };
const pinDoc = (run) => JSON.parse(fs.readFileSync(path.join(data, 'runs', run, 'metadata', 'knowledge_sync.json'), 'utf8'));
const startStage1 = (run) => sh(RM, ['state', 'start', '1', '--run', run, '--invocation', 'Pipeline']);
// Stage 1 enforces retrieval: a run is only submitted after it really queried its source (Rule 15's first query, through the CLI
// with the run's pin), and the Project Context lists that call in its Queries table.
const queried = new Map();
const queriesFor = (run) => {
  if (!queried.has(run)) {
    const q = ksj(['context', '--source', 'wiki', '--module', 'login', '--run', run, '--evidence', 'unit']);
    assert.equal(q.status, 0, q.stderr);
    const items = q.json.documentedContext.length + q.json.unverifiedStatements.length;
    queried.set(run, `#### Queries\n\n| Source | Query | Aimed at | Result | Items returned |\n|---|---|---|---|---|\n| wiki | \`context --source wiki --module login --run ${run} --evidence unit\` | the module | OK | ${items} |\n`);
  }
  return queried.get(run);
};
const writePC = (run, status) => {
  const d = pinDoc(run).sources.wiki;
  fs.mkdirSync(path.join(data, path.dirname(PC)), { recursive: true });
  fs.writeFileSync(path.join(data, PC), `# Project Context\n\n| Field | Value |\n|---|---|\n| Status | ${status} |\n\n## 9. Supporting Knowledge\n\n### Retrieval record\n\n#### Sync status\n\n| Source | Sync status | Knowledge commit | Note |\n|---|---|---|---|\n| wiki | ${d.status} | ${d.commit.slice(0, 12)} | — |\n\n${queriesFor(run)}`);
};

test('fresh machine: registering and approving a source is the only manual step; starting a run creates the cache and the pin', () => {
  fs.writeFileSync(path.join(T, 'def.json'), JSON.stringify({ id: 'wiki', type: 'git-markdown', repoUrl: repo.dir, branch: 'main', include: ['docs/**/*.md'] }));
  assert.equal(sh(KS, ['register', '--file', path.join(T, 'def.json'), '--by', 'Test Human']).status, 0);
  assert.equal(sh(KS, ['approve', '--source', 'wiki', '--approved-by', 'Test Human', '--reason', 'e2e']).status, 0);
  assert.equal(fs.existsSync(path.join(T, 'cache')), false, 'a fresh machine has no cache yet');

  const run = newRun(); firstRun = run;
  const r = startStage1(run);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /knowledge sync: wiki: initialized · /);
  assert.equal(pinDoc(run).sources.wiki.commit, repo.commit);
  assert.equal(fs.existsSync(path.join(T, 'cache')), true, 'the cache was initialized with no manual command');

  const q = ksj(['search', '--source', 'wiki', 'reviewers', '--run', run, '--evidence', 'unit']);
  assert.equal(q.status, 0, q.stderr);
  assert.equal(q.json.snapshot.pinned, true);
  assert.equal(q.json.freshness.knowledgeCommit, repo.commit);
  assert.ok(q.json.count > 0);
  assert.equal(ksj(['context', '--source', 'wiki', '--run', run, 'reviewers']).json.snapshot.pinned, true);
  assert.equal(ksj(['read', '--source', 'wiki', '--path', 'docs/guide.md', '--lines', '1-3', '--max-lines', '20', '--run', run]).json.snapshot.pinned, true);
});

test('a second run finds the source unchanged and downloads nothing; a changed source is updated for the next run only', () => {
  const r2 = newRun(); const s2 = startStage1(r2);
  assert.match(s2.stderr, /knowledge sync: wiki: current · /);
  assert.equal(pinDoc(r2).sources.wiki.versionId, pinDoc(firstRun).sources.wiki.versionId);

  const c2 = (() => { fx.write(repo.dir, 'docs/guide.md', '# Guide\n\nA release needs three reviewers now.\n'); return fx.commitAll(repo.dir, 'change'); })();
  const r3 = newRun(); const s3 = startStage1(r3);
  assert.match(s3.stderr, /knowledge sync: wiki: updated · /);
  assert.equal(pinDoc(r3).sources.wiki.commit, c2);
  assert.equal(ksj(['freshness', '--source', 'wiki', '--run', r2]).json.knowledgeCommit, repo.commit, 'the earlier run is still on its own snapshot');
  assert.equal(ksj(['freshness', '--source', 'wiki', '--run', r3]).json.knowledgeCommit, c2);
  repo.commit = c2;
});

test('a skill that never runs `state start` still gets a pinned snapshot from its first run-scoped query', () => {
  const run = newRun();
  assert.equal(fs.existsSync(path.join(data, 'runs', run, 'metadata', 'knowledge_sync.json')), false);
  const q = ksj(['search', '--source', 'wiki', 'reviewers', '--run', run]);
  assert.equal(q.status, 0, q.stderr);
  assert.equal(q.json.snapshot.pinned, true);
  assert.equal(pinDoc(run).sources.wiki.commit, repo.commit);
});

test('unreachable origin: the stage still starts, the failure is shown, the last valid snapshot is used and labelled', () => {
  fs.renameSync(repo.dir, `${repo.dir}-away`);
  try {
    const run = newRun(); const s = startStage1(run);
    assert.equal(s.status, 0, s.stderr);
    assert.match(s.stderr, /wiki: stale-fallback .*POTENTIALLY OUTDATED/);
    assert.equal(pinDoc(run).sources.wiki.status, 'stale-fallback');
    const sa = ksj(['sync-all']);
    assert.equal(sa.status, 2, 'diagnostic sync-all reports a non-current source with exit code 2');
    assert.equal(sa.json.sources[0].status, 'stale-fallback');
  } finally { fs.renameSync(`${repo.dir}-away`, repo.dir); }
});

test('the approval step enforces the Sync status table, then a named reopen can refresh the snapshot', () => {
  const run = newRun(); assert.equal(startStage1(run).status, 0);
  fs.mkdirSync(path.join(data, path.dirname(PC)), { recursive: true });
  fs.writeFileSync(path.join(data, PC), '# Project Context\n\n| Field | Value |\n|---|---|\n| Status | Pending Review |\n\n(no sync table)\n');
  const bad = sh(RM, ['state', 'request-approval', '1', '--run', run, '--artifacts', PC]);
  assert.equal(bad.status, 1); assert.match(bad.stderr, /KNOWLEDGE_NOT_READY/); assert.match(bad.stderr, /no "Sync status" table/);

  writePC(run, 'Pending Review');
  const ok = sh(RM, ['state', 'request-approval', '1', '--run', run, '--artifacts', PC]);
  assert.equal(ok.status, 0, ok.stderr);
  writePC(run, 'Approved');
  const ap = sh(RM, ['state', 'approve', '1', '--run', run, '--approved-by', 'Jane Reviewer']);
  assert.equal(ap.status, 0, ap.stderr);

  const before = pinDoc(run).sources.wiki.commit;
  const c3 = (() => { fx.write(repo.dir, 'docs/guide.md', '# Guide\n\nA release needs four reviewers.\n'); return fx.commitAll(repo.dir, 'change 2'); })();
  const plain = sh(RM, ['state', 'reopen', '1', '--run', run, '--by', 'Jane Reviewer', '--reason', 'wording']);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(pinDoc(run).sources.wiki.commit, before, 'a plain reopen keeps the snapshot');
  assert.equal(sh(RM, ['state', 'request-approval', '1', '--run', run, '--artifacts', PC]).status, 0);
  writePC(run, 'Approved'); assert.equal(sh(RM, ['state', 'approve', '1', '--run', run, '--approved-by', 'Jane Reviewer']).status, 0);

  const refreshed = sh(RM, ['state', 'reopen', '1', '--run', run, '--by', 'Jane Reviewer', '--reason', 'newer docs', '--refresh-knowledge']);
  assert.equal(refreshed.status, 0, refreshed.stderr);
  assert.match(refreshed.stderr, /now pins/); assert.match(refreshed.stderr, /Review what the newer snapshot affects/);
  assert.equal(pinDoc(run).sources.wiki.commit, c3);
  assert.equal(pinDoc(run).sources.wiki.history[0].commit, before);
  repo.commit = c3;
});

test('the manual commands still work, and the diagnostic sync-all refuses a legacy run instead of migrating it', () => {
  assert.equal(ksj(['list', '--json']).json[0].status, 'approved');
  assert.equal(sh(KS, ['sync', '--source', 'wiki']).status, 0);
  assert.equal(sh(KS, ['sync', '--source', 'wiki', '--force']).status, 0);
  assert.equal(ksj(['history', '--source', 'wiki']).status, 0);
  const sa = ksj(['sync-all']);
  assert.equal(sa.status, 0); assert.equal(sa.json.sources[0].status, 'current');

  const legacy = newRun();
  const meta = path.join(data, 'runs', legacy, 'metadata', 'run.json');
  const j = JSON.parse(fs.readFileSync(meta, 'utf8')); j.stages = { 1: { stageId: '1', status: 'Completed' } }; fs.writeFileSync(meta, JSON.stringify(j));
  const r = sh(KS, ['sync-all', '--run', legacy]);
  assert.equal(r.status, 1); assert.match(r.stderr, /not migrated/);
  assert.equal(fs.existsSync(path.join(data, 'runs', legacy, 'metadata', 'knowledge_sync.json')), false);
  const q = ksj(['search', '--source', 'wiki', 'reviewers', '--run', legacy]);
  assert.equal(q.status, 0, q.stderr); assert.equal(q.json.snapshot.pinned, false, 'a legacy run keeps reading as it always did');
});
