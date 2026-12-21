// Phase 7 — version commands through the real CLI and the launcher, with real release artifacts of this tree
// (2.0.0 without a manager, 2.1.0, 2.2.0, 2.1.1). Replacing an installation is Windows-only (Phase 4), so the
// update/rollback sequence runs there; the read-only commands and prune run everywhere.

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
const store = require('../store');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BIN = path.join(REPO, 'bin', 'agentic-testing.js');
const WIN = process.platform === 'win32';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-cmd-'));
test.after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const release = releaseMaker(work);
let R = null;
const rel = () => R || (R = { v200: release('2.0.0'), v210: release('2.1.0'), v220: release('2.2.0'), v211: release('2.1.1') });

const run = (bin, args, opts = {}) => spawnSync(process.execPath, [bin, ...args], { cwd: work, encoding: 'utf8', windowsHide: true, timeout: 300000, input: '', ...opts });
function tree(dir) {
  const out = {};
  const walk = (d, r) => { if (!fs.existsSync(d)) return; for (const n of fs.readdirSync(d).sort()) { const a = path.join(d, n); const rr = r ? `${r}/${n}` : n; const st = fs.lstatSync(a); out[rr] = st.isDirectory() ? 'dir' : sha(fs.readFileSync(a)); if (st.isDirectory()) walk(a, rr); } };
  walk(dir, '');
  return out;
}
function installed(name, which) {
  const host = path.join(work, name);
  fs.mkdirSync(host);
  fs.writeFileSync(path.join(host, 'package.json'), '{"name":"host","version":"1.0.0"}\n');
  const r = run(BIN, ['init', '--target', host, '--yes', '--no-mcp', '--git-mode', 'off', '--from', rel()[which]]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  return { host, tool: path.join(host, 'agentic-testing-tool') };
}
const ok = (r) => { assert.strictEqual(r.status, 0, r.stdout + r.stderr); return r; };
const Y = ['--yes', '--attest-quiescent'];

test('version, list and prune on a fresh installation; prune is dry run without --yes and never removes protected versions', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('fresh', 'v210');
  store.add(tool, rel().v211);
  let v = JSON.parse(ok(run(BIN, ['version', '--json', '--target', host])).stdout);
  assert.deepStrictEqual([v.active, v.pin, v.cli], ['2.1.0', '2.1.0', require(path.join(REPO, 'package.json')).version]);
  const l = JSON.parse(ok(run(BIN, ['list', '--json', '--target', host])).stdout);
  assert.deepStrictEqual(l.versions.map((x) => [x.version, x.pinned, x.verified]), [['2.1.1', false, true], ['2.1.0', true, true]]);
  const before = tree(tool);
  let p = run(BIN, ['prune', '--keep', '0', '--target', host]);
  assert.strictEqual(p.status, 1, 'non-interactive without --yes refuses');
  assert.match(p.stdout, /To remove: +2\.1\.1/);
  assert.match(p.stdout, /Refusing to remove without confirmation/);
  ok(run(BIN, ['prune', '--keep', '0', '--dry-run', '--target', host]));
  assert.deepStrictEqual(tree(tool), before, 'dry run and refusal write nothing');
  assert.strictEqual(run(BIN, ['prune', '--keep', '0', '--yes', '--json', '--target', host]).status, 1, '--json needs --dry-run');
  assert.strictEqual(run(BIN, ['prune', '--keep', '--yes', '--target', host]).status, 1, '--keep without a value is refused');
  assert.deepStrictEqual(tree(tool), before, 'refusals write nothing');
  p = JSON.parse(ok(run(BIN, ['prune', '--keep', '0', '--dry-run', '--json', '--target', host])).stdout);
  assert.deepStrictEqual([p.protected, p.remove], [['2.1.0'], ['2.1.1']]);
  ok(run(BIN, ['prune', '--keep', '0', '--yes', '--target', host]));
  assert.deepStrictEqual(store.list(tool).map((x) => x.version), ['2.1.0'], '2.1.1 removed, the pinned manager kept');
  v = ok(run(BIN, ['version', '--target', host])).stdout;
  assert.match(v, /Manager pin: +2\.1\.0/);
});

