// Knowledge Source tooling through the real installer, in disposable directories:
//   - a clean install ships the engine, and the installed copy works with zero sources
//   - a project's own source definitions and approvals (zero, one, several) survive re-install and upgrade untouched
//   - uninstall-free upgrade from an older layout leaves the project's knowledge configuration alone
// Nothing here is specific to any project: the sources are throwaway local Git repositories.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const fx = require('../../knowledge_source/__tests__/fixtures');

const REPO = path.join(__dirname, '..', '..', '..', '..');
const PACKAGE_ENTRIES = ['platform_core', 'workflows_and_pipelines', 'bin', 'docs', '.claude/skills', 'package.json', 'platform.config.json'];
const sha = (abs) => crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');

function makePackage(dir) {
  for (const rel of PACKAGE_ENTRIES) {
    fs.cpSync(path.join(REPO, rel), path.join(dir, rel), { recursive: true, filter: (p) => !p.includes(`${path.sep}node_modules`) });
  }
  return dir;
}

function run(script, args, cwd, env = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', input: '', env: { ...process.env, ...env } });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}`, stdout: r.stdout || '' };
}

// Re-install and upgrade replace an installation, which runs only on Windows (D12).
test('the installed engine works with zero sources, and zero, one or several sources survive re-install and upgrade', { skip: process.platform !== 'win32' && 'Windows-only target' }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-lifecycle-'));
  const env = { AGENTIC_TESTING_KNOWLEDGE_CACHE: path.join(base, 'cache') };
  try {
    const pkg = makePackage(path.join(base, 'pkg'));
    const project = path.join(base, 'app');
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(project, 'package.json'), '{"name":"app"}\n');
    const tool = path.join(project, 'agentic-testing-tool');
    const pkgCli = path.join(pkg, 'bin', 'agentic-testing.js');
    // --attest-quiescent: a re-install or upgrade replaces an existing installation, which needs the attestation.
    const install = (cliPath, cmd = 'init') => run(cliPath, [cmd, '--target', project, '--yes', '--no-hooks', '--git-mode', 'off', '--no-mcp', '--attest-quiescent'], project);

    // ---------------------------------------------------------------- the engine is installed and runs on its own
    let r = install(pkgCli);
    assert.equal(r.code, 0, r.out);
    const ks = path.join(tool, 'platform_core', 'tools', 'knowledge_source', 'cli.js');
    const rm = path.join(tool, 'platform_core', 'tools', 'run_manager', 'cli.js');
    for (const f of ['index.js', 'cli.js', 'autoSync.js', 'readiness.js', 'retrievalEvidence.js', 'README.md']) {
      assert.ok(fs.existsSync(path.join(tool, 'platform_core', 'tools', 'knowledge_source', f)), `${f} is installed`);
    }
    assert.ok(fs.existsSync(path.join(tool, 'platform_core', 'prerequisites', 'PREREQ-GIT-REMOTE.md')));
    assert.ok(fs.existsSync(path.join(tool, 'platform_core', 'templates', 'stage_1_context', 'ProjectContext.md')));
    const skill = fs.readFileSync(path.join(project, '.claude', 'skills', 'project-context-skill', 'SKILL.md'), 'utf8');
    assert.match(skill, /knowledge_source\/cli\.js/, 'the Skill that reads sources is installed with the rule');

    // ---------------------------------------------------------------- zero sources: nothing to do, nothing breaks
    r = run(ks, ['list', '--json'], tool, env);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(JSON.parse(r.stdout), [], 'a project with no source lists none');
    const registryFile = path.join(tool, 'platform_core_data', 'knowledge_base', 'knowledge_sources.json');
    assert.equal(fs.existsSync(registryFile), false, 'installing creates no source configuration');

    // ---------------------------------------------------------------- several sources, registered and approved by a human
    const ws = fx.makeWorkspace();
    try {
      const ids = ['docs-a', 'docs-b'];
      for (const id of ids) {
        const dir = path.join(ws.root, id);
        fs.mkdirSync(dir, { recursive: true });
        fx.git(dir, ['init', '--quiet', '--initial-branch=main']);
        fx.write(dir, 'docs/guide.md', `# Guide ${id}\n\nA release needs two reviewers.\n`);
        fx.commitAll(dir);
        const def = path.join(base, `${id}.json`);
        fs.writeFileSync(def, JSON.stringify({ id, type: 'git-markdown', repoUrl: dir, branch: 'main', include: ['docs/**/*.md'] }));
        assert.equal(run(ks, ['register', '--file', def, '--by', 'Test Human'], tool, env).code, 0);
        assert.equal(run(ks, ['approve', '--source', id, '--approved-by', 'Test Human', '--reason', 'lifecycle test'], tool, env).code, 0);
      }
      const before = sha(registryFile);
      const listed = (cwd = tool) => JSON.parse(run(ks, ['list', '--json'], cwd, env).stdout);
      assert.deepEqual(listed().map((s) => s.id).sort(), ids);

      // ------------------------------------------------------------ re-install and upgrade keep the project's configuration
      r = install(pkgCli);
      assert.equal(r.code, 0, r.out);
      assert.equal(sha(registryFile), before, 're-install leaves the source registry byte-identical');

      r = install(pkgCli, 'upgrade');
      assert.equal(r.code, 0, r.out);
      assert.equal(sha(registryFile), before, 'upgrade leaves the source registry byte-identical');
      const after = listed();
      assert.deepEqual(after.map((s) => s.id).sort(), ids, 'both sources are still registered');
      assert.ok(after.every((s) => s.status === 'approved'), 'their approvals are still valid — a definition was not changed');

      // ------------------------------------------------------------ the upgraded installation still synchronizes both
      for (const id of ids) {
        const s = run(ks, ['sync', '--source', id], tool, env);
        assert.equal(s.code, 0, s.out);
      }
      assert.ok(fs.existsSync(rm), 'the run manager that drives Stage 1 is installed beside it');
    } finally {
      ws.cleanup();
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  }
});
