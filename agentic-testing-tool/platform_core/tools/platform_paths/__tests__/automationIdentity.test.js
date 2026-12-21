// Phase 1 — Configurable Automation Root: no default, centralized gate, identity and relocation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { resolveRoots, requireAutomationRoot, ConfigError, ENV_KEYS, AUTOMATION_ROOT_CODES: CODES } = require('../paths');
const identity = require('../automationIdentity');
const setup = require('../automationSetup');

const NOW = new Date('2026-11-15T10:00:00.000Z');
const REPO = path.resolve(__dirname, '..', '..', '..', '..');

/** <tmp>/host/agentic-testing-tool (the Tool Root) plus siblings the tests use as automation projects. */
function makeInstall(automation) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-'));
  const host = path.join(root, 'host');
  const tool = path.join(host, 'agentic-testing-tool');
  const dataRoot = path.join(tool, 'platform_core_data');
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(path.join(tool, 'platform_core', 'tools', 'platform_paths'), { recursive: true });
  fs.writeFileSync(path.join(tool, 'platform_core', 'tools', 'platform_paths', 'paths.js'), '// marker');
  const config = { configVersion: 1, mode: 'installed', targetRoot: '..', dataRoot: 'platform_core_data', target: { testDirs: {}, automationRoot: null, writeAllowlist: [] }, git: { mode: 'tool-repo' } };
  if (automation !== undefined) config.automation = automation;
  const configPath = path.join(tool, 'platform.config.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  return {
    root, host, tool, dataRoot, configPath,
    project(name = 'auto', files = { 'src/A.java': 'class A {}\n', 'pom.xml': '<project/>\n' }) {
      const dir = path.join(root, name);
      for (const [rel, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), body);
      }
      return dir;
    },
    setConfig(automation) {
      const c = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (automation === undefined) delete c.automation; else c.automation = automation;
      fs.writeFileSync(configPath, JSON.stringify(c, null, 2));
    },
    resolve: (extra = {}) => resolveRoots({ startDir: tool, env: {}, fresh: true, ...extra }),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

/** An unsafe automation root resolves to status 'invalid' (never throws) and the automation gate refuses it. */
function assertInvalid(f, msg) {
  const roots = f.resolve();
  assert.equal(roots.automation.status, 'invalid', msg);
  assert.equal(roots.automationProjectRoot, null, 'an unsafe path is never exposed as the root');
  assert.equal(roots.automation.root, null);
  assert.equal(codeOf(() => requireAutomationRoot({ roots })), CODES.INVALID_CANDIDATE);
}

const codeOf = (fn) => { try { fn(); } catch (e) { return e.code || e.name; } return null; };
const snapshot = (dir) => {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8'); } };
  walk(dir);
  return out;
};

// -------------------------------------------------------------------------------------------------
// No default, no breakage
// -------------------------------------------------------------------------------------------------

test('no Automation Root configured: null root, status unconfigured, platform still resolves', () => {
  const f = makeInstall();
  try {
    const roots = f.resolve();
    assert.equal(roots.automationProjectRoot, null);
    assert.equal(roots.automation.configured, false);
    assert.equal(roots.automation.status, 'unconfigured');
    assert.ok(roots.dataRoot.endsWith('/platform_core_data'), 'non-automation roots resolve normally');
    assert.ok(!JSON.stringify(roots).includes('Core-Automation-Code'), 'no implicit Core-Automation-Code fallback anywhere');
  } finally { f.cleanup(); }
});

test('the central gate refuses an unconfigured root with AUTOMATION_ROOT_NOT_CONFIGURED', () => {
  const f = makeInstall();
  try {
    assert.equal(codeOf(() => requireAutomationRoot({ roots: f.resolve() })), 'AUTOMATION_ROOT_NOT_CONFIGURED');
    assert.equal(CODES.NOT_CONFIGURED, 'AUTOMATION_ROOT_NOT_CONFIGURED');
  } finally { f.cleanup(); }
});

test('a blank configured or env value is unconfigured, not "the config directory"', () => {
  const f = makeInstall({ projectRoot: '   ' });
  try {
    assert.equal(f.resolve().automation.status, 'unconfigured');
    assert.equal(f.resolve({ env: { [ENV_KEYS.automationRoot]: '  ' } }).automation.status, 'unconfigured');
  } finally { f.cleanup(); }
});

