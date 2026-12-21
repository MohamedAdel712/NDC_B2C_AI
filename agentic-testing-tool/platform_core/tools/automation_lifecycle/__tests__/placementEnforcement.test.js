// Placement enforcement: an approved Automation Placement Plan is mandatory for every new automation source file,
// a project's configured placement preserves its existing conventions, and the project standards file is bound into
// every approval.
//
// Project-agnostic: every Automation Root here is a disposable fixture judged against its own temporary Tool Root and
// identity (run_manager/__tests__/isolatedIdentity.js). Nothing reads or writes this repository's configuration, its
// data root, or any real automation project.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const pl = require('../placement');
const { decide } = require('../writeGuardHook');
const { readProjectConfig } = require('../../platform_paths/projectConfig');
const { resolveRoots, clearCache } = require('../../platform_paths/paths');
const { isolateAutomationIdentity, isolatedEnv } = require('../../run_manager/__tests__/isolatedIdentity');
const securityHooks = require('../../init/securityHooks');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const CLI = path.join(__dirname, '..', 'cli.js');
const cli = (env, ...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { cwd: REPO, encoding: 'utf8', env }); return { code: r.status, text: `${r.stdout}\n${r.stderr}` }; };

const SHAFT_POM = '<project><dependencies><dependency><groupId>io.github.shafthq</groupId><artifactId>SHAFT_ENGINE</artifactId><version>9.4.20251220</version></dependency></dependencies></project>';
const w = (abs, body) => { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, body); };

/** A disposable brownfield Java/SHAFT Automation Root (the §8.1 structure the shaft-java-ui profile describes). */
function shaftRoot(root) {
  for (const [rel, body] of Object.entries({
    'pom.xml': SHAFT_POM,
    'src/main/resources/properties/default/x.properties': 'a=b',
    'src/main/java/Drive_Factory/CommonMethod.java': 'class C {}',
    'src/main/java/AdminPages/Admin/Customer/Customer/AddCustomer_Page.java': 'class P {}',
    'src/main/java/PortalPages/MyOrders/MyOrders_Page.java': 'class M {}',
    'src/test/java/AdminPages/Admin/Customer/Customer/AddCustomer_TC.java': 'class T {}',
    'src/test/java/PortalPages/MyOrders/MyOrders_TC.java': 'class T {}',
    'src/test/java/utilities/JsonDataUtil.java': 'class J {}',
    'src/test/resources/testDataFiles/AddCustomer.json': '{}',
  })) w(path.join(root, rel), body);
  return root;
}

/** The project's explicit placement: it keeps `{Name}_TC.java` and `testDataFiles/`, which differ from the profile. */
const PLACEMENT = {
  page: 'src/main/java/{appArea}/{modulePath}/{Name}_Page.java',
  locator: 'src/main/java/{appArea}/{modulePath}/{Name}_Locators.java',
  test: 'src/test/java/{appArea}/{modulePath}/{Name}_TC.java',
  testData: 'src/test/resources/testDataFiles/{Name}.json',
  helper: 'src/test/java/utilities/{Name}.java',
};

/** Disposable isolated install: temp Tool Root + data root + established identity for a temp SHAFT Automation Root. */
function isolatedShaft(prefix) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const root = shaftRoot(path.join(base, 'automation'));
  const iso = isolateAutomationIdentity({ base, automationRoot: root });
  clearCache();
  return {
    base, root, dataRoot: iso.dataRoot,
    cleanup() { iso.restore(); clearCache(); fs.rmSync(base, { recursive: true, force: true }); },
  };
}
const snapshotNames = (dir) => { const out = []; (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(p); } }(dir)); return out.sort(); };

// ------------------------------------------------------------------------------------------------- configured conventions

