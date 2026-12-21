// Phase 4 transaction runner: run() for install/upgrade, recover() for an interrupted transaction.
// See engine.js for the step list and the primitives; docs/packaging-version-management/
// PHASE4-DESIGN.md for the state tables this implements.

'use strict';

const path = require('path');
const crypto = require('crypto');

const { TxnError } = require('./errors');
const { makeOwner } = require('./owner');
const E = require('./engine');

const { legacy, toPosix } = E;

function newTxid(now) { return `tx-${now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${crypto.randomBytes(4).toString('hex')}`; }

function gate(ctx, dir, anchors = []) {
  if (ctx.testMode) return;
  const g = E.checkPlatform(dir, { fs: ctx.fs, anchors });
  if (!g.ok) throw new TxnError(`The transactional install/upgrade is refused here: ${g.reasons.join('; ')}.`, 'UNSUPPORTED');
}

/** Quiescence: operator attestation AND no process referencing the tool folder (unknown ⇒ refuse). */
function quiescence(ctx, toolRoot, attested) {
  if (!attested) {
    throw new TxnError('An existing installation is replaced only in a maintenance window. Confirm that no pipeline stage, promotion, platform tool, editor or other program is using the tool folder, then re-run with --attest-quiescent.', 'QUIESCENCE_REQUIRED');
  }
  if (ctx.testMode && !ctx.processScan) return;
  const scan = (ctx.processScan || require('./platform').scanProcesses)(toolRoot);
  if (!scan.ok) {
    const list = scan.processes.map((p) => `  pid ${p.pid}: ${String(p.commandLine).slice(0, 160)}`).join('\n');
    throw new TxnError(scan.error || `Processes are using the tool folder; close them and retry:\n${list}`, 'QUIESCENCE_REQUIRED');
  }
}

function hardLinkProbe(ctx, owner) {
  const a = path.join(owner.tmpDir, `probe.${crypto.randomBytes(4).toString('hex')}`);
  const id = ctx.ops.createExcl(a, Buffer.from('probe'));
  const b = `${a}.link`;
  try { ctx.fs.linkSync(a, b); } catch (err) { throw new TxnError(`Hard links are unavailable in the tool folder (${err.code}); refused.`, 'UNSUPPORTED'); }
  const ok = ctx.ops.lstatId(b).nlink === 2;
  ctx.fs.unlinkSync(b);
  ctx.ops.unlinkOwnTemp(a, id);
  if (!ok) throw new TxnError('Hard-link count is not reported correctly on this filesystem; refused.', 'UNSUPPORTED');
}

// ---- carry-over of promoted knowledge (U1) ----------------------------------------------------------
/**
 * Records the package's own governed knowledge files (shipped names) with their hashes in the staged
 * tree, so verifyKnowledge can tell shipped files from unapproved ones (BD4).
 */
/**
 * A release package from the version store was verified when it was added, but the lock was released
 * before this transaction took it again. The staged copy of `name` must still be exactly that release:
 * the manifest is the one recorded at verification (.verified), and the staged files equal its entries.
 * A clone (no store package) has nothing to check against.
 */
function checkStagedRelease(ctx, pkgRoot, name, stagedDir) {
  const vmMarkers = require('../../version_manager/markers');
  const payloadSha256 = vmMarkers.payloadSha256Of(pkgRoot);
  if (!payloadSha256) return;
  const changed = (why) => new TxnError(`The stored release in ${toPosix(path.dirname(pkgRoot))} changed after it was verified (${why}); nothing was replaced. Remove it and add the release again.`, 'PACKAGE_CHANGED');
  let verified;
  try { verified = JSON.parse(ctx.fs.readFileSync(path.join(path.dirname(pkgRoot), '.verified'), 'utf8')); } catch { throw changed('.verified is missing or unreadable'); }
  if (verified.payloadSha256 !== payloadSha256) throw changed('its payload manifest differs from the verified one');
  const mf = JSON.parse(ctx.fs.readFileSync(path.join(pkgRoot, 'PAYLOAD-MANIFEST.json'), 'utf8'));
  const want = new Map(mf.files.filter((f) => f.path.startsWith(`${name}/`)).map((f) => [f.path.slice(name.length + 1), f.sha256]));
  const have = Object.entries(ctx.ops.manifest(stagedDir)).filter(([, v]) => v.type === 'file');
  if (have.length !== want.size) throw changed(`${have.length} files staged under ${name}/, ${want.size} released`);
  for (const [rel, v] of have) if (want.get(rel) !== v.sha256) throw changed(`${name}/${rel}`);
}

