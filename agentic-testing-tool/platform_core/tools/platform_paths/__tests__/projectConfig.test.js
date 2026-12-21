// Configuration Generalization — optional, framework-neutral project configuration; a generic, opt-in extension
// mechanism (the general core provides no extension); platform.config.local.json cannot override the Automation Root;
// a fresh install carries no framework or project assumption. Disposable temp installs only; this repository's own
// configuration is read, never written.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { resolveRoots, assertValidInstall, ConfigError } = require('../paths');
const projectConfig = require('../projectConfig');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const TOOLS = path.join(REPO, 'platform_core', 'tools');

function makeInstall(extra = {}, local = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-'));
  const tool = path.join(root, 'host', 'agentic-testing-tool');
  fs.mkdirSync(path.join(tool, 'platform_core_data'), { recursive: true });
  fs.mkdirSync(path.join(tool, 'platform_core', 'tools', 'platform_paths'), { recursive: true });
  fs.writeFileSync(path.join(tool, 'platform_core', 'tools', 'platform_paths', 'paths.js'), '// marker');
  const config = { configVersion: 1, mode: 'installed', targetRoot: '..', dataRoot: 'platform_core_data', target: { testDirs: {}, automationRoot: null, writeAllowlist: [] }, git: { mode: 'off' }, ...extra };
  fs.writeFileSync(path.join(tool, 'platform.config.json'), JSON.stringify(config, null, 2));
  if (local) fs.writeFileSync(path.join(tool, 'platform.config.local.json'), JSON.stringify(local, null, 2));
  const env = { ...process.env, AGENTIC_TESTING_TOOL_ROOT: tool, AGENTIC_TESTING_AUTOMATION_ROOT: '', AGENTIC_TESTING_DATA_ROOT: '', AGENTIC_TESTING_CONFIG: '' };
  return {
    root, tool,
    resolve: () => resolveRoots({ startDir: tool, env: {}, fresh: true }),
    run: (script, args) => spawnSync(process.execPath, [path.join(TOOLS, script), ...args], { encoding: 'utf8', env, cwd: root }),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

// -------------------------------------------------------------------------------------------------
// Optional project configuration
// -------------------------------------------------------------------------------------------------

test('nothing declared means nothing assumed: no framework, no command, no environments, no extensions', () => {
  const f = makeInstall();
  try {
    const p = f.resolve().project;
    assert.equal(p.framework, null);
    assert.equal(p.commands.test, null);
    assert.deepEqual(p.environments, {});
    assert.deepEqual(p.extensions, []);
    assert.deepEqual(p.problems, []);
    assert.ok(!JSON.stringify(p).match(/SHAFT|shaft|NDC|maven|java/i), 'no framework or project default anywhere');
  } finally { f.cleanup(); }
});

test('a declared framework, standards file, test command and environments are read and validated', () => {
  const f = makeInstall({
    automation: { framework: { id: 'playwright', language: 'typescript', buildTool: 'npm', standards: 'knowledge_base/automation_framework.md' }, commands: { test: 'npx playwright test' } },
    environments: { stg: { description: 'shared staging' }, qa: {} },
  });
  try {
    const p = f.resolve().project;
    assert.deepEqual({ ...p.framework }, { id: 'playwright', language: 'typescript', buildTool: 'npm', profile: null, standards: 'knowledge_base/automation_framework.md' });
    assert.ok(p.standardsPath.endsWith('/platform_core_data/knowledge_base/automation_framework.md'));
    assert.equal(p.commands.test, 'npx playwright test');
    assert.deepEqual(Object.keys(p.environments), ['stg', 'qa']);
    assert.deepEqual(p.extensions, []);
    assert.deepEqual(p.problems, []);
  } finally { f.cleanup(); }
});

test('invalid project configuration is reported (doctor fails) but never makes the platform unresolvable', () => {
  const f = makeInstall({
    automation: { framework: { id: '', profile: 'made-up', standards: '../outside.md', extra: 1 }, commands: { test: 5, deploy: 'x' } },
    environments: { 'bad name': {}, prod: { url: 'https://example.invalid', description: 'p' } },
    extensions: ['not-a-thing', 42],
  });
  try {
    const roots = f.resolve();
    assert.ok(roots.dataRoot, 'roots still resolve');
    const probs = roots.project.problems.join('\n');
    for (const re of [/framework\.extra/, /framework\.id must be/, /profile "made-up"/, /standards must be a path relative/, /commands\.deploy/, /commands\.test must be/, /"bad name"/, /prod: only "description"/, /"not-a-thing"/, /"42"/]) assert.match(probs, re);
    assert.deepEqual(roots.project.extensions, [], 'an unknown extension is never enabled');
    assert.throws(() => assertValidInstall(roots), (e) => e instanceof ConfigError && /configuration:/.test(e.message));
  } finally { f.cleanup(); }
});

test('platform.config.local.json may not override automation.*: ignored and reported; other local keys still apply', () => {
  const f = makeInstall({ automation: { projectRoot: '../../team-auto' } }, { automation: { projectRoot: '../../my-auto', framework: { id: 'x' } }, git: { mode: 'tool-repo' } });
  try {
    const roots = f.resolve();
    assert.equal(roots.automation.configuredAs, '../../team-auto', 'the team value stands');
    assert.match(roots.project.problems.join(' '), /platform\.config\.local\.json sets "automation"[\s\S]*set-local/);
    assert.equal(roots.git.mode, 'tool-repo', 'a permitted local key is still merged');
    assert.ok(roots.resolution.some((l) => /ignored "automation"/.test(l)));
  } finally { f.cleanup(); }
});

// -------------------------------------------------------------------------------------------------
// Extensions: a generic, opt-in mechanism; the general core provides none
// -------------------------------------------------------------------------------------------------

test('the general core provides no extension: a configured name is reported as unknown and nothing is enabled', () => {
  assert.deepEqual(Object.keys(projectConfig.KNOWN_EXTENSIONS), []);
  assert.ok(Object.isFrozen(projectConfig.KNOWN_EXTENSIONS));
  const f = makeInstall({ extensions: ['not-shipped-pack'] });
  try {
    const roots = f.resolve();
    assert.deepEqual(roots.project.extensions, []);
    assert.match(roots.project.problems.join('\n'), /"not-shipped-pack" is not an extension this platform provides \(none are provided by this build\)/);
    assert.equal(projectConfig.extensionEnabled(roots, 'not-shipped-pack'), false);
    assert.throws(() => projectConfig.requireExtension('not-shipped-pack', { roots }), /Unknown extension/);
    assert.throws(() => assertValidInstall(roots), (e) => e instanceof ConfigError, 'doctor reports it');
  } finally { f.cleanup(); }
});

test('extension gate for a distribution that registers one: refused unless listed, enabled only when listed and known', () => {
  const knownExtensions = Object.freeze({ 'sample-pack': 'a sample domain pack (test only)' });
  const project = (extensions) => projectConfig.readProjectConfig({ extensions }, { dataRoot: '/data', knownExtensions });
  const off = { project: project(undefined) };
  assert.deepEqual(off.project.extensions, [], 'absent means none — never enabled implicitly');
  assert.throws(() => projectConfig.requireExtension('sample-pack', { roots: off, knownExtensions, purpose: 'the sample command' }),
    (e) => e.code === 'EXTENSION_NOT_ENABLED' && e.extension === 'sample-pack' && /sample command[\s\S]*It provides: a sample domain pack/.test(e.message));
  const on = { project: project(['sample-pack', 'sample-pack']) };
  assert.deepEqual(on.project.extensions, ['sample-pack']);
  assert.deepEqual(on.project.problems, []);
  assert.equal(projectConfig.requireExtension('sample-pack', { roots: on, knownExtensions }), true);
  const other = project(['other-pack']);
  assert.deepEqual(other.extensions, []);
  assert.match(other.problems.join('\n'), /"other-pack" is not an extension this platform provides \(sample-pack\)/);
  assert.match(project('sample-pack').problems.join(''), /extensions must be an array/);
});

test('no core tool depends on an extension that is not shipped', () => {
  const offenders = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'node_modules') walk(p); continue; }
      if (!e.name.endsWith('.js') || p === require.resolve('../projectConfig')) continue;
      if (/requireExtension|cliRequiresExtension|supplier[-_ ]?feature/i.test(fs.readFileSync(p, 'utf8'))) offenders.push(path.relative(REPO, p));
    }
  }(TOOLS));
  assert.deepEqual(offenders, []);
});