test('the platform repository itself assumes no Automation Root: unconfigured, and automation operations refuse', () => {
  const roots = resolveRoots({ fresh: true, env: {} });
  assert.equal(roots.automation.configured, false);
  assert.equal(roots.automation.status, 'unconfigured');
  assert.equal(roots.automationProjectRoot, null);
  assert.equal(codeOf(() => requireAutomationRoot({ roots })), CODES.NOT_CONFIGURED);
});

test('an install that declares its root explicitly resolves it from the configuration (existing project keeps working)', () => {
  const f = makeInstall();
  try {
    f.project();
    f.setConfig({ projectRoot: '../../auto' });
    const roots = f.resolve();
    assert.equal(roots.automation.configured, true);
    assert.equal(roots.automation.source, 'config');
    assert.equal(roots.automation.configuredAs, '../../auto');
    assert.notEqual(roots.automation.status, 'unconfigured');
    assert.equal(requireAutomationRoot({ roots, intent: 'read' }).root, roots.automationProjectRoot);
  } finally { f.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// Statuses
// -------------------------------------------------------------------------------------------------

test('configured existing folder without a record is `unrecorded`: readable, never written, nothing recorded silently', () => {
  const f = makeInstall();
  try {
    const dir = f.project();
    f.setConfig({ projectRoot: '../../auto' });
    const roots = f.resolve();
    assert.equal(roots.automation.status, 'unrecorded');
    assert.equal(requireAutomationRoot({ roots, intent: 'read' }).status, 'unrecorded', 'resolving/executing still works');
    assert.equal(codeOf(() => requireAutomationRoot({ roots, intent: 'write' })), CODES.IDENTITY_NOT_ESTABLISHED, 'generation/repair needs an established identity');
    assert.equal(codeOf(() => requireAutomationRoot({ roots })), CODES.IDENTITY_NOT_ESTABLISHED, 'the default intent is write (fail closed)');
    assert.equal(fs.existsSync(identity.recordPath(f.dataRoot)), false, 'resolving never writes an identity record');
    assert.ok(dir);
  } finally { f.cleanup(); }
});

test('configured folder that does not exist is refused with AUTOMATION_ROOT_MISSING and is never created', () => {
  const f = makeInstall({ projectRoot: '../../nope' });
  try {
    const roots = f.resolve();
    assert.equal(roots.automation.status, 'missing');
    assert.equal(codeOf(() => requireAutomationRoot({ roots })), 'AUTOMATION_ROOT_MISSING');
    assert.equal(fs.existsSync(path.join(f.root, 'nope')), false);
  } finally { f.cleanup(); }
});

test('a recorded root at its recorded location is `verified`', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    const dir = f.project();
    const rec = identity.createIdentity({ dataRoot: f.dataRoot, rootPath: dir, configuredAs: '../../auto', now: NOW });
    const roots = f.resolve();
    assert.equal(roots.automation.status, 'verified');
    assert.equal(roots.automation.rootId, rec.rootId);
    assert.match(rec.rootId, /^ar-[0-9a-f-]{36}$/);
    assert.equal(requireAutomationRoot({ roots }).rootId, rec.rootId);
  } finally { f.cleanup(); }
});

test('an unreadable identity record is `identity-invalid`: automation refuses, nothing else breaks', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    f.project();
    fs.writeFileSync(identity.recordPath(f.dataRoot), '{ not json');
    const roots = f.resolve();
    assert.equal(roots.automation.status, 'identity-invalid');
    assert.equal(codeOf(() => requireAutomationRoot({ roots })), 'AUTOMATION_ROOT_IDENTITY_INVALID');
    assert.ok(roots.dataRoot);
    fs.writeFileSync(identity.recordPath(f.dataRoot), JSON.stringify({ schemaVersion: 9, rootId: 'x' }));
    assert.equal(f.resolve().automation.status, 'identity-invalid');
  } finally { f.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// Overrides cannot bypass identity
// -------------------------------------------------------------------------------------------------

test('an env override to ANOTHER project is relocation-pending and refused', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    const original = f.project('auto');
    const other = f.project('other', { 'x.txt': 'y' });
    identity.createIdentity({ dataRoot: f.dataRoot, rootPath: original, configuredAs: '../../auto', now: NOW });
    const roots = f.resolve({ env: { [ENV_KEYS.automationRoot]: other } });
    assert.equal(roots.automation.source, 'env');
    assert.equal(roots.automation.status, 'relocation-pending');
    assert.equal(codeOf(() => requireAutomationRoot({ roots })), 'AUTOMATION_ROOT_RELOCATION_UNCONFIRMED');
    assert.ok(roots.resolution.some((l) => /override replaces the configured value/.test(l)), 'the override is visible in the trace');
  } finally { f.cleanup(); }
});

