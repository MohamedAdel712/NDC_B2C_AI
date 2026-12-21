// Regression tests for the independent QA handover of 28 November 2026 (F-01 … F-16), through the real CLI
// with real release artifacts of this working tree. Each test repeats the QA steps. Replacing an installation
// is Windows-only (Phase 4); those steps run there, the refusals and read-only steps run everywhere.
//
// The races (F-04, F-06, F-11) use a pause hook: a file passed with `node --require` that stops the CLI at one
// exact point until the test lets it go, like the QA "hook".

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const { releaseMaker, NPM } = require('./realRelease');
const markers = require('../markers');
const store = require('../store');
const state = require('../state');
const ex = require('../extract');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BIN = path.join(REPO, 'bin', 'agentic-testing.js');
const WIN = process.platform === 'win32';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-qa-'));
test.after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const release = releaseMaker(work);
let R = null;
const rel = () => R || (R = { v210: release('2.1.0'), v220: release('2.2.0'), v300: release('3.0.0', { upgradeFrom: '>=2.0.0 <4.0.0' }), v299: release('2.99.0') });

const run = (args, opts = {}) => spawnSync(process.execPath, [BIN, ...args], { cwd: work, encoding: 'utf8', windowsHide: true, timeout: 300000, input: '', ...opts });
const ok = (r) => { assert.strictEqual(r.status, 0, r.stdout + r.stderr); return r; };
const Y = ['--yes', '--attest-quiescent'];
function tree(dir) {
  const out = {};
  const walk = (d, r) => { if (!fs.existsSync(d)) return; for (const n of fs.readdirSync(d).sort()) { const a = path.join(d, n); const rr = r ? `${r}/${n}` : n; const st = fs.lstatSync(a); out[rr] = st.isDirectory() ? 'dir' : sha(fs.readFileSync(a)); if (st.isDirectory()) walk(a, rr); } };
  walk(dir, '');
  return out;
}
function host(name) {
  const h = path.join(work, name);
  fs.mkdirSync(h);
  fs.writeFileSync(path.join(h, 'package.json'), '{"name":"host","version":"1.0.0"}\n');
  return { host: h, tool: path.join(h, 'agentic-testing-tool') };
}
function installed(name, which = 'v210') {
  const h = host(name);
  ok(run(['init', '--target', h.host, '--yes', '--no-mcp', '--git-mode', 'off', '--from', rel()[which]]));
  return h;
}

/** A pause hook: `node --require <hook> BIN …` stops when `module.fn` is first called, until `go` exists. */
function pauseHook(name, modulePath, fn) {
  const dir = path.join(work, `hook-${name}`);
  fs.mkdirSync(dir);
  const hook = path.join(dir, 'hook.js');
  fs.writeFileSync(hook, `'use strict';
const fs = require('fs');
const m = require(${JSON.stringify(modulePath)});
const orig = m[${JSON.stringify(fn)}];
let done = false;
m[${JSON.stringify(fn)}] = function paused(...a) {
  if (!done) {
    done = true;
    fs.writeFileSync(${JSON.stringify(path.join(dir, 'paused'))}, '');
    const until = Date.now() + 240000;
    while (!fs.existsSync(${JSON.stringify(path.join(dir, 'go'))}) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  return orig.apply(this, a);
};
`);
  return {
    start(args) {
      const child = spawn(process.execPath, ['--require', hook, BIN, ...args], { cwd: work, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      const exited = new Promise((resolve) => child.on('exit', (code) => resolve({ code, out })));
      return { exited, paused: () => fs.existsSync(path.join(dir, 'paused')) };
    },
    go() { fs.writeFileSync(path.join(dir, 'go'), ''); },
  };
}
async function waitFor(pred, ms = 240000) {
  const until = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > until) throw new Error('timed out waiting for the paused process');
    await new Promise((r) => setTimeout(r, 100));
  }
}

test('F-01: detect works through the launcher, with and without --json and --root', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host: h, tool } = installed('detect');
  const launcher = path.join(tool, 'agentic-testing.js');
  const go = (args) => spawnSync(process.execPath, [launcher, ...args], { cwd: work, encoding: 'utf8', windowsHide: true, timeout: 300000 });
  ok(go(['detect']));
  const j = JSON.parse(ok(go(['detect', '--json'])).stdout);
  assert.ok(j.stack, 'detection output');
  ok(go(['detect', '--root', h]));
});