test('configured placement preserves existing conventions over the profile; overrides are explicit; separate Locator Classes', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'placement-conv-'));
  try {
    const root = shaftRoot(path.join(base, 'automation'));
    w(path.join(base, 'standards.md'), `# Standards\n\n${Object.values(PLACEMENT).map((t) => `- \`${t}\``).join('\n')}\n`);
    const project = readProjectConfig({ automation: { framework: { id: 'shaft', language: 'java', buildTool: 'maven', profile: 'shaft-java-ui', standards: 'standards.md' }, placement: PLACEMENT } }, { dataRoot: base });
    assert.deepEqual(project.problems, []);
    const before = snapshotNames(root);

    const plan = pl.buildPlacementPlan({ root, rootId: 'ar-test', project, module: 'my-orders', app: 'Portal', name: 'OrderFilters' });
    assert.equal(plan.ready, true, JSON.stringify([...plan.missing, ...plan.conflicts]));
    assert.deepEqual(plan.files.map((f) => [f.kind, f.path]), [
      ['page', 'src/main/java/PortalPages/MyOrders/OrderFilters_Page.java'],
      ['locator', 'src/main/java/PortalPages/MyOrders/OrderFilters_Locators.java'],
      ['test', 'src/test/java/PortalPages/MyOrders/OrderFilters_TC.java'],
      ['testData', 'src/test/resources/testDataFiles/OrderFilters.json'],
    ]);
    assert.ok(plan.files.every((f) => f.source.startsWith('project-configuration')));
    assert.equal(plan.standards.profile.id, 'shaft-java-ui');
    assert.deepEqual(plan.standards.overrides.map((o) => o.kind).sort(), ['test', 'testData'], 'the overrides of the profile are explicit');
    assert.ok(plan.standards.standardsFile.exists && /^sha256:/.test(plan.standards.standardsFile.sha256));

    const admin = pl.buildPlacementPlan({ root, rootId: 'ar-test', project, module: 'customer', app: 'Admin', modulePath: 'Admin/Customer/Customer', name: 'UpdateCustomer' });
    assert.equal(admin.files[0].path, 'src/main/java/AdminPages/Admin/Customer/Customer/UpdateCustomer_Page.java');
    assert.equal(admin.files[2].path, 'src/test/java/AdminPages/Admin/Customer/Customer/UpdateCustomer_TC.java');
    // existing Page Objects are listed for reuse and never part of the plan's writes
    assert.ok(admin.existingModuleFiles.includes('src/main/java/AdminPages/Admin/Customer/Customer/AddCustomer_Page.java'));
    assert.ok(admin.files.every((f) => f.status === 'new'));
    assert.deepEqual(snapshotNames(root), before, 'planning never writes into the Automation Root');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------------------------------------- standards binding

test('standards file is authoritative: missing → not ready; disagreeing with automation.placement → conflict; change → approval void', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'placement-std-'));
  try {
    const root = path.join(base, 'auto');
    fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { '@playwright/test': '1.45.0' } }));
    const std = path.join(base, 'standards.md');
    const placement = { test: 'tests/{module}/{name}.spec.ts' };
    const project = (p) => ({ ...readProjectConfig({ automation: { framework: { id: 'playwright', language: 'typescript', standards: 'standards.md' }, placement: p } }, { dataRoot: base }) });

    const missing = pl.buildPlacementPlan({ root, project: project(placement), module: 'orders', assets: ['test:History'] });
    assert.ok(missing.missing.some((m) => /declared .* but does not exist/.test(m)));

    fs.writeFileSync(std, '# Standards\n\nTests live at `tests/{module}/{name}.spec.ts`.\n');
    const ok = pl.buildPlacementPlan({ root, project: project(placement), module: 'orders', assets: ['test:History'] });
    assert.equal(ok.ready, true, JSON.stringify(ok.conflicts));
    const disagree = pl.buildPlacementPlan({ root, project: project({ test: 'e2e/{name}.spec.ts' }), module: 'orders', assets: ['test:History'] });
    assert.ok(disagree.conflicts.some((c) => /not stated in the standards file/.test(c)));

    const approved = pl.approvePlacementPlan(ok, 'Dana Reviewer');
    const binding = { root, rootId: null, standardsSha256: pl.readStandards(project(placement)).sha256 };
    assert.equal(pl.verifyApprovedPlan(approved, binding, ['tests/orders/history.spec.ts']).ok, true);
    fs.appendFileSync(std, '\nA new rule.\n');
    const after = { ...binding, standardsSha256: pl.readStandards(project(placement)).sha256 };
    const v = pl.verifyApprovedPlan(approved, after, ['tests/orders/history.spec.ts']);
    assert.equal(v.ok, false);
    assert.match(v.refused[0].reason, /standards file changed/);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('placement overrides are explicit and validated: bad templates are reported, never used', () => {
  const pc = readProjectConfig({ automation: { placement: { page: 'src/pages/{Name}', test: 'tests//{name}.spec.ts', helper: 'x/{Name}.ts' } } }, {});
  assert.ok(pc.problems.some((p) => /placement.page must end in a file name/.test(p)));
  assert.ok(pc.problems.some((p) => /placement.test has an empty/.test(p)));
  assert.deepEqual(pc.placement, { helper: 'x/{Name}.ts' });
});

// ------------------------------------------------------------------------------------------------- approval rules

test('approval: a named person only; a tampered readiness flag or file list is refused', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'placement-appr-'));
  try {
    const root = path.join(base, 'auto');
    fs.mkdirSync(root, { recursive: true });
    const project = readProjectConfig({ automation: { framework: { id: 'pytest', language: 'python' }, placement: { test: 'tests/test_{name}.py' } } }, {});
    const plan = pl.buildPlacementPlan({ root, project, module: 'orders', assets: ['test:history'] });
    assert.equal(plan.ready, true);
    for (const who of ['Claude', 'AI Assistant', 'agent', 'n/a', '']) {
      assert.throws(() => pl.approvePlacementPlan(plan, who), (e) => ['INVALID_APPROVER', 'APPROVER_REQUIRED'].includes(e.code), who);
    }
    const notReady = pl.buildPlacementPlan({ root, project, module: 'orders', assets: ['page:x'] });
    assert.equal(notReady.ready, false);
    assert.throws(() => pl.approvePlacementPlan({ ...notReady, ready: true }, 'Dana Reviewer'), (e) => e.code === 'PLAN_TAMPERED');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});


// ------------------------------------------------------------------------------------------------- entry points

test('check-write has no plan-less mode: without --plan it refuses, outside runs/<run>/metadata it refuses, an approved plan admits only its files', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'placement-cw-'));
  try {
    const root = shaftRoot(path.join(base, 'automation'));
    const env = isolatedEnv({ base, automationRoot: root });
    const dataRoot = path.join(base, '_tool', 'platform_core_data');
    const before = snapshotNames(root);

    const noPlan = cli(env, 'check-write', '--paths', 'src/main/java/AdminPages/Login/Probe_Page.java');
    assert.notEqual(noPlan.code, 0);
    assert.match(noPlan.text, /PLACEMENT_PLAN_REQUIRED/);
    const elsewhere = cli(env, 'check-write', '--plan', path.join(dataRoot, '.local', 'AutomationPlacementPlan.json'), '--paths', 'x.java');
    assert.notEqual(elsewhere.code, 0);
    assert.match(elsewhere.text, /PLAN_LOCATION_REFUSED/);

    // An approved plan in a run's metadata folder admits exactly its new files, through the unchanged add-only gate.
    const iso = isolateAutomationIdentity({ base, automationRoot: root });
    clearCache();
    let plan;
    try {
      const gate = pl.placementRoot({ intent: 'write' });
      plan = pl.approvePlacementPlan(pl.buildPlacementPlan({ root: gate.root, rootId: gate.rootId, project: gate.project, module: 'my-orders', app: 'Portal', name: 'CheckProbe' }), 'Dana Reviewer');
    } finally { iso.restore(); clearCache(); }
    const planFile = path.join(dataRoot, 'runs', 'probe-run-001', 'metadata', 'AutomationPlacementPlan.json');
    w(planFile, JSON.stringify(plan));
    const listed = plan.files.find((f) => f.kind === 'page').path;
    const ok = cli(env, 'check-write', '--plan', planFile, '--paths', listed);
    assert.equal(ok.code, 0, ok.text);
    const unlisted = cli(env, 'check-write', '--plan', planFile, '--paths', 'src/main/java/PortalPages/MyOrders/NotListed_Page.java');
    assert.notEqual(unlisted.code, 0, unlisted.text);
    assert.deepEqual(snapshotNames(root), before, 'check-write never writes');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
  assert.match(pl.planLocationProblem('/d', '/d/runs/r1/metadata/AutomationPlacementPlan.json') || 'ok', /^ok$/);
  assert.ok(pl.planLocationProblem('/d', '/d/runs/r1/AutomationPlacementPlan.json'));
  assert.ok(pl.planLocationProblem('/d', '/d/runs/r1/metadata/other.json'));
});

test('check-write with no Automation Root configured refuses with AUTOMATION_ROOT_NOT_CONFIGURED (no fallback path)', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'placement-nocfg-'));
  try {
    const env = isolatedEnv({ base, automationRoot: path.join(base, 'unused'), establish: false });
    delete env.AGENTIC_TESTING_AUTOMATION_ROOT;
    const r = cli(env, 'check-write', '--plan', path.join(base, 'x.json'), '--paths', 'src/x.java');
    assert.notEqual(r.code, 0);
    assert.match(r.text, /AUTOMATION_ROOT_NOT_CONFIGURED/);
    assert.equal(fs.existsSync(path.join(base, 'unused')), false, 'nothing is created');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('write-guard hook: a new file in the Automation Root is blocked without a plan and allowed with one; existing files and other paths pass', () => {
  const iso = isolatedShaft('placement-guard-');
  try {
    const roots = resolveRoots();
    const gate = pl.placementRoot({ intent: 'write' });
    const before = snapshotNames(iso.root);
    const target = path.join(gate.root, 'src/main/java/PortalPages/MyOrders/GuardProbe_Page.java');
    const call = (tool, file, r = roots) => decide({ tool_name: tool, tool_input: { file_path: file } }, { roots: r });

    const blocked = call('Write', target);
    assert.equal(blocked.allow, false);
    assert.match(blocked.reason, /approved Automation Placement Plan/);
    assert.equal(call('Write', path.join(gate.root, '..', path.basename(gate.root), 'src', 'x', '..', '..', 'NEW.java')).allow, false, 'normalized paths are still inside');
    assert.equal(call('Edit', path.join(gate.root, 'pom.xml')).allow, true, 'existing files: Stage 5H workflow, unchanged');
    assert.equal(call('Write', path.join(iso.base, 'docs', 'note.md')).allow, true, 'outside the Automation Root');
    assert.equal(call('Bash', target).allow, true, 'shell tools are outside this hook (documented limit)');
    assert.equal(call('Write', path.join(gate.root, 'src', 'pom.xml:ads')).allow, false);

    // An approved plan in a run's metadata folder (a disposable data root) allows exactly its files.
    const plan = pl.approvePlacementPlan(pl.buildPlacementPlan({ root: gate.root, rootId: gate.rootId, project: gate.project, module: 'my-orders', app: 'Portal', name: 'GuardProbe' }), 'Dana Reviewer');
    w(path.join(iso.dataRoot, 'runs', 'probe-run-001', 'metadata', 'AutomationPlacementPlan.json'), JSON.stringify(plan));
    const withPlan = { ...roots, dataRoot: iso.dataRoot };
    assert.equal(call('Write', target, withPlan).allow, true);
    assert.equal(call('Write', path.join(gate.root, 'src/main/java/PortalPages/MyOrders/NotListed_Page.java'), withPlan).allow, false);
    assert.deepEqual(snapshotNames(iso.root), before, 'the Automation Root is never written by these checks');
  } finally { iso.cleanup(); }
});

test('the Write Guard registration that init installs covers every file-writing tool the hook guards', () => {
  for (const tool of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']) {
    assert.ok(new RegExp(`(^|\\|)${tool}(\\||$)`).test(securityHooks.MATCHER), tool);
    assert.equal(decide({ tool_name: tool, tool_input: {} }).reason, 'no file path', `${tool} is a guarded tool`);
  }
});