test('an explicit argument override is checked exactly like the config value', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    const original = f.project('auto');
    const other = f.project('other', { 'x.txt': 'y' });
    identity.createIdentity({ dataRoot: f.dataRoot, rootPath: original, configuredAs: '../../auto', now: NOW });
    assert.equal(codeOf(() => requireAutomationRoot({ startDir: f.tool, env: {}, fresh: true, automationProjectRoot: other })), 'AUTOMATION_ROOT_RELOCATION_UNCONFIRMED');
    assert.equal(requireAutomationRoot({ startDir: f.tool, env: {}, fresh: true, automationProjectRoot: original }).status, 'verified');
  } finally { f.cleanup(); }
});

test('an env override that names the SAME recorded project is verified', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    const original = f.project('auto');
    identity.createIdentity({ dataRoot: f.dataRoot, rootPath: original, configuredAs: '../../auto', now: NOW });
    const roots = f.resolve({ env: { [ENV_KEYS.automationRoot]: original } });
    assert.equal(roots.automation.status, 'verified');
    assert.equal(roots.automation.source, 'env');
  } finally { f.cleanup(); }
});

test('editing platform.config.json to a different folder is relocation-pending, never silently accepted', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    const original = f.project('auto');
    f.project('other', { 'x.txt': 'y' });
    identity.createIdentity({ dataRoot: f.dataRoot, rootPath: original, configuredAs: '../../auto', now: NOW });
    f.setConfig({ projectRoot: '../../other' });
    const roots = f.resolve();
    assert.equal(roots.automation.status, 'relocation-pending');
    assert.match(roots.automation.detail, /recorded location/);
    assert.equal(codeOf(() => requireAutomationRoot({ roots })), 'AUTOMATION_ROOT_RELOCATION_UNCONFIRMED');
  } finally { f.cleanup(); }
});