test('F-03: conflicting version arguments are refused, nothing changes', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host: h, tool } = installed('conflict');
  const before = tree(tool);
  const cases = [
    [['update', '2.1.0', '--release', '2.2.0', '--target', h, ...Y], /does not take --release/],
    [['update', '--from', rel().v210, '--release', '9.9.9', '--dry-run', '--target', h], /does not take --release/],
    [['update', '2.2.0', '--pre', '--dry-run', '--target', h], /--pre .*does not combine with a named version \(2\.2\.0\)/],
    [['update', '--from', rel().v220, '--pre', '--dry-run', '--target', h], /does not combine with --from/],
    [['init', '--target', h, '--from', rel().v220, '--release', '2.2.0', '--dry-run'], /--from and --release name two different releases/],
  ];
  for (const [args, re] of cases) {
    const r = run(args);
    assert.strictEqual(r.status, 1, `${args.join(' ')}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, re, args.join(' '));
    assert.doesNotMatch(r.stdout + r.stderr, /Downloading/, 'nothing downloaded');
  }
  assert.deepStrictEqual(tree(tool), before);
});

test('F-12: --json output is one JSON document on "nothing to do", with notes, and on a refusal', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host: h } = installed('json');
  const none = JSON.parse(ok(run(['update', '2.1.0', '--dry-run', '--json', '--target', h])).stdout);
  assert.deepStrictEqual([none.action, none.version], ['none', '2.1.0']);
  const r = run(['rollback', '--to', '9.9.9', '--discard-data-changes', '--dry-run', '--json', '--target', h]);
  assert.strictEqual(r.status, 1);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.code, 'NOT_FOUND', r.stdout);
  assert.match(r.stderr, /--discard-data-changes has no effect/, 'the note goes to stderr');
});

test('F-09: a dry run reports the refusal the real run gives', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host: h, tool } = installed('dryrefusal');
  const before = tree(tool);
  const want = WIN ? /QUIESCENCE_REQUIRED/ : /Replacing an installation is refused here/;
  const d = run(['update', '--from', rel().v220, '--dry-run', '--target', h]);
  assert.strictEqual(d.status, 1, d.stdout + d.stderr);
  assert.match(d.stdout, /Dry run — nothing was written/);
  assert.match(d.stderr, /When applied, this would be refused/);
  assert.match(d.stderr, want);
  const j = run(['update', '--from', rel().v220, '--dry-run', '--json', '--target', h]);
  assert.strictEqual(j.status, 1);
  assert.match(JSON.parse(j.stdout).refusedWhenApplied, want);
  const real = run(['update', '--from', rel().v220, '--yes', '--target', h]);
  assert.strictEqual(real.status, 1);
  assert.match(real.stderr, want);
  assert.deepStrictEqual(tree(tool), before);
});

test('F-10: re-installing the active release with unchanged live files is "nothing to do"; a changed file is restored', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host: h, tool } = installed('same');
  const d = ok(run(['update', '--from', rel().v210, '--dry-run', '--target', h]));
  assert.match(d.stdout, /2\.1\.0 is already active and its live files match the release\. Nothing to do\./);
  if (!WIN) return;
  const hist = state.read(tool).history.length;
  ok(run(['update', '--from', rel().v210, '--target', h, ...Y]));
  ok(run(['init', '--target', h, '--from', rel().v210, ...Y]));
  assert.strictEqual(state.read(tool).history.length, hist, 'no 2.1.0 → 2.1.0 entries');
  const f = path.join(tool, 'platform_core', 'tools', 'version_manager', 'semver.js');
  fs.appendFileSync(f, '\n// edited\n');
  const r = ok(run(['update', '--from', rel().v210, '--target', h, ...Y]));
  assert.match(r.stdout, /Re-installing 2\.1\.0/);
  assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /\/\/ edited/, 'restored');
});

test('F-13: prune refuses while the history is behind the active version; doctor warns, --repair fixes it', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host: h, tool } = installed('prunebehind');
  store.add(tool, rel().v220);
  // The state an operation killed after its swap and before its history write leaves (QA F-13).
  const st = path.join(tool, '.version-state.json');
  const s = JSON.parse(fs.readFileSync(st, 'utf8'));
  s.history.push({ kind: 'rollback', from: '2.1.0', to: '2.2.0', txid: null, at: '2026-11-28T00:00:00.000Z' });
  s.previous = '2.1.0';
  fs.writeFileSync(st, `${JSON.stringify(s, null, 2)}\n`);
  const before = tree(tool);
  const p = run(['prune', '--keep', '0', '--yes', '--target', h]);
  assert.strictEqual(p.status, 1, p.stdout + p.stderr);
  assert.match(p.stderr, /history ends at 2\.2\.0, not at the active 2\.1\.0.*doctor --repair/s);
  assert.deepStrictEqual(tree(tool), before, 'nothing removed');
  assert.match(ok(run(['doctor', '--target', h])).stdout, /WARNING: the version history ends at 2\.2\.0/);
  ok(run(['doctor', '--repair', '--target', h]));
  assert.strictEqual(state.read(tool).previous, '2.2.0');
  const plan = JSON.parse(ok(run(['prune', '--keep', '0', '--dry-run', '--json', '--target', h])).stdout);
  assert.ok(plan.protected.includes('2.2.0'), 'the real rollback target is protected');
});

test('F-05: a store addition is atomic; an incomplete one is reported, repaired, and replaced by adding again', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host: h, tool } = installed('atomic');
  const sd = store.storeDir(tool);
  // Killed before release.json is written: with atomic additions nothing appears in the store.
  const { expectedSha256 } = store.readReleaseFiles(rel().v220);
  assert.throws(() => ex.extract({ tarball: rel().v220, expectedSha256, storeDir: sd, version: '2.2.0', finish() { throw new Error('killed'); } }), /killed/);
  assert.ok(!fs.existsSync(path.join(sd, '2.2.0')), 'no half entry');
  // A half entry left by an older CLI (package/ only).
  fs.cpSync(path.join(sd, '2.1.0', 'package'), path.join(sd, '2.2.0', 'package'), { recursive: true });
  const d = ok(run(['doctor', '--target', h]));
  assert.match(d.stdout, /WARNING: \.versions\/2\.2\.0\/ is an incomplete addition/);
  assert.match(d.stdout, /version-management warning/);
  ok(run(['doctor', '--repair', '--target', h]));
  assert.ok(!fs.existsSync(path.join(sd, '2.2.0')), 'repair removed it');
  fs.cpSync(path.join(sd, '2.1.0', 'package'), path.join(sd, '2.2.0', 'package'), { recursive: true });
  assert.strictEqual(store.add(tool, rel().v220).added, true, 'adding again replaces the incomplete folder');
  assert.ok(store.verify(tool, '2.2.0').ok);
});

test('F-07: every persistent data schema on disk is checked; a newer or unreadable one refuses the activation', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host: h, tool } = installed('schemas');
  const auto = path.join(tool, 'platform_core_data', 'modules', 'm1', 'automation', '.module_automation_state.json');
  fs.mkdirSync(path.dirname(auto), { recursive: true });
  fs.writeFileSync(auto, '{"schemaVersion":99}\n');
  let r = run(['update', '--from', rel().v220, '--dry-run', '--target', h]);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /automation_state\.json on disk is schema 99; 2\.2\.0 reads only up to 2/);
  fs.writeFileSync(auto, '{"schemaVersion":2}\n');
  const runJson = path.join(tool, 'platform_core_data', 'runs', 'm1-run-001', 'metadata', 'run.json');
  fs.mkdirSync(path.dirname(runJson), { recursive: true });
  fs.writeFileSync(runJson, '{ not json');
  r = run(['update', '--from', rel().v220, '--dry-run', '--target', h]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /platform_core_data\/runs\/m1-run-001\/metadata\/run\.json cannot be read as JSON/);
  fs.writeFileSync(runJson, '{"stateSchemaVersion":1}\n');
  assert.doesNotMatch(run(['update', '--from', rel().v220, '--dry-run', '--target', h]).stderr, /cannot be activated/);
});

test('F-15: SemVer orders numeric pre-release identifiers beyond the safe integer range exactly', () => {
  const s = require('../semver');
  assert.strictEqual(s.compare('1.0.0-99999999999999999999', '1.0.0-99999999999999999998'), 1);
  assert.strictEqual(s.compare('1.0.0-9007199254740993', '1.0.0-9007199254740992'), 1);
  assert.strictEqual(s.compare('1.0.0-2', '1.0.0-10'), -1);
  assert.strictEqual(s.compare('1.0.0-10', '1.0.0-10'), 0);
});

test('F-14: after a rollback to a legacy snapshot, a MAJOR update still needs --allow-major', { skip: (!WIN && 'replacing an installation is Windows-only') || (!NPM && 'needs npm'), timeout: 1800000 }, () => {
  const { host: h, tool } = host('legacygate');
  ok(run(['init', '--target', h, '--yes', '--no-mcp', '--git-mode', 'off'])); // clone install (not a release)
  // A release newer than the clone's own version, so the clone's legacy snapshot can be rolled back to.
  // 2.99.0 stays above the clone's version through every 2.x bump.
  ok(run(['update', '--from', rel().v299, '--target', h, ...Y]));
  const snap = store.list(tool).map((x) => x.version).find((v) => v.startsWith('legacy-'));
  assert.ok(snap, 'the clone code was kept as a legacy snapshot');
  ok(run(['rollback', '--to', snap, '--target', h, ...Y]));
  assert.strictEqual(markers.active(tool).version, snap);
  const before = markers.active(tool);
  const r = run(['update', '--from', rel().v300, '--target', h, ...Y]);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /changes the MAJOR version.*--allow-major/);
  assert.deepStrictEqual(markers.active(tool), before);
});

test('F-04: the compatibility check and the activation it allows are one locked operation', { skip: (!WIN && 'replacing an installation is Windows-only') || (!NPM && 'needs npm'), timeout: 1800000 }, async () => {
  const { host: h, tool } = installed('race-compat');
  ok(run(['update', '--from', rel().v220, '--target', h, ...Y]));
  const hook = pauseHook('compat', path.join(REPO, 'platform_core', 'tools', 'version_manager', 'compatibility.js'), 'check');
  const a = hook.start(['rollback', '--to', '2.1.0', '--target', h, ...Y]);
  await waitFor(a.paused);
  // B: a MAJOR update while A sits between its check and its swap — refused at once, nothing stored.
  const b = run(['update', '--from', rel().v300, '--allow-major', '--target', h, ...Y]);
  assert.strictEqual(b.status, 1, b.stdout + b.stderr);
  assert.match(b.stderr, /Another upgrade \(rollback\) is running/);
  assert.ok(!fs.existsSync(path.join(store.storeDir(tool), '3.0.0')), 'B stored nothing');
  hook.go();
  const done = await a.exited;
  assert.strictEqual(done.code, 0, done.out);
  assert.strictEqual(markers.active(tool).version, '2.1.0');
  assert.deepStrictEqual(state.read(tool).history.slice(-1).map((e) => [e.kind, e.from, e.to]), [['rollback', '2.2.0', '2.1.0']]);
});

test('F-11 / F-06: history and pin are written before the lock is released; prune cannot remove a release being installed', { skip: (!WIN && 'replacing an installation is Windows-only') || (!NPM && 'needs npm'), timeout: 1800000 }, async () => {
  const { host: h, tool } = installed('race-history');
  const hook = pauseHook('history', path.join(REPO, 'platform_core', 'tools', 'version_manager', 'state.js'), 'append');
  const a = hook.start(['update', '--from', rel().v220, '--target', h, ...Y]);
  await waitFor(a.paused);
  // A has swapped and not yet written its history: a rollback and a prune are refused.
  const b = run(['rollback', '--to', '2.1.0', '--target', h, ...Y]);
  assert.strictEqual(b.status, 1, b.stdout + b.stderr);
  assert.match(b.stderr, /Another upgrade \(update\) is running/);
  const p = run(['prune', '--keep', '0', '--yes', '--target', h]);
  assert.strictEqual(p.status, 1, p.stdout + p.stderr);
  assert.ok(fs.existsSync(path.join(store.storeDir(tool), '2.2.0')), 'prune removed nothing');
  hook.go();
  const done = await a.exited;
  assert.strictEqual(done.code, 0, done.out);
  const st = state.read(tool);
  assert.deepStrictEqual([markers.active(tool).version, st.previous, st.history.at(-1).to], ['2.2.0', '2.1.0', '2.2.0']);
  assert.strictEqual(require('../manager').readPin(tool).pin.version, '2.2.0');
});

// ---- Independent review of the QA fixes (29 November 2026) ----

test('review: the schema scan reads the configured data root, exact locations only, BOM files, and lineage', () => {
  const a = require('../activate');
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-scan-'));
  try {
    const w = (rel, text) => { const f = path.join(t, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
    w('platform.config.json', '{"configVersion":1,"dataRoot":"data"}');
    w('data/modules/modules.json', '{"schemaVersion":99}');
    w('platform_core_data/modules/modules.json', '{"schemaVersion":42}'); // not the data root: ignored
    w('data/modules/m1/features/f1/automation/.module_automation_state.json', '{"schemaVersion":3}');
    w('data/runs/r1/metadata/run.json', '\ufeff{"stateSchemaVersion":1}'); // BOM: readable
    w('data/runs/r1/metadata/lineage.json', '{"schemaVersion":5}');
    w('data/runs/r1/artifacts/metadata/run.json', '{ captured, not run state'); // not a run-state location
    w('data/automation_identity.json', '{"schemaVersion":2}');
    w('data/runs/r1/automation/pkg/.lifecycle_snapshot.json', '{"schemaVersion":9}'); // retired lifecycle: no longer checked
    const d = a.schemasOnDisk(t, { env: {} });
    assert.deepStrictEqual(d, { configVersion: 1, 'modules.json': 99, 'automation_state.json': 3, run_state: 1, run_lineage: 5, 'automation_identity.json': 2 });
    assert.strictEqual(a.schemasOnDisk(t, { env: { AGENTIC_TESTING_DATA_ROOT: 'platform_core_data' } })['modules.json'], 42, 'the environment wins, as in platform_paths');
  } finally { fs.rmSync(t, { recursive: true, force: true }); }
});

test('review: an active legacy snapshot that cannot be read refuses instead of skipping the MAJOR gate', () => {
  const a = require('../activate');
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-legacy-'));
  try {
    for (const d of markers.LIVE) {
      fs.mkdirSync(path.join(t, d), { recursive: true });
      fs.writeFileSync(path.join(t, d, markers.MARKER), JSON.stringify({ version: 'legacy-20260101', txid: 'tx-1' }));
    }
    assert.throws(() => a.prepare({ toolRoot: t, stored: '2.1.0' }), (e) => e.code === 'STORE_DAMAGED' && /legacy-20260101 cannot be read/.test(e.message));
  } finally { fs.rmSync(t, { recursive: true, force: true }); }
});

test('review: an unreadable data file blocks unless --allow-unreadable-data, which turns it into a warning', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host: h, tool } = installed('unreadable');
  const runJson = path.join(tool, 'platform_core_data', 'runs', 'old-run-001', 'metadata', 'run.json');
  fs.mkdirSync(path.dirname(runJson), { recursive: true });
  fs.writeFileSync(runJson, '{ truncated');
  let r = run(['update', '--from', rel().v220, '--dry-run', '--attest-quiescent', '--target', h]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /old-run-001\/metadata\/run\.json cannot be read as JSON/);
  r = run(['update', '--from', rel().v220, '--dry-run', '--attest-quiescent', '--allow-unreadable-data', '--target', h]);
  assert.match(r.stdout + r.stderr, /Warning: .*old-run-001\/metadata\/run\.json cannot be read as JSON; accepted with --allow-unreadable-data/);
  assert.doesNotMatch(r.stderr, /cannot be activated/);
});

test('review: dry run and real run agree on a clone over a release install and on "nothing to do"', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host: h, tool } = installed('agree');
  const before = tree(tool);
  const d = run(['upgrade', '--dry-run', '--target', h]);
  assert.strictEqual(d.status, 1, d.stdout + d.stderr);
  assert.match(d.stderr, /When applied, this would be refused: This installation runs release 2\.1\.0/);
  const real = run(['upgrade', '--yes', '--target', h]);
  assert.strictEqual(real.status, 1);
  assert.match(real.stderr, /This installation runs release 2\.1\.0/);
  // The active release, unchanged: "nothing to do" without --attest-quiescent, on every platform, like its dry run.
  const same = ok(run(['update', '--from', rel().v210, '--yes', '--target', h]));
  assert.match(same.stdout, /2\.1\.0 is already active and its live files match the release\. Nothing to do\./);
  assert.match(ok(run(['update', '--from', rel().v210, '--dry-run', '--target', h])).stdout, /Nothing to do/);
  assert.deepStrictEqual(tree(tool), before);
});
