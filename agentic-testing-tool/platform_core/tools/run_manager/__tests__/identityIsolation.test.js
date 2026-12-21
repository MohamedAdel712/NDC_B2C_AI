// Phase 1 stabilization — test fixtures with a temporary Automation Root are judged against a temporary identity
// state, never the live project's platform_core_data/automation_root.json (which they must neither read nor change).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { isolateAutomationIdentity, LIVE_TOOL_ROOT, within } = require('./isolatedIdentity');
const paths = require('../../platform_paths/paths');
const identity = require('../../platform_paths/automationIdentity');
const F = require('./healFixture');

const CODES = identity.CODES;
const LIVE_RECORD = identity.recordPath(path.join(LIVE_TOOL_ROOT, 'platform_core_data'));
const NOW = new Date('2026-11-15T10:00:00.000Z');

const hashOf = (file) => (fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null);
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const project = (dir) => { fs.mkdirSync(path.join(dir, 'src'), { recursive: true }); fs.writeFileSync(path.join(dir, 'src', 'A.java'), 'class A {}\n'); return dir; };
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code || e.name; } return null; };
const resolveFresh = () => paths.resolveRoots({ startDir: LIVE_TOOL_ROOT, fresh: true });

/** Records every path the code under test touches through fs.readFileSync / fs.existsSync. */
function spyFs(fn) {
  const touched = [];
  const read = fs.readFileSync; const exists = fs.existsSync;
  fs.readFileSync = function spyRead(p, ...a) { touched.push(String(p)); return read.call(fs, p, ...a); };
  fs.existsSync = function spyExists(p) { touched.push(String(p)); return exists.call(fs, p); };
  try { return { result: fn(), touched }; } finally { fs.readFileSync = read; fs.existsSync = exists; }
}
const sameFile = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

test('isolation: a temporary Automation Root resolves against its own Tool Root and empty identity state', () => {
  const base = tmp('iso-');
  const iso = isolateAutomationIdentity({ base, automationRoot: project(path.join(base, '_automation_root')) });
  try {
    const roots = resolveFresh();
    assert.ok(within(base, roots.toolRoot), 'the Tool Root is the disposable one');
    assert.ok(within(base, roots.dataRoot), 'the data root is the disposable one');
    assert.ok(!within(LIVE_TOOL_ROOT, roots.dataRoot), 'never the live data root');
    assert.equal(roots.automation.status, 'verified', 'established in the temporary data root, like init');
    assert.equal(paths.requireAutomationRoot({ roots }).root, roots.automation.root);
  } finally { iso.restore(); fs.rmSync(base, { recursive: true, force: true }); }
});

test('isolation: resolving and gating a temporary root never reads the live identity record', () => {
  const base = tmp('iso-');
  const iso = isolateAutomationIdentity({ base, automationRoot: project(path.join(base, '_automation_root')) });
  try {
    const { touched } = spyFs(() => paths.requireAutomationRoot({ fresh: true, startDir: LIVE_TOOL_ROOT }));
    assert.ok(touched.length > 0, 'the spy saw the resolution');
    assert.ok(!touched.some((p) => sameFile(p, LIVE_RECORD)), 'the live automation_root.json is never touched');
  } finally { iso.restore(); fs.rmSync(base, { recursive: true, force: true }); }
});

test('isolation: the outcome is the same whether a recorded identity exists elsewhere or not', () => {
  // A decoy "live" installation with a recorded identity for a DIFFERENT project stands in for the live record.
  const decoyBase = tmp('iso-decoy-');
  const decoy = isolateAutomationIdentity({ base: decoyBase, automationRoot: project(path.join(decoyBase, 'other')) });
  identity.createIdentity({ dataRoot: decoy.dataRoot, rootPath: path.join(decoyBase, 'other'), configuredAs: 'x', now: NOW });
  decoy.restore();
  const statuses = [];
  for (const withDecoy of [true, false]) {
    if (!withDecoy) fs.rmSync(decoyBase, { recursive: true, force: true });
    const base = tmp('iso-');
    const iso = isolateAutomationIdentity({ base, automationRoot: project(path.join(base, '_automation_root')) });
    try {
      const roots = resolveFresh();
      statuses.push(roots.automation.status);
      assert.equal(codeOf(() => paths.requireAutomationRoot({ roots })), null);
    } finally { iso.restore(); fs.rmSync(base, { recursive: true, force: true }); }
  }
  assert.deepEqual(statuses, ['verified', 'verified']);
  // ...and the same holds for the live record, whichever state it is in: it is simply never consulted (see above).
});

