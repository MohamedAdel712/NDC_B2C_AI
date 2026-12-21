// Developer handover of 2026-11-30 (baseline c01897c): W2 version store integrity and W1 intake wording.
//   W2a stored files are read-only; nothing else is.   W2b doctor verifies every stored version.
//   W2c `doctor --replace-damaged --from <tgz>`: verified, journalled, recoverable replacement.
// Real release artifacts of this working tree; the CLI is driven as a user drives it.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const { releaseMaker, NPM } = require('./realRelease');
const store = require('../store');
const state = require('../state');
const ex = require('../extract');
const replace = require('../replace');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BIN = path.join(REPO, 'bin', 'agentic-testing.js');
const WIN = process.platform === 'win32';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-int-'));
test.after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const release = releaseMaker(work);
let R = null;
const rel = () => R || (R = { v210: release('2.1.0'), v220: release('2.2.0'), v300: release('3.0.0', { upgradeFrom: '>=2.0.0 <4.0.0' }) });

const run = (args) => spawnSync(process.execPath, [BIN, ...args], { cwd: work, encoding: 'utf8', windowsHide: true, timeout: 300000, input: '' });
const ok = (r) => { assert.strictEqual(r.status, 0, r.stdout + r.stderr); return r; };
const files = (dir) => { const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(p); } }; walk(dir); return out; };
const readOnly = (f) => (fs.statSync(f).mode & 0o200) === 0;
function tree(dir) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const f of files(dir).sort()) out[path.relative(dir, f)] = sha(fs.readFileSync(f));
  return out;
}
function installed(name) {
  const host = path.join(work, name);
  fs.mkdirSync(host);
  fs.writeFileSync(path.join(host, 'package.json'), '{"name":"host","version":"1.0.0"}\n');
  ok(run(['init', '--target', host, '--yes', '--no-mcp', '--git-mode', 'off', '--from', rel().v210]));
  return { host, tool: path.join(host, 'agentic-testing-tool') };
}
/** A deliberate edit of a stored file: clear the read-only attribute first, as a person would. */
function damage(tool, version, rel1 = 'README.md') {
  const f = path.join(store.storeDir(tool), version, 'package', ...rel1.split('/'));
  fs.chmodSync(f, 0o644);
  fs.appendFileSync(f, '\nedited\n');
}

test('W2a: every file in a stored version is read-only; manager.json, the live tree, state, manifest and project files are not', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('ro');
  store.add(tool, rel().v220);
  for (const v of ['2.1.0', '2.2.0']) {
    const all = files(path.join(store.storeDir(tool), v));
    assert.ok(all.length > 50, v);
    assert.deepStrictEqual(all.filter((f) => !readOnly(f)), [], `${v}: every stored file is read-only`);
  }
  const writable = [path.join(store.storeDir(tool), 'manager.json'), path.join(tool, '.version-state.json'), path.join(tool, '.install_manifest.json'), path.join(tool, 'platform.config.json'), path.join(tool, 'agentic-testing.js'), path.join(host, 'package.json'),
    ...files(path.join(tool, 'platform_core')).slice(0, 200), ...files(path.join(tool, 'workflows_and_pipelines')).slice(0, 50), ...(fs.existsSync(path.join(host, '.claude')) ? files(path.join(host, '.claude')) : [])];
  assert.deepStrictEqual(writable.filter(readOnly), [], 'nothing outside .versions/<v>/ is read-only');
  // Accidental edits fail; on Windows a rename over a stored file fails too.
  const f = path.join(store.storeDir(tool), '2.2.0', 'package', 'README.md');
  assert.throws(() => fs.writeFileSync(f, 'x'), (e) => ['EPERM', 'EACCES'].includes(e.code));
  assert.throws(() => fs.appendFileSync(f, 'x'), (e) => ['EPERM', 'EACCES'].includes(e.code));
  if (WIN) {
    const other = path.join(work, 'over.txt');
    fs.writeFileSync(other, 'x');
    assert.throws(() => fs.renameSync(other, f), (e) => e.code === 'EPERM');
  }
  ok(run(['doctor', '--target', host]));
  // prune still removes a read-only version.
  ok(run(['prune', '--keep', '0', '--yes', '--target', host]));
  assert.ok(!fs.existsSync(path.join(store.storeDir(tool), '2.2.0')));
});

test('W2a: a read-only staging leftover is removed by the next addition; an interrupted replacement is kept', () => {
  const sd = fs.mkdtempSync(path.join(work, 'inc-'));
  const left = path.join(sd, ex.INCOMING, 'x-old', 'package');
  fs.mkdirSync(left, { recursive: true });
  fs.writeFileSync(path.join(left, 'f.js'), 'x');
  fs.chmodSync(path.join(left, 'f.js'), 0o444);
  fs.mkdirSync(path.join(sd, ex.INCOMING, 'replace-2.2.0-aside-abcd'));
  fs.writeFileSync(path.join(sd, ex.INCOMING, 'replace-2.2.0.json'), '{}');
  ex.cleanIncoming(sd);
  assert.deepStrictEqual(fs.readdirSync(path.join(sd, ex.INCOMING)).sort(), ['replace-2.2.0-aside-abcd', 'replace-2.2.0.json']);
});

