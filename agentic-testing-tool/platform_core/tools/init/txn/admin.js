// Operator workflows for the Phase 4 transaction (Windows): diagnostics, HALT resolution, hard-link
// alias diagnostics, archive retention/pruning, and detection of changes made outside the protocol.
//
// Rules: every report is read-only. A mutating workflow (resolve, prune) shows its dry-run report
// first and acts only with explicit confirmation of ONE named transaction. Nothing here clears a HALT,
// deletes user data, or removes an archive that holds the only copy of anything a user made.

'use strict';

const path = require('path');
const crypto = require('crypto');

const { TxnError } = require('./errors');
const { makeOwner } = require('./owner');
const E = require('./engine');

const UP = E.UPGRADE_DIR;

function txIds(ctx, toolRoot, prefix = 'tx-') {
  try { return ctx.fs.readdirSync(path.join(toolRoot, UP)).filter((n) => n.startsWith(prefix)).sort(); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
}

/** Read-only state of one transaction. */
function inspect(ctx, toolRoot, txid) {
  const X = path.join(toolRoot, UP, txid);
  const owner = makeOwner({ ops: ctx.ops, X, txid, identity: ctx.identity });
  const out = { txid, path: X, state: 'open', decision: null, last: null, halted: [], aliases: [], problems: [] };
  let recs;
  try { recs = owner.journal.load(); } catch (err) { out.state = 'damaged'; out.problems.push(err.message); return out; }
  out.last = recs.length ? recs[recs.length - 1].type : null;
  try { const d = E.readDecision(ctx, X); out.decision = d && d.decision; } catch (err) { out.problems.push(err.message); }
  if (recs.some((r) => r.type === 'released')) out.state = 'released';
  else if (recs.some((r) => r.type === 'rolled-back')) out.state = 'rolled-back';
  else if (recs.some((r) => r.type === 'committed-verify-failed')) out.state = 'committed-verify-failed';
  for (const s of owner.haltedSlots(recs)) {
    let text = '';
    try { text = ctx.fs.readFileSync(s, 'utf8').slice(0, 400); } catch { /* unreadable */ }
    out.halted.push({ slot: path.basename(s), content: text });
  }
  if (out.halted.length) out.state = `halted (${out.state})`;
  out.aliases = linkDiagnostics(ctx, X, recs);
  out.recs = recs;
  return out;
}

/**
 * Hard-link alias diagnostics (5A): expected names per inode come from names that EXIST NOW, never from
 * the historical number of records. Read-only.
 */
function linkDiagnostics(ctx, X, recs) {
  const { ops } = ctx;
  const rows = [];
  const recorded = recs.filter((r) => r.type === 'nz-result' && r.alias);
  for (const r of recorded) {
    const alias = ops.lstatId(r.alias);
    const target = r.target ? ops.lstatId(r.target) : null;
    const row = { alias: r.alias, target: r.target, outcome: r.outcome, status: null, nlink: alias ? alias.nlink : null, expected: null };
    if (!alias) row.status = 'alias-missing';
    else if (r.outcome === 'performed-alias' && target && ops.sameId(alias, target)) {
      row.expected = 2; // alias + target are the names this protocol knows about
      row.status = alias.nlink === 2 ? 'valid-alias' : (alias.nlink > 2 ? 'unexpected-extra-links' : 'incorrect-link-count');
    } else if (r.outcome === 'performed-alias' && !target) row.status = 'target-missing (alias holds the only name)';
    else if (r.outcome === 'performed-alias') row.status = 'orphaned-alias (target replaced; alias keeps the old inode)';
    else {
      row.expected = 1;
      row.status = alias.nlink === 1 ? 'retained-name' : 'unexpected-extra-links';
    }
    if (alias && r.inode && !(r.inode.ino === alias.ino && r.inode.dev === alias.dev) && alias.type === 'file') row.status = `identity-mismatch (${row.status})`;
    rows.push(row);
  }
  // Names under X/nz that no record explains.
  const nz = path.join(X, 'nz');
  if (ops.lstatId(nz)) {
    const known = new Set(recorded.map((r) => path.resolve(r.alias).toLowerCase()));
    for (const d of ctx.fs.readdirSync(nz)) {
      for (const n of ctx.fs.readdirSync(path.join(nz, d))) {
        const p = path.join(nz, d, n);
        if (!known.has(path.resolve(p).toLowerCase())) rows.push({ alias: p, status: 'unrecorded-name' });
      }
    }
  }
  return rows;
}

const stamp = (name) => (/^(?:tx|uninstall)-(\d{14})-/.exec(name) || [])[1] || '';

/**
 * D1: the installation's state and the changes made outside the protocol. Read-only.
 *   status   'no-transaction' (installed before, or without, any Phase 4 transaction) · 'installed' ·
 *            'uninstalled' (a regular uninstall is the newest event and the tool code is archived) ·
 *            'partially-removed' (tool code missing without an uninstall — a real integrity problem)
 *   problems integrity failures (doctor exits 1)
 *   warnings changes made outside the protocol that do not by themselves break the installation
 *   notes    informational lines
 * The permanent legacy fence is expected only once a committed transaction placed it; a fresh
 * installation has none and is not reported for it.
 */
function legacyDetection(ctx, toolRoot, txs, uninstalls) {
  const out = { status: 'no-transaction', problems: [], warnings: [], notes: [] };
  const committed = txs.filter((t) => t.state === 'released' && t.decision === 'commit');
  const lastUninstall = uninstalls.length ? uninstalls[uninstalls.length - 1] : null;
  const lastTx = committed.length ? committed[committed.length - 1].txid : null;
  const trees = ['platform_core', 'workflows_and_pipelines'];
  const missing = trees.filter((d) => !ctx.ops.lstatId(path.join(toolRoot, d)));
  const manifestThere = Boolean(ctx.ops.lstatId(path.join(toolRoot, '.install_manifest.json')));

  if (lastUninstall && (!lastTx || stamp(lastUninstall) >= stamp(lastTx)) && missing.length === trees.length && !manifestThere) {
    out.status = 'uninstalled';
    out.notes.push(`Uninstalled: tool code and manifest were archived by \`uninstall\` in .upgrade/${lastUninstall}/; configuration and data were kept. Run \`init\` to install again.`);
    return out;
  }
  if (!lastTx) return out;
  out.status = 'installed';
  for (const d of missing) {
    out.status = 'partially-removed';
    out.problems.push(`${d}/ is missing although ${lastTx} installed it and no uninstall followed — removed outside the protocol (an older CLI?). Its archived copy is under .upgrade/.`);
  }
  for (const d of trees.filter((x) => !missing.includes(x))) {
    let m = null;
    try { m = JSON.parse(ctx.fs.readFileSync(path.join(toolRoot, d, E.MARKER), 'utf8')); } catch { /* none */ }
    if (!m) out.warnings.push(`${d}/ has no version marker — it was replaced outside the Phase 4 protocol (an older CLI's init or upgrade?). Older CLIs are unsupported here.`);
    else if (m.txid !== lastTx) out.warnings.push(`${d}/ was installed by ${m.txid}, not by the last committed transaction ${lastTx}.`);
  }
  if (!manifestThere) out.problems.push('.install_manifest.json is missing although no uninstall followed (removed outside the protocol).');

  const fenceExpected = committed.some((t) => (t.recs || []).some((r) => r.type === 'prepared' && (r.lf1 || r.fence)));
  const lf2 = path.join(toolRoot, 'platform_core', E.legacy.LOCK_REL);
  if (!missing.includes('platform_core')) {
    if (ctx.ops.lstatId(lf2)) {
      if (!E.legacy.isPermanentFence(lf2, ctx.fs)) {
        let rec = null;
        try { rec = JSON.parse(ctx.fs.readFileSync(lf2, 'utf8')); } catch { /* not JSON */ }
        if (rec && rec.fence === 'phase4' && rec.pid === null) {
          out.problems.push('The permanent legacy promotion fence has a reset modification time (the tool folder was copied or restored without timestamps); legacy promotion code could take it, and upgrades are blocked. Stop every pipeline stage and older CLI, then run `doctor --restore-fence` (dry run) and `doctor --restore-fence --yes --attest-quiescent`.');
        } else {
          out.problems.push('The permanent legacy promotion fence was replaced by a legacy lock or other content; legacy promotion code could write again. Let any running legacy promotion finish, then reconcile the promotion ledger.');
        }
      }
    } else if (fenceExpected) {
      out.problems.push('The permanent legacy promotion fence (PROMOTION_LEDGER.json.lock) was removed; legacy promotion code is no longer held off. Run an upgrade or re-install to restore it.');
    }
  }
  return out;
}

function report(toolRoot, deps = {}) {
  const ctx = E.makeContext(deps);
  const txs = txIds(ctx, toolRoot).map((id) => inspect(ctx, toolRoot, id));
  const uninstalls = txIds(ctx, toolRoot, 'uninstall-');
  const state = legacyDetection(ctx, toolRoot, txs, uninstalls);
  // The installation's operation lock (D2/D3), read-only: doctor never probes or removes it.
  const opl = require('../../platform_paths/operationLock');
  const lock = opl.inspect(toolRoot, { fs: ctx.fs });
  if (lock.state === 'malformed') state.problems.push(`The operation lock ${lock.dir} is malformed (${lock.why}); every operation refuses until it is inspected and removed by hand.`);
  else if (lock.state === 'held') state.notes.push(`Operation lock held by ${lock.holder.kind}${lock.holder.label ? ` (${lock.holder.label})` : ''}, pid ${lock.holder.pid}, since ${lock.holder.at}${lock.released ? ' — released' : ''}. If that process has ended, the next ${lock.holder.kind === 'promotion' ? 'operation' : '`doctor --repair`'} takes it over.`);
  return { transactions: txs.map(({ recs, ...t }) => t), uninstallArchives: uninstalls, status: state.status, problems: state.problems, warnings: state.warnings, notes: state.notes, operationLock: { state: lock.state, holder: lock.holder || null } };
}

// ---- HALT resolution ---------------------------------------------------------------------------------
function resolveHalt(toolRoot, { txid, confirm = false, by = null } = {}, deps = {}) {
  const ctx = E.makeContext(deps);
  if (!txid) throw new TxnError('Name the transaction: --txid <id> (see `agentic-testing doctor`).', 'INVALID_ARGUMENT');
  const t = inspect(ctx, toolRoot, txid);
  if (t.state === 'damaged') throw new TxnError(`${txid} has a damaged journal (${t.problems.join('; ')}); it is preserved for manual investigation.`, 'BLOCKED');
  const plan = {
    txid, state: t.state, decision: t.decision, lastRecord: t.last, halted: t.halted,
    effect: t.halted.length
      ? 'Records a halt-resolved entry binding each slot\'s exact bytes under a new owner epoch. No file is deleted, truncated or moved. Afterwards `doctor --repair` recovers with the normal journal rules; if they cannot prove a direction it stays blocked.'
      : 'Nothing to resolve.',
  };
  if (!confirm || !t.halted.length) return { dryRun: true, plan };
  const X = path.join(toolRoot, UP, txid);
  return withLock(ctx, toolRoot, 'recovery', 'doctor --resolve', () => {
    const owner = makeOwner({ ops: ctx.ops, X, txid, identity: ctx.identity });
    try { return { dryRun: false, plan, resolved: owner.resolveHalts(by) }; } finally { owner.release(); }
  });
}

// ---- permanent fence: re-establish a reset modification time (review F8) ---------------------------
/**
 * The fence is recognised by its content AND its far-future modification time (§5a): legacy lock code
 * treats a lock older than its stale limit as abandoned and removes it, so the time is what keeps legacy
 * writers out. A copy or restore that does not keep timestamps (`cp -r`, some archive tools, a checkout)
 * leaves the fence's bytes intact but its time reset, and every upgrade is then BLOCKED.
 *
 * Restored only when the file is byte-for-byte the fence this installation's committed transactions
 * recorded (same token and SHA-256): legacy code that took the lock would have replaced or removed those
 * bytes, so intact bytes prove no legacy writer has held it. Anything else (a legacy lock with a pid, other
 * content, no committed transaction to compare with) is refused and left untouched. Mutates only the
 * file's timestamps, under the operation lock, after the same quiescence check as an upgrade.
 */
function restoreFence(toolRoot, { confirm = false, attestQuiescent = false } = {}, deps = {}) {
  const ctx = E.makeContext(deps);
  const opl = require('../../platform_paths/operationLock');
  const lf2 = path.join(toolRoot, 'platform_core', E.legacy.LOCK_REL);
  const txs = txIds(ctx, toolRoot).map((id) => inspect(ctx, toolRoot, id));
  const recorded = txs
    .filter((t) => t.state === 'released' && t.decision === 'commit')
    .map((t) => ((t.recs || []).filter((r) => r.type === 'prepared').pop() || {}).fence)
    .filter((f) => f && f.token && f.sha)
    .pop() || null;

  const check = () => {
    if (!ctx.ops.lstatId(lf2)) return { ok: false, why: 'there is no fence file; run an upgrade or re-install to create one' };
    if (E.legacy.isPermanentFence(lf2, ctx.fs)) return { ok: false, intact: true, why: 'the fence is intact; nothing to restore' };
    let rec = null;
    try { rec = JSON.parse(ctx.fs.readFileSync(lf2, 'utf8')); } catch { /* not JSON */ }
    if (!rec || rec.fence !== 'phase4' || rec.pid !== null) return { ok: false, why: 'the file is not a Phase 4 fence (a legacy promotion may hold it); it is left untouched' };
    if (!recorded) return { ok: false, why: 'no committed transaction recorded this installation\'s fence, so its bytes cannot be checked' };
    if (rec.token !== recorded.token || ctx.ops.fileSha(lf2) !== recorded.sha) return { ok: false, why: 'the fence bytes differ from the fence the committed transactions recorded; it is left untouched' };
    return { ok: true };
  };

  const pre = check();
  const plan = {
    fence: E.toPosix(lf2),
    restorable: pre.ok,
    reason: pre.ok ? 'bytes match the recorded fence; only the modification time was reset' : pre.why,
    effect: pre.ok ? `Sets the fence's modification time back to ${opl.FENCE_MTIME.toISOString()}. Content is not changed; nothing else is touched.` : 'Nothing.',
  };
  if (!pre.ok) {
    if (pre.intact || !confirm) return { dryRun: !confirm, restored: false, plan };
    throw new TxnError(`The fence cannot be restored: ${pre.why}.`, 'BLOCKED');
  }
  if (!confirm) return { dryRun: true, restored: false, plan };

  // While the time is reset, legacy promotion code could take the lock; only an operator who has stopped
  // every pipeline stage, promotion and older CLI may restore it.
  if (!attestQuiescent) {
    throw new TxnError('The fence is restored only in a maintenance window. Confirm that no pipeline stage, promotion, platform tool or older CLI is using the tool folder, then re-run with --attest-quiescent.', 'QUIESCENCE_REQUIRED');
  }
  require('./swap').quiescence(ctx, toolRoot, attestQuiescent);
  return withLock(ctx, toolRoot, 'maintenance', 'doctor --restore-fence', () => {
    const again = check();
    if (!again.ok) throw new TxnError(`The fence changed before it could be restored: ${again.why}. Nothing was changed.`, 'BLOCKED');
    ctx.fs.utimesSync(lf2, opl.FENCE_MTIME, opl.FENCE_MTIME);
    if (!E.legacy.isPermanentFence(lf2, ctx.fs)) throw new TxnError('The modification time could not be set; the fence is still not recognised.', 'BLOCKED');
    return { dryRun: false, restored: true, plan };
  });
}

/** Runs fn under the installation's operation lock (D2); a busy or interrupted lock refuses. */
function withLock(ctx, toolRoot, kind, label, fn) {
  const opl = require('../../platform_paths/operationLock');
  let h;
  try { h = opl.acquire(toolRoot, { kind, label, timeoutMs: 0, fs: ctx.fs }); } catch (err) {
    if (err.name === 'OperationLockError') throw new TxnError(err.message, ['OPERATION_ACTIVE', 'OPERATION_UNKNOWN'].includes(err.code) ? 'OWNER_ACTIVE' : 'BLOCKED');
    throw err;
  }
  try { return fn(); } finally { h.release(); }
}

// ---- archive retention and pruning -----------------------------------------------------------------
function hashIndex(ctx, roots, skip) {
  const set = new Set();
  const walk = (dir) => {
    let names = [];
    try { names = ctx.fs.readdirSync(dir); } catch { return; }
    for (const n of names) {
      const p = path.join(dir, n);
      if (skip.some((s) => path.resolve(p).toLowerCase() === path.resolve(s).toLowerCase())) continue;
      const id = ctx.ops.lstatId(p);
      if (!id || id.type === 'symlink') continue;
      if (id.type === 'dir') walk(p); else if (id.type === 'file') set.add(ctx.ops.fileSha(p));
    }
  };
  roots.forEach(walk);
  return set;
}

function pruneCheck(ctx, toolRoot, targetRoot, txid) {
  const t = inspect(ctx, toolRoot, txid);
  const X = path.join(toolRoot, UP, txid);
  const reasons = [];
  if (!['released', 'rolled-back'].includes(t.state)) reasons.push(`state is "${t.state}" — only released or rolled-back transactions can be pruned`);
  if (t.aliases.length) reasons.push('it holds names created by neutralization (possibly a hard-link alias of a user file); they are never pruned automatically');
  // User data inside the archive must exist live (identical bytes) somewhere, or the archive is kept.
  // What counts as user data: foreign files (preserved/), promoted knowledge (s0/, old knowledge), and
  // previous versions of the team's own files set aside by RP (fragments). Previous versions of files
  // the platform owns (unmodified Skills, the install manifest) and the superseded ledger file (its
  // content lives on, migrated, in the live ledger) are platform data.
  const recs = t.recs || [];
  const platformOwnedRp = new Set(recs.filter((r) => r.type === 'rp-intent' && /^T7[eg]:/.test(r.label || '') && !/:new$/.test(r.label || '')).map((r) => String(r.seq)));
  const liveLedger = ctx.ops.lstatId(path.join(toolRoot, 'platform_core', 'knowledge', 'PROMOTION_LEDGER.json'));
  const userData = [];
  for (const sub of ['preserved', 'rp', 's0', path.join('old', 'platform_core', 'knowledge')]) {
    const base = path.join(X, sub);
    if (!ctx.ops.lstatId(base)) continue;
    for (const [rel, v] of Object.entries(ctx.ops.manifest(base))) {
      if (v.type !== 'file' || /PROMOTION_LEDGER\.json\.lock$/.test(rel)) continue;
      if (sub === 'rp' && platformOwnedRp.has(rel.split('/')[0])) continue;
      if (liveLedger && /(^|\/)PROMOTION_LEDGER\.json$/.test(rel)) continue;
      if (sub !== 'preserved' && sub !== 'rp' && !/(^|\/)(patterns\/|\.promotions\/)/.test(rel)) continue;
      userData.push({ file: path.join(sub, rel), sha256: v.sha256 });
    }
  }
  const live = hashIndex(ctx, [toolRoot, path.join(targetRoot, '.claude'), ...['.gitignore', '.mcp.json'].map((f) => path.join(targetRoot, f))].filter((p) => ctx.ops.lstatId(p)), [path.join(toolRoot, UP)]);
  for (const f of ['.gitignore', '.mcp.json']) { const p = path.join(targetRoot, f); const s = ctx.ops.fileSha(p); if (s) live.add(s); }
  const onlyCopy = userData.filter((u) => !live.has(u.sha256));
  if (onlyCopy.length) reasons.push(`${onlyCopy.length} preserved file(s) exist nowhere else: ${onlyCopy.slice(0, 8).map((u) => u.file.split(path.sep).join('/')).join(', ')}${onlyCopy.length > 8 ? ', …' : ''}`);
  const id = ctx.ops.lstatId(X);
  const digest = ctx.ops.manifestDigest(ctx.ops.manifest(X));
  let ageDays = null;
  try { ageDays = Math.floor((Date.now() - ctx.fs.statSync(X).mtimeMs) / 86400000); } catch { /* unknown */ }
  return { txid, path: X, state: t.state, decision: t.decision, ageDays, id, digest, userDataFiles: userData.length, onlyCopy: onlyCopy.map((u) => u.file), prunable: reasons.length === 0, reasons };
}

/**
 * Explicit archive pruning. Dry run by default. With `confirm`, exactly one named archive is removed:
 * re-verified (identity + content digest) immediately before, moved into a prune journal folder by one
 * journalled rename, then deleted. An interrupted prune is finished by the next prune call.
 */
function prune(toolRoot, targetRoot, opts = {}, deps = {}) {
  const ctx = E.makeContext(deps);
  return withLock(ctx, toolRoot, 'maintenance', 'doctor --prune-archives', () => pruneLocked(ctx, toolRoot, targetRoot, opts));
}

function pruneLocked(ctx, toolRoot, targetRoot, { txid, confirm = false } = {}) {
  resumePrunes(ctx, toolRoot);
  const ids = txid ? [txid] : txIds(ctx, toolRoot);
  const checks = ids.map((id) => pruneCheck(ctx, toolRoot, targetRoot, id));
  if (!confirm) return { dryRun: true, archives: checks };
  if (!txid) throw new TxnError('Pruning removes one named archive at a time: pass --txid <id> with --yes.', 'INVALID_ARGUMENT');
  const c = checks[0];
  if (!c.prunable) throw new TxnError(`${txid} is retained: ${c.reasons.join('; ')}.`, 'BLOCKED');
  const pid = `prune-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${crypto.randomBytes(4).toString('hex')}`;
  const P = path.join(toolRoot, UP, pid);
  ctx.ops.mkdirExcl(P);
  const owner = makeOwner({ ops: ctx.ops, X: P, txid: pid, identity: ctx.identity, hooks: ctx.hooks });
  try {
    owner.begin();
    owner.append('prune-intent', { archive: txid, id: c.id, digest: c.digest });
    const again = pruneCheck(ctx, toolRoot, targetRoot, txid);
    if (!again.prunable || !ctx.ops.sameId(again.id, c.id) || again.digest !== c.digest) throw new TxnError(`${txid} changed since the dry run; nothing removed.`, 'BLOCKED');
    ctx.ops.mkdirExcl(path.join(P, 'doomed'));
    owner.exec({ kind: 'rename', src: path.join(toolRoot, UP, txid), dst: path.join(P, 'doomed', txid), srcId: c.id, srcType: 'dir' }, 'prune:move');
    ctx.fs.rmSync(path.join(P, 'doomed', txid), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    owner.append('pruned', { archive: txid });
    owner.append('released', {});
    return { dryRun: false, pruned: txid, journal: P };
  } finally { owner.release(); }
}

/** Finishes interrupted prunes: only content already moved into a prune's own `doomed/` is deleted. */
function resumePrunes(ctx, toolRoot) {
  for (const pid of txIds(ctx, toolRoot, 'prune-')) {
    const P = path.join(toolRoot, UP, pid);
    const owner = makeOwner({ ops: ctx.ops, X: P, txid: pid, identity: ctx.identity });
    let recs;
    try { recs = owner.journal.load(); } catch { continue; } // damaged: left for manual inspection
    if (recs.some((r) => r.type === 'released')) continue;
    try { owner.takeover(); } catch { owner.release(); continue; } // owner alive, unknown or halted: leave it
    try {
      const intent = recs.find((r) => r.type === 'prune-intent');
      const doomed = intent && path.join(P, 'doomed', intent.archive);
      const moved = doomed && ctx.ops.sameId(ctx.ops.lstatId(doomed), intent.id);
      if (moved) {
        // Only what the journalled move put inside this prune's own folder is deleted.
        ctx.fs.rmSync(doomed, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        owner.append('pruned', { archive: intent.archive, resumed: true });
      } else if (intent && !ctx.ops.lstatId(doomed) && !ctx.ops.lstatId(path.join(toolRoot, UP, intent.archive))
        && owner.journal.load().some((r) => r.type === 'op-done' && r.result === 'ok')) {
        owner.append('pruned', { archive: intent.archive, resumed: true, note: 'deletion had completed before the interruption' });
      } else {
        owner.append('prune-abandoned', { archive: intent ? intent.archive : null, reason: 'the archive was not moved; it is intact' });
      }
      owner.append('released', {});
    } finally { owner.release(); }
  }
}

module.exports = { report, inspect, resolveHalt, restoreFence, prune, pruneCheck, linkDiagnostics, legacyDetection };
