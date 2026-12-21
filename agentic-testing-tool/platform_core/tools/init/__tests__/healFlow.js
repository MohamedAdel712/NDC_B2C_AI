// Test driver (Phase 4 lifecycle, D2/D3): a REAL heal-and-promote flow against an INSTALLED tool, through
// that installation's own shipped entry points only (run_manager, module_manager, knowledge_promotion
// cli.js — caller guard P2). Nothing is written into a run or a ledger by hand: the run goes 1 → 3 → 4A →
// 5A with an Automation Failure, 5H opens, a repair is proposed, approved, applied, validated by a rerun,
// promoted to the project Repair KB (`state heal promote`), then proposed, reviewed and applied to
// Platform Knowledge (`knowledge_promotion`). The only files this driver writes are the artifacts a
// person or an agent writes in that flow (Project Context, test cases, results files, the patch).

'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const header = (title, status) => `# ${title}\n\n| Field | Value |\n|---|---|\n| Status | ${status} |\n`;
// Each cycle n has its own test cases: the platform allows at most 3 repair attempts per test case across
// runs (self-healing-skill §14), so a long lifecycle never repairs the same case again.
const CASES = (n) => [
  { id: `TC-L${n}-001`, expected: 'The banner reads "Account locked".', a: '`Account locked`', ac: 'AC-1' },
  { id: `TC-L${n}-002`, expected: 'The account status is `Locked`.', a: '`Locked`', ac: 'AC-2' },
];
const table = (c) => `**Assertions:**\n\n| Assertion ID | Expected | Expected Source | Check | Requirement |\n|---|---|---|---|---|\n| A1 | ${c.a} | Expected Result | equals | ${c.ac} |\n\n`;
const caseText = (c) => `### ${c.id} — ${c.id}\n\n**Objective:** o.\n\n**Preconditions:** p.\n\n**Test Data:** None.\n\n**Steps:**\n\n1. s.\n\n**Expected Result:** ${c.expected}\n\n${table(c)}**Priority:** P1\n\n**Tags:** Atomic\n\n**Review:** Approved\n\n**Automation:** Approved\n`;
const suite = (status, n) => `${header('Test Cases', status)}\n## Test Cases\n\n${CASES(n).map(caseText).join('\n')}`;
const matrix = (status, n) => `${header('Traceability Matrix', status)}\n| Test Case ID | Requirement Reference | Discovery Reference | Finding Reference | Evidence Reference | Acceptance Criteria Reference | Run Scope Reference | Risk Level | Risk Statement | Validation Status |\n|---|---|---|---|---|---|---|---|---|---|\n${CASES(n).map((c) => `| ${c.id} | PC §3 | N/A | N/A | N/A | N/A | Module | Low | r | Traced |`).join('\n')}\n`;
const results = (rows, n) => {
  const recs = rows.filter(([, st]) => st === 'Passed').map(([id]) => { const c = CASES(n).find((x) => x.id === id); return `| ${id} | A1 | check | ${c.a} | — | ${c.a} | equals | ✅ | — |`; });
  return `| Test Case ID | Automation Script ID | Status | Execution Time | Attempts | Failure Detail | Evidence Refs |\n|---|---|---|---|---|---|---|\n${rows.map(([id, st, d = '—']) => `| ${id} | s | ${st} | 1 s | 1 | ${d} | — |`).join('\n')}\n\n### 3.1 Assertion Records\n\n| Test Case ID | Assertion ID | Assertion | Expected | Expected Source | Actual | Check | Result | Evidence |\n|---|---|---|---|---|---|---|---|---|\n${recs.join('\n')}\n`;
};
const HIGH = 'observed-root-cause:60:execution/artifacts/trace-tc1.zip;targets-root-cause:15:the locator is the failing step in the trace;reproduced:10:cycle 1 and a local rerun;static-check:5:tsc --noEmit clean';

