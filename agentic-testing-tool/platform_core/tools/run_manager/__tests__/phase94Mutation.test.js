// Phase 9.4 — controlled mutation boundaries: adversarial tests. Disposable data roots, projects and git
// repositories only; no real target/reference project, baseline or Platform Knowledge folder is touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const { isolateAutomationIdentity } = require('./isolatedIdentity');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync, execFileSync } = require('child_process');

const rs = require('../runState');
const tw = require('../targetWrites');
const fm = require('../fileMutation');
const kp = require('../knowledgePromotion');
const { assertLivePreflight } = require('../executionPreflight');
const { createRun } = require('../createRun');
const { FIXTURE_POLICY } = require('./approvalFixture');
const auth = require('../../execution_safety/authorizations');
const automationState = require('../../module_manager/automationState');
const moduleRegistry = require('../../module_manager/moduleRegistry');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const TOOLS = path.join(REPO, 'platform_core', 'tools');
const TW = path.join(TOOLS, 'target_write', 'cli.js');
const T0 = new Date('2026-10-10T15:00:00Z');
let minute = 0;
const tick = () => new Date(T0.getTime() + (minute += 1) * 60000);
const expectCode = (fn, code) => assert.throws(fn, (err) => err.code === code, `expected ${code}`);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const rm = (...d) => d.forEach((x) => fs.rmSync(x, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const w = (abs, text) => { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, text); return abs; };
const cli = (script, args) => { const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: REPO }); return { code: r.status, out: r.stdout, err: r.stderr, text: `${r.stdout}\n${r.stderr}` }; };
const ENV = FIXTURE_POLICY.environment;

