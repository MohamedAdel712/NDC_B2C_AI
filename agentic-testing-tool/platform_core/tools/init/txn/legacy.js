// Legacy promotion fence and S0 snapshot (Revision 11.2.1 §2, 11.2.2 §4, 11.2.3 §2, 11.2.4 §2).
//
// Legacy knowledge promotion (run_manager/knowledgePromotion.js + atomicFile.js withFileLock, identical
// in abdb99f and this baseline) writes only while holding <P>/knowledge/PROMOTION_LEDGER.json.lock. It
// takes a lock over when the holder pid is dead (pid !== null) or the lock's mtime is > 120 s old.
// The fence lock (LF) has pid null and an mtime in 2100, so a WAITING legacy process times out
// (LOCK_TIMEOUT) and writes nothing. This is a conditional prevention plus a tripwire, not a
// guarantee: an mtime reset by another tool re-enables the legacy takeover (residual Q-LF).

'use strict';

const path = require('path');
const crypto = require('crypto');
const { TxnError } = require('./errors');

// One definition of the fence for the transaction engine and new-code promotion (D2/D3).
const { FENCE_MTIME, FENCE_REL: LOCK_REL, isPermanentFence } = require('../../platform_paths/operationLock');

/** platform_core/ of the code running this transaction (this file is platform_core/tools/init/txn/). */
const SELF_PLATFORM_CORE = path.resolve(__dirname, '..', '..', '..');

/** SHA-256 of the reviewed legacy lock/promotion code (abdb99f, LF and CRLF checkouts). Q-LH. */
const LEGACY_ALLOWLIST = {
  'tools/run_manager/atomicFile.js': [
    '196d6d227de3a787d3254041b5f25e938a0680c78bfa6964e7e984fc770b6f07',
    '545d53fa9368dcff7124c905d1c11111752090fbed0dd63aaac53e85e872e952',
  ],
  'tools/run_manager/knowledgePromotion.js': [
    'e4d8316a136756fba9a61e923b430a02c68fb34079b093e10f7c042f876d05fe',
    'f431993741778b16a0755a8d82e30b4f172f151a028530a4f99bffbe472c1745',
    // 370d4f5 (first Phase 4 commit): same withFileLock protocol on the same lock path, so the fence
    // holds it off exactly as it holds abdb99f off. Installations it upgraded must stay upgradable (D2).
    '0d6e95eb7148c65e053d46c7ac6789e4aa70d2608d33c211e9739954a965b29d',
    '6aba65a50c55632c116d437d5bc5a6778dc60b53e6a90e3b9cc93f744f9c20cd',
  ],
};

/**
 * The installed lock/promotion code must be a reviewed version: the abdb99f code (LF or CRLF checkout),
 * or byte-identical (line endings normalised) to the version being installed — i.e. an installation
 * already upgraded by this release. Anything else has unknown lock behaviour and is refused.
 */
