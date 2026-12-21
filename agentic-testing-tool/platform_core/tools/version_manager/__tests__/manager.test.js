// Phase 5c — pinned manager: release checks R1–R6, adoption order and rules, and the launcher stub
// against real files (pin missing / malformed / unknown format / pinned package damaged / contract
// negotiation). The launcher must write nothing in every case.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const mgr = require('../manager');
const launcher = require('../launcher');
const store = require('../store');
const { findNpmCli } = require('../extract');
const { makeRelease } = require('./releaseFixture');

const skip = !findNpmCli() && 'npm not found beside Node';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const C = JSON.parse(JSON.stringify(mgr.CONTRACT));

function manifest(version, manager = C, requires = { node: '>=22.0.0', manager: '>=2.1.0' }) {
  return { version, requires, manager };
}

test('activation checks the running manager: its own canActivate always, requires.manager when it runs from the store', () => {
  const { managerProblems } = require('../activate');
  const root = path.join(os.tmpdir(), 'atp-none');
  assert.deepStrictEqual(managerProblems(root, manifest('2.2.0'), '2.2.0', { self: null }), []);
  assert.match(managerProblems(root, manifest('4.0.0'), '4.0.0', { self: null })[0], /cannot activate 4\.0\.0 \(it covers >=2\.0\.0 <4\.0\.0\)/);
  assert.match(managerProblems(root, manifest('4.0.0-rc.1'), '4.0.0-rc.1', { self: null })[0], /cannot activate 4\.0\.0-rc\.1/, 'the next MAJOR\'s pre-release is outside canActivate');
  const needs3 = manifest('3.1.0', C, { node: '>=22.0.0', manager: '>=3.0.0' });
  assert.deepStrictEqual(managerProblems(root, needs3, '3.1.0', { self: null }), [], 'a clone is bounded by canActivate alone');
  assert.match(managerProblems(root, needs3, '3.1.0', { self: '2.2.0' })[0], /needs version manager >=3\.0\.0; the running manager is 2\.2\.0\. Run the release's own CLI/);
  assert.deepStrictEqual(managerProblems(root, needs3, '3.1.0', { self: '3.0.0' }), []);
});

test('R0–R6: the current contract passes; each rule has a failing case', () => {
  assert.deepStrictEqual(mgr.releaseChecks(manifest('2.1.0'), []), []);
  assert.deepStrictEqual(mgr.releaseChecks({ version: '2.0.0', requires: {} }, []), [], '2.0.0 declares no manager');
  const bad = (label, m, history, why) => {
    const p = mgr.releaseChecks(m, history || []);
    assert.ok(p.some((x) => why.test(x)), `${label}: ${p.join(' | ')}`);
  };
  bad('R0 2.0.0 with manager', manifest('2.0.0'), [], /R0: 2\.0\.0 is below 2\.1\.0/);
  bad('R0 missing', { version: '2.1.0', requires: {} }, [], /R0: .*manager block missing/);
  bad('R1', manifest('2.1.0', { ...C, launcher: { ...C.launcher, speaks: [2], contract: 2, readsPins: [1] }, acceptsLaunchers: [0, 1, 2] }), [], /R1/);
  bad('R2', manifest('2.2.0', { ...C, launcher: { ...C.launcher, readsPins: [2] }, pinWrites: 2 }), [{ version: '2.1.0', manager: C }], /R2: launcher\.readsPins lacks pin format 1/);
  bad('R3 no 0', manifest('2.1.0', { ...C, acceptsLaunchers: [1] }), [], /R3: acceptsLaunchers must contain 0/);
  bad('R3 own', manifest('2.1.0', { ...C, acceptsLaunchers: [0] }), [], /R3: acceptsLaunchers lacks launcher contract 1/);
  bad('R4 backwards', manifest('2.3.0', { ...C, pinWrites: 1, launcher: { ...C.launcher, readsPins: [1, 2] } }), [{ version: '2.2.0', manager: { ...C, pinWrites: 2 } }], /R4: pinWrites 1 is below/);
  bad('R5 own', manifest('2.1.0', { ...C, stateFormat: { reads: [1], writes: 2 } }), [], /R5: stateFormat\.reads must contain stateFormat\.writes/);
  bad('R5 prev', manifest('3.0.0', { ...C, stateFormat: { reads: [2], writes: 2 } }), [{ version: '2.1.0', manager: C }], /R5: .*previous release's writes \(1\)/);
  bad('R5 major', manifest('2.2.0', { ...C, stateFormat: { reads: [1, 2], writes: 2 } }), [{ version: '2.1.0', manager: C }], /R5: a new stateFormat\.writes needs a new MAJOR/);
  bad('R6 requires', manifest('2.1.0', C, { node: '>=22.0.0', manager: '>=2.2.0' }), [], /R6: requires\.manager/);
  bad('R6 canActivate', manifest('2.1.0', { ...C, canActivate: '>=2.1.0 <3.0.0' }), [], /R6: canActivate .* must contain 2\.1\.0 and 2\.0\.0/);
  assert.deepStrictEqual(mgr.releaseChecks(manifest('3.0.0', { ...C, stateFormat: { reads: [1, 2], writes: 2 }, canActivate: '>=2.0.0 <5.0.0' }), [{ version: '2.1.0', manager: C }]), [], 'a MAJOR may raise writes when it still reads 1');
});

/** An installation folder whose store holds the given releases (with or without a manager). */
function installation(t, versions) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-mgr-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const tool = path.join(root, 'host', 'agentic-testing-tool');
  fs.mkdirSync(tool, { recursive: true });
  for (const [v, extra] of versions) {
    const r = makeRelease(path.join(root, `dl-${v}`), v, {
      manifestExtra: extra === undefined ? { manager: C, requires: { node: '>=22.0.0', manager: '>=2.1.0' } } : extra,
      files: { 'bin/agentic-testing.js': `#!/usr/bin/env node\nconsole.log(JSON.stringify({ v: ${JSON.stringify(v)}, args: process.argv.slice(2), launcher: process.env.AGENTIC_TESTING_LAUNCHER || null, tool: process.env.AGENTIC_TESTING_TOOL_ROOT }));\n` },
    });
    store.add(tool, r.tarball);
  }
  return { root, tool };
}
const runLauncher = (tool, args = []) => spawnSync(process.execPath, [path.join(tool, launcher.FILE), ...args], { encoding: 'utf8' });
function tree(dir) {
  const out = {};
  const walk = (d, r) => { for (const n of fs.readdirSync(d).sort()) { const a = path.join(d, n); const rr = r ? `${r}/${n}` : n; let st; try { st = fs.lstatSync(a); } catch (err) { if (err.code === 'ENOENT') continue; throw err; } /* a file another program created and removed meanwhile (seen: an uppercase MANAGER.JSON.tmp) is not one the launcher wrote */ out[rr] = st.isDirectory() ? 'dir' : `${sha(fs.readFileSync(a))}:${st.mtimeMs}`; if (st.isDirectory()) walk(a, rr); } };
  walk(dir, '');
  return out;
}

test('adoption writes the launcher before the pin; the pin only moves forward; a release without a manager is refused', { skip }, (t) => {
  const { tool } = installation(t, [['2.1.0'], ['2.2.0'], ['2.0.5', null]]);
  assert.strictEqual(mgr.readPin(tool).state, 'none');
  let a = mgr.adopt(tool, '2.1.0', { now: new Date('2026-12-01T00:00:00Z') });
  assert.ok(a.adopted);
  const lt = fs.statSync(path.join(tool, launcher.FILE)).mtimeMs;
  const pt = fs.statSync(mgr.pinPath(tool)).mtimeMs;
  assert.ok(lt <= pt, 'launcher written no later than the pin');
  assert.strictEqual(mgr.readPin(tool).pin.payloadSha256, sha(fs.readFileSync(path.join(tool, '.versions', '2.1.0', 'package', 'PAYLOAD-MANIFEST.json'))));
  assert.strictEqual(mgr.adopt(tool, '2.2.0').pin.version, '2.2.0');
  a = mgr.adopt(tool, '2.1.0');
  assert.deepStrictEqual([a.adopted, mgr.readPin(tool).pin.version], [false, '2.2.0'], 'rule 1/2: a rollback never moves the pin');
  assert.throws(() => mgr.adopt(tool, '2.0.5'), (e) => e.code === 'NO_MANAGER');
  fs.writeFileSync(`${mgr.pinPath(tool)}.tmp-dead`, 'partial');
  mgr.adopt(tool, '2.1.0', { force: true, reason: 'doctor --repair' });
  assert.ok(!fs.existsSync(`${mgr.pinPath(tool)}.tmp-dead`), 'M7: a leftover temp file is removed by the next write');
  assert.deepStrictEqual(mgr.candidates(tool), ['2.2.0', '2.1.0']);
});

test('launcher runs the pinned manager with the original arguments and contract 1; it writes nothing', { skip }, (t) => {
  const { tool } = installation(t, [['2.1.0'], ['2.2.0']]);
  mgr.adopt(tool, '2.2.0');
  const before = tree(tool);
  const r = runLauncher(tool, ['doctor', '--x', 'a b']);
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepStrictEqual([out.v, out.args, out.launcher, out.tool], ['2.2.0', ['doctor', '--x', 'a b'], '1', tool]);
  assert.deepStrictEqual(tree(tool), before, 'launcher wrote nothing');
});

test('launcher stops, lists verified candidates and writes nothing: pin missing (S5), malformed, unknown format, damaged package', { skip }, (t) => {
  const { tool } = installation(t, [['2.1.0'], ['2.2.0']]);
  mgr.adopt(tool, '2.2.0');
  const pin = mgr.pinPath(tool);
  const good = fs.readFileSync(pin, 'utf8');
  const cases = [
    ['pin missing', () => fs.rmSync(pin), /pin missing/],
    ['pin malformed', () => fs.writeFileSync(pin, '{oops'), /pin malformed/],
    ['pin format 2 (M12)', () => fs.writeFileSync(pin, JSON.stringify({ ...JSON.parse(good), pinFormat: 2 })), /pin format 2 unknown to launcher 1/],
    ['pinned version not stored', () => fs.writeFileSync(pin, JSON.stringify({ ...JSON.parse(good), version: '9.9.9' })), /pinned manager 9\.9\.9 failed verification \(9\.9\.9 is not in the store\)/],
    ['pinned package hand-edited (E6/M8)', () => { const x = path.join(tool, '.versions', '2.2.0', 'package', 'platform_core', 'tools', 'x.js'); fs.chmodSync(x, 0o644); fs.appendFileSync(x, '//'); /* read-only (W2a): cleared first */ }, /pinned manager 2\.2\.0 failed verification \(2\.2\.0: platform_core\/tools\/x\.js was changed\)/],
  ];
  for (const [label, damage, why] of cases) {
    fs.writeFileSync(pin, good);
    damage();
    const before = tree(tool);
    const r = runLauncher(tool, ['update']);
    assert.strictEqual(r.status, 1, label);
    assert.match(r.stderr, why, label);
    assert.match(r.stderr, /Verified stored version managers: 2\.1\.0|2\.2\.0, 2\.1\.0/, `${label}: lists candidates`);
    assert.match(r.stderr, /doctor --repair --target/, label);
    assert.deepStrictEqual(tree(tool), before, `${label}: nothing written`);
    if (label.startsWith('pinned package')) fs.writeFileSync(path.join(tool, '.versions', '2.2.0', 'package', 'platform_core', 'tools', 'x.js'), 'module.exports = "2.2.0";\n');
  }
});

test('launcher: a manager that accepts only direct starts is run without a launcher contract', { skip }, (t) => {
  const { tool } = installation(t, [['2.1.0', { manager: { ...C, acceptsLaunchers: [0] }, requires: { node: '>=22.0.0', manager: '>=2.1.0' } }]]);
  mgr.adopt(tool, '2.1.0');
  const r = runLauncher(tool);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(JSON.parse(r.stdout).launcher, null);
});