/** A data root with the fixture policy, one run scoped to module login with target scope `tests`, a target project. */
function targetWorkspace({ legacyManifest = false } = {}) {
  const dataRoot = tmp('p94-'); const runsDir = path.join(dataRoot, 'runs'); fs.mkdirSync(runsDir);
  w(path.join(dataRoot, 'knowledge_base', 'execution_safety_policy.json'), JSON.stringify(FIXTURE_POLICY));
  const { folderName } = createRun(runsDir, { scope: 'Module', target: 'Login', now: T0, scopePaths: ['tests'], extraRunJson: { modules: ['login'] } });
  const target = tmp('p94-target-');
  w(path.join(target, 'tests', 'existing.spec.ts'), 'existing\n');
  w(path.join(target, 'src', 'app.ts'), 'app\n');
  if (legacyManifest) w(path.join(target, '.baseline_ownership.json'), JSON.stringify({ schemaVersion: 1, modules: {}, shared: [] }));
  execFileSync('git', ['init', '-q'], { cwd: target }); // a registered target root is a git work tree (R-09)
  const src = (rel, text) => { w(path.join(runsDir, folderName, rel), text); return rel; };
  const root = tw.registerRoot(dataRoot, { kind: 'target', rootPath: target, approvedBy: 'QA Lead', reason: 'disposable test project', now: tick() });
  return { dataRoot, runsDir, folderName, target, src, root };
}
const authorize = (ws, action, ownership) => auth.saveAuthorizations({ dataRoot: ws.dataRoot, runFolder: ws.folderName, authorizations: [auth.createAuthorization({ runId: ws.folderName, action, ownership, environment: ENV, module: 'login', approvedAt: tick().toISOString(), approvedBy: 'Security Lead', policy: FIXTURE_POLICY })] });
const plan = (ws, changes, o = {}) => tw.planTargetWrite(ws.runsDir, ws.folderName, { rootId: ws.root.id, changes, environment: ENV, now: tick(), ...o });
const meta = (ws) => JSON.parse(fs.readFileSync(rs.runJsonPath(ws.runsDir, ws.folderName), 'utf8'));
const tree = (dir) => { const out = {}; (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isSymbolicLink()) continue; if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8'); } }(dir)); return out; };

// ---------------------------------------------------------------------------------------------
// Target / Reference Project writes
// ---------------------------------------------------------------------------------------------

test('target roots: registered by a named human only, never the platform, its data root, or a missing folder', () => {
  const ws = targetWorkspace();
  try {
    expectCode(() => tw.registerRoot(ws.dataRoot, { kind: 'target', rootPath: ws.target, approvedBy: 'Claude', reason: 'r', now: tick() }), 'INVALID_APPROVER');
    expectCode(() => tw.registerRoot(ws.dataRoot, { kind: 'target', rootPath: REPO, approvedBy: 'QA Lead', reason: 'r', now: tick() }), 'OUTSIDE_ROOT');
    expectCode(() => tw.registerRoot(ws.dataRoot, { kind: 'target', rootPath: ws.dataRoot, approvedBy: 'QA Lead', reason: 'r', now: tick() }), 'OUTSIDE_ROOT');
    expectCode(() => tw.registerRoot(ws.dataRoot, { kind: 'target', rootPath: path.join(ws.target, 'nope'), approvedBy: 'QA Lead', reason: 'r', now: tick() }), 'MISSING_ARTIFACT');
    expectCode(() => tw.registerRoot(ws.dataRoot, { kind: 'production', rootPath: ws.target, approvedBy: 'QA Lead', reason: 'r', now: tick() }), 'INVALID_ARGUMENT');
    expectCode(() => tw.planTargetWrite(ws.runsDir, ws.folderName, { rootId: 'TP-99', changes: [], environment: ENV, now: tick() }), 'UNKNOWN_ROOT');
  } finally { rm(ws.dataRoot, ws.target); }
});

test('target plan: traversal, absolute, .git, junction escape, out-of-scope, missing environment and a Forbidden delete are refused — recorded, nothing written', () => {
  const ws = targetWorkspace();
  const outside = tmp('p94-outside-');
  try {
    fs.symlinkSync(outside, path.join(ws.target, 'tests', 'linked'), 'junction');
    const s = ws.src('out/new.spec.ts', 'new\n');
    const before = tree(ws.target);
    const cases = [
      [[{ op: 'create', path: '../escape.ts', source: s }], /"\.\." segment/],
      [[{ op: 'create', path: path.join(ws.target, 'tests', 'abs.ts'), source: s }], /must be relative/],
      [[{ op: 'create', path: 'tests/.git/hooks/pre-commit', source: s }], /inside \.git/],
      [[{ op: 'create', path: 'tests/linked/evil.ts', source: s }], /symbolic link or junction/],
      [[{ op: 'update', path: 'src/app.ts', source: s }], /outside the run's target scope/],
      [[{ op: 'create', path: 'tests/a.ts', source: '../../../etc/passwd' }], /inside this run's folder/],
      [[{ op: 'delete', path: 'tests/existing.spec.ts' }], /DELETE on Shared .* is Forbidden/],
      [[{ op: 'update', path: 'tests/existing.spec.ts', source: s }], /needs a run authorization|Approval Required/],
    ];
    for (const [changes, re] of cases) {
      assert.throws(() => plan(ws, changes), (e) => e.code === 'PLAN_REFUSED' && re.test(e.message), String(re));
    }
    assert.throws(() => plan(ws, [{ op: 'create', path: 'tests/n.ts', source: s }], { environment: undefined }), /never defaulted/);
    assert.deepEqual(tree(ws.target), before, 'nothing written to the target');
    assert.deepEqual(fs.readdirSync(outside), []);
    const m = meta(ws);
    assert.ok(m.targetWritePlans.length >= cases.length && m.targetWritePlans.every((p) => p.status === 'refused'), 'refusals are recorded');
    assert.match(fs.readFileSync(path.join(ws.runsDir, ws.folderName, 'metadata', 'TargetWriteLedger.md'), 'utf8'), /plan-refused/);
  } finally { rm(ws.dataRoot, ws.target, outside); }
});

test('target classification fails closed: a legacy ownership manifest blocks every plan — it is never interpreted, never ignored', () => {
  const ws = targetWorkspace({ legacyManifest: true });
  try {
    const s = ws.src('out/x.ts', 'x\n');
    for (const change of [{ op: 'create', path: 'tests/login/new.spec.ts', source: s }]) {
      assert.throws(() => plan(ws, [change]), (e) => e.code === 'PLAN_REFUSED' && /retired baseline model[^]*ownership cannot be determined/.test(e.message));
    }
    assert.ok(meta(ws).targetWritePlans.every((p) => p.status === 'refused'), 'the refusal is recorded');
    assert.equal(fs.existsSync(path.join(ws.target, 'tests', 'login', 'new.spec.ts')), false, 'nothing written');
  } finally { rm(ws.dataRoot, ws.target); }
});

test('target classification fails closed: an unresolvable Automation Root refuses the plan instead of guessing', () => {
  const ws = targetWorkspace();
  const prior = process.env.AGENTIC_TESTING_AUTOMATION_ROOT;
  try {
    process.env.AGENTIC_TESTING_AUTOMATION_ROOT = REPO; // contains the tool itself — invalid by configuration
    const s = ws.src('out/x.ts', 'x\n');
    assert.throws(() => plan(ws, [{ op: 'create', path: 'tests/new.spec.ts', source: s }]), (e) => e.code === 'PLAN_REFUSED' && /Automation Root cannot be resolved[^]*undetermined/.test(e.message));
  } finally {
    if (prior === undefined) delete process.env.AGENTIC_TESTING_AUTOMATION_ROOT; else process.env.AGENTIC_TESTING_AUTOMATION_ROOT = prior;
    rm(ws.dataRoot, ws.target);
  }
});

test('target writes inside the Automation Root are add-only: a new file is planned; replacing or deleting an existing one is refused even with authorization', () => {
  const ws = targetWorkspace();
  // The registered project IS the Automation Root here; it is judged against a TEMPORARY identity state.
  const iso = isolateAutomationIdentity({ base: ws.dataRoot, automationRoot: ws.target });
  try {
    authorize(ws, 'UPDATE', 'Shared');
    const s = ws.src('out/x.ts', 'x\n');
    // A new automation file needs an approved Automation Placement Plan of this run ...
    assert.throws(() => plan(ws, [{ op: 'create', path: 'tests/brand-new.spec.ts', source: s }]), (e) => e.code === 'PLAN_REFUSED' && /approved Automation Placement Plan/.test(e.message));
    // ... and is planned once one lists it.
    const pl = require('../../automation_lifecycle/placement');
    const gate = pl.placementRoot({ intent: 'write' });
    const project = require('../../platform_paths/projectConfig').readProjectConfig({ automation: { framework: { id: 'playwright', language: 'typescript' } } }, {});
    const approved = pl.approvePlacementPlan(pl.buildPlacementPlan({ root: gate.root, rootId: gate.rootId, project, module: 'login', assets: ['test:BrandNew'] }), 'QA Lead');
    assert.deepEqual(approved.files.map((f) => f.path), ['tests/brand-new.spec.ts']);
    w(path.join(ws.runsDir, ws.folderName, 'metadata', 'AutomationPlacementPlan.json'), JSON.stringify(approved));
    assert.equal(plan(ws, [{ op: 'create', path: 'tests/brand-new.spec.ts', source: s }]).status, 'planned');
    assert.throws(() => plan(ws, [{ op: 'create', path: 'tests/not-in-plan.spec.ts', source: s }]), (e) => e.code === 'PLAN_REFUSED' && /not a new file in the approved/.test(e.message));
    assert.throws(() => plan(ws, [{ op: 'update', path: 'tests/existing.spec.ts', source: s }]), (e) => e.code === 'PLAN_REFUSED' && /inside the Automation Root[^]*Stage 5H/.test(e.message));
    assert.throws(() => plan(ws, [{ op: 'delete', path: 'tests/existing.spec.ts' }]), (e) => e.code === 'PLAN_REFUSED' && /inside the Automation Root/.test(e.message));
    assert.equal(fs.readFileSync(path.join(ws.target, 'tests', 'existing.spec.ts'), 'utf8'), 'existing\n');
  } finally {
    iso.restore();
    rm(ws.dataRoot, ws.target);
  }
});

test('target writes outside the Automation Root (an ordinary target project) keep working: an authorized update is planned', () => {
  const ws = targetWorkspace();
  try {
    authorize(ws, 'UPDATE', 'Shared');
    const s = ws.src('out/x.ts', 'x\n');
    assert.equal(plan(ws, [{ op: 'update', path: 'tests/existing.spec.ts', source: s }]).status, 'planned');
  } finally { rm(ws.dataRoot, ws.target); }
});

// --- Regression: the Automation Root gate must not disable independent Target Project writes -------------------
// Every case runs against a disposable Tool Root (isolatedIdentity.js), never this repository's configuration.

/** A disposable Tool Root with NO Automation Root configured (no config value, no environment override). */
function noAutomationRoot({ withIdentityRecord = false } = {}) {
  const base = tmp('p94-noroot-');
  const iso = isolateAutomationIdentity({ base, automationRoot: path.join(base, 'recorded-automation'), establish: withIdentityRecord });
  delete process.env.AGENTIC_TESTING_AUTOMATION_ROOT;
  require('../../platform_paths/paths').clearCache();
  return { base, restore() { iso.restore(); require('../../platform_paths/paths').clearCache(); rm(base); } };
}

test('no Automation Root configured: an independent Target Project write keeps working under its own gates', () => {
  const ws = targetWorkspace();
  const env = noAutomationRoot();
  try {
    assert.equal(require('../../platform_paths/paths').resolveRoots().automation.status, 'unconfigured');
    const s = ws.src('out/x.ts', 'x\n');
    // Its own gates still decide: an update of a shared file needs a named authorization first ...
    assert.throws(() => plan(ws, [{ op: 'update', path: 'tests/existing.spec.ts', source: s }]), (e) => e.code === 'PLAN_REFUSED' && /Approval Required|authorization/.test(e.message) && !/Automation Root/.test(e.message));
    // ... scope and containment still apply ...
    assert.throws(() => plan(ws, [{ op: 'create', path: 'src/new.ts', source: s }]), (e) => e.code === 'PLAN_REFUSED' && /outside the run's target scope/.test(e.message));
    assert.throws(() => plan(ws, [{ op: 'create', path: '../escape.ts', source: s }]), (e) => e.code === 'PLAN_REFUSED');
    // ... and an in-scope write is planned, approved by a person and applied.
    authorize(ws, 'UPDATE', 'Shared');
    assert.equal(plan(ws, [{ op: 'update', path: 'tests/existing.spec.ts', source: s }]).status, 'planned');
    const p = plan(ws, [{ op: 'create', path: 'tests/new.spec.ts', source: ws.src('out/new.spec.ts', 'new\n') }]);
    assert.equal(p.status, 'planned');
    tw.approveTargetWrite(ws.runsDir, ws.folderName, { planId: p.id, fingerprint: p.fingerprint, approvedBy: 'QA Lead', now: tick() });
    tw.applyTargetWrite(ws.runsDir, ws.folderName, { planId: p.id, now: tick() });
    assert.equal(fs.readFileSync(path.join(ws.target, 'tests', 'new.spec.ts'), 'utf8'), 'new\n');
  } finally { env.restore(); rm(ws.dataRoot, ws.target); }
});

test('no Automation Root configured but an identity record remains: ambiguous, so the plan is refused (fail closed)', () => {
  const ws = targetWorkspace();
  const env = noAutomationRoot({ withIdentityRecord: true });
  try {
    const s = ws.src('out/x.ts', 'x\n');
    assert.throws(() => plan(ws, [{ op: 'create', path: 'tests/new.spec.ts', source: s }]), (e) => e.code === 'PLAN_REFUSED' && /still records an Automation Root identity[^]*ambiguous/.test(e.message));
    assert.equal(fs.existsSync(path.join(ws.target, 'tests', 'new.spec.ts')), false, 'nothing written');
  } finally { env.restore(); rm(ws.dataRoot, ws.target); }
});

test('a configured Automation Root that cannot be verified still refuses every target plan (fail closed)', () => {
  const ws = targetWorkspace();
  const base = tmp('p94-gone-');
  const iso = isolateAutomationIdentity({ base, automationRoot: path.join(base, 'automation') });
  try {
    process.env.AGENTIC_TESTING_AUTOMATION_ROOT = path.join(base, 'moved-elsewhere'); // not the recorded location
    require('../../platform_paths/paths').clearCache();
    const s = ws.src('out/x.ts', 'x\n');
    assert.throws(() => plan(ws, [{ op: 'create', path: 'tests/new.spec.ts', source: s }]), (e) => e.code === 'PLAN_REFUSED' && /Automation Root cannot be resolved[^]*undetermined/.test(e.message));
  } finally { iso.restore(); require('../../platform_paths/paths').clearCache(); rm(base, ws.dataRoot, ws.target); }
});

test('a Target Project that overlaps the Automation Root: paths outside it are ordinary target writes, paths inside it follow the automation rules', () => {
  const ws = targetWorkspace();
  const base = tmp('p94-overlap-');
  const automationRoot = path.join(ws.target, 'tests', 'auto'); // nested inside the registered Target Project
  w(path.join(automationRoot, 'kept.spec.ts'), 'kept\n');
  const iso = isolateAutomationIdentity({ base, automationRoot });
  try {
    require('../../platform_paths/paths').clearCache();
    authorize(ws, 'UPDATE', 'Shared');
    const s = ws.src('out/x.ts', 'x\n');
    assert.equal(plan(ws, [{ op: 'update', path: 'tests/existing.spec.ts', source: s }]).status, 'planned', 'outside the Automation Root');
    assert.throws(() => plan(ws, [{ op: 'create', path: 'tests/auto/new.spec.ts', source: s }]), (e) => e.code === 'PLAN_REFUSED' && /approved Automation Placement Plan/.test(e.message));
    assert.throws(() => plan(ws, [{ op: 'update', path: 'tests/auto/kept.spec.ts', source: s }]), (e) => e.code === 'PLAN_REFUSED' && /inside the Automation Root[^]*Stage 5H/.test(e.message));
    assert.throws(() => plan(ws, [{ op: 'update', path: 'tests/auto/../auto/kept.spec.ts', source: s }]), (e) => e.code === 'PLAN_REFUSED', 'a normalized path is still inside');
    assert.equal(fs.readFileSync(path.join(automationRoot, 'kept.spec.ts'), 'utf8'), 'kept\n');
    assert.equal(fs.existsSync(path.join(automationRoot, 'new.spec.ts')), false);
  } finally { iso.restore(); require('../../platform_paths/paths').clearCache(); rm(base, ws.dataRoot, ws.target); }
});

test('target apply: only an approved plan, approved by a person, for exactly the reviewed fingerprint — once', () => {
  const ws = targetWorkspace();
  try {
    const p = plan(ws, [{ op: 'create', path: 'tests/new.spec.ts', source: ws.src('out/new.spec.ts', 'new\n') }]);
    expectCode(() => tw.applyTargetWrite(ws.runsDir, ws.folderName, { planId: p.id, now: tick() }), 'APPROVAL_REQUIRED');
    expectCode(() => tw.approveTargetWrite(ws.runsDir, ws.folderName, { planId: p.id, approvedBy: 'agent', now: tick() }), 'INVALID_APPROVER');
    expectCode(() => tw.approveTargetWrite(ws.runsDir, ws.folderName, { planId: p.id, approvedBy: 'QA Lead', fingerprint: 'f'.repeat(64), now: tick() }), 'FINGERPRINT_MISMATCH');
    tw.approveTargetWrite(ws.runsDir, ws.folderName, { planId: p.id, approvedBy: 'QA Lead', fingerprint: p.fingerprint, now: tick() });
    const r = tw.applyTargetWrite(ws.runsDir, ws.folderName, { planId: p.id, now: tick() });
    assert.equal(r.applied.length, 1);
    assert.equal(fs.readFileSync(path.join(ws.target, 'tests', 'new.spec.ts'), 'utf8'), 'new\n');
    expectCode(() => tw.applyTargetWrite(ws.runsDir, ws.folderName, { planId: p.id, now: tick() }), 'APPROVAL_REQUIRED');
    const events = meta(ws).targetWriteLedger.filter((e) => e.plan === p.id).map((e) => e.event);
    assert.deepEqual(events, ['planned', 'approved', 'applying', 'applied']);
  } finally { rm(ws.dataRoot, ws.target); }
});

test('target apply: a stale approval is refused — the target or the source changed after approval — and nothing is written', () => {
  const ws = targetWorkspace();
  try {
    authorize(ws, 'UPDATE', 'Shared');
    const s = ws.src('out/existing.spec.ts', 'changed\n');
    const p1 = plan(ws, [{ op: 'update', path: 'tests/existing.spec.ts', source: s }]);
    tw.approveTargetWrite(ws.runsDir, ws.folderName, { planId: p1.id, approvedBy: 'QA Lead', now: tick() });
    fs.writeFileSync(path.join(ws.target, 'tests', 'existing.spec.ts'), 'someone else\n');
    expectCode(() => tw.applyTargetWrite(ws.runsDir, ws.folderName, { planId: p1.id, now: tick() }), 'STALE_PLAN');
    assert.equal(fs.readFileSync(path.join(ws.target, 'tests', 'existing.spec.ts'), 'utf8'), 'someone else\n');
    const p2 = plan(ws, [{ op: 'update', path: 'tests/existing.spec.ts', source: s }]);
    tw.approveTargetWrite(ws.runsDir, ws.folderName, { planId: p2.id, approvedBy: 'QA Lead', now: tick() });
    fs.writeFileSync(path.join(ws.runsDir, ws.folderName, s), 'swapped after approval\n');
    expectCode(() => tw.applyTargetWrite(ws.runsDir, ws.folderName, { planId: p2.id, now: tick() }), 'STALE_PLAN');
    assert.equal(fs.readFileSync(path.join(ws.target, 'tests', 'existing.spec.ts'), 'utf8'), 'someone else\n');
    assert.deepEqual(meta(ws).targetWritePlans.map((p) => p.status), ['stale', 'stale']);
  } finally { rm(ws.dataRoot, ws.target); }
});

test('target apply: a failure part-way rolls every touched file back; a killed apply is refused until recovered, then restored', async () => {
  const ws = targetWorkspace();
  try {
    authorize(ws, 'UPDATE', 'Shared');
    const changes = [{ op: 'update', path: 'tests/existing.spec.ts', source: ws.src('out/1.ts', 'one\n') }, { op: 'create', path: 'tests/second.ts', source: ws.src('out/2.ts', 'two\n') }];
    const before = tree(ws.target);
    const p = plan(ws, changes);
    tw.approveTargetWrite(ws.runsDir, ws.folderName, { planId: p.id, approvedBy: 'QA Lead', now: tick() });
    fm._setTestHooks({ afterFile: (i) => { if (i === 0) throw new Error('disk full (simulated)'); } });
    try { expectCode(() => tw.applyTargetWrite(ws.runsDir, ws.folderName, { planId: p.id, now: tick() }), 'ROLLED_BACK'); } finally { fm._setTestHooks({}); }
    assert.deepEqual(tree(ws.target), before, 'rolled back');
    assert.equal(meta(ws).targetWritePlans.find((x) => x.id === p.id).status, 'rolled-back');
    // A process killed after the first file: the journal stays in-progress.
    const p2 = plan(ws, changes);
    tw.approveTargetWrite(ws.runsDir, ws.folderName, { planId: p2.id, approvedBy: 'QA Lead', now: tick() });
    const child = `const fm=require(${JSON.stringify(path.join(TOOLS, 'run_manager', 'fileMutation.js'))});fm._setTestHooks({afterFile:(i)=>{if(i===0)process.exit(9)}});
require(${JSON.stringify(path.join(TOOLS, 'run_manager', 'targetWrites.js'))}).applyTargetWrite(process.argv[1],process.argv[2],{planId:process.argv[3],now:new Date()});`;
    const code = await new Promise((res) => spawn(process.execPath, ['-e', child, ws.runsDir, ws.folderName, p2.id], { env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' } }).on('close', res));
    assert.equal(code, 9);
    assert.equal(fs.readFileSync(path.join(ws.target, 'tests', 'existing.spec.ts'), 'utf8'), 'one\n', 'the first file was written before the kill');
    expectCode(() => tw.applyTargetWrite(ws.runsDir, ws.folderName, { planId: p2.id, now: tick() }), 'INTERRUPTED');
    const p3 = plan(ws, [{ op: 'create', path: 'tests/third.ts', source: ws.src('out/3.ts', '3\n') }]);
    tw.approveTargetWrite(ws.runsDir, ws.folderName, { planId: p3.id, approvedBy: 'QA Lead', now: tick() });
    expectCode(() => tw.applyTargetWrite(ws.runsDir, ws.folderName, { planId: p3.id, now: tick() }), 'INTERRUPTED');
    expectCode(() => tw.recoverTargetWrite(ws.runsDir, ws.folderName, { planId: p2.id, by: 'bot', now: tick() }), 'INVALID_APPROVER');
    assert.equal(tw.recoverTargetWrite(ws.runsDir, ws.folderName, { planId: p2.id, by: 'QA Lead', now: tick() }).recovered, true);
    assert.deepEqual(tree(ws.target), before, 'restored to the approved "before" state');
    assert.ok(meta(ws).targetWriteLedger.some((e) => e.plan === p2.id && e.event === 'recovered'));
  } finally { fm._setTestHooks({}); rm(ws.dataRoot, ws.target); }
});

test('target apply: two processes applying the same approved plan — exactly one writes', async () => {
  const ws = targetWorkspace();
  try {
    const p = plan(ws, [{ op: 'create', path: 'tests/race.ts', source: ws.src('out/race.ts', 'race\n') }]);
    tw.approveTargetWrite(ws.runsDir, ws.folderName, { planId: p.id, approvedBy: 'QA Lead', now: tick() });
    const outs = await Promise.all([0, 1, 2].map(() => new Promise((res) => {
      const c = spawn(process.execPath, [TW, 'apply', '--run', ws.folderName, '--plan', p.id, '--runs-dir', ws.runsDir], { cwd: REPO });
      c.on('close', res);
    })));
    assert.equal(outs.filter((c) => c === 0).length, 1, `exit codes ${outs}`);
    assert.equal(meta(ws).targetWriteLedger.filter((e) => e.event === 'applied').length, 1);
  } finally { rm(ws.dataRoot, ws.target); }
});

test('target CLI: the documented flow works end to end, and a refused plan exits 1 with its reasons', () => {
  const ws = targetWorkspace();
  try {
    const ch = w(path.join(ws.dataRoot, 'changes.json'), JSON.stringify([{ op: 'create', path: 'tests/cli.ts', source: ws.src('out/cli.ts', 'cli\n') }]));
    const bad = w(path.join(ws.dataRoot, 'bad.json'), JSON.stringify([{ op: 'create', path: '../x.ts', source: 'out/cli.ts' }]));
    const r0 = cli(TW, ['plan', '--run', ws.folderName, '--root', ws.root.id, '--changes', bad, '--environment', ENV, '--runs-dir', ws.runsDir]);
    assert.equal(r0.code, 1); assert.match(r0.err, /PLAN_REFUSED/);
    const r1 = cli(TW, ['plan', '--run', ws.folderName, '--root', ws.root.id, '--changes', ch, '--environment', ENV, '--runs-dir', ws.runsDir]);
    assert.equal(r1.code, 0, r1.text);
    const id = r1.out.match(/Plan (TWP-\d+)/)[1];
    assert.equal(cli(TW, ['apply', '--run', ws.folderName, '--plan', id, '--runs-dir', ws.runsDir]).code, 1);
    assert.equal(cli(TW, ['approve', '--run', ws.folderName, '--plan', id, '--approved-by', 'QA Lead', '--runs-dir', ws.runsDir]).code, 0);
    assert.equal(cli(TW, ['apply', '--run', ws.folderName, '--plan', id, '--runs-dir', ws.runsDir]).code, 0);
    assert.ok(fs.existsSync(path.join(ws.target, 'tests', 'cli.ts')));
    assert.equal(cli(TW, ['plan', '--run', '../../x', '--root', ws.root.id, '--changes', ch, '--environment', ENV, '--runs-dir', ws.runsDir]).code, 1);
  } finally { rm(ws.dataRoot, ws.target); }
});

// ---------------------------------------------------------------------------------------------
// Platform Knowledge promotion
// ---------------------------------------------------------------------------------------------

function knowledgeWorkspace(content, { result = 'fixed', withSha = true } = {}) {
  const dataRoot = tmp('p94-kp-'); const runsDir = path.join(dataRoot, 'runs'); fs.mkdirSync(runsDir);
  const platformDir = tmp('p94-platform-');
  // A disposable Platform Knowledge folder is used only once a named human registers it (R-03).
  tw.registerRoot(dataRoot, { kind: 'platform-knowledge', rootPath: platformDir, approvedBy: 'Platform Owner', reason: 'disposable test knowledge folder', now: tick() });
  const { folderName } = createRun(runsDir, { scope: 'Module', target: 'Login', now: T0, extraRunJson: { modules: ['login'] } });
  const file = 'knowledge/patterns/repair/REPAIR-001.md';
  w(path.join(dataRoot, file), content);
  // A run.json 5H record as heal promote leaves it (fixture: a validated attempt and its promotion).
  const m = JSON.parse(fs.readFileSync(rs.runJsonPath(runsDir, folderName), 'utf8'));
  m.stages['5H'] = { ...(m.stages['5H'] || {}), repairOperations: [{ id: 'RO-1', attempts: { 'TC-LOGIN-001': [{ n: 1, strategy: 'replace locator', result, status: result === 'fixed' ? 'validated' : 'rejected', patch: { sha256: 'p'.repeat(64) }, validation: { rerun: `runs/${folderName}/execution/ExecutionResults.rerun-1.md`, by: 'QA Lead' } }] }, promotions: [{ id: 'REPAIR-001', file, ...(withSha ? { sha256: sha(content) } : {}), testCaseId: 'TC-LOGIN-001', attempt: 1, by: 'QA Lead' }] }] };
  fs.writeFileSync(rs.runJsonPath(runsDir, folderName), JSON.stringify(m, null, 2));
  return { dataRoot, runsDir, folderName, platformDir, file };
}
const GOOD = '# REPAIR-001 — Wait for the banner before asserting\n\nA locator raced the render; wait for the element to be attached.\n';

test('knowledge: only a validated, unmodified, secret-free project entry is proposed; review by a person; apply writes a new file once; verify catches edits and unapproved files', () => {
  const k = knowledgeWorkspace(GOOD);
  try {
    const prop = (o = {}) => kp.proposePromotion({ runsDir: k.runsDir, folderName: k.folderName, entryId: 'REPAIR-001', platformDir: k.platformDir, by: 'QA Lead', now: tick(), ...o });
    expectCode(() => prop({ entryId: 'REPAIR-999' }), 'UNKNOWN_SOURCE');
    const e = prop();
    expectCode(() => kp.applyPromotion({ id: e.id, runsDir: k.runsDir, platformDir: k.platformDir, now: tick() }), 'APPROVAL_REQUIRED');
    expectCode(() => kp.reviewPromotion({ runsDir: k.runsDir, id: e.id, decision: 'approve', by: 'ChatGPT', reason: 'r', platformDir: k.platformDir, now: tick() }), 'INVALID_APPROVER');
    kp.reviewPromotion({ runsDir: k.runsDir, id: e.id, decision: 'approve', by: 'Platform Owner', reason: 'framework-level timing pattern', fingerprint: e.fingerprint, platformDir: k.platformDir, now: tick() });
    const a = kp.applyPromotion({ id: e.id, runsDir: k.runsDir, platformDir: k.platformDir, now: tick() });
    const written = fs.readFileSync(path.join(k.platformDir, a.target), 'utf8');
    assert.match(written, /approved by Platform Owner/);
    assert.ok(written.endsWith(GOOD));
    expectCode(() => kp.applyPromotion({ id: e.id, runsDir: k.runsDir, platformDir: k.platformDir, now: tick() }), 'APPROVAL_REQUIRED');
    assert.equal(kp.verifyKnowledge({ platformDir: k.platformDir }).ok, true);
    fs.appendFileSync(path.join(k.platformDir, a.target), 'edited by hand\n');
    w(path.join(k.platformDir, kp.GOVERNED, 'REPAIR-777.md'), 'unapproved\n');
    const v = kp.verifyKnowledge({ platformDir: k.platformDir });
    assert.equal(v.ok, false);
    assert.ok(v.issues.some((i) => /modified after it was approved/.test(i)) && v.issues.some((i) => /REPAIR-777.*not in the promotion ledger/.test(i)));
    const r = cli(path.join(TOOLS, 'knowledge_promotion', 'cli.js'), ['verify', '--platform-dir', k.platformDir]);
    assert.equal(r.code, 2);
  } finally { rm(k.dataRoot, k.platformDir); }
});

test('knowledge: an unverified repair, a missing fingerprint, an edited source and secret-shaped content are refused; a source edited after approval is not applied', () => {
  const cases = [
    [knowledgeWorkspace(GOOD, { result: 'remaining' }), 'UNVERIFIED_KNOWLEDGE'],
    [knowledgeWorkspace(GOOD, { withSha: false }), 'NO_FINGERPRINT'],
    [knowledgeWorkspace(`${GOOD}\nLogin with password: Hunter2xyz! and token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlMTIzNDU2\n`), 'SECRET_FOUND'],
  ];
  try {
    for (const [k, code] of cases) expectCode(() => kp.proposePromotion({ runsDir: k.runsDir, folderName: k.folderName, entryId: 'REPAIR-001', platformDir: k.platformDir, by: 'QA Lead', now: tick() }), code);
    const k = knowledgeWorkspace(GOOD);
    cases.push([k]);
    fs.appendFileSync(path.join(k.dataRoot, k.file), 'tampered\n');
    expectCode(() => kp.proposePromotion({ runsDir: k.runsDir, folderName: k.folderName, entryId: 'REPAIR-001', platformDir: k.platformDir, by: 'QA Lead', now: tick() }), 'SOURCE_MODIFIED');
    fs.writeFileSync(path.join(k.dataRoot, k.file), GOOD);
    const e = kp.proposePromotion({ runsDir: k.runsDir, folderName: k.folderName, entryId: 'REPAIR-001', platformDir: k.platformDir, by: 'QA Lead', now: tick() });
    kp.reviewPromotion({ runsDir: k.runsDir, id: e.id, decision: 'approve', by: 'Platform Owner', reason: 'r', platformDir: k.platformDir, now: tick() });
    fs.appendFileSync(path.join(k.dataRoot, k.file), 'after approval\n');
    expectCode(() => kp.applyPromotion({ id: e.id, runsDir: k.runsDir, platformDir: k.platformDir, now: tick() }), 'SOURCE_MODIFIED');
    assert.ok(!fs.existsSync(path.join(k.platformDir, kp.GOVERNED)) || fs.readdirSync(path.join(k.platformDir, kp.GOVERNED)).length === 0, 'nothing written');
  } finally { for (const [k] of cases) rm(k.dataRoot, k.platformDir); }
});

// ---------------------------------------------------------------------------------------------
// Execution boundaries, registry concurrency, other public writers
// ---------------------------------------------------------------------------------------------

test('live browser activity: a launch needs the stage\'s confirmed browser preflight in the same mode; Stages 2 and 4A can record one; nothing is read first', async () => {
  const ws = targetWorkspace();
  try {
    const bd = require('../../browser_driver/driver');
    const pn = require('../../browser_provider/providers/playwright_node/driver');
    for (const launch of [bd.launchAuthenticated, pn.launchAuthenticated]) {
      await assert.rejects(() => launch({ headless: true, credentialsPath: path.join(os.tmpdir(), 'nope.json') }), (e) => e.code === 'PREFLIGHT_REQUIRED');
      await assert.rejects(() => launch({ headless: true, preflight: { runsDir: ws.runsDir, run: ws.folderName, stage: '2' } }), (e) => e.code === 'PREFLIGHT_REQUIRED');
    }
    expectCode(() => rs.recordSafetyPreflight(ws.runsDir, ws.folderName, { stageId: '1', environment: ENV, targetUrl: 'https://qa.example.test', executionType: 'browser', executionMode: 'Headless', operations: [{ action: 'READ', ownership: 'DedicatedTestData' }], confirmedBy: 'QA Lead', now: tick() }), 'PREFLIGHT_REFUSED');
    const ids = {};
    for (const stageId of ['2', '4A']) {
      rs.recordSafetyPreflight(ws.runsDir, ws.folderName, { stageId, environment: ENV, targetUrl: 'https://qa.example.test', executionType: 'browser', executionMode: 'Headless', operations: [{ action: 'READ', ownership: 'DedicatedTestData' }], confirmedBy: 'QA Lead', now: tick() });
      const id = meta(ws).safetyPreflights.filter((p) => p.stageId === stageId).pop().id;
      ids[stageId] = id;
      // R-01 (Phase 9.5): the exact preflight, for a stage that is actually running.
      assert.throws(() => assertLivePreflight({ runsDir: ws.runsDir, run: ws.folderName, stage: stageId, id, headless: true }), (e) => e.code === 'STAGE_NOT_RUNNING');
      rs._setTestHooks({ skipEntryGate: true });
      try { rs.startStage(ws.runsDir, ws.folderName, { stageId, invocationPath: 'Direct', now: tick() }); } finally { rs._setTestHooks({}); }
      assert.equal(assertLivePreflight({ runsDir: ws.runsDir, run: ws.folderName, stage: stageId, id, headless: true }).stageId, stageId);
      assert.throws(() => assertLivePreflight({ runsDir: ws.runsDir, run: ws.folderName, stage: stageId, id, headless: false }), (e) => e.code === 'MODE_MISMATCH');
      assert.throws(() => assertLivePreflight({ runsDir: ws.runsDir, run: ws.folderName, stage: stageId, id: 'SP-999', headless: true }), (e) => e.code === 'PREFLIGHT_REQUIRED');
    }
    await assert.rejects(() => bd.launchAuthenticated({ headless: false, preflight: { runsDir: ws.runsDir, run: ws.folderName, stage: '2', id: ids['2'] } }), (e) => e.code === 'MODE_MISMATCH');
    const cliProvider = require('../../browser_provider/providers/playwright_cli');
    assert.throws(() => cliProvider.runSuite({ suiteDir: os.tmpdir(), mode: 'headed' }), (e) => e.code === 'PREFLIGHT_REQUIRED');
    assert.throws(() => cliProvider.runSuite({ suiteDir: os.tmpdir(), mode: 'headed', preflight: { runsDir: ws.runsDir, run: ws.folderName, stage: '4A', id: ids['4A'] } }), (e) => e.code === 'MODE_MISMATCH');
  } finally { rm(ws.dataRoot, ws.target); }
});

test('registry concurrency: ten processes proposing modules at once — no proposal is lost', async () => {
  const root = tmp('p94-reg-');
  try {
    const modulesDir = path.join(root, 'modules');
    const child = `require(${JSON.stringify(path.join(TOOLS, 'module_manager', 'moduleRegistry.js'))}).proposeModules(process.argv[1],[{name:'Module '+process.argv[2]}],{now:new Date()});`;
    const codes = await Promise.all(Array.from({ length: 10 }, (_, i) => new Promise((res) => spawn(process.execPath, ['-e', child, modulesDir, String.fromCharCode(65 + i)]).on('close', res))));
    assert.deepEqual(codes, Array(10).fill(0));
    const reg = moduleRegistry.readRegistry(modulesDir);
    assert.equal(reg.modules.length, 10, `registered: ${reg.modules.map((m) => m.slug).join(', ')}`);
    assert.deepEqual(fs.readdirSync(root).filter((n) => /lock/.test(n)), []);
  } finally { rm(root); }
});

test('other public writers fail closed: report build never clobbers a non-report file; rename-runs needs a person', () => {
  const root = tmp('p94-misc-');
  try {
    const victim = w(path.join(root, 'project', 'src', 'keep.ts'), 'keep\n');
    fs.mkdirSync(path.join(root, 'runs'), { recursive: true }); fs.mkdirSync(path.join(root, 'knowledge_base'), { recursive: true });
    const model = w(path.join(root, 'r.report.json'), JSON.stringify({ title: 'R', testCases: { categories: [{ key: 'k', cases: [{ title: 'A', status: 'PASS' }] }] } }));
    const RB = path.join(TOOLS, 'report_builder', 'cli.js');
    assert.equal(cli(RB, ['build', '--model', model, '--out', victim, '--data-root', root]).code, 1, 'not an .html file');
    const page = w(path.join(root, 'project', 'index.html'), '<html>hand-written</html>');
    assert.equal(cli(RB, ['build', '--model', model, '--out', page, '--data-root', root]).code, 1, 'not generated by report_builder');
    assert.equal(fs.readFileSync(page, 'utf8'), '<html>hand-written</html>');
    assert.equal(cli(RB, ['build', '--model', model, '--data-root', root]).code, 0);
    assert.equal(cli(RB, ['build', '--model', model, '--data-root', root]).code, 0, 'its own report is rebuilt');
    const { applyRunRenames } = require('../renameRuns');
    assert.throws(() => applyRunRenames(path.join(root, 'runs'), { renames: [], errors: [], unowned: [] }, { now: tick(), approvedBy: 'automation', reason: 'r' }), /placeholder|not a person|AI agent|not a name/);
  } finally { rm(root); }
});
