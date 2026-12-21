// L1 tests for the Phase 4 transaction (logic evidence). They run on any OS through a test-only
// platform stand-in (`testPlatform: true`, honoured only under the Node test runner), which replaces
// the Linux directory flush with a no-op. They prove the state machine, never platform durability.
// Every test works inside its own fs.mkdtemp root and removes only that root.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { run, recover } = require('../swap');
const { TxnError } = require('../errors');

const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const kp = require('../../../run_manager/knowledgePromotion');
const PROMOTED = kp.promotedTarget({ run: 'run-001', entry: 'REPAIR-001', sha256: 'abc' });
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const posix = (p) => p.split(path.sep).join('/');

function write(p, content) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content); }

function tree(dir) {
  const out = {};
  const walk = (a, r) => {
    for (const n of fs.readdirSync(a).sort()) {
      const full = path.join(a, n); const rel = r ? `${r}/${n}` : n;
      if (fs.lstatSync(full).isDirectory()) walk(full, rel); else out[rel] = sha(fs.readFileSync(full));
    }
  };
  if (fs.existsSync(dir)) walk(dir, '');
  return out;
}

function makeIdentity(state) {
  return {
    capture: () => ({ host: 'test-host', bootId: state.boot, pidNs: 'ns', pid: state.pid, startTime: null, startSource: null }),
    classify: (rec) => (state.dead.has(rec.pid) ? 'dead' : 'alive'),
  };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-p4-'));
  // Windows may still hold a just-killed process's file briefly (ENOTEMPTY); a leftover temp folder is harmless.
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* left for the OS temp cleanup */ } });
  const pkg = path.join(root, 'pkg');
  const host = path.join(root, 'host');
  const tool = path.join(host, 'agentic-testing-tool');
  const legacyCode = (base) => {
    for (const f of ['atomicFile.js', 'knowledgePromotion.js']) {
      fs.mkdirSync(path.join(base, 'tools', 'run_manager'), { recursive: true });
      fs.copyFileSync(path.join(REPO, 'platform_core', 'tools', 'run_manager', f), path.join(base, 'tools', 'run_manager', f));
    }
  };
  // package (new version)
  legacyCode(path.join(pkg, 'platform_core'));
  write(path.join(pkg, 'platform_core', 'version.txt'), 'v2');
  write(path.join(pkg, 'platform_core', 'knowledge', 'patterns', 'repair_patterns', 'REPAIR-001.md'), 'shipped');
  write(path.join(pkg, 'workflows_and_pipelines', 'w.txt'), 'w2');
  write(path.join(pkg, 'skill-a.md'), 'skill A v2');
  write(path.join(pkg, 'skill-b.md'), 'skill B v2');
  // existing installation (old version) with user state
  legacyCode(path.join(tool, 'platform_core'));
  write(path.join(tool, 'platform_core', 'version.txt'), 'v1');
  write(path.join(tool, 'platform_core', 'knowledge', 'patterns', 'repair_patterns', 'REPAIR-001.md'), 'shipped');
  write(path.join(tool, 'platform_core', 'knowledge', 'patterns', 'repair_patterns', 'REPAIR-002.md'), 'promoted by the team');
  write(path.join(tool, 'platform_core', 'knowledge', 'PROMOTION_LEDGER.json'), JSON.stringify({ schema: 'platform-knowledge-ledger/1', entries: [{ id: 'KP-1', status: 'applied', target: 'patterns/repair_patterns/REPAIR-002.md', source: { run: 'run-001', entry: 'REPAIR-001', sha256: 'abc' } }] }));
  write(path.join(tool, 'platform_core', 'foreign-notes.txt'), 'a file the team put here');
  write(path.join(tool, 'workflows_and_pipelines', 'w.txt'), 'w1');
  write(path.join(tool, 'platform.config.json'), '{ "edited": true }\n');
  write(path.join(tool, 'platform_core_data', 'knowledge_base', 'PRD.md'), 'the PRD');
  write(path.join(host, '.claude', 'skills', 'a', 'SKILL.md'), 'skill A v1');
  write(path.join(host, '.claude', 'skills', 'b', 'SKILL.md'), 'skill B customised');
  write(path.join(host, '.gitignore'), 'node_modules\n');
  write(path.join(tool, '.install_manifest.json'), JSON.stringify({ manifestVersion: 1, operations: [] }));
  const plan = {
    packageRoot: posix(pkg), targetRoot: posix(host), toolRoot: posix(tool), toolDir: 'agentic-testing-tool', mode: 'brownfield', gitMode: 'off', framework: 'x', automationRoot: null, notes: [], warnings: [],
    operations: [
      { op: 'swap-dirs', dirs: ['platform_core', 'workflows_and_pipelines'].map((d) => ({ from: posix(path.join(pkg, d)), to: posix(path.join(tool, d)) })) },
      { op: 'mkdir', to: posix(path.join(tool, 'platform_core_data', 'knowledge_base', 'diagrams')), keep: true },
      { op: 'copy-file', from: posix(path.join(pkg, 'skill-a.md')), to: posix(path.join(host, '.claude', 'skills', 'a', 'SKILL.md')), skill: 'a', skillAction: 'replace-unmodified', expectSha: sha('skill A v1') },
      { op: 'copy-file', from: posix(path.join(pkg, 'skill-b.md')), to: posix(path.join(host, '.claude', 'skills', 'b', 'SKILL.md.new')), skill: 'b', skillAction: 'write-new-alongside' },
      { op: 'write-file', to: posix(path.join(host, '.gitignore')), content: 'node_modules\n# agentic-testing\n' },
      { op: 'write-manifest', to: posix(path.join(tool, '.install_manifest.json')) },
    ],
    skillState: {
      a: { action: 'replace-unmodified', installedHash: sha('skill A v1'), currentHash: sha('skill A v1') },
      b: { action: 'write-new-alongside', installedHash: sha('skill B v1 shipped'), currentHash: sha('skill B customised') },
    },
  };
  const state = { pid: 1000, boot: 'boot-1', dead: new Set() };
  const deps = (extra = {}) => ({ testPlatform: true, attestQuiescent: true, identity: makeIdentity(state), now: new Date('2026-11-21T10:00:00Z'), version: '2.1.0', ...extra });
  return { root, pkg, host, tool, plan, state, deps, oldP: tree(path.join(tool, 'platform_core')), oldW: tree(path.join(tool, 'workflows_and_pipelines')) };
}

const txDir = (tool) => { const up = path.join(tool, '.upgrade'); return path.join(up, fs.readdirSync(up).find((n) => n.startsWith('tx-'))); };