test('W2a: a folder whose files cannot be made read-only gives a warning, not a failure', () => {
  const w = store.protectFiles(path.join(work, 'does-not-exist'));
  assert.match(w, /could not be made read-only/);
  assert.strictEqual(store.protectFiles(fs.mkdtempSync(path.join(work, 'empty-'))), null);
});

test('W2b: doctor warns for every damaged stored version (active, previous, other), naming it and the recovery', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('tamper');
  store.add(tool, rel().v220);
  store.add(tool, rel().v300);
  state.append(tool, { kind: 'reconcile', from: '2.2.0', to: '2.1.0', txid: null, at: new Date().toISOString() }); // previous = 2.2.0
  let d = ok(run(['doctor', '--target', host])).stdout;
  assert.doesNotMatch(d, /fails verification/);
  for (const v of ['2.1.0', '2.2.0', '3.0.0']) damage(tool, v);
  d = ok(run(['doctor', '--target', host])).stdout;
  assert.match(d, /WARNING: the stored 2\.1\.0 \(active, version manager\) fails verification.*install another release first/);
  assert.match(d, /WARNING: the stored 2\.2\.0 \(previous\) fails verification.*doctor --replace-damaged --from <the 2\.2\.0 \.tgz>/);
  assert.match(d, /WARNING: the stored 3\.0\.0 fails verification.*doctor --replace-damaged --from <the 3\.0\.0 \.tgz>/);
  assert.match(d, /Installation OK\. \d+ version-management warning/);
});

test('W2c: --replace-damaged replaces a damaged copy with the same build; read-only again; history recorded; data untouched', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('replace');
  store.add(tool, rel().v220);
  fs.mkdirSync(path.join(tool, 'platform_core_data', 'modules'), { recursive: true });
  fs.writeFileSync(path.join(tool, 'platform_core_data', 'modules', 'note.md'), 'project data\n');
  const data = tree(path.join(tool, 'platform_core_data'));
  const before = state.read(tool);
  // Not damaged: nothing to do.
  assert.match(ok(run(['doctor', '--replace-damaged', '--from', rel().v220, '--target', host])).stdout, /verifies; nothing to replace/);
  damage(tool, '2.2.0', 'platform_core/tools/version_manager/semver.js');
  assert.ok(!store.verify(tool, '2.2.0').ok);
  assert.match(run(['doctor', '--replace-damaged', '--target', host]).stderr, /needs --from/);
  const r = ok(run(['doctor', '--replace-damaged', '--from', rel().v220, '--target', host]));
  assert.match(r.stdout, /Replaced the damaged stored 2\.2\.0 with a verified copy of the same build/);
  assert.ok(store.verify(tool, '2.2.0').ok);
  assert.deepStrictEqual(files(path.join(store.storeDir(tool), '2.2.0')).filter((f) => !readOnly(f)), [], 'the new copy is protected');
  assert.deepStrictEqual(fs.readdirSync(path.join(store.storeDir(tool), ex.INCOMING)).filter((n) => n.startsWith('replace-')), [], 'no leftovers');
  const after = state.read(tool);
  assert.deepStrictEqual(after.history.at(-1).kind, 'store-repair');
  assert.deepStrictEqual([after.history.at(-1).from, after.history.at(-1).to, after.history.at(-1).repaired, after.previous], ['2.1.0', '2.1.0', '2.2.0', before.previous]);
  assert.deepStrictEqual(tree(path.join(tool, 'platform_core_data')), data, 'project data unchanged');
  assert.doesNotMatch(ok(run(['doctor', '--target', host])).stdout, /fails verification|history ends at/);
});

test('W2c: refused with the store unchanged — not stored, active version, another build, unreadable stored release.json', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('refuse');
  store.add(tool, rel().v220);
  const refuse = (args, code) => {
    const before = tree(store.storeDir(tool));
    const r = run(['doctor', '--replace-damaged', ...args, '--target', host]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, new RegExp(`\\[${code}\\]`));
    assert.deepStrictEqual(tree(store.storeDir(tool)), before, `${code}: the store is unchanged`);
  };
  refuse(['--from', rel().v300], 'NOT_FOUND');
  damage(tool, '2.1.0');
  refuse(['--from', rel().v210], 'ACTIVE');
  damage(tool, '2.2.0');
  const rj = path.join(store.storeDir(tool), '2.2.0', 'release.json');
  fs.chmodSync(rj, 0o644);
  const good = fs.readFileSync(rj, 'utf8');
  const j = JSON.parse(good);
  j.artifact.sha256 = 'f'.repeat(64);
  fs.writeFileSync(rj, `${JSON.stringify(j, null, 2)}\n`);
  refuse(['--from', rel().v220], 'BUILD_MISMATCH');
  fs.writeFileSync(rj, '{ not json');
  refuse(['--from', rel().v220], 'STORED_RELEASE_UNREADABLE');
  // Tampered release files beside the tarball are refused before anything is staged.
  const bad = path.join(work, 'bad-220');
  fs.cpSync(path.dirname(rel().v220), bad, { recursive: true });
  fs.appendFileSync(path.join(bad, 'release.json'), ' ');
  fs.writeFileSync(rj, good);
  refuse(['--from', path.join(bad, path.basename(rel().v220))], 'CHECKSUM_MISMATCH');
});

