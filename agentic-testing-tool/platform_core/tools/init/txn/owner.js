// Ownership, HALT slots, class-B execution and neutralization (Revision 11.2.2–11.2.4, NZ-0…NZ-4,
// NB, H1–H6).
//
// Terminology: an owner performs a CHECK BEFORE EACH MUTATION (CK: its epoch is the highest, then its
// intent takes the next journal sequence number). This is not a filesystem fence: a process
// misclassified as dead can still complete the one call it had already been authorized for. That
// call is NEUTRALIZED by the next owner before it mutates anything live (NZ-2), with a primitive
// that is mutually exclusive with it (opposite-type blocker, or renaming the private source away).
//
// Ownership moves at the successful publication of the takeover record (TR). The DECISION link is a
// separate event that selects the direction (TK-1/TK-2, in engine.js).

'use strict';

const path = require('path');
const { TxnError } = require('./errors');
const { makeJournal } = require('./journal');

const inside = (base, p) => { const r = path.relative(base, p); return r && !r.startsWith('..') && !path.isAbsolute(r); };

function makeOwner({ ops, X, txid, identity, hooks = {} }) {
  const journal = makeJournal(ops, X, txid);
  const ownersDir = path.join(X, 'owners');
  const haltDir = path.join(X, 'halt');
  const tmpDir = path.join(X, 'tmp');
  const crash = (point) => { if (typeof hooks.crash === 'function') hooks.crash(point); };
  let epoch = null;
  let slotFd = null;
  let liveFd = null;
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

  const epochs = () => {
    let names = [];
    try { names = ops.fs.readdirSync(ownersDir); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    return names.map((n) => /^epoch-(\d+)\.json$/.exec(n)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b);
  };

  function slots() {
    let names = [];
    try { names = ops.fs.readdirSync(haltDir); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    return names.filter((n) => /^slot-\d+\.bin$/.test(n)).map((n) => path.join(haltDir, n));
  }
  /** Triggered = any slot with bytes that no `halt-resolved` record names exactly (11.2.2 §2). */
  function haltedSlots(recs = journal.load()) {
    const resolved = new Set(recs.filter((r) => r.type === 'halt-resolved').map((r) => `${r.slot}|${r.sha256}`));
    return slots().filter((s) => {
      const id = ops.lstatId(s);
      if (!id || id.type !== 'file') return true;
      if (id.size === 0) return false;
      return !resolved.has(`${path.basename(s)}|${ops.fileSha(s)}`);
    });
  }

  function halt(message) {
    if (slotFd !== null) {
      try {
        const buf = Buffer.from(`HALT1 ${JSON.stringify({ epoch, at: new Date().toISOString(), message })}\n`);
        ops.fs.writeSync(slotFd, buf, 0, buf.length, null);
        ops.fs.fsyncSync(slotFd);
      } catch { /* the slot write failed: residual R-IO1, recovery falls back to the evidence rules */ }
    }
    return new TxnError(`Halted: ${message}`, 'HALTED');
  }

  /** WC publication through the journal; a vanished temp name is never success (5B). */
  function append(type, data) {
    try {
      return journal.append(epoch, type, data);
    } catch (err) {
      if (err.code === 'TEMP_MISSING') { ck(); throw halt(`temp name vanished while publishing ${type}`); }
      throw err;
    }
  }

  function ck() {
    const max = epochs().pop();
    if (max !== epoch) throw new TxnError(`Owner epoch ${epoch} is no longer current (${max}).`, 'OWNERSHIP_LOST');
  }

  /** T0: first owner of a new transaction. X must already exist (created exclusively by the engine). */
  function begin() {
    for (const d of [ownersDir, haltDir, tmpDir, path.join(X, 'journal')]) ops.mkdirExcl(d);
    ops.fsyncDir(X);
    claim(1);
    append('armed', { epochFile: `epoch-${epoch}.json`, slot: `slot-${epoch}.bin`, owner: identity.capture() });
  }

  function claim(n) {
    const id = identity.capture();
    try {
      ops.publish(tmpDir, path.join(ownersDir, `epoch-${n}.json`), Buffer.from(`${JSON.stringify({ txid, epoch: n, owner: id }, null, 2)}\n`));
    } catch (err) {
      if (err.code === 'EEXIST') throw new TxnError(`Another process claimed epoch ${n}.`, 'OWNER_ACTIVE');
      throw err;
    }
    epoch = n;
    slotFd = ops.fs.openSync(path.join(haltDir, `slot-${n}.bin`), 'wx');
    ops.fsyncDir(haltDir);
    // Liveness handle (Windows): an open file inside X/live/<n> makes renaming that folder fail with
    // EPERM for as long as this process holds it. The kernel closes it when the process ends, however it
    // ends — so a successful probe rename is proof the owner is gone (measured on NTFS; see PHASE4-DESIGN).
    ops.fs.mkdirSync(path.join(X, 'live'), { recursive: true });
    ops.mkdirExcl(path.join(X, 'live', String(n)));
    liveFd = ops.fs.openSync(path.join(X, 'live', String(n), 'hold'), 'wx');
  }

  /** alive | dead | unknown for the owner of epoch `n`. Fails closed. */
  function classifyPrevious(n, rec) {
    if (ops.platform !== 'win32') return identity.classify(rec.owner);
    const dir = path.join(X, 'live', String(n));
    const st = ops.lstatId(dir);
    if (!st) {
      let names = [];
      try { names = ops.fs.readdirSync(path.join(X, 'live')); } catch { /* none */ }
      return names.some((x) => x.startsWith(`${n}.released-`)) ? 'dead' : 'unknown';
    }
    if (st.type !== 'dir') return 'unknown';
    const probe = `${dir}.released-${n + 1}-${Date.now().toString(36)}`;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try { ops.fs.renameSync(dir, probe); return 'dead'; } catch (err) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) return 'unknown';
        sleep(200);
      }
    }
    return 'alive';
  }

  /**
   * Takeover for recovery. The previous owner must be classified DEAD; alive or unknown ⇒ no takeover.
   * Returns the outstanding older-epoch class-B intent (at most one), already neutralized.
   */
  function takeover() {
    const recs = journal.load();
    const all = epochs();
    if (!all.length) throw new TxnError('No owner record; the transaction never started.', 'BLOCKED');
    const prevN = all[all.length - 1];
    const prev = JSON.parse(ops.fs.readFileSync(path.join(ownersDir, `epoch-${prevN}.json`), 'utf8'));
    // F6: the armed record must bind exactly this epoch file; records from an unknown epoch block.
    if (recs.some((r) => r.epoch > prevN)) throw new TxnError('Journal holds records from an epoch with no owner file.', 'BLOCKED');
    if (recs.length && !recs.some((r) => r.type === 'armed' || r.type === 'takeover')) throw new TxnError('Journal has no armed record.', 'BLOCKED');
    const halted = haltedSlots(recs);
    if (halted.length) throw new TxnError(`A HALT slot is triggered (${halted.map((s) => path.basename(s)).join(', ')}); inspect it with \`agentic-testing doctor --resolve\`.`, 'HALTED');
    const verdict = classifyPrevious(prevN, prev);
    if (verdict !== 'dead') throw new TxnError(`The previous owner (epoch ${prevN}, pid ${prev.owner && prev.owner.pid}) is ${verdict}; recovery does not take over. No --break-lock exists by design.`, 'OWNER_ACTIVE');
    claim(prevN + 1);
    // TR: ownership transfers when this record is published.
    for (;;) {
      try { append('takeover', { from: prevN, owner: identity.capture() }); break; } catch (err) {
        if (err.code !== 'OWNERSHIP_LOST') throw err;
        // An older owner published an intent at our sequence first: re-read and retry (TR at s+1).
        ck();
      }
    }
    return neutralizeOutstanding();
  }

  /** NZ-2: the single older-epoch class-B intent without a matching op-done, neutralized. */
  function neutralizeOutstanding() {
    const recs = journal.load();
    const done = new Set(recs.filter((r) => r.type === 'op-done').map((r) => r.ref));
    const open = recs.filter((r) => r.type === 'op-intent' && r.epoch < epoch && !done.has(r.seq));
    const handled = new Set(recs.filter((r) => r.type === 'nz-result').map((r) => r.ref));
    const pending = open.filter((r) => !handled.has(r.seq));
    if (pending.length > 1) throw new TxnError(`${pending.length} older intents are open; at most one can be outstanding.`, 'BLOCKED');
    if (!pending.length) return null;
    return neutralize(pending[0]);
  }

  function neutralize(intent) {
    const { kind, src, dst, srcId, srcType, regenerable } = intent.op;
    append('nz-intent', { ref: intent.seq });
    let outcome;
    if (kind === 'mkdir') {
      outcome = 'r-m2-accepted'; // R-M2: a late empty-folder creation; nothing can be neutralized
    } else if (dst && inside(X, dst) && (kind === 'rename')) {
      // NB: a blocker at the exact destination, created in one call.
      // Windows (measured on NTFS): rename(dir → existing FILE) SUCCEEDS and destroys the file, while
      // rename of a file or a directory onto any existing DIRECTORY fails with EPERM. So on Windows the
      // blocker is always a directory. (POSIX: a regular file blocks a directory move.)
      try {
        if (srcType === 'dir' && ops.platform !== 'win32') ops.createExcl(dst, Buffer.from(`nz-blocker ${txid} epoch ${epoch} ref ${intent.seq}\n`));
        else ops.mkdirExcl(dst);
        ops.fsyncDir(path.dirname(dst));
        outcome = 'blocked-before';
      } catch (err) {
        if (err.code !== 'EEXIST') throw halt(`neutralizer for ${dst} failed: ${err.code}`);
        const there = ops.lstatId(dst);
        if (ops.sameId(there, srcId) && !ops.lstatId(src)) outcome = 'performed';
        else throw new TxnError(`${dst} exists but is not the moved ${src}; cannot tell whether intent ${intent.seq} ran.`, 'BLOCKED');
      }
    } else if (src && inside(X, src)) {
      const nzDir = path.join(X, 'nz', `${epoch}-${intent.seq}`);
      ops.fs.mkdirSync(path.join(X, 'nz'), { recursive: true });
      ops.mkdirExcl(nzDir);
      const moved = path.join(nzDir, path.basename(src));
      let srcMoved = true;
      try { ops.fs.renameSync(src, moved); } catch (err) { if (err.code !== 'ENOENT') throw halt(`neutralizing rename of ${src} failed: ${err.code}`); srcMoved = false; }
      ops.fsyncDir(path.dirname(src));
      ops.fsyncDir(nzDir);
      const there = dst ? ops.lstatId(dst) : null;
      if (!srcMoved) {
        if (kind !== 'unlink' && ops.sameId(there, srcId)) outcome = 'performed';
        else if (regenerable) outcome = 'not-performed';
        else throw new TxnError(`${src} vanished and ${dst || 'its target'} does not hold it; the last copy may be gone.`, 'BLOCKED');
      } else if (kind === 'link' && ops.sameId(there, srcId)) {
        outcome = 'performed-alias'; // H4: target and alias share the inode; alias kept, never auto-removed
      } else {
        outcome = 'not-performed'; // H3/H5: the call can no longer run (its source name is gone)
      }
      append('nz-result', { ref: intent.seq, outcome, alias: srcMoved ? moved : null, target: dst || null, inode: srcId || null });
      return { intent, outcome, alias: srcMoved ? moved : null };
    } else {
      throw new TxnError(`Intent ${intent.seq} (${kind}) has no defined neutralizer.`, 'BLOCKED');
    }
    append('nz-result', { ref: intent.seq, outcome, alias: null, target: dst || null, inode: srcId || null });
    return { intent, outcome, alias: null };
  }

  /**
   * One class-B mutation: CK, intent (exact arguments, NZ-0), the single call, parent flushes, done.
   * The outcome of a failed call is re-observed, never assumed.
   */
  function exec(op, label) {
    ck();
    const intent = append('op-intent', { label, op });
    crash(`before:${label}`);
    const { kind, src, dst } = op;
    const call = () => {
      if (kind === 'rename') ops.fs.renameSync(src, dst);
      else if (kind === 'link') ops.fs.linkSync(src, dst);
      else if (kind === 'mkdir') ops.fs.mkdirSync(dst);
      else if (kind === 'unlink') ops.fs.unlinkSync(src);
      else throw new TxnError(`Unknown class-B operation ${kind}.`, 'BLOCKED');
    };
    try {
      // Windows: a file held open by another program (editor, indexer, antivirus) makes rename/unlink
      // fail with EPERM/EBUSY/EACCES. The SAME call (same intent, same arguments) is retried only after
      // re-observing that it did not happen; 100…1600 ms, then the failure is handled below.
      for (let attempt = 0; ; attempt += 1) {
        try { call(); break; } catch (err) {
          const transient = ops.platform === 'win32' && ['EPERM', 'EBUSY', 'EACCES'].includes(err.code) && attempt < 5;
          const untouched = kind === 'rename' ? ops.sameId(ops.lstatId(src), op.srcId) && !ops.lstatId(dst)
            : kind === 'link' ? !ops.lstatId(dst) : kind === 'unlink' ? ops.sameId(ops.lstatId(src), op.srcId) : false;
          if (!transient || !untouched) throw err;
          sleep(100 * (2 ** attempt));
        }
      }
    } catch (err) {
      if (err instanceof TxnError) throw err;
      const srcNow = src ? ops.lstatId(src) : null;
      const dstNow = dst ? ops.lstatId(dst) : null;
      const notDone = (kind === 'rename' && ops.sameId(srcNow, op.srcId) && !ops.sameId(dstNow, op.srcId))
        || (kind === 'link' && !ops.sameId(dstNow, op.srcId))
        || (kind === 'mkdir' && err.code === 'EEXIST');
      // unlink: an ENOENT is never success (5B) — it falls through to halt.
      if (notDone) {
        append('op-done', { ref: intent.seq, result: 'failed', code: err.code });
        throw new TxnError(`${label}: ${kind} failed (${err.code}); nothing moved.`, err.code === 'EEXIST' ? 'EEXIST' : 'BLOCKED');
      }
      throw halt(`${label}: ${kind} failed with ${err.code} and its outcome cannot be determined`);
    }
    for (const p of [src, dst].filter(Boolean)) ops.fsyncDir(path.dirname(p));
    crash(`after:${label}`);
    return append('op-done', { ref: intent.seq, result: 'ok' });
  }

  /**
   * Operator-confirmed HALT resolution. Allowed only when every epoch that could still write a slot is
   * dead (its handle is gone). It never deletes or truncates a slot: it records, under a NEW epoch, a
   * `halt-resolved` entry binding each slot's exact bytes. If a slot grows afterwards it is halted
   * again. Returns the resolved slots.
   */
  function resolveHalts(by) {
    const recs = journal.load();
    const halted = haltedSlots(recs);
    if (!halted.length) return [];
    const all = epochs();
    const prevN = all[all.length - 1];
    for (const n of all) {
      const rec = JSON.parse(ops.fs.readFileSync(path.join(ownersDir, `epoch-${n}.json`), 'utf8'));
      const v = classifyPrevious(n, rec);
      if (v !== 'dead') throw new TxnError(`Owner of epoch ${n} is ${v}; a HALT cannot be resolved while it may still write.`, 'OWNER_ACTIVE');
    }
    claim(prevN + 1);
    const out = halted.map((s) => ({ slot: path.basename(s), sha256: ops.fileSha(s), size: ops.lstatId(s).size }));
    for (const s of out) append('halt-resolved', { ...s, resolvedBy: by || null });
    return out;
  }

  function release() {
    if (slotFd !== null) { ops.fs.closeSync(slotFd); slotFd = null; }
    if (liveFd !== null) { ops.fs.closeSync(liveFd); liveFd = null; }
  }

  return { journal, append, ck, begin, takeover, exec, halt, haltedSlots, release, resolveHalts, classifyPrevious, epochs, get epoch() { return epoch; }, tmpDir };
}

module.exports = { makeOwner, inside };