/** One installation: its data root and its own CLIs. */
function installation(tool) {
  const data = path.join(tool, 'platform_core_data');
  const T = (rel) => path.join(tool, 'platform_core', 'tools', rel);
  const run = (cli, args, { ok = true } = {}) => {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: tool, windowsHide: true });
    const out = { code: r.status, text: `${r.stdout}\n${r.stderr}`, out: r.stdout };
    if (ok) assert.equal(r.status, 0, `${path.basename(path.dirname(cli))} ${args.join(' ')}\n${out.text}`);
    return out;
  };
  const ws = {
    tool, data, runsDir: path.join(data, 'runs'),
    put(rel, text) { const f = path.join(data, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return rel; },
    read(rel) { return fs.readFileSync(path.join(data, rel), 'utf8'); },
    rm: (args, o) => run(T('run_manager/cli.js'), [...args, '--runs-dir', ws.runsDir], o),
    mm: (args, o) => run(T('module_manager/cli.js'), [...args, '--modules-dir', path.join(data, 'modules')], o),
    kp: (args, o) => run(T('knowledge_promotion/cli.js'), [...args, '--runs-dir', ws.runsDir], o),
  };
  return ws;
}

const flip = (ws, rel) => ws.put(rel, ws.read(rel).replace('| Status | Pending Review |', '| Status | Approved |'));
function checkpoint(ws, run, id, files) {
  ws.rm(['state', 'start', id, '--invocation', 'Pipeline', '--run', run]);
  for (const [rel, text] of files) ws.put(rel, text);
  ws.rm(['state', 'request-approval', id, '--artifacts', files.map((f) => f[0]).join(','), '--run', run], { ok: false });
  for (const [rel] of files) flip(ws, rel);
  ws.rm(['state', 'approve', id, '--approved-by', 'Reviewer', '--run', run]);
}
function preflight(ws, run, stage) {
  ws.rm(['state', 'preflight', stage, '--environment', 'QA', '--target-url', 'https://qa.example.test', '--execution-type', 'browser', '--execution-mode', 'Headless',
    '--operations', JSON.stringify([{ action: 'READ', ownership: 'DedicatedTestData' }]), '--confirmed-by', 'QA Lead', '--run', run]);
}
// Automation code lives in the installation's configured Automation Root (generic automation configuration);
// a repair patch names it as automation_root/<path> (run_manager/repairPatch.js).
const PAGE = (n) => `automation_root/pages/LoginPage${n}.ts`;
const REPO_BIN = path.resolve(__dirname, '..', '..', '..', '..', 'bin', 'agentic-testing.js');

/**
 * The installation's Automation Root, configured once with `agentic-testing automation-root set --new` (which also
 * establishes its identity), beside the project. Later upgrades keep it. Returns its absolute path.
 */
