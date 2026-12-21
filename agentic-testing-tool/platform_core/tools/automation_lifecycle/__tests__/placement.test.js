// Automation Code Placement — one project-agnostic mechanism (placement.js) for Stages 4A, 5A and 5H.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const {
  discoverStructure, buildPlacementPlan, approvePlacementPlan, verifyApprovedPlan, locateModuleFiles, renderPlacementPlan, placementRoot,
} = require('../placement');
const { resolveRoots, AUTOMATION_ROOT_CODES: CODES } = require('../../platform_paths/paths');
const { readProjectConfig } = require('../../platform_paths/projectConfig');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const CLI = path.join(__dirname, '..', 'cli.js');

function project(files) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'placement-'));
  const root = path.join(base, 'auto');
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(root, rel);
    if (rel.endsWith('/')) { fs.mkdirSync(abs, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  }
  fs.mkdirSync(root, { recursive: true });
  return { base, root, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
const snapshot = (dir) => {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8'); } };
  walk(dir);
  return out;
};
const cfg = (automation = {}) => readProjectConfig({ automation }, { dataRoot: '/data' });
const plan = (p, extra = {}) => buildPlacementPlan({ root: p.root, rootId: 'ar-test', project: cfg(), module: 'customer', ...extra });
const pathsOf = (pl) => pl.files.map((f) => f.path);

const SHAFT_POM = '<project><dependencies><dependency><groupId>io.github.shafthq</groupId><artifactId>SHAFT_ENGINE</artifactId><version>9.4.20251220</version></dependency></dependencies></project>';
const shaftBrownfield = () => project({
  'pom.xml': SHAFT_POM,
  'src/main/resources/properties/default/x.properties': 'a=b',
  'src/main/java/Drive_Factory/CommonMethod.java': 'class C {}',
  'src/main/java/utilities/Waits.java': 'class W {}',
  'src/main/java/AdminPages/Admin/Customer/Customer/AddCustomer_Page.java': 'class P {}',
  'src/main/java/AdminPages/Login/LogIn_Page.java': 'class L {}',
  'src/main/java/PortalPages/MyOrders/MyOrders_Page.java': 'class M {}',
  'src/test/java/AdminPages/Admin/Customer/Customer/AddCustomer_TC.java': 'class T {}',
  'src/test/java/PortalPages/MyOrders/MyOrders_TC.java': 'class T {}',
  'src/test/java/utilities/JsonDataUtil.java': 'class J {}',
  'src/test/resources/testDataFiles/AddCustomer.json': '{}',
});

// ------------------------------------------------------------------------------------------------- 1. brownfield SHAFT

test('Brownfield SHAFT project: the shaft-java-ui standard applies (detected from structure + build manifest) and keeps AdminPages/PortalPages', () => {
  const p = shaftBrownfield();
  try {
    const before = snapshot(p.root);
    const admin = plan(p, { app: 'Admin', modulePath: 'Admin/Customer/Customer', name: 'UpdateCustomer' });
    assert.equal(admin.standards.profile.id, 'shaft-java-ui');
    assert.match(admin.standards.profile.how, /detected/);
    assert.deepEqual(pathsOf(admin), [
      'src/main/java/AdminPages/Admin/Customer/Customer/UpdateCustomer_Page.java',
      'src/main/java/AdminPages/Admin/Customer/Customer/UpdateCustomer_Locators.java',
      'src/test/java/AdminPages/Admin/Customer/Customer/UpdateCustomer_Admin_TC.java',
      'src/test/resources/customer/update-customer.json',
    ]);
    assert.equal(admin.ready, true);
    assert.ok(admin.existingModuleFiles.includes('src/main/java/AdminPages/Admin/Customer/Customer/AddCustomer_Page.java'));
    assert.ok(admin.shared.some((s) => s.dir === 'src/main/java/Drive_Factory'));
    // existing conventions that differ from the standard are reported, not changed
    assert.ok(admin.deviations.some((d) => /testDataFiles/.test(d)));

    const portal = plan(p, { module: 'my-orders', app: 'Portal', name: 'OrderFilters' });
    assert.equal(portal.files[0].path, 'src/main/java/PortalPages/MyOrders/OrderFilters_Page.java');
    assert.equal(portal.files[2].path, 'src/test/java/PortalPages/MyOrders/OrderFilters_Portal_TC.java');
    assert.deepEqual(snapshot(p.root), before, 'planning never writes into the Automation Root');
  } finally { p.cleanup(); }
});

test('Brownfield SHAFT project: an unknown application or an ambiguous module directory is asked, never guessed', () => {
  const p = shaftBrownfield();
  try {
    fs.mkdirSync(path.join(p.root, 'src/main/java/AdminPages/Admin/Customer/Customer/x'), { recursive: true });
    const noApp = plan(p);
    assert.equal(noApp.ready, false);
    assert.ok(noApp.missing.some((m) => /target application not given; existing areas: AdminPages, PortalPages/.test(m)));
    const unknown = plan(p, { app: 'Warehouse' });
    assert.ok(unknown.missing.some((m) => /no existing area for application "Warehouse"/.test(m)));
    const ambiguous = plan(p, { app: 'Admin' });
    assert.ok(ambiguous.missing.some((m) => /matches several existing directories.*Admin\/Customer, Admin\/Customer\/Customer/.test(m)));
  } finally { p.cleanup(); }
});

test('the AdminPages structure alone does not make a project SHAFT: no build-manifest evidence, no profile', () => {
  const p = project({
    'src/main/java/AdminPages/Login/Login_Page.java': 'class L {}',
    'src/main/java/Drive_Factory/D.java': 'class D {}',
    'src/main/resources/properties/x.properties': 'a=b', // SHAFT's config folder name, but no dependency
  });
  try {
    const pl = plan(p, { app: 'Admin' });
    assert.equal(pl.standards.profile, null);
    assert.match(pl.support, /No platform generation profile/);
  } finally { p.cleanup(); }
});

// ------------------------------------------------------------------------------------------------- 2. other Java

test('a Java project with a different package structure follows its own structure, not the SHAFT profile', () => {
  const p = project({
    'build.gradle': "dependencies { testImplementation 'org.seleniumhq.selenium:selenium-java:4.20.0'\n testImplementation 'org.junit.jupiter:junit-jupiter:5.10.0' }",
    'src/test/java/com/acme/qa/pages/checkout/CartPage.java': 'class CartPage {}',
    'src/test/java/com/acme/qa/pages/login/LoginPage.java': 'class LoginPage {}',
    'src/test/java/com/acme/qa/tests/checkout/CartTest.java': 'class CartTest {}',
    'src/test/java/com/acme/qa/tests/login/LoginTest.java': 'class LoginTest {}',
    'src/test/resources/testdata/login.json': '{}',
  });
  try {
    const pl = plan(p, { module: 'checkout', name: 'Payment' });
    assert.equal(pl.standards.profile, null);
    assert.equal(pl.detected.buildSystem, 'gradle');
    assert.equal(pl.detected.language, 'java');
    assert.deepEqual(pathsOf(pl), [
      'src/test/java/com/acme/qa/pages/checkout/PaymentPage.java',
      'src/test/java/com/acme/qa/tests/checkout/PaymentTest.java',
      'src/test/resources/testdata/Payment.json',
    ]);
    assert.ok(pl.files.every((f) => f.source === 'existing-structure'));
    assert.ok(!pathsOf(pl).some((x) => /AdminPages|PortalPages|_TC|_Locators/.test(x)), 'no SHAFT-profile convention leaks in');
    assert.equal(pl.ready, true);
  } finally { p.cleanup(); }
});

// ------------------------------------------------------------------------------------------------- 3. Playwright TS

test('a Playwright TypeScript project: kebab-case page objects and specs, placement only, no claimed generation profile', () => {
  const p = project({
    'package.json': JSON.stringify({ devDependencies: { '@playwright/test': '1.45.0', typescript: '5.4.0' } }),
    'playwright.config.ts': 'export default {}',
    'tests/pages/login.page.ts': 'export class LoginPage {}',
    'tests/pages/cart.page.ts': 'export class CartPage {}',
    'tests/specs/login.spec.ts': "import { test } from '@playwright/test'",
    'tests/specs/cart.spec.ts': "import { test } from '@playwright/test'",
    'tests/fixtures/users.json': '[]',
  });
  try {
    const pl = plan(p, { module: 'orders', name: 'OrderHistory' });
    assert.equal(pl.detected.language, 'typescript');
    assert.ok(pl.detected.frameworks.includes('Playwright'));
    assert.deepEqual(pathsOf(pl), ['tests/pages/order-history.page.ts', 'tests/specs/order-history.spec.ts', 'tests/fixtures/OrderHistory.json']);
    assert.equal(pl.standards.profile, null);
    assert.match(pl.support, /places files only/);
    assert.equal(pl.ready, true);
  } finally { p.cleanup(); }
});

test('explicit automation.placement wins over the existing structure', () => {
  const p = project({
    'package.json': JSON.stringify({ devDependencies: { '@playwright/test': '1.45.0' } }),
    'tests/pages/login.page.ts': 'x', 'tests/specs/login.spec.ts': 'x',
  });
  try {
    const project2 = cfg({ placement: { page: 'src/po/{modulePath}/{Name}.po.ts', test: 'e2e/{module}/{name}.spec.ts', locator: null } });
    const pl = buildPlacementPlan({ root: p.root, project: project2, module: 'orders', name: 'OrderHistory' });
    assert.deepEqual(pathsOf(pl).slice(0, 2), ['src/po/orders/OrderHistory.po.ts', 'e2e/orders/order-history.spec.ts']);
    assert.ok(pl.files.slice(0, 2).every((f) => f.source.startsWith('project-configuration')));
    assert.ok(pl.deviations.some((d) => /page: the project configuration places it/.test(d)));
  } finally { p.cleanup(); }
});

// ------------------------------------------------------------------------------------------------- 4. empty project

test('a project with no automation structure: nothing is invented, the user is asked', () => {
  const p = project({ 'README.md': '# new' });
  try {
    const pl = plan(p, { module: 'orders' });
    assert.equal(pl.detected.emptyProject, true);
    assert.equal(pl.files.length, 0);
    assert.equal(pl.ready, false);
    assert.ok(pl.missing.some((m) => /framework/i.test(m)));
    assert.ok(pl.missing.some((m) => /No placement for page/.test(m)));
    assert.ok(pl.missing.some((m) => /No placement for test/.test(m)));
    assert.throws(() => approvePlacementPlan(pl, 'QA Lead'), (e) => e.code === 'PLAN_NOT_READY');
  } finally { p.cleanup(); }
});

test('an empty project with a declared profile gets that standard\'s placement (declared, not guessed)', () => {
  const p = project({ 'pom.xml': SHAFT_POM, 'src/main/java/AdminPages/': '' });
  try {
    const pl = buildPlacementPlan({ root: p.root, project: cfg({ framework: { id: 'shaft', language: 'java', profile: 'shaft-java-ui' } }), module: 'orders', app: 'Admin' });
    assert.match(pl.standards.profile.how, /declared/);
    assert.equal(pl.files[0].path, 'src/main/java/AdminPages/Orders/Orders_Page.java');
    assert.equal(pl.files[0].newDirectory, true);
  } finally { p.cleanup(); }
});

// ------------------------------------------------------------------------------------------------- 5. conflicts

test('conflicting standards are reported and block approval: declared language/framework/profile vs the project', () => {
  const p = project({
    'package.json': JSON.stringify({ devDependencies: { '@playwright/test': '1.45.0' } }),
    'tests/pages/login.page.ts': 'x', 'tests/specs/login.spec.ts': 'x',
  });
  try {
    const declared = cfg({ framework: { id: 'shaft', language: 'java', profile: 'shaft-java-ui' } });
    const pl = buildPlacementPlan({ root: p.root, project: declared, module: 'orders', app: 'Admin' });
    assert.equal(pl.ready, false);
    assert.ok(pl.conflicts.some((c) => /Declared language "java"/.test(c)));
    assert.ok(pl.conflicts.some((c) => /Declared framework "shaft"/.test(c)));
    assert.ok(pl.conflicts.some((c) => /Profile shaft-java-ui is java/.test(c)));
    assert.throws(() => approvePlacementPlan(pl, 'QA Lead'), (e) => e.code === 'PLAN_NOT_READY');

    const ext = buildPlacementPlan({ root: p.root, project: cfg({ placement: { page: 'src/{Name}Page.java' } }), module: 'orders' });
    assert.ok(ext.conflicts.some((c) => /extension \.java.*typescript/.test(c)));
  } finally { p.cleanup(); }
});

test('invalid placement configuration is reported by the project configuration and ignored', () => {
  const pc = cfg({ placement: { page: '../outside/{Name}.ts', test: 'tests/{Bogus}/{name}.spec.ts', widget: 'x/{Name}', locator: 'locators/fixed.ts' } });
  assert.equal(pc.placement, null);
  assert.ok(pc.problems.some((x) => /placement.page must be a path template relative/.test(x)));
  assert.ok(pc.problems.some((x) => /unknown token\(s\) \{Bogus\}/.test(x)));
  assert.ok(pc.problems.some((x) => /placement.widget is not a known kind/.test(x)));
  assert.ok(pc.problems.some((x) => /must contain \{Name\} or \{name\}/.test(x)));
});

// ------------------------------------------------------------------------------------------------- 6. root gate

function install(automation) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'placement-root-'));
  const tool = path.join(base, 'host', 'tool');
  fs.mkdirSync(path.join(tool, 'platform_core_data'), { recursive: true });
  fs.mkdirSync(path.join(tool, 'platform_core', 'tools', 'platform_paths'), { recursive: true });
  fs.writeFileSync(path.join(tool, 'platform_core', 'tools', 'platform_paths', 'paths.js'), '// marker');
  const config = { configVersion: 1, mode: 'installed', targetRoot: '..', dataRoot: 'platform_core_data', target: { testDirs: {}, automationRoot: null, writeAllowlist: [] }, git: { mode: 'tool-repo' } };
  if (automation) config.automation = automation;
  fs.writeFileSync(path.join(tool, 'platform.config.json'), JSON.stringify(config));
  return { base, tool, roots: () => resolveRoots({ startDir: tool, env: {}, fresh: true }), cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test('an unconfigured, invalid, missing or unverified Automation Root is refused before any placement — no fallback path', () => {
  const none = install(null);
  try { assert.equal(codeOf(() => placementRoot({ roots: none.roots() })), CODES.NOT_CONFIGURED); } finally { none.cleanup(); }

  const inside = install({ projectRoot: 'platform_core_data' });
  try { assert.equal(codeOf(() => placementRoot({ roots: inside.roots() })), CODES.INVALID_CANDIDATE); } finally { inside.cleanup(); }

  const missing = install({ projectRoot: '../../does-not-exist' });
  try { assert.ok(codeOf(() => placementRoot({ roots: missing.roots() })), 'a missing root is refused'); } finally { missing.cleanup(); }

  const unrecorded = install({ projectRoot: '../../auto' });
  try {
    fs.mkdirSync(path.join(unrecorded.base, 'auto', 'src'), { recursive: true });
    fs.writeFileSync(path.join(unrecorded.base, 'auto', 'pom.xml'), SHAFT_POM);
    assert.equal(codeOf(() => placementRoot({ roots: unrecorded.roots(), intent: 'write' })), CODES.IDENTITY_NOT_ESTABLISHED);
    // reading (Stage 5A file discovery) is allowed on an unrecorded root, writing is not
    assert.ok(placementRoot({ roots: unrecorded.roots(), intent: 'read' }).root);
  } finally { unrecorded.cleanup(); }
});

// ------------------------------------------------------------------------------------------------- 7. out of root

test('writes outside the Automation Root are rejected: unsafe templates, module paths and unapproved paths', () => {
  const p = shaftBrownfield();
  try {
    const escape = plan(p, { app: 'Admin', modulePath: '../../../outside', name: 'X' });
    assert.ok(escape.files.filter((f) => f.kind !== 'testData').every((f) => f.status === 'refused'), JSON.stringify(escape.files));
    assert.equal(escape.ready, false);
    const ads = plan(p, { app: 'Admin', modulePath: 'C:/Windows', name: 'X' });
    assert.ok(ads.files.filter((f) => f.kind !== 'testData').every((f) => f.status === 'refused'));
    assert.equal(ads.ready, false);
    // asset names are reduced to identifiers, so a name can never carry a path or stream syntax
    assert.ok(plan(p, { app: 'Admin', modulePath: 'Login', name: '../pom.xml:evil' }).files.every((f) => !/[.:]{2}|:/.test(f.path)));

    const ok = plan(p, { app: 'Admin', modulePath: 'Login', name: 'Logout' });
    const approved = approvePlacementPlan(ok, 'QA Lead');
    const current = { root: p.root, rootId: 'ar-test' };
    assert.equal(verifyApprovedPlan(approved, current, [ok.files[0].path]).ok, true);
    for (const bad of ['../Core-Agentic/x.java', 'src/main/java/AdminPages/Login/Other_Page.java', 'pom.xml']) {
      assert.equal(verifyApprovedPlan(approved, current, [bad]).ok, false, bad);
    }
    assert.equal(verifyApprovedPlan(ok, current, [ok.files[0].path]).ok, false, 'an unapproved plan authorizes nothing');
    assert.equal(verifyApprovedPlan(approved, { root: p.root, rootId: 'ar-other' }, [ok.files[0].path]).ok, false, 'identity is bound');
    assert.equal(verifyApprovedPlan(approved, { root: path.join(p.base, 'elsewhere'), rootId: 'ar-test' }, [ok.files[0].path]).ok, false, 'root is bound');
    const tampered = { ...approved, files: [...approved.files, { kind: 'page', name: 'Evil', path: 'src/Evil_Page.java', status: 'new' }] };
    assert.equal(verifyApprovedPlan(tampered, current, ['src/Evil_Page.java']).ok, false, 'an edited plan is refused');
  } finally { p.cleanup(); }
});

test('a proposed file that already exists is reported as existing and blocks the plan (add-only)', () => {
  const p = shaftBrownfield();
  try {
    fs.writeFileSync(path.join(p.root, 'src/main/java/AdminPages/Login/Logout_Page.java'), 'class X {}');
    const pl = plan(p, { app: 'Admin', modulePath: 'Login', name: 'Logout' });
    assert.equal(pl.files[0].status, 'exists');
    assert.equal(pl.ready, false);
    assert.ok(pl.blockers.some((b) => /already exists/.test(b)));
    assert.equal(fs.readFileSync(path.join(p.root, 'src/main/java/AdminPages/Login/Logout_Page.java'), 'utf8'), 'class X {}');
  } finally { p.cleanup(); }
});

// ------------------------------------------------------------------------------------------------- 5A / 5H lookup

test('locate (Stages 5A/5H) finds a module\'s existing tests with the same rules, read-only', () => {
  const p = shaftBrownfield();
  try {
    const before = snapshot(p.root);
    const found = locateModuleFiles({ root: p.root, project: cfg(), module: 'my-orders', app: 'Portal' });
    assert.deepEqual(found.tests, ['src/test/java/PortalPages/MyOrders/MyOrders_TC.java']);
    assert.ok(found.files.includes('src/main/java/PortalPages/MyOrders/MyOrders_Page.java'));
    assert.deepEqual(snapshot(p.root), before);
  } finally { p.cleanup(); }
});

test('discovery reports structure without claiming support: language, build system, shared utilities, test data', () => {
  const p = shaftBrownfield();
  try {
    const d = discoverStructure(p.root);
    assert.equal(d.language, 'java');
    assert.equal(d.buildSystem, 'maven');
    assert.ok(d.dependencyFrameworks.includes('SHAFT'));
    assert.equal(d.kinds.page.suffix, '_Page');
    assert.equal(d.kinds.test.suffix, '_TC');
    assert.equal(d.testData[0].dir, 'src/test/resources/testDataFiles');
    assert.ok(d.shared.some((s) => s.dir === 'src/test/java/utilities'));
    assert.match(renderPlacementPlan(plan(p, { app: 'Admin', modulePath: 'Login', name: 'Logout' })), /# Automation Placement Plan/);
  } finally { p.cleanup(); }
});

test('CLI: placement-plan refuses a plan file outside the data root; check-write --plan refuses without approval', () => {
  const r = spawnSync(process.execPath, [CLI, 'placement-plan', '--module', 'x', '--out', path.join(os.tmpdir(), 'plan.json')], { cwd: REPO, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /PLAN_LOCATION_REFUSED|AUTOMATION_ROOT_/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-'));
  try {
    const f = path.join(tmp, 'p.json');
    fs.writeFileSync(f, JSON.stringify({ schema: 'automation-placement-plan/1', files: [], approval: null }));
    const w = spawnSync(process.execPath, [CLI, 'check-write', '--plan', f, '--paths', 'src/New.java'], { cwd: REPO, encoding: 'utf8' });
    assert.notEqual(w.status, 0);
    assert.match(w.stdout + w.stderr, /PLAN_LOCATION_REFUSED|not approved|AUTOMATION_ROOT_/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