function writeShippedManifest(ctx, stageP) {
  const kp = require('../../run_manager/knowledgePromotion');
  const dir = path.join(stageP, 'knowledge', ...kp.GOVERNED.split('/'));
  const files = {};
  if (ctx.ops.lstatId(dir)) {
    for (const [rel, v] of Object.entries(ctx.ops.manifest(dir))) if (v.type === 'file' && kp.SHIPPED_NAME.test(rel)) files[`${kp.GOVERNED}/${rel}`] = v.sha256;
  }
  ctx.ops.createExcl(path.join(stageP, 'knowledge', kp.SHIPPED_MANIFEST), Buffer.from(`${JSON.stringify({ files }, null, 2)}\n`));
}

/**
 * U1 + Q12: carries the promotion ledger, every applied promoted file and `.promotions/` into the staged
 * tree. Entries still on a shipped (numeric) name are migrated to their promoted name (`currentTarget`);
 * their original `target`, fingerprint and review are kept. Nothing is deleted: the old live tree, with
 * the files at their old names, is archived. The migration happens only in private staging, so an
 * interruption leaves nothing live changed.
 */
function carryOver(ctx, liveP, stageP) {
  const kp = require('../../run_manager/knowledgePromotion');
  const k = path.join(liveP, 'knowledge');
  const carried = [];
  const ledgerFile = path.join(k, 'PROMOTION_LEDGER.json');
  if (!ctx.ops.lstatId(ledgerFile)) return { carried, moves: [] };
  const original = JSON.parse(ctx.fs.readFileSync(ledgerFile, 'utf8'));
  const { ledger, moves } = kp.migrateLedger(original, { now: ctx.now });
  const copy = (srcRel, dstRel) => {
    const src = path.join(k, srcRel);
    const dst = path.join(stageP, 'knowledge', dstRel);
    const s = ctx.ops.lstatId(src);
    if (!s) throw new TxnError(`Promoted knowledge ${srcRel} is listed in the ledger but missing; reconcile before upgrading.`, 'RECONCILE');
    if (s.type === 'dir') { ctx.fs.mkdirSync(dst, { recursive: true }); return; }
    if (ctx.ops.lstatId(dst)) {
      if (ctx.ops.fileSha(dst) === ctx.ops.fileSha(src)) return;
      throw new TxnError(`knowledge/${dstRel} exists in the new version with different content than promoted ${srcRel}; stopped for reconciliation.`, 'RECONCILE');
    }
    ctx.fs.mkdirSync(path.dirname(dst), { recursive: true });
    ctx.ops.createExcl(dst, ctx.fs.readFileSync(src));
    carried.push(dstRel);
  };
  for (const e of ledger.entries.filter((x) => x.status === 'applied')) {
    const was = (original.entries.find((o) => o.id === e.id) || {});
    copy(kp.effectiveTarget(was), kp.effectiveTarget(e));
  }
  const promos = path.join(k, '.promotions');
  if (ctx.ops.lstatId(promos)) for (const rel of Object.keys(ctx.ops.manifest(promos))) copy(`.promotions/${rel}`, `.promotions/${rel}`);
  ctx.ops.createExcl(path.join(stageP, 'knowledge', 'PROMOTION_LEDGER.json'), Buffer.from(`${JSON.stringify(ledger, null, 2)}\n`));
  carried.push('PROMOTION_LEDGER.json');
  return { carried, moves };
}