test('upgrade: swaps code, carries promoted knowledge, keeps config, preserves every prior file', (t) => {
  const f = fixture(t);
  const out = run(f.plan, f.deps());
  const P = path.join(f.tool, 'platform_core');
  assert.strictEqual(fs.readFileSync(path.join(P, 'version.txt'), 'utf8'), 'v2');
  assert.strictEqual(fs.readFileSync(path.join(P, 'knowledge', PROMOTED), 'utf8'), 'promoted by the team');
  assert.ok(fs.existsSync(path.join(P, 'knowledge', 'PROMOTION_LEDGER.json')));
  assert.strictEqual(fs.readFileSync(path.join(f.tool, 'platform.config.json'), 'utf8'), '{ "edited": true }\n');
  assert.strictEqual(fs.readFileSync(path.join(f.tool, 'platform_core_data', 'knowledge_base', 'PRD.md'), 'utf8'), 'the PRD');
  const X = txDir(f.tool);
  assert.deepStrictEqual(tree(path.join(X, 'old', 'platform_core')).hasOwnProperty('foreign-notes.txt'), true, 'foreign file archived');
  assert.ok(fs.existsSync(path.join(X, 'preserved', 'platform_core', 'foreign-notes.txt')), 'foreign file preserved');
  assert.ok(!fs.existsSync(path.join(P, 'foreign-notes.txt')), 'foreign file not carried into the new tree');
  assert.strictEqual(fs.readFileSync(path.join(f.host, '.claude', 'skills', 'a', 'SKILL.md'), 'utf8'), 'skill A v2');
  const rpOrig = fs.readdirSync(path.join(X, 'rp')).map((n) => path.join(X, 'rp', n, 'orig')).filter((p) => fs.existsSync(p)).map((p) => fs.readFileSync(p, 'utf8'));
  assert.ok(rpOrig.includes('skill A v1'), 'replaced skill kept in the archive');
  assert.strictEqual(fs.readFileSync(path.join(f.host, '.claude', 'skills', 'b', 'SKILL.md'), 'utf8'), 'skill B customised');
  assert.strictEqual(fs.readFileSync(path.join(f.host, '.claude', 'skills', 'b', 'SKILL.md.new'), 'utf8'), 'skill B v2');
  assert.strictEqual(fs.readFileSync(path.join(f.host, '.gitignore'), 'utf8'), 'node_modules\n# agentic-testing\n');
  const lf2 = JSON.parse(fs.readFileSync(path.join(P, 'knowledge', 'PROMOTION_LEDGER.json.lock'), 'utf8'));
  assert.strictEqual(lf2.fence, 'phase4');
  assert.strictEqual(out.manifest.manifestVersion, 2);
  assert.strictEqual(out.manifest.skills.a, sha('skill A v2'));
  const recs = fs.readdirSync(path.join(X, 'journal')).map((n) => JSON.parse(fs.readFileSync(path.join(X, 'journal', n), 'utf8')));
  assert.strictEqual(recs[recs.length - 1].type, 'released');
});

test('an existing installation is replaced only with the quiescence attestation', (t) => {
  const f = fixture(t);
  assert.throws(() => run(f.plan, f.deps({ attestQuiescent: false })), (e) => e.code === 'QUIESCENCE_REQUIRED');
  assert.deepStrictEqual(tree(path.join(f.tool, 'platform_core')), f.oldP);
});

test('a modified legacy lock implementation is refused (legacy hash allowlist)', (t) => {
  const f = fixture(t);
  fs.appendFileSync(path.join(f.tool, 'platform_core', 'tools', 'run_manager', 'atomicFile.js'), '\n// edited\n');
  assert.throws(() => run(f.plan, f.deps()), (e) => e.code === 'LEGACY_REFUSED');
});

test('lock code identical to the running installer is accepted even when the target package is older (rollback)', (t) => {
  const { assertLegacyAllowlisted } = require('../legacy');
  const { makeFsOps } = require('../fsops');
  const ops = makeFsOps();
  const self = path.resolve(__dirname, '..', '..', '..', '..');
  const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'atp-q-lh-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const live = path.join(root, 'live');
  const old = path.join(root, 'old');
  for (const rel of ['tools/run_manager/atomicFile.js', 'tools/run_manager/knowledgePromotion.js']) {
    fs.mkdirSync(path.dirname(path.join(live, rel)), { recursive: true });
    fs.copyFileSync(path.join(self, rel), path.join(live, rel));
    fs.mkdirSync(path.dirname(path.join(old, rel)), { recursive: true });
    fs.writeFileSync(path.join(old, rel), '// an older release\n');
  }
  assert.doesNotThrow(() => assertLegacyAllowlisted(ops, live, old));
  fs.appendFileSync(path.join(live, 'tools/run_manager/knowledgePromotion.js'), '\n// edited\n');
  assert.throws(() => assertLegacyAllowlisted(ops, live, old), (e) => e.code === 'LEGACY_REFUSED');
});

test('the legacy promotion lock (abdb99f withFileLock) cannot be taken while the fence is held', (t) => {
  const f = fixture(t);
  let seen = null;
  const hooks = {
    crash: (point) => {
      if (point !== 'before:T4:platform_core') return;
      // The fence LF1 is live here. Run the real legacy lock code against it.
      const legacyLock = require(path.join(f.tool, 'platform_core', 'tools', 'run_manager', 'atomicFile.js'));
      let ran = false;
      try { legacyLock.withFileLock(path.join(f.tool, 'platform_core', 'knowledge', 'PROMOTION_LEDGER.json.lock'), () => { ran = true; }, { timeoutMs: 300 }); } catch (e) { seen = e.code; }
      assert.strictEqual(ran, false, 'legacy writer must not run under the fence');
    },
  };
  run(f.plan, f.deps({ hooks }));
  assert.strictEqual(seen, 'LOCK_TIMEOUT');
});

test('a user edit made after planning is never overwritten (RP verify ⇒ restore + .new)', (t) => {
  const f = fixture(t);
  const target = path.join(f.host, '.claude', 'skills', 'a', 'SKILL.md');
  const hooks = { crash: (p) => { if (p === 'before:T7e:a:rp3') fs.writeFileSync(target, 'edited by the user after the plan'); } };
  run(f.plan, f.deps({ hooks }));
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'edited by the user after the plan');
  assert.ok(fs.readdirSync(path.dirname(target)).some((n) => n.startsWith('SKILL.md.new')));
});

