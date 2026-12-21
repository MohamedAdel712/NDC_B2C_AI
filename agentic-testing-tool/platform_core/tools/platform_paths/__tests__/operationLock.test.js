// Operation lock (D2/D3): the permanent legacy fence is recognised and never mistaken for an active
// operation; the operation lock excludes concurrent operations, is taken over only from a holder that has
// really ended (real processes on Windows), and fails closed when it cannot be read.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const opl = require('../operationLock');

const WIN = process.platform === 'win32';
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-oplock-')); t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return d; };

test('permanent fence: recognised by content and far-future mtime; a legacy lock, a reset mtime or garbage is not the fence', (t) => {
  const d = tmp(t);
  const f = path.join(d, 'PROMOTION_LEDGER.json.lock');
  fs.writeFileSync(f, `${JSON.stringify({ token: 'phase4:tx-1:abc', pid: null, at: 'x', fence: 'phase4', txid: 'tx-1' })}\n`);
  fs.utimesSync(f, opl.FENCE_MTIME, opl.FENCE_MTIME);
  assert.strictEqual(opl.isPermanentFence(f), true);
  fs.utimesSync(f, new Date(), new Date());
  assert.strictEqual(opl.isPermanentFence(f), false, 'reset mtime: legacy code could take it over again');
  fs.writeFileSync(f, `${JSON.stringify({ token: '123:abc', pid: 123, at: 'x' })}\n`);
  fs.utimesSync(f, opl.FENCE_MTIME, opl.FENCE_MTIME);
  assert.strictEqual(opl.isPermanentFence(f), false, 'a legacy lock with a pid');
  fs.writeFileSync(f, 'garbage');
  assert.strictEqual(opl.isPermanentFence(f), false);
  assert.strictEqual(opl.isPermanentFence(path.join(d, 'absent')), false);
});

test('rootForKnowledge: an installation\'s own knowledge folder is governed at its Tool Root', () => {
  const r = path.resolve('/x/tool');
  assert.strictEqual(opl.rootForKnowledge(path.join(r, 'platform_core', 'knowledge')), r);
  assert.strictEqual(opl.rootForKnowledge(path.resolve('/elsewhere/kb')), path.resolve('/elsewhere/kb'));
});

test('exclusive: a second acquire waits and refuses; release frees it; nothing is left behind', (t) => {
  const d = tmp(t);
  const a = opl.acquire(d, { kind: 'promotion' });
  assert.throws(() => opl.acquire(d, { kind: 'upgrade', timeoutMs: 300 }), (e) => e.code === 'OPERATION_ACTIVE');
  a.release();
  const b = opl.acquire(d, { kind: 'upgrade' });
  b.release();
  assert.deepStrictEqual(fs.readdirSync(d), [], 'lock and live folders removed');
});

test('takeover rules: a dead promotion is taken over by anyone; a dead upgrade only by recovery', (t) => {
  const d = tmp(t);
  opl.acquire(d, { kind: 'promotion' }).abandon();
  opl.acquire(d, { kind: 'promotion' }).release();
  opl.acquire(d, { kind: 'upgrade' }).abandon();
  assert.throws(() => opl.acquire(d, { kind: 'promotion' }), (e) => e.code === 'OPERATION_INTERRUPTED');
  assert.throws(() => opl.acquire(d, { kind: 'uninstall' }), (e) => e.code === 'OPERATION_INTERRUPTED');
  assert.strictEqual(opl.inspect(d).state, 'held', 'still there after the refusals');
  opl.acquire(d, { kind: 'recovery' }).release();
  assert.strictEqual(opl.inspect(d).state, 'free');
});

test('fail closed: a malformed lock is never taken over or removed', (t) => {
  const d = tmp(t);
  fs.mkdirSync(opl.lockDir(d));
  assert.throws(() => opl.acquire(d, { kind: 'recovery' }), (e) => e.code === 'OPERATION_LOCK_MALFORMED');
  fs.writeFileSync(path.join(opl.lockDir(d), 'owner.json'), JSON.stringify({ kind: 'nonsense', token: 'x' }));
  assert.throws(() => opl.acquire(d, { kind: 'recovery' }), (e) => e.code === 'OPERATION_LOCK_MALFORMED');
  assert.ok(fs.existsSync(path.join(opl.lockDir(d), 'owner.json')));
});

function holder(dir, kind, readyFile) {
  const code = `const opl=require(${JSON.stringify(path.join(__dirname, '..', 'operationLock.js'))});`
    + `opl.acquire(${JSON.stringify(dir)},{kind:${JSON.stringify(kind)}});require('fs').writeFileSync(${JSON.stringify(readyFile)},'x');`
    + 'for(;;)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1000);';
  const p = spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
  const exited = new Promise((res) => p.on('exit', res));
  return { p, exited };
}
const waitFor = async (f) => { for (let i = 0; i < 300 && !fs.existsSync(f); i += 1) await new Promise((r) => setTimeout(r, 50)); assert.ok(fs.existsSync(f), 'holder ready'); };

test('real processes (Windows): a paused holder is never taken over; once killed, its lock is taken over', { skip: !WIN && 'Windows liveness handle' }, async (t) => {
  const d = tmp(t);
  const ready = path.join(os.tmpdir(), `oplock-ready-${process.pid}-${Date.now()}`);
  const h = holder(d, 'promotion', ready);
  t.after(() => { try { h.p.kill(); } catch { /* gone */ } fs.rmSync(ready, { force: true }); });
  await waitFor(ready);
  assert.throws(() => opl.acquire(d, { kind: 'upgrade', timeoutMs: 500 }), (e) => e.code === 'OPERATION_ACTIVE', 'alive holder');
  assert.throws(() => opl.acquire(d, { kind: 'recovery', timeoutMs: 200 }), (e) => e.code === 'OPERATION_ACTIVE', 'not even recovery takes a live holder over');
  h.p.kill(); // TerminateProcess
  await h.exited;
  const mine = opl.acquire(d, { kind: 'upgrade' });
  mine.release();
});

test('real processes (Windows): a killed upgrade holder blocks promotion until recovery', { skip: !WIN && 'Windows liveness handle' }, async (t) => {
  const d = tmp(t);
  const ready = path.join(os.tmpdir(), `oplock-ready-u-${process.pid}-${Date.now()}`);
  const h = holder(d, 'upgrade', ready);
  t.after(() => { try { h.p.kill(); } catch { /* gone */ } fs.rmSync(ready, { force: true }); });
  await waitFor(ready);
  h.p.kill();
  await h.exited;
  assert.throws(() => opl.acquire(d, { kind: 'promotion' }), (e) => e.code === 'OPERATION_INTERRUPTED');
  opl.acquire(d, { kind: 'recovery' }).release();
  opl.acquire(d, { kind: 'promotion' }).release();
});