// ---- rollback (before a commit decision) -----------------------------------------------------------
function rollback(ctx, owner, X, txid, prepared) {
  const { ops } = ctx;
  for (const d of [...prepared.dirs].reverse()) {
    const live = path.join(prepared.toolRoot, d.name);
    const old = path.join(X, 'old', d.name);
    const liveId = ops.lstatId(live);
    if (liveId && !ops.sameId(liveId, d.oldId)) {
      const marker = readMarker(ctx, live);
      if (!marker || marker.txid !== txid) throw new TxnError(`${live} is neither the old tree nor this transaction's new tree; nothing moved.`, 'BLOCKED');
      ctx.fs.mkdirSync(path.join(X, 'rb'), { recursive: true });
      const rb = path.join(X, 'rb', `${owner.epoch}-${d.name}`);
      owner.exec({ kind: 'rename', src: live, dst: rb, srcId: liveId, srcType: 'dir' }, `rollback:out:${d.name}`);
    }
    if (!ops.lstatId(live)) {
      // The old tree is found by identity: in X/old, or where a neutralization moved it (NZ-2).
      let from = old;
      if (!ops.sameId(ops.lstatId(from), d.oldId)) {
        const alias = owner.journal.load().filter((r) => r.type === 'nz-result' && r.alias && r.inode && r.inode.ino === d.oldId.ino && r.inode.dev === d.oldId.dev).map((r) => r.alias).pop();
        from = alias && ops.sameId(ops.lstatId(alias), d.oldId) ? alias : null;
      }
      if (!from) throw new TxnError(`The archived ${d.name} (identity ${d.oldId.ino}) is missing or replaced; cannot restore it.`, 'BLOCKED');
      owner.exec({ kind: 'rename', src: from, dst: live, srcId: d.oldId, srcType: 'dir' }, `rollback:in:${d.name}`);
    }
  }
  releaseLf1(ctx, owner, X, txid, prepared);
  owner.append('rolled-back', {});
}

function releaseLf1(ctx, owner, X, txid, prepared) {
  if (!prepared.lf1) return;
  const lock = prepared.lf1.path;
  const now = ctx.ops.lstatId(lock);
  if (!now) { owner.append('lf1-released', { observed: 'absent' }); return; }
  if (!legacy.isOurFence(ctx.ops, lock, prepared.lf1.id, txid)) throw new TxnError(`The legacy lock at ${lock} is not this transaction's fence; left untouched for reconciliation.`, 'RECONCILE');
  const intent = owner.append('lf1-release-intent', { path: toPosix(lock), id: prepared.lf1.id });
  ctx.fs.mkdirSync(path.join(X, 'lfq'), { recursive: true });
  const q = path.join(X, 'lfq', String(intent.seq));
  owner.append('attempt-dir', { ref: intent.seq, path: toPosix(q), id: ctx.ops.mkdirExcl(q) });
  owner.exec({ kind: 'rename', src: lock, dst: path.join(q, 'lock'), srcId: prepared.lf1.id, srcType: 'file' }, 'lf1-release');
  if (!ctx.ops.sameId(ctx.ops.lstatId(path.join(q, 'lock')), prepared.lf1.id)) throw new TxnError('A foreign legacy lock was moved into quarantine; reconcile the promotion ledger (F1b).', 'RECONCILE');
  owner.append('lf1-released', { quarantine: toPosix(path.join(q, 'lock')) });
}

function readMarker(ctx, dir) {
  try { return JSON.parse(ctx.fs.readFileSync(path.join(dir, E.MARKER), 'utf8')); } catch { return null; }
}