test('update, rollback to 2.0.0 (no manager) and back through the launcher; the pin never moves back (acceptance 5)', { skip: (!WIN && 'replacing an installation is Windows-only') || (!NPM && 'needs npm'), timeout: 1800000 }, () => {
  const { host, tool } = installed('lifecycle', 'v210');
  const launcher = path.join(tool, 'agentic-testing.js');
  ok(run(BIN, ['update', '--target', host, ...Y, '--from', rel().v220]));
  assert.deepStrictEqual([markers.active(tool).version, mgr.readPin(tool).pin.version], ['2.2.0', '2.2.0']);

  // --dry-run --json is one JSON document and writes nothing; --json without --dry-run is refused.
  const before = tree(tool);
  const dry = run(BIN, ['update', '--target', host, '--dry-run', '--json', '--attest-quiescent', '--from', rel().v200]);
  assert.strictEqual(dry.status, 0, dry.stderr);
  assert.ok(Array.isArray(JSON.parse(dry.stdout).operations));
  assert.deepStrictEqual(tree(tool), before, 'update --dry-run wrote nothing');
  assert.strictEqual(run(BIN, ['rollback', '--target', host, '--json']).status, 1);

  // Down to 2.0.0, which carries no manager: the pin stays 2.2.0.
  ok(run(BIN, ['update', '--target', host, ...Y, '--from', rel().v200]));
  assert.deepStrictEqual([markers.active(tool).version, mgr.readPin(tool).pin.version], ['2.0.0', '2.2.0']);

  // The launcher runs the pinned 2.2.0 manager: rollback (to previous 2.2.0), rollback --to, update <stored>.
  let r = ok(run(launcher, ['rollback', ...Y]));
  assert.match(r.stdout, /Release 2\.2\.0 verified \(upgrade from 2\.0\.0\) from the version store/);
  assert.strictEqual(markers.active(tool).version, '2.2.0');
  ok(run(launcher, ['rollback', '--to', '2.0.0', ...Y]));
  assert.strictEqual(markers.active(tool).version, '2.0.0');
  ok(run(launcher, ['update', '2.1.0', ...Y]));
  assert.deepStrictEqual([markers.active(tool).version, mgr.readPin(tool).pin.version], ['2.1.0', '2.2.0'], 'the pin never moves back');
  r = ok(run(launcher, ['update', '2.1.0', ...Y]));
  assert.match(r.stdout, /already active/);

  // History, list and version agree.
  const l = JSON.parse(ok(run(launcher, ['list', '--json'])).stdout);
  assert.deepStrictEqual(l.history.map((h) => `${h.kind}:${h.from || '-'}>${h.to}`), ['activate:->2.1.0', 'update:2.1.0>2.2.0', 'update:2.2.0>2.0.0', 'rollback:2.0.0>2.2.0', 'rollback:2.2.0>2.0.0', 'update:2.0.0>2.1.0']);
  assert.deepStrictEqual(l.versions.filter((x) => x.pinned).map((x) => x.version), ['2.2.0']);
  const doc = ok(run(launcher, ['doctor']));
  assert.match(doc.stdout, /Version:\n {2}active: {2}2\.1\.0 \(stable\)\n {2}manager: 2\.2\.0 \(pinned\)/);
  assert.match(doc.stdout, /Installation OK\./);

  // prune keeps the pinned manager, the active and the previous version.
  const p = JSON.parse(ok(run(launcher, ['prune', '--keep', '0', '--dry-run', '--json'])).stdout);
  assert.deepStrictEqual(p.protected.sort(), ['2.0.0', '2.1.0', '2.2.0']);
  assert.deepStrictEqual(p.remove, []);

  // Drift: a hand-edited live file is reported by version and doctor.
  fs.appendFileSync(path.join(tool, 'workflows_and_pipelines', 'pipeline', 'pipeline.md'), '\nlocal edit\n');
  assert.match(ok(run(launcher, ['version'])).stdout, /Drift: +1 live file\(s\) differ from 2\.1\.0: workflows_and_pipelines\/pipeline\/pipeline\.md/);

  // Acceptance 6: no credential-shaped content anywhere in the tool folder.
  const offenders = Object.keys(tree(tool)).filter((rel2) => {
    const abs = path.join(tool, ...rel2.split('/'));
    return fs.statSync(abs).isFile() && /\bgh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}/.test(fs.readFileSync(abs, 'latin1'));
  });
  assert.deepStrictEqual(offenders, []);

  // uninstall moves the store, launcher and history with the code; nothing is deleted.
  ok(run(BIN, ['uninstall', '--target', host, '--yes']));
  for (const n of ['.versions', 'agentic-testing.js', '.version-state.json']) assert.ok(!fs.existsSync(path.join(tool, n)), `${n} moved`);
  const arch = fs.readdirSync(path.join(tool, '.upgrade')).find((n) => n.startsWith('uninstall-'));
  assert.ok(fs.existsSync(path.join(tool, '.upgrade', arch, '.versions', '2.2.0', 'package', 'bin', 'agentic-testing.js')));
});

