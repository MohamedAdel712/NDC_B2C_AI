// Fix B — CI ephemeral identity verification answers ONE question (is this the expected project?). It never grants
// authorization: Self-Healing still needs its batch approval, and the add-only gate still refuses existing files.
// Runs in an isolated temporary Tool Root; the live identity is never read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const F = require('./healFixture');
const sharedId = require('../../platform_paths/automationSharedIdentity');
const evidence = require('../../platform_paths/automationEvidence');

const LIFECYCLE = path.resolve(__dirname, '..', '..', 'automation_lifecycle', 'cli.js');

/** A CI checkout: the shared identity (with a real build manifest) is present, no machine-local adoption. */
function ciWorkspace() {
  const ws = F.workspace();
  const auto = path.join(ws.root, '_automation_root');
  fs.writeFileSync(path.join(auto, 'pom.xml'), '<project><groupId>com.acme</groupId><artifactId>login-suite</artifactId></project>\n');
  const dataRoot = ws.isolation.dataRoot;
  // Re-establish the temporary identity now that the project has its manifest (temporary data root only).
  fs.rmSync(sharedId.sharedPath(dataRoot));
  fs.rmSync(sharedId.localDir(dataRoot), { recursive: true });
  const now = new Date('2026-11-15T10:00:00.000Z');
  const rec = sharedId.establish({ dataRoot, rootPath: auto, configuredAs: null, evidence: evidence.collectEvidence(auto, { toolRoot: ws.isolation.toolRoot, now }), now });
  fs.rmSync(sharedId.localDir(dataRoot), { recursive: true }); // CI has no machine-local state
  return { ws, auto, id: rec.shared.automationRootId, dataRoot };
}

test('CI ephemeral verification does not bypass the Self-Healing approval gate', () => {
  const { ws, id, dataRoot } = ciWorkspace();
  try {
    process.env.AGENTIC_TESTING_AUTOMATION_ROOT_ID = id;
    const run = F.failedAutomationRun(ws);
    F.startHealing(ws, run);
    F.confirmAutomation(ws, run);
    assert.equal(F.propose(ws, run, F.LOCATOR_FIX, 'ok').code, 0, 'the root resolves (ephemerally verified)');
    F.applyOnDisk(ws, F.LOCATOR_FIX);
    const apply = F.H(ws, run, 'apply', '--test', 'TC-LOGIN-001', '--attempt', '1', '--by', 'QA Lead');
    assert.notEqual(apply.code, 0);
    assert.match(apply.text, /APPROVAL_REQUIRED/, 'the batch approval is still required');
    assert.doesNotMatch(apply.text, /AUTOMATION_ROOT_/);
    assert.equal(fs.existsSync(sharedId.localDir(dataRoot)), false, 'ephemeral verification wrote no local state');
  } finally {
    delete process.env.AGENTIC_TESTING_AUTOMATION_ROOT_ID;
    F.cleanup(ws);
  }
});

test('CI ephemeral verification does not bypass the add-only gate; without the expected id the root is not adopted', () => {
  const { ws, auto, id } = ciWorkspace();
  try {
    fs.mkdirSync(path.join(auto, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(auto, 'pages', 'Existing.ts'), 'x\n');
    const run = (env) => spawnSync(process.execPath, [LIFECYCLE, 'check-write', '--paths', 'pages/Existing.ts,pages/New.ts'], { encoding: 'utf8', env: { ...process.env, ...env } });
    const withId = run({ AGENTIC_TESTING_AUTOMATION_ROOT_ID: id });
    assert.equal(withId.status, 1);
    // Ephemeral verification passes the root gate, but authorizes nothing: a write still needs an approved
    // Placement Plan, and the add-only checks still refuse an existing file.
    assert.match(withId.stderr, /PLACEMENT_PLAN_REQUIRED/);
    assert.doesNotMatch(withId.stderr, /AUTOMATION_ROOT_/);
    const verdict = require('../../automation_lifecycle/automationWrite').planAddOnlyWrites(auto, ['pages/Existing.ts', 'pages/New.ts']);
    assert.deepEqual(verdict.allowed, ['pages/New.ts']);
    assert.match(verdict.refused[0].reason, /already exists/, 'an existing file is still never overwritten');
    const withoutId = run({ AGENTIC_TESTING_AUTOMATION_ROOT_ID: '' });
    assert.equal(withoutId.status, 1);
    assert.match(withoutId.stderr, /AUTOMATION_ROOT_NOT_ADOPTED/);
  } finally { F.cleanup(ws); }
});