test('a record written on another platform (foreign path style) is relocation-pending, not a crash', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    const dir = f.project('auto');
    const rec = identity.createIdentity({ dataRoot: f.dataRoot, rootPath: dir, configuredAs: '../../auto', now: NOW });
    const foreign = process.platform === 'win32' ? '/home/ci/Core-Automation-Code' : 'C:/work/Core-Automation-Code';
    fs.writeFileSync(identity.recordPath(f.dataRoot), JSON.stringify({ ...rec, lastKnownPath: foreign, lastKnownRealPath: foreign, platform: 'other' }));
    assert.equal(f.resolve().automation.status, 'relocation-pending');
  } finally { f.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// Path traversal and symlink escapes
// -------------------------------------------------------------------------------------------------

test('a root that equals, contains, or sits inside the Tool Root is reported INVALID (not thrown)', () => {
  const f = makeInstall();
  try {
    for (const bad of ['.', '..', '../..', 'platform_core', 'platform_core_data/sub']) {
      f.setConfig({ projectRoot: bad });
      assertInvalid(f, `projectRoot "${bad}" must be refused`);
    }
  } finally { f.cleanup(); }
});

test('a symlink/junction that resolves to a folder CONTAINING the Tool Root is refused', () => {
  const f = makeInstall();
  try {
    const link = path.join(f.root, 'looks-harmless');
    fs.symlinkSync(f.host, link, 'junction');
    f.setConfig({ projectRoot: '../../looks-harmless' });
    assertInvalid(f, 'must be refused');
  } finally { f.cleanup(); }
});

test('a symlink/junction OUTSIDE the Tool Root that points INSIDE it is refused', () => {
  const f = makeInstall();
  try {
    const link = path.join(f.root, 'sneaky');
    fs.symlinkSync(path.join(f.tool, 'platform_core_data'), link, 'junction');
    f.setConfig({ projectRoot: '../../sneaky' });
    assertInvalid(f, 'must be refused');
  } finally { f.cleanup(); }
});

test('`..` segments that stay outside the Tool Root are fine (relative config is normal)', () => {
  const f = makeInstall();
  try {
    f.project('auto');
    f.setConfig({ projectRoot: '../../auto/../auto' });
    assert.equal(f.resolve().automation.status, 'unrecorded');
  } finally { f.cleanup(); }
});

test('inspectCandidate refuses a filesystem root, the home directory, a file, and reports a symlink', () => {
  const f = makeInstall();
  try {
    const ctx = { toolRoot: f.tool, dataRoot: f.dataRoot };
    assert.equal(identity.inspectCandidate(path.parse(f.root).root, ctx).ok, false);
    assert.equal(identity.inspectCandidate(os.homedir(), ctx).ok, false);
    const file = path.join(f.root, 'afile.txt');
    fs.writeFileSync(file, 'x');
    assert.match(identity.inspectCandidate(file, ctx).problems.join(' '), /not a directory/);
    const dir = f.project('real');
    const link = path.join(f.root, 'lnk');
    fs.symlinkSync(dir, link, 'junction');
    const c = identity.inspectCandidate(link, ctx);
    assert.equal(c.ok, true);
    assert.equal(c.isSymlink, true);
    assert.match(c.warnings.join(' '), /symbolic link/);
  } finally { f.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// Choosing / changing the root (plan + apply)
// -------------------------------------------------------------------------------------------------

test('set --path on an unconfigured install: plan writes nothing; apply records identity and config only', () => {
  const f = makeInstall();
  try {
    const dir = f.project('auto');
    const before = snapshot(dir);
    const roots = f.resolve();
    const plan = setup.planSetRoot({ roots, target: dir, cwd: f.root });
    assert.deepEqual(plan.refusals, []);
    assert.equal(plan.identityAction, 'record-new');
    assert.equal(plan.configuredAs, '../../auto', 'stored relative to the config file so the tool folder can move');
    assert.equal(fs.existsSync(identity.recordPath(f.dataRoot)), false, 'planning writes nothing');
    assert.equal(JSON.parse(fs.readFileSync(f.configPath, 'utf8')).automation, undefined);

    setup.applySetRoot(plan, { now: NOW });
    assert.equal(JSON.parse(fs.readFileSync(f.configPath, 'utf8')).automation.projectRoot, '../../auto');
    const after = f.resolve();
    assert.equal(after.automation.status, 'verified');
    assert.deepEqual(snapshot(dir), before, 'the automation project is not touched');
  } finally { f.cleanup(); }
});

test('set preserves every other config key and the file\'s CRLF line endings', () => {
  const f = makeInstall();
  try {
    const dir = f.project('auto');
    const raw = fs.readFileSync(f.configPath, 'utf8').replace(/\n/g, '\r\n');
    fs.writeFileSync(f.configPath, raw);
    const before = JSON.parse(raw);
    setup.applySetRoot(setup.planSetRoot({ roots: f.resolve(), target: dir, cwd: f.root }), { now: NOW });
    const out = fs.readFileSync(f.configPath, 'utf8');
    assert.ok(out.includes('\r\n') && !/(?<!\r)\n/.test(out), 'still CRLF throughout');
    const after = JSON.parse(out);
    assert.deepEqual({ ...after, automation: undefined }, { ...before, automation: undefined });
  } finally { f.cleanup(); }
});

test('set --new creates the folder only on apply, and only when absent or empty', () => {
  const f = makeInstall();
  try {
    const target = path.join(f.root, 'brand-new');
    const plan = setup.planSetRoot({ roots: f.resolve(), target, createNew: true, cwd: f.root });
    assert.equal(plan.createDir, true);
    assert.equal(fs.existsSync(target), false, 'plan alone creates nothing');
    setup.applySetRoot(plan, { now: NOW });
    assert.equal(fs.statSync(target).isDirectory(), true);
    assert.equal(f.resolve().automation.status, 'verified');

    const f2 = makeInstall();
    try {
      const busy = f2.project('busy');
      const refused = setup.planSetRoot({ roots: f2.resolve(), target: busy, createNew: true, cwd: f2.root });
      assert.match(refused.refusals.join(' '), /not empty/);
    } finally { f2.cleanup(); }
  } finally { f.cleanup(); }
});

test('set refuses a missing folder without --new, a root overlapping the tool, and an active env override', () => {
  const f = makeInstall();
  try {
    const roots = f.resolve();
    assert.match(setup.planSetRoot({ roots, target: path.join(f.root, 'ghost'), cwd: f.root }).refusals.join(' '), /does not exist/);
    assert.ok(setup.planSetRoot({ roots, target: f.host, cwd: f.root }).refusals.length > 0);
    const dir = f.project('auto');
    const withEnv = f.resolve({ env: { [ENV_KEYS.automationRoot]: dir } });
    assert.match(setup.planSetRoot({ roots: withEnv, target: dir, cwd: f.root }).refusals.join(' '), /unset it first/);
  } finally { f.cleanup(); }
});

test('changing to a different location needs --relocation or --replace; the choice decides what happens to the identity', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    const original = f.project('auto');
    const moved = f.project('moved', { 'src/A.java': 'class A {}\n', 'pom.xml': '<project/>\n' });
    const rec = identity.createIdentity({ dataRoot: f.dataRoot, rootPath: original, configuredAs: '../../auto', now: NOW });

    const bare = setup.planSetRoot({ roots: f.resolve(), target: moved, cwd: f.root });
    assert.match(bare.refusals.join(' '), /--relocation .* --replace/s);

    const relocation = setup.planSetRoot({ roots: f.resolve(), target: moved, cwd: f.root, rebind: 'relocation' });
    assert.deepEqual(relocation.refusals, []);
    assert.equal(relocation.comparison.assessment, 'identical-content');
    setup.applySetRoot(relocation, { now: NOW });
    const afterReloc = identity.readRecord(f.dataRoot);
    assert.equal(afterReloc.rootId, rec.rootId, 'the same project keeps its identity');
    assert.equal(afterReloc.history.at(-1).event, 'relocated');
    assert.equal(f.resolve().automation.status, 'verified');

    const third = f.project('third', { 'other.txt': 'unrelated\n' });
    const replace = setup.planSetRoot({ roots: f.resolve(), target: third, cwd: f.root, rebind: 'replace' });
    setup.applySetRoot(replace, { now: NOW });
    const afterReplace = identity.readRecord(f.dataRoot);
    assert.notEqual(afterReplace.rootId, rec.rootId, 'a different project is never treated as the original');
    assert.equal(afterReplace.previousRoots.at(-1).rootId, rec.rootId, 'the old identity is preserved');
    assert.equal(afterReplace.history.at(-1).event, 'replaced');
    assert.equal(afterReplace.history.at(-1).previousRootId, rec.rootId);
  } finally { f.cleanup(); }
});

test('a project moved on disk is relocation-pending until confirmed, then verified with its history kept', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    const original = f.project('auto');
    const rec = identity.createIdentity({ dataRoot: f.dataRoot, rootPath: original, configuredAs: '../../auto', now: NOW });
    const moved = path.join(f.root, 'auto-renamed');
    fs.renameSync(original, moved);
    f.setConfig({ projectRoot: '../../auto-renamed' });
    const pending = f.resolve();
    assert.equal(pending.automation.status, 'relocation-pending');
    assert.equal(codeOf(() => requireAutomationRoot({ roots: pending })), 'AUTOMATION_ROOT_RELOCATION_UNCONFIRMED');

    const report = setup.statusReport(pending);
    assert.equal(report.evidence.assessment, 'identical-content', 'evidence is shown to the person confirming');
    const plan = setup.planSetRoot({ roots: pending, target: pending.automationProjectRoot, rebind: 'relocation' });
    assert.equal(plan.configChange, false, 'config already says so; only the identity is confirmed');
    setup.applySetRoot(plan, { now: NOW });
    const after = f.resolve();
    assert.equal(after.automation.status, 'verified');
    assert.equal(after.automation.rootId, rec.rootId);
  } finally { f.cleanup(); }
});

