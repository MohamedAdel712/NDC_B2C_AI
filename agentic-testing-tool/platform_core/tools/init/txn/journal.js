// Append-only transaction journal (Revision 11.2.2 §3, 11.2.3 §3, 11.2.4 §5).
//
// Each record is a file X/journal/<seq>.json published by link (never replacing), carrying its own
// SHA-256 and the SHA of its predecessor. A sequence number can be taken exactly once: an owner whose
// publish meets EEXIST has lost the race and must stop (NZ-1). load() verifies the whole chain and
// throws BLOCKED on any gap, duplicate, mismatch, foreign txid or bad checksum — recovery never
// guesses past a damaged chain.

'use strict';

const path = require('path');
const { TxnError } = require('./errors');

// On Windows a file just written can be held briefly by a scanner or the indexer (EPERM/EBUSY sharing
// violation). A journal read waits a little for that hold to end instead of failing the transaction.
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);
function readStable(fsImpl, file) {
  for (let i = 0; ; i += 1) {
    try { return fsImpl.readFileSync(file); } catch (err) {
      if (!TRANSIENT.has(err.code) || i >= 40) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

const stable = (v) => (v === null || typeof v !== 'object' ? JSON.stringify(v)
  : Array.isArray(v) ? `[${v.map(stable).join(',')}]`
    : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`);

function seal(ops, body) {
  const sha = ops.sha256(Buffer.from(stable(body)));
  return Buffer.from(`${JSON.stringify({ ...body, sha }, null, 2)}\n`);
}
function unseal(ops, buf, where) {
  let rec;
  try { rec = JSON.parse(buf.toString('utf8')); } catch { throw new TxnError(`${where} is not valid JSON (torn or edited).`, 'BLOCKED'); }
  const { sha, ...body } = rec;
  if (!sha || ops.sha256(Buffer.from(stable(body))) !== sha) throw new TxnError(`${where} fails its own checksum.`, 'BLOCKED');
  return rec;
}

const name = (seq) => `${String(seq).padStart(6, '0')}.json`;

function makeJournal(ops, X, txid) {
  const dir = path.join(X, 'journal');
  const tmp = path.join(X, 'tmp');

  function load() {
    let files;
    try { files = ops.fs.readdirSync(dir); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
    const recs = [];
    for (const f of files.sort()) {
      if (!/^\d{6}\.json$/.test(f)) throw new TxnError(`Unexpected entry ${f} in the journal.`, 'BLOCKED');
      const where = path.join(dir, f);
      const id = ops.lstatId(where);
      if (!id || id.type !== 'file') throw new TxnError(`${where} is not a regular file.`, 'BLOCKED');
      recs.push(unseal(ops, readStable(ops.fs, where), where));
    }
    let prev = null;
    recs.forEach((r, i) => {
      if (r.seq !== i + 1 || name(r.seq) !== files.sort()[i]) throw new TxnError(`Journal sequence broken at ${files.sort()[i]}.`, 'BLOCKED');
      if (r.txid !== txid) throw new TxnError(`Journal record ${r.seq} belongs to ${r.txid}, not ${txid}.`, 'BLOCKED');
      if (r.prevSha !== (prev ? prev.sha : null)) throw new TxnError(`Journal record ${r.seq} does not chain to ${prev ? prev.seq : 'the start'}.`, 'BLOCKED');
      prev = r;
    });
    return recs;
  }

  /** Publishes the next record. EEXIST ⇒ OWNERSHIP_LOST (unless `retakeOnConflict` for a takeover). */
  function append(epoch, type, data = {}) {
    const recs = load();
    const last = recs[recs.length - 1] || null;
    const body = { txid, seq: (last ? last.seq : 0) + 1, epoch, type, prevSha: last ? last.sha : null, ...data };
    try {
      ops.publish(tmp, path.join(dir, name(body.seq)), seal(ops, body));
    } catch (err) {
      if (err.code === 'EEXIST') throw new TxnError(`Journal sequence ${body.seq} was taken by another owner.`, 'OWNERSHIP_LOST');
      throw err;
    }
    return { ...body, sha: unseal(ops, readStable(ops.fs, path.join(dir, name(body.seq))), name(body.seq)).sha };
  }

  return { dir, load, append, stable };
}

module.exports = { makeJournal, seal, unseal, stable, readStable };
