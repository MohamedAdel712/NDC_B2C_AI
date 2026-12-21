// M-OLD1 caller classification (Revision 11.2.4 addendum §5, F17). The invocation matrix of old CLI
// command lines is exercised through the legacy parser, identical in every pre-Phase-4 commit.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { classify, legacyCommand, assertCaller } = require('../callerGuard');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-guard-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const tool = path.join(root, 'agentic-testing-tool');
  const entry = path.join(tool, 'platform_core', 'tools', 'run_manager', 'cli.js');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, '// tool\n');
  fs.mkdirSync(path.join(tool, '.upgrade'));
  const sha = crypto.createHash('sha256').update(fs.readFileSync(entry)).digest('hex');
  fs.writeFileSync(path.join(tool, '.install_manifest.json'), JSON.stringify({ entryPoints: { 'platform_core/tools/run_manager/cli.js': sha } }));
  const oldBin = path.join(root, 'old-clone', 'bin', 'agentic-testing.js');
  fs.mkdirSync(path.dirname(oldBin), { recursive: true });
  fs.writeFileSync(oldBin, '// old cli\n');
  fs.writeFileSync(path.join(root, 'old-clone', 'package.json'), JSON.stringify({ name: 'agentic-ai-testing-platform', version: '2.0.0' }));
  return { tool, entry, oldBin };
}

test('legacy command detection follows the legacy parser, not argv[2]', () => {
  assert.strictEqual(legacyCommand(['upgrade']), 'upgrade');
  assert.strictEqual(legacyCommand(['--target', 'X', 'upgrade']), 'upgrade');
  assert.strictEqual(legacyCommand(['-y', 'uninstall']), 'uninstall');
  assert.strictEqual(legacyCommand(['--json', '--dry-run', 'upgrade']), 'upgrade');
  assert.strictEqual(legacyCommand(['--tool-dir', 'upgrade', 'doctor']), 'doctor');
  assert.strictEqual(legacyCommand(['doctor', '--version']), '(info)');
});

test('invocation matrix: only positively classified callers pass', (t) => {
  const s = setup(t);
  const main = (f) => ({ filename: f });
  const c = (m, argv, opts) => classify({ toolRoot: s.tool, opts, main: m, argv: ['node', 'x', ...argv] }).ok;
  assert.strictEqual(c(main(s.oldBin), ['upgrade']), false, 'old upgrade');
  assert.strictEqual(c(main(s.oldBin), ['--target', 'X', 'upgrade']), false, 'old upgrade, flags first');
  assert.strictEqual(c(main(s.oldBin), ['-y', 'uninstall']), false, 'old uninstall');
  assert.strictEqual(c(main(s.oldBin), ['doctor']), true, 'old doctor is read-only');
  assert.strictEqual(c(main(s.oldBin), ['roots']), true, 'old roots is read-only');
  assert.strictEqual(c(undefined, ['upgrade']), false, 'node -e / REPL');
  assert.strictEqual(c(undefined, []), false, 'node -e without command words is still refused');
  assert.strictEqual(c(main(path.join(os.tmpdir(), 'wrapper.js')), ['doctor']), false, 'wrapper script');
  assert.strictEqual(c(main(s.entry), ['anything']), true, 'shipped, unmodified entry point');
  assert.strictEqual(c(undefined, ['upgrade'], { manager: { protocol: 2 } }), true, 'P1 protocol token');
  fs.appendFileSync(s.entry, '// modified\n');
  assert.strictEqual(c(main(s.entry), []), false, 'modified entry point');
  const custom = path.join(s.tool, 'platform_core', 'tools', 'custom.js');
  fs.writeFileSync(custom, '');
  assert.strictEqual(c(main(custom), []), false, 'custom tool');
});

test('the Write Guard hook is a shipped entry point: refused, it would allow every write', (t) => {
  const s = setup(t);
  const rel = 'platform_core/tools/automation_lifecycle/writeGuardHook.js';
  const hook = path.join(s.tool, ...rel.split('/'));
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '// hook\n');
  const mf = JSON.parse(fs.readFileSync(path.join(s.tool, '.install_manifest.json'), 'utf8'));
  mf.entryPoints[rel] = crypto.createHash('sha256').update(fs.readFileSync(hook)).digest('hex');
  fs.writeFileSync(path.join(s.tool, '.install_manifest.json'), JSON.stringify(mf));
  assert.strictEqual(classify({ toolRoot: s.tool, main: { filename: hook }, argv: ['node', hook] }).ok, true);
});

test('the Knowledge Source CLI is a shipped entry point: Stage 1 and 2 look-ups run through it', (t) => {
  const s = setup(t);
  const rel = 'platform_core/tools/knowledge_source/cli.js';
  const cli = path.join(s.tool, ...rel.split('/'));
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, '// cli\n');
  const mf = JSON.parse(fs.readFileSync(path.join(s.tool, '.install_manifest.json'), 'utf8'));
  mf.entryPoints[rel] = crypto.createHash('sha256').update(fs.readFileSync(cli)).digest('hex');
  fs.writeFileSync(path.join(s.tool, '.install_manifest.json'), JSON.stringify(mf));
  assert.strictEqual(classify({ toolRoot: s.tool, main: { filename: cli }, argv: ['node', cli] }).ok, true);
});

test('the guard is inactive on installations outside the protocol', (t) => {
  const s = setup(t);
  fs.rmSync(path.join(s.tool, '.upgrade'), { recursive: true });
  assert.doesNotThrow(() => assertCaller(s.tool, {}));
});