test('recording identity for an already-configured root writes only to the data root', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    const dir = f.project('auto');
    const before = snapshot(dir);
    const configBefore = fs.readFileSync(f.configPath, 'utf8');
    const roots = f.resolve();
    const plan = setup.planSetRoot({ roots, target: roots.automationProjectRoot });
    assert.equal(plan.identityAction, 'record-new');
    assert.equal(plan.configChange, false);
    setup.applySetRoot(plan, { now: NOW });
    assert.equal(f.resolve().automation.status, 'verified');
    assert.deepEqual(snapshot(dir), before);
    assert.equal(fs.readFileSync(f.configPath, 'utf8'), configBefore);
  } finally { f.cleanup(); }
});

test('createIdentity refuses to overwrite an existing record', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    const dir = f.project('auto');
    identity.createIdentity({ dataRoot: f.dataRoot, rootPath: dir, now: NOW });
    assert.throws(() => identity.createIdentity({ dataRoot: f.dataRoot, rootPath: dir, now: NOW }), /already exists/);
  } finally { f.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// Evidence is supporting, never decisive
// -------------------------------------------------------------------------------------------------

test('content evidence skips build output and distinguishes similar from unrelated projects', () => {
  const f = makeInstall();
  try {
    const a = f.project('a', { 'src/A.java': 'a', 'src/B.java': 'b', 'pom.xml': 'p', 'target/classes/A.class': 'junk' });
    const evA = identity.computeEvidence(a);
    assert.equal(evA.fileCount, 3, 'target/ is build output');
    const same = identity.computeEvidence(f.project('a2', { 'src/A.java': 'a', 'src/B.java': 'b', 'pom.xml': 'p' }));
    assert.equal(identity.compareEvidence(evA, same).assessment, 'identical-content');
    const edited = identity.computeEvidence(f.project('a3', { 'src/A.java': 'a', 'src/B.java': 'b', 'src/C.java': 'c', 'pom.xml': 'p' }));
    assert.notEqual(identity.compareEvidence(evA, edited).assessment, 'identical-content');
    const unrelated = identity.computeEvidence(f.project('z', { 'docs/readme.md': 'z', 'lib/x.py': 'z' }));
    const cmp = identity.compareEvidence(evA, unrelated);
    assert.equal(cmp.assessment, 'likely-different');
    assert.equal(cmp.advisory, true);
  } finally { f.cleanup(); }
});

test('evidence alone never changes a status: identical content at a new path is still relocation-pending', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    const original = f.project('auto');
    identity.createIdentity({ dataRoot: f.dataRoot, rootPath: original, configuredAs: '../../auto', now: NOW });
    f.project('copy');
    f.setConfig({ projectRoot: '../../copy' });
    assert.equal(f.resolve().automation.status, 'relocation-pending');
  } finally { f.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// Other stages keep working; automation operations fail safely (real processes)
// -------------------------------------------------------------------------------------------------

function runNode(script, args, env) {
  return spawnSync(process.execPath, [path.join(REPO, script), ...args], {
    encoding: 'utf8', cwd: REPO, env: { ...process.env, AGENTIC_TESTING_AUTOMATION_ROOT: '', ...env },
  });
}

test('automation CLIs refuse with AUTOMATION_ROOT_NOT_CONFIGURED while non-automation commands still work', () => {
  const f = makeInstall();
  try {
    const env = { [ENV_KEYS.toolRoot]: f.tool };
    const checkWrite = runNode('platform_core/tools/automation_lifecycle/cli.js', ['check-write', '--paths', 'a/B.java'], env);
    assert.equal(checkWrite.status, 1);
    assert.match(checkWrite.stderr, /AUTOMATION_ROOT_NOT_CONFIGURED/);
    const resolveRoot = runNode('platform_core/tools/automation_lifecycle/cli.js', ['resolve-root', '--module', 'm'], env);
    assert.equal(resolveRoot.status, 1);
    assert.match(resolveRoot.stderr, /AUTOMATION_ROOT_NOT_CONFIGURED/);

    const roots = runNode('platform_core/tools/platform_paths/cli.js', ['--json'], env);
    assert.equal(roots.status, 0, roots.stderr);
    assert.equal(JSON.parse(roots.stdout).automation.status, 'unconfigured');
    assert.equal(fs.readdirSync(f.root).includes('Core-Automation-Code'), false);
  } finally { f.cleanup(); }
});

test('the lifecycle CLI refuses an unconfirmed relocation, including through --root', () => {
  const f = makeInstall({ projectRoot: '../../auto' });
  try {
    const original = f.project('auto');
    const other = f.project('other', { 'x.txt': 'y' });
    identity.createIdentity({ dataRoot: f.dataRoot, rootPath: original, configuredAs: '../../auto', now: NOW });
    const env = { [ENV_KEYS.toolRoot]: f.tool };
    const viaFlag = runNode('platform_core/tools/automation_lifecycle/cli.js', ['check-write', '--root', other, '--paths', 'New.java'], env);
    assert.equal(viaFlag.status, 1);
    assert.match(viaFlag.stderr, /AUTOMATION_ROOT_RELOCATION_UNCONFIRMED/);
    const viaEnv = runNode('platform_core/tools/automation_lifecycle/cli.js', ['check-write', '--paths', 'New.java'], { ...env, [ENV_KEYS.automationRoot]: other });
    assert.equal(viaEnv.status, 1);
    assert.match(viaEnv.stderr, /AUTOMATION_ROOT_RELOCATION_UNCONFIRMED/);
    // The recorded location passes the root gate; the write then needs an approved Placement Plan (no plan-less mode).
    const ok = runNode('platform_core/tools/automation_lifecycle/cli.js', ['check-write', '--paths', 'New.java'], env);
    assert.equal(ok.status, 1);
    assert.match(ok.stderr, /PLACEMENT_PLAN_REQUIRED/);
    assert.doesNotMatch(ok.stderr, /AUTOMATION_ROOT_/);
    assert.deepEqual(snapshot(original), { 'src/A.java': 'class A {}\n', 'pom.xml': '<project/>\n'.replace('\n', '\n') });
  } finally { f.cleanup(); }
});

test('target-write planning fails closed with the code when the root is unconfigured', () => {
  const f = makeInstall();
  try {
    const r = spawnSync(process.execPath, ['-e', `
      process.env.AGENTIC_TESTING_TOOL_ROOT = ${JSON.stringify(f.tool)};
      const tw = require(${JSON.stringify(path.join(REPO, 'platform_core/tools/run_manager/targetWrites.js'))});
      const rp = require(${JSON.stringify(path.join(REPO, 'platform_core/tools/run_manager/repairPatch.js'))});
      let code = null;
      try { rp.resolveRepairPath(${JSON.stringify(f.dataRoot)}, 'automation_root/x.java'); } catch (e) { code = e.code; }
      console.log(JSON.stringify({ code, hasPlan: typeof tw.buildPlan }));
    `], { encoding: 'utf8', env: { ...process.env, AGENTIC_TESTING_AUTOMATION_ROOT: '' } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).code, 'AUTOMATION_ROOT_NOT_CONFIGURED');
  } finally { f.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// Fix A — an invalid Automation Root is isolated to automation operations
// -------------------------------------------------------------------------------------------------

const CLI = path.join(REPO, 'bin', 'agentic-testing.js');
/** The CLI loads the installation's OWN platform_paths, so give the fixture a real copy of it. */
function withRealPaths(f) {
  fs.cpSync(path.join(REPO, 'platform_core', 'tools', 'platform_paths'), path.join(f.tool, 'platform_core', 'tools', 'platform_paths'), { recursive: true, filter: (p) => !p.includes('__tests__') });
  return f;
}
const runCli = (f, ...args) => spawnSync(process.execPath, [CLI, ...args, '--target', f.tool], { encoding: 'utf8', env: { ...process.env, AGENTIC_TESTING_AUTOMATION_ROOT: '' } });

test('Fix A: AUTOMATION_ROOT_INVALID code, status detail and attemptedRoot are reported', () => {
  const f = makeInstall();
  try {
    f.setConfig({ projectRoot: 'platform_core' });
    const roots = f.resolve();
    assert.equal(roots.automation.configured, true);
    assert.equal(roots.automation.status, 'invalid');
    assert.match(roots.automation.detail, /overlaps the Tool Root/);
    assert.match(roots.automation.attemptedRoot, /platform_core$/);
    assert.equal(CODES.INVALID_CANDIDATE, 'AUTOMATION_ROOT_INVALID');
    assert.equal(codeOf(() => requireAutomationRoot({ roots })), 'AUTOMATION_ROOT_INVALID');
    assert.ok(roots.resolution.some((l) => /INVALID/.test(l)));
  } finally { f.cleanup(); }
});

test('Fix A: an invalid override (env / argument) is also invalid, not a throw', () => {
  const f = makeInstall();
  try {
    const roots = f.resolve({ automationProjectRoot: path.join(f.tool, 'platform_core') });
    assert.equal(roots.automation.status, 'invalid');
    assert.equal(roots.automation.source, 'argument');
  } finally { f.cleanup(); }
});

test('Fix A: non-automation roots still resolve and classify while the automation root is invalid', () => {
  const f = makeInstall();
  try {
    f.setConfig({ projectRoot: '.' });
    const roots = f.resolve();
    assert.equal(roots.automation.status, 'invalid');
    assert.equal(roots.toolRoot.endsWith('agentic-testing-tool'), true);
    assert.equal(roots.dataRoot.endsWith('platform_core_data'), true);
    assert.ok(roots.targetRoot);
  } finally { f.cleanup(); }
});

test('Fix A: invalid TARGET configuration and malformed JSON still fail hard', () => {
  const f = makeInstall();
  try {
    f.setConfig({ projectRoot: 'platform_core' });
    const good = fs.readFileSync(f.configPath, 'utf8');
    fs.writeFileSync(f.configPath, '{ not json');
    assert.throws(() => f.resolve(), ConfigError);
    const c = JSON.parse(good);
    c.dataRoot = '../../..';
    fs.writeFileSync(f.configPath, JSON.stringify(c));
    assert.throws(() => f.resolve(), ConfigError);
  } finally { f.cleanup(); }
});

test('Fix A: doctor and status work with an invalid root, and status explains it', () => {
  const f = withRealPaths(makeInstall());
  try {
    f.setConfig({ projectRoot: 'platform_core' });
    const doctor = runCli(f, 'doctor');
    assert.match(doctor.stdout, /\[INVALID\]/);
    assert.match(doctor.stdout, /AUTOMATION_ROOT_INVALID/);
    const st = runCli(f, 'automation-root', 'status');
    assert.equal(st.status, 0, st.stderr);
    assert.match(st.stdout, /Identity:\s+invalid/);
    assert.match(st.stdout, /overlaps the Tool Root/);
    assert.match(st.stdout, /Attempted:/);
    assert.match(st.stdout, /automation-root set/);
    const js = JSON.parse(runCli(f, 'automation-root', 'status', '--json').stdout);
    assert.equal(js.status, 'invalid');
    assert.ok(js.attemptedRoot);
  } finally { f.cleanup(); }
});

test('Fix A: automation-root set recovers from an invalid configuration', () => {
  const f = withRealPaths(makeInstall());
  try {
    f.setConfig({ projectRoot: 'platform_core' });
    const good = f.project('good');
    const r = runCli(f, 'automation-root', 'set', '--path', good, '--yes');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const roots = f.resolve();
    assert.notEqual(roots.automation.status, 'invalid');
    assert.equal(roots.automation.root, good.split(path.sep).join('/'));
    assert.ok(requireAutomationRoot({ roots }).root);
  } finally { f.cleanup(); }
});

test('Fix A: record/confirm on an invalid root explain how to recover instead of acting', () => {
  const f = withRealPaths(makeInstall());
  try {
    f.setConfig({ projectRoot: 'platform_core' });
    const r = runCli(f, 'automation-root', 'record', '--yes');
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /invalid/i);
    assert.equal(fs.existsSync(identity.recordPath(f.dataRoot)), false, 'nothing recorded');
  } finally { f.cleanup(); }
});

test('Fix A: the lifecycle CLI refuses automation operations but module management works', () => {
  const f = makeInstall();
  try {
    f.setConfig({ projectRoot: 'platform_core' });
    const lifecycle = path.join(REPO, 'platform_core', 'tools', 'automation_lifecycle', 'cli.js');
    const r = spawnSync(process.execPath, [lifecycle, 'resolve-root', '--module', 'x'], { encoding: 'utf8', cwd: f.tool, env: { ...process.env, AGENTIC_TESTING_TOOL_ROOT: f.tool } });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /invalid|AUTOMATION_ROOT_INVALID/i);
  } finally { f.cleanup(); }
});
