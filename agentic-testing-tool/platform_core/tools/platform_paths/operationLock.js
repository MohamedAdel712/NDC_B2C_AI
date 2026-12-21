// Operation ownership (Phase 4, D2/D3) — one exclusive owner per installation for every operation that
// changes Platform Knowledge or the tool trees: knowledge promotion (propose/review/apply), install/
// upgrade transactions, their recovery, and uninstall.
//
// TWO DIFFERENT THINGS share the promotion ledger's neighbourhood and must never be confused:
//
//   The PERMANENT LEGACY FENCE  <toolRoot>/platform_core/knowledge/PROMOTION_LEDGER.json.lock
//     Written by the first Phase 4 transaction and kept for the life of the installation (pid null, mtime
//     in 2100). Legacy promotion code (atomicFile.withFileLock) waits on it and times out, so an old CLI
//     or an old clone never writes the ledger again. It does NOT mean that anything is running.
//
//   The OPERATION LOCK          <toolRoot>/.agentic-operation/
//     Held by a running new-code operation for exactly as long as it runs. A folder published by an
//     atomic rename with owner.json already inside it (so it is never half-written). Before publishing,
//     the owner creates its own liveness folder <toolRoot>/.agentic-operation.live-<id>/ and keeps the
//     `hold` file inside it open for its whole lifetime; owner.json names that folder.
//
// Liveness (whether a holder still runs):
//   Windows  NTFS refuses to rename a folder with an open file inside, so a successful rename of the
//            holder's live folder (or its absence) proves the holder has ended (measured behaviour on
//            Windows 11 / NTFS / Node.js 22.23.5 — see PHASE4-DESIGN §5). EPERM/EBUSY/EACCES ⇒ alive.
//   POSIX    same host and the recorded pid no longer exists (ESRCH) ⇒ ended; anything else ⇒ alive.
// A holder that ended without releasing leaves a STALE lock. Who may take a stale lock over:
//   released marker present (it finished)           ⇒ anyone
//   holder kind 'promotion'                          ⇒ anyone (promotion steps are re-checked against
//                                                      the ledger; nothing it wrote is discarded)
//   holder kind 'upgrade' | 'recovery' | 'uninstall' ⇒ only 'recovery' (agentic-testing doctor --repair)
// A lock that cannot be read or classified (malformed, not a folder, unknown holder) is never taken
// over: every operation refuses and doctor reports it (fail closed).

'use strict';

const realFs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const LOCK_NAME = '.agentic-operation';
const FENCE_REL = path.join('knowledge', 'PROMOTION_LEDGER.json.lock');
const FENCE_MTIME = new Date('2100-01-01T00:00:00Z');
const KINDS = new Set(['promotion', 'upgrade', 'recovery', 'uninstall', 'maintenance']);

class OperationLockError extends Error {
  constructor(message, code, holder = null) {
    super(message);
    this.name = 'OperationLockError';
    this.code = code;
    this.holder = holder;
  }
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms));

/**
 * The permanent legacy fence, recognised by content AND its far-future mtime. A legacy lock (a pid, no
 * fence field), a fence whose mtime was reset (legacy code could take it over again) or an unreadable
 * file is NOT the fence.
 */
function isPermanentFence(file, fs = realFs) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) return false;
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    return rec && rec.fence === 'phase4' && rec.pid === null && typeof rec.txid === 'string'
      && typeof rec.token === 'string' && rec.token.startsWith('phase4:')
      && Math.abs(st.mtimeMs - FENCE_MTIME.getTime()) < 2000;
  } catch { return false; }
}

/**
 * The folder whose operation lock governs `knowledgeDir`: the Tool Root when it is the installation's own
 * platform_core/knowledge, otherwise the (registered) knowledge folder itself.
 */
function rootForKnowledge(knowledgeDir) {
  const k = path.resolve(knowledgeDir);
  const p = path.dirname(k);
  return path.basename(k) === 'knowledge' && path.basename(p) === 'platform_core' ? path.dirname(p) : k;
}

const lockDir = (root) => path.join(path.resolve(root), LOCK_NAME);

function readOwner(dir, fs) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf8')); } catch { return null; }
}

/** Removes a lock folder this process owns or has proven stale (owner.json, hold, released only). */
function removeLockFolder(dir, fs) {
  for (const n of ['owner.json', 'hold', 'released']) { try { fs.unlinkSync(path.join(dir, n)); } catch { /* absent */ } }
  try { fs.rmdirSync(dir); } catch { /* a stray file: left in place, harmless */ }
}

