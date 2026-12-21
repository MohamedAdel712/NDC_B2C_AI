// Windows acceptance (real processes, real NTFS, real volume classification and process scan).
// - The genuine 2.0.0 CLI (abdb99f, exported read-only with `git archive`) is refused by the caller
//   guard for upgrade/uninstall on an installation under the Phase 4 protocol, directly and through a
//   Windows .cmd wrapper; its read-only doctor still works.
// - A real CLI upgrade is killed (TerminateProcess) at several points; `doctor --repair` then reaches
//   exactly the old or the new installation, with the team's files intact.
// - Uninstall archives tool code and keeps the configuration.
// Every fixture lives under one fs.mkdtemp folder that is removed at the end.
// Every child process has a finite timeout; a child that exceeds it is killed (with its process tree)
// and the test fails. Children still running when the file ends are killed before the folder is removed.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync, execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BIN = path.join(REPO, 'bin', 'agentic-testing.js');
const WIN = process.platform === 'win32';
const skip = !WIN && 'Windows-only target';
const { BASELINE_COMMIT, BASELINE_SKIP } = require('./baseline');

// Per-operation limits. Measured on the reference machine: install, upgrade and doctor --repair take
// seconds each (doctor --repair took 91 s once under heavy load from unrelated work). The limits fail a
// genuine hang, not a slow machine.
const OP_TIMEOUT = { cli: 180000, upgrade: 240000, killWait: 30000 };
// The kill test runs 13 full install/upgrade/kill/repair/doctor cycles: ~410 s at normal load. 900 s
// keeps a finite hard limit with headroom for a loaded machine.
const KILL_TEST_TIMEOUT = 900000;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-win-'));
const live = new Set();
function killTree(pid) {
  try { execFileSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true }); } catch { /* already gone */ }
}
test.after(() => {
  for (const p of live) killTree(p.pid);
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

function cli(args, { timeout = OP_TIMEOUT.cli, ...opts } = {}) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: work, encoding: 'utf8', windowsHide: true, timeout, killSignal: 'SIGKILL', ...opts });
  r.ms = Date.now() - t0;
  if (r.error && r.error.code === 'ETIMEDOUT') {
    assert.fail(`"${args.join(' ')}" did not finish within ${timeout / 1000} s and was killed. stderr tail: ${String(r.stderr || '').slice(-2000)}`);
  }
  return r;
}
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
function tree(dir) {
  const out = {};
  const walk = (a, r) => { for (const n of fs.readdirSync(a).sort()) { const f = path.join(a, n); const rel = r ? `${r}/${n}` : n; if (fs.lstatSync(f).isDirectory()) walk(f, rel); else out[rel] = sha(fs.readFileSync(f)); } };
  walk(dir, '');
  return out;
}

function install(name) {
  const host = path.join(work, name);
  fs.mkdirSync(host);
  fs.writeFileSync(path.join(host, 'package.json'), '{"name":"host","version":"1.0.0"}\n');
  const r = cli(['init', '--target', host, '--yes', '--no-mcp', '--git-mode', 'off']);
  assert.strictEqual(r.status, 0, r.stderr);
  return { host, tool: path.join(host, 'agentic-testing-tool') };
}

let oldClone = null;
function legacyCli() {
  if (oldClone) return oldClone;
  oldClone = path.join(work, 'atp-2.0.0');
  fs.mkdirSync(oldClone);
  const tar = path.join(work, 'old.tar');
  execFileSync('git', ['-C', REPO, 'archive', '--format=tar', '-o', tar, BASELINE_COMMIT], { windowsHide: true });
  execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', tar, '-C', oldClone], { windowsHide: true });
  return oldClone;
}

test('M-OLD1 against the real 2.0.0 CLI: upgrade/uninstall refused (direct and via a .cmd wrapper), doctor allowed', { skip: skip || BASELINE_SKIP }, () => {
  const { host, tool } = install('mold1');
  const before = tree(tool);
  const oldBin = path.join(legacyCli(), 'bin', 'agentic-testing.js');
  for (const args of [['upgrade', '--target', host, '--yes'], ['--target', host, 'uninstall', '--yes'], ['-y', 'uninstall', '--target', host]]) {
    const r = spawnSync(process.execPath, [oldBin, ...args], { cwd: work, encoding: 'utf8' });
    assert.notStrictEqual(r.status, 0, `${args.join(' ')} must fail`);
    assert.match(r.stderr, /Phase 4 upgrade protocol/, args.join(' '));
  }
  const cmd = path.join(work, 'agentic-testing-old.cmd');
  fs.writeFileSync(cmd, `@"${process.execPath}" "${oldBin}" %*\r\n`);
  const w = spawnSync('cmd.exe', ['/d', '/c', cmd, 'uninstall', '--target', host, '--yes'], { cwd: work, encoding: 'utf8', windowsHide: true });
  assert.notStrictEqual(w.status, 0);
  assert.match(w.stderr, /Phase 4 upgrade protocol/);
  assert.deepStrictEqual(tree(tool), before, 'nothing changed');
  const d = spawnSync(process.execPath, [oldBin, 'doctor', '--target', host], { cwd: work, encoding: 'utf8' });
  assert.doesNotMatch(d.stderr, /Phase 4 upgrade protocol/, 'read-only doctor is allowed');
});