// ---- run ------------------------------------------------------------------------------------------------
function run(plan, deps = {}) {
  const ctx = E.makeContext(deps);
  const { ops, fs } = ctx;
  const toolRoot = path.resolve(plan.toolRoot);
  const targetRoot = path.resolve(plan.targetRoot);
  const swap = plan.operations.find((o) => o.op === 'swap-dirs');
  const toolCopies = plan.operations.filter((o) => o.op === 'copy-dir' && path.dirname(path.resolve(o.to)) === toolRoot);
  const dirSpecs = swap ? swap.dirs : toolCopies.map((o) => ({ from: o.from, to: o.to }));

  gate(ctx, ops.lstatId(toolRoot) ? toolRoot : targetRoot, [ops.lstatId(toolRoot) ? toolRoot : path.dirname(toolRoot), targetRoot]);
  if (swap) quiescence(ctx, toolRoot, deps.attestQuiescent);
  if (E.openTransactions(ctx, toolRoot).length) throw new TxnError('An earlier install/upgrade transaction is still open; run `agentic-testing doctor --repair` to recover it first.', 'BLOCKED');

  // Path policy and baselines for every target (T1 evidence; 11.2.4 §2, F7).
  const baselines = {};
  for (const op of plan.operations) {
    if (!op.to) continue;
    const to = path.resolve(op.to);
    const anchor = to === toolRoot || to.startsWith(toolRoot + path.sep) ? toolRoot : targetRoot;
    const chain = E.checkChain(ops, ops.lstatId(anchor) ? anchor : targetRoot, to);
    const last = chain[chain.length - 1];
    baselines[toPosix(to)] = { chain, sha256: last.type === 'file' ? ops.fileSha(to) : null };
  }
  // Windows path policy: every existing directory above every target is checked for reparse points of
  // any kind (lstat alone only sees symlinks and junctions), and all of them must share one volume.
  if (!ctx.testMode) {
    const parents = [...new Set(Object.keys(baselines).map((k) => path.dirname(path.resolve(k))))];
    const why = require('./platform').checkAnchors([toolRoot, targetRoot, ...parents]);
    if (why.length) throw new TxnError(`Path policy refused: ${why.join('; ')}.`, 'PATH_REFUSED');
  }
  if (swap) legacy.assertLegacyAllowlisted(ops, path.join(toolRoot, 'platform_core'), path.join(path.resolve(swap.dirs[0].from), '..', 'platform_core'));

  if (!ops.lstatId(toolRoot)) fs.mkdirSync(toolRoot, { recursive: true });
  // D2/D3: the installation's operation lock, shared with knowledge promotion, is held from before the
  // transaction exists until it is released or rolled back. A killed owner leaves it stale; only
  // `doctor --repair` (kind 'recovery') takes it over.
  // A caller that already holds this installation's lock for the whole operation (the CLI holds it from the
  // compatibility check through the history and pin writes) passes it as deps.heldLock and releases it.
  const lock = deps.heldLock || acquireOp(ctx, toolRoot, 'upgrade', 'install/upgrade');
  try {
    if (E.openTransactions(ctx, toolRoot).length) throw new TxnError('An earlier install/upgrade transaction is still open; run `agentic-testing doctor --repair` to recover it first.', 'BLOCKED');
    return runLocked(ctx, plan, deps, { toolRoot, swap, dirSpecs, baselines });
  } catch (err) {
    if (err.code === 'CRASH') lock.abandon(); // simulated process death: the lock stays, stale
    throw err;
  } finally { if (!deps.heldLock) lock.release(); }
}

/** The operation lock of `toolRoot` for this process, or a TxnError (fail closed). */
function acquireOp(ctx, toolRoot, kind, label) {
  const opl = require('../../platform_paths/operationLock');
  try {
    return opl.acquire(toolRoot, { kind, label, timeoutMs: 0, fs: ctx.fs });
  } catch (err) {
    if (err.name !== 'OperationLockError') throw err;
    throw new TxnError(err.message, ['OPERATION_ACTIVE', 'OPERATION_UNKNOWN'].includes(err.code) ? 'OWNER_ACTIVE' : 'BLOCKED');
  }
}

