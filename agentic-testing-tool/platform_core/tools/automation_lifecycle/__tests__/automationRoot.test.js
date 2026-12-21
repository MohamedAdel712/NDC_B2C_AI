const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { resolveAutomationRoot, assertModuleDirRetired, AutomationRootError } = require('../automationRoot');

/** A modules/ directory next to a separate Automation Root, as on a real install. */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoroot-'));
  const modulesDir = path.join(root, 'modules');
  const automationRoot = path.join(root, 'Core-Automation-Code');
  fs.mkdirSync(path.join(modulesDir, 'store', 'automation'), { recursive: true });
  fs.mkdirSync(automationRoot, { recursive: true });
  return { root, modulesDir, automationRoot };
}
const cleanup = (f) => fs.rmSync(f.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

test('every module resolves to the one Automation Root, with no state and no ownership', () => {
  const f = fixture();
  try {
    const r = resolveAutomationRoot('store', f);
    assert.equal(r.mode, 'automation-root');
    assert.match(r.root, /Core-Automation-Code$/);
    assert.equal(r.exists, true);
    assert.deepEqual(r.ownedPaths, []);
    assert.equal(r.suite, null);
    // A module that has never been mentioned anywhere resolves to the same root.
    assert.equal(resolveAutomationRoot('brand-new', f).root, r.root);
  } finally { cleanup(f); }
});

test('a module data directory is never an automation home: resolution never returns it', () => {
  const f = fixture();
  try {
    const r = resolveAutomationRoot('store', f);
    assert.ok(!r.root.includes('/modules/'), r.root);
  } finally { cleanup(f); }
});

test('a tests_* project inside module data stops resolution instead of choosing', () => {
  const f = fixture();
  try {
    fs.mkdirSync(path.join(f.modulesDir, 'store', 'automation', 'tests_SHAFT'), { recursive: true });
    assert.throws(() => resolveAutomationRoot('store', f), (err) => {
      assert.ok(err instanceof AutomationRootError);
      assert.equal(err.code, 'MODULE_DIR_FORBIDDEN');
      return true;
    });
  } finally { cleanup(f); }
});

test('reports and plans in module automation/ are fine — only a tests_* project is forbidden', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.modulesDir, 'store', 'automation', 'AutomationPlan_SHAFT.md'), '# plan\n');
    assert.equal(resolveAutomationRoot('store', f).mode, 'automation-root');
  } finally { cleanup(f); }
});

test('both roots are required — nothing is inferred', () => {
  const f = fixture();
  try {
    assert.throws(() => resolveAutomationRoot('store', { modulesDir: f.modulesDir }), (e) => e.code === 'MISSING_ROOTS');
    assert.throws(() => resolveAutomationRoot('store', { automationRoot: f.automationRoot }), (e) => e.code === 'MISSING_ROOTS');
  } finally { cleanup(f); }
});

test('assertModuleDirRetired confirms absence and reports a tests_* project in module data', () => {
  const f = fixture();
  try {
    assert.equal(assertModuleDirRetired('store', f).ok, true);
    fs.mkdirSync(path.join(f.modulesDir, 'store', 'automation', 'tests_SHAFT'), { recursive: true });
    const bad = assertModuleDirRetired('store', f);
    assert.equal(bad.ok, false);
    assert.match(bad.message, /AUTOMATION CODE IN MODULE DATA/);
  } finally { cleanup(f); }
});
