// U2, U3 and BD8 rules (Phase 4), failing before and passing after the change.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { planSkillInstall } = require('../fragments');
const { applyPlan } = require('../apply');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

test('U3 skill truth table: absent / identical / unmodified-since-install / customised / --force', () => {
  const base = { name: 'x', sourceContent: 'v2' };
  assert.strictEqual(planSkillInstall({ ...base, currentContent: null }).action, 'copy');
  assert.strictEqual(planSkillInstall({ ...base, currentContent: 'v2' }).action, 'skip-identical');
  const unmodified = planSkillInstall({ ...base, currentContent: 'v1', installedHash: sha('v1'), currentHash: sha('v1') });
  assert.strictEqual(unmodified.action, 'replace-unmodified');
  assert.strictEqual(unmodified.expectSha, sha('v1'));
  assert.strictEqual(planSkillInstall({ ...base, currentContent: 'mine', installedHash: sha('v1'), currentHash: sha('mine') }).action, 'write-new-alongside');
  assert.strictEqual(planSkillInstall({ ...base, currentContent: 'mine', installedHash: null, currentHash: sha('mine') }).action, 'write-new-alongside');
  assert.strictEqual(planSkillInstall({ ...base, currentContent: 'mine', force: true, currentHash: sha('mine') }).action, 'overwrite');
});

test('BD8: an existing SKILL.md.new is never overwritten; --force keeps the previous SKILL.md', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-bd8-'));
  // Windows may still hold a just-killed process's file briefly (ENOTEMPTY); a leftover temp folder is harmless.
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* left for the OS temp cleanup */ } });
  const src = path.join(root, 'src.md');
  fs.writeFileSync(src, 'shipped');
  const dir = path.join(root, '.claude', 'skills', 'x');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md.new'), 'my merge in progress');
  fs.writeFileSync(path.join(dir, 'SKILL.md'), 'customised');
  const plan = {
    toolRoot: root, toolDir: 't', targetRoot: root, mode: 'brownfield', gitMode: 'off', notes: [], warnings: [],
    operations: [
      { op: 'copy-file', from: src, to: path.join(dir, 'SKILL.md.new'), skillAction: 'write-new-alongside' },
      { op: 'copy-file', from: src, to: path.join(dir, 'SKILL.md'), skillAction: 'overwrite' },
    ],
  };
  applyPlan(plan, { now: new Date(0) });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'SKILL.md.new'), 'utf8'), 'my merge in progress');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'SKILL.md.new-1'), 'utf8'), 'shipped');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'SKILL.md.previous-1'), 'utf8'), 'customised');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), 'shipped');
});

test('U2 and U4: a plan over an existing installation keeps the config and never emits replace-dir', (t) => {
  const { buildPlan } = require('../plan');
  const REPO = path.resolve(__dirname, '..', '..', '..', '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-u2-'));
  // Windows may still hold a just-killed process's file briefly (ENOTEMPTY); a leftover temp folder is harmless.
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* left for the OS temp cleanup */ } });
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"h"}');
  const tool = path.join(root, 'agentic-testing-tool');
  for (const d of ['platform_core', 'workflows_and_pipelines']) fs.mkdirSync(path.join(tool, d), { recursive: true });
  fs.writeFileSync(path.join(tool, 'platform.config.json'), '{"edited":true}');
  const plan = buildPlan({ packageRoot: REPO, targetRoot: root });
  const ops = plan.operations.map((o) => o.op);
  assert.ok(ops.includes('swap-dirs'));
  assert.ok(!ops.includes('replace-dir'));
  assert.ok(!ops.includes('rewrite-config') && !ops.includes('write-config'));
  assert.ok(plan.notes.some((n) => n.includes('kept byte-for-byte')));
});

test('a half-present payload is refused instead of guessed at', (t) => {
  const { buildPlan } = require('../plan');
  const REPO = path.resolve(__dirname, '..', '..', '..', '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-half-'));
  // Windows may still hold a just-killed process's file briefly (ENOTEMPTY); a leftover temp folder is harmless.
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* left for the OS temp cleanup */ } });
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"h"}');
  fs.mkdirSync(path.join(root, 'agentic-testing-tool', 'platform_core'), { recursive: true });
  assert.throws(() => buildPlan({ packageRoot: REPO, targetRoot: root }), /interrupted or damaged/);
});