/**
 * Inspects the lock of `root` without changing it: { state: 'free' | 'held' | 'malformed', holder, dir }.
 * 'held' says nothing about liveness (that needs the probe, which only acquire performs).
 */
function inspect(root, { fs = realFs } = {}) {
  const dir = lockDir(root);
  let st;
  try { st = fs.lstatSync(dir); } catch { return { state: 'free', holder: null, dir }; }
  if (!st.isDirectory()) return { state: 'malformed', holder: null, dir, why: 'not a folder' };
  const holder = readOwner(dir, fs);
  if (!holder || !KINDS.has(holder.kind) || typeof holder.token !== 'string') return { state: 'malformed', holder, dir, why: 'owner record missing or unreadable' };
  let released = false;
  try { released = fs.lstatSync(path.join(dir, 'released')).isFile(); } catch { /* not released */ }
  return { state: 'held', holder, dir, released };
}

// Tokens this very process abandoned (handle closed without release — a simulated death in tests). The
// process knows for certain that nobody in it still holds them; another process cannot use this.
const abandoned = new Set();

/** POSIX liveness: 'dead' only when the holder ran on this host and its pid is gone. */
function posixLiveness(holder) {
  if (holder && abandoned.has(holder.token)) return 'dead';
  if (!holder || holder.host !== os.hostname() || !Number.isInteger(holder.pid)) return 'alive';
  if (holder.pid === process.pid) return 'alive';
  try { process.kill(holder.pid, 0); return 'alive'; } catch (err) { return err.code === 'ESRCH' ? 'dead' : 'alive'; }
}

function mayTakeOver(holder, released, kind) {
  if (released) return true;
  if (holder.kind === 'promotion') return true;
  return kind === 'recovery';
}

/**
 * Acquires the operation lock of `root` for `kind`. Waits up to `timeoutMs` for a live holder, then
 * throws OPERATION_ACTIVE. Returns a handle: { release(), abandon(), holder }.
 */