test('production behavior is unchanged: a root different from the recorded identity is still refused', () => {
  const base = tmp('iso-');
  const a = project(path.join(base, 'project-a'));
  const b = project(path.join(base, 'project-b'));
  const iso = isolateAutomationIdentity({ base, automationRoot: a });
  try {
    identity.createIdentity({ dataRoot: iso.dataRoot, rootPath: a, configuredAs: 'project-a', now: NOW });
    assert.equal(resolveFresh().automation.status, 'verified');
    process.env.AGENTIC_TESTING_AUTOMATION_ROOT = b;
    const roots = resolveFresh();
    assert.equal(roots.automation.status, 'relocation-pending');
    assert.equal(codeOf(() => paths.requireAutomationRoot({ roots })), CODES.RELOCATION_UNCONFIRMED);
  } finally { iso.restore(); fs.rmSync(base, { recursive: true, force: true }); }
});

test('production behavior is unchanged: WITHOUT isolation, a temporary root is judged against the live identity', () => {
  // Read-only on the live project. This is exactly the failure mode the fixtures were exposed to.
  const base = tmp('iso-');
  const prior = process.env.AGENTIC_TESTING_AUTOMATION_ROOT;
  try {
    process.env.AGENTIC_TESTING_AUTOMATION_ROOT = project(path.join(base, 'elsewhere'));
    const roots = paths.resolveRoots({ startDir: LIVE_TOOL_ROOT, fresh: true, env: { AGENTIC_TESTING_AUTOMATION_ROOT: process.env.AGENTIC_TESTING_AUTOMATION_ROOT } });
    if (fs.existsSync(LIVE_RECORD)) {
      assert.equal(roots.automation.status, 'relocation-pending', 'a recorded live identity rejects an unrelated root');
      assert.equal(codeOf(() => paths.requireAutomationRoot({ roots })), CODES.RELOCATION_UNCONFIRMED);
    } else {
      assert.equal(roots.automation.status, 'unrecorded');
    }
  } finally {
    if (prior === undefined) delete process.env.AGENTIC_TESTING_AUTOMATION_ROOT; else process.env.AGENTIC_TESTING_AUTOMATION_ROOT = prior;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('fixtures cannot modify the live identity record: a full Self-Healing fixture pass leaves it byte-identical', () => {
  const before = hashOf(LIVE_RECORD);
  const ws = F.workspace();
  try {
    const run = F.failedAutomationRun(ws);
    F.startHealing(ws, run);
    F.confirmAutomation(ws, run);
    assert.equal(F.propose(ws, run, F.LOCATOR_FIX, 'ok').code, 0);
    assert.ok(within(ws.root, ws.isolation.dataRoot));
  } finally { F.cleanup(ws); }
  assert.equal(hashOf(LIVE_RECORD), before, 'live automation_root.json unchanged (or still absent)');
});

test('the isolation helper refuses a base inside the live Tool Root and restores the environment exactly', () => {
  assert.throws(() => isolateAutomationIdentity({ base: path.join(LIVE_TOOL_ROOT, 'platform_core_data', 'x'), automationRoot: os.tmpdir() }), /inside the live Tool Root/);
  const keys = ['AGENTIC_TESTING_TOOL_ROOT', 'AGENTIC_TESTING_AUTOMATION_ROOT', 'AGENTIC_TESTING_DATA_ROOT', 'AGENTIC_TESTING_CONFIG'];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const base = tmp('iso-');
  const iso = isolateAutomationIdentity({ base, automationRoot: path.join(base, '_automation_root') });
  iso.restore();
  fs.rmSync(base, { recursive: true, force: true });
  assert.deepEqual(Object.fromEntries(keys.map((k) => [k, process.env[k]])), before);
});