test('rollback with no previous version and update with gh unavailable give clear refusals', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host } = installed('refusals', 'v210');
  const r = run(BIN, ['rollback', '--target', host, ...Y]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /no previous version to roll back to/);
  const noGh = run(BIN, ['update', '--target', host, ...Y], { env: { ...process.env, PATH: path.dirname(process.execPath), Path: path.dirname(process.execPath) } });
  assert.strictEqual(noGh.status, 1);
  assert.match(noGh.stderr, /GitHub CLI \(gh\) is not installed[\s\S]*--from <the \.tgz>/);
});

test('prune refuses when what it protects cannot be read: disagreeing markers, a damaged pin, unreadable history', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('prunerefuse', 'v210');
  store.add(tool, rel().v211);
  const before = tree(tool);
  const refused = (label) => {
    const r = run(BIN, ['prune', '--keep', '0', '--yes', '--target', host]);
    assert.strictEqual(r.status, 1, `${label}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /prune refused: .*doctor --repair/, label);
  };
  const mk = path.join(tool, 'workflows_and_pipelines', markers.MARKER);
  const saved = fs.readFileSync(mk);
  fs.writeFileSync(mk, markers.markerText({ version: '2.1.1' }));
  refused('markers disagree');
  fs.writeFileSync(mk, saved);
  const pinFile = mgr.pinPath(tool);
  const pinSaved = fs.readFileSync(pinFile);
  fs.writeFileSync(pinFile, '{"pinFormat": 9}\n');
  refused('pin in an unknown format');
  fs.writeFileSync(pinFile, pinSaved);
  const st = path.join(tool, '.version-state.json');
  const stSaved = fs.readFileSync(st);
  fs.writeFileSync(st, '{ truncated');
  refused('history unreadable');
  fs.writeFileSync(st, stSaved);
  assert.deepStrictEqual(tree(tool), before, 'nothing was removed');
});

test('valued flags without a value are refused, never defaulted', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host } = installed('flags', 'v210');
  for (const args of [['rollback', '--to', '--yes'], ['prune', '--keep'], ['update', '--from']]) {
    const r = run(BIN, [...args, '--target', host]);
    assert.strictEqual(r.status, 1, args.join(' '));
    assert.match(r.stderr, /--(to|keep|from) needs a value/, args.join(' '));
  }
});

test('update without a version never goes back to an older release; a named version may', () => {
  const { updateDecision } = require('../info');
  assert.deepStrictEqual(updateDecision({ active: '2.3.0-rc.1', version: '2.2.0', named: false }).install, false);
  assert.match(updateDecision({ active: '2.3.0-rc.1', version: '2.2.0', named: false }).message, /newer than the newest stable release 2\.2\.0/);
  assert.strictEqual(updateDecision({ active: '2.3.0-rc.1', version: '2.2.0', named: true }).install, true);
  assert.strictEqual(updateDecision({ active: '2.1.0', version: '2.2.0', named: false }).install, true);
  assert.strictEqual(updateDecision({ active: null, version: '2.2.0', named: false }).install, true);
  assert.match(updateDecision({ active: '2.2.0', version: '2.2.0', named: false }).message, /already active/);
});

test('a changed live platform_paths/ is never run by the CLI; its own copy is used and the change is named', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('pathsdrift', 'v210');
  const live = path.join(tool, 'platform_core', 'tools', 'platform_paths', 'paths.js');
  fs.appendFileSync(live, '\nprocess.stdout.write("LIVE PATHS RAN\n");\n');
  const r = run(BIN, ['doctor', '--target', host]);
  assert.doesNotMatch(r.stdout + r.stderr, /LIVE PATHS RAN/);
  assert.match(r.stderr, /platform_core\/tools\/platform_paths\/paths\.js differs from the installed release/);
});

test('an operation lock left by a killed process is cleared by doctor --repair on every platform; a live one never', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('stalelock', 'v210');
  store.add(tool, rel().v211); // something for prune to remove, so it needs the lock
  const opl = require('../../platform_paths/operationLock');
  // A process takes the lock as `maintenance` (as prune or a store addition does) and dies holding it.
  const child = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(require.resolve('../../platform_paths/operationLock'))}).acquire(${JSON.stringify(tool)}, { kind: 'maintenance', label: 'killed prune' }); process.exit(0);`], { encoding: 'utf8', windowsHide: true });
  assert.strictEqual(child.status, 0, child.stderr);
  assert.strictEqual(opl.inspect(tool).state, 'held');
  assert.strictEqual(run(BIN, ['prune', '--keep', '0', '--yes', '--target', host]).status, 1, 'blocked while the stale lock is there');
  const r = ok(run(BIN, ['doctor', '--repair', '--target', host]));
  assert.strictEqual(opl.inspect(tool).state, 'free', r.stdout);
  const live = opl.acquire(tool, { kind: 'maintenance', label: 'live holder' });
  try {
    run(BIN, ['doctor', '--repair', '--target', host]);
    assert.strictEqual(opl.inspect(tool).holder.label, 'live holder', 'a live holder is never taken over');
  } finally { live.release(); }
});