function automationRoot(ws) {
  const cfg = JSON.parse(fs.readFileSync(path.join(ws.tool, 'platform.config.json'), 'utf8'));
  const configured = cfg.automation && cfg.automation.projectRoot;
  if (configured) return path.resolve(ws.tool, configured);
  const root = path.join(path.dirname(path.dirname(ws.tool)), 'automation_root');
  const r = spawnSync(process.execPath, [REPO_BIN, 'automation-root', 'set', '--new', root, '--yes', '--target', ws.tool], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `automation-root set\n${r.stdout}\n${r.stderr}`);
  return root;
}
const onDisk = (ws, rel) => path.join(automationRoot(ws), ...rel.replace(/^automation_root\//, '').split('/'));
const patch = (file, removed, added) => `--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,1 @@\n-${removed}\n+${added}\n`;

/**
 * Runs one complete heal → project Repair KB → Platform Knowledge promotion on `ws`. `n` makes the
 * repair unique (its own page file and wording), so each cycle promotes a different entry.
 * Returns { run, entry, proposal, ledgerEntry }.
 */
function healAndPromote(ws, n) {
  const T1 = `TC-L${n}-001`; const T2 = `TC-L${n}-002`;
  // Each cycle has its own module: a new run never edits another cycle's approved artifacts.
  const mod = `login${n}`;
  // The installation's own starter policy, copied into the data root as the documentation instructs.
  const policy = path.join(ws.data, 'knowledge_base', 'execution_safety_policy.json');
  if (!fs.existsSync(policy)) fs.copyFileSync(path.join(ws.tool, 'platform_core', 'templates', 'execution_safety', 'execution_safety_policy.json'), policy);
  if (!fs.existsSync(path.join(ws.data, 'modules', mod))) { ws.mm(['propose', '--name', `Login${n}`]); ws.mm(['approve', mod, '--by', 'Reviewer']); }
  const run = ws.rm(['new', '--scope', 'Module', '--target', `Login${n}`, '--modules', mod, '--no-activate']).text.match(/Created (\S+)/)[1];
  ws.rm(['state', 'workflow', 'full-automation', '--by', 'Lead', '--run', run]);
  checkpoint(ws, run, '1', [[`modules/${mod}/context/ProjectContext.md`, header('Project Context', 'Pending Review')]]);
  checkpoint(ws, run, '2', [[`modules/${mod}/discovery/QA_Assessment_Report.md`, header('QA Assessment', 'Pending Review')]]);
  checkpoint(ws, run, '3', [[`modules/${mod}/test_design/TestCases_${mod}.md`, suite('Pending Review', n)], [`modules/${mod}/test_design/TraceabilityMatrix.md`, matrix('Pending Review', n)]]);
  ws.rm(['state', 'start', '4A', '--invocation', 'Pipeline', '--run', run]);
  ws.put(`modules/${mod}/automation/AutomationPlan_Playwright.md`, header('Automation Plan', 'Pending Review'));
  const page = PAGE(n);
  const before = `  readonly banner${n} = this.page.locator('#banner${n}');`;
  fs.mkdirSync(path.dirname(onDisk(ws, page)), { recursive: true });
  fs.writeFileSync(onDisk(ws, page), `${before}\n`); // the generated automation (one line, so the repair patch is one hunk)
  ws.mm(['automation', mod, '--state', 'Generated', '--by', 'agent'], { ok: false });
  ws.rm(['state', 'request-approval', '4A', '--artifacts', `modules/${mod}/automation/AutomationPlan_Playwright.md`, '--run', run], { ok: false });
  flip(ws, `modules/${mod}/automation/AutomationPlan_Playwright.md`);
  ws.mm(['automation', mod, '--state', 'Approved', '--by', 'Automation Lead'], { ok: false });
  ws.rm(['state', 'approve', '4A', '--approved-by', 'Automation Lead', '--run', run]);
  preflight(ws, run, '5A');
  ws.rm(['state', 'start', '5A', '--invocation', 'Pipeline', '--run', run]);
  const ER = ws.put(`runs/${run}/execution/ExecutionResults.md`, results([[T1, 'Automation Failure', `locator #banner${n} not found`], [T2, 'Passed']], n));
  ws.put(`runs/${run}/execution/artifacts/trace-tc1.zip`, 'trace');
  ws.rm(['state', 'artifact', '5A', '--artifacts', ER, '--run', run]);
  ws.rm(['state', 'outcome', '5A', '--from-results', '--run', run]);
  ws.rm(['state', 'complete', '5A', '--run', run]);
  // 5H
  preflight(ws, run, '5H');
  ws.rm(['state', 'start', '5H', '--invocation', 'Direct', '--by', 'QA Lead', '--run', run]);
  const H = (args, o) => ws.rm(['state', 'heal', ...args, '--run', run], o);
  H(['open', '--tests', T1, '--environment', 'QA', '--reason', 'locator drift after the UI release', '--by', 'QA Lead']);
  H(['classify', '--test', T1, '--class', 'automation', '--evidence', `execution/artifacts/trace-tc1.zip: #banner${n} absent, data-testid=lock-banner-${n} present`, '--by', 'QA Lead']);
  const after = `  readonly banner${n} = this.page.getByTestId('lock-banner-${n}');`;
  const diff = ws.put(`runs/${run}/self_healing/attempt-1.diff`, patch(page, before, after));
  H(['propose', '--root-cause-confidence', 'High', '--test', T1, '--strategy', 'replace the stale locator', '--reason', 'the trace shows the old id absent', '--patch', diff, '--factors', HIGH, '--by', 'QA Lead']);
  H(['batch-approve', '--by', 'QA Lead']);
  fs.writeFileSync(onDisk(ws, page), `${after}\n`); // what a person does between approval and apply
  H(['apply', '--test', T1, '--attempt', '1', '--by', 'QA Lead']);
  const rr = ws.put(`runs/${run}/execution/ExecutionResults.rerun-1.md`, results([[T1, 'Passed']], n));
  ws.rm(['state', 'artifact', '5H', '--artifacts', rr, '--kind', 'output', '--run', run]);
  H(['validate', '--test', T1, '--attempt', '1', '--rerun', rr, '--by', 'QA Lead']);
  H(['promote', '--test', T1, '--attempt', '1', '--title', `Lock banner locator ${n}`, '--body', `Replace #banner${n} with getByTestId('lock-banner-${n}'); the id is stable across releases.`, '--by', 'QA Lead']);
  const meta = JSON.parse(ws.read(`runs/${run}/metadata/run.json`));
  const op = meta.stages['5H'].repairOperations.slice(-1)[0];
  const entry = op.promotions.slice(-1)[0].id;
  // Platform Knowledge: propose → review → apply, each by the installed knowledge_promotion CLI.
  const prop = ws.kp(['propose', '--run', run, '--entry', entry, '--by', 'QA Lead']).out.match(/Proposed (KP-\d+)/)[1];
  ws.kp(['review', '--proposal', prop, '--decision', 'approve', '--by', 'Platform Lead', '--reason', `reusable locator lesson ${n}`]);
  ws.kp(['apply', '--proposal', prop, '--run', run]);
  const ledger = JSON.parse(fs.readFileSync(path.join(ws.tool, 'platform_core', 'knowledge', 'PROMOTION_LEDGER.json'), 'utf8'));
  return { run, entry, proposal: prop, ledgerEntry: ledger.entries.find((e) => e.id === prop) };
}

/**
 * FIXTURE SOURCE — used only to give the BASELINE (abdb99f) installation a pre-existing promotion: the
 * baseline scanner still has PX-1, so a real heal entry cannot be promoted with baseline code. A run folder
 * created by the installation's own run_manager CLI in a separate runs folder, whose run.json carries a 5H record shaped exactly as `heal promote` leaves it and
 * a scanner-clean project entry. The Platform ledger entries are then created only by the installed
 * knowledge_promotion CLI (propose → review → apply) — never written by hand.
 */
function promoteFromFixtureSource(ws, sourceRoot, n) {
  const runsDir = path.join(sourceRoot, 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  const r = spawnSync(process.execPath, [path.join(ws.tool, 'platform_core', 'tools', 'run_manager', 'cli.js'), 'new', '--scope', 'Module', '--target', 'Login', '--no-activate', '--runs-dir', runsDir], { encoding: 'utf8', cwd: ws.tool, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const run = r.stdout.match(/Created (\S+)/)[1];
  const file = `knowledge/patterns/repair/REPAIR-${String(n).padStart(3, '0')}.md`;
  const content = `# REPAIR-${n} — Wait for banner ${n} before asserting\n\nA locator raced the render; wait for element ${n} to be attached.\n`;
  fs.mkdirSync(path.dirname(path.join(sourceRoot, file)), { recursive: true });
  fs.writeFileSync(path.join(sourceRoot, file), content);
  const rj = path.join(runsDir, run, 'metadata', 'run.json');
  const m = JSON.parse(fs.readFileSync(rj, 'utf8'));
  const sha = require('crypto').createHash('sha256').update(content).digest('hex');
  m.stages['5H'] = { ...(m.stages['5H'] || {}), repairOperations: [{ id: 'RO-1', attempts: { 'TC-LOGIN-001': [{ n: 1, strategy: 'wait for attach', result: 'fixed', status: 'validated', patch: { sha256: 'p'.repeat(64) }, validation: { rerun: `runs/${run}/execution/ExecutionResults.rerun-1.md`, by: 'QA Lead' } }] }, promotions: [{ id: `REPAIR-${String(n).padStart(3, '0')}`, file, sha256: sha, testCaseId: 'TC-LOGIN-001', attempt: 1, by: 'QA Lead' }] }] };
  fs.writeFileSync(rj, JSON.stringify(m, null, 2));
  const kp = (args) => {
    const x = spawnSync(process.execPath, [path.join(ws.tool, 'platform_core', 'tools', 'knowledge_promotion', 'cli.js'), ...args, '--runs-dir', runsDir], { encoding: 'utf8', cwd: ws.tool, windowsHide: true });
    assert.equal(x.status, 0, `knowledge_promotion ${args.join(' ')}\n${x.stdout}\n${x.stderr}`);
    return x.stdout;
  };
  const prop = kp(['propose', '--run', run, '--entry', `REPAIR-${String(n).padStart(3, '0')}`, '--by', 'QA Lead']).match(/Proposed (KP-\d+)/)[1];
  kp(['review', '--proposal', prop, '--decision', 'approve', '--by', 'Platform Lead', '--reason', `reusable wait lesson ${n}`]);
  kp(['apply', '--proposal', prop, '--run', run]);
  const ledger = JSON.parse(fs.readFileSync(path.join(ws.tool, 'platform_core', 'knowledge', 'PROMOTION_LEDGER.json'), 'utf8'));
  return { run, proposal: prop, ledgerEntry: ledger.entries.find((e) => e.id === prop) };
}

module.exports = { installation, healAndPromote, promoteFromFixtureSource, automationRoot };