test('W2c: a replacement killed at every journal step is finished or reversed by doctor --repair; never without <v>', { skip: !NPM && 'needs npm', timeout: 1800000 }, () => {
  const steps = ['afterJournal', 'afterAside', 'afterPlace'];
  for (const step of steps) {
    for (const lostStaging of step === 'afterAside' ? [false, true] : [false]) {
      const { host, tool } = installed(`kill-${step}${lostStaging ? '-lost' : ''}`);
      store.add(tool, rel().v220);
      damage(tool, '2.2.0');
      const hooks = { [step]: () => { const e = new Error('killed'); e.code = 'CRASH'; throw e; } };
      assert.throws(() => replace.replaceDamaged(tool, rel().v220, { activeVersion: '2.1.0', hooks }), /killed/);
      const inc = path.join(store.storeDir(tool), ex.INCOMING);
      assert.ok(fs.readdirSync(inc).some((n) => n === 'replace-2.2.0.json'), `${step}: journal kept`);
      if (lostStaging) for (const n of fs.readdirSync(inc).filter((x) => x.includes('-staged-'))) fs.rmSync(path.join(inc, n), { recursive: true, force: true });
      assert.match(ok(run(['doctor', '--target', host])).stdout, /interrupted replacement of a stored version/);
      const r = ok(run(['doctor', '--repair', '--target', host]));
      assert.match(r.stdout, /Version store: (finished|an interrupted replacement)/);
      assert.ok(fs.existsSync(path.join(store.storeDir(tool), '2.2.0')), `${step}: <v> present`);
      const want = step === 'afterJournal' || lostStaging ? false : true; // before the swap, or staging lost: the old (damaged) copy is back
      assert.strictEqual(store.verify(tool, '2.2.0').ok, want, `${step}${lostStaging ? ' (staging lost)' : ''}`);
      assert.deepStrictEqual(fs.readdirSync(inc).filter((n) => n.startsWith('replace-')), [], `${step}: nothing left`);
    }
  }
});

test('W2c: an unreadable journal is refused and every copy is kept', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { host, tool } = installed('badjournal');
  store.add(tool, rel().v220);
  const inc = path.join(store.storeDir(tool), ex.INCOMING);
  fs.mkdirSync(inc, { recursive: true });
  fs.writeFileSync(path.join(inc, 'replace-2.2.0.json'), '{ broken');
  const before = tree(store.storeDir(tool));
  const r = run(['doctor', '--repair', '--target', host]);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /JOURNAL_UNREADABLE/);
  assert.deepStrictEqual(tree(store.storeDir(tool)), before);
});

test('W2c: a reader arriving between the two renames waits for the version instead of reporting it missing', { skip: !NPM && 'needs npm', timeout: 900000 }, () => {
  const { tool } = installed('reader');
  store.add(tool, rel().v220);
  const dir = path.join(store.storeDir(tool), '2.2.0');
  const aside = path.join(store.storeDir(tool), ex.INCOMING, 'replace-2.2.0-aside-test');
  const journal = path.join(store.storeDir(tool), ex.INCOMING, 'replace-2.2.0.json');
  fs.mkdirSync(path.dirname(aside), { recursive: true });
  fs.writeFileSync(journal, '{}');
  fs.renameSync(dir, aside);
  const child = spawn(process.execPath, ['-e', `setTimeout(() => require('fs').renameSync(${JSON.stringify(aside)}, ${JSON.stringify(dir)}), 600)`], { stdio: 'ignore' });
  const v = store.verify(tool, '2.2.0');
  fs.rmSync(journal);
  child.unref();
  assert.ok(v.ok, v.problems.join('; '));
});

test('W1: the intake question is the first reply; the skill is discoverable for a supplied user story', () => {
  const text = fs.readFileSync(path.join(REPO, '.claude', 'skills', 'project-context-skill', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  const description = /^description: (.+)$/m.exec(text)[1];
  assert.match(description, /user story/i);
  assert.match(description, /Feature or CRUD/);
  const first = text.slice(text.indexOf('# 0. First reply when a User Story is supplied'), text.indexOf('# 1. Skill Name'));
  assert.ok(first.length > 100, 'the first-reply section exists, before section 1');
  assert.ok(first.includes('> Is this User Story for a standalone Feature or part of a module CRUD scope?\n>\n> 1. `Feature`\n> 2. `CRUD`'), 'the question, verbatim, two options');
  assert.match(first, /Never infer the answer from the story's title/);
  assert.match(text, /14\. \*\*Must not propose a module, scaffold a Feature, create a run/, 'Execution Rule 14 unchanged');
  // Project-agnostic wording: no story numbers, customer names, domains or URLs.
  assert.doesNotMatch(first + description, /US-\d|customer|export|https?:\/\/|@/i);
});
