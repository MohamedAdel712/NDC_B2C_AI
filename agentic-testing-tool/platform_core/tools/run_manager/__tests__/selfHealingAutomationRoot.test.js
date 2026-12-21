// Self-Healing under the clean-start layout: repairs target the configured Automation Root only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const F = require('./healFixture');

function setup() {
  const ws = F.workspace();
  const run = F.failedAutomationRun(ws);
  F.startHealing(ws, run);
  F.confirmAutomation(ws, run);
  return { ws, run };
}

test('a repair of a file in the Automation Root is accepted, and the file written is inside it', () => {
  const { ws, run } = setup();
  try {
    assert.equal(F.propose(ws, run, F.LOCATOR_FIX, 'ok').code, 0);
    assert.equal(process.env.AGENTIC_TESTING_AUTOMATION_ROOT, path.join(ws.root, '_automation_root'));
  } finally { F.cleanup(ws); }
});

test('paths outside the Automation Root are refused: module data, Core-Agentic, parent traversal, absolute paths', () => {
  const { ws, run } = setup();
  try {
    const attempt = (file, name) => F.propose(ws, run, F.patch(file, ['old'], ['new']), name).text;
    for (const [file, name] of [
      ['modules/login/automation/tests_SHAFT/pages/LoginPage.java', 'module-data'],
      ['platform_core/tools/run_manager/repairPatch.js', 'core'],
      ['automation_root/../runs/x.md', 'traversal'],
      ['automation_root/../../outside.java', 'traversal2'],
      ['/etc/passwd', 'absolute'],
      ['automation_baseline/shaft/tests_SHAFT/pages/LoginPage.java', 'legacy-baseline'],
    ]) {
      assert.match(attempt(file, name), /PROTECTED_BOUNDARY|INVALID|refused/i, `${file} must be refused`);
    }
  } finally { F.cleanup(ws); }
});

test('a repair that CREATES an automation file needs an approved Placement Plan; editing existing files is unchanged', () => {
  const { ws, run } = setup();
  try {
    const NEW = 'automation_root/pages/LockBanner.ts';
    const create = `--- /dev/null\n+++ b/${NEW}\n@@ -0,0 +1,1 @@\n+export const LOCK_BANNER = 'lock-banner';\n`;
    const refused = F.propose(ws, run, create, 'create');
    assert.notEqual(refused.code, 0);
    assert.match(refused.text, /PLACEMENT_NOT_APPROVED|without an approved Automation Placement Plan/);
    assert.equal(fs.existsSync(path.join(ws.root, '_automation_root/pages/LockBanner.ts')), false);

    // With an approved plan in this run that lists the file, the same patch is accepted.
    const pl = require('../../automation_lifecycle/placement');
    const gate = pl.placementRoot({ intent: 'write' });
    const { readProjectConfig } = require('../../platform_paths/projectConfig');
    const project = readProjectConfig({ automation: { framework: { id: 'playwright', language: 'typescript' }, placement: { helper: 'pages/{Name}.ts' } } }, {});
    const approved = pl.approvePlacementPlan(pl.buildPlacementPlan({ root: gate.root, rootId: gate.rootId, project, module: 'login', assets: ['helper:LockBanner'] }), 'QA Lead');
    const metaDir = path.join(ws.runsDir, run, 'metadata');
    fs.mkdirSync(metaDir, { recursive: true });
    fs.writeFileSync(path.join(metaDir, 'AutomationPlacementPlan.json'), JSON.stringify(approved));
    assert.equal(F.propose(ws, run, create, 'create-approved').code, 0);
  } finally { F.cleanup(ws); }
});

test('a repair never deletes an existing automation file', () => {
  const { ws, run } = setup();
  try {
    const del = '--- a/automation_root/pages/LoginPage.ts\n+++ /dev/null\n@@ -1,3 +0,0 @@\n-export class LoginPage {\n-  readonly banner = this.page.locator(\'#banner\');\n-}\n';
    const out = F.propose(ws, run, del, 'delete');
    assert.notEqual(out.code, 0);
    assert.match(out.text, /never removes them|delete existing automation code/);
    assert.ok(fs.existsSync(path.join(ws.root, '_automation_root/pages/LoginPage.ts')), 'the file is untouched');
  } finally { F.cleanup(ws); }
});