test('real process: a live (paused) owner is never taken over; after it is killed, recovery restores old or new', { skip: process.platform !== 'win32' && 'Windows liveness handle' }, async (t) => {
  const f = fixture(t);
  const planFile = path.join(f.root, 'plan.json');
  fs.writeFileSync(planFile, JSON.stringify(f.plan));
  const ready = path.join(f.root, 'ready');
  const child = path.join(f.root, 'owner.js');
  fs.writeFileSync(child, `
    const fs = require('fs');
    const { run } = require(${JSON.stringify(path.join(__dirname, '..', 'swap.js'))});
    const plan = JSON.parse(fs.readFileSync(${JSON.stringify(planFile)}, 'utf8'));
    run(plan, { testPlatform: true, attestQuiescent: true, version: '2.1.0', hooks: { crash: (p) => {
      if (p !== 'after:T4:platform_core') return;
      fs.writeFileSync(${JSON.stringify(ready)}, 'x');
      for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); // paused owner
    } } });`);
  const { spawn } = require('child_process');
  const proc = spawn(process.execPath, [child], { stdio: 'ignore', env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' } });
  const exited = new Promise((res) => proc.on('exit', res));
  for (let i = 0; i < 300 && !fs.existsSync(ready); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.ok(fs.existsSync(ready), 'owner reached the pause point');
  assert.throws(() => recover(f.tool, { testPlatform: true }), (e) => e.code === 'OWNER_ACTIVE', 'alive owner is not taken over');
  proc.kill(); // TerminateProcess on Windows
  await exited;
  const res = recover(f.tool, { testPlatform: true });
  assert.strictEqual(res[0].outcome, 'rolled-back');
  assert.deepStrictEqual(tree(path.join(f.tool, 'platform_core')), f.oldP);
  assert.deepStrictEqual(tree(path.join(f.tool, 'workflows_and_pipelines')), f.oldW);
});

test('a tampered journal blocks recovery', (t) => {
  const f = fixture(t);
  const crash = (p) => { if (p === 'after:T4:platform_core') throw new TxnError('simulated kill', 'CRASH'); };
  assert.throws(() => run(f.plan, f.deps({ hooks: { crash } })), (e) => e.code === 'CRASH');
  const j = path.join(txDir(f.tool), 'journal');
  const first = path.join(j, fs.readdirSync(j)[0]);
  fs.writeFileSync(first, fs.readFileSync(first, 'utf8').replace('armed', 'arm3d'));
  f.state.dead.add(1000); f.state.pid = 2000;
  assert.throws(() => recover(f.tool, f.deps()), (e) => e.code === 'BLOCKED');
});

test('crash injection at every class-B boundary: recovery reaches exactly old or exactly new, losing nothing', (t) => {
  const probe = fixture(t);
  const points = [];
  run(probe.plan, probe.deps({ hooks: { crash: (p) => points.push(p) } }));
  assert.ok(points.length >= 20, `enumerated ${points.length} crash points`);
  t.diagnostic(`crash points exercised: ${points.length}`);
  for (const point of points) {
    const f = fixture(t);
    const crash = (p) => { if (p === point) throw new TxnError(`simulated kill at ${point}`, 'CRASH'); };
    assert.throws(() => run(f.plan, f.deps({ hooks: { crash } })), (e) => e.code === 'CRASH', point);
    f.state.dead.add(1000); f.state.pid = 2000;
    // D4: the recovering process does not know the version (as `doctor --repair` does not).
    const res = recover(f.tool, f.deps({ plan: f.plan, version: undefined }));
    assert.strictEqual(res.length, 1, point);
    const P = tree(path.join(f.tool, 'platform_core'));
    const W = tree(path.join(f.tool, 'workflows_and_pipelines'));
    if (res[0].outcome === 'rolled-back') {
      assert.deepStrictEqual(P, f.oldP, `${point}: P is exactly old`);
      assert.deepStrictEqual(W, f.oldW, `${point}: W is exactly old`);
      assert.ok(!fs.existsSync(path.join(f.tool, 'platform_core', 'knowledge', 'PROMOTION_LEDGER.json.lock')), `${point}: LF1 released after rollback`);
    } else {
      assert.strictEqual(res[0].outcome, 'rolled-forward', point);
      assert.strictEqual(fs.readFileSync(path.join(f.tool, 'platform_core', 'version.txt'), 'utf8'), 'v2', point);
      assert.strictEqual(fs.readFileSync(path.join(f.tool, 'platform_core', 'knowledge', PROMOTED), 'utf8'), 'promoted by the team', point);
      assert.strictEqual(fs.readFileSync(path.join(f.host, '.claude', 'skills', 'a', 'SKILL.md'), 'utf8'), 'skill A v2', point);
      // D4: the manifest is the one an uninterrupted run writes; no duplicate Skill alternative.
      const mf = JSON.parse(fs.readFileSync(path.join(f.tool, '.install_manifest.json'), 'utf8'));
      assert.strictEqual(mf.version, '2.1.0', `${point}: manifest version`);
      assert.deepStrictEqual(mf.skills, { a: sha('skill A v2'), b: sha('skill B v1 shipped') }, `${point}: Skill hashes`);
      assert.deepStrictEqual(fs.readdirSync(path.join(f.host, '.claude', 'skills', 'b')).sort(), ['SKILL.md', 'SKILL.md.new'], `${point}: one alternative`);
      assert.strictEqual(fs.readFileSync(path.join(f.host, '.claude', 'skills', 'b', 'SKILL.md.new'), 'utf8'), 'skill B v2', point);
      assert.ok(mf.operations.some((o) => o.op === 'copy-file' && o.skill === 'a'), `${point}: operations of the interrupted run are listed`);
      // A repeated recovery changes nothing.
      const again = tree(f.host);
      assert.deepStrictEqual(recover(f.tool, f.deps({ version: undefined })), [], point);
      assert.deepStrictEqual(tree(f.host), again, `${point}: repeated recovery is idempotent`);
    }
    // nothing lost: the team's files exist somewhere under the tool folder or the host
    assert.strictEqual(fs.readFileSync(path.join(f.tool, 'platform.config.json'), 'utf8'), '{ "edited": true }\n', point);
    assert.strictEqual(fs.readFileSync(path.join(f.host, '.claude', 'skills', 'b', 'SKILL.md'), 'utf8'), 'skill B customised', point);
    const everywhere = JSON.stringify(tree(f.tool));
    assert.ok(everywhere.includes(sha('a file the team put here')), `${point}: foreign file kept`);
  }
});

test('second crash: recovery killed at each of its own boundaries is itself recovered to old or new', (t) => {
  for (const first of ['after:T5:platform_core', 'after:T7e:a:rp3']) {
    const probe = fixture(t);
    const c1 = (p) => { if (p === first) throw new TxnError('kill 1', 'CRASH'); };
    assert.throws(() => run(probe.plan, probe.deps({ hooks: { crash: c1 } })), (e) => e.code === 'CRASH');
    probe.state.dead.add(1000); probe.state.pid = 2000;
    const recPoints = [];
    recover(probe.tool, probe.deps({ plan: probe.plan, hooks: { crash: (p) => recPoints.push(p) } }));
    assert.ok(recPoints.length > 0, first);
    for (const second of recPoints) {
      const f = fixture(t);
      assert.throws(() => run(f.plan, f.deps({ hooks: { crash: c1 } })), (e) => e.code === 'CRASH');
      f.state.dead.add(1000); f.state.pid = 2000;
      const c2 = (p) => { if (p === second) throw new TxnError('kill 2', 'CRASH'); };
      assert.throws(() => recover(f.tool, f.deps({ plan: f.plan, hooks: { crash: c2 } })), (e) => e.code === 'CRASH', `${first} → ${second}`);
      f.state.dead.add(2000); f.state.pid = 3000;
      const res = recover(f.tool, f.deps({ plan: f.plan }));
      const v = fs.readFileSync(path.join(f.tool, 'platform_core', 'version.txt'), 'utf8');
      if (res[0].outcome === 'rolled-back') assert.deepStrictEqual(tree(path.join(f.tool, 'platform_core')), f.oldP, `${first} → ${second}`);
      else assert.strictEqual(v, 'v2', `${first} → ${second}`);
      assert.strictEqual(fs.readFileSync(path.join(f.host, '.claude', 'skills', 'b', 'SKILL.md'), 'utf8'), 'skill B customised');
    }
  }
});

test('an outstanding move-out intent of a dead owner is neutralized before recovery mutates (NB file blocker)', (t) => {
  const f = fixture(t);
  const crash = (p) => { if (p === 'before:T4:workflows_and_pipelines') throw new TxnError('simulated kill', 'CRASH'); };
  assert.throws(() => run(f.plan, f.deps({ hooks: { crash } })), (e) => e.code === 'CRASH');
  f.state.dead.add(1000); f.state.pid = 2000;
  const res = recover(f.tool, f.deps({ plan: f.plan }));
  assert.strictEqual(res[0].neutralized.outcome, 'blocked-before');
  const blocker = path.join(txDir(f.tool), 'old', 'workflows_and_pipelines');
  if (process.platform === 'win32') {
    assert.ok(fs.lstatSync(blocker).isDirectory(), 'Windows: a directory blocker at the exact destination');
    // The stale owner's outstanding call, issued late with its exact arguments, must now fail.
    assert.throws(() => fs.renameSync(path.join(f.tool, 'workflows_and_pipelines'), blocker), (e) => e.code === 'EPERM');
  } else {
    assert.ok(fs.lstatSync(blocker).isFile(), 'POSIX: a regular-file blocker at the exact destination');
  }
  assert.deepStrictEqual(tree(path.join(f.tool, 'workflows_and_pipelines')), f.oldW);
  assert.ok(fs.lstatSync(blocker).isDirectory() || fs.lstatSync(blocker).isFile(), 'blocker retained');
});

// ---- Q12: promoted-knowledge namespace ------------------------------------------------------------
test('Q12: a future shipped REPAIR number that a legacy promotion occupied no longer collides', (t) => {
  const f = fixture(t);
  // The new release ships REPAIR-002 with different content than the team's legacy promotion of that name.
  write(path.join(f.pkg, 'platform_core', 'knowledge', 'patterns', 'repair_patterns', 'REPAIR-002.md'), 'shipped by the new release');
  run(f.plan, f.deps());
  const K = path.join(f.tool, 'platform_core', 'knowledge');
  assert.strictEqual(fs.readFileSync(path.join(K, 'patterns', 'repair_patterns', 'REPAIR-002.md'), 'utf8'), 'shipped by the new release');
  assert.strictEqual(fs.readFileSync(path.join(K, PROMOTED), 'utf8'), 'promoted by the team');
  const ledger = JSON.parse(fs.readFileSync(path.join(K, 'PROMOTION_LEDGER.json'), 'utf8'));
  assert.strictEqual(ledger.entries[0].target, 'patterns/repair_patterns/REPAIR-002.md', 'original target kept (provenance)');
  assert.strictEqual(ledger.entries[0].currentTarget, PROMOTED);
  assert.strictEqual(ledger.entries[0].migration.from, 'patterns/repair_patterns/REPAIR-002.md');
  const shipped = JSON.parse(fs.readFileSync(path.join(K, '.shipped-knowledge.json'), 'utf8')).files;
  assert.ok(shipped['patterns/repair_patterns/REPAIR-001.md'] && shipped['patterns/repair_patterns/REPAIR-002.md']);
  // the old file at its old name is retained in the archive, not deleted
  assert.strictEqual(fs.readFileSync(path.join(txDir(f.tool), 'old', 'platform_core', 'knowledge', 'patterns', 'repair_patterns', 'REPAIR-002.md'), 'utf8'), 'promoted by the team');
});

test('Q12: names are deterministic, outside the shipped namespace, and a duplicate mapping is refused', () => {
  const a = kp.promotedTarget({ run: 'r1', entry: 'REPAIR-001', sha256: 'x' });
  assert.strictEqual(a, kp.promotedTarget({ run: 'r1', entry: 'REPAIR-001', sha256: 'x' }));
  assert.notStrictEqual(a, kp.promotedTarget({ run: 'r2', entry: 'REPAIR-001', sha256: 'x' }));
  assert.ok(!kp.SHIPPED_NAME.test(path.posix.basename(a)), 'never a shipped (numeric) name');
  const src = { run: 'r1', entry: 'REPAIR-001', sha256: 'x' };
  const twice = { entries: [{ id: 'KP-1', status: 'applied', target: 'patterns/repair_patterns/REPAIR-015.md', source: src }, { id: 'KP-2', status: 'applied', target: 'patterns/repair_patterns/REPAIR-016.md', source: src }] };
  assert.throws(() => kp.migrateLedger(twice), (e) => e.code === 'DUPLICATE');
  const once = kp.migrateLedger({ entries: [twice.entries[0]] });
  assert.strictEqual(kp.migrateLedger(once.ledger).moves.length, 0, 'migration is idempotent');
});

test('Q12: an applied entry whose file is missing stops the upgrade before anything live changes', (t) => {
  const f = fixture(t);
  fs.unlinkSync(path.join(f.tool, 'platform_core', 'knowledge', 'patterns', 'repair_patterns', 'REPAIR-002.md'));
  const before = tree(path.join(f.tool, 'platform_core'));
  assert.throws(() => run(f.plan, f.deps()), (e) => e.code === 'RECONCILE');
  assert.deepStrictEqual(tree(path.join(f.tool, 'platform_core')).hasOwnProperty('knowledge/PROMOTION_LEDGER.json.lock'), false, 'LF1 released after abort');
  delete before['knowledge/PROMOTION_LEDGER.json.lock'];
  assert.deepStrictEqual(tree(path.join(f.tool, 'platform_core')), before);
});

test('Q12: verifyKnowledge accepts shipped files by recorded hash and flags edits to them', (t) => {
  const f = fixture(t);
  run(f.plan, f.deps());
  const K = path.join(f.tool, 'platform_core', 'knowledge');
  const ledger = JSON.parse(fs.readFileSync(path.join(K, 'PROMOTION_LEDGER.json'), 'utf8'));
  ledger.entries[0].writtenSha = sha(fs.readFileSync(path.join(K, PROMOTED)));
  fs.writeFileSync(path.join(K, 'PROMOTION_LEDGER.json'), JSON.stringify(ledger)); // fixture ledger had no writtenSha
  assert.deepStrictEqual(kp.verifyKnowledge({ platformDir: K }).issues, []);
  fs.appendFileSync(path.join(K, 'patterns', 'repair_patterns', 'REPAIR-001.md'), 'edit');
  assert.ok(kp.verifyKnowledge({ platformDir: K }).issues.some((i) => /shipped knowledge modified/.test(i)));
});

// ---- operator workflows (Windows) ---------------------------------------------------------------------
const admin = require('../admin');

// After a simulated crash the fixture's owner (pid of the fixture) has ended. Windows decides that from the
// owner's liveness folder; elsewhere from the identity, so recovery and doctor get the fixture's identity
// with that pid marked dead (the real identity cannot judge the fixture's synthetic host).
const ended = (f) => { f.state.dead.add(f.state.pid); return { testPlatform: true, identity: makeIdentity(f.state) }; };

test('HALT: a triggered slot blocks recovery; resolve is dry-run first, never clears the slot', (t) => {
  const f = fixture(t);
  const crash = (p) => {
    if (p !== 'before:T5:platform_core') return;
    fs.appendFileSync(path.join(txDir(f.tool), 'halt', 'slot-1.bin'), 'HALT1 {"message":"flush failed"}\n');
    throw new TxnError('kill', 'CRASH');
  };
  assert.throws(() => run(f.plan, f.deps({ hooks: { crash } })), (e) => e.code === 'CRASH');
  assert.throws(() => recover(f.tool, ended(f)), (e) => e.code === 'HALTED');
  const rep = admin.report(f.tool, ended(f));
  assert.match(rep.transactions[0].state, /^halted/);
  assert.match(rep.transactions[0].halted[0].content, /flush failed/);
  const txid = rep.transactions[0].txid;
  const dry = admin.resolveHalt(f.tool, { txid }, ended(f));
  assert.strictEqual(dry.dryRun, true);
  assert.throws(() => recover(f.tool, ended(f)), (e) => e.code === 'HALTED', 'dry run changed nothing');
  const done = admin.resolveHalt(f.tool, { txid, confirm: true, by: 'operator' }, ended(f));
  assert.strictEqual(done.resolved.length, 1);
  assert.ok(fs.statSync(path.join(txDir(f.tool), 'halt', 'slot-1.bin')).size > 0, 'slot bytes kept');
  const res = recover(f.tool, ended(f));
  assert.strictEqual(res[0].outcome, 'rolled-back');
  assert.deepStrictEqual(tree(path.join(f.tool, 'platform_core')), f.oldP);
});

test('HALT: a slot that grows after resolution is halted again', (t) => {
  const f = fixture(t);
  const crash = (p) => { if (p === 'before:T5:platform_core') { fs.appendFileSync(path.join(txDir(f.tool), 'halt', 'slot-1.bin'), 'HALT1 x\n'); throw new TxnError('kill', 'CRASH'); } };
  assert.throws(() => run(f.plan, f.deps({ hooks: { crash } })), (e) => e.code === 'CRASH');
  const txid = path.basename(txDir(f.tool));
  admin.resolveHalt(f.tool, { txid, confirm: true }, ended(f));
  fs.appendFileSync(path.join(txDir(f.tool), 'halt', 'slot-1.bin'), 'more\n');
  assert.throws(() => recover(f.tool, ended(f)), (e) => e.code === 'HALTED');
});

test('prune: dry run by default; refuses only-copy user data; prunes one named archive; an interrupted prune is finished', (t) => {
  const f = fixture(t);
  run(f.plan, f.deps());
  const txid = path.basename(txDir(f.tool));
  let r = admin.prune(f.tool, f.host, {}, ended(f));
  assert.strictEqual(r.dryRun, true);
  const c = r.archives.find((a) => a.txid === txid);
  assert.strictEqual(c.prunable, false);
  assert.ok(c.onlyCopy.some((x) => /foreign-notes\.txt/.test(x)), 'the foreign file exists only in the archive');
  assert.ok(c.onlyCopy.some((x) => /^rp/.test(x.split(path.sep).join('/'))), 'the previous .gitignore exists only in the archive');
  assert.throws(() => admin.prune(f.tool, f.host, { txid, confirm: true }, ended(f)), (e) => e.code === 'BLOCKED');
  assert.ok(fs.existsSync(txDir(f.tool)), 'archive retained');
  write(path.join(f.tool, 'platform_core_data', 'keep', 'foreign-notes.txt'), 'a file the team put here');
  write(path.join(f.tool, 'platform_core_data', 'keep', 'gitignore.old'), 'node_modules\n');
  r = admin.prune(f.tool, f.host, { txid }, ended(f));
  assert.strictEqual(r.archives[0].prunable, true, JSON.stringify(r.archives[0].reasons));
  const crash = (p) => { if (p === 'after:prune:move') throw new TxnError('kill', 'CRASH'); };
  assert.throws(() => admin.prune(f.tool, f.host, { txid, confirm: true }, { ...ended(f), hooks: { crash } }), (e) => e.code === 'CRASH');
  assert.ok(!fs.existsSync(path.join(f.tool, '.upgrade', txid)), 'moved into the prune folder');
  admin.prune(f.tool, f.host, {}, ended(f)); // any prune call first finishes interrupted prunes
  const pr = fs.readdirSync(path.join(f.tool, '.upgrade')).find((n) => n.startsWith('prune-'));
  assert.ok(!fs.existsSync(path.join(f.tool, '.upgrade', pr, 'doomed', txid)), 'interrupted deletion finished');
  const types = fs.readdirSync(path.join(f.tool, '.upgrade', pr, 'journal')).map((n) => JSON.parse(fs.readFileSync(path.join(f.tool, '.upgrade', pr, 'journal', n), 'utf8')).type);
  assert.ok(types.includes('pruned') && types.includes('released'));
});

test('doctor link diagnostics: an alias left by neutralization is reported from real link counts', (t) => {
  const f = fixture(t);
  const crash = (p) => { if (p === 'after:T7e:a:rp5') throw new TxnError('kill', 'CRASH'); };
  assert.throws(() => run(f.plan, f.deps({ hooks: { crash } })), (e) => e.code === 'CRASH');
  const res = recover(f.tool, ended(f));
  assert.strictEqual(res[0].neutralized.outcome, 'performed-alias');
  const a = admin.report(f.tool, ended(f)).transactions[0].aliases[0];
  assert.strictEqual(a.status, 'valid-alias');
  assert.strictEqual(a.nlink, 2);
  const target = path.join(f.host, '.claude', 'skills', 'a', 'SKILL.md');
  fs.writeFileSync(`${target}.tmp`, 'edited'); fs.renameSync(`${target}.tmp`, target); // atomic-save editor
  const a2 = admin.report(f.tool, ended(f)).transactions[0].aliases[0];
  assert.match(a2.status, /orphaned-alias/);
  assert.ok(fs.existsSync(a.alias), 'aliases are never removed automatically');
});

test('doctor legacy detection: a tree replaced outside the protocol is reported', (t) => {
  const f = fixture(t);
  run(f.plan, f.deps());
  fs.unlinkSync(path.join(f.tool, 'workflows_and_pipelines', '.platform-version.json'));
  const w = admin.report(f.tool, ended(f)).warnings;
  assert.ok(w.some((x) => /workflows_and_pipelines\/ has no version marker/.test(x)));
});

test('git init (Q-GI): journaled; a kill after git ran is adopted; a partial .git is kept and reported', (t) => {
  for (const [point, partial] of [['after:T7i:git-init', false], ['before:T7i:git-init', true]]) {
    const f = fixture(t);
    f.plan.operations.splice(f.plan.operations.length - 1, 0, { op: 'git-init', to: posix(f.tool) });
    const crash = (p) => { if (p === point) { if (partial) fs.mkdirSync(path.join(f.tool, '.git')); throw new TxnError('kill', 'CRASH'); } };
    assert.throws(() => run(f.plan, f.deps({ hooks: { crash } })), (e) => e.code === 'CRASH');
    if (partial) {
      assert.throws(() => recover(f.tool, ended(f)), (e) => e.code === 'RECONCILE', point);
      assert.ok(fs.existsSync(path.join(f.tool, '.git')), 'partial .git never deleted');
    } else {
      const res = recover(f.tool, ended(f));
      assert.strictEqual(res[0].outcome, 'rolled-forward', point);
      assert.ok(fs.existsSync(path.join(f.tool, '.git', 'HEAD')));
    }
  }
});

test('an existing .git and an existing SKILL.md.new are never replaced', (t) => {
  const f = fixture(t);
  write(path.join(f.tool, '.git', 'HEAD'), 'ref: refs/heads/team\n');
  write(path.join(f.host, '.claude', 'skills', 'b', 'SKILL.md.new'), 'my merge in progress');
  f.plan.operations.splice(f.plan.operations.length - 1, 0, { op: 'git-init', to: posix(f.tool) });
  run(f.plan, f.deps());
  assert.strictEqual(fs.readFileSync(path.join(f.tool, '.git', 'HEAD'), 'utf8'), 'ref: refs/heads/team\n');
  assert.strictEqual(fs.readFileSync(path.join(f.host, '.claude', 'skills', 'b', 'SKILL.md.new'), 'utf8'), 'my merge in progress');
  assert.strictEqual(fs.readdirSync(path.join(f.host, '.claude', 'skills', 'b')).filter((n) => n.startsWith('SKILL.md.new-')).length, 1);
});

test('Windows path policy: a junction in a transaction path, UNC and unclassified drives are refused', { skip: process.platform !== 'win32' && 'Windows-only target' }, (t) => {
  const f = fixture(t);
  const real = path.join(f.root, 'elsewhere');
  fs.mkdirSync(real);
  fs.renameSync(path.join(f.host, '.claude'), path.join(real, '.claude'));
  fs.symlinkSync(path.join(real, '.claude'), path.join(f.host, '.claude'), 'junction');
  assert.throws(() => run(f.plan, f.deps()), (e) => e.code === 'PATH_REFUSED');
  const { checkPlatform } = require('../platform');
  assert.strictEqual(checkPlatform(String.raw`\\server\share\proj`).ok, false);
  const free = 'QRSTUVWXYZ'.split('').find((l) => !fs.existsSync(`${l}:${path.sep}`));
  if (free) assert.strictEqual(checkPlatform(`${free}:${path.sep}proj`).ok, false);
  const ok = checkPlatform(f.root);
  assert.strictEqual(ok.ok, true, ok.reasons.join('; '));
  assert.strictEqual(ok.drive.fs, 'NTFS');
});

// ---- Post-trial remediation (D1–D4): permanent fence vs operation lock, repeated upgrades, recovery ----
const opl = require('../../../platform_paths/operationLock');
const fenceFile = (tool) => path.join(tool, 'platform_core', 'knowledge', 'PROMOTION_LEDGER.json.lock');
const fenceTok = (tool) => JSON.parse(fs.readFileSync(fenceFile(tool), 'utf8')).token;

test('D2: repeated upgrade and re-install keep working; the permanent fence keeps its token and stays a fence', (t) => {
  const f = fixture(t);
  write(path.join(f.host, '.claude', 'skills', 'b', 'SKILL.md.new'), 'my merge in progress');
  run(f.plan, f.deps());
  assert.ok(opl.isPermanentFence(fenceFile(f.tool)), 'LF2 is the permanent fence');
  const token = fenceTok(f.tool);
  const skillB = () => fs.readdirSync(path.join(f.host, '.claude', 'skills', 'b')).sort();
  assert.deepStrictEqual(skillB(), ['SKILL.md', 'SKILL.md.new', 'SKILL.md.new-2.1.0-1']);
  for (let i = 2; i <= 4; i += 1) {
    const out = run(f.plan, f.deps({ now: new Date(`2026-11-2${i}T10:00:00Z`) }));
    assert.ok(out.txid, `cycle ${i} committed`);
    assert.ok(opl.isPermanentFence(fenceFile(f.tool)), `cycle ${i}: still the fence`);
    assert.strictEqual(fenceTok(f.tool), token, `cycle ${i}: same fence identity (token)`);
    assert.strictEqual(fs.readFileSync(path.join(f.tool, 'platform_core', 'knowledge', PROMOTED), 'utf8'), 'promoted by the team', `cycle ${i}: promotion kept`);
    assert.strictEqual(opl.inspect(f.tool).state, 'free', `cycle ${i}: operation lock released`);
    assert.deepStrictEqual(skillB(), ['SKILL.md', 'SKILL.md.new', 'SKILL.md.new-2.1.0-1'], `cycle ${i}: the same shipped Skill is not offered again under a new name`);
    assert.strictEqual(fs.readFileSync(path.join(f.host, '.claude', 'skills', 'b', 'SKILL.md.new'), 'utf8'), 'my merge in progress', `cycle ${i}`);
  }
  assert.strictEqual(fs.readFileSync(path.join(f.tool, 'platform.config.json'), 'utf8'), '{ "edited": true }\n');
  const r = admin.report(f.tool, { testPlatform: true });
  assert.deepStrictEqual(r.problems, [], 'doctor reports no problem after repeated upgrades');
  assert.strictEqual(r.status, 'installed');
});

test('D2: a real legacy lock (a pid, not the fence) at the fence path stops the upgrade; nothing changes', (t) => {
  const f = fixture(t);
  write(fenceFile(f.tool), `${JSON.stringify({ token: '4242:abc', pid: 4242, at: new Date().toISOString() })}\n`);
  const before = tree(f.tool);
  assert.throws(() => run(f.plan, f.deps()), (e) => e.code === 'BLOCKED' && /legacy promotion holds/.test(e.message));
  const after = tree(f.tool);
  for (const k of Object.keys(before)) assert.strictEqual(after[k], before[k], `${k} unchanged`);
  assert.ok(!opl.isPermanentFence(fenceFile(f.tool)));
});

test('D2: a fence whose modification time was reset is not accepted as the fence', (t) => {
  const f = fixture(t);
  run(f.plan, f.deps());
  const now = new Date();
  fs.utimesSync(fenceFile(f.tool), now, now);
  assert.strictEqual(opl.isPermanentFence(fenceFile(f.tool)), false);
  assert.throws(() => run(f.plan, f.deps()), (e) => e.code === 'BLOCKED' && /doctor --restore-fence/.test(e.message));
  assert.ok(admin.report(f.tool, { testPlatform: true }).problems.some((p) => /reset modification time.*doctor --restore-fence/.test(p)), 'doctor reports it and names the fix');
});

// F8 (re-review of the review fixes): a copy without timestamps resets the fence's time.
const scanClean = () => ({ ok: true, processes: [] });

test('F8: restore-fence is a dry run first, needs the attestation, then lets the upgrade run again', (t) => {
  const f = fixture(t);
  run(f.plan, f.deps());
  const bytes = fs.readFileSync(fenceFile(f.tool));
  const now = new Date();
  fs.utimesSync(fenceFile(f.tool), now, now);

  const dry = admin.restoreFence(f.tool, {}, { testPlatform: true });
  assert.strictEqual(dry.dryRun, true);
  assert.strictEqual(dry.plan.restorable, true);
  assert.strictEqual(opl.isPermanentFence(fenceFile(f.tool)), false, 'a dry run changes nothing');

  assert.throws(() => admin.restoreFence(f.tool, { confirm: true }, { testPlatform: true, processScan: scanClean }), (e) => e.code === 'QUIESCENCE_REQUIRED');
  const busy = () => ({ ok: false, processes: [{ pid: 7, commandLine: 'node old-cli promote' }] });
  assert.throws(() => admin.restoreFence(f.tool, { confirm: true, attestQuiescent: true }, { testPlatform: true, processScan: busy }), (e) => e.code === 'QUIESCENCE_REQUIRED');
  assert.strictEqual(opl.isPermanentFence(fenceFile(f.tool)), false);

  const done = admin.restoreFence(f.tool, { confirm: true, attestQuiescent: true }, { testPlatform: true, processScan: scanClean });
  assert.strictEqual(done.restored, true);
  assert.ok(opl.isPermanentFence(fenceFile(f.tool)));
  assert.deepStrictEqual(fs.readFileSync(fenceFile(f.tool)), bytes, 'content unchanged');
  assert.strictEqual(opl.inspect(f.tool).state, 'free', 'operation lock released');
  assert.deepStrictEqual(admin.report(f.tool, { testPlatform: true }).problems, []);
  assert.ok(run(f.plan, f.deps({ now: new Date('2026-11-22T10:00:00Z') })).txid, 'upgrade works again');
  assert.strictEqual(admin.restoreFence(f.tool, {}, { testPlatform: true }).plan.restorable, false, 'an intact fence needs nothing');
});

test('F8: restore-fence refuses a legacy lock, other content, or fence bytes that differ from the recorded fence', (t) => {
  const f = fixture(t);
  run(f.plan, f.deps());
  const original = fs.readFileSync(fenceFile(f.tool), 'utf8');
  const go = () => admin.restoreFence(f.tool, { confirm: true, attestQuiescent: true }, { testPlatform: true, processScan: scanClean });
  const cases = [
    [`${JSON.stringify({ token: '4242:abc', pid: 4242, at: new Date().toISOString() })}\n`, /not a Phase 4 fence/],
    ['not json', /not a Phase 4 fence/],
    [`${JSON.stringify({ ...JSON.parse(original), token: 'phase4:forged' })}\n`, /differ from the fence/],
  ];
  for (const [content, why] of cases) {
    fs.writeFileSync(fenceFile(f.tool), content);
    const before = fs.statSync(fenceFile(f.tool)).mtimeMs;
    assert.strictEqual(admin.restoreFence(f.tool, {}, { testPlatform: true }).plan.restorable, false);
    assert.throws(go, (e) => e.code === 'BLOCKED' && why.test(e.message), String(why));
    assert.strictEqual(fs.statSync(fenceFile(f.tool)).mtimeMs, before, 'untouched');
    assert.strictEqual(fs.readFileSync(fenceFile(f.tool), 'utf8'), content);
  }
});

test('D2/D3: a running promotion excludes an upgrade; a finished one does not', (t) => {
  const f = fixture(t);
  const h = opl.acquire(f.tool, { kind: 'promotion', label: 'test promotion' });
  const before = tree(f.tool);
  assert.throws(() => run(f.plan, f.deps()), (e) => e.code === 'OWNER_ACTIVE' && /promotion/.test(e.message));
  const after = tree(f.tool);
  for (const k of Object.keys(before)) assert.strictEqual(after[k], before[k], `${k} unchanged`);
  h.release();
  assert.ok(run(f.plan, f.deps()).txid);
});

test('D2/D3: an interrupted upgrade excludes promotions until doctor --repair; then promotion proceeds', (t) => {
  const f = fixture(t);
  const crash = (p) => { if (p === 'after:T5:platform_core') throw new TxnError('kill', 'CRASH'); };
  assert.throws(() => run(f.plan, f.deps({ hooks: { crash } })), (e) => e.code === 'CRASH');
  assert.throws(() => opl.acquire(f.tool, { kind: 'promotion' }), (e) => e.code === 'OPERATION_INTERRUPTED');
  assert.throws(() => run(f.plan, f.deps()), (e) => ['BLOCKED', 'OWNER_ACTIVE'].includes(e.code), 'a new upgrade does not take it over either');
  f.state.dead.add(1000); f.state.pid = 2000;
  assert.ok(['rolled-back', 'rolled-forward'].includes(recover(f.tool, f.deps({ version: undefined }))[0].outcome));
  const h = opl.acquire(f.tool, { kind: 'promotion' });
  h.release();
});

test('D3: a promotion killed while holding the lock is taken over by the next operation; a malformed lock fails closed', (t) => {
  const f = fixture(t);
  const dead = opl.acquire(f.tool, { kind: 'promotion' });
  dead.abandon(); // process death: handle gone, nothing released
  const next = opl.acquire(f.tool, { kind: 'promotion' });
  next.release();
  assert.ok(run(f.plan, f.deps()).txid, 'upgrade after a dead promotion');
  fs.mkdirSync(opl.lockDir(f.tool));
  fs.writeFileSync(path.join(opl.lockDir(f.tool), 'owner.json'), '{ not json');
  assert.throws(() => opl.acquire(f.tool, { kind: 'promotion' }), (e) => e.code === 'OPERATION_LOCK_MALFORMED');
  assert.throws(() => run(f.plan, f.deps()), (e) => e.code === 'BLOCKED');
  assert.ok(fs.existsSync(path.join(opl.lockDir(f.tool), 'owner.json')), 'never removed automatically');
  assert.ok(admin.report(f.tool, { testPlatform: true }).problems.some((p) => /malformed/.test(p)));
});

test('D4: crash at every T7e/T7g boundary with a team SKILL.md.new: one alternative name, never re-allocated, team file untouched', (t) => {
  const probe = fixture(t);
  write(path.join(probe.host, '.claude', 'skills', 'b', 'SKILL.md.new'), 'my merge in progress');
  const points = [];
  run(probe.plan, probe.deps({ hooks: { crash: (p) => points.push(p) } }));
  const alt = fs.readdirSync(path.join(probe.host, '.claude', 'skills', 'b')).filter((n) => n.startsWith('SKILL.md.new-'));
  assert.deepStrictEqual(alt, ['SKILL.md.new-2.1.0-1']);
  const d4 = points.filter((p) => /T7e|T7g/.test(p));
  assert.ok(d4.length >= 4, `exercised ${d4.join(', ')}`);
  for (const point of d4) {
    const f = fixture(t);
    write(path.join(f.host, '.claude', 'skills', 'b', 'SKILL.md.new'), 'my merge in progress');
    const crash = (p) => { if (p === point) throw new TxnError(`kill at ${point}`, 'CRASH'); };
    assert.throws(() => run(f.plan, f.deps({ hooks: { crash } })), (e) => e.code === 'CRASH');
    f.state.dead.add(1000); f.state.pid = 2000;
    for (let k = 0; k < 2; k += 1) recover(f.tool, f.deps({ version: undefined }));
    const b = fs.readdirSync(path.join(f.host, '.claude', 'skills', 'b')).sort();
    assert.deepStrictEqual(b, ['SKILL.md', 'SKILL.md.new', 'SKILL.md.new-2.1.0-1'], `${point}: ${b.join(',')}`);
    assert.strictEqual(fs.readFileSync(path.join(f.host, '.claude', 'skills', 'b', 'SKILL.md.new'), 'utf8'), 'my merge in progress', point);
    assert.strictEqual(fs.readFileSync(path.join(f.host, '.claude', 'skills', 'b', 'SKILL.md.new-2.1.0-1'), 'utf8'), 'skill B v2', point);
    const mf = JSON.parse(fs.readFileSync(path.join(f.tool, '.install_manifest.json'), 'utf8'));
    assert.strictEqual(mf.version, '2.1.0', point);
    assert.deepStrictEqual(mf.skills, { a: sha('skill A v2'), b: sha('skill B v1 shipped') }, point);
  }
});

test('D1: doctor states — fresh (no fence expected), fence removed, partially removed, uninstalled', (t) => {
  const fresh = fixture(t);
  fs.rmSync(path.join(fresh.tool, 'platform_core', 'knowledge'), { recursive: true });
  run(fresh.plan, fresh.deps());
  assert.ok(!fs.existsSync(fenceFile(fresh.tool)), 'no fence placed when there was no knowledge folder');
  assert.deepStrictEqual(admin.report(fresh.tool, { testPlatform: true }).problems, [], 'no fence expected, none reported');
  const f = fixture(t);
  run(f.plan, f.deps());
  fs.rmSync(fenceFile(f.tool));
  assert.ok(admin.report(f.tool, { testPlatform: true }).problems.some((p) => /fence .* was removed/.test(p)), 'a removed fence is a problem');
  fs.renameSync(path.join(f.tool, 'workflows_and_pipelines'), path.join(f.root, 'w-elsewhere'));
  assert.strictEqual(admin.report(f.tool, { testPlatform: true }).status, 'partially-removed');
  fs.renameSync(path.join(f.root, 'w-elsewhere'), path.join(f.tool, 'workflows_and_pipelines'));
  const U = path.join(f.tool, '.upgrade', 'uninstall-29991231235959-00000000');
  fs.mkdirSync(U);
  for (const n of ['platform_core', 'workflows_and_pipelines', '.install_manifest.json']) fs.renameSync(path.join(f.tool, n), path.join(U, n));
  const un = admin.report(f.tool, { testPlatform: true });
  assert.strictEqual(un.status, 'uninstalled');
  assert.deepStrictEqual(un.problems, []);
  assert.deepStrictEqual(un.warnings, []);
});

test('a stored release changed after verification is refused at staging (PACKAGE_CHANGED); a clone is not checked', (t) => {
  const { checkStagedRelease } = require('../swap');
  const { makeFsOps } = require('../fsops');
  const crypto = require('crypto');
  const ctx = { fs, ops: makeFsOps() };
  const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'atp-staged-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const ver = path.join(root, '.versions', '2.1.0');
  const pkg = path.join(ver, 'package');
  fs.mkdirSync(path.join(pkg, 'platform_core', 'tools'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'platform_core', 'tools', 'x.js'), 'x\n');
  const mf = Buffer.from(JSON.stringify({ files: [{ path: 'platform_core/tools/x.js', sha256: sha('x\n'), size: 2 }] }));
  fs.writeFileSync(path.join(pkg, 'PAYLOAD-MANIFEST.json'), mf);
  fs.writeFileSync(path.join(ver, '.verified'), JSON.stringify({ payloadSha256: sha(mf) }));
  const staged = path.join(root, 'stage', 'platform_core');
  fs.cpSync(path.join(pkg, 'platform_core'), staged, { recursive: true });
  assert.doesNotThrow(() => checkStagedRelease(ctx, pkg, 'platform_core', staged));
  fs.writeFileSync(path.join(staged, 'tools', 'x.js'), 'changed\n');
  assert.throws(() => checkStagedRelease(ctx, pkg, 'platform_core', staged), (e) => e.code === 'PACKAGE_CHANGED' && /platform_core\/tools\/x\.js/.test(e.message));
  fs.writeFileSync(path.join(staged, 'tools', 'x.js'), 'x\n');
  fs.writeFileSync(path.join(staged, 'tools', 'extra.js'), 'e\n');
  assert.throws(() => checkStagedRelease(ctx, pkg, 'platform_core', staged), (e) => e.code === 'PACKAGE_CHANGED');
  fs.writeFileSync(path.join(ver, '.verified'), JSON.stringify({ payloadSha256: 'f'.repeat(64) }));
  assert.throws(() => checkStagedRelease(ctx, pkg, 'platform_core', staged), (e) => e.code === 'PACKAGE_CHANGED' && /differs from the verified one/.test(e.message));
  assert.doesNotThrow(() => checkStagedRelease(ctx, path.join(root, 'clone'), 'platform_core', staged), 'a clone has no stored manifest to check');
});

test('a journal read waits out a brief Windows sharing violation (EPERM/EBUSY) but not a real failure', () => {
  const { readStable } = require('../journal');
  let n = 0;
  const flaky = { readFileSync: () => { n += 1; if (n < 3) { const e = new Error('held'); e.code = n === 1 ? 'EPERM' : 'EBUSY'; throw e; } return Buffer.from('ok'); } };
  assert.strictEqual(readStable(flaky, 'x').toString(), 'ok');
  assert.strictEqual(n, 3);
  const gone = { readFileSync: () => { const e = new Error('gone'); e.code = 'ENOENT'; throw e; } };
  assert.throws(() => readStable(gone, 'x'), (e) => e.code === 'ENOENT');
  const held = { readFileSync: () => { const e = new Error('held'); e.code = 'EPERM'; throw e; } };
  assert.throws(() => readStable(held, 'x'), (e) => e.code === 'EPERM', 'gives up after a bounded wait');
});
