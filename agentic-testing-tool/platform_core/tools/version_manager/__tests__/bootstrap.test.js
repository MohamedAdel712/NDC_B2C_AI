// Phase 5d — version-manager bootstrap acceptance (IMPLEMENTATION-PLAN.md M1–M12) against real files, real
// CLIs and real release artifacts built from this working tree (A = 2.1.0, B = 2.2.0).
//
// Every adoption step is one atomic rename (launcher, then pin), so the states a kill can leave are exactly
// the ones built here on disk: S5 (launcher, no pin), S5′ (new launcher, old pin), and temp-file leftovers.
// Each scenario asserts that the live application and platform_core_data/ are unchanged and that the
// launcher never writes. Activating over an installation is Windows-only (Phase 4), so M5's completion
// runs there; everything else runs on every OS.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const { releaseMaker, NPM } = require('./realRelease');
const mgr = require('../manager');
const markers = require('../markers');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BIN = path.join(REPO, 'bin', 'agentic-testing.js');
const WIN = process.platform === 'win32';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const skip = !NPM && 'needs npm';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-boot-'));
test.after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const release = releaseMaker(work);
let R = null;
const rel = () => R || (R = { A: release('2.1.0'), B: release('2.2.0') });

const run = (bin, args) => spawnSync(process.execPath, [bin, ...args], { cwd: work, encoding: 'utf8', windowsHide: true, timeout: 300000 });
function hashTree(dir) {
  const out = {};
  const walk = (d, r) => { if (!fs.existsSync(d)) return; for (const n of fs.readdirSync(d).sort()) { const a = path.join(d, n); const rr = r ? `${r}/${n}` : n; const st = fs.lstatSync(a); out[rr] = st.isDirectory() ? 'dir' : sha(fs.readFileSync(a)); if (st.isDirectory()) walk(a, rr); } };
  walk(dir, '');
  return out;
}
const app = (tool) => ({ pc: hashTree(path.join(tool, 'platform_core')), wp: hashTree(path.join(tool, 'workflows_and_pipelines')), data: hashTree(path.join(tool, 'platform_core_data')) });

/** A fresh installation of `which` (A or B) through --from: M1's state. */
function installed(name, which) {
  const host = path.join(work, name);
  fs.mkdirSync(host);
  fs.writeFileSync(path.join(host, 'package.json'), '{"name":"host","version":"1.0.0"}\n');
  const r = run(BIN, ['init', '--target', host, '--yes', '--no-mcp', '--git-mode', 'off', '--from', rel()[which]]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const tool = path.join(host, 'agentic-testing-tool');
  return { host, tool, launcher: path.join(tool, 'agentic-testing.js'), stored: (v) => path.join(tool, '.versions', v, 'package', 'bin', 'agentic-testing.js') };
}
/** Runs the launcher and asserts it wrote nothing in the tool folder. */
function launch(i, args) {
  const before = hashTree(i.tool);
  const r = run(i.launcher, args);
  assert.deepStrictEqual(hashTree(i.tool), before, `launcher ${args.join(' ')} wrote nothing`);
  return r;
}

test('M1: adopt B on a fresh installation — pin B, launcher contract 1, launcher runs B', { skip, timeout: 900000 }, () => {
  const i = installed('m1', 'B');
  assert.strictEqual(mgr.readPin(i.tool).pin.version, '2.2.0');
  assert.match(fs.readFileSync(i.launcher, 'utf8'), /launcher, contract 1/);
  const r = launch(i, ['--version']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), '2.2.0', 'the launcher ran the stored B CLI');
});

test('M2/M3/M4/M7: S5 (launcher, no pin) stops cleanly; repair from the stored manager, also after interrupted repairs and leftovers', { skip, timeout: 900000 }, () => {
  const i = installed('m2', 'B');
  const live = app(i.tool);
  const pinText = fs.readFileSync(mgr.pinPath(i.tool), 'utf8');
  fs.rmSync(mgr.pinPath(i.tool)); // S5
  let r = launch(i, ['doctor']);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /pin missing/);
  assert.match(r.stderr, /Verified stored version managers: 2\.2\.0/);
  // M4: repair "killed" three times — each kill leaves a temp file or a rewritten launcher, never a pin.
  for (let k = 0; k < 3; k += 1) {
    fs.writeFileSync(path.join(i.tool, `agentic-testing.js.tmp-k${k}`), 'partial');
    fs.writeFileSync(path.join(i.tool, '.versions', `manager.json.tmp-k${k}`), pinText.slice(0, 20));
  }
  r = run(i.stored('2.2.0'), ['doctor', '--repair', '--target', i.host]); // M3
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /re-pinned 2\.2\.0/);
  assert.strictEqual(mgr.readPin(i.tool).pin.version, '2.2.0');
  assert.deepStrictEqual(fs.readdirSync(path.join(i.tool, '.versions')).filter((n) => n.includes('.tmp-')), [], 'M7: pin temp files removed');
  assert.deepStrictEqual(fs.readdirSync(i.tool).filter((n) => n.includes('.tmp-')), [], 'M7: launcher temp files removed');
  assert.strictEqual(launch(i, ['--version']).stdout.trim(), '2.2.0');
  assert.deepStrictEqual(app(i.tool), live, 'live application and data unchanged');
});

