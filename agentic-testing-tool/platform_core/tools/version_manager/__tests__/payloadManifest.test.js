'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const pm = require('../payloadManifest');
const { pathProblems, checkPaths } = require('../pathRules');

function tree(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-pm-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return root;
}
const META = { name: 'agentic-ai-testing-platform', version: '2.1.0', commit: 'abc1234' };

test('path rules: reserved names, trailing dot/space, ":", traversal, absolute, case collisions', () => {
  for (const ok of ['a.js', 'platform_core/tools/x.js', '.claude/skills/a/SKILL.md', 'console.js', 'com10.txt', 'auxiliary/a']) assert.deepStrictEqual(pathProblems(ok), [], ok);
  const bad = {
    'CON': /reserved/, 'dir/aux.js': /reserved/, 'nul.txt': /reserved/, 'COM1': /reserved/, 'lpt9.log': /reserved/,
    'trailingdot.': /dot or space/, 'space ': /dot or space/, 'a:stream': /alternate data stream/,
    '../x': /".." segment/, 'a/./b': /"\." segment/, '/abs': /absolute/, 'C:/x': /absolute/, 'a\\b': /backslash/,
    'a//b': /empty segment/, 'a\u0001b': /control character/, '': /empty path/,
  };
  for (const [p, why] of Object.entries(bad)) assert.ok(pathProblems(p).some((x) => why.test(x)), `${JSON.stringify(p)} → ${pathProblems(p)}`);
  assert.deepStrictEqual(checkPaths(['README.md', 'Readme.md', 'x']), ['README.md, Readme.md: differ only by case']);
});

test('build → verify round trip; the manifest never lists itself', (t) => {
  const root = tree(t, { 'a.txt': 'A', 'dir/b.txt': 'B', [pm.FILENAME]: '{}' });
  const m = pm.build({ root, files: pm.listFiles(root), meta: META });
  assert.strictEqual(m.schema, pm.SCHEMA);
  assert.deepStrictEqual(m.files.map((f) => f.path), ['a.txt', 'dir/b.txt']);
  assert.deepStrictEqual(pm.verify(root, m), { ok: true, missing: [], extra: [], changed: [], problems: [] });
});

test('verify names missing, extra and changed files; CRLF is a change (bytes, no normalisation)', (t) => {
  const root = tree(t, { 'a.txt': 'line\n', 'b.txt': 'B', 'c.txt': 'C' });
  const m = pm.build({ root, files: ['a.txt', 'b.txt', 'c.txt'], meta: META });
  fs.writeFileSync(path.join(root, 'a.txt'), 'line\r\n');
  fs.rmSync(path.join(root, 'b.txt'));
  fs.writeFileSync(path.join(root, 'extra.txt'), 'x');
  const r = pm.verify(root, m);
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual([r.missing, r.extra, r.changed], [['b.txt'], ['extra.txt'], ['a.txt']]);
  assert.match(pm.describe(r), /missing: b\.txt.*not in the manifest: extra\.txt.*changed: a\.txt/);
});

test('verify: a case-renamed file is missing + extra, never equal', (t) => {
  // Two separate trees, never a rename: NTFS name tunnelling can restore a renamed file's old case.
  const m = pm.build({ root: tree(t, { 'README.md': 'r' }), files: ['README.md'], meta: META });
  const root = tree(t, { 'Readme.md': 'r' });
  const r = pm.verify(root, m);
  assert.deepStrictEqual([r.ok, r.missing, r.extra], [false, ['README.md'], ['Readme.md']]);
});

test('validate: specific errors for a malformed manifest', () => {
  const p = pm.validate({ schema: 'x', name: '', version: '1.0', files: [{ path: 'CON', sha256: 'zz', size: -1 }, { path: 'CON', sha256: 'a'.repeat(64), size: 1 }, { path: pm.FILENAME, sha256: 'a'.repeat(64), size: 1 }] });
  for (const why of [/schema must be/, /name is missing/, /version "1.0"/, /CON: listed twice/, /sha256 must be/, /size must be/, /reserved/, /must not list itself/]) {
    assert.ok(p.some((x) => why.test(x)), `${why} in ${p.join(' | ')}`);
  }
  assert.throws(() => pm.build({ root: os.tmpdir(), files: [], meta: { name: 'x', version: 'bad' } }), (e) => e.code === 'MANIFEST_INVALID');
});

test('listFiles refuses a junction or symlink instead of following it', (t) => {
  const root = tree(t, { 'real/a.txt': 'a' });
  try { fs.symlinkSync(path.join(root, 'real'), path.join(root, 'link'), 'junction'); } catch { t.skip('cannot create a junction here'); return; }
  assert.throws(() => pm.listFiles(root), (e) => e.code === 'MANIFEST_INVALID' && /link is a symbolic link or junction/.test(e.message));
});
