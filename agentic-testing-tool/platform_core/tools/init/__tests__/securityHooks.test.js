// Security Hook installation: init merges ONLY the platform's Write Guard registration into the target project's
// .claude/settings.json, after explicit approval, idempotently, portably — and never clobbers, never guesses.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const hooks = require('../securityHooks');

const PACKAGE_ROOT = path.join(__dirname, '..', '..', '..', '..');
const BIN = path.join(PACKAGE_ROOT, 'bin', 'agentic-testing.js');
const CMD = 'node "$CLAUDE_PROJECT_DIR/agentic-testing-tool/platform_core/tools/automation_lifecycle/writeGuardHook.js"';

function workspace({ withScript = true, toolDir = 'agentic-testing-tool' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-hooks-'));
  const target = path.join(root, 'app');
  const tool = path.join(target, toolDir);
  fs.mkdirSync(target, { recursive: true });
  if (withScript) {
    const script = path.join(tool, hooks.GUARD_SCRIPT_REL);
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, 'process.stdin.resume(); process.stdin.on("end", () => process.exit(0));\n');
  }
  const settings = path.join(target, '.claude', 'settings.json');
  return {
    root, target, tool, settings,
    write: (content) => { fs.mkdirSync(path.dirname(settings), { recursive: true }); fs.writeFileSync(settings, content); },
    read: () => (fs.existsSync(settings) ? fs.readFileSync(settings, 'utf8') : null),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

const plan = (w) => hooks.planHookInstall({ targetRoot: w.target, toolRoot: w.tool });
const apply = (w, p) => hooks.applyHookPlan(p, { targetRoot: w.target, toolRoot: w.tool });
const reg = (command, matcher = hooks.MATCHER) => ({ matcher, hooks: [{ type: 'command', command }] });

test('fresh project without .claude/settings.json: creates exactly the platform registration', () => {
  const w = workspace();
  try {
    const p = plan(w);
    assert.equal(p.action, 'create');
    assert.equal(p.status, 'missing');
    assert.equal(w.read(), null, 'planning writes nothing');
    const r = apply(w, p);
    assert.ok(r.ok, r.message);
    assert.deepEqual(JSON.parse(w.read()), { hooks: { PreToolUse: [reg(CMD)] } });
    assert.equal(plan(w).action, 'none');
  } finally { w.cleanup(); }
});

test('existing settings and hooks are preserved; only the platform entry is appended', () => {
  const w = workspace();
  try {
    const original = {
      permissions: { allow: ['Bash(npm test)'] },
      model: 'x',
      hooks: {
        PreToolUse: [reg('echo user-pre', 'Bash')],
        PostToolUse: [reg('echo user-post', 'Write')],
      },
    };
    w.write(`${JSON.stringify(original, null, 4).split('\n').join('\r\n')}\r\n`);
    const p = plan(w);
    assert.equal(p.action, 'add');
    assert.ok(apply(w, p).ok);
    const text = w.read();
    assert.ok(!/(?<!\r)\n/.test(text), 'CRLF preserved throughout');
    assert.ok(text.includes('\r\n    "permissions"'), '4-space indent preserved');
    const after = JSON.parse(text);
    assert.deepEqual(after.permissions, original.permissions);
    assert.equal(after.model, 'x');
    assert.deepEqual(after.hooks.PostToolUse, original.hooks.PostToolUse);
    assert.deepEqual(after.hooks.PreToolUse[0], original.hooks.PreToolUse[0]);
    assert.deepEqual(after.hooks.PreToolUse[1], reg(CMD));
    assert.deepEqual(Object.keys(after), Object.keys(original), 'key order unchanged');
  } finally { w.cleanup(); }
});

test('repeated initialization is idempotent — no duplicate registration, no rewrite', () => {
  const w = workspace();
  try {
    assert.ok(apply(w, plan(w)).ok);
    const once = w.read();
    const mtime = fs.statSync(w.settings).mtimeMs;
    for (let i = 0; i < 3; i += 1) {
      const p = plan(w);
      assert.equal(p.action, 'none');
      assert.ok(apply(w, p).ok);
    }
    assert.equal(w.read(), once);
    assert.equal(fs.statSync(w.settings).mtimeMs, mtime);
  } finally { w.cleanup(); }
});

test('duplicate identical registrations are detected and de-duplicated (one kept)', () => {
  const w = workspace();
  try {
    w.write(JSON.stringify({ hooks: { PreToolUse: [reg(CMD), reg('echo keep', 'Bash'), reg(CMD)] } }, null, 2));
    const v = hooks.verifyInstallation({ targetRoot: w.target, toolRoot: w.tool });
    assert.equal(v.duplicates, 1);
    assert.equal(v.configValid, false);
    const p = plan(w);
    assert.equal(p.action, 'dedupe');
    assert.ok(apply(w, p).ok);
    assert.deepEqual(JSON.parse(w.read()).hooks.PreToolUse, [reg(CMD), reg('echo keep', 'Bash')]);
  } finally { w.cleanup(); }
});

test('invalid settings JSON is refused, never treated as empty, never modified', () => {
  const w = workspace();
  try {
    const bad = '{ "hooks": { "PreToolUse": [ ,,, }';
    w.write(bad);
    const p = plan(w);
    assert.equal(p.action, 'refuse');
    assert.equal(p.status, 'invalid-json');
    assert.equal(apply(w, p).ok, false);
    assert.equal(w.read(), bad);
    const v = hooks.verifyInstallation({ targetRoot: w.target, toolRoot: w.tool });
    assert.equal(v.fileStatus, 'invalid-json');
    assert.equal(v.ok, false);
  } finally { w.cleanup(); }
});

test('wrong-shaped hooks block is refused', () => {
  const w = workspace();
  try {
    w.write(JSON.stringify({ hooks: { PreToolUse: { matcher: 'x' } } }));
    assert.equal(plan(w).status, 'invalid-shape');
    assert.equal(plan(w).action, 'refuse');
  } finally { w.cleanup(); }
});

test('conflicting registrations are reported, never overwritten', () => {
  const cases = [
    ['other event', { PostToolUse: [reg(CMD)] }],
    ['narrower matcher', { PreToolUse: [reg(CMD, 'Write')] }],
    ['wrapper command', { PreToolUse: [reg(`bash -c '${CMD}' || true`)] }],
  ];
  for (const [name, h] of cases) {
    const w = workspace();
    try {
      const content = JSON.stringify({ hooks: h }, null, 2);
      w.write(content);
      const p = plan(w);
      assert.equal(p.action, 'refuse', name);
      assert.equal(p.status, 'conflict', name);
      assert.ok(p.problems.length, name);
      assert.equal(apply(w, p).ok, false, name);
      assert.equal(w.read(), content, `${name}: unchanged`);
    } finally { w.cleanup(); }
  }
});

test("a registration pointing at ANOTHER installation's live script is a conflict", () => {
  const w = workspace();
  try {
    const other = path.join(w.target, 'other-tool', hooks.GUARD_SCRIPT_REL);
    fs.mkdirSync(path.dirname(other), { recursive: true });
    fs.writeFileSync(other, '');
    w.write(JSON.stringify({ hooks: { PreToolUse: [reg(`node "$CLAUDE_PROJECT_DIR/other-tool/${hooks.GUARD_SCRIPT_REL}"`)] } }));
    const p = plan(w);
    assert.equal(p.status, 'conflict');
    assert.match(p.problems[0], /another installation/);
  } finally { w.cleanup(); }
});

test('relocated installation: a registration to a vanished script is updated in place after approval', () => {
  const w = workspace();
  try {
    const stale = `node "$CLAUDE_PROJECT_DIR/old-tool-dir/${hooks.GUARD_SCRIPT_REL}"`;
    w.write(JSON.stringify({ hooks: { PreToolUse: [{ matcher: hooks.MATCHER, hooks: [{ type: 'command', command: stale, timeout: 30 }] }] } }, null, 2));
    const p = plan(w);
    assert.equal(p.action, 'update');
    assert.equal(p.status, 'outdated');
    assert.ok(hooks.renderHookPlan(p).includes(`- `), 'diff is shown');
    assert.ok(apply(w, p).ok);
    const h = JSON.parse(w.read()).hooks.PreToolUse[0].hooks[0];
    assert.equal(h.command, CMD);
    assert.equal(h.timeout, 30, 'other keys on the hook preserved');
  } finally { w.cleanup(); }
});

test('missing Platform installation: nothing is written, doctor reports not executable', () => {
  const w = workspace({ withScript: false });
  try {
    const p = plan(w);
    assert.equal(p.scriptExists, false);
    const r = apply(w, p);
    assert.equal(r.ok, false);
    assert.match(r.message, /does not exist/);
    assert.equal(w.read(), null);
    const v = hooks.verifyInstallation({ targetRoot: w.target, toolRoot: w.tool });
    assert.equal(v.installed, false);
    assert.equal(v.executable, false);
  } finally { w.cleanup(); }
});

test('settings changed between plan and approval: refused, the newer file kept', () => {
  const w = workspace();
  try {
    w.write('{}\n');
    const p = plan(w);
    w.write('{"model":"changed"}\n');
    const r = apply(w, p);
    assert.equal(r.ok, false);
    assert.equal(w.read(), '{"model":"changed"}\n');
  } finally { w.cleanup(); }
});

test('failed write preserves the original settings', () => {
  const w = workspace();
  try {
    w.write('{"keep":true}\n');
    const p = plan(w);
    const failingFs = { ...fs, renameSync: () => { throw new Error('disk full'); } };
    const r = hooks.applyHookPlan(p, { targetRoot: w.target, toolRoot: w.tool, fs: failingFs });
    assert.equal(r.ok, false);
    assert.equal(w.read(), '{"keep":true}\n');
    assert.deepEqual(fs.readdirSync(path.dirname(w.settings)), ['settings.json'], 'temp file cleaned up');
  } finally { w.cleanup(); }
});

test('portable paths: Windows and POSIX tool roots yield the same $CLAUDE_PROJECT_DIR-relative command', () => {
  const win = hooks.expectedRegistration({ targetRoot: path.win32.join('C:\\', 'work', 'app'), toolRoot: path.win32.join('C:\\', 'work', 'app', 'qa tool') });
  const nix = hooks.expectedRegistration({ targetRoot: '/home/u/app', toolRoot: '/home/u/app/qa tool' });
  if (process.platform === 'win32') {
    assert.equal(win.command, `node "$CLAUDE_PROJECT_DIR/qa tool/${hooks.GUARD_SCRIPT_REL}"`);
  }
  for (const r of [win, nix].filter((x) => x.ok)) {
    assert.ok(!r.command.includes('\\'), 'no backslashes');
    assert.ok(!/[A-Za-z]:\//.test(r.command) && !r.command.includes('/home/'), 'no machine-specific absolute path');
  }
  // Self-hosted (the tool IS the project) → no tool-dir segment.
  assert.equal(hooks.expectedRegistration({ targetRoot: '/p', toolRoot: '/p' }).command, `node "$CLAUDE_PROJECT_DIR/${hooks.GUARD_SCRIPT_REL}"`);
  // Unsafe characters in the tool folder name are refused, not shell-interpolated.
  assert.equal(hooks.expectedRegistration({ targetRoot: '/p', toolRoot: '/p/$(rm)' }).ok, false);
  // An equivalent absolute registration to THIS install is "outdated" (non-portable), fixable to the portable form.
  const w = workspace();
  try {
    w.write(JSON.stringify({ hooks: { PreToolUse: [reg(`node "${path.join(w.tool, hooks.GUARD_SCRIPT_REL)}"`)] } }));
    assert.equal(plan(w).action, 'update');
  } finally { w.cleanup(); }
});

test('cross-drive tool root (Windows) cannot be portable and is refused', { skip: process.platform !== 'win32' }, () => {
  const r = hooks.expectedRegistration({ targetRoot: 'C:\\app', toolRoot: 'D:\\tool' });
  assert.equal(r.ok, false);
});

test('doctor verification: installed, valid, executable, unique, points at this installation', () => {
  const w = workspace();
  try {
    assert.ok(apply(w, plan(w)).ok);
    const v = hooks.verifyInstallation({ targetRoot: w.target, toolRoot: w.tool });
    assert.equal(v.installed, true);
    assert.equal(v.configValid, true);
    assert.equal(v.executable, true, v.executableDetail);
    assert.equal(v.duplicates, 0);
    assert.equal(v.pointsToInstallation, true);
    assert.equal(v.ok, true);
    // A broken script is reported as not executable — and verification runs only the platform's own script.
    fs.writeFileSync(path.join(w.tool, hooks.GUARD_SCRIPT_REL), 'process.exit(3)\n');
    const broken = hooks.verifyInstallation({ targetRoot: w.target, toolRoot: w.tool });
    assert.equal(broken.executable, false);
    assert.equal(broken.ok, false);
  } finally { w.cleanup(); }
});

test('verification never executes a command found in settings', () => {
  const w = workspace();
  try {
    const marker = path.join(w.root, 'pwned');
    w.write(JSON.stringify({ hooks: { PreToolUse: [reg(`node -e "require('fs').writeFileSync('${marker.split(path.sep).join('/')}','x')" ${hooks.GUARD_SCRIPT_REL}`)] } }));
    const calls = [];
    hooks.verifyInstallation({ targetRoot: w.target, toolRoot: w.tool, exec: (cmd, args) => { calls.push([cmd, ...args]); } });
    assert.deepEqual(calls, [['node', path.join(w.tool, hooks.GUARD_SCRIPT_REL).split(path.sep).join('/')]]);
    assert.equal(fs.existsSync(marker), false);
  } finally { w.cleanup(); }
});

// --- CLI: init approval flow (real install into a temp project; stdin is not a TTY here) ---

function cliInit(target, extra) {
  return spawnSync(process.execPath, [BIN, 'init', '--target', target, '--yes', '--no-mcp', '--git-mode', 'off', '--skills', 'none', ...extra], { encoding: 'utf8', input: '' });
}

test('init --yes alone never installs hooks (approval is separate); project settings unchanged', () => {
  const w = workspace({ withScript: false });
  try {
    fs.writeFileSync(path.join(w.target, 'package.json'), '{"name":"app"}');
    w.write('{"model":"mine"}\n');
    const r = cliInit(w.target, []);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Security Hooks: installation skipped/);
    assert.match(r.stdout, /Exact diff:/);
    assert.equal(w.read(), '{"model":"mine"}\n');
  } finally { w.cleanup(); }
});

test('init --no-hooks: skipped and reported', () => {
  const w = workspace({ withScript: false });
  try {
    fs.writeFileSync(path.join(w.target, 'package.json'), '{"name":"app"}');
    const r = cliInit(w.target, ['--no-hooks']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /installation skipped \(--no-hooks\)/);
    assert.equal(w.read(), null);
  } finally { w.cleanup(); }
});

// The re-run is a re-install, which replaces an installation: Windows only (D12).
test('init --install-hooks: installs, verifies; re-run is a no-op; doctor reports OK', { skip: process.platform !== 'win32' && 'Windows-only target' }, () => {
  const w = workspace({ withScript: false });
  try {
    fs.writeFileSync(path.join(w.target, 'package.json'), '{"name":"app"}');
    w.write(JSON.stringify({ hooks: { PreToolUse: [reg('echo mine', 'Bash')] } }, null, 2));
    const r = cliInit(w.target, ['--install-hooks']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Security Hooks installed and verified/);
    const after = JSON.parse(w.read());
    assert.equal(after.hooks.PreToolUse.length, 2);
    assert.deepEqual(after.hooks.PreToolUse[0], reg('echo mine', 'Bash'));

    const again = cliInit(w.target, ['--install-hooks', '--attest-quiescent']); // a re-install replaces the installation
    assert.match(again.stdout, /already installed and correct/);
    assert.equal(JSON.parse(w.read()).hooks.PreToolUse.length, 2);

    const doc = spawnSync(process.execPath, [BIN, 'security-hooks', 'status', '--target', w.target, '--json'], { encoding: 'utf8' });
    assert.equal(doc.status, 0, doc.stdout + doc.stderr);
    const rep = JSON.parse(doc.stdout);
    assert.equal(rep.ok, true);
    assert.equal(rep.pointsToInstallation, true);
  } finally { w.cleanup(); }
});

test('security-hooks install without --yes in a non-interactive shell writes nothing', () => {
  const w = workspace({ withScript: false });
  try {
    fs.writeFileSync(path.join(w.target, 'package.json'), '{"name":"app"}');
    assert.equal(cliInit(w.target, ['--no-hooks']).status, 0);
    const r = spawnSync(process.execPath, [BIN, 'security-hooks', 'install', '--target', w.target], { encoding: 'utf8', input: '' });
    assert.match(r.stdout, /installation skipped/);
    assert.equal(w.read(), null);
  } finally { w.cleanup(); }
});

test('self-hosted workspace (the tool is the project): correct settings are never modified by planning or verification', () => {
  const w = workspace({ toolDir: '.' });
  try {
    assert.ok(apply(w, plan(w)).ok);
    assert.deepEqual(JSON.parse(w.read()), { hooks: { PreToolUse: [reg(`node "$CLAUDE_PROJECT_DIR/${hooks.GUARD_SCRIPT_REL}"`)] } });
    const before = crypto.createHash('sha256').update(fs.readFileSync(w.settings)).digest('hex');
    const p = plan(w);
    assert.equal(p.action, 'none');
    assert.equal(p.status, 'installed');
    hooks.verifyInstallation({ targetRoot: w.target, toolRoot: w.tool, exec: () => {} });
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(w.settings)).digest('hex'), before);
  } finally { w.cleanup(); }
});

test('the real Write Guard keeps its behavior when invoked through the installed command form', () => {
  // Non-writing tool → allowed (exit 0). Enforcement semantics themselves are covered by placementEnforcement.test.js.
  const out = execFileSync('node', [path.join(PACKAGE_ROOT, hooks.GUARD_SCRIPT_REL)], { input: JSON.stringify({ tool_name: 'Read', tool_input: {} }) });
  assert.equal(String(out), '');
});
