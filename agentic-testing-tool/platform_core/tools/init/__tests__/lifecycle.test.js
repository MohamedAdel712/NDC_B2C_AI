// Persistent-installation lifecycle (post-trial remediation D1–D5), Windows / local NTFS, real CLIs only.
// One sandbox installation lives through: baseline (abdb99f) install → promotion with the baseline code →
// Phase 4 upgrade → doctor + verify → promotion → re-install → upgrade → promotion → kill during an upgrade
// → doctor --repair (twice) → promotion → upgrade, with legacy-CLI and concurrency checks along the way.
// Every promotion step (propose, review, apply) runs through the installed knowledge_promotion CLI; the
// real heal flow runs through the installed run_manager CLI (see healFlow.js and PX-1 there).

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync, execFileSync } = require('child_process');

const { installation, healAndPromote, promoteFromFixtureSource, automationRoot } = require('./healFlow');
const { BASELINE_COMMIT, BASELINE_SKIP } = require('./baseline');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BIN = path.join(REPO, 'bin', 'agentic-testing.js');
const WIN = process.platform === 'win32';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('lifecycle: one installation through baseline, upgrades, re-installs, promotions, a kill and recovery', { skip: (!WIN && 'Windows-only target') || BASELINE_SKIP, timeout: 900000 }, async (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-life-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const old = path.join(work, 'atp-2.0.0');
  fs.mkdirSync(old);
  execFileSync('git', ['-C', REPO, 'archive', '--format=tar', '-o', path.join(work, 'old.tar'), BASELINE_COMMIT], { windowsHide: true });
  execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', path.join(work, 'old.tar'), '-C', old], { windowsHide: true });
  const OLD = path.join(old, 'bin', 'agentic-testing.js');
  const host = path.join(work, 'app');
  fs.mkdirSync(path.join(host, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(host, 'package.json'), '{"name":"app","version":"1.0.0","devDependencies":{"@playwright/test":"1.0.0"}}\n');
  fs.writeFileSync(path.join(host, 'tests', 'a.spec.ts'), '// team test\n');
  const tool = path.join(host, 'agentic-testing-tool');
  const cli = (bin, args) => { const r = spawnSync(process.execPath, [bin, ...args], { cwd: host, encoding: 'utf8', windowsHide: true }); return { code: r.status, text: `${r.stdout}\n${r.stderr}` }; };
  const ok = (bin, args) => { const r = cli(bin, args); assert.strictEqual(r.code, 0, `${args.join(' ')}\n${r.text}`); return r.text; };
  const ledger = () => JSON.parse(fs.readFileSync(path.join(tool, 'platform_core', 'knowledge', 'PROMOTION_LEDGER.json'), 'utf8'));
  const fence = () => JSON.parse(fs.readFileSync(path.join(tool, 'platform_core', 'knowledge', 'PROMOTION_LEDGER.json.lock'), 'utf8')).token;
  const manifest = () => JSON.parse(fs.readFileSync(path.join(tool, '.install_manifest.json'), 'utf8'));
  const doctorClean = (label) => {
    const r = cli(BIN, ['doctor', '--target', host]);
    assert.strictEqual(r.code, 0, `${label}: doctor\n${r.text}`);
    assert.doesNotMatch(r.text, /PROBLEM|WARNING|fence .* missing/, `${label}: doctor reports nothing wrong`);
    const v = cli(path.join(tool, 'platform_core', 'tools', 'knowledge_promotion', 'cli.js'), ['verify']);
    assert.strictEqual(v.code, 0, `${label}: knowledge verify\n${v.text}`);
  };
  const ws = installation(tool);
  const promoted = [];
  // A real heal → `state heal promote` → knowledge_promotion propose/review/apply, all by installed CLIs.
  const promote = (n) => {
    const r = healAndPromote(ws, n);
    assert.strictEqual(r.ledgerEntry.status, 'applied', `promotion ${n}`);
    assert.strictEqual(r.ledgerEntry.source.run, r.run, `promotion ${n}: provenance names the real heal run`);
    assert.strictEqual(r.ledgerEntry.source.entry, r.entry, `promotion ${n}: provenance names the heal-promoted entry`);
    assert.ok(r.ledgerEntry.provenance && r.ledgerEntry.provenance.rerun && r.ledgerEntry.provenance.validatedBy === 'QA Lead', `promotion ${n}: validation provenance`);
    assert.strictEqual(r.ledgerEntry.proposedBy, 'QA Lead');
    promoted.push(r.ledgerEntry);
    return r;
  };
  const allApplied = (label) => {
    const l = ledger();
    for (const p of promoted) {
      const e = l.entries.find((x) => x.id === p.id);
      assert.ok(e && e.status === 'applied' && e.review && e.review.by === 'Platform Lead', `${label}: ${p.id} applied with its approval`);
      const file = path.join(tool, 'platform_core', 'knowledge', e.currentTarget || e.target);
      assert.strictEqual(sha(fs.readFileSync(file)), e.writtenSha, `${label}: ${p.id} content intact`);
    }
  };
  const noDuplicateAlternatives = (label) => {
    for (const s of fs.readdirSync(path.join(host, '.claude', 'skills'))) {
      const extra = fs.readdirSync(path.join(host, '.claude', 'skills', s)).filter((n) => /^SKILL\.md\.new-/.test(n));
      assert.deepStrictEqual(extra, [], `${label}: ${s} has no duplicate alternative`);
    }
  };
  const manifestComplete = (label) => {
    const m = manifest();
    assert.strictEqual(m.manifestVersion, 2, label);
    assert.strictEqual(m.version, require(path.join(REPO, 'package.json')).version, `${label}: version`);
    assert.strictEqual(Object.keys(m.skills).length, 8, `${label}: 8 Skill hashes`);
  };

  // 1. Baseline install (abdb99f) and a promotion made by the baseline's own code. The baseline scanner
  //    still has PX-1, so its pre-existing promotion is taken from a fixture source run (legacy state only);
  //    every promotion made by this version below comes from a real heal run.
  ok(OLD, ['init', '--target', host, '--yes', '--no-mcp', '--git-mode', 'off']);
  let cfg = fs.readFileSync(path.join(tool, 'platform.config.json'));
  const legacyPromotion = promoteFromFixtureSource(ws, path.join(work, 'source-legacy'), 1);
  assert.strictEqual(legacyPromotion.ledgerEntry.status, 'applied');
  promoted.push(legacyPromotion.ledgerEntry);
  // 5. Phase 4 upgrade of the same installation.
  ok(BIN, ['upgrade', '--target', host, '--yes', '--attest-quiescent']);
  doctorClean('after first upgrade');
  assert.ok(cfg.equals(fs.readFileSync(path.join(tool, 'platform.config.json'))), 'configuration byte-identical after the first upgrade');
  // The team then configures the Automation Root — a deliberate change, never an install side effect — and every
  // later re-install and upgrade must keep THAT configuration byte for byte.
  automationRoot(ws);
  cfg = fs.readFileSync(path.join(tool, 'platform.config.json'));
  allApplied('after first upgrade');
  const token = fence();
  manifestComplete('after first upgrade');
  // Legacy code after the upgrade: the 2.0.0 CLI cannot upgrade or uninstall; legacy lock code waits on
  // the permanent fence and gives up (LOCK_TIMEOUT), so it writes nothing.
  for (const cmd of ['upgrade', 'uninstall']) assert.match(cli(OLD, [cmd, '--target', host, '--yes']).text, /CALLER_REFUSED|Refused/, `old ${cmd}`);
  const legacyLock = require(path.join(old, 'platform_core', 'tools', 'run_manager', 'atomicFile.js'));
  assert.throws(() => legacyLock.withFileLock(path.join(tool, 'platform_core', 'knowledge', 'PROMOTION_LEDGER.json.lock'), () => {}, { timeoutMs: 300 }), (e) => e.code === 'LOCK_TIMEOUT');
  // 7. Real heal-and-promote after the upgrade (PX-1 fixed: the entry's run name and timestamps pass the
  //    scanner), twice; the permanent fence is untouched by promotions.
  const fenceBytes = fs.readFileSync(path.join(tool, 'platform_core', 'knowledge', 'PROMOTION_LEDGER.json.lock'));
  const p2 = promote(2);
  assert.match(fs.readFileSync(path.join(ws.data, 'knowledge', 'patterns', 'repair', `${p2.entry}.md`), 'utf8'), /__\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}__/, 'the promoted entry names its run folder (the PX-1 case)');
  promote(3);
  assert.ok(fenceBytes.equals(fs.readFileSync(path.join(tool, 'platform_core', 'knowledge', 'PROMOTION_LEDGER.json.lock'))), 'fence bytes unchanged by promotions');
  // 8. Re-install and upgrade again.
  ok(BIN, ['init', '--target', host, '--yes', '--attest-quiescent']);
  ok(BIN, ['upgrade', '--target', host, '--yes', '--attest-quiescent']);
  assert.strictEqual(fence(), token, 'fence identity across cycles');
  promote(4);
  doctorClean('after re-install and upgrade');
  allApplied('after re-install and upgrade');
  manifestComplete('after re-install and upgrade');
  noDuplicateAlternatives('after re-install and upgrade');
  assert.ok(cfg.equals(fs.readFileSync(path.join(tool, 'platform.config.json'))), 'configuration byte-identical');
  assert.strictEqual(fs.readFileSync(path.join(host, 'tests', 'a.spec.ts'), 'utf8'), '// team test\n');
  const txs = fs.readdirSync(path.join(tool, '.upgrade')).filter((n) => n.startsWith('tx-'));
  assert.ok(txs.length >= 3);
  for (const x of txs.filter((n) => fs.existsSync(path.join(tool, '.upgrade', n, 'old')))) assert.ok(fs.existsSync(path.join(tool, '.upgrade', x, 'old', 'platform_core')), `${x} archive intact`);

  // Concurrency: a running promotion (holding the installation's operation lock) excludes an upgrade.
  const ready = path.join(work, 'holder-ready');
  const code = `const opl=require(${JSON.stringify(path.join(tool, 'platform_core', 'tools', 'platform_paths', 'operationLock.js'))});`
    + `opl.acquire(${JSON.stringify(tool)},{kind:'promotion',label:'held by test'});require('fs').writeFileSync(${JSON.stringify(ready)},'x');`
    + 'for(;;)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1000);';
  const holder = spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
  const holderExit = new Promise((r) => holder.on('exit', r));
  for (let i = 0; i < 300 && !fs.existsSync(ready); i += 1) await new Promise((r) => setTimeout(r, 50));
  const blocked = cli(BIN, ['upgrade', '--target', host, '--yes', '--attest-quiescent']);
  assert.notStrictEqual(blocked.code, 0);
  assert.match(blocked.text, /promotion/);
  holder.kill();
  await holderExit;

  // 12. Kill an upgrade mid-transaction, recover twice, then promote and upgrade again.
  const up = path.join(tool, '.upgrade');
  const seen = new Set(fs.readdirSync(up));
  const p = spawn(process.execPath, [BIN, 'upgrade', '--target', host, '--yes', '--attest-quiescent'], { cwd: host, stdio: 'ignore' });
  const exited = new Promise((r) => p.on('exit', r));
  let killed = false;
  const timer = setInterval(() => {
    try {
      const tx = fs.readdirSync(up).find((n) => n.startsWith('tx-') && !seen.has(n));
      // Mid-transaction (well before the last records), so a fast machine cannot finish before the kill lands.
      if (tx && fs.readdirSync(path.join(up, tx, 'journal')).length >= 12 && !killed) { killed = true; p.kill(); }
    } catch { /* not yet */ }
  }, 1);
  await exited;
  clearInterval(timer);
  assert.ok(killed, 'the upgrade was killed mid-transaction'); {
    assert.strictEqual(cli(BIN, ['doctor', '--target', host]).code, 1, 'doctor flags the interrupted transaction');
    assert.throws(() => healAndPromote(ws, 9), /interrupted|doctor --repair/, 'a real promotion waits for recovery');
    ok(BIN, ['doctor', '--target', host, '--repair']);
    ok(BIN, ['doctor', '--target', host, '--repair']);
  }
  t.diagnostic('kill during upgrade: performed');
  doctorClean('after recovery');
  manifestComplete('after recovery');
  noDuplicateAlternatives('after recovery');
  promote(5);
  ok(BIN, ['upgrade', '--target', host, '--yes', '--attest-quiescent']);
  doctorClean('final');
  allApplied('final');
  assert.strictEqual(fence(), token, 'fence identity after recovery');
  assert.ok(cfg.equals(fs.readFileSync(path.join(tool, 'platform.config.json'))), 'configuration byte-identical at the end');
});