function acquire(root, { kind, label = '', timeoutMs = 0, fs = realFs, platform = process.platform, now = () => Date.now() } = {}) {
  if (!KINDS.has(kind)) throw new OperationLockError(`Unknown operation kind ${kind}.`, 'INVALID_ARGUMENT');
  const dir = lockDir(root);
  const started = now();
  const hex = crypto.randomBytes(8).toString('hex');
  const me = { token: `${kind}:${process.pid}:${hex}`, kind, label, pid: process.pid, host: os.hostname(), platform, at: new Date(now()).toISOString(), live: `${LOCK_NAME}.live-${hex}` };

  for (;;) {
    const seen = inspect(root, { fs });
    if (seen.state === 'malformed') {
      throw new OperationLockError(`The operation lock ${dir} is malformed (${seen.why}); nothing was changed. Inspect it with \`agentic-testing doctor\`; it is never removed automatically.`, 'OPERATION_LOCK_MALFORMED', seen.holder);
    }
    if (seen.state === 'free') {
      // 1. The liveness handle exists and is open BEFORE the lock is visible, so there is no moment in
      //    which a published lock has no live holder handle.
      const live = path.join(path.dirname(dir), me.live);
      fs.mkdirSync(live);
      const hold = fs.openSync(path.join(live, 'hold'), 'wx');
      // 2. Publish: a private folder with the complete owner record, renamed into place in one call.
      const tmp = `${dir}.tmp-${hex}`;
      const dropLive = () => { try { fs.closeSync(hold); } catch { /* closed */ } removeLockFolder(live, fs); };
      try {
        fs.mkdirSync(tmp);
        const fd = fs.openSync(path.join(tmp, 'owner.json'), 'wx');
        try { fs.writeSync(fd, `${JSON.stringify(me, null, 2)}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      } catch (err) { removeLockFolder(tmp, fs); dropLive(); throw err; }
      try {
        fs.renameSync(tmp, dir);
      } catch (err) {
        removeLockFolder(tmp, fs);
        dropLive();
        if (['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'EBUSY'].includes(err.code)) { sleepSync(20); continue; } // someone else won
        throw err;
      }
      const mine = readOwner(dir, fs);
      if (!mine || mine.token !== me.token) {
        dropLive();
        throw new OperationLockError('The operation lock changed hands while it was being acquired; nothing was changed. Retry.', 'OPERATION_ACTIVE', mine);
      }
      return makeHandle(dir, live, me, hold, fs);
    }

    // Held. Is the holder still running?
    const { holder, released } = seen;
    const holderLive = typeof holder.live === 'string' && /^[.\w-]+$/.test(holder.live) ? path.join(path.dirname(dir), holder.live) : null;
    let verdict = released ? 'dead' : null;
    if (!verdict && platform === 'win32') {
      if (!holderLive) verdict = 'unknown';
      else {
        // The holder created its live folder before publishing and removes it only after releasing, so
        // a missing live folder means the holder is gone; a folder that can be renamed has no open hold.
        const probe = `${holderLive}.probe-${crypto.randomBytes(4).toString('hex')}`;
        try { fs.renameSync(holderLive, probe); verdict = 'dead'; removeLockFolder(probe, fs); } catch (err) {
          if (err.code === 'ENOENT') verdict = 'dead';
          else verdict = ['EPERM', 'EBUSY', 'EACCES'].includes(err.code) ? 'alive' : 'unknown';
        }
      }
    } else if (!verdict) verdict = posixLiveness(holder);

    if (verdict === 'dead') {
      // The holder may simply have finished between the read and the probe: judge the lock as it is now.
      const again = inspect(root, { fs });
      if (again.state !== 'held' || again.holder.token !== holder.token) continue;
      if (!mayTakeOver(holder, released || again.released, kind)) {
        throw new OperationLockError(`An interrupted ${holder.kind}${holder.label ? ` (${holder.label})` : ''} owns this installation (pid ${holder.pid}, ${holder.at}); run \`agentic-testing doctor --repair\` first. Nothing was changed.`, 'OPERATION_INTERRUPTED', holder);
      }
      const stale = `${dir}.stale-${crypto.randomBytes(6).toString('hex')}`;
      try { fs.renameSync(dir, stale); } catch (err) { if (err.code === 'ENOENT') continue; throw err; }
      const moved = readOwner(stale, fs);
      if (!moved || moved.token !== holder.token) { try { fs.renameSync(stale, dir); } catch { /* path re-taken */ } continue; } // not the lock judged
      removeLockFolder(stale, fs);
      if (holderLive) removeLockFolder(holderLive, fs);
      continue;
    }
    if (now() - started >= timeoutMs) {
      throw new OperationLockError(`Another ${holder.kind}${holder.label ? ` (${holder.label})` : ''} is running on this installation (pid ${holder.pid}, since ${holder.at}); nothing was changed. Retry when it has finished.`, verdict === 'unknown' ? 'OPERATION_UNKNOWN' : 'OPERATION_ACTIVE', holder);
    }
    sleepSync(50 + Math.floor(Math.random() * 50));
  }
}

function makeHandle(dir, live, me, hold, fs) {
  let fd = hold;
  return {
    holder: me,
    dir,
    /** Normal end: mark released, remove the lock (only if it is still ours), then the live handle. */
    release() {
      if (fd === null) return;
      try { fs.writeFileSync(path.join(dir, 'released'), `${new Date().toISOString()}\n`, { flag: 'wx' }); } catch { /* already marked or gone */ }
      const gone = `${dir}.released-${crypto.randomBytes(6).toString('hex')}`;
      let moved = false;
      try { fs.renameSync(dir, gone); moved = true; } catch { /* taken over as released by a waiter: fine */ }
      if (moved) {
        const rec = readOwner(gone, fs);
        if (rec && rec.token === me.token) removeLockFolder(gone, fs);
        else { try { fs.renameSync(gone, dir); } catch { /* the path was taken again */ } }
      }
      fs.closeSync(fd);
      fd = null;
      removeLockFolder(live, fs);
    },
    /** Simulated or real process death in tests: the handle closes, nothing is marked. */
    abandon() { if (fd !== null) { fs.closeSync(fd); fd = null; abandoned.add(me.token); } },
  };
}

/** Runs fn while holding the lock; always released afterwards. */
function withOperation(root, opts, fn) {
  const h = acquire(root, opts);
  try { return fn(h); } finally { h.release(); }
}

module.exports = { LOCK_NAME, FENCE_REL, FENCE_MTIME, OperationLockError, isPermanentFence, rootForKnowledge, lockDir, inspect, acquire, withOperation };