function runLocked(ctx, plan, deps, { toolRoot, swap, dirSpecs, baselines }) {
  const { ops, fs } = ctx;
  const up = path.join(toolRoot, E.UPGRADE_DIR);
  const upId = ops.lstatId(up);
  if (upId && upId.type !== 'dir') throw new TxnError(`${up} is not a directory.`, 'PATH_REFUSED');
  if (!upId) ops.mkdirExcl(up);
  const txid = newTxid(ctx.now);
  const X = path.join(up, txid);
  ops.mkdirExcl(X);
  ops.fsyncDir(up);

  const owner = makeOwner({ ops, X, txid, identity: ctx.identity, hooks: ctx.hooks });
  let prepared = null;
  let committed = false;
  try {
    owner.begin();
    hardLinkProbe(ctx, owner);
    // The exact plan is kept so a recovery rolls forward with the same operations (no re-planning), with
    // the package version this run installs (D4: the manifest written by a recovery carries it).
    const planBuf = Buffer.from(JSON.stringify({ ...plan, txVersion: ctx.version }));
    ops.createExcl(path.join(X, 'plan.json'), planBuf);
    owner.append('plan-saved', { sha256: ops.sha256(planBuf) });

    // ---- T1 ----
    const dirs = [];
    let lf1 = null;
    let fence = null;
    let s0 = null;
    if (swap) {
      const liveP = path.join(toolRoot, 'platform_core');
      const kdir = path.join(liveP, 'knowledge');
      if (ops.lstatId(kdir)) {
        const lockPath = path.join(liveP, legacy.LOCK_REL);
        if (ops.lstatId(lockPath)) {
          // D2: the permanent fence of an earlier Phase 4 transaction is not an active promotion (active
          // new-code operations are excluded by the operation lock this transaction holds). Anything else
          // at that path is a legacy writer's lock: it may be running, so nothing is changed.
          const token = legacy.fenceToken(ops, lockPath);
          if (!token) {
            let rec = null;
            try { rec = JSON.parse(ops.fs.readFileSync(lockPath, 'utf8')); } catch { /* not JSON */ }
            const reset = rec && rec.fence === 'phase4' && rec.pid === null;
            throw new TxnError(reset
              ? `${lockPath} is the Phase 4 fence with a reset modification time (the tool folder was copied or restored without timestamps). Run \`agentic-testing doctor --restore-fence\`. Nothing was changed.`
              : `A legacy promotion holds ${lockPath} (not the Phase 4 fence); re-run when it has finished. Nothing was changed.`, 'BLOCKED');
          }
          const id = ops.lstatId(lockPath);
          const sha = ops.fileSha(lockPath);
          fence = { path: lockPath, id, sha, token };
          s0 = legacy.snapshotS0(ops, kdir, path.join(X, 's0'), { fenceCheck: () => ops.sameId(ops.lstatId(lockPath), id) && ops.fileSha(lockPath) === sha && legacy.isPermanentFence(lockPath, ops.fs) });
        } else {
          const { tmp, id } = legacy.writeFenceTemp(ops, owner.tmpDir, txid);
          owner.exec({ kind: 'link', src: tmp, dst: lockPath, srcId: id, srcType: 'file', regenerable: true }, 'T1:lf1');
          ops.unlinkOwnTemp(tmp, id);
          lf1 = { path: lockPath, id };
          fence = { path: lockPath, id, sha: ops.fileSha(lockPath), token: legacy.fenceToken(ops, lockPath) };
          s0 = legacy.snapshotS0(ops, kdir, path.join(X, 's0'), { fenceCheck: () => legacy.isOurFence(ops, lockPath, id, txid) });
        }
      }
      for (const d of swap.dirs) {
        const live = path.resolve(d.to);
        dirs.push({ name: path.basename(live), oldId: ops.lstatId(live), mOld: ops.manifestDigest(ops.manifest(live)) });
      }
    }
    const fenceRec = fence && { token: fence.token, sha: fence.sha };
    prepared = { toolRoot, dirs, lf1, fence: fenceRec, s0, baselines };
    owner.append('prepared', { toolRoot: toPosix(toolRoot), dirs, lf1: lf1 && { path: toPosix(lf1.path), id: lf1.id }, fence: fenceRec, s0, baselines });

    // ---- T2 sealed staging ----
    const stage = path.join(X, `new-${owner.epoch}`);
    ops.mkdirExcl(stage);
    const carried = [];
    const migrations = [];
    for (const d of dirSpecs) {
      const name = path.basename(path.resolve(d.to));
      const dst = path.join(stage, name);
      ops.copyTreeExcl(path.resolve(d.from), dst);
      checkStagedRelease(ctx, path.dirname(path.resolve(d.from)), name, dst);
      if (name === 'platform_core') writeShippedManifest(ctx, dst);
      if (swap && name === 'platform_core') {
        const c = carryOver(ctx, path.resolve(d.to), dst);
        carried.push(...c.carried);
        migrations.push(...c.moves);
        if (fence) {
          // LF2: the same fence (same bytes, same token, far-future mtime) continues in the new tree, so
          // legacy code stays held off and the fence keeps its identity across every upgrade.
          const { tmp, id } = legacy.writeFenceTemp(ops, owner.tmpDir, txid, fs.readFileSync(fence.path));
          fs.mkdirSync(path.join(dst, 'knowledge'), { recursive: true });
          fs.linkSync(tmp, path.join(dst, legacy.LOCK_REL));
          ops.unlinkOwnTemp(tmp, id);
        }
      }
      // Phase 5: a release package carries PAYLOAD-MANIFEST.json; its hash names the exact payload that is
      // live (ARCHITECTURE.md §13.2). Only a package from a version store counts; a clone records none.
      const vmMarkers = require('../../version_manager/markers');
      const payloadSha256 = vmMarkers.payloadSha256Of(path.dirname(path.resolve(d.from)));
      ops.createExcl(path.join(dst, E.MARKER), Buffer.from(vmMarkers.markerText({ version: ctx.version, txid, payloadSha256 })));
    }
    const sealed = dirSpecs.map((d) => {
      const name = path.basename(path.resolve(d.to));
      const p = path.join(stage, name);
      return { name, id: ops.lstatId(p), mNew: ops.manifestDigest(ops.manifest(p)) };
    });
    const sealRec = owner.append('staging-sealed', { stage: toPosix(stage), sealed, carried, migrations });

    // ---- T3 preserved foreign files (they also stay in X/old) ----
    const preserved = [];
    for (const d of dirs) {
      const live = path.join(toolRoot, d.name);
      const newM = ops.manifest(path.join(stage, d.name));
      for (const [rel, v] of Object.entries(ops.manifest(live))) {
        if (v.type !== 'file' || newM[rel] || rel === legacy.LOCK_REL.split(path.sep).join('/')) continue;
        const dst = path.join(X, 'preserved', d.name, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        ops.createExcl(dst, fs.readFileSync(path.join(live, rel)));
        preserved.push(`${d.name}/${rel}`);
      }
    }
    owner.append('preserved', { files: preserved });

    // ---- T4 move out / T4c re-inventory ----
    if (dirs.length) ops.mkdirExcl(path.join(X, 'old'));
    for (const d of dirs) {
      owner.exec({ kind: 'rename', src: path.join(toolRoot, d.name), dst: path.join(X, 'old', d.name), srcId: d.oldId, srcType: 'dir' }, `T4:${d.name}`);
    }
    for (const d of dirs) {
      if (ops.manifestDigest(ops.manifest(path.join(X, 'old', d.name))) !== d.mOld) throw new TxnError(`${d.name} changed during the upgrade (late writer); rolling back.`, 'RECONCILE');
    }

    // ---- T5 move in ----
    for (const s of sealed) {
      const live = path.join(toolRoot, s.name);
      if (ops.lstatId(live)) throw new TxnError(`${live} reappeared during the swap; rolling back.`, 'BLOCKED');
      owner.exec({ kind: 'rename', src: path.join(stage, s.name), dst: live, srcId: s.id, srcType: 'dir' }, `T5:${s.name}`);
    }

    // ---- T6 full verification, then DECISION (TK-2 bindings) ----
    for (const s of sealed) {
      const live = path.join(toolRoot, s.name);
      if (!ops.sameId(ops.lstatId(live), s.id) || ops.manifestDigest(ops.manifest(live)) !== s.mNew) throw new TxnError(`${live} does not match the sealed staging manifest.`, 'BLOCKED');
    }
    for (const d of dirs) {
      if (ops.manifestDigest(ops.manifest(path.join(X, 'old', d.name))) !== d.mOld) throw new TxnError(`Archived ${d.name} does not match its baseline.`, 'BLOCKED');
    }
    const t6 = owner.append('t6-verified', { sealedSeq: sealRec.seq, sealedSha: sealRec.sha });
    const d = E.decide(ctx, owner, X, txid, { decision: 'commit', t6Seq: t6.seq, t6Sha: t6.sha, sealed, dirs });
    if (d.decision !== 'commit') throw new TxnError('Another owner decided abort first.', 'OWNERSHIP_LOST');
    committed = true;

    return finish(ctx, owner, X, txid, plan, prepared, sealed);
  } catch (err) {
    if (err.code === 'CRASH') { owner.release(); throw err; }
    if (committed || err.code === 'OWNERSHIP_LOST' || err.code === 'HALTED') { owner.release(); throw err; }
    try {
      const d = E.decide(ctx, owner, X, txid, { decision: 'abort', reason: err.message });
      if (d.decision === 'abort' && prepared) rollback(ctx, owner, X, txid, prepared);
      else if (d.decision === 'abort') owner.append('rolled-back', {});
    } catch (rbErr) {
      owner.release();
      rbErr.message = `${err.message} — and the rollback stopped: ${rbErr.message}`;
      throw rbErr;
    }
    owner.release();
    throw err;
  }
}

function finish(ctx, owner, X, txid, plan, prepared, sealed) {
  const applied = sealed.map((s) => ({ op: 'swap-dir', path: toPosix(path.join(prepared.toolRoot, s.name)) }));
  E.runHostOps(ctx, owner, X, { ...plan, baselines: prepared.baselines, toolPayload: sealed.map((s) => path.join(prepared.toolRoot, s.name)) }, applied);
  const manifest = E.writeManifest(ctx, owner, X, plan, applied, txid);
  // ---- T8 ----
  const problems = [];
  for (const s of sealed) {
    const m = readMarker(ctx, path.join(prepared.toolRoot, s.name));
    if (!m || m.txid !== txid) problems.push(`${s.name} marker`);
  }
  const expectFence = prepared.fence || (prepared.lf1 ? {} : null);
  if (expectFence) {
    const lf2 = path.join(prepared.toolRoot, 'platform_core', legacy.LOCK_REL);
    const token = legacy.fenceToken(ctx.ops, lf2);
    if (!ctx.ops.lstatId(lf2)) problems.push('LF2 missing');
    else if (!token || (expectFence.token && token !== expectFence.token)) problems.push('LF2');
  }
  if (problems.length) {
    owner.append('committed-verify-failed', { problems });
    owner.release();
    throw new TxnError(`Committed, but verification failed (${problems.join(', ')}). Nothing is reversed automatically; reconcile-required.`, 'RECONCILE');
  }
  owner.append('released', {});
  owner.release();
  return { txid, applied, manifest, archive: toPosix(X) };
}

// ---- recover ------------------------------------------------------------------------------------------
function recover(toolRoot, deps = {}) {
  const ctx = E.makeContext(deps);
  toolRoot = path.resolve(toolRoot);
  gate(ctx, toolRoot, [toolRoot]);
  // The interrupted owner's operation lock is stale; recovery is the one kind allowed to take it over
  // (also when the interrupted operation was an uninstall and no transaction is open). A live owner
  // (paused, debugged) keeps it, and nothing is taken over.
  const lock = acquireOp(ctx, toolRoot, 'recovery', 'doctor --repair');
  try { return recoverLocked(ctx, toolRoot); } catch (err) {
    if (err.code === 'CRASH') lock.abandon();
    throw err;
  } finally { lock.release(); }
}

function recoverLocked(ctx, toolRoot) {
  const results = [];
  for (const txid of E.openTransactions(ctx, toolRoot)) {
    const X = path.join(toolRoot, E.UPGRADE_DIR, txid);
    const owner = makeOwner({ ops: ctx.ops, X, txid, identity: ctx.identity, hooks: ctx.hooks });
    try {
      const prevOwnerBoot = lastOwnerBoot(ctx, X);
      const neutralized = owner.takeover();
      const recs = owner.journal.load();
      const prepRec = recs.find((r) => r.type === 'prepared');
      let d = E.readDecision(ctx, X);
      const cur = ctx.identity.capture();
      const rebooted = Boolean(prevOwnerBoot && ((prevOwnerBoot.bootId && cur.bootId && prevOwnerBoot.bootId !== cur.bootId)
        || (typeof prevOwnerBoot.uptime === 'number' && typeof cur.uptime === 'number' && cur.uptime < prevOwnerBoot.uptime)));
      const liveTrace = recs.some((r) => r.type === 'op-intent' && /^T[45]:|^T7/.test(r.label));
      if (!d && rebooted && liveTrace) throw new TxnError('No decision was recorded and the machine rebooted after live changes began; missing records are not trusted after a reboot. Blocked for manual reconciliation.', 'BLOCKED');
      if (!d) d = E.decide(ctx, owner, X, txid, { decision: 'abort', reason: 'takeover' }); // TK-1
      // LF1 is published before `prepared` is written; its own intent carries the exact path and identity.
      const lfIntent = recs.find((r) => r.type === 'op-intent' && r.label === 'T1:lf1');
      const prepared = prepRec ? {
        toolRoot, dirs: prepRec.dirs, s0: prepRec.s0, baselines: prepRec.baselines, fence: prepRec.fence || null,
        lf1: prepRec.lf1 && { path: path.resolve(prepRec.lf1.path), id: prepRec.lf1.id },
      } : { toolRoot, dirs: [], lf1: lfIntent ? { path: path.resolve(lfIntent.op.dst), id: lfIntent.op.srcId } : null };
      if (d.decision === 'abort') {
        if (prepared) rollback(ctx, owner, X, txid, prepared); else owner.append('rolled-back', {});
        results.push({ txid, outcome: 'rolled-back', neutralized });
      } else {
        // TK-2: every binding must still hold before rolling forward.
        for (const s of d.sealed) {
          const live = path.join(toolRoot, s.name);
          // T7 never writes inside P/W, so any difference here is unexplained: never roll forward over it.
          if (!ctx.ops.sameId(ctx.ops.lstatId(live), s.id) || ctx.ops.manifestDigest(ctx.ops.manifest(live)) !== s.mNew) {
            throw new TxnError(`${live} no longer matches the committed manifest (TK-2); blocked for reconciliation.`, 'BLOCKED');
          }
        }
        const saved = recs.find((r) => r.type === 'plan-saved');
        let plan = null;
        try {
          const buf = ctx.fs.readFileSync(path.join(X, 'plan.json'));
          if (saved && ctx.ops.sha256(buf) === saved.sha256) plan = JSON.parse(buf.toString('utf8'));
        } catch { /* blocked below */ }
        if (!plan) throw new TxnError('The saved plan of this committed transaction is missing or altered; roll-forward is blocked.', 'BLOCKED');
        if (plan.txVersion) ctx.version = plan.txVersion; // D4: the version the interrupted run installed
        const out = finish(ctx, owner, X, txid, plan, prepared, d.sealed);
        results.push({ txid, outcome: 'rolled-forward', neutralized, out });
      }
    } catch (err) {
      owner.release();
      throw err;
    }
  }
  return results;
}

function lastOwnerBoot(ctx, X) {
  try {
    const dir = path.join(X, 'owners');
    const n = ctx.fs.readdirSync(dir).map((f) => /^epoch-(\d+)\.json$/.exec(f)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b).pop();
    return JSON.parse(ctx.fs.readFileSync(path.join(dir, `epoch-${n}.json`), 'utf8')).owner || null;
  } catch { return null; }
}

module.exports = { run, recover, rollback, quiescence, checkStagedRelease };