test('internal options cannot be given on the command line; rollback --to takes only stored version names', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host } = installed('internal', 'v210');
  for (const args of [['update', '--__kind', 'rollback'], ['init', '--__stored', 'legacy-x/../../x']]) {
    const r = run(BIN, [...args, '--target', host, ...Y]);
    assert.strictEqual(r.status, 1, args.join(' '));
    assert.match(r.stderr, /Unknown option --__/);
  }
  const r = run(BIN, ['rollback', '--to', '../../outside', '--target', host, ...Y]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /Not a stored version name/);
});

test('a cancelled install removes the release it added; prune never removes a legacy snapshot', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const host = path.join(work, 'cancelled');
  fs.mkdirSync(host);
  fs.writeFileSync(path.join(host, 'package.json'), '{"name":"host","version":"1.0.0"}\n');
  const r = run(BIN, ['init', '--target', host, '--no-mcp', '--git-mode', 'off', '--from', rel().v210]);
  assert.strictEqual(r.status, 1, 'non-interactive without --yes is refused');
  assert.ok(!fs.existsSync(path.join(host, 'agentic-testing-tool', '.versions', '2.1.0')), 'the added release was removed again');

  const { host: h2, tool } = installed('keeplegacy', 'v210');
  fs.cpSync(path.join(tool, '.versions', '2.1.0'), path.join(tool, '.versions', 'legacy-20260101'), { recursive: true });
  const p = JSON.parse(ok(run(BIN, ['prune', '--keep', '0', '--dry-run', '--json', '--target', h2])).stdout);
  assert.ok(p.protected.includes('legacy-20260101'), JSON.stringify(p));
  assert.ok(!p.remove.includes('legacy-20260101'));
});