// -------------------------------------------------------------------------------------------------
// This repository and a fresh install carry no project assumption
// -------------------------------------------------------------------------------------------------

test('this repository (read-only): valid configuration, no Automation Root, framework or extension declared', () => {
  const roots = resolveRoots({ fresh: true, env: {} });
  assert.deepEqual(roots.project.problems, []);
  assert.deepEqual(roots.project.extensions, []);
  assert.equal(roots.project.framework, null);
  assert.equal(roots.automation.configured, false);
  assert.equal(roots.automation.status, 'unconfigured');
});

test('a fresh install: no framework, no extension, and no framework/project/automation-path assumption in its project files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-fresh-'));
  try {
    const target = path.join(root, 'shop');
    fs.mkdirSync(path.join(target, 'tests', 'e2e'), { recursive: true });
    fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name: 'shop', devDependencies: { '@playwright/test': '1.0.0' } }));
    fs.writeFileSync(path.join(target, 'tests', 'e2e', 'cart.spec.ts'), "import { test } from '@playwright/test';\n");
    // eslint-disable-next-line global-require
    const { installPlatform } = require('../../init/index');
    installPlatform({ packageRoot: REPO, targetRoot: target, now: new Date('2026-11-15T10:00:00.000Z'), cwd: root, gitMode: 'off' });
    const tool = path.join(target, 'agentic-testing-tool');
    const roots = resolveRoots({ startDir: tool, env: {}, fresh: true, manager: { protocol: 2 } });
    assert.equal(roots.project.framework, null);
    assert.deepEqual(roots.project.extensions, []);
    assert.equal(roots.automation.status, 'unconfigured', 'no Automation Root is assumed');
    const projectFiles = [path.join(tool, 'platform.config.json')];
    const kb = path.join(tool, 'platform_core_data', 'knowledge_base');
    for (const e of fs.readdirSync(kb, { withFileTypes: true })) if (e.isFile()) projectFiles.push(path.join(kb, e.name));
    for (const file of projectFiles) {
      assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /SHAFT|\bNDC\b|Core-Automation-Code|AdminPages/, `${path.basename(file)} carries a project assumption`);
    }
    assert.equal(JSON.parse(fs.readFileSync(path.join(tool, 'platform.config.json'), 'utf8')).extensions, undefined, 'install enables no extension');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the reusable automation skills name no fixed Automation Root and scope §8 as a profile', () => {
  const skill = fs.readFileSync(path.join(REPO, '.claude', 'skills', 'automation-skill', 'SKILL.md'), 'utf8');
  assert.doesNotMatch(skill, /Core-Automation-Code/);
  assert.match(skill, /## 8\.0 When the Java\/SHAFT UI profile applies/);
  assert.match(skill, /## 6\.0 Project framework configuration/);
  assert.doesNotMatch(skill, /This is platform-level strategy, not a per-module choice/);
  for (const s of ['automation-execution-skill', 'self-healing-skill']) {
    assert.doesNotMatch(fs.readFileSync(path.join(REPO, '.claude', 'skills', s, 'SKILL.md'), 'utf8'), /Core-Automation-Code/);
  }
});