function assertLegacyAllowlisted(ops, livePlatformCore, packagePlatformCore = null) {
  const lfSha = (p) => { try { return ops.sha256(Buffer.from(ops.fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'))); } catch { return null; } };
  for (const [rel, allowed] of Object.entries(LEGACY_ALLOWLIST)) {
    const sha = ops.fileSha(path.join(livePlatformCore, rel));
    if (sha === null) continue; // no legacy promotion code installed: nothing to fence
    const live = lfSha(path.join(livePlatformCore, rel));
    const sameAsPackage = packagePlatformCore && live === lfSha(path.join(packagePlatformCore, rel));
    // The code running this transaction is reviewed by definition; an installation it installed (for
    // example before a rollback to an older or legacy release) has the same lock behaviour.
    const sameAsSelf = live === lfSha(path.join(SELF_PLATFORM_CORE, rel));
    if (!allowed.includes(sha) && !sameAsPackage && !sameAsSelf) {
      throw new TxnError(`Installed ${rel} (sha256 ${sha.slice(0, 12)}…) is not a reviewed legacy version; its lock behaviour is unknown, so the upgrade refuses (Q-LH).`, 'LEGACY_REFUSED');
    }
  }
}

const fenceBytes = (txid) => Buffer.from(`${JSON.stringify({ token: `phase4:${txid}:${crypto.randomBytes(6).toString('hex')}`, pid: null, at: new Date().toISOString(), fence: 'phase4', txid })}\n`);

/**
 * Writes a complete fenced lock file (content + future mtime + flush) at a private temp name. `bytes`
 * re-publishes an existing fence unchanged (its token is its identity across upgrades); otherwise a new
 * fence is minted for `txid`.
 */
function writeFenceTemp(ops, tmpDir, txid, bytes = null) {
  const tmp = path.join(tmpDir, `lf.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const fd = ops.fs.openSync(tmp, 'wx');
  try {
    const buf = bytes || fenceBytes(txid);
    ops.fs.writeSync(fd, buf, 0, buf.length, 0);
    ops.fs.futimesSync(fd, FENCE_MTIME, FENCE_MTIME);
    ops.fs.fsyncSync(fd);
  } finally { ops.fs.closeSync(fd); }
  return { tmp, id: ops.lstatId(tmp) };
}

/** True when `p` is a fence written by this transaction with the expected identity and mtime. */
function isOurFence(ops, p, id, txid) {
  const now = ops.lstatId(p);
  if (!ops.sameId(now, id)) return false;
  try {
    const rec = JSON.parse(ops.fs.readFileSync(p, 'utf8'));
    const mt = ops.fs.lstatSync(p).mtimeMs;
    return rec.fence === 'phase4' && rec.txid === txid && rec.pid === null && Math.abs(mt - FENCE_MTIME.getTime()) < 2000;
  } catch { return false; }
}

/**
 * S0: a copy of the legacy promotion state taken while LF1 holds the legacy lock. Accepted only if the
 * before-copy, after-copy and copy manifests are identical and the fence is still ours (11.2.2 §1.4).
 */
function snapshotS0(ops, knowledgeDir, destDir, { fenceCheck }) {
  const pick = (m) => Object.fromEntries(Object.entries(m).filter(([rel]) => rel === 'PROMOTION_LEDGER.json' || rel.startsWith('patterns/repair_patterns') || rel.startsWith('.promotions')));
  const before = pick(ops.manifest(knowledgeDir));
  ops.mkdirExcl(destDir);
  for (const rel of Object.keys(before).sort()) {
    const s = path.join(knowledgeDir, rel);
    const d = path.join(destDir, rel);
    if (before[rel].type === 'dir') ops.fs.mkdirSync(d, { recursive: true });
    else { ops.fs.mkdirSync(path.dirname(d), { recursive: true }); ops.createExcl(d, ops.fs.readFileSync(s)); }
  }
  ops.fsyncDir(destDir);
  const after = pick(ops.manifest(knowledgeDir));
  const copy = pick(ops.manifest(destDir));
  const digest = (m) => ops.manifestDigest(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { type: v.type, sha256: v.sha256 }])));
  if (digest(before) !== digest(after) || digest(before) !== digest(copy) || !fenceCheck()) {
    throw new TxnError('Legacy promotion state changed while it was being snapshotted, or the fence was lost; nothing live was changed. Re-run when no pipeline stage or promotion is active.', 'BLOCKED');
  }
  return { digest: digest(before), files: Object.keys(before).length };
}

/** The token of a permanent fence at `p`, or null when `p` is not one. */
function fenceToken(ops, p) {
  if (!isPermanentFence(p, ops.fs)) return null;
  try { return JSON.parse(ops.fs.readFileSync(p, 'utf8')).token; } catch { return null; }
}

module.exports = { FENCE_MTIME, LOCK_REL, LEGACY_ALLOWLIST, assertLegacyAllowlisted, writeFenceTemp, isOurFence, isPermanentFence, fenceToken, snapshotS0 };
