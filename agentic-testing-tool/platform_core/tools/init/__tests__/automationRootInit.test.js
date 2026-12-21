// Phase 1 — onboarding: install/upgrade never pick, change or drop the Automation Root.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { buildPlan, renderPlan, InitError } = require('../plan');
const { installPlatform } = require('../index');
const { resolveRoots, requireAutomationRoot } = require('../../platform_paths/paths');
const identity = require('../../platform_paths/automationIdentity');
const sharedIdentity = require('../../platform_paths/automationSharedIdentity');

const PACKAGE_ROOT = path.join(__dirname, '..', '..', '..', '..');
const NOW = new Date('2026-11-15T10:00:00.000Z');

function makeWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'init-ar-'));
  const target = path.join(root, 'app');
  fs.mkdirSync(path.join(target, 'src'), { recursive: true });
  fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name: 'app' }));
  const project = path.join(root, 'automation-project');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'A.java'), 'class A {}\n');
  fs.writeFileSync(path.join(project, 'pom.xml'), '<project/>\n');
  return {
    root, target, project,
    tool: path.join(target, 'agentic-testing-tool'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

const snap = (dir) => {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8'); } };
  walk(dir);
  return out;
};
// Re-installs replace an installation: the Phase 4 transaction needs the quiescence attestation (see plan.test.js).
const base = (w, extra = {}) => ({ packageRoot: PACKAGE_ROOT, targetRoot: w.target, now: NOW, cwd: w.root, testPlatform: true, attestQuiescent: true, ...extra });
const readConfig = (w) => JSON.parse(fs.readFileSync(path.join(w.tool, 'platform.config.json'), 'utf8'));
const resolveInstalled = (w) => resolveRoots({ startDir: w.tool, env: {}, fresh: true, manager: { protocol: 2 } });

test('no flags: the Automation Root stays UNCONFIGURED — install never picks a folder', () => {
  const w = makeWorkspace();
  try {
    const plan = buildPlan(base(w));
    assert.equal(plan.automationProject.state, 'unconfigured');
    assert.equal(plan.config.automation, undefined, 'no automation block is invented');
    assert.ok(plan.notes.some((n) => /NOT configured/.test(n) && /AUTOMATION_ROOT_NOT_CONFIGURED/.test(n)));
    assert.ok(!plan.operations.some((o) => o.op === 'record-automation-identity'));
    assert.match(renderPlan(plan), /Automation root: \(not configured/);
    assert.ok(!JSON.stringify(plan).includes('Core-Automation-Code'));
  } finally { w.cleanup(); }
});

test('an unconfigured install is usable for everything except automation operations', () => {
  const w = makeWorkspace();
  try {
    installPlatform(base(w));
    const roots = resolveInstalled(w);
    assert.equal(roots.automation.status, 'unconfigured');
    assert.equal(roots.automationProjectRoot, null);
    assert.ok(fs.existsSync(roots.dataRoot), 'the data root and the rest of the install are fully there');
    assert.throws(() => requireAutomationRoot({ roots }), (e) => e.code === 'AUTOMATION_ROOT_NOT_CONFIGURED');
    assert.equal(fs.existsSync(identity.recordPath(roots.dataRoot)), false);
  } finally { w.cleanup(); }
});

test('--automation-root: validated at plan time, recorded at apply, nothing written inside the project', () => {
  const w = makeWorkspace();
  try {
    const before = snap(w.project);
    const plan = buildPlan(base(w, { automationProject: { mode: 'existing', path: w.project } }));
    assert.equal(plan.automationProject.state, 'configured');
    assert.equal(plan.automationProject.createDir, false);
    assert.ok(plan.operations.some((o) => o.op === 'record-automation-identity'));
    assert.equal(fs.existsSync(path.join(w.tool, 'platform.config.json')), false, 'planning writes nothing');

    installPlatform(base(w, { automationProject: { mode: 'existing', path: w.project } }));
    const cfg = readConfig(w);
    assert.equal(cfg.automation.projectRoot, '../../automation-project');
    const roots = resolveInstalled(w);
    assert.equal(roots.automation.status, 'verified');
    assert.equal(requireAutomationRoot({ roots }).root, roots.automationProjectRoot);
    assert.deepEqual(snap(w.project), before, 'the existing automation project is untouched');
    // New installs establish the multi-developer identity: shared (path-free, committed) + machine-local (ignored).
    assert.equal(roots.automation.model, 'shared');
    const sharedRec = sharedIdentity.readShared(roots.dataRoot);
    assert.match(sharedRec.automationRootId, /^ar-[0-9a-f-]{36}$/);
    assert.deepEqual(sharedIdentity.absolutePathsIn(sharedRec), [], 'the shared identity holds no machine paths');
    assert.equal(sharedRec.configuredAs, '../../automation-project');
    const local = sharedIdentity.readLocal(roots.dataRoot);
    assert.equal(local.automationRootId, sharedRec.automationRootId);
    assert.equal(local.history[0].event, 'established');
    assert.equal(fs.readFileSync(path.join(roots.dataRoot, '.local', '.gitignore'), 'utf8').trim().split(/\r?\n/).pop(), '*', 'local state is ignored by git');
    assert.equal(fs.existsSync(identity.recordPath(roots.dataRoot)), false, 'no legacy record is created for a new install');
  } finally { w.cleanup(); }
});

test('--new-automation-root: the folder is created only when the plan is applied', () => {
  const w = makeWorkspace();
  try {
    const fresh = path.join(w.root, 'fresh-automation');
    const opts = base(w, { automationProject: { mode: 'new', path: fresh } });
    const plan = buildPlan(opts);
    assert.equal(plan.automationProject.createDir, true);
    assert.ok(plan.operations.some((o) => o.op === 'mkdir' && o.to.endsWith('/fresh-automation')));
    assert.match(renderPlan(plan), /new folder, created on apply/);
    assert.equal(fs.existsSync(fresh), false, 'a dry plan creates nothing');
    installPlatform({ ...opts, dryRun: true });
    assert.equal(fs.existsSync(fresh), false, 'a dry run creates nothing');
    installPlatform(opts);
    assert.equal(fs.statSync(fresh).isDirectory(), true);
    assert.equal(resolveInstalled(w).automation.status, 'verified');
  } finally { w.cleanup(); }
});

test('onboarding refuses unusable choices', () => {
  const w = makeWorkspace();
  try {
    assert.throws(() => buildPlan(base(w, { automationProject: { mode: 'existing', path: path.join(w.root, 'ghost') } })), (e) => e instanceof InitError && /does not exist/.test(e.message));
    assert.throws(() => buildPlan(base(w, { automationProject: { mode: 'new', path: w.project } })), (e) => e instanceof InitError && /not empty/.test(e.message));
    assert.throws(() => buildPlan(base(w, { automationProject: { mode: 'existing', path: w.target } })), (e) => e instanceof InitError && /Tool Root/.test(e.message), 'a folder that contains the tool is refused');
    assert.throws(() => buildPlan(base(w, { automationProject: { mode: 'new', path: path.join(w.tool, 'platform_core', 'x') } })), InitError, 'inside the tool folder is refused');
    assert.throws(() => buildPlan(base(w, { automationProject: { mode: 'existing', path: path.parse(w.root).root } })), InitError, 'a filesystem root is refused');
  } finally { w.cleanup(); }
});

test('upgrade/re-install preserves the configured Automation Root verbatim and leaves the identity record alone', () => {
  const w = makeWorkspace();
  try {
    installPlatform(base(w, { automationProject: { mode: 'existing', path: w.project } }));
    // A hand-edited extra key inside the block, and a record we can fingerprint.
    const cfgPath = path.join(w.tool, 'platform.config.json');
    const cfg = readConfig(w);
    cfg.automation.futureSetting = { keep: true };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
    const roots = resolveInstalled(w);
    const recordBefore = fs.readFileSync(sharedIdentity.sharedPath(roots.dataRoot), 'utf8') + fs.readFileSync(sharedIdentity.localPath(roots.dataRoot), 'utf8');
    const projectBefore = snap(w.project);

    const plan2 = buildPlan(base(w));
    assert.equal(plan2.automationProject.state, 'preserved');
    assert.ok(!plan2.operations.some((o) => o.op === 'record-automation-identity'));
    installPlatform(base(w)); // what `agentic-testing upgrade` does

    assert.deepEqual(readConfig(w).automation, cfg.automation, 'the whole automation block survives an upgrade');
    assert.equal(fs.readFileSync(sharedIdentity.sharedPath(roots.dataRoot), 'utf8') + fs.readFileSync(sharedIdentity.localPath(roots.dataRoot), 'utf8'), recordBefore);
    assert.deepEqual(snap(w.project), projectBefore);
    assert.equal(resolveInstalled(w).automation.status, 'verified');
  } finally { w.cleanup(); }
});

test('re-install with a DIFFERENT --automation-root is refused: only automation-root set changes it', () => {
  const w = makeWorkspace();
  try {
    installPlatform(base(w, { automationProject: { mode: 'existing', path: w.project } }));
    const other = path.join(w.root, 'other-project');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'x.txt'), 'x');
    assert.throws(
      () => buildPlan(base(w, { automationProject: { mode: 'existing', path: other } })),
      (e) => e instanceof InitError && /automation-root set/.test(e.message),
    );
    // naming the same one again is fine and adds no second record
    const same = buildPlan(base(w, { automationProject: { mode: 'existing', path: w.project } }));
    assert.equal(same.automationProject.state, 'preserved');
    assert.ok(!same.operations.some((o) => o.op === 'record-automation-identity'));
  } finally { w.cleanup(); }
});

test('an existing config with an explicit root but no identity record stays unrecorded (no automatic migration)', () => {
  const w = makeWorkspace();
  try {
    installPlatform(base(w));
    const cfgPath = path.join(w.tool, 'platform.config.json');
    const cfg = readConfig(w);
    cfg.automation = { projectRoot: '../../automation-project' };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
    installPlatform(base(w)); // upgrade
    const roots = resolveInstalled(w);
    assert.equal(roots.automation.status, 'unrecorded');
    assert.equal(fs.existsSync(identity.recordPath(roots.dataRoot)), false, 'upgrade does not record anything for an existing project');
    assert.equal(readConfig(w).automation.projectRoot, '../../automation-project');
  } finally { w.cleanup(); }
});