test('doctor --repair records an activation whose history entry was lost in a crash', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('reconcile', 'v210');
  const st = path.join(tool, '.version-state.json');
  const s = JSON.parse(fs.readFileSync(st, 'utf8'));
  s.history = [{ kind: 'activate', from: null, to: '2.0.0', txid: null, at: '2026-11-01T00:00:00.000Z' }];
  fs.writeFileSync(st, `${JSON.stringify(s, null, 2)}\n`);
  const r = ok(run(BIN, ['doctor', '--repair', '--target', host]));
  assert.match(r.stdout, /the active 2\.1\.0 was not recorded.*previous is 2\.0\.0/);
  const after = JSON.parse(fs.readFileSync(st, 'utf8'));
  assert.deepStrictEqual([after.previous, after.history.at(-1).kind, after.history.at(-1).to], ['2.0.0', 'reconcile', '2.1.0']);
  assert.doesNotMatch(ok(run(BIN, ['doctor', '--repair', '--target', host])).stdout, /was not recorded/, 'idempotent');
});

test('doctor --repair fixes disagreeing markers: one release in both folders → named; mixed folders → unverified, update works again', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('markersfix', 'v210');
  store.add(tool, rel().v211);
  const mk = (d) => path.join(tool, d, markers.MARKER);
  // A marker edited by hand: both folders still hold exactly 2.1.0.
  fs.writeFileSync(mk('workflows_and_pipelines'), markers.markerText({ version: '2.1.1', txid: 'tx-x' }));
  assert.strictEqual(markers.active(tool).state, 'inconsistent');
  let r = ok(run(BIN, ['doctor', '--repair', '--target', host]));
  assert.match(r.stdout, /both live folders hold release 2\.1\.0, so both markers now name it/);
  assert.strictEqual(markers.active(tool).version, '2.1.0');
  assert.ok(markers.active(tool).payloadSha256, 'a verified release again');
  // A partial restore: workflows_and_pipelines now holds 2.1.1's files.
  const wf = path.join(tool, 'workflows_and_pipelines');
  const saved = fs.readFileSync(mk('workflows_and_pipelines'));
  fs.rmSync(wf, { recursive: true, force: true });
  fs.cpSync(path.join(tool, '.versions', '2.1.1', 'package', 'workflows_and_pipelines'), wf, { recursive: true });
  // A copy made by hand from the store keeps the read-only attribute (W2a); the person restoring clears it.
  const writable = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) writable(p); else fs.chmodSync(p, 0o644); } };
  writable(wf);
  fs.writeFileSync(path.join(wf, 'pipeline', 'pipeline.md'), `${fs.readFileSync(path.join(wf, 'pipeline', 'pipeline.md'), 'utf8')}\nchanged\n`);
  fs.writeFileSync(mk('workflows_and_pipelines'), markers.markerText({ version: '2.1.1', txid: 'tx-y' }));
  assert.ok(saved.length);
  r = ok(run(BIN, ['doctor', '--repair', '--target', host]));
  assert.match(r.stdout, /Both markers now say 2\.1\.0 \(not a verified release\)/);
  const a = markers.active(tool);
  assert.deepStrictEqual([a.state, a.version, a.payloadSha256], ['ok', '2.1.0', null]);
  assert.match(ok(run(BIN, ['version', '--target', host])).stdout, /not a verified release/);
});

