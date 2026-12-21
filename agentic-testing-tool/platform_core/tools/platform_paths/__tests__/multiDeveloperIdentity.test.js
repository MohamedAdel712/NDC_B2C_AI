// Fix B — multi-developer Automation Root identity: a shared, Git-tracked, path-free identity plus machine-local state.
// Two simulated clones ("developer A" and "developer B") share only what Git would carry: platform.config.json and
// platform_core_data/automation_identity.json. Each has its own machine-local state and its own absolute paths.
// Everything lives in disposable temp directories; the live project is never read for identity decisions.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const { resolveRoots, requireAutomationRoot, ENV_KEYS, AUTOMATION_ROOT_CODES: CODES } = require('../paths');
const identity = require('../automationIdentity');
const sharedId = require('../automationSharedIdentity');
const evidence = require('../automationEvidence');
const setup = require('../automationSetup');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const CLI = path.join(REPO, 'bin', 'agentic-testing.js');
const NOW = new Date('2026-11-15T10:00:00.000Z');
const POM = (artifact = 'NDC_Automated', group = 'io.example') => `<project><parent><groupId>org.parent</groupId><artifactId>parent</artifactId></parent><groupId>${group}</groupId><artifactId>${artifact}</artifactId><dependencies><dependency><groupId>x</groupId><artifactId>dep</artifactId></dependency></dependencies></project>\n`;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code || e.name; } return null; };
const read = (f) => fs.readFileSync(f, 'utf8');

/** An automation project folder (optionally its own git repo with a remote). */
function makeProject(dir, { pom = POM(), remote = 'https://github.com/acme/automation.git', files = { 'src/A.java': 'class A {}\n' } } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  if (pom) fs.writeFileSync(path.join(dir, 'pom.xml'), pom);
  for (const [rel, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); }
  if (remote) { git(dir, 'init', '-q'); git(dir, 'remote', 'add', 'origin', remote); }
  return dir;
}

/** One developer's clone: <base>/<name>/app/agentic-testing-tool with the team config. */
function makeClone(base, name, { projectRoot = '../../auto', withCli = false } = {}) {
  const host = path.join(base, name, 'app');
  const tool = path.join(host, 'agentic-testing-tool');
  const dataRoot = path.join(tool, 'platform_core_data');
  fs.mkdirSync(dataRoot, { recursive: true });
  if (withCli) {
    fs.cpSync(path.join(REPO, 'platform_core', 'tools', 'platform_paths'), path.join(tool, 'platform_core', 'tools', 'platform_paths'), { recursive: true, filter: (p) => !p.includes('__tests__') });
  } else {
    fs.mkdirSync(path.join(tool, 'platform_core', 'tools', 'platform_paths'), { recursive: true });
    fs.writeFileSync(path.join(tool, 'platform_core', 'tools', 'platform_paths', 'paths.js'), '// marker');
  }
  const configPath = path.join(tool, 'platform.config.json');
  fs.writeFileSync(configPath, JSON.stringify({ configVersion: 1, mode: 'installed', targetRoot: '..', dataRoot: 'platform_core_data', automation: { projectRoot }, target: { testDirs: {}, automationRoot: null, writeAllowlist: [] }, git: { mode: 'off' } }, null, 2));
  return {
    name, host, tool, dataRoot, configPath,
    resolve: (env = {}) => resolveRoots({ startDir: tool, env, fresh: true }),
    cli: (...args) => spawnSync(process.execPath, [CLI, ...args, '--target', tool], { encoding: 'utf8', env: { ...process.env, AGENTIC_TESTING_AUTOMATION_ROOT: '', AGENTIC_TESTING_AUTOMATION_ROOT_ID: '' } }),
  };
}

/** What `git pull` carries between clones: the config and the shared identity — never .local/. */
function pull(from, to) {
  fs.copyFileSync(sharedId.sharedPath(from.dataRoot), sharedId.sharedPath(to.dataRoot));
  const cfg = JSON.parse(read(from.configPath));
  const mine = JSON.parse(read(to.configPath));
  mine.automation = cfg.automation;
  fs.writeFileSync(to.configPath, JSON.stringify(mine, null, 2));
}