test('M5/M6: S5′ (new launcher, old pin A) still manages through A; re-running the activation completes adoption', { skip, timeout: 900000 }, () => {
  const i = installed('m5', 'A');
  // B is stored and its launcher written, but the pin rename never happened: the pin is still A.
  const add = run(BIN, ['doctor', '--target', i.host]);
  assert.strictEqual(add.status, 0, add.stderr);
  require('../store').add(i.tool, rel().B);
  fs.writeFileSync(i.launcher, require('../launcher').source());
  assert.strictEqual(mgr.readPin(i.tool).pin.version, '2.1.0');
  for (let k = 0; k < 3; k += 1) {
    const r = launch(i, ['--version']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout.trim(), '2.1.0', `management available through manager A after kill ${k + 1}`);
  }
  if (!WIN) return; // completing the adoption replaces the installation (Windows-only, Phase 4)
  const r = run(BIN, ['upgrade', '--target', i.host, '--yes', '--attest-quiescent', '--from', rel().B]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(mgr.readPin(i.tool).pin.version, '2.2.0');
  assert.strictEqual(markers.active(i.tool).version, '2.2.0');
});

test('M8: malformed pin, pin to a missing version, hand-edited stored B — launcher stops; repair with a candidate', { skip, timeout: 900000 }, () => {
  const i = installed('m8', 'A');
  require('../store').add(i.tool, rel().B);
  mgr.adopt(i.tool, '2.2.0');
  const live = app(i.tool);
  const good = fs.readFileSync(mgr.pinPath(i.tool), 'utf8');
  const edited = path.join(i.tool, '.versions', '2.2.0', 'package', 'README.md');
  const readme = fs.readFileSync(edited);
  for (const [label, damage, why] of [
    ['malformed', () => fs.writeFileSync(mgr.pinPath(i.tool), '{'), /pin malformed/],
    ['missing version', () => fs.writeFileSync(mgr.pinPath(i.tool), good.replace('"2.2.0"', '"2.9.0"')), /2\.9\.0 failed verification/],
    ['hand-edited B', () => fs.appendFileSync(edited, 'x'), /2\.2\.0 failed verification \(2\.2\.0: README\.md was changed\)/],
  ]) {
    fs.writeFileSync(mgr.pinPath(i.tool), good);
    // Stored files are read-only (W2a); a deliberate edit clears the attribute first, as a person would.
    fs.chmodSync(edited, 0o644);
    fs.writeFileSync(edited, readme);
    damage();
    const r = launch(i, ['doctor']);
    assert.strictEqual(r.status, 1, label);
    assert.match(r.stderr, why, label);
    assert.match(r.stderr, /Verified stored version managers: .*2\.1\.0/, `${label}: A is offered`);
    const fix = run(i.stored('2.1.0'), ['doctor', '--repair', '--target', i.host]);
    assert.strictEqual(fix.status, 0, fix.stdout + fix.stderr);
    assert.match(fix.stdout, /re-pinned 2\.1\.0/, label);
    assert.strictEqual(launch(i, ['--version']).stdout.trim(), '2.1.0', label);
  }
  assert.deepStrictEqual(app(i.tool), live);
});

test('M9: state written in a format this manager cannot read — refused before any write', { skip, timeout: 900000 }, () => {
  const i = installed('m9', 'A');
  fs.writeFileSync(path.join(i.tool, '.version-state.json'), JSON.stringify({ stateFormat: 2, previous: null, history: [] }));
  const before = hashTree(i.tool);
  const r = run(BIN, ['init', '--target', i.host, '--yes', '--attest-quiescent', '--from', rel().B]);
  assert.strictEqual(r.status, 1);
  // Off Windows, replacing an installation is refused even earlier, also before any write.
  assert.match(r.stderr, WIN ? /stateFormat 2; this manager reads 1/ : /Replacing an installation is refused here.*Nothing was changed/);
  assert.deepStrictEqual(hashTree(i.tool), before);
});

test('M10/M11: store emptied and pin gone — repair from a clone with --from B; without an artifact, a clear refusal', { skip, timeout: 900000 }, () => {
  const i = installed('m10', 'B');
  const live = app(i.tool);
  fs.rmSync(path.join(i.tool, '.versions'), { recursive: true });
  let r = run(BIN, ['doctor', '--repair', '--target', i.host]); // M11
  assert.match(r.stdout, /version store is missing.*--from <the \.tgz>.*keeps running/);
  assert.ok(!fs.existsSync(path.join(i.tool, '.versions')));
  const mm = spawnSync(process.execPath, [path.join(i.tool, 'platform_core', 'tools', 'module_manager', 'cli.js'), 'list', '--json'], { cwd: i.tool, encoding: 'utf8' });
  assert.strictEqual(mm.status, 0, 'the application still runs');
  r = run(BIN, ['doctor', '--repair', '--target', i.host, '--from', rel().B]); // M10
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /re-pinned 2\.2\.0/);
  assert.strictEqual(launch(i, ['--version']).stdout.trim(), '2.2.0');
  assert.deepStrictEqual(app(i.tool), live, 'live application and data unchanged');
});