test('options a command does not take, extra arguments and a --from of another version are refused before anything changes', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('strictargs', 'v210');
  store.add(tool, rel().v211);
  const before = tree(tool);
  for (const [args, re] of [
    [['rollback', '--to', '2.1.1', '--dryrun', ...Y], /rollback does not take --dryrun/],
    [['prune', '2.1.1', '--yes'], /prune does not take 2\.1\.1 \(prune takes no version name/],
    [['uninstall', '--dry-run'], /uninstall does not take --dry-run/],
    [['list', '--json', '--bogus'], /list does not take --bogus/],
    [['update', '2.2.0', '--from', rel().v211, ...Y], /that tarball is release 2\.1\.1, not 2\.2\.0/],
    [['update', '2.1.1', '2.2.0', ...Y], /update does not take 2.2.0/],
  ]) {
    const r = run(BIN, [...args, '--target', host]);
    assert.strictEqual(r.status, 1, args.join(' '));
    assert.match(r.stderr, re, args.join(' '));
  }
  assert.deepStrictEqual(tree(tool), before, 'nothing changed');
});

test('a refused update (no maintenance window) stores nothing; a clone upgrade never silently replaces a release install', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('refusedupd', 'v210');
  const before = tree(tool);
  let r = run(BIN, ['update', '--from', rel().v211, '--yes', '--target', host]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, WIN ? /QUIESCENCE_REQUIRED/ : /refused here/);
  assert.deepStrictEqual(tree(tool), before, 'no release added, no snapshot, nothing changed');
  r = run(BIN, ['upgrade', ...Y, '--target', host]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /runs release 2\.1\.0[\s\S]*--replace-with-clone/);
  assert.deepStrictEqual(tree(tool), before);
});

test('a lost pin returns to the newest manager that was activated here, not to the repairing one', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('pinback', 'v210');
  store.add(tool, rel().v220);
  store.add(tool, rel().v211);
  const st = path.join(tool, '.version-state.json');
  const s = JSON.parse(fs.readFileSync(st, 'utf8'));
  // History: 2.2.0 was activated here (then rolled back to 2.1.0); 2.1.1 is stored but never activated.
  s.history.push({ kind: 'update', from: '2.1.0', to: '2.2.0', txid: null, at: '2026-11-02T00:00:00.000Z' }, { kind: 'rollback', from: '2.2.0', to: '2.1.0', txid: null, at: '2026-11-03T00:00:00.000Z' });
  fs.writeFileSync(st, `${JSON.stringify(s, null, 2)}\n`);
  fs.rmSync(mgr.pinPath(tool));
  const r = ok(run(path.join(tool, '.versions', '2.1.0', 'package', 'bin', 'agentic-testing.js'), ['doctor', '--repair', '--target', tool]));
  assert.match(r.stdout, /re-pinned 2\.2\.0/);
  assert.strictEqual(mgr.readPin(tool).pin.version, '2.2.0');
});

test('doctor warns about a damaged stored version and an edited launcher instead of a plain OK', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('doctorwarn', 'v210');
  // Stored files are read-only (W2a): a deliberate edit clears the attribute first, as a person would.
  fs.chmodSync(path.join(tool, '.versions', '2.1.0', 'package', 'README.md'), 0o644);
  fs.appendFileSync(path.join(tool, '.versions', '2.1.0', 'package', 'README.md'), '\nedited\n');
  fs.appendFileSync(path.join(tool, 'agentic-testing.js'), '\n// edited\n');
  const r = ok(run(BIN, ['doctor', '--target', host]));
  assert.match(r.stdout, /WARNING: the stored 2\.1\.0 (\([^)]*\) )?fails verification/); // W2b names the role: (active, version manager)
  assert.match(r.stdout, /WARNING: the launcher agentic-testing\.js differs from the generated one/);
  assert.match(r.stdout, /Installation OK\. 2 version-management warning\(s\) above/);
});