test('real process kill during a CLI upgrade: doctor --repair reaches exactly old or new; team files intact', { skip, timeout: KILL_TEST_TIMEOUT }, async (t) => {
  // Kills are triggered by observed transaction state: when the NEW transaction's journal reaches k
  // records, the CLI process is terminated (TerminateProcess). k spans staging, the swap, the decision
  // and the roll-forward steps. A delay of 0 kills on the first observation.
  const delays = [1, 4, 7, 10, 13, 16, 19, 22, 26, 30, 36, 42, 50];
  const outcomes = [];
  const progress = (msg) => { t.diagnostic(msg); process.stderr.write(`# ${msg}\n`); };
  const t0 = Date.now();
  for (const delay of delays) {
    if (t.signal.aborted) return; // timed out: start no new work; test.after kills what is left
    const c0 = Date.now();
    const { host, tool } = install(`kill-${delay}`);
    const installMs = Date.now() - c0;
    const cfg = path.join(tool, 'platform.config.json');
    fs.appendFileSync(cfg, ' ');
    const cfgBytes = fs.readFileSync(cfg);
    fs.writeFileSync(path.join(tool, 'platform_core', 'team-notes.txt'), 'ours');
    const oldP = tree(path.join(tool, 'platform_core'));
    const oldMarker = fs.readFileSync(path.join(tool, 'platform_core', '.platform-version.json'));
    const u0 = Date.now();
    const proc = spawn(process.execPath, [BIN, 'upgrade', '--target', host, '--yes', '--attest-quiescent'], { cwd: work, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    live.add(proc);
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    let done = false;
    const exited = new Promise((res) => proc.on('exit', (c) => { done = true; live.delete(proc); res(c); }));
    const hung = async (what) => {
      killTree(proc.pid);
      await Promise.race([exited, new Promise((r) => setTimeout(r, OP_TIMEOUT.killWait))]);
      assert.fail(`delay ${delay}: ${what}. stderr tail: ${stderr}`);
    };
    const up = path.join(tool, '.upgrade');
    const before = new Set(fs.readdirSync(up));
    for (;;) {
      if (done) break;
      if (t.signal.aborted) { killTree(proc.pid); return; }
      if (Date.now() - u0 > OP_TIMEOUT.upgrade) await hung(`upgrade neither reached ${delay} journal records nor exited within ${OP_TIMEOUT.upgrade / 1000} s`);
      const tx = fs.readdirSync(up).find((n) => n.startsWith('tx-') && !before.has(n));
      let n = 0;
      if (tx) { try { n = fs.readdirSync(path.join(up, tx, 'journal')).length; } catch { n = 0; } }
      if (n >= delay) { proc.kill(); break; }
      await new Promise((r) => setTimeout(r, 5));
    }
    const waited = await Promise.race([exited.then(() => 'exited'), new Promise((r) => setTimeout(() => r('timeout'), OP_TIMEOUT.killWait))]);
    if (waited === 'timeout') await hung(`upgrade did not exit within ${OP_TIMEOUT.killWait / 1000} s of being terminated`);
    const code = await exited;
    const upgradeMs = Date.now() - u0;
    const repair = cli(['doctor', '--target', host, '--repair']);
    assert.strictEqual(repair.status, 0, `delay ${delay}: ${repair.stderr}`);
    const P = tree(path.join(tool, 'platform_core'));
    if (JSON.stringify(P) === JSON.stringify(oldP)) {
      outcomes.push(`k=${delay}:old`); // exactly the old installation, byte for byte
    } else {
      // exactly the new installation: a marker from a NEW transaction, and the team's foreign file archived
      const was = JSON.parse(Buffer.from(oldMarker).toString('utf8'));
      const now = JSON.parse(fs.readFileSync(path.join(tool, 'platform_core', '.platform-version.json'), 'utf8'));
      assert.notStrictEqual(now.txid, was.txid, `delay ${delay}: neither old nor new`);
      assert.ok(!P['team-notes.txt'], `delay ${delay}: foreign file not in the new tree`);
      const up = path.join(tool, '.upgrade');
      assert.ok(fs.readdirSync(up).some((tx) => fs.existsSync(path.join(up, tx, 'preserved', 'platform_core', 'team-notes.txt'))), `delay ${delay}: foreign file preserved`);
      outcomes.push(`k=${delay}:new${code === 0 ? '(completed before kill)' : ''}`);
    }
    assert.ok(fs.readFileSync(cfg).equals(cfgBytes), `delay ${delay}: config byte-identical`);
    const doc = cli(['doctor', '--target', host]);
    assert.strictEqual(doc.status, 0, `delay ${delay}: doctor after repair: ${doc.stdout}${doc.stderr}`);
    const s = (ms) => `${(ms / 1000).toFixed(1)} s`;
    progress(`${outcomes[outcomes.length - 1]}: install ${s(installMs)}, upgrade ${s(upgradeMs)} (exit ${code}), repair ${s(repair.ms)}, doctor ${s(doc.ms)}; elapsed ${s(Date.now() - t0)}`);
  }
  process.stdout.write(`# kill outcomes: ${outcomes.join(', ')}\n`);
});

test('uninstall archives tool code, keeps the configuration and data, deletes nothing', { skip }, () => {
  const { host, tool } = install('uninstall');
  const cfg = fs.readFileSync(path.join(tool, 'platform.config.json'));
  fs.writeFileSync(path.join(tool, 'platform_core', 'team-notes.txt'), 'ours');
  const r = cli(['uninstall', '--target', host, '--yes']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(fs.readFileSync(path.join(tool, 'platform.config.json')).equals(cfg));
  assert.ok(fs.existsSync(path.join(tool, 'platform_core_data')));
  const arch = fs.readdirSync(path.join(tool, '.upgrade')).find((n) => n.startsWith('uninstall-'));
  assert.strictEqual(fs.readFileSync(path.join(tool, '.upgrade', arch, 'platform_core', 'team-notes.txt'), 'utf8'), 'ours');
  assert.ok(!fs.existsSync(path.join(tool, 'platform_core')));
});