test('M12: a launcher meeting a pin format it does not know stops and writes nothing', { skip, timeout: 900000 }, () => {
  const i = installed('m12', 'A');
  const p = JSON.parse(fs.readFileSync(mgr.pinPath(i.tool), 'utf8'));
  fs.writeFileSync(mgr.pinPath(i.tool), JSON.stringify({ ...p, pinFormat: 2 }));
  const r = launch(i, ['doctor']);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /pin format 2 unknown to launcher 1/);
});

test('M1 on plain 2.0.0: an installation made by the genuine 2.0.0 CLI (abdb99f) adopts B through upgrade --from', { skip: skip || (!WIN && 'replacing an installation is Windows-only') || require('../../init/__tests__/baseline').BASELINE_SKIP, timeout: 900000 }, () => {
  const { BASELINE_COMMIT } = require('../../init/__tests__/baseline');
  const { execFileSync } = require('child_process');
  const old = path.join(work, 'atp-2.0.0');
  fs.mkdirSync(old);
  execFileSync('git', ['-C', REPO, 'archive', '--format=tar', '-o', path.join(work, 'old.tar'), BASELINE_COMMIT], { windowsHide: true });
  execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', path.join(work, 'old.tar'), '-C', old], { windowsHide: true });
  const host = path.join(work, 'plain200');
  fs.mkdirSync(host);
  fs.writeFileSync(path.join(host, 'package.json'), '{"name":"host","version":"1.0.0"}\n');
  let r = run(path.join(old, 'bin', 'agentic-testing.js'), ['init', '--target', host, '--yes', '--no-mcp', '--git-mode', 'off']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const tool = path.join(host, 'agentic-testing-tool');
  fs.writeFileSync(path.join(tool, 'platform_core_data', 'knowledge_base', 'PRD.md'), '# kept\n');
  const data = hashTree(path.join(tool, 'platform_core_data'));
  assert.strictEqual(markers.active(tool).state, 'none', 'plain 2.0.0 has no version markers');
  const code200 = app(tool);
  r = run(BIN, ['upgrade', '--target', host, '--yes', '--attest-quiescent', '--from', rel().B]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.deepStrictEqual([markers.active(tool).version, mgr.readPin(tool).pin.version], ['2.2.0', '2.2.0']);
  assert.strictEqual(run(path.join(tool, 'agentic-testing.js'), ['--version']).stdout.trim(), '2.2.0');
  assert.deepStrictEqual(hashTree(path.join(tool, 'platform_core_data')), data, 'data unchanged');

  // §6.4: the 2.0.0 code was kept as a legacy snapshot and is the previous version; rollback returns to it.
  const snap = fs.readdirSync(path.join(tool, '.versions')).find((n) => n.startsWith('legacy-'));
  assert.ok(snap, r.stdout);
  assert.match(r.stdout, new RegExp(`is not a stored release; it is kept as ${snap}`));
  r = run(path.join(tool, 'agentic-testing.js'), ['rollback', '--yes', '--attest-quiescent']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(markers.active(tool).version, snap);
  assert.strictEqual(mgr.readPin(tool).pin.version, '2.2.0', 'rollback never moves the pin');
  // Rebuilt by every transaction: the marker, the shipped-knowledge manifest, the permanent legacy fence.
  const rebuiltNow = (t) => Object.fromEntries(Object.entries(t).filter(([k]) => ![markers.MARKER, 'knowledge/.shipped-knowledge.json', 'knowledge/PROMOTION_LEDGER.json.lock'].includes(k)));
  const back = app(tool);
  assert.deepStrictEqual([rebuiltNow(back.pc), rebuiltNow(back.wp)], [rebuiltNow(code200.pc), rebuiltNow(code200.wp)], 'the 2.0.0 code is live again');
  assert.deepStrictEqual(back.data, data, 'data unchanged');
  // And forward again to the stored 2.2.0.
  r = run(path.join(tool, 'agentic-testing.js'), ['update', '2.2.0', '--yes', '--attest-quiescent']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(markers.active(tool).version, '2.2.0');
});