/** Developer A establishes the identity for <base>/A/auto. */
function teamWithA(opts = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-'));
  const a = makeClone(base, 'A', opts);
  const projA = makeProject(path.join(base, 'A', 'auto'), opts.project);
  const roots = a.resolve();
  assert.equal(roots.automation.status, 'unrecorded');
  setup.applySetRoot(setup.planSetRoot({ roots, target: roots.automationProjectRoot }), { now: NOW, by: 'Dev A' });
  return { base, a, projA, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

// -------------------------------------------------------------------------------------------------
// Shared identity is path-free; local state is ignored
// -------------------------------------------------------------------------------------------------

test('establish: shared identity is path-free and Git-trackable; machine-local state is Git-ignored', () => {
  const t = teamWithA();
  try {
    const rootsA = t.a.resolve();
    assert.equal(rootsA.automation.model, 'shared');
    assert.equal(rootsA.automation.status, 'verified');
    const shared = sharedId.readShared(t.a.dataRoot);
    assert.match(shared.automationRootId, /^ar-[0-9a-f-]{36}$/);
    assert.equal(shared.configuredAs, '../../auto');
    assert.deepEqual(sharedId.absolutePathsIn(shared), []);
    assert.ok(!read(sharedId.sharedPath(t.a.dataRoot)).includes(t.base.split(path.sep).join('/')), 'no machine path in the shared file');
    assert.ok(!read(sharedId.sharedPath(t.a.dataRoot)).toLowerCase().includes(t.base.toLowerCase()), 'no machine path in the shared file (native separators)');
    assert.deepEqual(shared.evidence.buildManifest, { kind: 'maven', groupId: 'io.example', artifactId: 'NDC_Automated' }, 'own coordinates, not the parent\'s or a dependency\'s');
    assert.deepEqual(shared.evidence.remotes, ['github.com/acme/automation']);

    // A real repository around the tool folder: the local state is ignored, the shared identity is not.
    git(t.a.tool, 'init', '-q');
    const ignored = spawnSync('git', ['check-ignore', '-q', path.join('platform_core_data', '.local', 'automation_root.local.json')], { cwd: t.a.tool });
    assert.equal(ignored.status, 0, '.local/ state is git-ignored');
    const sharedIgnored = spawnSync('git', ['check-ignore', '-q', path.join('platform_core_data', 'automation_identity.json')], { cwd: t.a.tool });
    assert.equal(sharedIgnored.status, 1, 'the shared identity is tracked');
  } finally { t.cleanup(); }
});

test('writing an absolute path into the shared identity is refused, and a tampered shared file is identity-invalid (other stages unaffected)', () => {
  const t = teamWithA();
  try {
    const shared = sharedId.readShared(t.a.dataRoot);
    assert.throws(() => sharedId.establish({ dataRoot: path.join(t.base, 'x'), rootPath: t.projA, configuredAs: 'C:/abs/path', evidence: { note: '/home/me/auto' }, now: NOW }), /absolute paths/);
    fs.writeFileSync(sharedId.sharedPath(t.a.dataRoot), JSON.stringify({ ...shared, configuredAs: 'D:/work/auto' }));
    const roots = t.a.resolve();
    assert.equal(roots.automation.status, 'identity-invalid');
    assert.match(roots.automation.detail, /machine-specific absolute paths/);
    assert.equal(codeOf(() => requireAutomationRoot({ roots, intent: 'read' })), CODES.IDENTITY_INVALID);
    assert.ok(roots.dataRoot, 'non-automation roots still resolve');
    fs.writeFileSync(sharedId.sharedPath(t.a.dataRoot), JSON.stringify({ ...shared, schemaVersion: 3 }));
    assert.match(t.a.resolve().automation.detail, /does not read schemaVersion 3/, 'an unknown future schema fails closed for automation only');
  } finally { t.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// Two developers, different local paths, independent local state
// -------------------------------------------------------------------------------------------------

test('two developers: B clones (unadopted), adopts at a DIFFERENT path; both verified; the shared file never changes', () => {
  const t = teamWithA();
  try {
    const b = makeClone(t.base, 'B');
    pull(t.a, b);
    const sharedBefore = read(sharedId.sharedPath(t.a.dataRoot));
    // B keeps the project somewhere else entirely.
    const projB = makeProject(path.join(t.base, 'B', 'elsewhere', 'my-automation'));

    const fresh = b.resolve();
    assert.equal(fresh.automation.status, 'unadopted', 'not adopted on this machine (reported before the missing team path)');
    const unadopted = b.resolve({ [ENV_KEYS.automationRoot]: projB });
    assert.equal(unadopted.automation.status, 'unadopted');
    assert.equal(codeOf(() => requireAutomationRoot({ roots: unadopted, intent: 'read' })), CODES.NOT_ADOPTED, 'no silent adoption, not even for reading');
    assert.ok(unadopted.dataRoot && unadopted.targetRoot, 'non-automation stages keep working');

    const plan = setup.planAdopt({ roots: fresh, target: projB });
    assert.deepEqual(plan.refusals, []);
    assert.equal(plan.assessment.quality, 'strong');
    assert.equal(plan.localProjectRoot, projB.split(path.sep).join('/'), 'B\'s path becomes a machine-local override');
    assert.equal(fs.existsSync(sharedId.localPath(b.dataRoot)), false, 'planning writes nothing');
    setup.applyAdopt(plan, { now: NOW, by: 'Dev B' });

    const rootsB = b.resolve();
    assert.equal(rootsB.automation.status, 'verified');
    assert.equal(rootsB.automation.source, 'local');
    assert.equal(rootsB.automation.configuredAs, '../../auto', 'the team value is unchanged');
    assert.equal(requireAutomationRoot({ roots: rootsB }).root, projB.split(path.sep).join('/'));
    assert.equal(t.a.resolve().automation.status, 'verified', 'A is unaffected');
    assert.equal(rootsB.automation.rootId, t.a.resolve().automation.rootId, 'one stable id for the team');
    assert.equal(read(sharedId.sharedPath(t.a.dataRoot)), sharedBefore);
    assert.equal(read(sharedId.sharedPath(b.dataRoot)), sharedBefore, 'adoption never writes the shared identity');
    assert.notEqual(read(sharedId.localPath(t.a.dataRoot)), read(sharedId.localPath(b.dataRoot)), 'independent local state');
  } finally { t.cleanup(); }
});

test('first-time adoption via the CLI needs the identity itself: --yes alone and a wrong id are refused', () => {
  const t = teamWithA();
  try {
    const b = makeClone(t.base, 'B', { withCli: true });
    pull(t.a, b);
    makeProject(path.join(t.base, 'B', 'auto'));
    const id = sharedId.readShared(b.dataRoot).automationRootId;
    const st = JSON.parse(b.cli('automation-root', 'status', '--json').stdout);
    assert.equal(st.status, 'unadopted');
    assert.equal(st.assessment.quality, 'strong', 'status shows the evidence before adoption');

    const yes = b.cli('automation-root', 'adopt', '--yes');
    assert.equal(yes.status, 1);
    assert.match(yes.stderr, /--confirm-root-id/);
    const wrong = b.cli('automation-root', 'adopt', '--confirm-root-id', 'ar-00000000-0000-0000-0000-000000000000');
    assert.equal(wrong.status, 1);
    assert.equal(fs.existsSync(sharedId.localPath(b.dataRoot)), false, 'nothing written by a refused adoption');
    const ok = b.cli('automation-root', 'adopt', '--confirm-root-id', id, '--by', 'Dev B');
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(b.cli('automation-root', 'status', '--json').stdout).status, 'verified');
    assert.equal(b.cli('automation-root', 'adopt', '--confirm-root-id', id).status, 1, 'adopting twice is refused');
  } finally { t.cleanup(); }
});

test('local relocation and set-local change only this machine; the shared identity and the other developer are untouched', () => {
  const t = teamWithA();
  try {
    const b = makeClone(t.base, 'B');
    pull(t.a, b);
    makeProject(path.join(t.base, 'B', 'auto'));
    setup.applyAdopt(setup.planAdopt({ roots: b.resolve() }), { now: NOW });
    const sharedBefore = read(sharedId.sharedPath(t.a.dataRoot));
    const localB = read(sharedId.localPath(b.dataRoot));

    // A moves the project on disk: relocation-pending for A only.
    const moved = path.join(t.base, 'A', 'moved-auto');
    fs.renameSync(t.projA, moved);
    const pendingA = t.a.resolve({ [ENV_KEYS.automationRoot]: moved });
    assert.equal(pendingA.automation.status, 'relocation-pending');
    assert.equal(codeOf(() => requireAutomationRoot({ roots: pendingA })), CODES.RELOCATION_UNCONFIRMED);
    const plan = setup.planRelocate({ roots: t.a.resolve(), target: moved });
    assert.deepEqual(plan.refusals, []);
    assert.equal(plan.action, 'local-path-set');
    setup.applyRelocate(plan, { now: NOW });
    const after = t.a.resolve();
    assert.equal(after.automation.status, 'verified');
    assert.equal(after.automation.source, 'local');
    assert.equal(read(sharedId.sharedPath(t.a.dataRoot)), sharedBefore, 'relocation never modifies the shared identity');
    assert.equal(read(sharedId.localPath(b.dataRoot)), localB, 'B is unaffected');
    assert.equal(b.resolve().automation.status, 'verified');

    // Back to the team path: --clear removes the override.
    fs.renameSync(moved, t.projA);
    const clear = setup.planRelocate({ roots: t.a.resolve(), clearLocal: true });
    assert.deepEqual(clear.refusals, []);
    setup.applyRelocate(clear, { now: NOW });
    assert.equal(t.a.resolve().automation.source, 'config');
    assert.equal(t.a.resolve().automation.status, 'verified');
    assert.equal(sharedId.readLocal(t.a.dataRoot).history.map((h) => h.event).join(','), 'established,local-path-set,local-path-cleared');
  } finally { t.cleanup(); }
});

test('a copied .local folder in another clone is ignored (bound to its own data root): unadopted, not verified', () => {
  const t = teamWithA();
  try {
    const b = makeClone(t.base, 'B');
    pull(t.a, b);
    makeProject(path.join(t.base, 'B', 'auto'));
    fs.cpSync(sharedId.localDir(t.a.dataRoot), sharedId.localDir(b.dataRoot), { recursive: true });
    const roots = b.resolve();
    assert.equal(roots.automation.status, 'unadopted');
    assert.match(roots.automation.detail, /belongs to another checkout/);
  } finally { t.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// Cross-project adoption is prevented; contradictions need explicit, reviewed recovery
// -------------------------------------------------------------------------------------------------

test('identity mismatch: a different Maven project, or disjoint remotes, CONTRADICTS and is refused', () => {
  const t = teamWithA();
  try {
    const b = makeClone(t.base, 'B');
    pull(t.a, b);
    const otherPom = makeProject(path.join(t.base, 'B', 'other-pom'), { pom: POM('SomethingElse') });
    const p1 = setup.planAdopt({ roots: b.resolve(), target: otherPom });
    assert.match(p1.refusals.join(' '), /CONTRADICTS[\s\S]*build-manifest[\s\S]*refresh-evidence[\s\S]*switch/);
    const otherRemote = makeProject(path.join(t.base, 'B', 'other-remote'), { remote: 'git@gitlab.com:someone/else.git' });
    const p2 = setup.planAdopt({ roots: b.resolve(), target: otherRemote });
    assert.match(p2.refusals.join(' '), /remotes/);
    assert.match(setup.planAdopt({ roots: b.resolve(), target: otherRemote, acceptWeak: true }).refusals.join(' '), /CONTRADICTS/, '--accept-weak-evidence never overrides a contradiction');
  } finally { t.cleanup(); }
});

test('a folder that only matches by structure or shared-repository signals is WEAK: refused unless explicitly accepted', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-mono-'));
  try {
    // A monorepo holding the platform AND the automation project (like this project): remotes and root commits are
    // the same for every folder inside, so they cannot identify the folder.
    const mono = path.join(base, 'mono');
    fs.mkdirSync(mono, { recursive: true });
    git(mono, 'init', '-q');
    git(mono, 'remote', 'add', 'origin', 'https://github.com/acme/mono.git');
    const a = makeClone(mono, 'A');
    const auto = makeProject(path.join(mono, 'A', 'auto'), { pom: null, remote: null });
    setup.applySetRoot(setup.planSetRoot({ roots: a.resolve(), target: auto }), { now: NOW });
    const shared = sharedId.readShared(a.dataRoot);
    assert.equal(shared.evidence.repoSharedWithPlatform, true);

    const b = makeClone(mono, 'B');
    pull(a, b);
    const sibling = makeProject(path.join(mono, 'B', 'auto'), { pom: null, remote: null, files: { 'notes/x.md': 'unrelated\n' } });
    const weak = setup.planAdopt({ roots: b.resolve(), target: sibling });
    assert.equal(weak.assessment.quality, 'weak');
    assert.ok(weak.assessment.nonDiscriminating.some((s) => /git remote matches/.test(s)), 'a matching remote is listed as not proof');
    assert.match(weak.refusals.join(' '), /WEAK/);
    const accepted = setup.planAdopt({ roots: b.resolve(), target: sibling, acceptWeak: true });
    assert.deepEqual(accepted.refusals, []);
    setup.applyAdopt(accepted, { now: NOW });
    assert.equal(sharedId.readLocal(b.dataRoot).assessmentAtAdoption.acceptedWeak, true, 'the explicit acceptance is recorded');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('a large legitimate refactor (same project identity, very different content) stays usable — content drift is reported, never refused', () => {
  const t = teamWithA();
  try {
    const b = makeClone(t.base, 'B');
    pull(t.a, b);
    const files = {};
    for (let i = 0; i < 30; i += 1) files[`tests/new/Suite${i}.java`] = `class Suite${i} {}\n`;
    const refactored = makeProject(path.join(t.base, 'B', 'auto'), { files });
    const plan = setup.planAdopt({ roots: b.resolve(), target: refactored });
    assert.deepEqual(plan.refusals, []);
    assert.equal(plan.assessment.quality, 'strong');
    assert.equal(plan.assessment.content.contentDigest, 'differ');
  } finally { t.cleanup(); }
});

test('recovery workflow: a git remote migration is reviewed once with refresh-evidence (same id), then adoption works again', () => {
  const t = teamWithA();
  try {
    const id = sharedId.readShared(t.a.dataRoot).automationRootId;
    git(t.projA, 'remote', 'set-url', 'origin', 'https://dev.azure.com/acme/automation.git');
    const b = makeClone(t.base, 'B');
    pull(t.a, b);
    makeProject(path.join(t.base, 'B', 'auto'), { remote: 'https://dev.azure.com/acme/automation.git' });
    assert.match(setup.planAdopt({ roots: b.resolve() }).refusals.join(' '), /remotes/, 'blocked until reviewed');

    const roots = t.a.resolve();
    assert.match(setup.planRefreshEvidence({ roots, reason: 'moved to Azure', approvedBy: 'Lead' }).refusals.join(' '), /--accept-contradiction remotes/);
    assert.match(setup.planRefreshEvidence({ roots, reason: 'x', approvedBy: 'Lead', acceptContradictions: ['remotes', 'build-manifest'] }).refusals.join(' '), /do not contradict: build-manifest/);
    assert.match(setup.planRefreshEvidence({ roots, reason: 'x', acceptContradictions: ['remotes'] }).refusals.join(' '), /named approval/);
    const plan = setup.planRefreshEvidence({ roots, reason: 'moved to Azure DevOps', approvedBy: 'Lead', acceptContradictions: ['remotes'] });
    assert.deepEqual(plan.refusals, []);
    setup.applyRefreshEvidence(plan, { now: NOW });
    const shared = sharedId.readShared(t.a.dataRoot);
    assert.equal(shared.automationRootId, id, 'never a silent identity replacement');
    assert.deepEqual(shared.evidenceHistory.at(-1).acceptedContradictions, ['remotes']);
    assert.deepEqual(shared.evidenceHistory.at(-1).previous.remotes, ['github.com/acme/automation']);

    pull(t.a, b);
    assert.deepEqual(setup.planAdopt({ roots: b.resolve() }).refusals, []);
  } finally { t.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// Switching to a different project
// -------------------------------------------------------------------------------------------------

test('switch: a different project gets a NEW id with a named approval; the other developer is refused (identity-changed) until they re-adopt', () => {
  const t = teamWithA();
  try {
    const b = makeClone(t.base, 'B');
    pull(t.a, b);
    makeProject(path.join(t.base, 'B', 'auto'));
    setup.applyAdopt(setup.planAdopt({ roots: b.resolve() }), { now: NOW });
    const oldId = sharedId.readShared(t.a.dataRoot).automationRootId;

    const next = makeProject(path.join(t.base, 'A', 'next-suite'), { pom: POM('NextSuite'), remote: 'https://github.com/acme/next.git' });
    assert.match(setup.planSwitch({ roots: t.a.resolve(), target: next, reason: 'new suite' }).refusals.join(' '), /named approval/);
    assert.match(setup.planSwitch({ roots: t.a.resolve(), target: t.projA, reason: 'r', approvedBy: 'Lead' }).refusals.join(' '), /DIFFERENT project/);
    const plan = setup.planSwitch({ roots: t.a.resolve(), target: next, reason: 'new suite', approvedBy: 'Lead' });
    assert.deepEqual(plan.refusals, []);
    setup.applySwitch(plan, { now: NOW });
    const shared = sharedId.readShared(t.a.dataRoot);
    assert.notEqual(shared.automationRootId, oldId);
    assert.equal(shared.previousIdentities.at(-1).automationRootId, oldId);
    assert.equal(shared.previousIdentities.at(-1).retiredBy, 'Lead');
    assert.equal(t.a.resolve().automation.status, 'verified');
    assert.equal(JSON.parse(read(t.a.configPath)).automation.projectRoot, '../../next-suite');

    pull(t.a, b);
    makeProject(path.join(t.base, 'B', 'next-suite'), { pom: POM('NextSuite'), remote: 'https://github.com/acme/next.git' });
    const rootsB = b.resolve();
    assert.equal(rootsB.automation.status, 'identity-changed');
    assert.equal(codeOf(() => requireAutomationRoot({ roots: rootsB, intent: 'read' })), CODES.IDENTITY_CHANGED);
    const re = setup.planAdopt({ roots: rootsB });
    assert.deepEqual(re.refusals, []);
    assert.equal(re.action, 're-adopt');
    setup.applyAdopt(re, { now: NOW });
    assert.equal(b.resolve().automation.status, 'verified');
    assert.equal(sharedId.readLocal(b.dataRoot).history.at(-1).previousAutomationRootId, oldId);
  } finally { t.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// CI / ephemeral verification
// -------------------------------------------------------------------------------------------------

test('CI ephemeral: the expected id + consistent evidence verifies for the process only; nothing is written', () => {
  const t = teamWithA();
  try {
    const ci = makeClone(t.base, 'CI');
    pull(t.a, ci);
    makeProject(path.join(t.base, 'CI', 'auto'));
    const id = sharedId.readShared(ci.dataRoot).automationRootId;
    const roots = ci.resolve({ [ENV_KEYS.automationRootId]: id });
    assert.equal(roots.automation.status, 'unadopted');
    const r = requireAutomationRoot({ roots });
    assert.equal(r.status, 'verified-ephemeral');
    assert.equal(fs.existsSync(sharedId.localDir(ci.dataRoot)), false, 'ephemeral verification writes no local state');
    assert.equal(codeOf(() => requireAutomationRoot({ roots: ci.resolve() })), CODES.NOT_ADOPTED, 'without the expected id: not adopted');
    const wrong = ci.resolve({ [ENV_KEYS.automationRootId]: 'ar-11111111-1111-1111-1111-111111111111' });
    assert.equal(wrong.automation.status, 'identity-mismatch');
    assert.equal(codeOf(() => requireAutomationRoot({ roots: wrong, intent: 'read' })), CODES.IDENTITY_MISMATCH);
  } finally { t.cleanup(); }
});

test('CI ephemeral: an environment variable alone is never proof — contradicting or weak evidence is refused', () => {
  const t = teamWithA();
  try {
    const ci = makeClone(t.base, 'CI');
    pull(t.a, ci);
    const id = sharedId.readShared(ci.dataRoot).automationRootId;
    const impostor = makeProject(path.join(t.base, 'CI', 'impostor'), { pom: POM('Impostor') });
    const r1 = ci.resolve({ [ENV_KEYS.automationRootId]: id, [ENV_KEYS.automationRoot]: impostor });
    assert.equal(codeOf(() => requireAutomationRoot({ roots: r1 })), CODES.IDENTITY_MISMATCH);
    const bare = makeProject(path.join(t.base, 'CI', 'bare'), { pom: null, remote: null });
    const r2 = ci.resolve({ [ENV_KEYS.automationRootId]: id, [ENV_KEYS.automationRoot]: bare });
    assert.equal(codeOf(() => requireAutomationRoot({ roots: r2 })), CODES.IDENTITY_MISMATCH, 'the recorded manifest is missing: a contradiction');
    // Weak only: a shared identity without a manifest, and a folder that agrees on nothing project-specific.
    const sh = sharedId.readShared(ci.dataRoot);
    fs.writeFileSync(sharedId.sharedPath(ci.dataRoot), JSON.stringify({ ...sh, evidence: { ...sh.evidence, buildManifest: null, remotes: [] } }, null, 2));
    const r3 = ci.resolve({ [ENV_KEYS.automationRootId]: id, [ENV_KEYS.automationRoot]: bare });
    assert.equal(codeOf(() => requireAutomationRoot({ roots: r3 })), CODES.NOT_ADOPTED);
  } finally { t.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// New installations vs legacy
// -------------------------------------------------------------------------------------------------

test('new installation: an unestablished root may be read, never written; establish then allows writes', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-new-'));
  try {
    const c = makeClone(base, 'N');
    makeProject(path.join(base, 'N', 'auto'));
    const roots = c.resolve();
    assert.equal(roots.automation.status, 'unrecorded');
    assert.equal(requireAutomationRoot({ roots, intent: 'read' }).status, 'unrecorded');
    assert.equal(codeOf(() => requireAutomationRoot({ roots, intent: 'write' })), CODES.IDENTITY_NOT_ESTABLISHED);
    setup.applySetRoot(setup.planSetRoot({ roots, target: roots.automationProjectRoot }), { now: NOW });
    assert.equal(requireAutomationRoot({ roots: c.resolve(), intent: 'write' }).status, 'verified');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('legacy: a schema-1 record keeps working exactly as before; adopt-legacy is opt-in, keeps the rootId, never touches the legacy file; rollback restores legacy', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-legacy-'));
  try {
    const c = makeClone(base, 'L');
    const proj = makeProject(path.join(base, 'L', 'auto'));
    const rec = identity.createIdentity({ dataRoot: c.dataRoot, rootPath: proj, configuredAs: '../../auto', now: NOW });
    const legacyFile = identity.recordPath(c.dataRoot);
    const legacySha = sharedId.sha256File(legacyFile);

    const before = c.resolve();
    assert.equal(before.automation.model, 'legacy');
    assert.equal(before.automation.status, 'verified');
    assert.equal(requireAutomationRoot({ roots: before }).rootId, rec.rootId, 'existing authorized operations keep working');

    const dry = setup.planAdoptLegacy({ roots: before, by: 'Lead' });
    assert.deepEqual(dry.refusals, []);
    assert.equal(dry.rootId, rec.rootId);
    assert.equal(fs.existsSync(sharedId.sharedPath(c.dataRoot)), false, 'planning (dry run) writes nothing');
    assert.match(setup.planAdoptLegacy({ roots: before }).refusals.join(' '), /--by/);

    setup.applyAdoptLegacy(dry, { now: NOW });
    assert.equal(sharedId.sha256File(legacyFile), legacySha, 'the legacy record is byte-identical');
    const shared = sharedId.readShared(c.dataRoot);
    assert.equal(shared.automationRootId, rec.rootId, 'the existing rootId is preserved');
    assert.equal(shared.origin.legacyRecordSha256, legacySha);
    assert.deepEqual(sharedId.absolutePathsIn(shared), []);
    assert.equal(sharedId.readLocal(c.dataRoot).history[0].event, 'legacy-imported');
    const after = c.resolve();
    assert.equal(after.automation.model, 'shared');
    assert.equal(after.automation.status, 'verified');
    assert.equal(after.automation.legacySuperseded, true);
    assert.match(setup.planAdoptLegacy({ roots: after, by: 'Lead' }).refusals.join(' '), /already exists/);

    // Documented rollback (a human removes the two new files — the platform never deletes them): legacy again.
    fs.rmSync(sharedId.sharedPath(c.dataRoot));
    fs.rmSync(sharedId.localDir(c.dataRoot), { recursive: true });
    const rolledBack = c.resolve();
    assert.equal(rolledBack.automation.model, 'legacy');
    assert.equal(rolledBack.automation.status, 'verified');
    assert.equal(rolledBack.automation.rootId, rec.rootId);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('establish refuses when a legacy record exists (use adopt-legacy), and never overwrites a shared identity', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-guard-'));
  try {
    const c = makeClone(base, 'G');
    const proj = makeProject(path.join(base, 'G', 'auto'));
    identity.createIdentity({ dataRoot: c.dataRoot, rootPath: proj, now: NOW });
    assert.throws(() => sharedId.establish({ dataRoot: c.dataRoot, rootPath: proj, configuredAs: '../../auto', evidence: {}, now: NOW }), /adopt-legacy/);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

// -------------------------------------------------------------------------------------------------
// Code location, Tool/data root and Automation Root are independent (plugin-ready)
// -------------------------------------------------------------------------------------------------

test('plugin separation: identity state lives only under the resolved data root, never at the code location', () => {
  const t = teamWithA();
  try {
    // The platform code here is this repository; the Tool/data root is the disposable clone — like a plugin cache
    // (code) serving a project (data).
    assert.notEqual(identity.CODE_ROOT.toLowerCase(), t.a.tool.toLowerCase());
    const roots = t.a.resolve();
    assert.ok(roots.dataRoot.startsWith(t.a.tool.split(path.sep).join('/')));
    assert.ok(fs.existsSync(sharedId.sharedPath(t.a.dataRoot)));
    assert.ok(fs.existsSync(sharedId.localPath(t.a.dataRoot)));
    for (const f of ['automation_identity.json', path.join('.local', 'automation_root.local.json')]) {
      // The live data root's own state (if any) is not what this test created: nothing was written next to the code.
      const atCode = path.join(identity.CODE_ROOT, 'platform_core_data', f);
      if (fs.existsSync(atCode)) assert.notEqual(read(atCode), read(path.join(t.a.dataRoot, f)));
    }
    assert.ok(sharedId.readLocal(t.a.dataRoot).dataRootRealPath.toLowerCase().startsWith(fs.realpathSync.native(t.base).split(path.sep).join('/').toLowerCase()), 'local state binds to the data root, not the code location');
  } finally { t.cleanup(); }
});

test('plugin separation: an Automation Root at or around the platform code location is refused even when the Tool Root is elsewhere', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-code-'));
  try {
    const c = makeClone(base, 'P');
    const ctx = { toolRoot: c.tool, dataRoot: c.dataRoot };
    assert.match(identity.inspectCandidate(path.join(identity.CODE_ROOT, 'platform_core', 'tools'), ctx).problems.join(' '), /platform code location/);
    assert.match(identity.inspectCandidate(path.dirname(identity.CODE_ROOT), ctx).problems.join(' '), /platform code location/);
    assert.equal(identity.inspectCandidate(makeProject(path.join(base, 'P', 'auto')), ctx).ok, true);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('evidence: remotes are normalized without credentials; the Maven identity ignores parent and dependency coordinates', () => {
  assert.equal(evidence.normalizeRemote('https://user:secret@github.com/Acme/Repo.git'), 'github.com/acme/repo');
  assert.equal(evidence.normalizeRemote('git@github.com:acme/repo.git'), 'github.com/acme/repo');
  assert.equal(evidence.normalizeRemote('ssh://git@host.example:2222/acme/repo.git'), 'host.example/acme/repo');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-pom-'));
  try {
    fs.writeFileSync(path.join(dir, 'pom.xml'), '<project><parent><groupId>p.g</groupId><artifactId>parent</artifactId></parent><artifactId>child</artifactId></project>');
    assert.deepEqual(evidence.buildManifest(dir), { kind: 'maven', groupId: 'p.g', artifactId: 'child' }, 'inherits the parent groupId, keeps its own artifactId');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
